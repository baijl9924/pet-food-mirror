const express = require('express');
const store = require('../db/store');
const brandFoods = require('../rules/brand_foods.json');
const { evaluateRules } = require('../rules/ruleEngine');
const { getKnowledgeSummary, searchKnowledgeBase } = require('../rules/knowledgeBase');
const { searchOpenPetFoodFacts } = require('../services/offService');
const { generateIndividualizedCatalogAnalysis, formatRichPetProfile, extractIngredientsDetailed } = require('../services/qwenService');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

function findCatalogFoodById(id) {
  if (!id) return null;
  const community = store.listCommunityFoods();
  return community.find((b) => b.id === id) || brandFoods.find((b) => b.id === id) || null;
}

function parseListParam(val) {
  if (Array.isArray(val)) {
    return val.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10);
  }
  return String(val || '')
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function buildPetProfileFromInput(src = {}) {
  const species = src.species === 'dog' ? 'dog' : 'cat';
  const weightNum = Number(src.weight_kg);
  return {
    species,
    breed: String(src.breed || '').trim(),
    weight_kg: Number.isFinite(weightNum) && weightNum > 0.2 && weightNum <= 120 ? weightNum : null,
    life_stage: ['kitten_puppy', 'adult', 'senior'].includes(src.life_stage) ? src.life_stage : 'adult',
    body_condition: ['偏瘦', '标准', '偏胖'].includes(src.body_condition) ? src.body_condition : '标准',
    allergens: parseListParam(src.allergens),
    health_tags: parseListParam(src.health_tags),
    _unregistered: Boolean(src.unregistered),
  };
}

function buildPetFoodPersonalAlerts(item, petProfile) {
  const alerts = [];
  const sp = petProfile?.species === 'dog' ? 'dog' : 'cat';
  const tags = Array.isArray(petProfile?.health_tags) ? petProfile.health_tags : [];
  const stage = petProfile?.life_stage || 'adult';
  const text = `${item.name || ''} ${item.category || ''} ${item.ingredients_text || ''} ${item.highlights || ''}`;
  const textLow = text.toLowerCase();
  const protein = Number(item.protein_pct) || 0;

  // 物种配方跨物种提醒
  if (Array.isArray(item.species) && item.species.length > 0 && !item.species.includes(sp)) {
    if (sp === 'cat' && item.species.includes('dog')) {
      alerts.push('跨物种提醒：此款为犬粮配方，缺乏猫咪必需牛磺酸与足量动物蛋白，不可给猫当主粮');
    } else if (sp === 'dog' && item.species.includes('cat')) {
      alerts.push('跨物种提醒：此款为猫粮配方，对狗狗来说蛋白和脂肪通常偏高，长期喂易引发胰腺或肠胃负担');
    }
  }

  // 肾病个体提醒
  if (tags.includes('肾病')) {
    if (protein >= 38 || /鱼|内脏|肝|肾|fish|salmon/.test(textLow)) {
      alerts.push(`肾病档案提醒：${protein ? '标称蛋白 ' + protein + '% 偏高且' : ''}含高蛋白/鱼肉类成分，肾病毛孩子需严格控磷并遵医嘱选用低磷处方粮`);
    } else {
      alerts.push('肾病档案提醒：选购前务必核对包装实测磷含量（干基磷越低越友好），建议咨询主治兽医');
    }
  }

  // 易软便 / 玻璃胃提醒
  if (tags.includes('易软便') || tags.includes('玻璃胃')) {
    if (/卡拉胶|豌豆|鹰嘴豆|豆|pea|lentil|carrageenan/.test(textLow) || protein >= 42) {
      alerts.push(`软便/玻璃胃提醒：${protein >= 42 ? '高蛋白(' + protein + '%)' : '含豆类/胶质成分'}换粮初期较易软便，建议至少 10 天渐进过渡`);
    }
  }

  // 胰腺炎 / 肥胖 / 减重期提醒
  if (tags.includes('胰腺炎') || tags.includes('肥胖') || tags.includes('减重期')) {
    if (/动物脂肪|鸡油|鸭油|三文鱼油|鱼油|fat|oil|冻干/.test(textLow) || protein >= 40) {
      alerts.push('胰腺炎/控重档案提醒：配方含油脂或冻干高能量成分，务必核对包装背面粗脂肪指标，严防高脂诱发复发');
    }
  }

  // 泌尿结石提醒
  if (tags.includes('泌尿结石')) {
    if (!/罐|湿粮|餐盒|wet|pouch/.test(textLow)) {
      alerts.push('泌尿结石档案提醒：干粮含水率低，喂食时建议配合温水/湿粮增加饮水量，并留意镁与灰分指标');
    }
  }

  // 糖尿病提醒
  if (tags.includes('糖尿病')) {
    if (/玉米|大米|小麦|马铃薯|土豆|红薯|淀粉|corn|rice|wheat|potato/.test(textLow)) {
      alerts.push('糖尿病档案提醒：配方含谷物或高淀粉碳水，可能引起餐后血糖波动，建议选低碳水处方配方');
    }
  }

  // 心脏病提醒
  if (tags.includes('心脏病')) {
    if (/食盐|氯化钠|火腿|香肠|salt|sodium/.test(textLow) || !/牛磺酸|taurine/.test(textLow)) {
      alerts.push('心脏病档案提醒：需严格控钠并关注牛磺酸/左旋肉碱含量，重盐零食严禁喂食');
    }
  }

  // 肝病提醒
  if (tags.includes('肝病')) {
    if (/肝|内脏|铜|liver|copper|动物脂肪/.test(textLow)) {
      alerts.push('肝病档案提醒：含动物内脏/高铜或高脂成分，肝病期建议遵医嘱选低铜、易消化护肝配方');
    }
  }

  // 皮肤过敏/泪痕提醒
  if (tags.includes('皮肤过敏/泪痕')) {
    if (/玉米|小麦|大豆|诱食剂|风味增强剂|食用香精|corn|wheat|soy/.test(textLow)) {
      alerts.push('皮肤过敏/泪痕提醒：配方含易敏谷物或诱食风味剂，建议优先单一肉源低敏配方并注意控盐');
    }
  }

  // 怀孕/哺乳期提醒
  if (tags.includes('怀孕/哺乳期')) {
    if (protein > 0 && protein < 32) {
      alerts.push(`怀孕/哺乳期提醒：标称蛋白 ${protein}% 偏基础，孕哺期建议选高营养全阶段或幼宠高蛋白配方`);
    }
  }

  // 生命阶段匹配提醒
  if (stage === 'kitten_puppy' && /成猫|成犬|adult/i.test(item.name || '') && !/全阶段|幼/i.test(item.name || '')) {
    alerts.push('幼宠阶段提醒：该款标为成年配方，幼猫/幼犬生长期需确认钙磷比与能量是否达幼宠标准');
  } else if (stage === 'senior' && /幼猫|幼犬|kitten|puppy/i.test(item.name || '')) {
    alerts.push('老年宠阶段提醒：幼宠粮热量和矿物质偏高，老年毛孩子建议优先选易消化、低磷控脂配方');
  }

  return alerts;
}

