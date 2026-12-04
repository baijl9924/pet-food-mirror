const coreRules = require('./toxic_rules.json');
const extendedItems = require('./kb_extended.json');

const GROUP_DEFS = [
  { key: 'all', label: '全部' },
  { key: 'fatal', label: '致命毒物/人药' },
  { key: 'produce', label: '蔬果坚果' },
  { key: 'table', label: '肉蛋海鲜/餐桌' },
  { key: 'plant', label: '居家绿植(1005)' },
  { key: 'additive', label: '宠粮添加剂' },
  { key: 'good', label: '放心推荐' },
];

const CORE_GROUP_MATCHERS = [
  { key: 'fatal', match: (r) => r.level === 'RED' && /致命|剧毒|人药|精油|禁用/.test(r.category) },
  { key: 'produce', match: (r) => /葡萄|青提|洋葱|大蒜|牛油果|坚果|果核|茄科|草酸|菠菜|蘑菇|水果/.test(r.category + (r.keywords || []).join('')) },
  { key: 'plant', match: (r) => /百合|绿萝|植物|花/.test(r.category + (r.keywords || []).join('')) },
  { key: 'table', match: (r) => /人用|加工肉|甜品|调料|高钠|垃圾食品|咖啡|茶|酒|巧克力|骨头|肉干|木糖醇|无糖/.test(r.category + (r.keywords || []).join('')) },
  { key: 'additive', match: (r) => /防腐剂|抗氧化剂|胶质|色素|诱食|填充|肉源|糖|增鲜|维生素|灰分|钠含量/.test(r.category) },
  { key: 'good', match: (r) => r.level === 'GREEN' },
];

function classifyCoreGroup(rule) {
  for (const g of CORE_GROUP_MATCHERS) {
    if (g.match(rule)) return g.key;
  }
  return rule.level === 'RED' ? 'fatal' : 'table';
}

const CLINICAL_CORE_IDS = new Set([
  'TOX_001', 'TOX_002', 'TOX_003', 'TOX_004', 'TOX_005', 'TOX_006',
  'TOX_007', 'TOX_008', 'TOX_009', 'TOX_010', 'TOX_017', 'TOX_021', 'TOX_090',
]);

const HEALTH_TAG_TO_FLAG = [
  { re: /肾|肾衰|肾病|CKD/i, flag: 'kidney_disease', label: '肾病/护肾体质' },
  { re: /泌尿|结石|闭尿|尿路/i, flag: 'urinary_stone', label: '泌尿结石体质' },
  { re: /胰腺/i, flag: 'pancreatitis', label: '胰腺炎低脂体质' },
  { re: /软便|玻璃胃|肠胃|腹泻|呕吐|敏感/i, flag: 'sensitive_stomach', label: '肠胃敏感体质' },
  { re: /胖|肥胖|超重|减重|糖尿/i, flag: 'obesity', label: '肥胖/控糖体质' },
  { re: /幼猫|幼犬|奶猫|奶狗|幼宠/i, flag: 'kitten_puppy', label: '幼宠阶段' },
  { re: /老年|高龄|老猫|老狗|甲亢/i, flag: 'senior', label: '老年阶段' },
];

function extractConditionFlags(petProfile = null) {
  if (!petProfile) return [];
  const raw = [
    ...(Array.isArray(petProfile.health_tags) ? petProfile.health_tags : []),
    petProfile.life_stage === 'kitten_puppy' ? '幼宠' : '',
    petProfile.life_stage === 'senior' ? '老年' : '',
  ].join(' ');
  const found = [];
  for (const m of HEALTH_TAG_TO_FLAG) {
    if (m.re.test(raw)) found.push(m);
  }
  return found;
}

