const express = require('express');
const rules = require('../rules/toxic_rules.json');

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
  external_sources: [
    { name: '内置猫狗毒理规则库', detail: `${INDEXED_RULES.length} 条硬拦截与配料位次规则（先于大模型执行）` },
    { name: 'Open Pet Food Facts v3', detail: '全球开源宠粮条码与配料数据库（实时查询 + 7 天缓存）' },
    { name: 'WSAVA 营养公式引擎', detail: 'RER = 70 × W^0.75 与全生命阶段 DER 热量测算' },
  ],
};

/**
 * GET /api/rules
 * 只读公开接口：支持前端「猫狗能吃吗」90 条权威知识库检索与分类浏览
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

module.exports = router;
