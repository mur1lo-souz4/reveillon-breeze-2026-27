const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { createClient } = require("@libsql/client");
const { canManageRecord } = require("./lib/record-ownership");
const {
  SESSION_TTL_MS,
  createAdminSession,
  getAdminSessionEmail,
  getAdminConfig,
  verifyAdminCredentials,
} = require("./lib/admin-auth");

const PORT = Number(process.env.PORT || 3000);
const DATABASE_PATH = process.env.DATABASE_PATH
  || (process.env.VERCEL ? path.join("/tmp", "reveillon.db") : path.join(__dirname, "data", "reveillon.db"));
const TURSO_DATABASE_URL = process.env.TURSO_DATABASE_URL;
const TURSO_AUTH_TOKEN = process.env.TURSO_AUTH_TOKEN;
const useTurso = Boolean(TURSO_DATABASE_URL && TURSO_AUTH_TOKEN);
const storageReady = !process.env.VERCEL || useTurso;
const PUBLIC_DIR = path.join(__dirname, "public");
const INSCRIPTION_OPEN_AT = process.env.INSCRIPTION_OPEN_AT
  ? new Date(process.env.INSCRIPTION_OPEN_AT).getTime()
  : new Date("2026-12-16T09:00:00-03:00").getTime();
const OCCUPANCY_LIMIT = 90;
const RATEIO_PER_PERSON = 25;
const ADMIN_SESSION_COOKIE = "breeze_admin_session";
const ADMIN_LOGIN_LIMIT = 10;
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const adminLoginAttempts = new Map();

fs.mkdirSync(PUBLIC_DIR, { recursive: true });
if (!useTurso) fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
const db = createClient({
  url: useTurso ? TURSO_DATABASE_URL : pathToFileURL(DATABASE_PATH).href,
  authToken: useTurso ? TURSO_AUTH_TOKEN : undefined,
});

async function all(sql, args = [], executor = db) {
  const result = await executor.execute({ sql, args });
  return result.rows.map(row => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])));
}

async function one(sql, args = [], executor = db) {
  const rows = await all(sql, args, executor);
  return rows[0] || null;
}

async function run(sql, args = [], executor = db) {
  return executor.execute({ sql, args });
}

async function initializeDatabase() {
  await db.executeMultiple(`
  CREATE TABLE IF NOT EXISTS registrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    apartment TEXT NOT NULL,
    adults INTEGER NOT NULL CHECK (adults >= 0),
    children_under5 INTEGER NOT NULL CHECK (children_under5 >= 0),
    children_5_plus INTEGER NOT NULL CHECK (children_5_plus >= 0),
    counted INTEGER NOT NULL CHECK (counted >= 0),
    status TEXT NOT NULL CHECK (status IN ('confirmed', 'waitlist', 'cancelled')),
    edit_token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    companions_json TEXT NOT NULL DEFAULT '[]',
    device_id_hash TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS registrations_status_created ON registrations(status, created_at, id);

  CREATE TABLE IF NOT EXISTS food_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    apartment TEXT NOT NULL,
    item TEXT NOT NULL,
    people INTEGER NOT NULL CHECK (people > 0),
    edit_token_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    registration_id INTEGER REFERENCES registrations(id),
    device_id_hash TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS food_items_created ON food_items(created_at, id);

  CREATE TABLE IF NOT EXISTS rateio_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    advance_cents INTEGER NOT NULL DEFAULT 0 CHECK (advance_cents >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rateio_expenses_created ON rateio_expenses(created_at, id);

  CREATE TABLE IF NOT EXISTS rateio_sponsors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rateio_sponsors_created ON rateio_sponsors(created_at, id);
`);

  async function addColumnIfMissing(table, column, definition) {
    const columns = await all(`PRAGMA table_info(${table})`);
    if (columns.some(item => item.name === column)) return;
    try {
      await run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    } catch (error) {
      const currentColumns = await all(`PRAGMA table_info(${table})`);
      if (!currentColumns.some(item => item.name === column)) throw error;
    }
  }

  await addColumnIfMissing("registrations", "companions_json", "TEXT NOT NULL DEFAULT '[]'");
  await addColumnIfMissing("food_items", "registration_id", "INTEGER REFERENCES registrations(id)");
  await addColumnIfMissing("registrations", "device_id_hash", "TEXT NOT NULL DEFAULT ''");
  await addColumnIfMissing("registrations", "rateio_paid", "INTEGER NOT NULL DEFAULT 0");
  await addColumnIfMissing("food_items", "device_id_hash", "TEXT NOT NULL DEFAULT ''");
  await run("CREATE INDEX IF NOT EXISTS food_items_registration ON food_items(registration_id)");
}

