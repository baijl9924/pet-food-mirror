const express = require('express');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');
const config = require('./config/env');
const { authMiddleware, signToken } = require('./middleware/auth');
const profileRoutes = require('./routes/profile');
const analyzeRoutes = require('./routes/analyze');
const recipeRoutes = require('./routes/recipe');
const agentRoutes = require('./routes/agent');
const rulesRoutes = require('./routes/rules');
const { createMcpRouter } = require('./mcp/mcpServer');
const alipayOAuth = require('./services/alipayOAuth');

const app = express();

if (process.env.TRUST_PROXY !== 'false') {
  app.set('trust proxy', 1);
}

// 安全响应头（含 CSP 防护）
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'"
  );
  next();
});

const rateBucket = new Map();
const MAX_RATE_KEYS = 10000;
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBucket.entries()) {
    if (now > v.resetAt) rateBucket.delete(k);
  }
}, 60000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

function rateLimiter({ windowMs = 60000, max = 30, skipPaths = [] } = {}) {
  return (req, res, next) => {
    if (config.nodeEnv === 'test') return next();
    if (skipPaths.includes(req.path)) return next();
    const identity = (req.user && req.user.userId) || req.ip || 'local';
    const key = `${identity}:${req.baseUrl}`;
    const now = Date.now();
    if (rateBucket.size >= MAX_RATE_KEYS && !rateBucket.has(key)) {
      const oldestKey = rateBucket.keys().next().value;
      rateBucket.delete(oldestKey);
    }
    const entry = rateBucket.get(key) || { count: 0, resetAt: now + windowMs };
    if (now > entry.resetAt) {
      entry.count = 0;
      entry.resetAt = now + windowMs;
    }
    entry.count += 1;
    rateBucket.set(key, entry);
    if (entry.count > max) {
      return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: '请求过于频繁，请稍后再试。' });
    }
    return next();
  };
}

// 生产环境收敛 CORS 域名，开发/沙箱环境允许本地调试
const corsOrigin = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
  : config.nodeEnv === 'production'
    ? false
    : true;
app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// 本地演示 H5 沙盒（生产环境默认关闭，避免未授权访问；如需开启请设 ENABLE_DEMO_SANDBOX=true）
if (config.nodeEnv !== 'production' || process.env.ENABLE_DEMO_SANDBOX === 'true') {
  app.use(express.static(path.join(__dirname, '../public')));
}

app.get('/health', (_req, res) => {
  if (config.nodeEnv === 'production') {
    return res.json({ ok: true, service: 'pet-food-mirror', version: '6.0.0' });
  }
  return res.json({
    ok: true,
    service: 'pet-food-mirror',
    version: '6.0.0',
    qwen_configured: Boolean(config.dashscope.apiKey),
    mcp_endpoint: '/api/mcp',
    agent_endpoint: '/api/agent/chat',
  });
});

// 游客会话：生产环境可按需禁用，开发/公开演示环境允许直接体验
app.post('/api/auth/guest', rateLimiter({ max: 10 }), (_req, res) => {
  if (config.nodeEnv === 'production') {
    return res.status(403).json({
      ok: false,
      code: 'GUEST_DISABLED_IN_PROD',
      error: '生产环境已关闭游客会话，请通过支付宝小程序授权登录。',
    });
  }
  const userId = `guest_${crypto.randomBytes(6).toString('hex')}`;
  const token = signToken({ userId, provider: 'guest' });
  return res.json({ ok: true, data: { user_id: userId, token } });
});

// 支付宝小程序登录：生产环境必须已配置支付宝应用凭据并走官方 OAuth 校验，禁止任意字符串哈希伪造身份
app.post('/api/auth/alipay-login', rateLimiter({ max: 15 }), async (req, res, next) => {
  try {
    const { auth_code } = req.body || {};
    if (!auth_code || typeof auth_code !== 'string' || auth_code.length < 6) {
      return res.status(400).json({ ok: false, error: '缺少有效的支付宝 auth_code' });
    }
    if (config.nodeEnv === 'production') {
      const oauthRes = await alipayOAuth.exchangeAlipayAuthCode(auth_code);
      if (!oauthRes.ok) {
        const status = oauthRes.code === 'ALIPAY_OAUTH_NOT_CONFIGURED' ? 501 : 401;
        return res.status(status).json({ ok: false, code: oauthRes.code, error: oauthRes.error });
      }
      const userId = `ap_${oauthRes.open_id}`;
      const token = signToken({ userId, provider: 'alipay' });
      return res.json({ ok: true, data: { user_id: userId, token } });
    }
    const hash = crypto.createHash('sha256').update(auth_code).digest('hex').slice(0, 16);
    const userId = `ap_${hash}`;
    const token = signToken({ userId, provider: 'alipay_sandbox' });
    return res.json({ ok: true, data: { user_id: userId, token } });
  } catch (err) {
    return next(err);
  }
});

app.use('/api/rules', rateLimiter({ max: 60 }), rulesRoutes);
app.use('/api/pet', authMiddleware, rateLimiter({ max: 40 }), profileRoutes);
app.use('/api/food', authMiddleware, rateLimiter({ max: 25 }), analyzeRoutes);
app.use('/api/recipe', authMiddleware, rateLimiter({ max: 25 }), recipeRoutes);
app.use('/api/agent', authMiddleware, rateLimiter({ max: 30 }), agentRoutes);
app.use('/api/mcp', rateLimiter({ max: 60 }), createMcpRouter());

app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      error: '图片体积超过 4MB 限制，请压缩后再上传或直接拍摄配料表局部。',
    });
  }
  const msg = config.nodeEnv === 'production' ? '服务开小差了，请稍后重试' : err.message || 'Internal Server Error';
  return res.status(500).json({ ok: false, error: msg });
});

module.exports = app;
