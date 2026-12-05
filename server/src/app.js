const express = require('express');
const path = require('path');
const crypto = require('crypto');
const cors = require('cors');
const config = require('./config/env');
const store = require('./db/store');
const { authMiddleware, signToken, verifyToken } = require('./middleware/auth');
const profileRoutes = require('./routes/profile');
const analyzeRoutes = require('./routes/analyze');
const recipeRoutes = require('./routes/recipe');
const agentRoutes = require('./routes/agent');
const rulesRoutes = require('./routes/rules');
const ttsRoutes = require('./routes/tts');
const vetRoutes = require('./routes/vet');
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
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self'"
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

// 安全 CORS 白名单：仅放行本站、本地调试以及支付宝大赛官方托管域名（*.qmuse.pub / *.qmuse.cn / *.alipay.com / *.alipayobjects.com）
const EXTRA_CORS_ORIGINS = new Set(
  String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/petfood\.cc\.cd$/i,
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
  /^https:\/\/([a-z0-9-]+\.)*qmuse\.pub$/i,
  /^https:\/\/([a-z0-9-]+\.)*qmuse\.cn$/i,
  /^https:\/\/([a-z0-9-]+\.)*alipay\.com$/i,
  /^https:\/\/([a-z0-9-]+\.)*alipayobjects\.com$/i,
];

function isAllowedCorsOrigin(origin) {
  if (!origin) return true; // 同源导航、curl、服务端 MCP 调用无 Origin 头
  const norm = String(origin).trim();
  if (EXTRA_CORS_ORIGINS.has(norm.toLowerCase())) return true;
  return ALLOWED_ORIGIN_PATTERNS.some((re) => re.test(norm));
}

// 严格拦截未授权第三方跨源直接调用 /api/*（OPTIONS 预检与正式请求均返回 403）
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !isAllowedCorsOrigin(origin)) {
    return res.status(403).json({
      ok: false,
      code: 'CORS_ORIGIN_FORBIDDEN',
      error: '未授权的跨域来源，仅允许本站与支付宝/QMuse官方托管域名调用。',
    });
  }
  return next();
});