function evaluateCatalogFood(item, speciesOrProfile, allergensFallback = []) {
  const petProfile =
    speciesOrProfile && typeof speciesOrProfile === 'object'
      ? buildPetProfileFromInput(speciesOrProfile)
      : buildPetProfileFromInput({ species: speciesOrProfile, allergens: allergensFallback });
  const sp = petProfile.species;
  const ingText = String(item.ingredients_text || '').trim();
  const personalAlerts = buildPetFoodPersonalAlerts(item, petProfile);

  if (!ingText) {
    return {
      ...item,
      eval_species: sp,
      level: 'YELLOW',
      hard_locked: false,
      unverified_ingredients: true,
      risk_hits: [],
      good_hits: [],
      personal_alerts: personalAlerts,
    };
  }
  const res = evaluateRules(`配料表：${ingText}`, petProfile);
  const riskHits = res.rule_hits.filter((h) => h.level === 'RED' || h.level === 'YELLOW');
  const goodHits = res.rule_hits.filter((h) => h.level === 'GREEN');
  let level = res.locked_level;
  if (level === 'GREEN' && personalAlerts.length > 0) {
    level = 'YELLOW';
  }
  return {
    ...item,
    eval_species: sp,
    level,
    hard_locked: res.hard_locked,
    unverified_ingredients: false,
    risk_hits: riskHits.map((h) => ({
      id: h.id,
      level: h.level,
      keyword: h.matched_keywords?.[0] || h.category,
      position: h.ingredient_position,
      category: h.category,
      reason: h.reason,
    })),
    good_hits: goodHits.map((h) => ({
      id: h.id,
      keyword: h.matched_keywords?.[0] || h.category,
      position: h.ingredient_position,
    })),
    personal_alerts: personalAlerts,
  };
}

