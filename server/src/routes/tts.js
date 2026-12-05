const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const router = express.Router();

// 严控白名单音色，杜绝任何参数注入
const VOICE_MAP = {
  xiaoxiao: { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（温柔女声）', rate: '+4%' },
  xiaoyi: { id: 'zh-CN-XiaoyiNeural', label: '晓伊（元气少女）', rate: '+6%' },
  yunxi: { id: 'zh-CN-YunxiNeural', label: '云希（阳光男声）', rate: '+4%' },
};

const AUDIO_CACHE = new Map();
const MAX_CACHE_ITEMS = 80;

function getCache(key) {
  if (!AUDIO_CACHE.has(key)) return null;
  const val = AUDIO_CACHE.get(key);
  AUDIO_CACHE.delete(key);
  AUDIO_CACHE.set(key, val);
  return val;
}

function setCache(key, buf) {
  if (AUDIO_CACHE.size >= MAX_CACHE_ITEMS) {
    const oldest = AUDIO_CACHE.keys().next().value;
    AUDIO_CACHE.delete(oldest);
  }
  AUDIO_CACHE.set(key, buf);
}

function resolveTtsCandidates() {
  const candidates = [];
  if (process.env.EDGE_TTS_BIN) {
    candidates.push({ bin: process.env.EDGE_TTS_BIN, prefixArgs: [] });
  }
  if (process.platform !== 'win32') {
    candidates.push({ bin: '/root/.local/bin/edge-tts', prefixArgs: [] });
    candidates.push({ bin: '/usr/local/bin/edge-tts', prefixArgs: [] });
    candidates.push({ bin: 'edge-tts', prefixArgs: [] });
    candidates.push({ bin: '/root/.local/bin/uv', prefixArgs: ['tool', 'run', 'edge-tts'] });
    candidates.push({ bin: 'uvx', prefixArgs: ['edge-tts'] });
  } else {
    candidates.push({ bin: 'edge-tts', prefixArgs: [] });
    candidates.push({ bin: 'uvx', prefixArgs: ['edge-tts'] });
  }
  return candidates;
}

function execFileAsync(bin, args, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        return reject(err);
      }
      return resolve({ stdout, stderr });
    });
  });
}

async function synthesizeWithEdgeTts(text, voiceKey) {
  const voiceCfg = VOICE_MAP[voiceKey] || VOICE_MAP.xiaoxiao;
  const tmpFile = path.join(os.tmpdir(), `pfm_tts_${crypto.randomBytes(6).toString('hex')}.mp3`);
  // 使用 --text=... 形式防止前导短横线被 Python argparse 误判为 CLI 参数
  const ttsArgs = [
    '--voice',
    voiceCfg.id,
    '--rate',
    voiceCfg.rate,
    `--text=${text}`,
    '--write-media',
    tmpFile,
  ];

  let lastErr = null;
  for (const cand of resolveTtsCandidates()) {
    try {
      await execFileAsync(cand.bin, [...cand.prefixArgs, ...ttsArgs], 9500);
      if (fs.existsSync(tmpFile)) {
        const buf = fs.readFileSync(tmpFile);
        fs.unlink(tmpFile, () => {});
        if (buf.length > 512) return buf;
      }
    } catch (err) {
      lastErr = err;
      if (fs.existsSync(tmpFile)) fs.unlink(tmpFile, () => {});
      // 命令不存在直接试下一个候选；超时/网络错误直接中止避免拖慢前端兜底
      if (err && err.code !== 'ENOENT') break;
    }
  }
  throw lastErr || new Error('TTS engine unavailable');
}

/**
 * GET /api/tts?text=...&voice=xiaoxiao|xiaoyi|yunxi
 * 生成高质量自然中文神经语音 MP3（带内存 LRU 缓存，不可用时返回 503 由前端无缝回退浏览器语音）
 */
router.get('/', async (req, res) => {
  const rawText = String(req.query.text || '')
    .replace(/[\r\n\t<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—]+/, '')
    .trim()
    .slice(0, 260);
  const voiceKey = Object.prototype.hasOwnProperty.call(VOICE_MAP, req.query.voice)
    ? String(req.query.voice)
    : 'xiaoxiao';

  if (!rawText) {
    return res.status(400).json({ ok: false, error: '缺少播报文本' });
  }

  const cacheKey = `${voiceKey}:${crypto.createHash('sha1').update(rawText).digest('hex')}`;
  const cached = getCache(cacheKey);
  if (cached) {
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-TTS-Cache', 'HIT');
    return res.send(cached);
  }

  try {
    const audioBuf = await synthesizeWithEdgeTts(rawText, voiceKey);
    setCache(cacheKey, audioBuf);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-TTS-Cache', 'MISS');
    return res.send(audioBuf);
  } catch (err) {
    return res.status(200).json({
      ok: false,
      code: 'TTS_FALLBACK',
      fallback: 'browser_speech',
      error: '云端神经语音暂不可用，已自动切换本地精选人声',
    });
  }
});

router.VOICE_MAP = VOICE_MAP;
module.exports = router;
