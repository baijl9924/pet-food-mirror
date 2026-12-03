const express = require('express');
const config = require('../config/env');
const { authMiddleware } = require('../middleware/auth');
const alipayMcp = require('../mcp/alipayMcp');

const router = express.Router();

router.get('/status', authMiddleware, (req, res) => {
  res.json({ ok: true, data: alipayMcp.queryAlipaySubscriptionStatus(req.user.userId) });
});

router.post('/order', authMiddleware, async (req, res, next) => {
  try {
    const { plan_id = 'monthly_pro' } = req.body || {};
    const order = await alipayMcp.initializeAlipaySubscriptionOrder({
      userId: req.user.userId,
      planId: plan_id,
    });
    res.json({ ok: true, data: order });
  } catch (err) {
    if (String(err.message || '').includes('无效的套餐')) {
      return res.status(400).json({ ok: false, error: err.message });
    }
    return next(err);
  }
});

/**
 * 沙箱演示专用模拟确认接口：生产环境严格禁止 (403)
 */
router.post('/mock-confirm', authMiddleware, async (req, res, next) => {
  if (config.nodeEnv === 'production' || config.alipay.env !== 'sandbox') {
    return res.status(403).json({
      ok: false,
      code: 'SANDBOX_ONLY',
      error: '生产环境禁止调用模拟支付确认接口，请走支付宝官方异步通知 RSA2 验签。',
    });
  }

  try {
    const { out_trade_no, plan_id = 'monthly_pro' } = req.body || {};
    if (out_trade_no) {
      const confirmed = await alipayMcp.confirmOrderByTradeNo(out_trade_no);
      if (!confirmed.ok) return res.status(404).json(confirmed);
      return res.json({ ok: true, data: confirmed.subscription, idempotent: confirmed.idempotent });
    }
    const sub = await alipayMcp.activatePlan(req.user.userId, plan_id);
    return res.json({ ok: true, data: sub });
  } catch (err) {
    return next(err);
  }
});

/**
 * 支付宝官方异步通知入口（支持 application/x-www-form-urlencoded）
 * 严格执行 RSA2 签名校验 + app_id 一致性校验 + total_amount 金额核对 + 原子幂等确认
 */
router.post('/alipay-notify', async (req, res) => {
  try {
  const params = req.body || {};
  const { out_trade_no, trade_status, app_id, total_amount } = params;

  if (!config.alipay.pubKey || !params.sign) {
    return res.status(400).send('failure');
  }
  if (config.alipay.appId && app_id !== config.alipay.appId) {
    return res.status(403).send('failure');
  }
  if (!alipayMcp.verifyAlipayNotifySignature(params)) {
    return res.status(403).send('failure');
  }
  if (trade_status === 'TRADE_SUCCESS' || trade_status === 'TRADE_FINISHED') {
    const result = await alipayMcp.confirmOrderByTradeNo(out_trade_no, {
      expectedAmount: total_amount !== undefined ? total_amount : null,
    });
    if (result.ok) return res.send('success');
  }
  return res.status(400).send('failure');
  } catch {
    return res.status(500).send('failure');
  }
});

router.get('/mcp-config', (_req, res) => {
  if (config.nodeEnv === 'production') {
    return res.status(403).json({ ok: false, error: '生产环境禁止公开读取 MCP 配置' });
  }
  return res.json({ ok: true, data: alipayMcp.getMcpServerConfig() });
});

module.exports = router;
