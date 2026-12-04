const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
    users: {},
    pets: {},
    history: [],
    history_by_user: {},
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

function hashPassword(password, saltHex = null) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const actualHex = crypto.scryptSync(String(password), salt, 32).toString('hex');
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function migrateGuestDataInDb(db, guestUserId, targetUserId) {
  if (!guestUserId || !String(guestUserId).startsWith('guest_') || guestUserId === targetUserId) {
    return { migrated_pets: 0, migrated_history: 0 };
  }
  let migratedPets = 0;
  for (const pet of Object.values(db.pets || {})) {
    if (pet && pet.user_id === guestUserId) {
      pet.user_id = targetUserId;
      migratedPets += 1;
    }
  }
  let migratedHistory = 0;
  if (!db.history_by_user || typeof db.history_by_user !== 'object') db.history_by_user = {};
  const guestHist = Array.isArray(db.history_by_user[guestUserId]) ? db.history_by_user[guestUserId] : [];
  if (guestHist.length > 0) {
    const targetHist = Array.isArray(db.history_by_user[targetUserId]) ? db.history_by_user[targetUserId] : [];
    const merged = [...guestHist.map((h) => ({ ...h, user_id: targetUserId })), ...targetHist];
    db.history_by_user[targetUserId] = merged.slice(0, 50);
    delete db.history_by_user[guestUserId];
    migratedHistory = guestHist.length;
  }
  return { migrated_pets: migratedPets, migrated_history: migratedHistory };
}

function normalizeAccount(account = '') {
  return String(account || '').trim().toLowerCase();
}

function registerUser({ account, password, nickname = '', guestUserId = null }) {
  const normAccount = normalizeAccount(account);
  return withWriteLock((db) => {
    if (!db.users || typeof db.users !== 'object') db.users = {};
    if (db.users[normAccount]) {
      return { ok: false, status: 409, code: 'ACCOUNT_EXISTS', error: '该账号已被注册，请直接登录或换一个账号名。' };
    }
    const userId = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const cleanNick = String(nickname || '').trim().slice(0, 20) || String(account).trim().slice(0, 20);
    const user = {
      user_id: userId,
      account: normAccount,
      nickname: cleanNick,
      password_hash: hashPassword(password),
      created_at: new Date().toISOString(),
    };
    db.users[normAccount] = user;
    const migration = migrateGuestDataInDb(db, guestUserId, userId);
    return {
      ok: true,
      user: { user_id: user.user_id, account: user.account, nickname: user.nickname },
      ...migration,
    };
  });
}

function loginUser({ account, password, guestUserId = null, mergeGuest = true }) {
  const normAccount = normalizeAccount(account);
  return withWriteLock((db) => {
    const user = db.users && db.users[normAccount];
    if (!user || !verifyPassword(password, user.password_hash)) {
      return { ok: false, status: 401, code: 'INVALID_CREDENTIALS', error: '账号或密码不正确，请检查后再试。' };
    }
    const migration = mergeGuest
      ? migrateGuestDataInDb(db, guestUserId, user.user_id)
      : { migrated_pets: 0, migrated_history: 0 };
    return {
      ok: true,
      user: { user_id: user.user_id, account: user.account, nickname: user.nickname },
      ...migration,
    };
  });
}

function getUserById(userId) {
  const db = readDb();
  const users = Object.values(db.users || {});
  const found = users.find((u) => u && u.user_id === userId);
  if (!found) return null;
  return { user_id: found.user_id, account: found.account, nickname: found.nickname };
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
  getCachedOffProduct,
  setCachedOffProduct,
  registerUser,
  loginUser,
  getUserById,
};
