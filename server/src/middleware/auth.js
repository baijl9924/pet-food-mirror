const crypto = require('crypto');
const config = require('../config/env');

const DEV_DEFAULT_SECRET = 'pfm_dev_secret_change_in_prod';
const TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET || DEV_DEFAULT_SECRET;

// 生产环境强制 Fail-Fast：禁止使用硬编码默认密钥或弱密钥启动
if (config.nodeEnv === 'production') {
  if (!process.env.AUTH_TOKEN_SECRET || TOKEN_SECRET === DEV_DEFAULT_SECRET || TOKEN_SECRET.length < 32) {
    throw new Error(
      '[FATAL] 生产环境必须配置长度 >= 32 位的 AUTH_TOKEN_SECRET 环境变量，禁止使用默认开发密钥启动。'
    );
  }
}

function base64UrlEncode(str) {
  return Buffer.from(str, 'utf8').toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url').toString('utf8');
}

function signToken(payload, ttlSeconds = 7 * 86400) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds }));
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(`${header}.${body}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(body));
    if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const verified = verifyToken(token);
    if (!verified || !verified.userId) {
      return res.status(401).json({ ok: false, code: 'INVALID_TOKEN', error: '会话已过期或无效，请重新登录。' });
    }
    req.user = { userId: verified.userId, provider: verified.provider || 'token' };
    return next();
  }

  if (config.nodeEnv === 'production') {
    return res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      error: '请先通过支付宝授权登录获取有效会话凭证。',
    });
  }

  const fallbackId = String((req.body && req.body.user_id) || (req.query && req.query.user_id) || 'default_user').trim();
  req.user = { userId: fallbackId || 'default_user', provider: 'dev_fallback' };
  return next();
}

module.exports = {
  signToken,
  verifyToken,
  authMiddleware,
};
