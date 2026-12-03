/**
 * SEP-1865 MCP Apps (ui://) 自包含单文件 HTML 交互卡片
 * 遵循 mcp-app-development 规范：
 * - MIME type: text/html;profile=mcp-app
 * - 无任何外部脚本/样式依赖（满足 default-src 'none' CSP）
 * - 支持宿主 CSS 变量 theming 与 JSON-RPC postMessage 握手（ui/initialize + ui/notifications/tool-result）
 */

const VERDICT_CARD_URI = 'ui://pet-food-mirror/verdict-card.html';
const RECIPE_CARD_URI = 'ui://pet-food-mirror/recipe-card.html';

function getVerdictCardHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>宠食照妖镜 · 红绿灯毒理急救卡</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #f0fdfa);
      --card: var(--color-background-secondary, #ffffff);
      --text: var(--color-text-primary, #134e4a);
      --muted: var(--color-text-secondary, #475569);
      --border: var(--color-border-primary, #99f6e4);
      --primary: #0d9488;
      --red: #dc2626;
      --yellow: #d97706;
      --green: #059669;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 12px; font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif); background: var(--bg); color: var(--text); }
    .card { background: var(--card); border: 2px solid var(--border); border-radius: 16px; padding: 16px; box-shadow: 0 4px 14px rgba(13,148,136,.08); }
    .card.RED { border-color: var(--red); background: #fef2f2; color: #7f1d1d; }
    .card.YELLOW { border-color: var(--yellow); background: #fffbeb; color: #78350f; }
    .card.GREEN { border-color: var(--green); background: #ecfdf5; color: #064e3b; }
    .badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: rgba(0,0,0,.06); }
    h2 { margin: 10px 0 8px; font-size: 18px; line-height: 1.3; }
    ul { margin: 8px 0; padding-left: 18px; font-size: 13px; line-height: 1.6; }
    .emergency { margin-top: 10px; padding: 10px 12px; border-radius: 12px; background: #fee2e2; border: 1px solid #fca5a5; color: #991b1b; font-size: 13px; font-weight: 700; }
    .voice { margin-top: 10px; padding: 10px 12px; border-radius: 12px; background: rgba(13,148,136,.08); font-size: 12px; color: var(--text); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    button { min-height: 40px; padding: 8px 14px; border-radius: 10px; border: 1px solid var(--border); background: #fff; color: var(--text); font-size: 13px; font-weight: 600; cursor: pointer; }
    button.danger { background: var(--red); color: #fff; border-color: var(--red); }
    button.primary { background: var(--primary); color: #fff; border-color: var(--primary); }
    .hitl-note { margin-top: 8px; font-size: 12px; color: var(--muted); }
  </style>
</head>
<body>
  <div id="root" class="card">
    <div class="badge" id="levelBadge">等待检测结果…</div>
    <h2 id="headline">宠食照妖镜 · 红绿灯安全卡片</h2>
    <ul id="reasons"></ul>
    <div id="tip" style="font-size:13px;font-weight:600;margin-top:8px;"></div>
    <div id="emergency" class="emergency" style="display:none;"></div>
    <div id="voice" class="voice" style="display:none;"></div>
    <div class="actions">
      <button type="button" class="primary" id="voiceBtn">朗读 30 秒口播版</button>
      <button type="button" class="danger" id="vetBtn" style="display:none;">人工确认 · 连线 24h 合作宠医（沙箱）</button>
    </div>
    <div id="hitlStatus" class="hitl-note">分析结果仅供日常喂养参考，不能替代执业兽医诊断。</div>
  </div>
  <script>
    let currentData = null;
    function esc(s) {
      return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }
    function render(data) {
      if (!data) return;
      currentData = data;
      const root = document.getElementById('root');
      const level = data.level || 'GREEN';
      root.className = 'card ' + level;
      document.getElementById('levelBadge').textContent =
        level === 'RED' ? '红灯严禁 · 规则硬锁定' : level === 'YELLOW' ? '黄灯注意 · 控量观察' : '绿灯安全 · 未见雷区';
      document.getElementById('headline').textContent = data.headline || '分析完成';
      document.getElementById('reasons').innerHTML = (data.reasons || []).map(r => '<li>' + esc(r) + '</li>').join('');
      document.getElementById('tip').textContent = data.feeding_tip ? '建议：' + data.feeding_tip : '';
      const em = document.getElementById('emergency');
      if (data.emergency_tip) {
        em.style.display = 'block';
        em.textContent = '急救红线：' + data.emergency_tip;
      } else {
        em.style.display = 'none';
      }
      const vb = document.getElementById('voice');
      if (data.voice_summary_30s) {
        vb.style.display = 'block';
        vb.textContent = '阿宝语音 / AI 眼镜口播：' + data.voice_summary_30s;
      }
      document.getElementById('vetBtn').style.display = level === 'RED' ? 'inline-block' : 'none';
    }
    document.getElementById('voiceBtn').addEventListener('click', () => {
      if (!currentData || !currentData.voice_summary_30s) return;
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(currentData.voice_summary_30s);
        u.lang = 'zh-CN';
        window.speechSynthesis.speak(u);
      }
    });
    document.getElementById('vetBtn').addEventListener('click', () => {
      document.getElementById('hitlStatus').textContent =
        '已由您本人手动确认：已生成 24h 合作宠医急诊导诊单（沙箱演示，免费公益不产生任何扣款），请携包装照片立即拨打附近宠物急诊电话。';
    });
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.method === 'ui/notifications/tool-result' && msg.params) {
        render(msg.params.structuredContent || msg.params);
      }
      if (msg.method === 'ui/notifications/host-context-changed' && msg.params && msg.params.styles && msg.params.styles.variables) {
        Object.entries(msg.params.styles.variables).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
      }
    });
    try {
      window.parent.postMessage({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { appInfo: { name: 'pet-verdict-card', version: '6.0.0' }, appCapabilities: {}, protocolVersion: '2026-01-26' } }, '*');
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
    } catch {}
  </script>
</body>
</html>`;
}

function getRecipeCardHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>宠食照妖镜 · WSAVA 克重调节卡</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #f0fdfa);
      --card: var(--color-background-secondary, #ffffff);
      --text: var(--color-text-primary, #134e4a);
      --muted: var(--color-text-secondary, #475569);
      --border: var(--color-border-primary, #99f6e4);
      --primary: #0d9488;
      --accent: #ea580c;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 12px; font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif); background: var(--bg); color: var(--text); }
    .card { background: var(--card); border: 1.5px solid var(--border); border-radius: 16px; padding: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .kpi { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 12px 0; font-variant-numeric: tabular-nums; }
    .kpi-box { background: #f0fdfa; border: 1px solid #ccfbf1; border-radius: 12px; padding: 10px; text-align: center; }
    .kpi-val { font-size: 16px; font-weight: 800; color: var(--primary); }
    .kpi-lbl { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .blocked { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 10px; border-radius: 10px; font-size: 12px; font-weight: 600; margin-bottom: 10px; }
    input[type="range"] { width: 100%; accent-color: var(--primary); }
    ol { margin: 8px 0; padding-left: 18px; font-size: 13px; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="row">
      <h2 id="title" style="margin:0;font-size:17px;">WSAVA 自制加餐克重卡</h2>
      <span id="weightLabel" style="font-weight:800;color:var(--primary);font-variant-numeric:tabular-nums;">4.0 kg</span>
    </div>
    <div style="margin-top:10px;">
      <label for="weightRange" style="font-size:12px;color:var(--muted);">拖动实时校准宠物体重（RER = 70 × W^0.75）</label>
      <input id="weightRange" type="range" min="1" max="35" step="0.5" value="4" />
    </div>
    <div class="kpi">
      <div class="kpi-box"><div class="kpi-val" id="rerVal">198</div><div class="kpi-lbl">静息 RER (kcal)</div></div>
      <div class="kpi-box"><div class="kpi-val" id="derVal">238</div><div class="kpi-lbl">每日 DER (kcal)</div></div>
      <div class="kpi-box"><div class="kpi-val" id="gramVal">21-31g</div><div class="kpi-lbl">单次加餐克重</div></div>
    </div>
    <div id="blocked" class="blocked" style="display:none;"></div>
    <ol id="steps"></ol>
    <div id="note" style="font-size:12px;color:var(--muted);margin-top:8px;">自制仅作每周 1-2 次加餐，不可长期替代全价主粮。</div>
  </div>
  <script>
    let factor = 1.2;
    function recalc(w) {
      const weight = Number(w) || 4;
      const rer = Math.round(70 * Math.pow(weight, 0.75));
      const der = Math.round(rer * factor);
      const minG = Math.max(15, Math.round((der * 0.1) / 1.15));
      const maxG = Math.max(minG + 10, Math.round((der * 0.15) / 1.15));
      document.getElementById('weightLabel').textContent = weight.toFixed(1) + ' kg';
      document.getElementById('rerVal').textContent = rer;
      document.getElementById('derVal').textContent = der;
      document.getElementById('gramVal').textContent = minG + '-' + maxG + 'g';
    }
    document.getElementById('weightRange').addEventListener('input', (e) => recalc(e.target.value));
    function render(d) {
      if (!d) return;
      document.getElementById('title').textContent = d.title || 'WSAVA 自制加餐克重卡';
      if (d.nutrition_plan) {
        factor = Number(d.nutrition_plan.der_factor) || 1.2;
        const w = Number(d.nutrition_plan.weight_kg) || 4;
        document.getElementById('weightRange').value = Math.min(35, Math.max(1, w));
        recalc(w);
      }
      const blk = document.getElementById('blocked');
      if (Array.isArray(d.blocked_ingredients) && d.blocked_ingredients.length) {
        blk.style.display = 'block';
        blk.textContent = '已自动剔除高危食材：' + d.blocked_ingredients.map(b => b.ingredient + '（' + b.reason + '）').join('；');
      } else {
        blk.style.display = 'none';
      }
      document.getElementById('steps').innerHTML = (d.steps || []).map(s => '<li>' + String(s).replace(/</g,'&lt;') + '</li>').join('');
    }
    recalc(4);
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.method === 'ui/notifications/tool-result' && msg.params) {
        render(msg.params.structuredContent || msg.params);
      }
    });
    try {
      window.parent.postMessage({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { appInfo: { name: 'pet-recipe-card', version: '6.0.0' }, appCapabilities: {}, protocolVersion: '2026-01-26' } }, '*');
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
    } catch {}
  </script>
</body>
</html>`;
}

module.exports = {
  VERDICT_CARD_URI,
  RECIPE_CARD_URI,
  getVerdictCardHtml,
  getRecipeCardHtml,
};
