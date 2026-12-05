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
const { evaluateRules } = require('../src/rules/ruleEngine');
const { calculateNutritionPlan } = require('../src/services/nutritionCalculator');
const { signAlipayParams } = require('../src/services/alipayOAuth');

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

    console.log('=== 2. 鉴权、CSP、食谱防刷、纯免费无支付与分桶历史测试 ===');

    const u1 = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const u2 = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const token1 = u1.data.data.token;
    const token2 = u2.data.data.token;

    // 安全头 CSP 校验
    const healthRes = await reqJson(baseUrl, '/health');
    assert.ok(healthRes.headers.get('content-security-policy').includes("default-src 'self'"));
    assert.strictEqual(healthRes.data.version, '6.0.0');
    assert.strictEqual(healthRes.data.mcp_endpoint, '/api/mcp');
    assert.strictEqual(healthRes.data.agent_endpoint, '/api/agent/chat');
    passed += 1;
    console.log('  ✓ 安全响应头 (CSP) 与版本号 (6.0.0) 及 MCP/Agent 端点校验通过');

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
    assert.strictEqual(okRecipe.data.data.quota, undefined);
    passed += 1;
    console.log('  ✓ 食谱接口数量硬限 (400)、商业成品粮拦截与免费生成正常');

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

    // 纯免费版校验：多宠建档无限制、连续分析无次数限制、支付/计费接口已彻底移除、OAuth RSA2 签名正常
    const secondPet = await reqJson(baseUrl, '/api/pet/profile', {
      method: 'POST',
      token: token1,
      body: { species: 'dog', breed: '柯基', life_stage: 'adult', weight_kg: 11 },
    });
    assert.strictEqual(secondPet.status, 200);
    for (let i = 0; i < 4; i += 1) {
      const scanRes = await reqJson(baseUrl, '/api/food/analyze', {
        method: 'POST',
        token: token1,
        body: { text: '鲜鸡肉、南瓜' },
      });
      assert.strictEqual(scanRes.status, 200);
    }
    assert.strictEqual((await reqJson(baseUrl, '/api/billing/status', { token: token1 })).status, 404);
    assert.strictEqual((await reqJson(baseUrl, '/api/billing/mock-confirm', { method: 'POST', token: token1, body: {} })).status, 404);
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    assert.ok(signAlipayParams({ app_id: '2021000000000001', code: 'auth123456' }, privateKey).length > 32);
    passed += 1;
    console.log('  ✓ 支付/计费与次数限制已彻底移除（多宠/高频分析免费畅用，/api/billing/* 返回 404）');

    // H5 页面防 XSS、无模拟支付残留与本人删档
    const htmlRes = await reqJson(baseUrl, '/');
    assert.strictEqual(htmlRes.status, 200);
    const htmlText = String(htmlRes.data);
    assert.ok(htmlText.includes('escapeHtml'));
    assert.ok(htmlText.includes('thought-chain') && htmlText.includes('/api/agent/chat'));
    assert.ok(!htmlText.includes('模拟支付') && !htmlText.includes('mock-confirm') && !htmlText.includes('payModal'));
    const delSelf = await reqJson(baseUrl, `/api/pet/profile/${petId}`, { method: 'DELETE', token: token1 });
    assert.strictEqual(delSelf.status, 200);
    passed += 1;
    console.log('  ✓ H5 对话式页面 (防 XSS、ThoughtChain、无模拟支付残留) 与本人删除档案通过');

    console.log('=== 3. 自主 Agent 流式编排、缺参追问、标准 MCP + MCP Apps (ui://) 与 SKILL 自测 ===');

    // 3.1 /api/agent/chat 真 NDJSON 流式推送：红灯急诊 + 24h宠医HITL确认卡 + 追问体重时间 + 30秒口播
    const streamRes = await fetch(`${baseUrl}/api/agent/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token1}` },
      body: JSON.stringify({
        message: '我家狗吃了无糖酸奶，配料有木糖醇怎么办',
        stream: true,
        force_offline: true,
      }),
    });
    assert.strictEqual(streamRes.status, 200);
    const streamEvents = (await streamRes.text()).trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(streamEvents.some((e) => e.type === 'thought_step' && e.step.status === 'running'));
    assert.ok(streamEvents.some((e) => e.type === 'thought_step' && e.step.status === 'done'));
    const streamFinal = streamEvents.find((e) => e.type === 'result')?.data;
    assert.ok(streamFinal, '缺少最终 result 事件');
    const redCard = streamFinal.cards.find((c) => c.type === 'verdict_card');
    assert.strictEqual(redCard.level, 'RED');
    assert.strictEqual(redCard.hard_locked, true);
    assert.ok(redCard.emergency_tip.includes('切勿盲目自行催吐'));
    const vetCard = streamFinal.cards.find((c) => c.type === 'alipay_hitl_card' && c.card_kind === 'vet_emergency_triage');
    assert.ok(vetCard && vetCard.requires_user_confirmation === true && vetCard.free_service === true);
    assert.ok(streamFinal.voice_summary_30s.length > 10 && streamFinal.voice_summary_30s.length <= 120);
    passed += 1;
    console.log('  ✓ /api/agent/chat NDJSON 真流式 Tool Trace + 红灯硬锁 + 24h宠医HITL卡 + 30秒口播通过');

    // 3.2 多工具协同：同轮写入过敏原轻记忆并立即触发红灯过敏拦截
    const chainRes = await reqJson(baseUrl, '/api/agent/chat', {
      method: 'POST',
      token: token2,
      body: {
        message: '记住我家猫吃三文鱼就拉软便，顺便帮我看看这款鲜三文鱼猫罐头能吃吗',
        force_offline: true,
      },
    });
    assert.strictEqual(chainRes.status, 200);
    assert.strictEqual(chainRes.data.data.memory_updated, true);
    const chainedVerdict = chainRes.data.data.cards.find((c) => c.type === 'verdict_card');
    assert.strictEqual(chainedVerdict.level, 'RED');
    assert.ok(chainedVerdict.rule_hits.some((h) => h.id === 'ALLERGEN_MATCH'));
    passed += 1;
    console.log('  ✓ 自主 Agent 同轮多工具协同（轻记忆落库 → 过敏原红灯硬拦截）通过');

    // 3.3 缺参主动追问
    const clarifyRes = await reqJson(baseUrl, '/api/agent/chat', {
      method: 'POST',
      token: token2,
      body: { message: '冰箱里剩点肉，想煮一顿加餐', force_offline: true },
    });
    assert.strictEqual(clarifyRes.status, 200);
    assert.ok(clarifyRes.data.data.clarification && clarifyRes.data.data.clarification.quick_options.length >= 2);
    passed += 1;
    console.log('  ✓ 缺参主动追问（clarification + quick_options）通过');

    // 3.4 标准 Streamable HTTP MCP Server + SEP-1865 MCP Apps (ui://) + Prompts
    const mcpPost = (payload) =>
      fetch(`${baseUrl}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(payload),
      }).then(async (r) => ({ status: r.status, json: await r.json() }));

    const mcpInit = await mcpPost({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
    });
    assert.strictEqual(mcpInit.status, 200);
    assert.strictEqual(mcpInit.json.result.serverInfo.name, 'pet-food-mirror-mcp-server');

    const mcpTools = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    assert.strictEqual(mcpTools.json.result.tools.length, 6);
    const analyzeTool = mcpTools.json.result.tools.find((t) => t.name === 'pet_analyze_food');
    assert.strictEqual(analyzeTool._meta?.ui?.resourceUri, 'ui://pet-food-mirror/verdict-card.html');
    assert.ok(mcpTools.json.result.tools.some((t) => t.name === 'search_pet_knowledge_base'));

    const mcpKbCall = await mcpPost({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: {
        name: 'search_pet_knowledge_base',
        arguments: { query: '绿萝', species: 'cat' },
      },
    });
    assert.ok(mcpKbCall.json.result.structuredContent.kb_total >= 1200);
    assert.ok(mcpKbCall.json.result.structuredContent.items.some((x) => x.level === 'RED'));

    const mcpCall = await mcpPost({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'pet_analyze_food',
        arguments: { text: '无糖酸奶，配料：木糖醇', species: 'dog' },
      },
    });
    assert.strictEqual(mcpCall.json.result.structuredContent.level, 'RED');
    assert.ok(mcpCall.json.result.structuredContent.voice_summary_30s.length <= 120);

    const mcpResRead = await mcpPost({
      jsonrpc: '2.0',
      id: 4,
      method: 'resources/read',
      params: { uri: 'ui://pet-food-mirror/recipe-card.html' },
    });
    assert.strictEqual(mcpResRead.json.result.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(mcpResRead.json.result.contents[0].text.includes('weightRange'));

    const mcpPrompt = await mcpPost({
      jsonrpc: '2.0',
      id: 5,
      method: 'prompts/get',
      params: { name: 'quick_food_safety_check', arguments: { species: 'dog', food_text: '青提' } },
    });
    assert.ok(mcpPrompt.json.result.messages[0].content.text.includes('pet_analyze_food'));
    passed += 1;
    console.log('  ✓ 标准 Streamable HTTP MCP Server（6 工具含大知识库检索 + 2 张 ui:// MCP Apps + Prompts）全链路通过');

    // 3.5 skill/SKILL.md 与 12 条意图自测集完整性校验
    const skillPath = path.resolve(__dirname, '../../skill/SKILL.md');
    const evalsPath = path.resolve(__dirname, '../../skill/evals/evals.json');
    assert.ok(fs.existsSync(skillPath) && fs.readFileSync(skillPath, 'utf8').includes('pet_analyze_food'));
    const evalsJson = JSON.parse(fs.readFileSync(evalsPath, 'utf8'));
    assert.ok(evalsJson.evals.length >= 10);
    assert.ok(evalsJson.evals.some((e) => e.should_trigger === false));
    passed += 1;
    console.log(`  ✓ skill/SKILL.md 与 ${evalsJson.evals.length} 条意图自测集（含正反例）校验通过`);

    // 3.6 1,215 条毒理与植物大知识库 + 44 款真实品牌公开配料初筛 + 两款配料对比校验
    const rulesRes = await reqJson(baseUrl, '/api/rules?q=' + encodeURIComponent('木糖醇'));
    assert.strictEqual(rulesRes.status, 200);
    assert.ok(rulesRes.data.data.summary.total >= 1200, `Expected >=1200 KB entries, got ${rulesRes.data.data.summary.total}`);
    assert.ok(rulesRes.data.data.items.some((r) => r.id === 'TOX_001'));

    // 中文植物检索（ASPCA 开源植物库） + 个体体质二次排查校验
    const plantRes = await reqJson(baseUrl, '/api/rules?q=' + encodeURIComponent('龟背竹') + '&species=cat');
    assert.strictEqual(plantRes.status, 200);
    assert.ok(plantRes.data.data.items.some((r) => r.id.startsWith('PLT_') && r.level === 'RED'));

    const condRes = await reqJson(
      baseUrl,
      '/api/rules?q=' + encodeURIComponent('香蕉') + '&species=cat&health_tags=' + encodeURIComponent('肾病')
    );
    assert.strictEqual(condRes.status, 200);
    const bananaItem = condRes.data.data.items.find((r) => r.name === '香蕉');
    assert.ok(bananaItem && bananaItem.personal_alerts.length > 0, 'Kidney disease secondary screening should flag banana');
    passed += 1;
    console.log(`  ✓ GET /api/rules（${rulesRes.data.data.summary.total} 条中英双语大知识库 + ASPCA 植物 + 个体体质二次排查）通过`);

    const brandsRes = await reqJson(baseUrl, '/api/rules/brands?species=cat&allergens=' + encodeURIComponent('三文鱼'));
    assert.strictEqual(brandsRes.status, 200);
    assert.ok(brandsRes.data.data.total >= 40, `Expected >=40 cleaned real brand foods, got ${brandsRes.data.data.total}`);
    assert.ok(!brandsRes.data.data.items.some((b) => /对照样本|平价样本/.test(b.name + b.brand)), 'Synthetic mock items should be removed');
    const acana = brandsRes.data.data.items.find((b) => b.id === 'FOOD_03');
    assert.strictEqual(acana.level, 'RED', 'Salmon allergen should upgrade salmon cat food to RED');
    passed += 1;
    console.log(`  ✓ GET /api/rules/brands（${brandsRes.data.data.total} 款真实品牌配料初筛 + 无虚构样本 + 忌口联动红灯）通过`);

    const pkRes = await reqJson(baseUrl, '/api/rules/compare', {
      method: 'POST',
      body: { id_a: 'FOOD_01', id_b: 'FOOD_36', species: 'cat' },
    });
    assert.strictEqual(pkRes.status, 200);
    assert.strictEqual(pkRes.data.data.a.level, 'GREEN');
    assert.ok(pkRes.data.data.a.safety_score > pkRes.data.data.b.safety_score);
    assert.ok(pkRes.data.data.verdict.includes('鲜朗'));
    passed += 1;
    console.log('  ✓ POST /api/rules/compare（鲜朗 vs 皇家真实品牌配料初筛对比）通过');

    // 3.6b AI 挂载大知识库 RAG 联动校验（猫啃龟背竹 -> ASPCA 红灯拦截；肾病猫吃杨桃 -> 红灯拦截）
    const plantAgentRes = await reqJson(baseUrl, '/api/agent/chat', {
      method: 'POST',
      token: token1,
      body: { message: '我家猫刚啃了一口龟背竹，有毒吗？', species: 'cat', force_offline: true },
    });
    assert.strictEqual(plantAgentRes.status, 200);
    const plantCard = plantAgentRes.data.data.cards.find((c) => c.type === 'verdict_card');
    assert.ok(plantCard && plantCard.level === 'RED', 'Monstera plant should trigger RED lock from extended KB');
    assert.ok(Array.isArray(plantCard.kb_evidence) && plantCard.kb_evidence.length >= 1, 'Verdict should carry KB RAG evidence');
    passed += 1;
    console.log('  ✓ AI 挂载 1,215 条大知识库（猫啃龟背竹 ASPCA 红灯拦截 + kb_evidence 溯源）通过');

    // 3.6c 全站零「公益」字样残留校验
    const idxHtml = fs.readFileSync(path.resolve(__dirname, '../public/index.html'), 'utf8');
    const mcpSrc = fs.readFileSync(path.resolve(__dirname, '../src/mcp/mcpServer.js'), 'utf8');
    const uiCardSrc = fs.readFileSync(path.resolve(__dirname, '../src/mcp/uiCards.js'), 'utf8');
    assert.ok(!idxHtml.includes('公益') && !mcpSrc.includes('公益') && !uiCardSrc.includes('公益'), 'Public-welfare wording should be completely removed');
    passed += 1;
    console.log('  ✓ 全站清理「公益工具」字样校验通过');

    // 3.7 游客转正注册账号 + 档案/头像无缝迁移 + 登录鉴权 + 分层出处校验
    const gSess = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const gToken = gSess.data.data.token;
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const gPet = await reqJson(baseUrl, '/api/pet/profile', {
      method: 'POST',
      token: gToken,
      body: { species: 'cat', breed: '橘猫', weight_kg: 5.5, avatar_data_url: tinyPng },
    });
    assert.strictEqual(gPet.status, 200);
    assert.strictEqual(gPet.data.data.avatar_data_url, tinyPng);

    const regRes = await reqJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      token: gToken,
      body: { account: 'petowner01', password: 'Password123', nickname: '橘座铲屎官' },
    });
    assert.strictEqual(regRes.status, 201);
    assert.strictEqual(regRes.data.data.migrated_pets, 1);
    const accToken = regRes.data.data.token;

    const meRes = await reqJson(baseUrl, '/api/auth/me', { token: accToken });
    assert.strictEqual(meRes.status, 200);
    assert.strictEqual(meRes.data.data.is_guest, false);
    assert.strictEqual(meRes.data.data.nickname, '橘座铲屎官');

    const migratedPets = await reqJson(baseUrl, '/api/pet/profile', { token: accToken });
    assert.strictEqual(migratedPets.data.data.length, 1);
    assert.strictEqual(migratedPets.data.data[0].breed, '橘猫');
    assert.strictEqual(migratedPets.data.data[0].avatar_data_url, tinyPng);

    const badLogin = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { account: 'petowner01', password: 'wrongpassword' },
    });
    assert.strictEqual(badLogin.status, 401);

    const okLogin = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { account: 'petowner01', password: 'Password123' },
    });
    assert.strictEqual(okLogin.status, 200);
    assert.strictEqual(okLogin.data.data.account, 'petowner01');
    passed += 1;
    console.log('  ✓ 游客模式一键转正注册账号 + 档案/真照头像迁移 + 密码登录鉴权通过');

    // 3.8 拍照一键建档接口（诚实拒识/无视觉Key不伪造猫狗） + 毒理词典分层出处校验
    const idRes = await reqJson(baseUrl, '/api/pet/identify', {
      method: 'POST',
      token: accToken,
      body: { image_base64: tinyPng },
    });
    assert.strictEqual(idRes.status, 200);
    assert.strictEqual(idRes.data.ok, true);
    // 1x1 透明像素图或离线无 Key 环境绝不可强行编造成猫或狗
    assert.strictEqual(idRes.data.data.is_pet, false);
    assert.strictEqual(idRes.data.data.species, 'none');
    assert.ok(typeof idRes.data.data.reject_reason === 'string' && idRes.data.data.reject_reason.length > 0);

    const allRulesRes = await reqJson(baseUrl, '/api/rules');
    const tiers = new Set(allRulesRes.data.data.items.map((r) => r.source_tier));
    assert.ok(tiers.has('clinical_toxicology') && tiers.has('nutrition_guidance'));
    passed += 1;
    console.log('  ✓ POST /api/pet/identify（拍照一键识别建档）与 90 条规则分层出处校验通过');

    // 3.9 宠粮个体化体质初筛（肾病/易软便）与 POST /api/rules/ai-analyze 个体 AI 分析校验
    const kidneyBrands = await reqJson(baseUrl, '/api/rules/brands?species=cat&health_tags=肾病');
    assert.strictEqual(kidneyBrands.status, 200);
    const highProteinCat = kidneyBrands.data.data.items.find((x) => x.id === 'FOOD_01');
    assert.ok(highProteinCat && Array.isArray(highProteinCat.personal_alerts) && highProteinCat.personal_alerts.some((a) => a.includes('肾病')));

    const aiAnalyzeRes = await reqJson(baseUrl, '/api/rules/ai-analyze', {
      method: 'POST',
      body: {
        mode: 'compare',
        id_a: 'FOOD_01',
        id_b: 'FOOD_36',
        pet_profile: {
          species: 'cat',
          breed: '缅因猫',
          weight_kg: 5.5,
          life_stage: 'adult',
          health_tags: ['易软便'],
          allergens: [],
        },
      },
    });
    assert.strictEqual(aiAnalyzeRes.status, 200);
    assert.ok(aiAnalyzeRes.data.data.analysis.summary.length > 5);
    assert.ok(aiAnalyzeRes.data.data.analysis.feeding_plan.includes('g/日') || aiAnalyzeRes.data.data.analysis.feeding_plan.includes('克'));
    passed += 1;
    console.log('  ✓ 宠粮个体化健康体质初筛 + POST /api/rules/ai-analyze（按档案与体重 WSAVA 个体分析）通过');

    // 3.10 扩展体质标签（心脏病/肝病/自定义）保存与排雷 + /api/tts 参数校验
    const extPetRes = await reqJson(baseUrl, '/api/pet/profile', {
      method: 'POST',
      token: accToken,
      body: {
        species: 'dog',
        breed: '柯基（示例）',
        weight_kg: 9.5,
        body_condition: '偏胖',
        allergens: ['鸡肉粉'],
        health_tags: ['胰腺炎', '心脏病', '低镁饮食'],
      },
    });
    assert.strictEqual(extPetRes.status, 200);
    assert.ok(extPetRes.data.data.health_tags.includes('心脏病') && extPetRes.data.data.health_tags.includes('低镁饮食'));

    const ttsBad = await reqJson(baseUrl, '/api/tts');
    assert.strictEqual(ttsBad.status, 400);

    // 3.11 自定义长尾宠粮配料初筛并加入两款 PK
    const customEval = await reqJson(baseUrl, '/api/rules/evaluate-custom', {
      method: 'POST',
      body: {
        name: '某国产长尾三文鱼烘焙猫粮',
        ingredients_text: '鲜鸡肉、鲜三文鱼、三文鱼油、南瓜粉、牛磺酸',
        pet_profile: { species: 'cat', breed: '布偶猫', weight_kg: 4.2, allergens: ['三文鱼'], health_tags: ['易软便'] },
      },
    });
    assert.strictEqual(customEval.status, 200);
    assert.strictEqual(customEval.data.data.level, 'RED');

    // 3.12 7/10天科学换粮日历与每日便便打卡自适应放缓校验
    const trnCreate = await reqJson(baseUrl, '/api/pet/transitions', {
      method: 'POST',
      token: accToken,
      body: {
        target_food: '皇家室内成猫全价粮',
        species: 'cat',
        health_tags: ['易软便', '玻璃胃'],
      },
    });
    assert.strictEqual(trnCreate.status, 201);
    assert.strictEqual(trnCreate.data.data.total_days, 10);
    assert.strictEqual(trnCreate.data.data.today_new_pct, 10);
    const planId = trnCreate.data.data.plan_id;

    const trnNormal = await reqJson(baseUrl, `/api/pet/transitions/${planId}/checkin`, {
      method: 'POST',
      token: accToken,
      body: { stool_status: 'normal' },
    });
    assert.strictEqual(trnNormal.status, 200);
    assert.strictEqual(trnNormal.data.data.current_day, 2);

    const trnSoft = await reqJson(baseUrl, `/api/pet/transitions/${planId}/checkin`, {
      method: 'POST',
      token: accToken,
      body: { stool_status: 'soft' },
    });
    assert.strictEqual(trnSoft.status, 200);
    assert.strictEqual(trnSoft.data.data.status, 'slowed');
    assert.strictEqual(trnSoft.data.data.current_day, 2);

    // 3.13 主动照护多工具串联（写入过敏原 -> 红灯拦截 -> 主动筛出无三文鱼安全替代粮）+ 包装 OCR 接口校验
    const proactiveRes = await reqJson(baseUrl, '/api/agent/chat', {
      method: 'POST',
      token: accToken,
      body: {
        message: '记住我家 4.2kg 布偶猫吃三文鱼就拉软便，帮我看看这款含鲜三文鱼的猫罐头能吃吗，并给它推荐无三文鱼替代粮',
        force_offline: true,
      },
    });
    assert.strictEqual(proactiveRes.status, 200);
    const pCards = proactiveRes.data.data.cards || [];
    const pRed = pCards.find((c) => c.type === 'verdict_card');
    const pCare = pCards.find((c) => c.type === 'proactive_care_card');
    assert.ok(pRed && pRed.level === 'RED', 'Salmon can should trigger RED allergen block');
    assert.ok(pCare && Array.isArray(pCare.alternatives) && pCare.alternatives.length >= 1, 'Proactive care card should return safe alternatives');
    assert.ok(
      pCare.alternatives.every((a) => !/三文鱼/.test(`${a.name} ${a.highlights}`)),
      'Recommended alternatives must not contain salmon'
    );

    const ocrBad = await reqJson(baseUrl, '/api/rules/ocr-ingredients', { method: 'POST', body: {} });
    assert.strictEqual(ocrBad.status, 400);

    // 3.14 家人实时共享忌口档案链接 + 公开免登录查看 + 家人一键同步导入
    const shareCreate = await reqJson(baseUrl, '/api/pet/share', {
      method: 'POST',
      token: accToken,
      body: {},
    });
    assert.strictEqual(shareCreate.status, 201);
    const shareCode = shareCreate.data.data.share_code;
    assert.ok(shareCode && shareCode.length >= 6);

    const sharePublic = await reqJson(baseUrl, `/api/family/${shareCode}`);
    assert.strictEqual(sharePublic.status, 200);
    assert.ok(sharePublic.data.data.pet && sharePublic.data.data.share_code === shareCode);

    const famGuest = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const famAdopt = await reqJson(baseUrl, `/api/pet/share/${shareCode}/adopt`, {
      method: 'POST',
      token: famGuest.data.data.token,
    });
    assert.strictEqual(famAdopt.status, 201);
    assert.strictEqual(famAdopt.data.data.shared_from_code, shareCode);

    passed += 1;
    console.log('  ✓ 扩展体质 + /api/tts + 长尾自定义 PK + 换粮打卡 + 主动安全替代串联 + 家人实时共享协作通过');

    // 3.15 严格 CORS 白名单安全校验（放行官方 *.qmuse.pub / *.alipay.com，403 拦截未授权第三方来源）
    const allowedOrigins = [
      'https://nengweima.app.qmuse.pub',
      'https://render.qmuse.pub',
      'https://open.alipay.com',
      'https://petfood.cc.cd',
    ];
    for (const origin of allowedOrigins) {
      const pre = await fetch(`${baseUrl}/api/rules?species=cat&limit=1`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, Authorization',
        },
      });
      assert.ok(pre.status === 204 || pre.status === 200, `Preflight failed for ${origin}: ${pre.status}`);
      assert.strictEqual(pre.headers.get('access-control-allow-origin'), origin);

      const getRes = await fetch(`${baseUrl}/api/rules?species=cat&limit=1`, {
        headers: { Origin: origin },
      });
      assert.strictEqual(getRes.status, 200);
      assert.strictEqual(getRes.headers.get('access-control-allow-origin'), origin);
    }

    const blockedOrigins = ['https://evil-phishing.example.com', 'http://demo.app.qmuse.pub', 'https://qmuse.pub.evil.com'];
    for (const origin of blockedOrigins) {
      const badPre = await fetch(`${baseUrl}/api/rules?species=cat&limit=1`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
      });
      assert.strictEqual(badPre.status, 403, `Expected 403 preflight for ${origin}`);
      assert.strictEqual(badPre.headers.get('access-control-allow-origin'), null);

      const badGet = await fetch(`${baseUrl}/api/rules?species=cat&limit=1`, {
        headers: { Origin: origin },
      });
      assert.strictEqual(badGet.status, 403, `Expected 403 GET for ${origin}`);
      assert.strictEqual(badGet.headers.get('access-control-allow-origin'), null);
    }
    passed += 1;
    console.log('  ✓ 严格 CORS 白名单（放行 *.qmuse.pub/*.alipay.com/petfood.cc.cd，403 拦截伪造与非 HTTPS 来源）通过');

    // 3.16 专项安全与数据清洗回归：换粮 IDOR 防护 + MCP 命名空间隔离 + GET /api/mcp 6 工具 + 动态 238 品牌数 + kb 清洗 + favicon/robots + TTS 前导横线清洗
    const victimPetId = extPetRes.data.data.pet_id;
    const idorTrn = await reqJson(baseUrl, '/api/pet/transitions', {
      method: 'POST',
      token: famGuest.data.data.token,
      body: { pet_id: victimPetId, target_food: '偷看别人宠物档案测试粮' },
    });
    assert.strictEqual(idorTrn.status, 403, 'Cross-user pet_id in transitions must return 403');

    const mcpMeta = await reqJson(baseUrl, '/api/mcp');
    assert.strictEqual(mcpMeta.status, 200);
    assert.strictEqual(mcpMeta.data.tools.length, 6);
    assert.ok(mcpMeta.data.tools.includes('search_pet_knowledge_base'));

    const mcpCrossRead = await reqJson(baseUrl, '/api/mcp', {
      method: 'POST',
      headers: { Accept: 'application/json, text/event-stream' },
      body: {
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'pet_manage_profile', arguments: { action: 'get', user_id: regRes.data.data.user_id } },
      },
    });
    assert.strictEqual(mcpCrossRead.status, 200);
    assert.strictEqual(
      mcpCrossRead.data.result.structuredContent.count,
      0,
      'MCP pet_manage_profile must isolate namespace and never read web usr_* accounts'
    );

    assert.ok(
      rulesRes.data.data.summary.brand_catalog_note.includes('238'),
      'brand_catalog_note should reflect dynamic 238 brands'
    );
    const zzPlantRes = await reqJson(baseUrl, '/api/rules?q=' + encodeURIComponent('金钱树') + '&species=cat');
    assert.strictEqual(zzPlantRes.status, 200);
    assert.ok(zzPlantRes.data.data.items.some((x) => x.name === '金钱树' && x.level === 'RED'));

    const favRes = await fetch(`${baseUrl}/favicon.ico`);
    const robRes = await fetch(`${baseUrl}/robots.txt`);
    assert.strictEqual(favRes.status, 200);
    assert.strictEqual(robRes.status, 200);

    const ttsDashOnly = await reqJson(baseUrl, '/api/tts?text=---');
    assert.strictEqual(ttsDashOnly.status, 400);

    passed += 1;
    console.log('  ✓ 换粮 IDOR 拦截 + MCP 账号隔离 + 6 工具清单 + 238 动态文案 + 知识库清洗 + favicon/robots 回归通过');

    console.log(`\n✅ Pet-Food-Mirror v6.0 test suite passed (${passed}/${passed} checks)!`);
  } finally {
    server.close();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
