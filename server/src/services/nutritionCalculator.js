/**
 * 兽医营养学标准热量计算器（RER / DER）v2
 * 公式依据：WSAVA Global Nutrition Guidelines
 *   RER = 70 * (weight_kg ^ 0.75)
 *   DER = RER * lifeStageFactor
 * 修复：幼宠生长期优先保护，不套用成年减重系数 0.85/1.0；修复 weight_assumed 边界判断
 */

function getDerFactor({ species = 'cat', life_stage = 'adult', body_condition = '标准', health_tags = [] }) {
  const tags = Array.isArray(health_tags) ? health_tags.join(' ') : '';
  const isNeutered = /绝育/.test(tags);
  const isWeightLoss = body_condition === '偏胖' || /减重|肥胖/.test(tags);

  // 生长期幼宠优先保护：即便偏胖也仅微调至温和生长系数，绝不按成年减重猛砍热量
  if (life_stage === 'kitten_puppy') {
    if (isWeightLoss) {
      return species === 'dog' ? 1.6 : 1.8;
    }
    return species === 'dog' ? 2.2 : 2.5;
  }

  if (isWeightLoss) {
    return species === 'dog' ? 1.0 : 0.85;
  }

  if (life_stage === 'senior') {
    return species === 'dog' ? 1.2 : 1.1;
  }

  if (species === 'dog') {
    return isNeutered ? 1.5 : 1.7;
  }
  return isNeutered ? 1.2 : 1.4;
}

function calculateNutritionPlan(petProfile = {}) {
  const species = petProfile.species === 'dog' ? 'dog' : 'cat';
  const rawWeight = Number(petProfile.weight_kg);
  const validWeight = Number.isFinite(rawWeight) && rawWeight > 0.3 && rawWeight <= 100;
  const weightKg = validWeight ? rawWeight : species === 'dog' ? 8.0 : 4.0;

  const rer = 70 * Math.pow(weightKg, 0.75);
  const factor = getDerFactor(petProfile);
  const der = rer * factor;

  const treatKcalMax = Math.round(der * 0.15);
  const treatGramsMin = Math.max(15, Math.round((der * 0.1) / 1.15));
  const treatGramsMax = Math.max(treatGramsMin + 10, Math.round(treatKcalMax / 1.15));

  const singleMealKcal = Math.round(der * 0.45);
  const singleMealGrams = Math.max(35, Math.round(singleMealKcal / 1.2));

  return {
    weight_kg: weightKg,
    weight_assumed: !validWeight,
    rer_kcal: Math.round(rer),
    der_factor: factor,
    der_kcal: Math.round(der),
    treat_kcal_max: treatKcalMax,
    treat_grams_range: [treatGramsMin, treatGramsMax],
    single_meal_kcal: singleMealKcal,
    single_meal_grams: singleMealGrams,
  };
}

module.exports = {
  calculateNutritionPlan,
  getDerFactor,
};
