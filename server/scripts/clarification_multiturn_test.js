/**
 * 宠食照妖镜 v6.0 · 多轮缺参追问与渐进式收敛端到端验证（6 组双轮闭环）
 * 验证 Agent 在信息不全（缺物种/缺体重/缺配方/缺食材/缺植物名）时主动发问并给出 quick_options，
 * 用户第 2 轮补齐信息后立刻无缝收敛为确定性红/黄/绿灯裁决、WSAVA 克重、跨轮记忆反转或 24h 急诊交接单。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

process.env.NODE_ENV = 'test';
process.env.PFM_DB_PATH = path.resolve(__dirname, '../data/tmp_clarify_test.json');
if (fs.existsSync(process.env.PFM_DB_PATH)) fs.unlinkSync(process.env.PFM_DB_PATH);

const app = require('../src/app');

function reqJson(port, urlPath, { method = 'POST', token, body = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function run() {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  let passed = 0;
  const total = 10;

  try {
    console.log('\n=== 宠食照妖镜 10 组多轮追问、跨场景记忆与开放域多工具自主规划实测 ===\n');
    const guest = await reqJson(port, '/api/auth/guest', { body: {} });
    assert.strictEqual(guest.status, 200);
    const token = guest.body.data.token;

    const cases = [
      {
        name: '01 模糊提问“能不能吃” → 追问食材/物种 → 补齐黑巧克力转红灯急诊',
        turn1: { message: '我家毛孩子刚偷吃了一点东西，能不能吃呀？', force_offline: true },
        checkTurn1: (d) => Boolean(d.clarification && Array.isArray(d.clarification.quick_options) && d.clarification.quick_options.length >= 2),
        turn2: { message: '是 8kg 柯基狗，刚偷吃了 20g 70% 黑巧克力，才吃 15 分钟', species: 'dog', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED') && (d.cards || []).some((c) => c.type === 'alipay_hitl_card'),
      },
      {
        name: '02 仅说“想做顿自制餐” → 追问冰箱食材 → 补齐鸡胸南瓜洋葱自动踢毒出 WSAVA 克重',
        turn1: { message: '想给家里小猫做顿自制餐，怎么配？', species: 'cat', force_offline: true },
        checkTurn1: (d) => Boolean(d.clarification && Array.isArray(d.clarification.quick_options) && d.clarification.quick_options.length >= 2),
        turn2: { message: '冰箱里有鸡胸肉、南瓜、蛋黄和半个洋葱，给 4.2kg 英短煮加餐', species: 'cat', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'recipe_card' && Array.isArray(c.blocked_ingredients) && c.blocked_ingredients.some((x) => /洋葱/.test(typeof x === 'string' ? x : (x.name || x.ingredient || '')))),
      },
      {
        name: '03 紧急误食缺体重时间 → 边红灯硬锁边缺参追问 → 补齐体重分量转急诊单',
        turn1: { message: '我家狗舔了两口木糖醇无糖酸奶怎么办？', species: 'dog', force_offline: true },
        checkTurn1: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED') && Boolean(d.clarification),
        turn2: { message: '我家 9kg 柯基刚才舔了半勺木糖醇无糖酸奶，大概 10 分钟前', species: 'dog', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED') && (d.cards || []).some((c) => c.type === 'alipay_hitl_card'),
      },
      {
        name: '04 泛问“猫粮安全吗”缺配料表 → 追问配料/条码 → 贴入配料返回绿灯初筛',
        turn1: { message: '帮我查查这款猫粮安不安全', species: 'cat', force_offline: true },
        checkTurn1: (d) => Boolean(d.clarification && Array.isArray(d.clarification.quick_options) && d.clarification.quick_options.length >= 2),
        turn2: { message: '帮看这款成猫粮配料：鲜鸡肉、鸡肉粉、啤酒酵母粉、牛磺酸、无乳糖羊奶粉', species: 'cat', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'GREEN'),
      },
      {
        name: '05 跨轮记忆收敛：先记入鸡肉忌口 → 下轮查含鸡肉冻干立刻由绿转红硬锁',
        turn1: { message: '记住我家 5kg 柴犬对鸡肉过敏，一吃就起疹子', species: 'dog', force_offline: true },
        checkTurn1: (d) => (d.tool_trace || d.steps || []).some((s) => /profile|memory/i.test(s.tool || '')) || Boolean(d.pet_context?.allergens?.includes('鸡肉') || /鸡肉/.test(d.reply_text || '')),
        turn2: { message: '帮我查一下这款纯鸡胸肉冻干能给它吃吗？配料：100% 鲜鸡胸肉', species: 'dog', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED'),
      },
      {
        name: '06 ASPCA 植物模糊问“家里花能啃吗” → 追问植物名 → 补齐“香水百合”立刻红灯硬锁',
        turn1: { message: '家里新买了盆花，猫咪老想去啃叶子行不行？', species: 'cat', force_offline: true },
        checkTurn1: (d) => Boolean(d.clarification && Array.isArray(d.clarification.quick_options) && d.clarification.quick_options.length >= 2),
        turn2: { message: '是刚买的香水百合花，猫咪刚蹭到了花瓣花粉', species: 'cat', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED'),
      },
      {
        name: '07 跨场景涌现：狗狗误食木糖醇红灯落档案 → 下轮切入冰箱配餐自动联动历史误食记忆前置排雷',
        turn1: { message: '我家 8kg 柯基刚偷舔了两口木糖醇无糖酸奶怎么办？', species: 'dog', force_offline: true },
        checkTurn1: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED' && c.pet_context?.incident_recorded === '木糖醇'),
        turn2: { message: '冰箱里有鸭胸肉、南瓜、木糖醇酸奶，给它煮顿温和加餐', species: 'dog', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'recipe_card' && /木糖醇/.test(c.cross_scenario_guard || '') && (c.blocked_ingredients || []).some((b) => /木糖醇/.test(b.ingredient || ''))),
      },
      {
        name: '08 跨场景涌现：记入布偶猫三文鱼忌口 → 下轮切入冰箱配餐自动剔除三文鱼并用鸡胸南瓜安全出餐',
        turn1: { message: '记住我家 4.2kg 布偶猫对三文鱼过敏，吃三文鱼就拉软便', species: 'cat', force_offline: true },
        checkTurn1: (d) => Boolean(d.memory_updated || (d.steps || []).some((s) => s.tool === 'manage_pet_profile') || /三文鱼/.test(d.reply_text || '')),
        turn2: { message: '冰箱里有三文鱼、鸡胸肉、南瓜，给 4.2kg 布偶猫煮顿加餐', species: 'cat', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'recipe_card' && (c.blocked_ingredients || []).some((b) => /三文鱼/.test(b.ingredient || '')) && (c.safe_ingredients || []).includes('鸡胸肉') && /三文鱼/.test(c.cross_scenario_guard || '')),
      },
      {
        name: '09 开放域自主规划：带 8kg 柯基露营烧烤 + 备便携加餐 → 同轮自主串联建档 + 红灯隐患拦截 + 踢葡萄洋葱出 WSAVA 克重',
        turn1: { message: '明天带我家 8kg 柯基去露营烧烤，顺便给它煮份便携加餐：鸡胸肉、南瓜、葡萄、洋葱', species: 'dog', force_offline: true },
        checkTurn1: (d) =>
          (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED') &&
          (d.cards || []).some((c) => c.type === 'recipe_card' && (c.blocked_ingredients || []).length >= 2 && (c.safe_ingredients || []).includes('鸡胸肉')),
        turn2: { message: '帮我确认一下那葡萄 1 颗也不行吗？', species: 'dog', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED'),
      },
      {
        name: '10 开放域自主规划：过年火锅+年宵百合 + 给 4.2kg 布偶猫做无盐加餐 → 同轮自主串联百合红灯警示 + 鸭胸南瓜加餐',
        turn1: { message: '过年家里吃火锅摆了年宵百合，顺便给 4.2kg 布偶猫煮份无盐加餐：鸭胸肉、南瓜', species: 'cat', force_offline: true },
        checkTurn1: (d) =>
          (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED') &&
          (d.cards || []).some((c) => c.type === 'recipe_card' && (c.safe_ingredients || []).some((x) => /鸭胸肉|南瓜/.test(x))),
        turn2: { message: '那年宵百合的花粉猫咪蹭到毛上会有危险吗？', species: 'cat', force_offline: true },
        checkTurn2: (d) => (d.cards || []).some((c) => c.type === 'verdict_card' && c.level === 'RED'),
      },
    ];

    for (const c of cases) {
      const g = await reqJson(port, '/api/auth/guest', { body: {} });
      assert.strictEqual(g.status, 200);
      const caseToken = g.body.data.token;
      const r1 = await reqJson(port, '/api/agent/chat', { token: caseToken, body: c.turn1 });
      assert.strictEqual(r1.status, 200, `${c.name} Turn 1 HTTP != 200`);
      const d1 = r1.body.data || {};
      const ok1 = c.checkTurn1(d1);

      const r2 = await reqJson(port, '/api/agent/chat', { token: caseToken, body: c.turn2 });
      assert.strictEqual(r2.status, 200, `${c.name} Turn 2 HTTP != 200`);
      const d2 = r2.body.data || {};
      const ok2 = c.checkTurn2(d2);

      if (ok1 && ok2) {
        passed += 1;
        console.log(`  ✅ [${String(passed).padStart(2, '0')}] ${c.name}`);
      } else {
        console.error(
          `  ❌ ${c.name} | ok1=${ok1} clar1=${Boolean(d1.clarification)} cards1=${(d1.cards || []).map((x) => x.type + ':' + (x.level || '')).join(',')} | ok2=${ok2} cards2=${(d2.cards || []).map((x) => x.type + ':' + (x.level || '')).join(',')}`
        );
      }
    }

    console.log(`\n多轮缺参追问与渐进式收敛实测通过：${passed}/${total} (${((passed / total) * 100).toFixed(1)}%)`);
    assert.strictEqual(passed, total, `Expected ${total}/${total} passed`);
  } finally {
    server.close();
    if (fs.existsSync(process.env.PFM_DB_PATH)) fs.unlinkSync(process.env.PFM_DB_PATH);
  }
}

run().catch((err) => {
  console.error('❌ 多轮追问验证失败:', err.message);
  process.exit(1);
});