function buildSummary() {
  const kb = getKnowledgeSummary();
  return {
    ...kb,
    brand_catalog_count: brandFoods.length,
    brand_catalog_note: `内置 ${brandFoods.length} 款手工整理的常见品牌公开配方参考（非实时官方批次或实验室送检测评）；查 16,314+ 款全球真实条码商品请切「全球开源库」，查手头那袋最准方式是直接拍包装背面。`,
  };
}

/**
 * GET /api/rules
 * 统一大知识库检索（1,215 条：90 条核心规则 + 120 条日常中式食材与人药 + 1,005 种 ASPCA 开源植物毒理）
 * 支持按物种 + 过敏原 + 体质标签做实时个体化二次排查
 */
router.get('/', (req, res) => {
  const q = String(req.query.q || '').trim();
  const level = String(req.query.level || '').toUpperCase();
  const species = String(req.query.species || '').toLowerCase();
  const group = String(req.query.group || 'all').toLowerCase();
  const limit = Number(req.query.limit) || 60;
  const offset = Number(req.query.offset) || 0;
  const allergens = parseListParam(req.query.allergens);
  const healthTags = parseListParam(req.query.health_tags);
  const lifeStage = String(req.query.life_stage || '').trim();

  const petProfile =
    allergens.length || healthTags.length || lifeStage
      ? { allergens, health_tags: healthTags, life_stage: lifeStage }
      : null;

  const result = searchKnowledgeBase({ q, species, group, level, limit, offset, petProfile });
  const summary = buildSummary();

  return res.json({
    ok: true,
    data: {
      summary,
      groups: summary.groups,
      total_matched: result.total_matched,
      offset: result.offset,
      limit: result.limit,
      has_more: result.has_more,
      items: result.items,
    },
  });
});

/**
 * GET /api/rules/brands
 * 238 款手工整理的常见市售国产/进口宠粮公开配方参考（实时按当前毛孩子档案过规则引擎）
 */
router.get('/brands', (req, res) => {
  const petProfile = buildPetProfileFromInput({
    species: req.query.species,
    breed: req.query.breed,
    weight_kg: req.query.weight_kg,
    life_stage: req.query.life_stage,
    allergens: req.query.allergens,
    health_tags: req.query.health_tags,
  });
  const q = String(req.query.q || '').trim().toLowerCase();
  const origin = String(req.query.origin || '').trim();

  const communityFoods = store.listCommunityFoods();
  let list = [...communityFoods, ...brandFoods];
  if (origin && origin !== '全部') {
    list = list.filter((b) => b.origin === origin);
  }
  if (q) {
    list = list.filter((b) => `${b.name} ${b.brand} ${b.category} ${b.ingredients_text}`.toLowerCase().includes(q));
  }

  const evaluated = list.map((item) => evaluateCatalogFood(item, petProfile));
  return res.json({
    ok: true,
    data: {
      species: petProfile.species,
      pet_summary: formatRichPetProfile(petProfile),
      total: evaluated.length,
      open_pet_food_facts_count: 16314,
      source_note: `内置 ${brandFoods.length} 款手工整理常见国产/进口品牌公开配方 + 用户共建长尾配料（非实验室送检），请以实际包装为准。`,
      disclaimer:
        '仅按公开配料表做风险成分初筛，并非实验室送检测评；请以实际包装背面配料为准。',
      items: evaluated,
    },
  });
});

/**
 * GET /api/rules/opff/search
 * 实时关键词搜索 Open Pet Food Facts (ODbL 开源库 16,314+ 款真实条码宠粮)，并同步结合当前宠物档案跑配料风险初筛
 */
router.get('/opff/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim() || 'Royal Canin';
    const petProfile = buildPetProfileFromInput({
      species: req.query.species,
      breed: req.query.breed,
      weight_kg: req.query.weight_kg,
      life_stage: req.query.life_stage,
      allergens: req.query.allergens,
      health_tags: req.query.health_tags,
    });
    const pageSize = Number(req.query.limit) || 18;

    const remote = await searchOpenPetFoodFacts(q, { pageSize });
    const evaluated = (remote.products || []).map((item) => evaluateCatalogFood(item, petProfile));

    return res.json({
      ok: true,
      data: {
        remote_ok: remote.ok,
        cache_hit: Boolean(remote.cache_hit),
        query: q,
        mapped_query: remote.mapped_query || q,
        total_remote: remote.total_remote || 0,
        pet_summary: formatRichPetProfile(petProfile),
        source: 'Open Pet Food Facts (ODbL 全球开源宠粮数据库)',
        error: remote.error || '',
        items: evaluated,
      },
    });
  } catch (err) {
    return next(err);
  }
});

