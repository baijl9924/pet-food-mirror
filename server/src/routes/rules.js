const express = require('express');
const rules = require('../rules/toxic_rules.json');
const brandFoods = require('../rules/brand_foods.json');
const { evaluateRules } = require('../rules/ruleEngine');

const router = express.Router();

const GROUP_MAP = [
  { key: 'fatal', label: '致命红线', match: (r) => r.level === 'RED' && /致命|剧毒|人药|精油|禁用/.test(r.category) },
  { key: 'produce', label: '蔬果坚果', match: (r) => /葡萄|青提|洋葱|大蒜|牛油果|坚果|果核|茄科|草酸|植物|菠菜|蘑菇|水果/.test(r.category + r.keywords.join('')) },
  { key: 'table', label: '餐桌人食', match: (r) => /人用|加工肉|甜品|调料|高钠|垃圾食品|咖啡|茶|酒|巧克力|骨头|肉干|木糖醇|无糖/.test(r.category + r.keywords.join('')) },
  { key: 'additive', label: '宠粮添加剂', match: (r) => /防腐剂|抗氧化剂|胶质|色素|诱食|填充|肉源|糖|增鲜|维生素|灰分|钠含量/.test(r.category) },
  { key: 'good', label: '放心推荐', match: (r) => r.level === 'GREEN' },
];

function classifyGroup(rule) {
  for (const g of GROUP_MAP) {
    if (g.match(rule)) return g.key;
  }
  return rule.level === 'RED' ? 'fatal' : 'table';
}

const INDEXED_RULES = rules.map((r) => ({
  id: r.id,
  level: r.level,
  species: r.species,
  category: r.category,
  group: classifyGroup(r),
  name: r.keywords[0] || r.category,
  aliases: r.keywords.slice(1, 6),
  reason: r.reason,
  action: r.action,
  max_position: r.max_position || null,
  source: 'ASPCA / 兽医毒理规则库',
}));

const SUMMARY = {
  total: INDEXED_RULES.length,
  red: INDEXED_RULES.filter((r) => r.level === 'RED').length,
  yellow: INDEXED_RULES.filter((r) => r.level === 'YELLOW').length,
  green: INDEXED_RULES.filter((r) => r.level === 'GREEN').length,
  brand_catalog_count: brandFoods.length,
  external_sources: [
    { name: '内置猫狗毒理规则库', detail: `${INDEXED_RULES.length} 条硬拦截与配料位次规则（先于大模型执行）` },
    { name: '国产/进口热门宠粮对照库', detail: `${brandFoods.length} 款常见市售猫狗粮与餐桌高危食品真实配料表（支持两款 PK）` },
    { name: 'Open Pet Food Facts v3', detail: '全球开源宠粮条码与配料数据库（实时查询 + 7 天缓存）' },
    { name: 'WSAVA 营养公式引擎', detail: 'RER = 70 × W^0.75 与全生命阶段 DER 热量测算' },
  ],
};

function evaluateCatalogFood(item, species, allergens = []) {
  const sp = species === 'dog' ? 'dog' : 'cat';
  const res = evaluateRules(`配料表：${item.ingredients_text}`, { species: sp, allergens });
  const riskHits = res.rule_hits.filter((h) => h.level === 'RED' || h.level === 'YELLOW');
  const goodHits = res.rule_hits.filter((h) => h.level === 'GREEN');
  return {
    ...item,
    eval_species: sp,
    level: res.locked_level,
    hard_locked: res.hard_locked,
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

/**
 * GET /api/rules
 * 只读公开接口：支持前端「猫狗食安词典」90 条权威知识库检索与分类浏览
 */
router.get('/', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const level = String(req.query.level || '').toUpperCase();
  const species = String(req.query.species || '').toLowerCase();
  const group = String(req.query.group || '').toLowerCase();

  let list = INDEXED_RULES;
  if (['RED', 'YELLOW', 'GREEN'].includes(level)) {
    list = list.filter((r) => r.level === level);
  }
  if (['cat', 'dog'].includes(species)) {
    list = list.filter((r) => r.species.includes(species));
  }
  if (group && group !== 'all') {
    list = list.filter((r) => r.group === group);
  }
  if (q) {
    list = list.filter((r) => {
      const hay = `${r.id} ${r.name} ${r.aliases.join(' ')} ${r.category} ${r.reason}`.toLowerCase();
      return hay.includes(q);
    });
  }

  return res.json({
    ok: true,
    data: {
      summary: SUMMARY,
      groups: [
        { key: 'all', label: '全部' },
        ...GROUP_MAP.map(({ key, label }) => ({ key, label })),
      ],
      total_matched: list.length,
      items: list,
    },
  });
});

/**
 * GET /api/rules/brands
 * 国产 + 进口热门宠粮/零食真实配料速查（实时过 90 条规则引擎，支持按物种/关键词筛选）
 */
router.get('/brands', (req, res) => {
  const sp = req.query.species === 'dog' ? 'dog' : 'cat';
  const q = String(req.query.q || '').trim().toLowerCase();
  const origin = String(req.query.origin || '').trim();
  const allergens = String(req.query.allergens || '')
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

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
      items: evaluated,
    },
  });
});

/**
 * POST /api/rules/compare
 * 两款宠粮/零食配料实时确定性 PK 对比
 */
router.post('/compare', (req, res) => {
  const { id_a, id_b, species = 'cat', allergens = [] } = req.body || {};
  const itemA = brandFoods.find((b) => b.id === id_a);
  const itemB = brandFoods.find((b) => b.id === id_b);
  if (!itemA || !itemB) {
    return res.status(400).json({ ok: false, error: '请选择两款有效的宠粮或食品进行 PK 对比。' });
  }

  const cleanAllergens = Array.isArray(allergens) ? allergens.slice(0, 8) : [];
  const a = evaluateCatalogFood(itemA, species, cleanAllergens);
  const b = evaluateCatalogFood(itemB, species, cleanAllergens);

  const scoreOf = (x) => {
    const base = x.level === 'GREEN' ? 90 : x.level === 'YELLOW' ? 62 : 15;
    return Math.max(5, Math.min(100, base + x.good_hits.length * 3 - x.risk_hits.length * 10));
  };
  const scoreA = scoreOf(a);
  const scoreB = scoreOf(b);

  const levelZh = { GREEN: '放心', YELLOW: '慎喂', RED: '禁喂' };
  let verdict;
  if (scoreA > scoreB) {
    verdict = `更推荐「${a.name}」：安全度明显领先（${levelZh[a.level] || a.level} vs ${levelZh[b.level] || b.level}，风险项 ${a.risk_hits.length} vs ${b.risk_hits.length}）。`;
  } else if (scoreB > scoreA) {
    verdict = `更推荐「${b.name}」：安全度明显领先（${levelZh[b.level] || b.level} vs ${levelZh[a.level] || a.level}，风险项 ${b.risk_hits.length} vs ${a.risk_hits.length}）。`;
  } else {
    const cheaper = a.price_per_kg <= b.price_per_kg ? a : b;
    verdict = `两款安全表现打成平手（均为${levelZh[a.level] || a.level}），按单价看「${cheaper.name}」（约 ¥${cheaper.price_per_kg}/kg）更划算。`;
  }

  return res.json({
    ok: true,
    data: {
      a: { ...a, safety_score: scoreA },
      b: { ...b, safety_score: scoreB },
      verdict,
    },
  });
});

module.exports = router;
