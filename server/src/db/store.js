const fs = require('fs');
const path = require('path');

let tmpSeq = 0;

function getDbFilePath() {
  if (process.env.PFM_DB_PATH) {
    return path.resolve(process.env.PFM_DB_PATH);
  }
  return path.join(__dirname, '../../data/store.json');
}

function getShanghaiDateStr(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function createEmptyDb() {
  return {
    pets: {},
    usage: {},
    subscriptions: {},
    orders: {},
    history: [],
    off_cache: {},
  };
}

function atomicWriteSync(dbFile, data) {
  tmpSeq += 1;
  const tmpFile = `${dbFile}.${process.pid}.${Date.now()}.${tmpSeq}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, dbFile);
}

function ensureStoreFile(dbFile) {
  const dir = path.dirname(dbFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(dbFile)) {
    atomicWriteSync(dbFile, createEmptyDb());
  }
}

function readDb() {
  const dbFile = getDbFilePath();
  ensureStoreFile(dbFile);
  const raw = fs.readFileSync(dbFile, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    return { ...createEmptyDb(), ...parsed };
  } catch (err) {
    const backup = `${dbFile}.corrupt.${Date.now()}.bak`;
    try {
      fs.copyFileSync(dbFile, backup);
    } catch {
      // ignore
    }
    throw new Error(`持久化文件损坏，已备份至 ${backup}: ${err.message}`);
  }
}

let writeQueue = Promise.resolve();
function withWriteLock(mutator) {
  const task = writeQueue.then(() => {
    const dbFile = getDbFilePath();
    const db = readDb();
    const result = mutator(db);
    atomicWriteSync(dbFile, db);
    return result;
  });
  writeQueue = task.catch(() => {});
  return task;
}

function getPet(petId) {
  const db = readDb();
  return db.pets[petId] || null;
}

function listPets(userId = 'default_user') {
  const db = readDb();
  return Object.values(db.pets).filter((p) => (p.user_id || 'default_user') === userId);
}

function savePet(pet) {
  return withWriteLock((db) => {
    db.pets[pet.pet_id] = pet;
    return pet;
  });
}

function deletePet(petId, userId) {
  return withWriteLock((db) => {
    const pet = db.pets[petId];
    if (!pet) return { ok: false, status: 404, error: '宠物档案不存在' };
    if ((pet.user_id || 'default_user') !== userId) {
      return { ok: false, status: 403, error: '无权删除他人的宠物档案' };
    }
    delete db.pets[petId];
    return { ok: true, deleted_pet_id: petId };
  });
}

function appendHistory(record) {
  return withWriteLock((db) => {
    if (!db.history_by_user || typeof db.history_by_user !== 'object') {
      db.history_by_user = {};
    }
    const uid = record.user_id || 'default_user';
    const list = Array.isArray(db.history_by_user[uid]) ? db.history_by_user[uid] : [];
    const entry = { ...record, created_at: new Date().toISOString() };
    list.unshift(entry);
    db.history_by_user[uid] = list.slice(0, 50);
    return entry;
  });
}

function listHistory(userId = 'default_user', limit = 20) {
  const db = readDb();
  const byUser = db.history_by_user && db.history_by_user[userId];
  if (Array.isArray(byUser)) {
    return byUser.slice(0, limit);
  }
  // 兼容旧格式数据
  return (db.history || []).filter((h) => (h.user_id || 'default_user') === userId).slice(0, limit);
}

function getSubscription(userId = 'default_user') {
  const db = readDb();
  return db.subscriptions[userId] || { user_id: userId, plan: 'free', active: false, remaining_times: 0 };
}

function saveSubscription(userId, sub) {
  return withWriteLock((db) => {
    db.subscriptions[userId] = { ...sub, user_id: userId, updated_at: new Date().toISOString() };
    return db.subscriptions[userId];
  });
}

function saveOrder(order) {
  return withWriteLock((db) => {
    db.orders[order.out_trade_no] = order;
    return order;
  });
}

function getOrder(outTradeNo) {
  const db = readDb();
  return db.orders[outTradeNo] || null;
}

function getDailyUsage(userId = 'default_user', dateStr = getShanghaiDateStr()) {
  const db = readDb();
  const key = `${userId}:${dateStr}`;
  return db.usage[key] || 0;
}

function incrementDailyUsage(userId = 'default_user', dateStr = getShanghaiDateStr()) {
  return withWriteLock((db) => {
    const key = `${userId}:${dateStr}`;
    db.usage[key] = (db.usage[key] || 0) + 1;
    return db.usage[key];
  });
}

function getCachedOffProduct(barcode) {
  const db = readDb();
  const entry = db.off_cache[barcode];
  if (!entry) return null;
  if (Date.now() > entry.expires_at) return null;
  return entry.data;
}

function setCachedOffProduct(barcode, data, ttlMs = 7 * 86400 * 1000) {
  return withWriteLock((db) => {
    const now = Date.now();
    // 顺手清理过期缓存条目，防止 store.json 无限膨胀
    for (const [k, v] of Object.entries(db.off_cache)) {
      if (!v || now > v.expires_at) {
        delete db.off_cache[k];
      }
    }
    db.off_cache[barcode] = { data, expires_at: now + ttlMs };
    return data;
  });
}

module.exports = {
  getShanghaiDateStr,
  withWriteLock,
  getPet,
  listPets,
  savePet,
  deletePet,
  appendHistory,
  listHistory,
  getSubscription,
  saveSubscription,
  saveOrder,
  getOrder,
  getDailyUsage,
  incrementDailyUsage,
  getCachedOffProduct,
  setCachedOffProduct,
};
