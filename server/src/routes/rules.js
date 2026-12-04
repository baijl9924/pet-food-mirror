const express = require('express');
const brandFoods = require('../rules/brand_foods.json');
const { evaluateRules } = require('../rules/ruleEngine');
const { getKnowledgeSummary, searchKnowledgeBase } = require('../rules/knowledgeBase');
const { searchOpenPetFoodFacts } = require('../services/offService');

const router = express.Router();

function parseListParam(val) {
  return String(val || '')
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function evaluateCatalogFood(item, species, allergens = []) {
  const sp = species === 'dog' ? 'dog' : 'cat';
  const ingText = String(item.ingredients_text || '').trim();
  if (!ingText) {
    return {
      ...item,
      eval_species: sp,
      level: 'YELLOW',
      hard_locked: false,
      unverified_ingredients: true,
      risk_hits: [],
      good_hits: [],
    };
  }
  const res = evaluateRules(`配料表：${ingText}`, { species: sp, allergens });
  const riskHits = res.rule_hits.filter((h) => h.level === 'RED' || h.level === 'YELLOW');
  const goodHits = res.rule_hits.filter((h) => h.level === 'GREEN');
  return {
    ...item,
    eval_species: sp,
    level: res.locked_level,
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
  };
}

function buildSummary() {
  const kb = getKnowledgeSummary();
  return {
    ...kb,
    brand_catalog_count: brandFoods.length,
    brand_catalog_note:
      '本页仅基于公开包装配料表做风险成分初筛，并非第三方实验室送检实测；各批次配方可能微调，请以你手里那袋的实际包装配料为准（支持拍照或输条码直查）。',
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
 * 44 款真实市售国产/进口宠粮公开配料参考初筛（已移除虚构样本，实时过规则引擎）
 */
router.get('/brands', (req, res) => {
  const sp = req.query.species === 'dog' ? 'dog' : 'cat';
  const q = String(req.query.q || '').trim().toLowerCase();
  const origin = String(req.query.origin || '').trim();
  const allergens = parseListParam(req.query.allergens);

  let list = brandFoods;
  if (origin && origin !== '全部') {
    list = list.filter((b) => b.origin === origin);
  }
  if (q) {
    list = list.filter((b) => `${b.name} ${b.brand} ${b.category} ${b.ingredients_text}`.toLowerCase().includes(q));
  }

  const evaluated = list.map((item) => evaluateCatalogFood(item, sp, allergens));
  return res.json({
    ok: true,
    data: {
      species: sp,
      total: evaluated.length,
      open_pet_food_facts_count: 16314,
      disclaimer:
        '仅按公开配料表做风险成分初筛，并非实验室送检测评；请以实际包装背面配料为准。',
      items: evaluated,
    },
  });
});

/**
 * GET /api/rules/opff/search
 * 实时关键词搜索 Open Pet Food Facts (ODbL 开源库 16,314+ 款真实条码宠粮)，并同步跑配料风险初筛
 */
router.get('/opff/search', async (req, res) => {
  const q = String(req.query.q || '').trim() || 'Royal Canin';
  const sp = req.query.species === 'dog' ? 'dog' : 'cat';
  const allergens = parseListParam(req.query.allergens);
  const pageSize = Number(req.query.limit) || 18;

  const remote = await searchOpenPetFoodFacts(q, { pageSize });
  const evaluated = (remote.products || []).map((item) => evaluateCatalogFood(item, sp, allergens));

  return res.json({
    ok: true,
    data: {
      remote_ok: remote.ok,
      cache_hit: Boolean(remote.cache_hit),
      query: q,
      mapped_query: remote.mapped_query || q,
      total_remote: remote.total_remote || 0,
      source: 'Open Pet Food Facts (ODbL 全球开源宠粮数据库)',
      error: remote.error || '',
      items: evaluated,
    },
  });
});

/**
 * POST /api/rules/compare
 * 两款真实宠粮配料风险初筛对比（支持内置 44 款真实参考品牌，也支持直接传入 Open Pet Food Facts 查出的任意商品）
 */
router.post('/compare', (req, res) => {
  const { id_a, id_b, custom_a, custom_b, species = 'cat', allergens = [] } = req.body || {};
  const itemA = custom_a && custom_a.name ? custom_a : brandFoods.find((b) => b.id === id_a);
  const itemB = custom_b && custom_b.name ? custom_b : brandFoods.find((b) => b.id === id_b);

  if (!itemA || !itemB) {
    return res.status(400).json({ ok: false, error: '请选择两款有效的宠粮进行配料初筛对比。' });
  }

  const cleanAllergens = Array.isArray(allergens) ? allergens.slice(0, 8) : [];
  const a = evaluateCatalogFood(itemA, species, cleanAllergens);
  const b = evaluateCatalogFood(itemB, species, cleanAllergens);

  const scoreOf = (x) => {
    if (x.unverified_ingredients) return 50;
    const base = x.level === 'GREEN' ? 90 : x.level === 'YELLOW' ? 62 : 15;
    return Math.max(5, Math.min(100, base + x.good_hits.length * 3 - x.risk_hits.length * 10));
  };
  const scoreA = scoreOf(a);
  const scoreB = scoreOf(b);

  const levelZh = { GREEN: '初筛放心', YELLOW: '需留意配料', RED: '含高危/忌口风险' };
  let verdict;
  if (a.unverified_ingredients || b.unverified_ingredients) {
    verdict = '其中一款开源条码条目暂缺完整配料文字，建议拍实际包装配料表进行完整体检。';
  } else if (scoreA > scoreB) {
    verdict = `按公开配料初筛，「${a.name}」风险更少（${levelZh[a.level] || a.level} vs ${levelZh[b.level] || b.level}，风险提醒 ${a.risk_hits.length} 项 vs ${b.risk_hits.length} 项）。`;
  } else if (scoreB > scoreA) {
    verdict = `按公开配料初筛，「${b.name}」风险更少（${levelZh[b.level] || b.level} vs ${levelZh[a.level] || a.level}，风险提醒 ${b.risk_hits.length} 项 vs ${a.risk_hits.length} 项）。`;
  } else {
    verdict = `两款按公开配料初筛表现接近（均为${levelZh[a.level] || a.level}），建议结合实际适口性、实测检测报告与毛孩子便便情况选择。`;
  }

  return res.json({
    ok: true,
    data: {
      a: { ...a, safety_score: scoreA },
      b: { ...b, safety_score: scoreB },
      verdict,
      note: '此对比基于公开包装配料表与毒理规则初筛，不代表实验室化学检测结果。',
    },
  });
});

module.exports = router;
