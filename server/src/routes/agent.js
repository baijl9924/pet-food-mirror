const express = require('express');
const { runPetAgentChat } = require('../agent/petAgent');

const router = express.Router();

/**
 * POST /api/agent/chat
 * 统一自然语言 / 多模态自主 Agent 入口（支持 NDJSON / SSE 流式 Tool Trace 与非流式 JSON）
 */
router.post('/chat', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const {
      message = '',
      history = [],
      pet_id = null,
      species = null,
      barcode = null,
      image_base64 = null,
      stream = false,
      stream_format,
      force_offline = false,
    } = req.body || {};

    if (!stream) {
      const result = await runPetAgentChat({
        userId,
        message,
        history,
        petId: pet_id,
        species,
        barcode,
        imageBase64: image_base64,
        forceOffline: Boolean(force_offline),
      });
      return res.json({ ok: true, data: result });
    }

    const useSse =
      stream_format === 'sse' || String(req.headers.accept || '').includes('text/event-stream');

    res.setHeader(
      'Content-Type',
      useSse ? 'text/event-stream; charset=utf-8' : 'application/x-ndjson; charset=utf-8'
    );
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const writeEvent = (ev) => {
      if (res.writableEnded) return;
      if (useSse) {
        res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      } else {
        res.write(`${JSON.stringify(ev)}\n`);
      }
    };

    try {
      await runPetAgentChat({
        userId,
        message,
        history,
        petId: pet_id,
        species,
        barcode,
        imageBase64: image_base64,
        forceOffline: Boolean(force_offline),
        onEvent: writeEvent,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '本次核验中断，请稍后重试';
      writeEvent({
        type: 'error',
        error: errMsg,
        message: errMsg,
      });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return undefined;
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