app.use(
  cors({
    origin(origin, callback) {
      return callback(null, isAllowedCorsOrigin(origin));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'Mcp-Session-Id'],
    exposedHeaders: ['Mcp-Session-Id'],
    maxAge: 86400,
  })
);
app.use(express.json({ limit: '4mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// 静态 Web 界面托管：生产环境可通过 ENABLE_WEB_UI=true（或兼容 ENABLE_DEMO_SANDBOX=true）开启，与安全鉴权完全解耦
if (
  config.nodeEnv !== 'production' ||
  process.env.ENABLE_WEB_UI === 'true' ||
  process.env.ENABLE_DEMO_SANDBOX === 'true'
) {
  app.use(express.static(path.join(__dirname, '../public')));
}

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="10" fill="#FB8500"/><circle cx="11.5" cy="12" r="2.3" fill="#FFFFFF"/><circle cx="20.5" cy="12" r="2.3" fill="#FFFFFF"/><circle cx="8.5" cy="17" r="2" fill="#FFFFFF"/><circle cx="23.5" cy="17" r="2" fill="#FFFFFF"/><path d="M16 14.5c3 0 5.5 2.4 5.5 5 0 2-1.6 3.5-3.4 3.5-1 0-1.6-.4-2.1-.4s-1.1.4-2.1.4c-1.8 0-3.4-1.5-3.4-3.5 0-2.6 2.5-5 5.5-5z" fill="#FFFFFF"/></svg>';

app.get('/favicon.ico', (_req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.status(200).send(FAVICON_SVG);
});

app.get('/robots.txt', (_req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.status(200).send('User-agent: *\nAllow: /\nDisallow: /api/\n');
});

app.get('/health', (_req, res) => {
  if (config.nodeEnv === 'production') {
    return res.json({ ok: true, service: 'pet-food-mirror', version: '6.0.0' });
  }
  return res.json({
    ok: true,
    service: 'pet-food-mirror',
    version: '6.0.0',
    qwen_configured: Boolean(config.dashscope.apiKey),
    ai_provider: config.ai.provider,
    text_model: config.ai.textModel,
    vl_model: config.ai.vlModel,
    mcp_endpoint: '/api/mcp',
    agent_endpoint: '/api/agent/chat',
  });
});

function extractVerifiedGuestId(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const verified = verifyToken(authHeader.slice(7).trim());
  if (verified && verified.userId && String(verified.userId).startsWith('guest_')) {
    return verified.userId;
  }
  return null;
}

// 游客会话：生产环境默认关闭，如需公开免登录体验可显式配置 ALLOW_GUEST_SESSION=true（依然强制签发与校验 JWT）
app.post('/api/auth/guest', rateLimiter({ max: 15 }), (_req, res) => {
  if (config.nodeEnv === 'production' && process.env.ALLOW_GUEST_SESSION !== 'true') {
    return res.status(403).json({
      ok: false,
      code: 'GUEST_DISABLED_IN_PROD',
      error: '生产环境已关闭游客会话，请注册/登录账号或通过支付宝小程序授权登录。',
    });
  }
  const userId = `guest_${crypto.randomBytes(6).toString('hex')}`;
  const token = signToken({ userId, provider: 'guest' });
  return res.json({ ok: true, data: { user_id: userId, provider: 'guest', is_guest: true, token } });
});

// 网页端账号注册（支持自动将当前游客模式的宠物档案与核验历史无缝转正绑定）
app.post('/api/auth/register', rateLimiter({ max: 12 }), async (req, res, next) => {
  try {
    const { account, password, nickname } = req.body || {};
    const cleanAcc = String(account || '').trim();
    const cleanPwd = String(password || '');
    if (cleanAcc.length < 3 || cleanAcc.length > 24 || !/^[\u4e00-\u9fa5a-zA-Z0-9_.-]+$/.test(cleanAcc)) {
      return res.status(400).json({ ok: false, error: '账号请使用 3–24 位手机号、字母、数字或中文，不含空格与特殊符号。' });
    }
    if (cleanPwd.length < 6 || cleanPwd.length > 64) {
      return res.status(400).json({ ok: false, error: '密码长度需在 6–64 位之间。' });
    }
    const guestUserId = extractVerifiedGuestId(req);
    const result = await store.registerUser({ account: cleanAcc, password: cleanPwd, nickname, guestUserId });
    if (!result.ok) {
      return res.status(result.status || 400).json({ ok: false, code: result.code, error: result.error });
    }
    const token = signToken(
      { userId: result.user.user_id, provider: 'account', account: result.user.account, nickname: result.user.nickname },
      30 * 86400
    );
    return res.status(201).json({
      ok: true,
      data: {
        user_id: result.user.user_id,
        account: result.user.account,
        nickname: result.user.nickname,
        provider: 'account',
        is_guest: false,
        migrated_pets: result.migrated_pets,
        migrated_history: result.migrated_history,
        token,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// 网页端账号登录（可选合并当前游客模式新建的宠物档案）
app.post('/api/auth/login', rateLimiter({ max: 20 }), async (req, res, next) => {
  try {
    const { account, password, merge_guest = true } = req.body || {};
    const cleanAcc = String(account || '').trim();
    const cleanPwd = String(password || '');
    if (!cleanAcc || !cleanPwd) {
      return res.status(400).json({ ok: false, error: '请输入账号和密码。' });
    }
    const guestUserId = extractVerifiedGuestId(req);
    const result = await store.loginUser({
      account: cleanAcc,
      password: cleanPwd,
      guestUserId,
      mergeGuest: merge_guest !== false,
    });
    if (!result.ok) {
      return res.status(result.status || 401).json({ ok: false, code: result.code, error: result.error });
    }
    const token = signToken(
      { userId: result.user.user_id, provider: 'account', account: result.user.account, nickname: result.user.nickname },
      30 * 86400
    );
    return res.json({
      ok: true,
      data: {
        user_id: result.user.user_id,
        account: result.user.account,
        nickname: result.user.nickname,
        provider: 'account',
        is_guest: false,
        migrated_pets: result.migrated_pets,
        migrated_history: result.migrated_history,
        token,
      },
    });
  } catch (err) {
    return next(err);
  }
});

// 查询当前会话身份（游客模式 vs 正式注册账号）
app.get('/api/auth/me', authMiddleware, (req, res) => {
  const uid = req.user.userId;
  const isGuest = req.user.provider === 'guest' || String(uid).startsWith('guest_');
  const accountUser = !isGuest ? store.getUserById(uid) : null;
  return res.json({
    ok: true,
    data: {
      user_id: uid,
      provider: req.user.provider || (isGuest ? 'guest' : 'account'),
      is_guest: isGuest,
      account: accountUser?.account || null,
      nickname: accountUser?.nickname || null,
    },
  });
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

app.use('/api/rules/ai-analyze', rateLimiter({ max: 20 }));
app.use('/api/rules/ocr-ingredients', rateLimiter({ max: 20 }));
app.use('/api/rules', rateLimiter({ max: 60 }), rulesRoutes);
app.use('/api/tts', rateLimiter({ max: 40 }), ttsRoutes);
app.use('/api/vet', rateLimiter({ max: 40 }), vetRoutes);
app.get('/api/family/:code', rateLimiter({ max: 60 }), (req, res) => {
  const live = store.getFamilyShareLive(req.params.code);
  if (!live) {
    return res.status(404).json({ ok: false, error: '该家人共享档案不存在或已被主人删除' });
  }
  return res.json({ ok: true, data: live });
});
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
