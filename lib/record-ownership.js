function canManageRecord(record, deviceIdHash, editTokenHash) {
  return Boolean(
    deviceIdHash
    && editTokenHash
    && (!record.device_id_hash || record.device_id_hash === deviceIdHash)
    && record.edit_token_hash === editTokenHash,
  );
}

module.exports = { canManageRecord };
