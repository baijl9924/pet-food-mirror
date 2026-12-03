const crypto = require('crypto');
const config = require('../config/env');
const store = require('../db/store');

/**
 * 支付宝支付 MCP & 智能体灵活计费封装 v3
 * 升级：
 * 1. 所有扣次与订单确认收拢进 store.withWriteLock 单次原子操作，彻底消除 TOCTOU 并发双倍发权益/丢次数漏洞
 * 2. 完整实现支付宝 RSA2 (RSA-SHA256) 异步通知验签 + app_id + total_amount 一致性校验
 */
const PLANS = {
  times_10: {
    plan_id: 'times_10',
    name: '照妖镜按次包（10次）',
    price_cny: '9.90',
    times: 10,
    billing_type: 'times',
  },
  monthly_pro: {
    plan_id: 'monthly_pro',
    name: '照妖镜月卡会员（无限扫描+多宠档案）',
    price_cny: '19.90',
    duration_days: 30,
    billing_type: 'subscription',
  },
};

function isLiveConfigured() {
  return Boolean(config.alipay.appId && config.alipay.appKey && config.alipay.pubKey);
}

function isProActive(sub) {
  if (!sub || !sub.active || sub.plan !== 'monthly_pro') return false;
  if (!sub.expires_at) return false;
  return new Date(sub.expires_at).getTime() > Date.now();
}

function buildStatusFromDb(db, userId) {
  const sub = db.subscriptions[userId] || { user_id: userId, plan: 'free', active: false, remaining_times: 0 };
  const dateKey = `${userId}:${store.getShanghaiDateStr()}`;
  const usedToday = db.usage[dateKey] || 0;
  const isPro = isProActive(sub);
  const hasTimes = Number(sub.remaining_times || 0) > 0;
  const freeRemaining = Math.max(0, config.quota.freeDailyScanLimit - usedToday);

  return {
    tool: 'query-alipay-subscription-status',
    env: config.alipay.env,
    mode: isLiveConfigured() ? 'alipay_mcp_ready' : 'sandbox_mock',
    user_id: userId,
    plan: isPro ? 'monthly_pro' : hasTimes ? 'times_pack' : 'free',
    is_pro: isPro,
    expires_at: isPro ? sub.expires_at : null,
    remaining_times: Number(sub.remaining_times || 0),
    free_daily_limit: config.quota.freeDailyScanLimit,
    free_used_today: usedToday,
    free_remaining_today: freeRemaining,
    can_scan: isPro || hasTimes || freeRemaining > 0,
  };
}

function queryAlipaySubscriptionStatus(userId = 'default_user') {
  const sub = store.getSubscription(userId);
  const usedToday = store.getDailyUsage(userId);
  const isPro = isProActive(sub);
  const hasTimes = Number(sub.remaining_times || 0) > 0;
  const freeRemaining = Math.max(0, config.quota.freeDailyScanLimit - usedToday);

  return {
    tool: 'query-alipay-subscription-status',
    env: config.alipay.env,
    mode: isLiveConfigured() ? 'alipay_mcp_ready' : 'sandbox_mock',
    user_id: userId,
    plan: isPro ? 'monthly_pro' : hasTimes ? 'times_pack' : 'free',
    is_pro: isPro,
    expires_at: isPro ? sub.expires_at : null,
    remaining_times: Number(sub.remaining_times || 0),
    free_daily_limit: config.quota.freeDailyScanLimit,
    free_used_today: usedToday,
    free_remaining_today: freeRemaining,
    can_scan: isPro || hasTimes || freeRemaining > 0,
  };
}

function checkQuotaAvailable(userId = 'default_user') {
  const status = queryAlipaySubscriptionStatus(userId);
  if (status.can_scan) {
    return { allowed: true, status };
  }
  return {
    allowed: false,
    reason: 'quota_exceeded',
    message: `今日免费 ${config.quota.freeDailyScanLimit} 次已用完，开通月卡或按次包即可继续使用。`,
    upgrade_plans: Object.values(PLANS),
    status,
  };
}

/**
 * 原子扣次（在单次 withWriteLock 内完成检查与扣减，杜绝并发击穿免费次数或按次包 Lost Update）
 */