async function promoteWaitlistOnStartup() {
  const transaction = await db.transaction("write");
  let promoted = [];
  try {
    promoted = await promoteWaitlist(transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  if (promoted.length) console.log("Lista de espera promovida:", promoted);
}

// Reavalia a fila ao iniciar, para que um aumento de OCCUPANCY_LIMIT promova a lista de espera.
const databaseReady = initializeDatabase().then(promoteWaitlistOnStartup);

const createStatements = {
  insertRegistration: "INSERT INTO registrations (name, apartment, adults, children_under5, children_5_plus, counted, status, edit_token_hash, created_at, updated_at, companions_json, device_id_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  insertRegistrationFood: "INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at, registration_id, device_id_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  occupancy: "SELECT COALESCE(SUM(counted), 0) AS occupancy FROM registrations WHERE status = 'confirmed'",
  waitlist: "SELECT * FROM registrations WHERE status = 'waitlist' ORDER BY created_at ASC, id ASC",
  byRegistrationId: "SELECT * FROM registrations WHERE id = ?",
  setStatus: "UPDATE registrations SET status = ?, updated_at = ? WHERE id = ?",
};

function nowIso() {
  return new Date().toISOString();
}

function hashToken(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function requestDeviceHash(req, required = true) {
  const deviceId = req.headers["x-device-id"];
  if (typeof deviceId !== "string" || !/^[a-f0-9]{64}$/i.test(deviceId)) {
    if (!required) return "";
    throw { status: 401, message: "Identificacao do dispositivo necessaria." };
  }
  return hashToken(deviceId.toLowerCase());
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch { reject(new Error("JSON invalido")); }
    });
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders });
  res.end(JSON.stringify(data));
}

function adminSessionFromRequest(req) {
  const cookies = String(req.headers.cookie || "").split(";");
  const entry = cookies.map(cookie => cookie.trim()).find(cookie => cookie.startsWith(`${ADMIN_SESSION_COOKIE}=`));
  if (!entry) return "";
  try {
    return decodeURIComponent(entry.slice(ADMIN_SESSION_COOKIE.length + 1));
  } catch {
    return "";
  }
}

function isAdminRequest(req, config = getAdminConfig()) {
  return Boolean(config && getAdminSessionEmail(adminSessionFromRequest(req), config));
}

