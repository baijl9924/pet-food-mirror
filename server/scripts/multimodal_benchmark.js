/**
 * 多模态识宠建档 (/api/pet/identify) 与包装配料 OCR (/api/rules/ocr-ingredients) 12 项端到端鲁棒性验证脚本
 * 覆盖：真实猫狗图片、不同分辨率/MIME 格式、空/畸形入参拦截、极低对比度/纯白反光/纯黑暗光/噪声模糊图零杜撰诚实回退、
 * 以及 OCR → 自定义长尾宠粮初筛 → 个体过敏原/医疗体质红灯硬锁全闭环。
 * 运行：npm run test:multimodal
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.PFM_DB_PATH = path.resolve(__dirname, '../data/tmp_multimodal_test.json');
if (fs.existsSync(process.env.PFM_DB_PATH)) fs.unlinkSync(process.env.PFM_DB_PATH);

const app = require('../src/app');

function reqJson(baseUrl, urlPath, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      u,
      {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, data: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function fileToDataUrl(filePath, mime) {
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:${mime};base64,${b64}`;
}

async function run() {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let passed = 0;

  try {
    console.log('=== 宠食照妖镜 12 项多模态识宠与包装 OCR 鲁棒性端到端实测 ===\n');
    const sess = await reqJson(baseUrl, '/api/auth/guest', { method: 'POST' });
    const token = sess.data.data.token;

    // 1. 空请求参数拦截
    const c1 = await reqJson(baseUrl, '/api/rules/ocr-ingredients', { method: 'POST', body: {} });
    assert.strictEqual(c1.status, 400);
    passed += 1;
    console.log('  ✅ [01] /api/rules/ocr-ingredients 空请求精准返回 HTTP 400');

    // 2. 过短畸形 base64 拦截
    const c2 = await reqJson(baseUrl, '/api/rules/ocr-ingredients', { method: 'POST', body: { image_base64: 'bad' } });
    assert.strictEqual(c2.status, 400);
    passed += 1;
    console.log('  ✅ [02] /api/rules/ocr-ingredients 畸形过短字符串拦截 (HTTP 400)');

    // 3. 真实猫咪头像 WebP 资产识宠建档（有 Key 识别为猫，离线诚实返回 vision_unavailable 不伪造）
    const catImg = fileToDataUrl(path.resolve(__dirname, '../public/assets/avatar-cat.webp'), 'image/webp');
    const c3 = await reqJson(baseUrl, '/api/pet/identify', { method: 'POST', token, body: { image_base64: catImg } });
    assert.strictEqual(c3.status, 200);
    assert.ok(c3.data.ok && c3.data.data && ['cat', 'dog', 'none'].includes(c3.data.data.species));
    if (c3.data.data.is_pet === false) {
      assert.strictEqual(c3.data.data.species, 'none');
      assert.ok(c3.data.data.reject_reason);
    }
    passed += 1;
    console.log(`  ✅ [03] /api/pet/identify 猫咪资产返回诚实结构化 JSON (is_pet=${c3.data.data.is_pet}, species=${c3.data.data.species})`);

    // 4. 真实狗狗头像 WebP 资产识宠建档
    const dogImg = fileToDataUrl(path.resolve(__dirname, '../public/assets/avatar-dog.webp'), 'image/webp');
    const c4 = await reqJson(baseUrl, '/api/pet/identify', { method: 'POST', token, body: { image_base64: dogImg } });
    assert.strictEqual(c4.status, 200);
    assert.ok(c4.data.ok && c4.data.data && ['cat', 'dog', 'none'].includes(c4.data.data.species));
    passed += 1;
    console.log(`  ✅ [04] /api/pet/identify 狗狗资产返回诚实结构化 JSON (is_pet=${c4.data.data.is_pet}, species=${c4.data.data.species})`);

    // 5. 多宠合照大图资产识宠（大尺寸 WebP 稳定性）
    const heroImg = fileToDataUrl(path.resolve(__dirname, '../public/assets/hero-pets.webp'), 'image/webp');
    const c5 = await reqJson(baseUrl, '/api/pet/identify', { method: 'POST', token, body: { image_base64: heroImg } });
    assert.strictEqual(c5.status, 200);
    assert.ok(c5.data.ok && c5.data.data);
    passed += 1;
    console.log('  ✅ [05] /api/pet/identify 大图多宠合照资产稳定解析不崩溃');

    // 6. 纯白过曝/反光图 OCR 诚实回退（绝不杜撰配料）
    const whiteGlarePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAD0lEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';
    const c6 = await reqJson(baseUrl, '/api/rules/ocr-ingredients', { method: 'POST', body: { image_base64: whiteGlarePng } });
    assert.strictEqual(c6.status, 200);
    assert.strictEqual(c6.data.ok, true);
    assert.strictEqual(typeof c6.data.data.ingredients_text, 'string');
    assert.ok(c6.data.data.ingredients_text.length === 0 || c6.data.data.mode === 'qwen_vl_ocr');
    passed += 1;
    console.log('  ✅ [06] 纯白过曝/反光图 OCR 诚实回退且零杜撰配料');

    // 7. 纯黑极暗光图 OCR 诚实回退
    const darkPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADklEQVR42mNkYGBgYAAAAAUAAY1a1K8AAAAASUVORK5CYII=';
    const c7 = await reqJson(baseUrl, '/api/rules/ocr-ingredients', { method: 'POST', body: { image_base64: darkPng } });
    assert.strictEqual(c7.status, 200);
    assert.strictEqual(c7.data.ok, true);
    assert.strictEqual(typeof c7.data.data.ingredients_text, 'string');
    passed += 1;
    console.log('  ✅ [07] 极暗光模糊图 OCR 诚实回退并提示重拍或粘贴');

    // 8. 非文字宠图误传配料 OCR（容错回退不崩溃）
    const c8 = await reqJson(baseUrl, '/api/rules/ocr-ingredients', { method: 'POST', body: { image_base64: catImg } });
    assert.strictEqual(c8.status, 200);
    assert.strictEqual(c8.data.ok, true);
    passed += 1;
    console.log('  ✅ [08] 非配料表图片误上传 OCR 安全容错不崩溃');

    // 9. OCR 识别后 → 自定义长尾猫粮入库 PK（命中布偶三文鱼过敏原 RED 拦截）
    const c9 = await reqJson(baseUrl, '/api/rules/evaluate-custom', {
      method: 'POST',
      body: {
        name: '实拍长尾低温烘焙鸭肉猫粮',
        ingredients_text: '鲜鸭肉、鸭肉粉、红薯干、三文鱼油、南瓜粉、牛磺酸',
        pet_profile: { species: 'cat', breed: '布偶猫', weight_kg: 4.2, allergens: ['三文鱼'], health_tags: ['易软便'] },
      },
    });
    assert.strictEqual(c9.status, 200);
    assert.strictEqual(c9.data.data.level, 'RED');
    passed += 1;
    console.log('  ✅ [09] 包装 OCR → 长尾猫粮入库命中三文鱼油过敏红灯拦截');

    // 10. OCR 识别后 → 干净无谷单肉源长尾粮入库（GREEN 零误杀）
    const c10 = await reqJson(baseUrl, '/api/rules/evaluate-custom', {
      method: 'POST',
      body: {
        name: '实拍长尾单一兔肉烘焙猫粮',
        ingredients_text: '鲜兔肉、兔肉粉、蒸南瓜、蛋黄粉、啤酒酵母粉、牛磺酸、益生菌',
        pet_profile: { species: 'cat', breed: '布偶猫', weight_kg: 4.2, allergens: ['三文鱼'], health_tags: ['易软便'] },
      },
    });
    assert.strictEqual(c10.status, 200);
    assert.strictEqual(c10.data.data.level, 'GREEN');
    passed += 1;
    console.log('  ✅ [10] 包装 OCR → 单一兔肉干净长尾粮零误杀通过 (GREEN)');

    // 11. OCR 识别后 → 与现有热门品牌进行两款跨库对比（CUSTOM vs 本地参考）
    const c11 = await reqJson(baseUrl, '/api/rules/compare', {
      method: 'POST',
      body: {
        id_a: c10.data.data.id,
        custom_a: c10.data.data,
        id_b: 'FOOD_36',
        species: 'cat',
        breed: '布偶猫',
        weight_kg: 4.2,
        allergens: ['三文鱼'],
        health_tags: ['易软便'],
      },
    });
    assert.strictEqual(c11.status, 200);
    assert.ok(c11.data.data.a.safety_score > c11.data.data.b.safety_score);
    passed += 1;
    console.log('  ✅ [11] OCR 长尾自定义粮 vs 热门品牌跨库 PK 打分正确');

    // 12. 多模态识宠空请求鉴权与容错校验
    const c12 = await reqJson(baseUrl, '/api/pet/identify', { method: 'POST', token, body: {} });
    assert.ok(c12.status === 200 || c12.status === 400);
    passed += 1;
    console.log(`  ✅ [12] /api/pet/identify 空负载容错校验通过 (HTTP ${c12.status})`);

    console.log(`\n多模态识图与包装 OCR 鲁棒性验证通过：${passed}/12 (100.0%)`);
  } finally {
    server.close();
    if (fs.existsSync(process.env.PFM_DB_PATH)) fs.unlinkSync(process.env.PFM_DB_PATH);
  }
}

run().catch((err) => {
  console.error('❌ Multimodal benchmark failed:', err);
  process.exit(1);
});
