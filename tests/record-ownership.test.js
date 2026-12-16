const test = require("node:test");
const assert = require("node:assert/strict");
const { canManageRecord } = require("../lib/record-ownership");

test("o mesmo dispositivo gerencia o registro sem chave", () => {
  const record = { device_id_hash: "device-a", edit_token_hash: "key-a" };

  assert.equal(canManageRecord(record, "device-a"), true);
  assert.equal(canManageRecord(record, "device-b"), false);
  assert.equal(canManageRecord(record, ""), false);
});

test("registros sem dispositivo associado não são gerenciáveis por outros dispositivos", () => {
  const legacyRecord = { device_id_hash: "", edit_token_hash: "key-a" };

  assert.equal(canManageRecord(legacyRecord, "device-a"), false);
});
