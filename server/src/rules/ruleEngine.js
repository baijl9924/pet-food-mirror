const rules = require('./toxic_rules.json');

const EMERGENCY_ACTION_KEYWORDS = [
  '已经吃了', '误食', '偷吃了', '偷吃', '刚吃了', '吃下去', '吞了', '舔了', '吃了半块', '吃了一口', '吃了很多', '急救',
];

const EMERGENCY_SYMPTOM_KEYWORDS = [
  '吐了', '呕吐', '抽搐', '口吐白沫', '站不稳', '呼吸困难', '昏迷', '拉血', '便血', '发抖', '流口水', '瞳孔',
];

const UNKNOWN_HAZARD_KEYWORDS = [
  '药片', '不明', '消毒液', '洗洁精', '老鼠药', '蟑螂药', '杀虫剂', '干燥剂', '电池', '塑料', '针', '异物',
];

const LEVEL_WEIGHT = { GREEN: 0, YELLOW: 1, RED: 2 };

const DISCLAIMER = '分析结果基于公开配料与毒理规则，仅供日常喂养参考，不能替代执业兽医诊断。';
const EMERGENCY_TIP = '切勿盲目自行催吐，请立即记录误食时间、估算分量并保留包装/呕吐物照片，尽快联系附近 24 小时宠物医院。';

const CHAR_NORMALIZE_MAP = {
  蔥: '葱', 蒜: '蒜', 鹽: '盐', 雞: '鸡', 鴨: '鸭', 魚: '鱼', 豬: '猪', 蝦: '虾',
  劑: '剂', 醣: '糖', 麥: '麦', 麵: '面', 餅: '饼', 乾: '干', 臘: '腊', 腸: '肠',
  醬: '酱', 蠔: '蚝', 濃: '浓', 藥: '药', 鈣: '钙', 鐵: '铁', 鋅: '锌', 鉀: '钾',
  鈉: '钠', 膠: '胶', 澱: '淀', 穀: '谷', 類: '类', 製品: '制品', 凍: '冻', 鮮: '鲜',
  葉: '叶', 核: '核', 黴: '霉', 黃: '黄', 紅: '红', 綠: '绿', 藍: '蓝', 鳳: '凤',
};

const OCR_TYPO_FIXES = [
  [/木\s*塘\s*醇/g, '木糖醇'],
  [/木\s*糖\s*醇/g, '木糖醇'],
  [/洋\s*葱\s*粉/g, '洋葱粉'],
  [/大\s*蒜\s*粉/g, '大蒜粉'],
  [/卡\s*拉\s*股/g, '卡拉胶'],
  [/卡\s*拉\s*胶/g, '卡拉胶'],
  [/丙\s*二\s*醇/g, '丙二醇'],
  [/牛\s*磺\s*酸/g, '牛磺酸'],
  [/苯\s*甲\s*酸\s*钠/g, '苯甲酸钠'],
  [/葡\s*萄\s*干/g, '葡萄干'],
];

const ALLERGEN_FAMILIES = {
  鸡肉: ['鸡肉', '鲜鸡', '冻鸡', '鸡胸', '鸡肝', '鸡心', '鸡油', '鸡肉粉', '禽肉', 'chicken', 'poultry'],
  鸭肉: ['鸭肉', '鲜鸭', '冻鸭', '鸭胸', '鸭肝', '鸭油', '鸭肉粉', 'duck'],
  牛肉: ['牛肉', '鲜牛', '冻牛', '牛油', '牛肝', '牛肉粉', 'beef'],
  羊肉: ['羊肉', '鲜羊', '羔羊', '羊肉粉', 'lamb', 'mutton'],
  三文鱼: ['三文鱼', '鲑鱼', '三文鱼油', 'salmon'],
  鱼肉: ['鱼肉', '三文鱼', '金枪鱼', '鳕鱼', '鲭鱼', '鱼油', '鱼粉', 'fish', 'tuna', 'salmon'],
  谷物: ['玉米', '小麦', '大米', '大麦', '燕麦', '高粱', 'corn', 'wheat', 'rice', 'grain'],
  乳制品: ['牛奶', '乳粉', '乳糖', '奶酪', '芝士', '奶油', 'milk', 'dairy', 'cheese'],
  鸡蛋: ['鸡蛋', '蛋黄', '蛋白', '蛋粉', 'egg'],
};

/**
 * 严格否定前缀正则（v3 安全收紧）：
 * 1. 否定词必须紧贴关键词前（仅允许空白或“任何/额外”纯副词），绝不跨过“糖/盐/谷/防腐剂”等实词
 * 2. 单个数字 0 必须前后无数字/小数点/百分号/重量单位，杜绝 0.5%木糖醇、10%葡萄干、20g洋葱粉 被误豁免
 */