function adminCookie(req, session, maxAge = Math.floor(SESSION_TTL_MS / 1000)) {
  const secure = process.env.VERCEL || req.headers["x-forwarded-proto"] === "https";
  return `${ADMIN_SESSION_COOKIE}=${encodeURIComponent(session)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function loginRateLimitKey(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
}

function checkAdminLoginRateLimit(req, now = Date.now()) {
  const key = loginRateLimitKey(req);
  const attempt = adminLoginAttempts.get(key);
  if (!attempt || attempt.resetAt <= now) {
    adminLoginAttempts.set(key, { count: 0, resetAt: now + ADMIN_LOGIN_WINDOW_MS });
    return true;
  }
  if (attempt.count >= ADMIN_LOGIN_LIMIT) return false;
  return true;
}

function recordAdminLoginFailure(req, now = Date.now()) {
  const key = loginRateLimitKey(req);
  const attempt = adminLoginAttempts.get(key);
  if (attempt && attempt.resetAt > now) attempt.count += 1;
  else adminLoginAttempts.set(key, { count: 1, resetAt: now + ADMIN_LOGIN_WINDOW_MS });
  if (adminLoginAttempts.size > 2000) {
    for (const [entryKey, entry] of adminLoginAttempts) {
      if (entry.resetAt <= now) adminLoginAttempts.delete(entryKey);
    }
  }
}

function adminRegistration(row) {
  let companions = [];
  try {
    companions = JSON.parse(row.companions_json || "[]");
  } catch (error) {
    console.error("Invalid companions_json for registration", row.id, error);
  }
  return {
    id: row.id,
    name: row.name,
    apartment: row.apartment,
    status: row.status,
    counted: row.counted,
    companions,
    companionCount: Math.max(row.counted - 1, 0),
    rateioPaid: Boolean(row.rateio_paid),
    amount: row.counted * RATEIO_PER_PERSON,
    createdAt: row.created_at,
  };
}

function cleanText(value, max = 120) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, max);
}

function integerValue(value, minimum, maximum) {
  if (!Number.isInteger(Number(value))) return null;
  const number = Number(value);
  return number >= minimum && number <= maximum ? number : null;
}

function centsValue(value, minimum = 0) {
  if (value === "" || value === null || value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const cents = Math.round(number * 100);
  return cents >= minimum && cents <= 1_000_000_000 ? cents : null;
}

function expenseRow(row) {
  const amountCents = Number(row.amount_cents);
  const advanceCents = Number(row.advance_cents);
  return {
    id: row.id,
    name: row.name,
    amount: amountCents / 100,
    advance: advanceCents / 100,
    hasAdvance: advanceCents > 0,
    remaining: Math.max(amountCents - advanceCents, 0) / 100,
    createdAt: row.created_at,
  };
}

function sponsorRow(row) {
  return {
    id: row.id,
    name: row.name,
    amount: Number(row.amount_cents) / 100,
    createdAt: row.created_at,
  };
}

function textLines(value, maxItems, maxLength) {
  if (typeof value !== "string" || !value.trim()) return [];
  const lines = value.split(/\r?\n/).map(line => cleanText(line, maxLength)).filter(Boolean);
  if (lines.length > maxItems) throw { status: 400, message: `Informe no maximo ${maxItems} itens por campo.` };
  return lines;
}

function publicRegistration(row, deviceIdHash) {
  return {
    id: row.id,
    name: row.name,
    apartment: row.apartment,
    companionsCount: Math.max(row.counted - 1, 0),
    counted: row.counted,
    status: row.status,
    createdAt: row.created_at,
    canManage: Boolean(deviceIdHash && row.device_id_hash === deviceIdHash),
  };
}

function publicFood(row, deviceIdHash) {
  return {
    id: row.id,
    registrationId: row.registration_id || null,
    name: row.name,
    apartment: row.apartment,
    item: row.item,
    people: row.people,
    createdAt: row.created_at,
    canManage: Boolean(deviceIdHash && row.device_id_hash === deviceIdHash),
  };
}

async function occupancyValue(executor = db) {
  const row = await one(createStatements.occupancy, [], executor);
  return Number(row.occupancy);
}

const sseClients = new Set();
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) client.write(payload);
}

async function promoteWaitlist(executor) {
  let occupancy = await occupancyValue(executor);
  const candidates = await all(createStatements.waitlist, [], executor);
  const promoted = [];
  const timestamp = nowIso();
  for (const candidate of candidates) {
    if (occupancy + candidate.counted > OCCUPANCY_LIMIT) break;
    await run(createStatements.setStatus, ["confirmed", timestamp, candidate.id], executor);
    occupancy += candidate.counted;
    promoted.push(candidate.id);
  }
  return promoted;
}

async function createRegistration(body, deviceIdHash) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  if (!name || !apartment) throw { status: 400, message: "Informe nome e Apto/Torre." };
  const companions = textLines(body.companions, OCCUPANCY_LIMIT - 1, 100);
  const foodItems = textLines(body.foodItems, 10, 200);
  const counted = companions.length + 1;
  if (counted > OCCUPANCY_LIMIT) throw { status: 400, message: `Um cadastro individual nao pode ter mais de ${OCCUPANCY_LIMIT} vagas contabilizadas.` };
  const timestamp = nowIso();
  const transaction = await db.transaction("write");
  let id;
  const foodItemIds = [];
  try {
    const occupancy = await occupancyValue(transaction);
    const status = occupancy + counted <= OCCUPANCY_LIMIT ? "confirmed" : "waitlist";
    const result = await run(createStatements.insertRegistration, [name, apartment, 1, 0, 0, counted, status, "", timestamp, timestamp, JSON.stringify(companions), deviceIdHash], transaction);
    id = Number(result.lastInsertRowid);
    for (const item of foodItems) {
      const foodResult = await run(createStatements.insertRegistrationFood, [name, apartment, item, counted, "", timestamp, timestamp, id, deviceIdHash], transaction);
      foodItemIds.push(Number(foodResult.lastInsertRowid));
    }
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("registrations", { changed: true });
  if (foodItemIds.length) broadcast("food", { changed: true });
  const registration = await one("SELECT status FROM registrations WHERE id = ?", [id]);
  return { id, status: registration.status };
}

async function updateRegistration(id, body, deviceIdHash) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  if (!name || !apartment) throw { status: 400, message: "Informe nome e Apto/Torre." };
  const companions = textLines(body.companions, OCCUPANCY_LIMIT - 1, 100);
  const counted = companions.length + 1;
  const timestamp = nowIso();
  const transaction = await db.transaction("write");
  let promoted;
  try {
    const row = await one(createStatements.byRegistrationId, [id], transaction);
    if (!row || row.status === "cancelled") throw { status: 404, message: "Cadastro nao encontrado." };
    if (!canManageRecord(row, deviceIdHash)) {
      throw { status: 403, message: "Este cadastro só pode ser gerenciado no aparelho em que foi criado." };
    }

    const occupancy = await occupancyValue(transaction);
    const occupiedWithoutRegistration = row.status === "confirmed" ? occupancy - row.counted : occupancy;
    if (row.status === "confirmed" && occupiedWithoutRegistration + counted > OCCUPANCY_LIMIT) {
      throw { status: 409, message: "Não há vagas suficientes para aumentar este grupo. Reduza o número de acompanhantes e tente novamente." };
    }

    await run(
      "UPDATE registrations SET name = ?, apartment = ?, counted = ?, companions_json = ?, updated_at = ? WHERE id = ?",
      [name, apartment, counted, JSON.stringify(companions), timestamp, id],
      transaction,
    );
    await run(
      "UPDATE food_items SET name = ?, apartment = ?, people = ?, updated_at = ? WHERE registration_id = ?",
      [name, apartment, counted, timestamp, id],
      transaction,
    );
    promoted = await promoteWaitlist(transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("registrations", { changed: true, promoted });
  broadcast("food", { changed: true });
  const registration = await one("SELECT status FROM registrations WHERE id = ?", [id]);
  return { updated: true, status: registration.status, promoted };
}

async function cancelRegistration(id, deviceIdHash) {
  return cancelRegistrationWithAuthorization(id, deviceIdHash, false);
}

async function cancelRegistrationWithAuthorization(id, deviceIdHash, isAdmin) {
  const timestamp = nowIso();
  let promoted;
  const transaction = await db.transaction("write");
  try {
    const row = await one(createStatements.byRegistrationId, [id], transaction);
    if (!row) throw { status: 404, message: "Cadastro nao encontrado." };
    if (!isAdmin && !canManageRecord(row, deviceIdHash)) {
      throw { status: 403, message: "Este cadastro só pode ser gerenciado no aparelho em que foi criado." };
    }
    if (row.status === "cancelled") throw { status: 409, message: "Cadastro ja cancelado." };
    await run(createStatements.setStatus, ["cancelled", timestamp, id], transaction);
    promoted = await promoteWaitlist(transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("registrations", { changed: true, promoted });
  broadcast("food", { changed: true });
  return { cancelled: true, promoted };
}

async function adminUpdateRegistration(id, body) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  if (!name || !apartment) throw { status: 400, message: "Informe nome e Apto/Torre." };
  const companions = textLines(body.companions, OCCUPANCY_LIMIT - 1, 100);
  const counted = companions.length + 1;
  const timestamp = nowIso();
  const transaction = await db.transaction("write");
  let promoted;
  try {
    const row = await one(createStatements.byRegistrationId, [id], transaction);
    if (!row || row.status === "cancelled") throw { status: 404, message: "Cadastro nao encontrado." };
    const occupancy = await occupancyValue(transaction);
    const occupiedWithoutRegistration = row.status === "confirmed" ? occupancy - row.counted : occupancy;
    if (row.status === "confirmed" && occupiedWithoutRegistration + counted > OCCUPANCY_LIMIT) {
      throw { status: 409, message: "Nao ha vagas suficientes para aumentar este grupo. Reduza o numero de acompanhantes." };
    }
    await run(
      "UPDATE registrations SET name = ?, apartment = ?, counted = ?, companions_json = ?, updated_at = ? WHERE id = ?",
      [name, apartment, counted, JSON.stringify(companions), timestamp, id],
      transaction,
    );
    await run(
      "UPDATE food_items SET name = ?, apartment = ?, people = ?, updated_at = ? WHERE registration_id = ?",
      [name, apartment, counted, timestamp, id],
      transaction,
    );
    promoted = await promoteWaitlist(transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("registrations", { changed: true, promoted });
  broadcast("food", { changed: true });
  return { updated: true, promoted };
}

async function moveCompanion(sourceId, companionIndex, targetId) {
  if (sourceId === targetId) throw { status: 400, message: "Escolha um grupo de destino diferente da origem." };
  if (!Number.isInteger(companionIndex) || companionIndex < 0) throw { status: 400, message: "Acompanhante invalido." };
  const timestamp = nowIso();
  const transaction = await db.transaction("write");
  let promoted;
  let movedName;
  try {
    const source = await one(createStatements.byRegistrationId, [sourceId], transaction);
    const target = await one(createStatements.byRegistrationId, [targetId], transaction);
    if (!source || source.status === "cancelled") throw { status: 404, message: "Grupo de origem nao encontrado." };
    if (!target || target.status === "cancelled") throw { status: 404, message: "Grupo de destino nao encontrado." };
    const sourceCompanions = JSON.parse(source.companions_json || "[]");
    if (companionIndex >= sourceCompanions.length) throw { status: 400, message: "Acompanhante invalido." };
    [movedName] = sourceCompanions.splice(companionIndex, 1);
    const targetCompanions = JSON.parse(target.companions_json || "[]");
    targetCompanions.push(movedName);
    const newSourceCounted = sourceCompanions.length + 1;
    const newTargetCounted = targetCompanions.length + 1;
    if (newTargetCounted > OCCUPANCY_LIMIT) throw { status: 409, message: "O grupo de destino ficaria grande demais." };
    const occupancy = await occupancyValue(transaction);
    let projected = occupancy;
    if (source.status === "confirmed") projected += newSourceCounted - source.counted;
    if (target.status === "confirmed") projected += newTargetCounted - target.counted;
    if (projected > OCCUPANCY_LIMIT) throw { status: 409, message: "Nao ha vagas suficientes no grupo de destino." };
    await run(
      "UPDATE registrations SET counted = ?, companions_json = ?, updated_at = ? WHERE id = ?",
      [newSourceCounted, JSON.stringify(sourceCompanions), timestamp, sourceId],
      transaction,
    );
    await run(
      "UPDATE registrations SET counted = ?, companions_json = ?, updated_at = ? WHERE id = ?",
      [newTargetCounted, JSON.stringify(targetCompanions), timestamp, targetId],
      transaction,
    );
    await run("UPDATE food_items SET people = ?, updated_at = ? WHERE registration_id = ?", [newSourceCounted, timestamp, sourceId], transaction);
    await run("UPDATE food_items SET people = ?, updated_at = ? WHERE registration_id = ?", [newTargetCounted, timestamp, targetId], transaction);
    promoted = await promoteWaitlist(transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("registrations", { changed: true, promoted });
  broadcast("food", { changed: true });
  return { moved: true, movedName, promoted };
}

async function createFoodForDevice(body, deviceIdHash) {
  const registration = await one(
    "SELECT name, apartment, counted FROM registrations WHERE device_id_hash = ? AND status != 'cancelled' ORDER BY created_at DESC, id DESC LIMIT 1",
    [deviceIdHash],
  );
  if (!registration) throw { status: 400, message: "Faca sua inscricao antes de adicionar comidas e bebidas." };
  const item = cleanText(body.item, 200);
  if (!item) throw { status: 400, message: "Informe a comida ou bebida." };
  const timestamp = nowIso();
  const result = await run(
    "INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at, device_id_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [registration.name, registration.apartment, item, registration.counted, "", timestamp, timestamp, deviceIdHash],
  );
  broadcast("food", { changed: true });
  return { id: Number(result.lastInsertRowid), name: registration.name, apartment: registration.apartment };
}

async function createFood(body, deviceIdHash) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  const item = cleanText(body.item, 200);
  const people = integerValue(body.people, 1, 80);
  if (!name || !apartment || !item || people === null) throw { status: 400, message: "Preencha todos os campos da lista de comidas e bebidas." };
  const timestamp = nowIso();
  const result = await run(
    "INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at, device_id_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [name, apartment, item, people, "", timestamp, timestamp, deviceIdHash],
  );
  broadcast("food", { changed: true });
  return { id: Number(result.lastInsertRowid) };
}

async function updateFood(id, body, deviceIdHash) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  const item = cleanText(body.item, 200);
  const people = integerValue(body.people, 1, 80);
  if (!name || !apartment || !item || people === null) throw { status: 400, message: "Preencha todos os campos corretamente." };
  const transaction = await db.transaction("write");
  try {
    const row = await one("SELECT * FROM food_items WHERE id = ?", [id], transaction);
    if (!row) throw { status: 404, message: "Registro nao encontrado." };
    if (!canManageRecord(row, deviceIdHash)) {
      throw { status: 403, message: "Este item só pode ser gerenciado no aparelho em que foi criado." };
    }
    await run("UPDATE food_items SET name = ?, apartment = ?, item = ?, people = ?, updated_at = ? WHERE id = ?", [name, apartment, item, people, nowIso(), id], transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("food", { changed: true });
  return { updated: true };
}

async function deleteFood(id, deviceIdHash) {
  const transaction = await db.transaction("write");
  try {
    const row = await one("SELECT * FROM food_items WHERE id = ?", [id], transaction);
    if (!row) throw { status: 404, message: "Registro nao encontrado." };
    if (!canManageRecord(row, deviceIdHash)) {
      throw { status: 403, message: "Este item só pode ser gerenciado no aparelho em que foi criado." };
    }
    await run("DELETE FROM food_items WHERE id = ?", [id], transaction);
    await transaction.commit();
  } catch (error) {
    if (!transaction.closed) await transaction.rollback();
    throw error;
  } finally {
    transaction.close();
  }
  broadcast("food", { changed: true });
  return { deleted: true };
}

function validateExpenseInput(body) {
  const name = cleanText(body.name, 120);
  const amountCents = centsValue(body.amount, 1);
  const advanceCents = centsValue(body.advance === "" || body.advance === undefined || body.advance === null ? 0 : body.advance, 0);
  if (!name || amountCents === null) throw { status: 400, message: "Informe o nome e um valor valido para a despesa." };
  if (advanceCents === null) throw { status: 400, message: "Informe um valor de adiantamento valido." };
  if (advanceCents > amountCents) throw { status: 400, message: "O adiantamento nao pode ser maior que o valor da despesa." };
  return { name, amountCents, advanceCents };
}

async function createExpense(body) {
  const { name, amountCents, advanceCents } = validateExpenseInput(body);
  const timestamp = nowIso();
  const result = await run(
    "INSERT INTO rateio_expenses (name, amount_cents, advance_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [name, amountCents, advanceCents, timestamp, timestamp],
  );
  return { id: Number(result.lastInsertRowid) };
}

async function updateExpense(id, body) {
  const { name, amountCents, advanceCents } = validateExpenseInput(body);
  const result = await run(
    "UPDATE rateio_expenses SET name = ?, amount_cents = ?, advance_cents = ?, updated_at = ? WHERE id = ?",
    [name, amountCents, advanceCents, nowIso(), id],
  );
  if (Number(result.rowsAffected) === 0) throw { status: 404, message: "Despesa nao encontrada." };
  return { updated: true };
}

async function deleteExpense(id) {
  const result = await run("DELETE FROM rateio_expenses WHERE id = ?", [id]);
  if (Number(result.rowsAffected) === 0) throw { status: 404, message: "Despesa nao encontrada." };
  return { deleted: true };
}

function validateSponsorInput(body) {
  const name = cleanText(body.name, 120);
  const amountCents = centsValue(body.amount, 1);
  if (!name || amountCents === null) throw { status: 400, message: "Informe o nome e um valor valido para o patrocinio." };
  return { name, amountCents };
}

async function createSponsor(body) {
  const { name, amountCents } = validateSponsorInput(body);
  const timestamp = nowIso();
  const result = await run(
    "INSERT INTO rateio_sponsors (name, amount_cents, created_at, updated_at) VALUES (?, ?, ?, ?)",
    [name, amountCents, timestamp, timestamp],
  );
  return { id: Number(result.lastInsertRowid) };
}

async function updateSponsor(id, body) {
  const { name, amountCents } = validateSponsorInput(body);
  const result = await run(
    "UPDATE rateio_sponsors SET name = ?, amount_cents = ?, updated_at = ? WHERE id = ?",
    [name, amountCents, nowIso(), id],
  );
  if (Number(result.rowsAffected) === 0) throw { status: 404, message: "Patrocinio nao encontrado." };
  return { updated: true };
}

async function deleteSponsor(id) {
  const result = await run("DELETE FROM rateio_sponsors WHERE id = ?", [id]);
  if (Number(result.rowsAffected) === 0) throw { status: 404, message: "Patrocinio nao encontrado." };
  return { deleted: true };
}

function serveStatic(req, res, pathname) {
  let file = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  file = path.resolve(PUBLIC_DIR, file);
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: "Rota invalida." });
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return sendJson(res, 404, { error: "Pagina nao encontrada." });
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const method = req.method;
  if (!storageReady && ["POST", "PUT", "DELETE"].includes(method)) {
    return sendJson(res, 503, { error: "Armazenamento persistente ainda nao esta configurado." });
  }
  if (url.pathname === "/api/admin/session" && method === "GET") {
    const config = getAdminConfig();
    const email = config && getAdminSessionEmail(adminSessionFromRequest(req), config);
    return sendJson(res, 200, {
      configured: Boolean(config),
      authenticated: Boolean(email),
      email,
    });
  }
  if (url.pathname === "/api/admin/login" && method === "POST") {
    const config = getAdminConfig();
    if (!config) return sendJson(res, 503, { error: "A conta administrativa ainda não foi configurada." });
    if (!checkAdminLoginRateLimit(req)) return sendJson(res, 429, { error: "Muitas tentativas. Tente novamente em 15 minutos." });
    const body = await readJson(req);
    if (!verifyAdminCredentials(body.email, body.password, config)) {
      recordAdminLoginFailure(req);
      return sendJson(res, 401, { error: "E-mail ou senha incorretos." });
    }
    adminLoginAttempts.delete(loginRateLimitKey(req));
    const email = body.email.trim().toLowerCase();
    const session = createAdminSession(email, config.sessionSecret);
    return sendJson(res, 200, { authenticated: true, email }, {
      "Set-Cookie": adminCookie(req, session),
    });
  }
  if (url.pathname === "/api/admin/logout" && method === "POST") {
    return sendJson(res, 200, { authenticated: false }, {
      "Set-Cookie": adminCookie(req, "", 0),
    });
  }
  if (url.pathname.startsWith("/api/admin/") && !isAdminRequest(req)) {
    return sendJson(res, 401, { error: "Entre na conta administrativa para continuar." });
  }
  if (url.pathname === "/api/admin/registrations" && method === "GET") {
    const rows = await all("SELECT id, name, apartment, status, counted, companions_json, rateio_paid, created_at FROM registrations WHERE status != 'cancelled' ORDER BY status DESC, created_at ASC, id ASC");
    return sendJson(res, 200, { registrations: rows.map(adminRegistration), ratePerPerson: RATEIO_PER_PERSON });
  }
  if (url.pathname === "/api/admin/food" && method === "GET") {
    const rows = await all(`
      SELECT food_items.id, food_items.name, food_items.apartment, food_items.item,
        food_items.people, food_items.registration_id, food_items.created_at
      FROM food_items
      LEFT JOIN registrations ON registrations.id = food_items.registration_id
      WHERE food_items.registration_id IS NULL OR registrations.status != 'cancelled'
      ORDER BY food_items.created_at DESC, food_items.id DESC
    `);
    return sendJson(res, 200, { items: rows });
  }
  if (url.pathname === "/api/admin/food" && method === "POST") {
    try {
      return sendJson(res, 201, await createFood(await readJson(req), ""));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (url.pathname === "/api/admin/registrations/clear" && method === "POST") {
    const transaction = await db.transaction("write");
    try {
      await run("DELETE FROM food_items WHERE registration_id IS NOT NULL", [], transaction);
      await run("DELETE FROM registrations", [], transaction);
      await transaction.commit();
    } catch (error) {
      if (!transaction.closed) await transaction.rollback();
      throw error;
    } finally {
      transaction.close();
    }
    broadcast("registrations", { changed: true });
    broadcast("food", { changed: true });
    return sendJson(res, 200, { cleared: true });
  }
  const adminCancelMatch = url.pathname.match(/^\/api\/admin\/registrations\/(\d+)\/cancel$/);
  if (adminCancelMatch && method === "POST") {
    return sendJson(res, 200, await cancelRegistrationWithAuthorization(
      Number(adminCancelMatch[1]),
      "",
      true,
    ));
  }
  const adminRateioMatch = url.pathname.match(/^\/api\/admin\/registrations\/(\d+)\/rateio$/);
  if (adminRateioMatch && method === "POST") {
    const body = await readJson(req);
    const paid = body.paid ? 1 : 0;
    const result = await run(
      "UPDATE registrations SET rateio_paid = ?, updated_at = ? WHERE id = ? AND status != 'cancelled'",
      [paid, nowIso(), Number(adminRateioMatch[1])],
    );
    if (Number(result.rowsAffected) === 0) return sendJson(res, 404, { error: "Cadastro não encontrado." });
    return sendJson(res, 200, { id: Number(adminRateioMatch[1]), rateioPaid: Boolean(paid) });
  }
  const adminMoveMatch = url.pathname.match(/^\/api\/admin\/registrations\/(\d+)\/move$/);
  if (adminMoveMatch && method === "POST") {
    try {
      const body = await readJson(req);
      return sendJson(res, 200, await moveCompanion(
        Number(adminMoveMatch[1]),
        Number(body.companionIndex),
        Number(body.targetId),
      ));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const adminRegEditMatch = url.pathname.match(/^\/api\/admin\/registrations\/(\d+)$/);
  if (adminRegEditMatch && method === "PUT") {
    try {
      return sendJson(res, 200, await adminUpdateRegistration(Number(adminRegEditMatch[1]), await readJson(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (url.pathname === "/api/admin/expenses" && method === "GET") {
    const rows = await all("SELECT id, name, amount_cents, advance_cents, created_at FROM rateio_expenses ORDER BY created_at DESC, id DESC");
    return sendJson(res, 200, { expenses: rows.map(expenseRow) });
  }
  if (url.pathname === "/api/admin/expenses" && method === "POST") {
    try {
      return sendJson(res, 201, await createExpense(await readJson(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const adminExpenseMatch = url.pathname.match(/^\/api\/admin\/expenses\/(\d+)$/);
  if (adminExpenseMatch && method === "PUT") {
    try {
      return sendJson(res, 200, await updateExpense(Number(adminExpenseMatch[1]), await readJson(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (adminExpenseMatch && method === "DELETE") {
    try {
      return sendJson(res, 200, await deleteExpense(Number(adminExpenseMatch[1])));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (url.pathname === "/api/admin/sponsors" && method === "GET") {
    const rows = await all("SELECT id, name, amount_cents, created_at FROM rateio_sponsors ORDER BY created_at DESC, id DESC");
    return sendJson(res, 200, { sponsors: rows.map(sponsorRow) });
  }
  if (url.pathname === "/api/admin/sponsors" && method === "POST") {
    try {
      return sendJson(res, 201, await createSponsor(await readJson(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const adminSponsorMatch = url.pathname.match(/^\/api\/admin\/sponsors\/(\d+)$/);
  if (adminSponsorMatch && method === "PUT") {
    try {
      return sendJson(res, 200, await updateSponsor(Number(adminSponsorMatch[1]), await readJson(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (adminSponsorMatch && method === "DELETE") {
    try {
      return sendJson(res, 200, await deleteSponsor(Number(adminSponsorMatch[1])));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const adminFoodMatch = url.pathname.match(/^\/api\/admin\/food\/(\d+)$/);
  if (adminFoodMatch && method === "DELETE") {
    const result = await run("DELETE FROM food_items WHERE id = ?", [Number(adminFoodMatch[1])]);
    if (Number(result.rowsAffected) === 0) return sendJson(res, 404, { error: "Registro não encontrado." });
    broadcast("food", { changed: true });
    return sendJson(res, 200, { deleted: true });
  }
  if (url.pathname === "/api/status" && method === "GET") {
    const occupancy = await occupancyValue();
    const deviceIdHash = requestDeviceHash(req, false);
    const registrations = await all("SELECT * FROM registrations WHERE status != 'cancelled' ORDER BY status DESC, created_at ASC, id ASC");
    return sendJson(res, 200, {
      limit: OCCUPANCY_LIMIT,
      occupied: storageReady ? occupancy : null,
      available: storageReady ? OCCUPANCY_LIMIT - occupancy : null,
      inscriptionOpenAt: INSCRIPTION_OPEN_AT,
      registrationOpen: Date.now() >= INSCRIPTION_OPEN_AT,
      storageReady,
      confirmed: registrations.filter(row => row.status === "confirmed").map(row => publicRegistration(row, deviceIdHash)),
      waitlist: registrations.filter(row => row.status === "waitlist").map(row => publicRegistration(row, deviceIdHash)),
    });
  }
  if (url.pathname === "/api/registrations" && method === "POST") {
    if (Date.now() < INSCRIPTION_OPEN_AT) return sendJson(res, 403, { error: "As inscrições abrem em 16/12/2026, às 09h." });
    try {
      const body = await readJson(req);
      return sendJson(res, 201, await createRegistration(body, requestDeviceHash(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const companionsMatch = url.pathname.match(/^\/api\/registrations\/(\d+)\/companions$/);
  if (companionsMatch && method === "GET") {
    const row = await one("SELECT companions_json, counted FROM registrations WHERE id = ? AND status != 'cancelled'", [Number(companionsMatch[1])]);
    if (!row) return sendJson(res, 404, { error: "Cadastro nao encontrado." });
    return sendJson(res, 200, {
      companions: JSON.parse(row.companions_json || "[]"),
      companionCount: Math.max(row.counted - 1, 0),
    });
  }
  const registrationMatch = url.pathname.match(/^\/api\/registrations\/(\d+)$/);
  if (registrationMatch && method === "PUT") {
    try {
      const body = await readJson(req);
      return sendJson(res, 200, await updateRegistration(Number(registrationMatch[1]), body, requestDeviceHash(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const cancelMatch = url.pathname.match(/^\/api\/registrations\/(\d+)\/cancel$/);
  if (cancelMatch && method === "POST") {
    try {
      return sendJson(res, 200, await cancelRegistration(Number(cancelMatch[1]), requestDeviceHash(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (url.pathname === "/api/food" && method === "GET") {
    const rows = await all(`
      SELECT food_items.*
      FROM food_items
      LEFT JOIN registrations ON registrations.id = food_items.registration_id
      WHERE food_items.registration_id IS NULL OR registrations.status != 'cancelled'
      ORDER BY food_items.created_at DESC, food_items.id DESC
    `);
    const deviceIdHash = requestDeviceHash(req, false);
    return sendJson(res, 200, { storageReady, items: rows.map(row => publicFood(row, deviceIdHash)) });
  }
  if (url.pathname === "/api/food" && method === "POST") {
    try {
      return sendJson(res, 201, await createFoodForDevice(await readJson(req), requestDeviceHash(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const foodMatch = url.pathname.match(/^\/api\/food\/(\d+)$/);
  if (foodMatch && method === "PUT") {
    try { const body = await readJson(req); return sendJson(res, 200, await updateFood(Number(foodMatch[1]), body, requestDeviceHash(req))); }
    catch (error) { if (error.status) return sendJson(res, error.status, { error: error.message }); throw error; }
  }
  if (foodMatch && method === "DELETE") {
    try { return sendJson(res, 200, await deleteFood(Number(foodMatch[1]), requestDeviceHash(req))); }
    catch (error) { if (error.status) return sendJson(res, error.status, { error: error.message }); throw error; }
  }
  if (url.pathname === "/api/events" && method === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(": connected\n\n");
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
    return;
  }
  return sendJson(res, 404, { error: "Endpoint nao encontrado." });
}

const PRIMARY_HOST = "reveillon-breeze-2026-27.vercel.app";
const LEGACY_HOSTS = new Set(["breeze-reveillon-2027.vercel.app"]);

const server = http.createServer(async (req, res) => {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (LEGACY_HOSTS.has(host)) {
    res.writeHead(308, { Location: `https://${PRIMARY_HOST}${req.url}`, "Cache-Control": "no-store" });
    return res.end();
  }
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    await databaseReady;
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else serveStatic(req, res, url.pathname === "/admin" || url.pathname === "/admin/" ? "/admin.html" : url.pathname);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: "Erro interno do servidor." });
  }
});

if (require.main === module) {
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Reveillon Breeze rodando em http://localhost:${PORT}`);
  });
}

module.exports = server;