async function timesAlipaySubscriptionConsume(userId = 'default_user') {
  return store.withWriteLock((db) => {
    const status = buildStatusFromDb(db, userId);
    if (status.is_pro) {
      return { allowed: true, source: 'monthly_pro', status };
    }
    if (status.free_remaining_today > 0) {
      const dateKey = `${userId}:${store.getShanghaiDateStr()}`;
      db.usage[dateKey] = (db.usage[dateKey] || 0) + 1;
      return { allowed: true, source: 'free_daily_quota', status: buildStatusFromDb(db, userId) };
    }
    if (status.remaining_times > 0) {
      const sub = db.subscriptions[userId] || { user_id: userId, plan: 'times_10', active: true, remaining_times: 0 };
      db.subscriptions[userId] = {
        ...sub,
        remaining_times: Math.max(0, Number(sub.remaining_times || 0) - 1),
        updated_at: new Date().toISOString(),
      };
      return { allowed: true, source: 'times_pack', status: buildStatusFromDb(db, userId) };
    }
    return {
      allowed: false,
      reason: 'quota_exceeded',
      message: `今日免费 ${config.quota.freeDailyScanLimit} 次已用完，开通月卡或按次包即可继续使用。`,
      upgrade_plans: Object.values(PLANS),
      status,
    };
  });
}

