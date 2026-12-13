const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const DATABASE_PATH = process.env.DATABASE_PATH
  || (process.env.VERCEL ? path.join("/tmp", "reveillon.db") : path.join(__dirname, "data", "reveillon.db"));
const PUBLIC_DIR = path.join(__dirname, "public");
const INSCRIPTION_OPEN_AT = process.env.INSCRIPTION_OPEN_AT
  ? new Date(process.env.INSCRIPTION_OPEN_AT).getTime()
  : new Date("2026-12-13T16:00:00-03:00").getTime();
const OCCUPANCY_LIMIT = 80;

fs.mkdirSync(path.dirname(DATABASE_PATH), { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });
const db = new DatabaseSync(DATABASE_PATH);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");

db.exec(`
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
    companions_json TEXT NOT NULL DEFAULT '[]'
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
    registration_id INTEGER REFERENCES registrations(id)
  );
  CREATE INDEX IF NOT EXISTS food_items_created ON food_items(created_at, id);
`);

function addColumnIfMissing(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(item => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

addColumnIfMissing("registrations", "companions_json", "TEXT NOT NULL DEFAULT '[]'");
addColumnIfMissing("food_items", "registration_id", "INTEGER REFERENCES registrations(id)");
db.exec("CREATE INDEX IF NOT EXISTS food_items_registration ON food_items(registration_id)");

const createStatements = {
  insertRegistration: db.prepare("INSERT INTO registrations (name, apartment, adults, children_under5, children_5_plus, counted, status, edit_token_hash, created_at, updated_at, companions_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
  insertRegistrationFood: db.prepare("INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at, registration_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"),
  occupancy: db.prepare("SELECT COALESCE(SUM(counted), 0) AS occupancy FROM registrations WHERE status = 'confirmed'"),
  waitlist: db.prepare("SELECT * FROM registrations WHERE status = 'waitlist' ORDER BY created_at ASC, id ASC"),
  byRegistrationId: db.prepare("SELECT * FROM registrations WHERE id = ?"),
  setStatus: db.prepare("UPDATE registrations SET status = ?, updated_at = ? WHERE id = ?"),
  deleteRegistration: db.prepare("DELETE FROM registrations WHERE id = ?"),
  insertFood: db.prepare("INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
};

function nowIso() {
  return new Date().toISOString();
}

function token() {
  return crypto.randomBytes(32).toString("hex");
}

function hashToken(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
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

function cleanText(value, max = 120) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, max);
}

function integerValue(value, minimum, maximum) {
  if (!Number.isInteger(Number(value))) return null;
  const number = Number(value);
  return number >= minimum && number <= maximum ? number : null;
}

function textLines(value, maxItems, maxLength) {
  if (typeof value !== "string" || !value.trim()) return [];
  const lines = value.split(/\r?\n/).map(line => cleanText(line, maxLength)).filter(Boolean);
  if (lines.length > maxItems) throw { status: 400, message: `Informe no maximo ${maxItems} itens por campo.` };
  return lines;
}

function publicRegistration(row) {
  return {
    id: row.id,
    name: row.name,
    apartment: row.apartment,
    companionsCount: Math.max(row.counted - 1, 0),
    counted: row.counted,
    status: row.status,
    createdAt: row.created_at,
  };
}

function publicFood(row) {
  return { id: row.id, name: row.name, apartment: row.apartment, item: row.item, people: row.people, createdAt: row.created_at };
}

function occupancyValue() {
  return Number(db.prepare("SELECT COALESCE(SUM(counted), 0) AS occupancy FROM registrations WHERE status = 'confirmed'").get().occupancy);
}

const sseClients = new Set();
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) client.write(payload);
}

function promoteWaitlist() {
  let occupancy = occupancyValue();
  const candidates = db.prepare("SELECT * FROM registrations WHERE status = 'waitlist' ORDER BY created_at ASC, id ASC").all();
  const promoted = [];
  const timestamp = nowIso();
  for (const candidate of candidates) {
    if (occupancy + candidate.counted > OCCUPANCY_LIMIT) break;
    db.prepare("UPDATE registrations SET status = 'confirmed', updated_at = ? WHERE id = ?").run(timestamp, candidate.id);
    occupancy += candidate.counted;
    promoted.push(candidate.id);
  }
  return promoted;
}

function createRegistration(body) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  if (!name || !apartment) throw { status: 400, message: "Informe nome e Apto/Torre." };
  const companions = textLines(body.companions, 79, 100);
  const foodItems = textLines(body.foodItems, 10, 200);
  const counted = companions.length + 1;
  if (counted > OCCUPANCY_LIMIT) throw { status: 400, message: "Um cadastro individual nao pode ter mais de 80 vagas contabilizadas." };
  const editToken = token();
  const timestamp = nowIso();
  db.exec("BEGIN IMMEDIATE");
  let id;
  const foodItemIds = [];
  try {
    const occupancy = occupancyValue();
    const status = occupancy + counted <= OCCUPANCY_LIMIT ? "confirmed" : "waitlist";
    const result = createStatements.insertRegistration.run(name, apartment, 1, 0, 0, counted, status, hashToken(editToken), timestamp, timestamp, JSON.stringify(companions));
    id = Number(result.lastInsertRowid);
    for (const item of foodItems) {
      const foodResult = createStatements.insertRegistrationFood.run(name, apartment, item, counted, hashToken(editToken), timestamp, timestamp, id);
      foodItemIds.push(Number(foodResult.lastInsertRowid));
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  broadcast("registrations", { changed: true });
  if (foodItemIds.length) broadcast("food", { changed: true });
  return { id, status: db.prepare("SELECT status FROM registrations WHERE id = ?").get(id).status, editToken, foodItemIds };
}

function cancelRegistration(id, editToken) {
  if (!editToken) throw { status: 401, message: "Codigo de cancelamento necessario." };
  const expectedHash = hashToken(editToken);
  const timestamp = nowIso();
  let promoted;
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = createStatements.byRegistrationId.get(id);
    if (!row) throw { status: 404, message: "Cadastro nao encontrado." };
    if (row.edit_token_hash !== expectedHash) throw { status: 403, message: "Codigo de cancelamento invalido." };
    if (row.status === "cancelled") throw { status: 409, message: "Cadastro ja cancelado." };
    createStatements.setStatus.run("cancelled", timestamp, id);
    promoted = promoteWaitlist();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  broadcast("registrations", { changed: true, promoted });
  broadcast("food", { changed: true });
  return { cancelled: true, promoted };
}

function createFood(body) {
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  const item = cleanText(body.item, 200);
  const people = integerValue(body.people, 1, 80);
  if (!name || !apartment || !item || people === null) throw { status: 400, message: "Preencha todos os campos da lista de comidas e bebidas." };
  const editToken = token();
  const timestamp = nowIso();
  const result = db.prepare("INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(name, apartment, item, people, hashToken(editToken), timestamp, timestamp);
  broadcast("food", { changed: true });
  return { id: Number(result.lastInsertRowid), editToken };
}

function updateFood(id, body, editToken) {
  if (!editToken) throw { status: 401, message: "Codigo de acesso necessario." };
  const row = db.prepare("SELECT * FROM food_items WHERE id = ?").get(id);
  if (!row) throw { status: 404, message: "Registro nao encontrado." };
  if (row.edit_token_hash !== hashToken(editToken)) throw { status: 403, message: "Codigo de acesso invalido." };
  const name = cleanText(body.name, 100);
  const apartment = cleanText(body.apartment, 60);
  const item = cleanText(body.item, 200);
  const people = integerValue(body.people, 1, 80);
  if (!name || !apartment || !item || people === null) throw { status: 400, message: "Preencha todos os campos corretamente." };
  db.prepare("UPDATE food_items SET name = ?, apartment = ?, item = ?, people = ?, updated_at = ? WHERE id = ?").run(name, apartment, item, people, nowIso(), id);
  broadcast("food", { changed: true });
  return { updated: true };
}

function deleteFood(id, editToken) {
  if (!editToken) throw { status: 401, message: "Codigo de acesso necessario." };
  const row = db.prepare("SELECT * FROM food_items WHERE id = ?").get(id);
  if (!row) throw { status: 404, message: "Registro nao encontrado." };
  if (row.edit_token_hash !== hashToken(editToken)) throw { status: 403, message: "Codigo de acesso invalido." };
  db.prepare("DELETE FROM food_items WHERE id = ?").run(id);
  broadcast("food", { changed: true });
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
  if (url.pathname === "/api/status" && method === "GET") {
    const occupancy = occupancyValue();
    const registrations = db.prepare("SELECT * FROM registrations WHERE status != 'cancelled' ORDER BY status DESC, created_at ASC, id ASC").all();
    return sendJson(res, 200, {
      limit: OCCUPANCY_LIMIT,
      occupied: occupancy,
      available: OCCUPANCY_LIMIT - occupancy,
      inscriptionOpenAt: INSCRIPTION_OPEN_AT,
      registrationOpen: Date.now() >= INSCRIPTION_OPEN_AT,
      confirmed: registrations.filter(row => row.status === "confirmed").map(publicRegistration),
      waitlist: registrations.filter(row => row.status === "waitlist").map(publicRegistration),
    });
  }
  if (url.pathname === "/api/registrations" && method === "POST") {
    if (Date.now() < INSCRIPTION_OPEN_AT) return sendJson(res, 403, { error: "As inscricoes abrem em 13/12/2026, as 16h." });
    try {
      const body = await readJson(req);
      return sendJson(res, 201, createRegistration(body));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const companionsMatch = url.pathname.match(/^\/api\/registrations\/(\d+)\/companions$/);
  if (companionsMatch && method === "GET") {
    const row = db.prepare("SELECT companions_json, counted FROM registrations WHERE id = ? AND status != 'cancelled'").get(Number(companionsMatch[1]));
    if (!row) return sendJson(res, 404, { error: "Cadastro nao encontrado." });
    return sendJson(res, 200, {
      companions: JSON.parse(row.companions_json || "[]"),
      companionCount: Math.max(row.counted - 1, 0),
    });
  }
  const cancelMatch = url.pathname.match(/^\/api\/registrations\/(\d+)\/cancel$/);
  if (cancelMatch && method === "POST") {
    try {
      const body = await readJson(req);
      return sendJson(res, 200, cancelRegistration(Number(cancelMatch[1]), body.editToken));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  if (url.pathname === "/api/food" && method === "GET") {
    const rows = db.prepare(`
      SELECT food_items.*
      FROM food_items
      LEFT JOIN registrations ON registrations.id = food_items.registration_id
      WHERE food_items.registration_id IS NULL OR registrations.status != 'cancelled'
      ORDER BY food_items.created_at DESC, food_items.id DESC
    `).all();
    return sendJson(res, 200, { items: rows.map(publicFood) });
  }
  if (url.pathname === "/api/food" && method === "POST") {
    try {
      return sendJson(res, 201, createFood(await readJson(req)));
    } catch (error) {
      if (error.status) return sendJson(res, error.status, { error: error.message });
      throw error;
    }
  }
  const foodMatch = url.pathname.match(/^\/api\/food\/(\d+)$/);
  if (foodMatch && method === "PUT") {
    try { const body = await readJson(req); return sendJson(res, 200, updateFood(Number(foodMatch[1]), body, body.editToken)); }
    catch (error) { if (error.status) return sendJson(res, error.status, { error: error.message }); throw error; }
  }
  if (foodMatch && method === "DELETE") {
    try { return sendJson(res, 200, deleteFood(Number(foodMatch[1]), (await readJson(req)).editToken)); }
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else serveStatic(req, res, url.pathname);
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
