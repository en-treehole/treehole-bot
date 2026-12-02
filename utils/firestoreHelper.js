const admin = require('firebase-admin');

/**
 * 遞迴過濾物件中的 null 與 undefined，確保寫入 Firestore 絕對安全
 */
function sanitizeData(data) {
  if (Array.isArray(data)) {
    return data
      .filter(item => item !== null && item !== undefined)
      .map(item => (typeof item === 'object' ? sanitizeData(item) : item));
  }

  if (
    data !== null &&
    typeof data === 'object' &&
    !(data instanceof Date) &&
    !(data instanceof admin.firestore.Timestamp)
  ) {
    const cleaned = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== null && value !== undefined) {
        cleaned[key] = typeof value === 'object' ? sanitizeData(value) : value;
      }
    }
    return cleaned;
  }

  return data;
}

/**
 * 依據 createdAt 進行小寫鍵值去重（保留最新版本）
 */
function deduplicateByLowerKey(records, keyField) {
  const map = new Map();
  for (const record of records) {
    if (!record || !record[keyField]) continue;
    const normalizedKey = String(record[keyField]).trim().toLowerCase();
    const existing = map.get(normalizedKey);
    const currentTs = record.createdAt?._seconds || record.createdAt || 0;
    const existingTs = existing?.createdAt?._seconds || existing?.createdAt || 0;

    if (!existing || currentTs >= existingTs) {
      map.set(normalizedKey, record);
    }
  }
  return Array.from(map.values());
}

module.exports = {
  sanitizeData,
  deduplicateByLowerKey
};
