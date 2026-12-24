const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function openDatabase() {
  const file = path.join(process.env.TEMP || ".", `breeze-core-${process.pid}-${Math.random()}.db`);
  fs.rmSync(file, { force: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      apartment TEXT NOT NULL,
      adults INTEGER NOT NULL,
      children_under5 INTEGER NOT NULL,
      children_5_plus INTEGER NOT NULL,
      counted INTEGER NOT NULL,
      status TEXT NOT NULL,
      edit_token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      companions_json TEXT NOT NULL DEFAULT '[]',
      device_id_hash TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE food_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      apartment TEXT NOT NULL,
      item TEXT NOT NULL,
      people INTEGER NOT NULL,
      edit_token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      registration_id INTEGER REFERENCES registrations(id),
      device_id_hash TEXT NOT NULL DEFAULT ''
    );
  `);
  return { db, file };
}

test("responsavel e acompanhantes contam para o limite de vagas", () => {
  const { db, file } = openDatabase();
  const insert = db.prepare("INSERT INTO registrations (name, apartment, adults, children_under5, children_5_plus, counted, status, edit_token_hash, created_at, updated_at, companions_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const occupancy = db.prepare("SELECT COALESCE(SUM(counted), 0) AS total FROM registrations WHERE status = 'confirmed'");
  const now = new Date().toISOString();

  const register = companions => {
    const counted = companions.length + 1;
    const total = occupancy.get().total;
    const status = total + counted <= 80 ? "confirmed" : "waitlist";
    insert.run("Morador", "104 Wood", 1, 0, 0, counted, status, "hash", now, now, JSON.stringify(companions));
  };

  register(Array.from({ length: 79 }, (_, index) => `Acompanhante ${index + 1}`));
  assert.equal(occupancy.get().total, 80);
  register([]);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM registrations WHERE status = 'waitlist'").get().total, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM registrations WHERE status = 'confirmed'").get().total, 1);
  assert.equal(db.prepare("SELECT json_array_length(companions_json) AS total FROM registrations WHERE status = 'confirmed'").get().total, 79);
  db.close();
  fs.rmSync(file, { force: true });
});

test("cancelamento promove apenas o primeiro grupo que cabe na vaga", () => {
  const { db, file } = openDatabase();
  const insert = db.prepare("INSERT INTO registrations (name, apartment, adults, children_under5, children_5_plus, counted, status, edit_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const now = new Date().toISOString();
  insert.run("Confirmado", "101", 70, 0, 0, 70, "confirmed", "a", now, now);
  insert.run("Espera 1", "102", 5, 0, 0, 5, "waitlist", "b", now, now);
  insert.run("Espera 2", "103", 2, 0, 0, 2, "waitlist", "c", now, now);

  db.exec("BEGIN");
  db.prepare("UPDATE registrations SET status = 'cancelled' WHERE id = 1").run();
  db.exec("COMMIT");

  let occupancy = db.prepare("SELECT COALESCE(SUM(counted), 0) AS total FROM registrations WHERE status = 'confirmed'").get().total;
  assert.equal(occupancy, 0);

  db.exec("BEGIN");
  try {
    const vacancy = 80 - occupancy;
    const first = db.prepare("SELECT * FROM registrations WHERE status = 'waitlist' ORDER BY created_at ASC, id ASC").get();
    if (first && first.counted <= vacancy) {
      db.prepare("UPDATE registrations SET status = 'confirmed' WHERE id = ?").run(first.id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  occupancy = db.prepare("SELECT COALESCE(SUM(counted), 0) AS total FROM registrations WHERE status = 'confirmed'").get().total;
  assert.equal(occupancy, 5);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM registrations WHERE status = 'waitlist'").get().total, 1);
  db.close();
  fs.rmSync(file, { force: true });
});

test("comidas e bebidas permite cadastrar editar e excluir", () => {
  const { db, file } = openDatabase();
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const id = insert.run("Adriane", "104 Wood", "Lasanha", 2, "hash", now, now).lastInsertRowid;
  db.prepare("UPDATE food_items SET item = 'Lasanha de frango' WHERE id = ?").run(id);
  assert.equal(db.prepare("SELECT item FROM food_items WHERE id = ?").get(id).item, "Lasanha de frango");
  db.prepare("DELETE FROM food_items WHERE id = ?").run(id);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM food_items").get().total, 0);
  db.close();
  fs.rmSync(file, { force: true });
});

test("comidas da inscricao ficam associadas ao grupo e somem ao cancelar", () => {
  const { db, file } = openDatabase();
  const now = new Date().toISOString();
  const registration = db.prepare(`
    INSERT INTO registrations (name, apartment, adults, children_under5, children_5_plus, counted, status, edit_token_hash, created_at, updated_at, companions_json)
    VALUES (?, ?, 1, 0, 0, ?, 'confirmed', ?, ?, ?, ?)
  `).run("Morador", "104 Wood", 3, "hash", now, now, JSON.stringify(["Acompanhante 1", "Acompanhante 2"]));
  db.prepare(`
    INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at, registration_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run("Morador", "104 Wood", "Lasanha", 3, "hash", now, now, registration.lastInsertRowid);

  const visibleFoods = () => db.prepare(`
    SELECT food_items.item, food_items.people
    FROM food_items
    LEFT JOIN registrations ON registrations.id = food_items.registration_id
    WHERE food_items.registration_id IS NULL OR registrations.status != 'cancelled'
  `).all();
  const activeItems = visibleFoods();
  assert.equal(activeItems.length, 1);
  assert.equal(activeItems[0].item, "Lasanha");
  assert.equal(activeItems[0].people, 3);
  db.prepare("UPDATE registrations SET status = 'cancelled' WHERE id = ?").run(registration.lastInsertRowid);
  assert.equal(visibleFoods().length, 0);
  db.close();
  fs.rmSync(file, { force: true });
});

test("limite de dois por item conta de forma ativa e sem diferenciar maiusculas", () => {
  const { db, file } = openDatabase();
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT INTO food_items (name, apartment, item, people, edit_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)");

  // Mesma contagem usada por assertFoodItemAvailable no server.js.
  const countItem = item => db.prepare(`
    SELECT COUNT(*) AS total
    FROM food_items
    LEFT JOIN registrations ON registrations.id = food_items.registration_id
    WHERE (food_items.registration_id IS NULL OR registrations.status != 'cancelled')
      AND lower(trim(food_items.item)) = lower(trim(?))
  `).get(item).total;

  assert.equal(countItem("Lasanha"), 0);
  insert.run("Ana", "101", "Lasanha", 1, "hash", now, now);
  insert.run("Bia", "102", " lasanha ", 1, "hash", now, now); // variacao de caixa/espacos
  assert.equal(countItem("LASANHA"), 2, "deve atingir o limite ignorando caixa e espacos");

  // Item diferente nao conta no limite da Lasanha.
  insert.run("Caio", "103", "Vinho", 1, "hash", now, now);
  assert.equal(countItem("Lasanha"), 2);
  assert.equal(countItem("Vinho"), 1);

  db.close();
  fs.rmSync(file, { force: true });
});