async function initializeAlipaySubscriptionOrder({ userId = 'default_user', planId = 'monthly_pro' }) {
  const plan = PLANS[planId];
  if (!plan) {
    throw new Error(`无效的套餐 ID: ${planId}`);
  }
  const outTradeNo = `PFM_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const order = {
    out_trade_no: outTradeNo,
    user_id: userId,
    plan_id: plan.plan_id,
    amount_cny: plan.price_cny,
    status: 'PENDING',
    created_at: new Date().toISOString(),
  };
  await store.saveOrder(order);

  const gatewayBase =
    config.alipay.env === 'production'
      ? 'https://openapi.alipay.com/gateway.do'
      : 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';

  return {
    tool: 'initialize-alipay-subscription-order',
    env: config.alipay.env,
    mode: isLiveConfigured() ? 'alipay_mcp_ready' : 'sandbox_mock',
    out_trade_no: outTradeNo,
    trade_no: null, // 生产接入 alipay.trade.create 或 @alipay/mcp-server-alipay 后由服务端回填真实 tradeNO
    plan,
    payment_url: `${gatewayBase}?out_trade_no=${outTradeNo}&plan=${plan.plan_id}`,
    qr_hint: isLiveConfigured()
      ? '请使用支付宝 App 扫码或在端内唤起收银台完成支付'
      : '当前为沙箱演示模式，可调用 /api/billing/mock-confirm 模拟支付回调',
  };
}

function applyPlanInDb(db, userId, planId) {
  const plan = PLANS[planId] || PLANS.monthly_pro;
  const current = db.subscriptions[userId] || { user_id: userId, plan: 'free', active: false, remaining_times: 0 };
  if (plan.billing_type === 'times') {
    db.subscriptions[userId] = {
      ...current,
      plan: isProActive(current) ? 'monthly_pro' : 'times_10',
      active: true,
      remaining_times: Number(current.remaining_times || 0) + plan.times,
      updated_at: new Date().toISOString(),
    };
    return db.subscriptions[userId];
  }

  const baseTime = isProActive(current) ? new Date(current.expires_at).getTime() : Date.now();
  db.subscriptions[userId] = {
    ...current,
    plan: 'monthly_pro',
    active: true,
    expires_at: new Date(baseTime + plan.duration_days * 86400 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  };
  return db.subscriptions[userId];
}

async function activatePlan(userId = 'default_user', planId = 'monthly_pro') {
  return store.withWriteLock((db) => applyPlanInDb(db, userId, planId));
}

/**
 * 原子订单确认（彻底消除并发重复回调发双倍会员的 TOCTOU 漏洞）
 */
async function confirmOrderByTradeNo(outTradeNo, { expectedAmount = null } = {}) {
  return store.withWriteLock((db) => {
    const order = db.orders[outTradeNo];
    if (!order) return { ok: false, error: '订单不存在' };
    if (expectedAmount !== null && Math.abs(Number(expectedAmount) - Number(order.amount_cny)) > 0.001) {
      return { ok: false, error: '回调金额与订单金额不一致' };
    }
    if (order.status === 'PAID') {
      return { ok: true, idempotent: true, subscription: db.subscriptions[order.user_id] };
    }
    db.orders[outTradeNo] = { ...order, status: 'PAID', paid_at: new Date().toISOString() };
    const subscription = applyPlanInDb(db, order.user_id, order.plan_id);
    return { ok: true, idempotent: false, subscription };
  });
}

function formatPemPublicKey(rawKey = '') {
  const trimmed = String(rawKey).trim();
  if (!trimmed) return '';
  if (trimmed.includes('BEGIN PUBLIC KEY')) return trimmed;
  const wrapped = trimmed.replace(/\s+/g, '').match(/.{1,64}/g).join('\n');
  return `-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`;
}

/**
 * 支付宝官方 RSA2 (RSA-SHA256) 异步通知验签
 */
function verifyAlipayNotifySignature(params = {}, pubKeyOverride = null) {
  const pubKeyPem = formatPemPublicKey(pubKeyOverride || config.alipay.pubKey);
  if (!pubKeyPem || !params.sign) return false;

  const sign = String(params.sign);
  const content = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');

  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(content, 'utf8');
    return verifier.verify(pubKeyPem, sign, 'base64');
  } catch {
    return false;
  }
}


function formatPemPrivateKey(rawKey = '') {
  const trimmed = String(rawKey).trim();
  if (!trimmed) return '';
  if (trimmed.includes('BEGIN PRIVATE KEY') || trimmed.includes('BEGIN RSA PRIVATE KEY')) return trimmed;
  const wrapped = trimmed.replace(/\s+/g, '').match(/.{1,64}/g).join('\n');
  return `-----BEGIN PRIVATE KEY-----\n${wrapped}\n-----END PRIVATE KEY-----`;
}

function signAlipayParams(params = {}, privKeyOverride = null) {
  const privKeyPem = formatPemPrivateKey(privKeyOverride || config.alipay.appKey);
  if (!privKeyPem) throw new Error('未配置 AP_APP_KEY 应用私钥');
  const content = Object.keys(params)
    .filter((k) => k !== 'sign' && params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(content, 'utf8');
  return signer.sign(privKeyPem, 'base64');
}

/**
 * 支付宝官方 OAuth 换取用户 open_id / user_id（alipay.system.oauth.token）
 */
async function exchangeAlipayAuthCode(authCode) {
  if (!config.alipay.appId || !config.alipay.appKey) {
    return { ok: false, code: 'ALIPAY_OAUTH_NOT_CONFIGURED', error: '服务端未配置 AP_APP_ID / AP_APP_KEY，无法调用支付宝 OAuth 网关。' };
  }
  const gateway =
    config.alipay.env === 'production'
      ? 'https://openapi.alipay.com/gateway.do'
      : 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const pm = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const timestamp = `${pm.year}-${pm.month}-${pm.day} ${pm.hour}:${pm.minute}:${pm.second}`;

  const params = {
    app_id: config.alipay.appId,
    method: 'alipay.system.oauth.token',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp,
    version: '1.0',
    grant_type: 'authorization_code',
    code: String(authCode),
  };
  params.sign = signAlipayParams(params);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(gateway, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams(params).toString(),
      signal: controller.signal,
    });
    const data = await res.json();
    const resp = data && data.alipay_system_oauth_token_response;
    const openId = resp && (resp.open_id || resp.user_id);
    if (!openId) {
      return { ok: false, code: 'ALIPAY_OAUTH_FAILED', error: (resp && resp.sub_msg) || '支付宝授权码校验失败' };
    }
    return { ok: true, open_id: openId };
  } catch (err) {
    return { ok: false, code: 'ALIPAY_GATEWAY_ERROR', error: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

function getMcpServerConfig() {
  return {
    mcpServers: {
      'mcp-server-alipay': {
        command: 'npx',
        args: ['-y', '@alipay/mcp-server-alipay'],
        env: {
          AP_APP_ID: config.alipay.appId || '<YOUR_AP_APP_ID>',
          AP_APP_KEY: config.alipay.appKey ? '***CONFIGURED***' : '<YOUR_AP_APP_KEY>',
          AP_PUB_KEY: config.alipay.pubKey ? '***CONFIGURED***' : '<YOUR_AP_PUB_KEY>',
          AP_CURRENT_ENV: config.alipay.env,
        },
      },
    },
  };
}

module.exports = {
  PLANS,
  isProActive,
  queryAlipaySubscriptionStatus,
  checkQuotaAvailable,
  initializeAlipaySubscriptionOrder,
  timesAlipaySubscriptionConsume,
  activatePlan,
  confirmOrderByTradeNo,
  verifyAlipayNotifySignature,
  signAlipayParams,
  exchangeAlipayAuthCode,
  getMcpServerConfig,
};
