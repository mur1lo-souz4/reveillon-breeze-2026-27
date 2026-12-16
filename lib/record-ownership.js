function canManageRecord(record, deviceIdHash) {
  return Boolean(deviceIdHash && record.device_id_hash === deviceIdHash);
}

module.exports = { canManageRecord };
