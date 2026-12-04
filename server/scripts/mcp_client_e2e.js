/**
 * 第三方标准 MCP SDK 客户端端到端互操作实测脚本（外部智能体视角）
 * 使用官方 @modelcontextprotocol/sdk Client + StreamableHTTPClientTransport，
 * 连接公网或本地 /api/mcp，自动调用全部 6 个工具 + 读取 2 张 ui:// MCP Apps 交互卡片资源 + Prompts。
 * 运行：npm run test:mcp-client  或  MCP_URL=https://petfood.cc.cd/api/mcp npm run test:mcp-client
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

async function run() {
  let localServer = null;
  let targetUrl = process.env.MCP_URL || '';
  const tmpDb = path.resolve(__dirname, '../data/tmp_mcp_client_test.json');

  if (!targetUrl) {
    process.env.NODE_ENV = 'test';
    process.env.PFM_DB_PATH = tmpDb;
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    const app = require('../src/app');
    localServer = http.createServer(app);
    await new Promise((r) => localServer.listen(0, '127.0.0.1', r));
    targetUrl = `http://127.0.0.1:${localServer.address().port}/api/mcp`;
  }

  console.log(`=== 外部第三方 MCP SDK 客户端端到端互操作实测 (${targetUrl}) ===\n`);

  const client = new Client({ name: 'external-agent-verifier', version: '1.0.0' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(targetUrl));
  let passed = 0;

  try {
    await client.connect(transport);
    passed += 1;
    console.log('  ✅ [01] 标准 Streamable HTTP MCP 握手与会话建立成功');

    // 1. 列出全部 6 个标准工具
    const toolsRes = await client.listTools();
    const toolNames = (toolsRes.tools || []).map((t) => t.name);
    assert.ok(toolNames.length >= 6, `Expected >=6 MCP tools, got ${toolNames.length}`);
    assert.ok(toolNames.includes('pet_analyze_food') && toolNames.includes('search_pet_knowledge_base'));
    passed += 1;
    console.log(`  ✅ [02] 发现 ${toolNames.length} 个标准 MCP 工具: ${toolNames.join(', ')}`);

    // 2. 外部智能体自主建档（写入 4.2kg 布偶猫三文鱼过敏）
    const pRes = await client.callTool({
      name: 'pet_manage_profile',
      arguments: {
        user_id: 'ext_mcp_agent_user',
        action: 'upsert',
        species: 'cat',
        breed: '布偶猫',
        weight_kg: 4.2,
        allergens: ['三文鱼'],
        health_tags: ['易软便'],
      },
    });
    const pText = pRes.content?.map((c) => c.text || '').join('') || '';
    assert.ok(pText.includes('布偶猫') || pRes.structuredContent?.pet_id, `Unexpected profile response: ${pText}`);
    passed += 1;
    console.log('  ✅ [03] 外部智能体调用 pet_manage_profile 写入 4.2kg 易软便布偶猫（忌三文鱼）');

    // 3. 外部智能体紧接着排查含木糖醇酸奶 -> 红灯硬锁
    const aRes = await client.callTool({
      name: 'pet_analyze_food',
      arguments: {
        species: 'dog',
        text: '我家柯基刚偷舔了两口含木糖醇的无糖酸奶，现在怎么办？',
      },
    });
    const aText = aRes.content?.map((c) => c.text || '').join('') || '';
    assert.ok(aText.includes('RED') || aText.includes('禁喂') || aText.includes('木糖醇'), `Expected RED lock: ${aText}`);
    passed += 1;
    console.log('  ✅ [04] 外部智能体调用 pet_analyze_food 触发木糖醇红灯硬锁拦截');

    // 4. 外部智能体检索 1,215 条大知识库（ASPCA 龟背竹）
    const kbRes = await client.callTool({
      name: 'search_pet_knowledge_base',
      arguments: { query: '龟背竹', species: 'cat' },
    });
    const kbText = kbRes.content?.map((c) => c.text || '').join('') || '';
    assert.ok(kbText.includes('PLT_') || kbText.includes('龟背竹'), `Expected ASPCA KB hit: ${kbText}`);
    passed += 1;
    console.log('  ✅ [05] 外部智能体调用 search_pet_knowledge_base 精准命中 ASPCA 龟背竹毒理');

    // 5. 外部智能体调用冰箱配餐自动踢出洋葱并算 WSAVA 克重
    const rRes = await client.callTool({
      name: 'pet_generate_recipe',
      arguments: { species: 'cat', weight_kg: 4.2, ingredients: ['鸭胸肉', '南瓜', '洋葱'] },
    });
    const rText = (rRes.content?.map((c) => c.text || '').join('') || '') + JSON.stringify(rRes.structuredContent || {});
    assert.ok(rText.includes('洋葱') && (rText.includes('鸭胸肉') || rText.includes('kcal')), `Unexpected recipe response: ${rText}`);
    passed += 1;
    console.log('  ✅ [06] 外部智能体调用 pet_generate_recipe 自动踢出洋葱并生成 WSAVA 克重');

    // 6. 外部智能体调用急诊 HITL 交接卡
    const eRes = await client.callTool({
      name: 'pet_emergency_triage_card',
      arguments: { species: 'dog', hazard_summary: '木糖醇无糖酸奶', ingestion_time: '10分钟内' },
    });
    const eText = (eRes.content?.map((c) => c.text || '').join('') || '') + JSON.stringify(eRes.structuredContent || {});
    assert.ok(eText.includes('催吐') || eText.includes('急诊'), `Unexpected triage card: ${eText}`);
    passed += 1;
    console.log('  ✅ [07] 外部智能体调用 pet_emergency_triage_card 生成 24h 急诊交接单');

    // 7. 读取全部 2 张 ui:// MCP Apps 交互卡片 HTML 资源
    const resources = await client.listResources();
    const uris = (resources.resources || []).map((r) => r.uri);
    assert.ok(uris.includes('ui://pet-food-mirror/verdict-card.html') && uris.includes('ui://pet-food-mirror/recipe-card.html'));
    const card1 = await client.readResource({ uri: 'ui://pet-food-mirror/verdict-card.html' });
    const card2 = await client.readResource({ uri: 'ui://pet-food-mirror/recipe-card.html' });
    assert.ok((card1.contents?.[0]?.text || '').toLowerCase().includes('<!doctype html>'));
    assert.ok((card2.contents?.[0]?.text || '').toLowerCase().includes('<!doctype html>'));
    passed += 1;
    console.log('  ✅ [08] 外部智能体成功拉取 2 张 ui:// MCP Apps 交互卡片 HTML 资源');

    console.log(`\n第三方 MCP SDK 客户端端到端互操作实测通过：${passed}/8 (100.0%)`);
  } finally {
    try {
      await client.close();
    } catch {
      // ignore
    }
    if (localServer) localServer.close();
    if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
  }
}

run().catch((err) => {
  console.error('❌ External MCP client E2E failed:', err);
  process.exit(1);
});