function normalizeQuery(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s\-_、，,。；;（）()\[\]【】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Build unified searchable corpus: 90 core rules + 120 curated foods/hazards + 1005 ASPCA plants = 1,215 entries
const UNIFIED_KB = [
  ...coreRules.map((r) => {
    const group = classifyCoreGroup(r);
    const isClinical = group === 'fatal' || CLINICAL_CORE_IDS.has(r.id);
    const spArr = Array.isArray(r.species) ? r.species : ['cat', 'dog'];
    const levelCat = spArr.includes('cat') ? r.level : 'YELLOW';
    const levelDog = spArr.includes('dog') ? r.level : 'YELLOW';
    const name = (r.keywords && r.keywords[0]) || r.category;
    const aliases = (r.keywords || []).slice(1, 10);
    return {
      id: r.id,
      domain: 'core_rule',
      group,
      name,
      zh_name: name,
      en_name: aliases.find((a) => /^[a-zA-Z\s\-]+$/.test(a)) || '',
      scientific_name: '',
      aliases,
      level: r.level,
      level_cat: levelCat,
      level_dog: levelDog,
      species: spArr,
      category: r.category,
      toxic_principles: '',
      clinical_signs: '',
      reason: r.reason,
      action: r.action,
      max_position: r.max_position || null,
      condition_flags: [],
      condition_notes: {},
      source_tier: isClinical ? 'clinical_toxicology' : 'nutrition_guidance',
      source: isClinical ? '核心临床毒理规则（参考 ASPCA / 兽医毒理）' : '核心营养与配料避坑规则',
      source_url: '',
      _priority: 3,
      _hay: `${r.id} ${name} ${aliases.join(' ')} ${r.category} ${r.reason}`.toLowerCase(),
      _exactTokens: [name, ...aliases].map((t) => String(t || '').toLowerCase()).filter(Boolean),
    };
  }),
  ...extendedItems.map((item) => {
    const aliases = Array.isArray(item.aliases) ? item.aliases : [];
    const hasZh = Boolean(item.zh_name);
    const priority = item.domain === 'food' || item.domain === 'hazard' ? 2 : hasZh ? 1 : 0;
    const hay = `${item.id} ${item.name} ${item.zh_name || ''} ${item.en_name || ''} ${item.scientific_name || ''} ${aliases.join(' ')} ${item.category} ${item.toxic_principles || ''} ${item.reason}`.toLowerCase();
    const exactTokens = [item.zh_name, item.name, item.en_name, item.scientific_name, ...aliases]
      .flatMap((t) => String(t || '').split(/[\/／、]/))
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2);
    return {
      ...item,
      aliases,
      _priority: priority,
      _hay: hay,
      _exactTokens: Array.from(new Set(exactTokens)),
    };
  }),
];

// Precompute text-matching terms for high-confidence extended entries (curated Chinese foods/hazards + Chinese-named ASPCA plants)
// Avoid matching overly short generic 1-char terms or food words that conflict with commercial pet food labels (e.g. "鸡", "鱼", "米")
const TEXT_MATCH_STOPWORDS = new Set([
  '鸡', '鸭', '牛', '羊', '猪', '鱼', '虾', '蛋', '奶', '米', '豆', '肉', '菜', '果', '草', '花', '树', '叶', '根', '皮',
  '苹果', '南瓜', '胡萝卜', '蓝莓', '蔓越莓', '红薯', '豌豆', '玉米', '大米', '燕麦', '牛肉', '羊肉', '猪肉', '鸡肉', '鸭肉', '三文鱼', '鱼油', '冻干', '鸡蛋', '羊奶粉',
  'rose', 'lily', 'fig', 'mint', 'palm', 'fern', 'pine', 'ivy', 'oak', 'pea', 'corn', 'rice', 'oat', 'bean', 'date', 'plum', 'pear', 'lime', 'sage', 'dill',
]);

