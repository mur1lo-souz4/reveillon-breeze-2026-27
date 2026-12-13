const test = require("node:test");
const assert = require("node:assert/strict");
const { canManageRecord } = require("../lib/record-ownership");

test("exige a chave individual mesmo no dispositivo que criou o registro", () => {
  const record = { device_id_hash: "device-a", edit_token_hash: "key-a" };

  assert.equal(canManageRecord(record, "device-a", "key-a"), true);
  assert.equal(canManageRecord(record, "device-a", ""), false);
  assert.equal(canManageRecord(record, "device-a", "key-b"), false);
});

test("nega outro dispositivo e permite migrar registro antigo com a chave correta", () => {
  const record = { device_id_hash: "device-a", edit_token_hash: "key-a" };
  const legacyRecord = { device_id_hash: "", edit_token_hash: "key-a" };

  assert.equal(canManageRecord(record, "device-b", "key-a"), false);
  assert.equal(canManageRecord(legacyRecord, "device-b", "key-a"), true);
  assert.equal(canManageRecord(legacyRecord, "device-b", ""), false);
});
