const { sanitizeComplianceText } = require('./qwenService');

/**
 * 面向支付宝阿宝语音 / AI 眼镜的 <=30 秒极简口播版生成器
 * 约束：纯中文口语、<=120 字、无 Markdown/URL/代码符号、红灯先结论+急救动作
 */
function stripForSpeech(text = '') {
  return sanitizeComplianceText(String(text || ''))
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[`*_#>\[\]()（）]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clampSpeech(text = '', maxChars = 118) {
  const clean = stripForSpeech(text);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}。`;
}

function buildFoodVoiceSummary(verdict = {}, ruleResult = {}, petProfile = {}) {
  const sp = petProfile?.species === 'dog' ? '狗狗' : '猫咪';
  const level = verdict.level || ruleResult.locked_level || 'GREEN';
  const topHit = ruleResult.rule_hits && ruleResult.rule_hits[0];

  if (level === 'RED') {
    const hazard = topHit?.matched_keywords?.[0] ? `含${topHit.matched_keywords[0]}` : '存在高危禁忌';
    if (ruleResult.is_emergency_ingestion || ruleResult.emergency_tip) {
      return clampSpeech(
        `红灯紧急警报！${sp}绝对不能吃，检出${hazard}。切勿盲目自行催吐，请立刻记录误食时间与分量，马上联系附近24小时宠物医院。`
      );
    }
    return clampSpeech(
      `红灯严禁喂食！这款对${sp}极度危险，检出${hazard}。${topHit?.action || '请立即停止投喂并避开同类配料。'}`
    );
  }

  if (level === 'YELLOW') {
    const item = topHit?.matched_keywords?.[0] ? `含${topHit.matched_keywords[0]}` : '存在争议或需控量成分';
    return clampSpeech(
      `黄灯注意！对${sp}需谨慎，${item}。${verdict.feeding_tip || topHit?.action || '建议严格控制频次与分量并观察便便反应。'}`
    );
  }

  return clampSpeech(
    `绿灯放心！未检出${sp}毒理红线与已知过敏原。${verdict.feeding_tip || '按体重合理喂食即可。'}`
  );
}

function buildRecipeVoiceSummary(recipeData = {}, petProfile = {}) {
  const sp = petProfile?.species === 'dog' ? '狗狗' : '猫咪';
  if (recipeData.safe_check === 'BLOCKED') {
    return clampSpeech(`这组食材对${sp}存在禁忌或属于商业成品粮，已全部拦截，请更换纯鸡胸肉、鸭胸肉或南瓜再试。`);
  }
  const blockedCount = Array.isArray(recipeData.blocked_ingredients) ? recipeData.blocked_ingredients.length : 0;
  const blockedNote = blockedCount > 0 ? `已自动剔除${blockedCount}项危险食材，` : '';
  const np = recipeData.nutrition_plan;
  const gramNote = np
    ? `按${np.weight_kg}公斤测算，本次无油无盐水煮加餐建议${np.treat_grams_range[0]}到${np.treat_grams_range[1]}克。`
    : '请无油无盐彻底煮熟后作为加餐。';
  return clampSpeech(`${blockedNote}${sp}极简自制食谱已生成：${recipeData.title || '清蒸水煮加餐'}。${gramNote}每周加餐一到两次即可。`);
}

function buildClarificationVoiceSummary(question = '') {
  return clampSpeech(question || '为了更精准判断安全与克重，请补充一下毛孩子是猫还是狗、大概几公斤。');
}

module.exports = {
  buildFoodVoiceSummary,
  buildRecipeVoiceSummary,
  buildClarificationVoiceSummary,
  clampSpeech,
};
