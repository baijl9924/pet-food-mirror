const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

const tmpDb = path.join(os.tmpdir(), `pfm_test_${process.pid}_${Date.now()}.json`);
process.env.PFM_DB_PATH = tmpDb;
process.env.NODE_ENV = 'test';

const app = require('../src/app');
const config = require('../src/config/env');
const { evaluateRules } = require('../src/rules/ruleEngine');
const { calculateNutritionPlan } = require('../src/services/nutritionCalculator');
const { verifyAlipayNotifySignature, signAlipayParams } = require('../src/mcp/alipayMcp');

async function reqJson(baseUrl, urlPath, { method = 'GET', body = null, token = null, form = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body) {
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(body).toString();
    } else {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  const res = await fetch(`${baseUrl}${urlPath}`, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, data };
}

async function run() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  let passed = 0;

  const check = (name, fn) => {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  try {
    console.log('=== 1. 规则引擎防误杀 + 防绕过 + 位次精度测试 ===');

    check('8 大致死毒物绕过用例全部红灯拦截', () => {
      const lethalCases = [
        ['无糖巧克力', 'dog'],
        ['零蔗糖黑巧', 'dog'],
        ['无糖口香糖', 'dog'],
        ['10%葡萄干', 'dog'],
        ['0.5%木糖醇', 'dog'],
        ['20g洋葱粉', 'cat'],
        ['不含防腐剂巧克力', 'dog'],
        ['不含木糖醇但加了木糖醇', 'dog'],
      ];
      for (const [text, sp] of lethalCases) {
        const r = evaluateRules(text, { species: sp });
        assert.strictEqual(r.locked_level, 'RED', `绕过漏洞！${text} (${sp}) 得到 ${r.locked_level}`);
      }
    });

    check('高频合法成分与白名单（啤酒酵母粉/葡萄糖胺/鸡肉粉/大黄鱼/宠物小鱼干/xylitol-free）零误杀', () => {
      const r = evaluateRules(
        '配料表：鲜鸡肉（去骨，去皮，新鲜）、鸡肉粉、大黄鱼、啤酒酵母粉、宠物小鱼干、三文鱼油、牛磺酸、葡萄糖胺、氯化钠、无乳糖羊奶粉、xylitol-free',
        { species: 'cat' }
      );
      assert.strictEqual(r.locked_level, 'GREEN', `误杀：${JSON.stringify(r.rule_hits)}`);
      assert.strictEqual(evaluateRules('牛油果果肉', { species: 'cat' }).locked_level, 'YELLOW');
    });

    check('括号内逗号不稀释主配料位次（第 5 位食盐精准命中）', () => {
      const r = evaluateRules('配料：水、鸡肉（去骨，去皮，新鲜）、三文鱼、胡萝卜、食盐', { species: 'cat' });
      assert.strictEqual(r.locked_level, 'YELLOW');
      assert.strictEqual(r.rule_hits[0].ingredient_position, 5);
    });

    check('中式高频毒物（青提/蒜泥/葱油/鸡骨头/生鸡蛋/零糖酸奶）精准识别', () => {
      assert.strictEqual(evaluateRules('阳光玫瑰青提', { species: 'dog' }).locked_level, 'RED');
      assert.strictEqual(evaluateRules('蒜泥葱油面', { species: 'cat' }).locked_level, 'RED');
      assert.strictEqual(evaluateRules('剩菜鸡骨头', { species: 'dog' }).locked_level, 'RED');
      assert.strictEqual(evaluateRules('零糖酸奶', { species: 'dog' }).locked_level, 'RED');
      assert.strictEqual(evaluateRules('生鸡蛋', { species: 'cat' }).locked_level, 'YELLOW');
    });

    check('紧急误食不明药片伴抽搐症状必须红灯+急救指引', () => {
      const r = evaluateRules('我家猫刚才偷吃了桌上不明白色药片，现在口吐白沫抽搐怎么办', { species: 'cat' });
      assert.strictEqual(r.locked_level, 'RED');
      assert.ok(r.emergency_tip.includes('切勿盲目自行催吐'));
    });

    check('WSAVA RER/DER 幼宠偏胖保护系数与体重边界正确', () => {
      const kittenFat = calculateNutritionPlan({ species: 'cat', life_stage: 'kitten_puppy', body_condition: '偏胖', weight_kg: 2.5 });
      assert.strictEqual(kittenFat.der_factor, 1.8);
      const invalidWeight = calculateNutritionPlan({ species: 'dog', weight_kg: 500 });
      assert.strictEqual(invalidWeight.weight_assumed, true);
    });

    console.log('=== 2. 鉴权、CSP、食谱防刷、RSA2 验签、并发幂等与分桶历史测试 ===');

    const u1 = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const u2 = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const token1 = u1.data.data.token;
    const token2 = u2.data.data.token;

    // 安全头 CSP 校验
    const healthRes = await reqJson(baseUrl, '/health');
    assert.ok(healthRes.headers.get('content-security-policy').includes("default-src 'self'"));
    assert.strictEqual(healthRes.data.version, '5.0.0');
    passed += 1;
    console.log('  ✓ 安全响应头 (CSP) 与版本号 (5.0.0) 校验通过');

    // 非法 Token 401
    const badAuth = await reqJson(baseUrl, '/api/pet/profile', { token: 'fake.invalid.token' });
    assert.strictEqual(badAuth.status, 401);
    passed += 1;
    console.log('  ✓ 非法 Bearer Token 立即返回 401');

    // 建档与跨用户 IDOR 403
    const petRes = await reqJson(baseUrl, '/api/pet/profile', {
      method: 'POST',
      token: token1,
      body: { species: 'cat', breed: '英短蓝猫', life_stage: 'adult', weight_kg: 4.2, allergens: ['鸡肉'], health_tags: ['易软便'] },
    });
    const petId = petRes.data.data.pet_id;
    assert.strictEqual((await reqJson(baseUrl, `/api/pet/profile?pet_id=${petId}`, { token: token2 })).status, 403);
    assert.strictEqual((await reqJson(baseUrl, `/api/pet/profile/${petId}`, { method: 'DELETE', token: token2 })).status, 403);
    passed += 1;
    console.log('  ✓ 服务端签名 Token 严格隔离跨用户读写删 (403)');

    // 食谱输入上限 + 商业成品粮拦截 + 额度消耗
    const tooMany = await reqJson(baseUrl, '/api/recipe/quick', {
      method: 'POST',
      token: token1,
      body: { ingredients: Array.from({ length: 16 }, (_, i) => `食材${i}`) },
    });
    assert.strictEqual(tooMany.status, 400);

    const commercialBlocked = await reqJson(baseUrl, '/api/recipe/quick', {
      method: 'POST',
      token: token1,
      body: { species: 'dog', ingredients: ['猫粮'] },
    });
    assert.strictEqual(commercialBlocked.data.data.safe_check, 'BLOCKED');

    const okRecipe = await reqJson(baseUrl, '/api/recipe/quick', {
      method: 'POST',
      token: token1,
      body: { pet_id: petId, ingredients: ['鸭胸肉', '南瓜', '蛋黄'] },
    });
    assert.strictEqual(okRecipe.status, 200);
    assert.strictEqual(okRecipe.data.data.quota.free_used_today, 1);
    passed += 1;
    console.log('  ✓ 食谱接口数量硬限 (400)、商业成品粮拦截与额度扣减正常');

    // 按用户分桶历史隔离
    await reqJson(baseUrl, '/api/food/analyze', { method: 'POST', token: token1, body: { text: '鲜鸭肉、南瓜' } });
    await reqJson(baseUrl, '/api/food/analyze', { method: 'POST', token: token2, body: { text: '木糖醇', species: 'dog' } });
    const hist1 = await reqJson(baseUrl, '/api/food/history', { token: token1 });
    const hist2 = await reqJson(baseUrl, '/api/food/history', { token: token2 });
    assert.strictEqual(hist1.data.data.length, 1);
    assert.strictEqual(hist2.data.data.length, 1);
    assert.strictEqual(hist2.data.data[0].level, 'RED');
    passed += 1;
    console.log('  ✓ history_by_user 分桶历史记录严格跨用户隔离');

    // 真实 RSA2 密钥对签名/验签 + 支付宝 OAuth 参数签名 + 5 并发回调严格幂等
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    config.alipay.pubKey = publicKey;
    config.alipay.appKey = privateKey;
    config.alipay.appId = '2021000000000001';

    const orderRes = await reqJson(baseUrl, '/api/billing/order', {
      method: 'POST',
      token: token1,
      body: { plan_id: 'times_10' },
    });
    const tradeNo = orderRes.data.data.out_trade_no;
    const notifyParams = {
      app_id: '2021000000000001',
      out_trade_no: tradeNo,
      total_amount: '9.90',
      trade_status: 'TRADE_SUCCESS',
    };
    const validSign = signAlipayParams(notifyParams, privateKey);
    assert.strictEqual(verifyAlipayNotifySignature({ ...notifyParams, sign: validSign }), true);

    const concurrentNotifies = await Promise.all(
      Array.from({ length: 5 }, () =>
        reqJson(baseUrl, '/api/billing/alipay-notify', {
          method: 'POST',
          form: true,
          body: { ...notifyParams, sign: validSign },
        })
      )
    );
    assert.ok(concurrentNotifies.every((r) => r.status === 200 && r.data === 'success'));
    const statusAfter = await reqJson(baseUrl, '/api/billing/status', { token: token1 });
    assert.strictEqual(statusAfter.data.data.remaining_times, 10);
    passed += 1;
    console.log('  ✓ 支付宝 RSA2 加签/验签 + 5 并发回调严格幂等 (余 10 次)');

    // H5 沙盒加载与本人删档
    const htmlRes = await reqJson(baseUrl, '/');
    assert.strictEqual(htmlRes.status, 200);
    assert.ok(String(htmlRes.data).includes('escapeHtml'));
    const delSelf = await reqJson(baseUrl, `/api/pet/profile/${petId}`, { method: 'DELETE', token: token1 });
    assert.strictEqual(delSelf.status, 200);
    passed += 1;
    console.log('  ✓ 本地 H5 沙盒 (防 XSS 版) 与本人删除档案通过');

    console.log(`\n✅ Round 5 final test suite passed (${passed}/${passed} checks)!`);
  } finally {
    server.close();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