const STRICT_NEGATION_PREFIX_RE =
  /(?:不含|不添加|未添加|无添加|零添加|零|无|(?<![\d.])0(?![.\d%gGmMkK克毫升])|free\s*of|without|no\s+)(?:任何|额外|\s)*$/i;
const STRICT_NEGATION_SUFFIX_RE = /^(?:[\s-]*free|\s*0(?![.\d%])|\s*零)/i;

function toHalfWidth(str = '') {
  return String(str)
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ');
}

function normalizeText(text = '') {
  let s = toHalfWidth(String(text || '')).toLowerCase();
  for (const [trad, simp] of Object.entries(CHAR_NORMALIZE_MAP)) {
    s = s.split(trad.toLowerCase()).join(simp);
  }
  for (const [re, rep] of OCR_TYPO_FIXES) {
    s = s.replace(re, rep);
  }
  return s
    .replace(/[（(【\[]/g, ' ')
    .replace(/[）)】\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSegments(text = '') {
  const str = String(text || '');
  const segments = [];
  let buf = '';
  let depth = 0;
  const opens = new Set(['(', '（', '[', '【']);
  const closes = new Set([')', '）', ']', '】']);
  const seps = new Set(['、', ',', '，', ';', '；', '。', '\n', '|', '!', '！', '?', '？']);

  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (opens.has(ch)) {
      depth += 1;
      buf += ch;
    } else if (closes.has(ch)) {
      depth = Math.max(0, depth - 1);
      buf += ch;
    } else if (depth === 0 && seps.has(ch)) {
      const trimmed = buf.trim();
      if (trimmed) segments.push(trimmed);
      buf = '';
    } else {
      buf += ch;
    }
  }
  const last = buf.trim();
  if (last) segments.push(last);
  return segments;
}

/**
 * 提取配料表正文用于准确计算配料位次（防止包装开头宣传语把第 1 位玉米/食盐挤出前 5 位）
 */
function extractIngredientSection(text = '') {
  const m = String(text || '').match(/(?:配料表|原料组成|主要原料|配料|成分表|ingredients)\s*[:：]\s*([\s\S]+)/i);
  if (m && m[1]) {
    return m[1].trim();
  }
  return String(text || '');
}

function isAsciiKeyword(kw) {
  return /^[a-z0-9\s\-+']+$/i.test(kw);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 预编译规则关键词与排除词（模块加载时只做一次归一化与正则编译，将单次核验耗时从 ~110ms 降至 <1ms）
 */
const PRECOMPUTED_RULES = rules.map((rule) => {
  const rawExcludes = Array.isArray(rule.exclude_patterns) ? rule.exclude_patterns : [];
  const normExcludes = rawExcludes.map((ex) => normalizeText(ex)).filter(Boolean);
  const sortedKws = [...(rule.keywords || [])]
    .sort((a, b) => b.length - a.length)
    .map((raw) => {
      const norm = normalizeText(raw);
      return {
        raw,
        norm,
        isAscii: norm ? isAsciiKeyword(norm) : false,
        asciiRe: norm && isAsciiKeyword(norm)
          ? new RegExp(`(^|[^a-z0-9])(${escapeRegExp(norm)})(?=[^a-z0-9]|$)`, 'gi')
          : null,
        selfNeg: /^(?:无|零|0|sugar[\s-]?free)/i.test(norm),
      };
    })
    .filter((k) => Boolean(k.norm));
  return { ...rule, _sortedKws: sortedKws, _normExcludes: normExcludes };
});

/**
 * 在单个归一化分句中遍历 ALL 出现位点：
 * 只要存在任意一次未被严格否定前缀修饰，即返回 matched: true（杜绝“不含木糖醇但加了木糖醇”绕过）
 */
function matchKeywordInSegment(normSeg, keyword, excludePatterns = []) {
  const isPre = typeof keyword === 'object' && keyword !== null;
  const kwLower = isPre ? keyword.norm : normalizeText(keyword);
  if (!kwLower) return { matched: false, negated: false };

  // 快速短路：未清洗文本里根本不含关键词时直接跳过（零分配）
  if (!normSeg.includes(kwLower)) return { matched: false, negated: false };

  let scrubbed = normSeg;
  if (excludePatterns.length > 0) {
    for (const ex of excludePatterns) {
      const exNorm = isPre ? ex : normalizeText(ex);
      if (exNorm && scrubbed.includes(exNorm)) {
        scrubbed = scrubbed.split(exNorm).join(' ');
      }
    }
    if (!scrubbed.includes(kwLower)) return { matched: false, negated: false };
  }

  const occurrences = [];
  const isAscii = isPre ? keyword.isAscii : isAsciiKeyword(kwLower);
  if (isAscii) {
    const re = isPre
      ? keyword.asciiRe
      : new RegExp(`(^|[^a-z0-9])(${escapeRegExp(kwLower)})(?=[^a-z0-9]|$)`, 'gi');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(scrubbed)) !== null) {
      const startIdx = m.index + (m[1] ? m[1].length : 0);
      occurrences.push({ index: startIdx, len: m[2].length });
    }
  } else {
    let from = 0;
    while (from < scrubbed.length) {
      const idx = scrubbed.indexOf(kwLower, from);
      if (idx === -1) break;
      occurrences.push({ index: idx, len: kwLower.length });
      from = idx + kwLower.length;
    }
  }

  if (occurrences.length === 0) return { matched: false, negated: false };

  let sawNegated = false;
  const keywordSelfContainsNeg = isPre ? keyword.selfNeg : /^(?:无|零|0|sugar[\s-]?free)/i.test(kwLower);
  for (const occ of occurrences) {
    const prefixWindow = scrubbed.slice(Math.max(0, occ.index - 12), occ.index);
    const suffixWindow = scrubbed.slice(occ.index + occ.len, occ.index + occ.len + 8);
    // 如果关键词本身已包含“无糖/零糖”（如“无糖口香糖”），不做前缀否定豁免
    const isNegated =
      !keywordSelfContainsNeg &&
      (STRICT_NEGATION_PREFIX_RE.test(prefixWindow) || STRICT_NEGATION_SUFFIX_RE.test(suffixWindow));

    if (!isNegated) {
      return { matched: true, negated: false };
    }
    sawNegated = true;
  }

  return { matched: false, negated: sawNegated };
}

function detectEmergencyContext(rawText = '') {
  const norm = normalizeText(rawText);
  const hasAction =
    EMERGENCY_ACTION_KEYWORDS.some((kw) => norm.includes(kw)) ||
    /(?:不小心|刚才|刚刚)?(?:吃了|喝了|舔了|吞了|啃了)/.test(norm);
  const hasSymptom = EMERGENCY_SYMPTOM_KEYWORDS.some((kw) => norm.includes(kw));
  const hasUnknownHazard = UNKNOWN_HAZARD_KEYWORDS.some((kw) => norm.includes(kw));
  return {
    isEmergency: hasAction || hasSymptom,
    hasAction,
    hasSymptom,
    hasUnknownHazard,
  };
}

function expandAllergenKeywords(allergen) {
  const clean = normalizeText(allergen);
  if (!clean) return [];
  for (const [familyKey, synonyms] of Object.entries(ALLERGEN_FAMILIES)) {
    if (clean === familyKey || synonyms.some((s) => normalizeText(s) === clean)) {
      return Array.from(new Set([clean, ...synonyms.map(normalizeText)]));
    }
  }
  return [clean];
}

function computePositionInIngredients(ingredientNormSegments, keywords, excludes = []) {
  for (let idx = 0; idx < ingredientNormSegments.length; idx += 1) {
    for (const kw of keywords) {
      if (matchKeywordInSegment(ingredientNormSegments[idx], kw, excludes).matched) {
        return idx + 1;
      }
    }
  }
  return null;
}

/**
 * 确定性毒理与配料硬拦截引擎 v3
 */
function evaluateRules(rawText, petProfile = {}) {
  const species = petProfile.species === 'dog' ? 'dog' : 'cat';
  const allSegments = splitSegments(rawText);
  const normSegments = allSegments.map((s) => normalizeText(s));
  const ingredientBody = extractIngredientSection(rawText);
  const ingredientNormSegments = splitSegments(ingredientBody).map((s) => normalizeText(s));

  const allergens = Array.isArray(petProfile.allergens) ? petProfile.allergens : [];
  const healthTags = Array.isArray(petProfile.health_tags) ? petProfile.health_tags : [];

  const hits = [];
  const negatedMentions = [];
  let maxLevel = 'GREEN';

  // 1. 权威毒理与配料雷区匹配（使用预编译规则表，零重复归一化）
  for (const rule of PRECOMPUTED_RULES) {
    if (!rule.species.includes(species)) continue;
    const excludes = rule._normExcludes;
    const sortedKws = rule._sortedKws;
    const matchedKeywords = new Set();
    let sawNegated = false;

    for (const seg of normSegments) {
      for (const kwObj of sortedKws) {
        const res = matchKeywordInSegment(seg, kwObj, excludes);
        if (res.matched) {
          matchedKeywords.add(kwObj.raw);
        } else if (res.negated) {
          sawNegated = true;
        }
      }
    }

    if (matchedKeywords.size === 0) {
      if (sawNegated) {
        negatedMentions.push({ id: rule.id, category: rule.category, note: '包装声明“不含/无添加”' });
      }
      continue;
    }

    const matchedArr = Array.from(matchedKeywords);
    const firstPosition = computePositionInIngredients(ingredientNormSegments, matchedArr, excludes);

    if (rule.max_position && firstPosition !== null && firstPosition > rule.max_position) {
      continue;
    }

    let effectiveLevel = rule.level;
    let extraReason = '';
    if (rule.medical_upgrades && healthTags.length > 0) {
      for (const tag of healthTags) {
        for (const [condKey, upgradedLevel] of Object.entries(rule.medical_upgrades)) {
          if (String(tag).includes(condKey) && LEVEL_WEIGHT[upgradedLevel] > LEVEL_WEIGHT[effectiveLevel]) {
            effectiveLevel = upgradedLevel;
            extraReason = `（结合档案“${tag}”标签已升级为${upgradedLevel === 'RED' ? '红灯严禁' : '黄灯警惕'}）`;
          }
        }
      }
    }

    hits.push({
      id: rule.id,
      level: effectiveLevel,
      category: rule.category,
      matched_keywords: matchedArr,
      ingredient_position: firstPosition,
      recipe_max_ratio: rule.recipe_max_ratio || null,
      reason: `${rule.reason}${extraReason}`,
      action: rule.action,
    });

    if (LEVEL_WEIGHT[effectiveLevel] > LEVEL_WEIGHT[maxLevel]) {
      maxLevel = effectiveLevel;
    }
  }

  // 2. 宠物个体过敏原同义词家族匹配
  for (const allergen of allergens) {
    const clean = String(allergen || '').trim();
    if (!clean) continue;
    const familyKws = expandAllergenKeywords(clean);
    let matchedKw = null;

    for (const seg of normSegments) {
      for (const kw of familyKws) {
        if (matchKeywordInSegment(seg, kw, []).matched) {
          matchedKw = kw;
          break;
        }
      }
      if (matchedKw) break;
    }

    if (matchedKw) {
      const firstPos = computePositionInIngredients(ingredientNormSegments, [matchedKw], []);
      hits.push({
        id: 'ALLERGEN_MATCH',
        level: 'RED',
        category: '个体过敏原拦截',
        matched_keywords: [matchedKw],
        allergen_source: clean,
        ingredient_position: firstPos,
        reason: `命中你家毛孩子已记录的过敏原「${clean}」（检测到相关成分：${matchedKw}），食用易引发瘙痒、软便或呕吐。`,
        action: `建议直接避开含「${clean}」及衍生原料的产品，改选单一低敏肉源。`,
      });
      maxLevel = 'RED';
    }
  }

  // 3. 紧急误食/中毒症状硬兜底
  const emergencyCtx = detectEmergencyContext(rawText);
  let route = maxLevel === 'RED' ? 'POISONOUS_AGENT_HARD_LOCK' : 'STANDARD_ANALYSIS';
  let emergencyTip = null;

  if (emergencyCtx.isEmergency) {
    if (maxLevel === 'RED' || emergencyCtx.hasSymptom || emergencyCtx.hasUnknownHazard) {
      emergencyTip = EMERGENCY_TIP;
      if (maxLevel !== 'RED') {
        maxLevel = 'RED';
        route = 'EMERGENCY_TRIAGE_HARD_LOCK';
        hits.unshift({
          id: 'EMERGENCY_SYMPTOM_OR_UNKNOWN',
          level: 'RED',
          category: '紧急误食/中毒症状拦截',
          matched_keywords: ['疑似中毒或误食不明异物'],
          ingredient_position: null,
          reason: '检测到宠物已出现呕吐/抽搐/异常症状或误食不明药物/异物，存在高危生命风险。',
          action: EMERGENCY_TIP,
        });
      }
    } else if (maxLevel === 'GREEN' && hits.length === 0) {
      maxLevel = 'YELLOW';
      route = 'EMERGENCY_OBSERVATION';
      emergencyTip = '已发生误食且该食物未在安全白名单内，请密切观察 4-6 小时；如出现呕吐、精神萎靡或腹泻请立即就医。';
    }
  }

  hits.sort((a, b) => LEVEL_WEIGHT[b.level] - LEVEL_WEIGHT[a.level]);

  return {
    species,
    locked_level: maxLevel,
    hard_locked: maxLevel === 'RED',
    route,
    is_emergency_ingestion: emergencyCtx.isEmergency,
    emergency_tip: emergencyTip,
    disclaimer: DISCLAIMER,
    rule_hits: hits,
    negated_mentions: negatedMentions,
    ingredient_count: ingredientNormSegments.length,
  };
}

module.exports = {
  evaluateRules,
  normalizeText,
  detectEmergencyContext,
  expandAllergenKeywords,
  DISCLAIMER,
  EMERGENCY_TIP,
};
