const crypto = require('crypto');
const config = require('../config/env');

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
    return {
      ok: false,
      code: 'ALIPAY_OAUTH_NOT_CONFIGURED',
      error: '服务端未配置 AP_APP_ID / AP_APP_KEY，无法调用支付宝 OAuth 网关。',
    };
  }
  const gateway =
    config.alipay.env === 'production'
      ? 'https://openapi.alipay.com/gateway.do'
      : 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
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

module.exports = {
  signAlipayParams,
  exchangeAlipayAuthCode,
};
