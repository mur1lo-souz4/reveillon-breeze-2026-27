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
      updated_at TEXT NOT NULL
    );
    CREATE TABLE food_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      apartment TEXT NOT NULL,
      item TEXT NOT NULL,
      people INTEGER NOT NULL,
      edit_token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  return { db, file };
}

test("contagem exclui menores de 5 anos e respeita o limite", () => {
  const { db, file } = openDatabase();
  const insert = db.prepare("INSERT INTO registrations (name, apartment, adults, children_under5, children_5_plus, counted, status, edit_token_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const occupancy = db.prepare("SELECT COALESCE(SUM(counted), 0) AS total FROM registrations WHERE status = 'confirmed'");
  const now = new Date().toISOString();

  const register = (adults, under5, plus5) => {
    const counted = adults + plus5;
    const total = occupancy.get().total;
    const status = total + counted <= 80 ? "confirmed" : "waitlist";
    insert.run("Morador", "104 Wood", adults, under5, plus5, counted, status, "hash", now, now);
  };

  register(40, 8, 40);
  assert.equal(occupancy.get().total, 80);
  register(1, 10, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM registrations WHERE status = 'waitlist'").get().total, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM registrations WHERE status = 'confirmed'").get().total, 1);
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
