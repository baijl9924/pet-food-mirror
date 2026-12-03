/**
 * SEP-1865 MCP Apps (ui://) 自包含单文件 HTML 交互卡片
 * 遵循 mcp-app-development 规范与主站「食品安检签 × 厨房电子秤」视觉体系：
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
  <title>宠食照妖镜 — 食品安检签</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #FAF6EE);
      --card: var(--color-background-secondary, #FFFFFF);
      --ink: var(--color-text-primary, #2E231C);
      --muted: var(--color-text-secondary, #65554A);
      --line: var(--color-border-primary, #EAE0CF);
      --seal: #1F6E53;
      --red: #C8322B;
      --red-bg: #FDF0EE;
      --red-line: #F2BBB6;
      --red-ink: #7F1D1D;
      --amber: #B26208;
      --amber-line: #EBC880;
      --green: #1F6E53;
      --green-line: #9AC8AD;
      --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 12px;
      font-family: var(--font-sans, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif);
      background: var(--bg);
      color: var(--ink);
      line-height: 1.55;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-left: 4px solid var(--seal);
      border-radius: 12px;
      padding: 15px 16px;
    }
    .card.RED { border-color: var(--red-line); border-left-color: var(--red); }
    .card.YELLOW { border-color: var(--amber-line); border-left-color: var(--amber); }
    .card.GREEN { border-color: var(--green-line); border-left-color: var(--green); }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .stamp {
      display: inline-flex;
      align-items: center;
      padding: 2px 9px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 800;
      background: var(--seal);
      color: #fff;
    }
    .card.RED .stamp { background: var(--red); }
    .card.YELLOW .stamp { background: var(--amber); }
    .card.GREEN .stamp { background: var(--green); }
    h2 { margin: 10px 0 8px; font-size: 17px; font-weight: 800; line-height: 1.35; }
    .card.RED h2 { color: var(--red-ink); }
    ul { margin: 6px 0; padding-left: 18px; font-size: 13.5px; }
    li { margin: 4px 0; }
    .tip { margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--bg); font-size: 13px; }
    .emergency {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--red-bg);
      border: 1px solid var(--red-line);
      color: var(--red-ink);
      font-size: 13px;
      font-weight: 700;
    }
    .voice {
      margin-top: 10px;
      padding: 8px 10px;
      border-radius: 8px;
      background: #EFF2ED;
      font-size: 12px;
      color: var(--muted);
    }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); }
    button {
      min-height: 36px;
      padding: 6px 12px;
      border-radius: 8px;
      border: 1px solid #C6CFC9;
      background: var(--card);
      color: var(--ink);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 140ms var(--ease-out), background-color 140ms ease;
    }
    button:active:not(:disabled) { transform: scale(0.97); }
    button.danger { background: var(--red); color: #fff; border-color: var(--red); }
    button.primary { background: var(--seal); color: #fff; border-color: var(--seal); }
    .hitl-note { margin-top: 8px; font-size: 12px; color: var(--muted); }
    @media (hover: hover) and (pointer: fine) {
      button.primary:hover { background: #14463A; }
      button.danger:hover { background: #A81F1F; }
    }
    @media (prefers-reduced-motion: reduce) {
      button:active { transform: none; }
    }
  </style>
</head>
<body>
  <div id="root" class="card">
    <div class="top"><span class="stamp" id="levelBadge">等待核验</span></div>
    <h2 id="headline">宠食照妖镜食品安检签</h2>
    <ul id="reasons"></ul>
    <div id="tip" class="tip" style="display:none;"></div>
    <div id="emergency" class="emergency" style="display:none;"></div>
    <div id="voice" class="voice" style="display:none;"></div>
    <div class="actions">
      <button type="button" class="primary" id="voiceBtn">朗读 30 秒版</button>
      <button type="button" class="danger" id="vetBtn" style="display:none;">确认生成急诊交接单</button>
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
        level === 'RED' ? '禁喂' : level === 'YELLOW' ? '慎喂' : '放心';
      document.getElementById('headline').textContent = data.headline || '核验完成';
      document.getElementById('reasons').innerHTML = (data.reasons || []).map(r => '<li>' + esc(r) + '</li>').join('');
      const tipEl = document.getElementById('tip');
      if (data.feeding_tip) {
        tipEl.style.display = 'block';
        tipEl.textContent = '怎么做：' + data.feeding_tip;
      } else {
        tipEl.style.display = 'none';
      }
      const em = document.getElementById('emergency');
      if (data.emergency_tip) {
        em.style.display = 'block';
        em.textContent = '急救底线：' + data.emergency_tip;
      } else {
        em.style.display = 'none';
      }
      const vb = document.getElementById('voice');
      if (data.voice_summary_30s) {
        vb.style.display = 'block';
        vb.textContent = '30 秒语音摘要：' + data.voice_summary_30s;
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
        '已由你确认生成 24 小时宠物急诊交接单（公益免费，无扣费），请携带包装照片立刻联系附近宠物急诊。';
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
  <title>宠食照妖镜 — 厨房加餐称重卡</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #FAF6EE);
      --card: var(--color-background-secondary, #FFFFFF);
      --ink: var(--color-text-primary, #2E231C);
      --muted: var(--color-text-secondary, #65554A);
      --line: var(--color-border-primary, #EAE0CF);
      --seal: #1F6E53;
      --red-bg: #FDF0EE;
      --red-line: #F2BBB6;
      --red-ink: #7F1D1D;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 12px;
      font-family: var(--font-sans, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif);
      background: var(--bg);
      color: var(--ink);
      line-height: 1.55;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--line);
      border-left: 4px solid var(--seal);
      border-radius: 12px;
      padding: 15px 16px;
    }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .kpi { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 12px 0; font-variant-numeric: tabular-nums; }
    .kpi-box { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 9px 6px; text-align: center; }
    .kpi-val { font-size: 16px; font-weight: 800; color: var(--ink); }
    .kpi-box.hi .kpi-val { color: var(--seal); }
    .kpi-lbl { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .blocked { background: var(--red-bg); border: 1px solid var(--red-line); color: var(--red-ink); padding: 9px 11px; border-radius: 8px; font-size: 12.5px; font-weight: 600; margin-bottom: 10px; }
    input[type="range"] { width: 100%; accent-color: var(--seal); height: 26px; cursor: pointer; }
    ol { margin: 8px 0; padding-left: 18px; font-size: 13px; }
    li { margin: 4px 0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="row">
      <h2 id="title" style="margin:0;font-size:17px;font-weight:800;">厨房加餐称重卡</h2>
      <span id="weightLabel" style="font-size:18px;font-weight:800;color:var(--seal);font-variant-numeric:tabular-nums;">4.0 kg</span>
    </div>
    <div style="margin-top:10px;">
      <label for="weightRange" style="font-size:12px;color:var(--muted);">拖动校准毛孩子体重（WSAVA RER = 70 × W^0.75）</label>
      <input id="weightRange" type="range" min="1" max="35" step="0.5" value="4" />
    </div>
    <div class="kpi">
      <div class="kpi-box"><div class="kpi-val" id="rerVal">198</div><div class="kpi-lbl">静息 RER (kcal)</div></div>
      <div class="kpi-box"><div class="kpi-val" id="derVal">238</div><div class="kpi-lbl">每日 DER (kcal)</div></div>
      <div class="kpi-box hi"><div class="kpi-val" id="gramVal">21-31g</div><div class="kpi-lbl">本次加餐克重</div></div>
    </div>
    <div id="blocked" class="blocked" style="display:none;"></div>
    <ol id="steps"></ol>
    <div id="note" style="font-size:12px;color:var(--muted);margin-top:8px;">自制仅作每周 1–2 次加餐，不可长期替代全价主粮。</div>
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
      document.getElementById('title').textContent = d.title || '厨房加餐称重卡';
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
      if (msg && msg.method === 'ui/notifications/host-context-changed' && msg.params && msg.params.styles && msg.params.styles.variables) {
        Object.entries(msg.params.styles.variables).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));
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