function scoreEvaluatedFood(x) {
  if (x.unverified_ingredients) return 50;
  const base = x.level === 'GREEN' ? 90 : x.level === 'YELLOW' ? 62 : 15;
  const alertPenalty = (x.personal_alerts?.length || 0) * 6;
  return Math.max(5, Math.min(100, base + x.good_hits.length * 3 - x.risk_hits.length * 10 - alertPenalty));
}

/**
 * POST /api/rules/compare
 * 两款宠粮配料风险初筛对比（支持内置 238 款参考品牌 + 用户共建 + 16,314 款 Open Pet Food Facts 任意商品 + 当前宠物完整档案）
 */
router.post('/compare', (req, res) => {
  const {
    id_a,
    id_b,
    custom_a,
    custom_b,
    species = 'cat',
    allergens = [],
    health_tags = [],
    life_stage = 'adult',
    weight_kg = null,
    breed = '',
  } = req.body || {};
  const itemA = custom_a && custom_a.name ? custom_a : findCatalogFoodById(id_a);
  const itemB = custom_b && custom_b.name ? custom_b : findCatalogFoodById(id_b);

  if (!itemA || !itemB) {
    return res.status(400).json({ ok: false, error: '请选择两款有效的宠粮进行配料初筛对比。' });
  }

  const petProfile = buildPetProfileFromInput({
    species,
    breed,
    weight_kg,
    life_stage,
    allergens,
    health_tags,
  });
  const a = evaluateCatalogFood(itemA, petProfile);
  const b = evaluateCatalogFood(itemB, petProfile);

  const scoreA = scoreEvaluatedFood(a);
  const scoreB = scoreEvaluatedFood(b);

  const levelZh = { GREEN: '放心选', YELLOW: '需留意配料', RED: '命中高危或忌口' };
  let verdict;
  if (a.unverified_ingredients || b.unverified_ingredients) {
    verdict = '其中一款暂缺完整配料文字，建议拍实际包装背面配料表再确认。';
  } else if (scoreA > scoreB) {
    const whyB = b.level === 'RED' ? '另一款命中了高危或忌口红线' : b.personal_alerts?.length ? '另一款存在体质留意项' : '配料负担更轻';
    verdict = `更推荐「${a.name}」：按当前档案风险更少（${whyB}）。`;
  } else if (scoreB > scoreA) {
    const whyA = a.level === 'RED' ? '另一款命中了高危或忌口红线' : a.personal_alerts?.length ? '另一款存在体质留意项' : '配料负担更轻';
    verdict = `更推荐「${b.name}」：按当前档案风险更少（${whyA}）。`;
  } else {
    verdict = `两款表现接近（均为${levelZh[a.level] || a.level}），建议结合适口性和毛孩子便便反应选择。`;
  }

  return res.json({
    ok: true,
    data: {
      pet_summary: formatRichPetProfile(petProfile),
      a: { ...a, safety_score: scoreA },
      b: { ...b, safety_score: scoreB },
      verdict,
      note: '此对比基于公开包装配料表与当前宠物档案初筛，不代表实验室化学检测结果。',
    },
  });
});

/**
 * POST /api/rules/ai-analyze
 * 结合毛孩子个体档案（物种/品种/体重/年龄段/过敏原/病史体质）调用 AI 对 1 款或 2 款宠粮做个体化深度分析
 */