const EXTENDED_TEXT_INDEX = UNIFIED_KB
  .filter((item) => item.domain !== 'core_rule')
  .map((item) => {
    const matchTerms = [];
    // Collect clean Chinese aliases (length >= 2) and specific English multi-word / botanical terms
    const candidates = [
      ...(item.zh_name ? item.zh_name.split(/[\/／（(）)\s]+/) : []),
      ...(item.aliases || []),
      item.en_name || '',
    ];
    for (const raw of candidates) {
      const t = String(raw || '').trim().toLowerCase();
      if (!t || TEXT_MATCH_STOPWORDS.has(t)) continue;
      const isAscii = /^[a-z0-9\s\-']+$/.test(t);
      if (isAscii) {
        if (t.length >= 5) matchTerms.push({ term: t, isAscii: true });
      } else if (t.length >= 2) {
        matchTerms.push({ term: t, isAscii: false });
      }
    }
    return { item, matchTerms };
  })
  .filter((entry) => entry.matchTerms.length > 0);

function getEffectiveLevel(item, species) {
  if (species === 'cat' && item.level_cat) return item.level_cat;
  if (species === 'dog' && item.level_dog) return item.level_dog;
  return item.level;
}

function evaluatePersonalCondition(item, petProfile = null, species = 'cat') {
  const effectiveLevel = getEffectiveLevel(item, species);
  if (!petProfile) {
    return { effective_level: effectiveLevel, personal_alerts: [] };
  }

  const alerts = [];
  let bumpedLevel = effectiveLevel;
  const allergens = Array.isArray(petProfile.allergens) ? petProfile.allergens : [];
  const hay = item._hay || `${item.name} ${(item.aliases || []).join(' ')}`.toLowerCase();

  for (const al of allergens) {
    const clean = String(al || '').trim().toLowerCase();
    if (clean.length >= 2 && hay.includes(clean)) {
      alerts.push(`与档案忌口/过敏原「${al}」冲突，你家毛孩子禁止喂食！`);
      bumpedLevel = 'RED';
    }
  }

  const condFlags = extractConditionFlags(petProfile);
  const notes = item.condition_notes || {};
  for (const cf of condFlags) {
    if (notes[cf.flag]) {
      alerts.push(`结合「${cf.label}」二次排查：${notes[cf.flag]}`);
      if (bumpedLevel === 'GREEN') bumpedLevel = 'YELLOW';
      else if (bumpedLevel === 'YELLOW' && /禁喂|绝对|致命|头号/.test(notes[cf.flag])) bumpedLevel = 'RED';
    }
  }

  return { effective_level: bumpedLevel, personal_alerts: alerts };
}

function formatPublicItem(item, species = '', petProfile = null) {
  const sp = species === 'dog' ? 'dog' : species === 'cat' ? 'cat' : '';
  const { effective_level, personal_alerts } = evaluatePersonalCondition(item, petProfile, sp || 'cat');
  return {
    id: item.id,
    domain: item.domain,
    group: item.group,
    name: item.name,
    zh_name: item.zh_name || '',
    en_name: item.en_name || '',
    scientific_name: item.scientific_name || '',
    aliases: (item.aliases || []).slice(0, 6),
    level: sp ? effective_level : item.level,
    level_cat: item.level_cat || item.level,
    level_dog: item.level_dog || item.level,
    species: item.species,
    category: item.category,
    toxic_principles: item.toxic_principles || '',
    clinical_signs: item.clinical_signs || '',
    reason: item.reason,
    action: item.action,
    max_position: item.max_position || null,
    personal_alerts,
    condition_notes: item.condition_notes || {},
    source_tier: item.source_tier,
    source: item.source,
    source_url: item.source_url || '',
  };
}

function searchKnowledgeBase({ q = '', species = '', group = 'all', level = '', limit = 60, offset = 0, petProfile = null } = {}) {
  const cleanQ = normalizeQuery(q);
  const tokens = cleanQ ? cleanQ.split(' ').filter(Boolean) : [];
  const sp = ['cat', 'dog'].includes(String(species || '').toLowerCase()) ? String(species).toLowerCase() : '';
  const lv = ['RED', 'YELLOW', 'GREEN'].includes(String(level || '').toUpperCase()) ? String(level).toUpperCase() : '';
  const grp = String(group || 'all').toLowerCase();

  const scored = [];
  for (const item of UNIFIED_KB) {
    const effLevel = sp ? getEffectiveLevel(item, sp) : item.level;
    if (lv && effLevel !== lv) continue;
    if (grp && grp !== 'all') {
      if (grp === 'good') {
        if (effLevel !== 'GREEN') continue;
      } else if (item.group !== grp) {
        continue;
      }
    }

    let score = item._priority * 10;
    if (tokens.length > 0) {
      let matchedAll = true;
      for (const tok of tokens) {
        if (!item._hay.includes(tok)) {
          matchedAll = false;
          break;
        }
      }
      if (!matchedAll) continue;

      for (const tok of tokens) {
        if (item._exactTokens.includes(tok)) score += 120;
        else if (item.name.toLowerCase().includes(tok)) score += 60;
        else if ((item.zh_name || '').toLowerCase().includes(tok)) score += 55;
        else if ((item.scientific_name || '').toLowerCase().includes(tok)) score += 40;
        else score += 15;
      }
    } else {
      // Default browse order: show high-signal RED/YELLOW Chinese foods & core rules first, then plants
      if (effLevel === 'RED') score += 5;
      else if (effLevel === 'YELLOW') score += 3;
    }

    scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const totalMatched = scored.length;
  const safeLimit = Math.min(120, Math.max(1, Number(limit) || 60));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const pageItems = scored
    .slice(safeOffset, safeOffset + safeLimit)
    .map(({ item }) => formatPublicItem(item, sp, petProfile));

  return {
    total_matched: totalMatched,
    offset: safeOffset,
    limit: safeLimit,
    has_more: safeOffset + safeLimit < totalMatched,
    items: pageItems,
  };
}

// 常见安全复合配料词：在扫描扩展植物/餐桌库前先剥离，杜绝“啤酒酵母粉→啤酒”“大黄鱼→大黄(Rhubarb)”“葡萄糖胺→葡萄”等误杀
const SAFE_COMPOUND_SCRUB = [
  '啤酒酵母粉', '啤酒酵母', '大黄鱼', '小黄鱼', '葡萄糖胺', '葡萄糖酸', '葡萄糖',
  '无乳糖羊奶粉', '羊奶粉', '石榴粉', '绿茶提取物', '马铃薯淀粉', '木薯淀粉',
  '红薯干', '红薯粉', '南瓜粉', '蛋黄粉', '胡萝卜干', '苹果干', '苹果纤维',
  '绿唇贻贝', '甜菜粕', '菊苣纤维', '丝兰粉', '鸡肉粉', '鸭肉粉', '牛肉粉',
  '羊肉粉', '火鸡肉粉', '三文鱼粉', '三文鱼油', '鱼油', '鸡油', '鸭油',
];

/**
 * 在用户自然语言提问中检索扩展知识库（1,125 条植物/人类食物/人用药）作为确定性 RAG 证据
 * 注意：遇到商业宠粮长配料表（含“配料表：”或 >=5 个顿号）时由 90 条高精度配料规则主控，
 * 扩展库仅在非配料表自然语言问答时全面介入，杜绝“大黄鱼/啤酒酵母粉/石榴粉”等误杀
 */
function findExtendedHitsInText(text = '', { species = 'cat', petProfile = null } = {}) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const isCommercialLabel = /配料表|原料组成|成分表|ingredients/i.test(raw) || (raw.match(/[、,，]/g) || []).length >= 5;
  if (isCommercialLabel) return [];

  let scrubbed = raw.toLowerCase();
  for (const safe of SAFE_COMPOUND_SCRUB) {
    if (scrubbed.includes(safe)) {
      scrubbed = scrubbed.split(safe).join(' ');
    }
  }

  const hits = [];
  const seenIds = new Set();

  for (const { item, matchTerms } of EXTENDED_TEXT_INDEX) {
    let matchedTerm = null;
    for (const { term, isAscii } of matchTerms) {
      if (!scrubbed.includes(term)) continue;
      if (isAscii) {
        const re = new RegExp(`(^|[^a-z])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z])`, 'i');
        if (!re.test(scrubbed)) continue;
      }
      matchedTerm = term;
      break;
    }
    if (matchedTerm && !seenIds.has(item.id)) {
      seenIds.add(item.id);
      const formatted = formatPublicItem(item, species, petProfile);
      hits.push({ ...formatted, matched_term: matchedTerm });
      if (hits.length >= 6) break;
    }
  }

  // Sort RED first, then YELLOW, then GREEN, preferring curated foods over raw plants
  const weight = { RED: 3, YELLOW: 2, GREEN: 1 };
  hits.sort((a, b) => (weight[b.level] || 0) - (weight[a.level] || 0));
  return hits;
}

const KB_SUMMARY = {
  total: UNIFIED_KB.length,
  core_rules_count: coreRules.length,
  curated_foods_count: extendedItems.filter((x) => x.domain !== 'plant').length,
  aspca_plants_count: extendedItems.filter((x) => x.domain === 'plant').length,
  red: UNIFIED_KB.filter((r) => r.level === 'RED').length,
  yellow: UNIFIED_KB.filter((r) => r.level === 'YELLOW').length,
  green: UNIFIED_KB.filter((r) => r.level === 'GREEN').length,
  open_pet_food_facts_count: 16314,
  groups: GROUP_DEFS,
  external_sources: [
    {
      name: '核心猫狗食安规则引擎',
      detail: `${coreRules.length} 条高精度配料与毒理规则（含位次/否定防绕过，先于 AI 执行）`,
    },
    {
      name: '日常食材与居家高危知识库',
      detail: `${extendedItems.filter((x) => x.domain !== 'plant').length} 条常见中式果蔬/肉蛋海鲜/餐桌零食/人药消毒剂，支持按猫狗体质二次排查`,
    },
    {
      name: 'ASPCA 开源植物毒理库 (rfong/plant-toxicity)',
      detail: `${extendedItems.filter((x) => x.domain === 'plant').length} 种猫狗常见室内外植物毒理与临床症状，附带 ASPCA 原始出处链接`,
    },
    {
      name: 'Open Pet Food Facts (ODbL 开放数据库)',
      detail: '16,314 款全球真实扫码宠粮实时检索 + 条码查询（支持直接按配料做风险初筛）',
    },
  ],
};

function getKnowledgeSummary() {
  return KB_SUMMARY;
}

module.exports = {
  UNIFIED_KB,
  GROUP_DEFS,
  getKnowledgeSummary,
  searchKnowledgeBase,
  findExtendedHitsInText,
  evaluatePersonalCondition,
};