router.post('/ai-analyze', authMiddleware, async (req, res, next) => {
  try {
    const { mode = 'compare', id_a, id_b, custom_a, custom_b, pet_profile = {} } = req.body || {};
    const itemA = custom_a && custom_a.name ? custom_a : findCatalogFoodById(id_a);
    const itemB = mode === 'compare'
      ? (custom_b && custom_b.name ? custom_b : findCatalogFoodById(id_b))
      : null;

    if (!itemA || (mode === 'compare' && !itemB)) {
      return res.status(400).json({ ok: false, error: '请先选择需要结合宠物档案分析的宠粮条目。' });
    }

    const petProfile = buildPetProfileFromInput(pet_profile);
    const evalA = evaluateCatalogFood(itemA, petProfile);
    const evaluatedItems = [{ ...evalA, safety_score: scoreEvaluatedFood(evalA) }];
    if (itemB) {
      const evalB = evaluateCatalogFood(itemB, petProfile);
      evaluatedItems.push({ ...evalB, safety_score: scoreEvaluatedFood(evalB) });
    }

    const analysis = await generateIndividualizedCatalogAnalysis({
      mode: evaluatedItems.length === 2 ? 'compare' : 'single',
      items: evaluatedItems,
      petProfile,
    });

    return res.json({
      ok: true,
      data: {
        mode: evaluatedItems.length === 2 ? 'compare' : 'single',
        pet_summary: formatRichPetProfile(petProfile),
        items: evaluatedItems,
        analysis,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/rules/evaluate-custom
 * 支持用户直接粘贴/输入任意长尾国产或小众宠粮配料表，实时过规则引擎 + 宠物个体档案并生成可参与两款 PK 的条目
 */
router.post('/evaluate-custom', authMiddleware, async (req, res, next) => {
  try {
    const { name, ingredients_text, protein_pct = null, price_per_kg = null, pet_profile = {}, contribute_community = false } = req.body || {};
    const cleanName = String(name || '').replace(/[\r\n<>]/g, ' ').trim().slice(0, 60);
    const cleanIng = String(ingredients_text || '').replace(/[<>]/g, ' ').trim().slice(0, 1200);
    if (!cleanName || !cleanIng) {
      return res.status(400).json({ ok: false, error: '请填写宠粮名称和配料表文字。' });
    }
    const petProfile = buildPetProfileFromInput(pet_profile);
    const customItem = {
      id: `CUSTOM_${Date.now().toString(36)}`,
      name: cleanName,
      brand: cleanName.slice(0, 16),
      origin: contribute_community ? '用户共建' : '自定义配料',
      species: [petProfile.species],
      category: contribute_community ? '用户实拍共建（仅作风险初筛）' : '用户自录配料',
      protein_pct: Number.isFinite(Number(protein_pct)) && Number(protein_pct) > 0 ? Number(protein_pct) : null,
      price_per_kg: Number.isFinite(Number(price_per_kg)) && Number(price_per_kg) > 0 ? Number(price_per_kg) : null,
      ingredients_text: cleanIng,
      highlights: contribute_community ? '用户实拍/粘贴共建配料 · 已实时过毒理规则初筛' : '按你粘贴的实际包装配料实时初筛',
    };
    if (contribute_community) {
      await store.saveCommunityFood(customItem);
    }
    const evaluated = evaluateCatalogFood(customItem, petProfile);
    return res.json({
      ok: true,
      data: {
        ...evaluated,
        contributed: Boolean(contribute_community),
        safety_score: scoreEvaluatedFood(evaluated),
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/rules/ocr-ingredients
 * 拍任意长尾宠粮包装背面照片，调用视觉模型提取配料表文字回填至自定义 PK 框
 */
router.post('/ocr-ingredients', authMiddleware, async (req, res, next) => {
  try {
    const { image_base64 } = req.body || {};
    if (!image_base64 || typeof image_base64 !== 'string' || image_base64.trim().length < 30) {
      return res.status(400).json({ ok: false, error: '请先选择或拍摄清晰的包装背面配料表图片。' });
    }
    const ocrDetail = await extractIngredientsDetailed(image_base64);
    if (ocrDetail.ok && ocrDetail.text) {
      return res.json({
        ok: true,
        data: {
          recognized: true,
          ingredients_text: ocrDetail.text,
          mode: 'qwen_vl_ocr',
          source: 'qwen_vl_ocr',
        },
      });
    }
    if (ocrDetail.rejectedSubject) {
      return res.json({
        ok: true,
        data: {
          recognized: false,
          rejected_non_food: true,
          detected_subject: ocrDetail.rejectedSubject,
          ingredients_text: '',
          mode: 'rejected_non_food',
          source: 'rejected_non_food',
          note: `这张图看起来是「${ocrDetail.rejectedSubject}」，未识别到宠粮包装或配料表，请改拍包装背面配料表。`,
          hint: `未识别到配料表（画面内容：${ocrDetail.rejectedSubject}），请重拍包装背面配料表或手动粘贴。`,
        },
      });
    }
    return res.json({
      ok: true,
      data: {
        recognized: false,
        ingredients_text: '',
        mode: 'fallback_manual',
        source: 'fallback_manual',
        note: '离线或图片反光/模糊暂未自动提字，请贴近配料表重拍或直接粘贴文字，绝不凭空杜撰配料。',
        hint: '离线或图片反光暂未自动提字，请直接粘贴或补充关键配料文字。',
      },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
