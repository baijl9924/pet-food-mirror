const express = require('express');
const store = require('../db/store');
const { evaluateRules, DISCLAIMER } = require('../rules/ruleEngine');
const { generateQuickRecipe } = require('../services/qwenService');
const alipayMcp = require('../mcp/alipayMcp');

const router = express.Router();

const COMMERCIAL_FOOD_RULE_IDS = new Set(['TOX_026', 'TOX_027', 'TOX_045', 'TOX_079']);

/**
 * POST /api/recipe/quick
 * 升级：
 * 1. 输入长度与数量硬限制（最多 15 种食材、单条 <= 20 字、总长 <= 300 字）
 * 2. 接入额度管控（前置校验 + 成功后原子扣次，防止刷爆大模型账单）
 * 3. 拦截商业成品粮/零食罐/猫条（TOX_026/027/045/079）作为水煮原料
 */
router.post('/quick', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pet_id, species, ingredients } = req.body || {};

    let ingredientList = [];
    if (Array.isArray(ingredients)) {
      ingredientList = ingredients.map((i) => String(i || '').trim()).filter(Boolean);
    } else if (typeof ingredients === 'string') {
      if (ingredients.length > 300) {
        return res.status(400).json({ ok: false, code: 'INPUT_TOO_LONG', error: '食材输入总长度不能超过 300 字。' });
      }
      ingredientList = ingredients.split(/[、,，+＋\s]+/).map((i) => i.trim()).filter(Boolean);
    }

    if (ingredientList.length === 0) {
      return res.status(400).json({ ok: false, error: '请至少输入 1 种家里现有的食材（如：鸡胸肉、南瓜、蛋黄）。' });
    }
    if (ingredientList.length > 15) {
      return res.status(400).json({ ok: false, code: 'TOO_MANY_INGREDIENTS', error: '单次最多输入 15 种食材。' });
    }
    if (ingredientList.some((i) => i.length > 20)) {
      return res.status(400).json({ ok: false, code: 'INGREDIENT_TOO_LONG', error: '单种食材名称不能超过 20 字。' });
    }

    // 前置额度检查
    const preCheck = alipayMcp.checkQuotaAvailable(userId);
    if (!preCheck.allowed) {
      return res.status(402).json({
        ok: false,
        code: 'QUOTA_EXCEEDED',
        error: preCheck.message,
        upgrade_plans: preCheck.upgrade_plans,
        quota: preCheck.status,
      });
    }

    let petProfile = null;
    if (pet_id) {
      const candidate = store.getPet(pet_id);
      if (candidate && (candidate.user_id || 'default_user') !== userId) {
        return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: '无权使用他人宠物档案生成食谱' });
      }
      petProfile = candidate;
    }
    if (!petProfile) {
      const list = store.listPets(userId);
      petProfile = list[0] || { species: species === 'dog' ? 'dog' : 'cat', allergens: [], health_tags: [] };
    }
    if (species && (species === 'cat' || species === 'dog') && petProfile.species !== species) {
      petProfile = { species, allergens: [], health_tags: [], memory_summary: species === 'dog' ? '狗狗（临时切换物种）' : '猫咪（临时切换物种）' };
    }

    const safeIngredients = [];
    const cautionIngredients = [];
    const blockedIngredients = [];
    const blockedHits = [];

    for (const item of ingredientList) {
      const check = evaluateRules(item, petProfile);
      const isCommercialFood = check.rule_hits.some((h) => COMMERCIAL_FOOD_RULE_IDS.has(h.id));

      if (check.locked_level === 'RED' || isCommercialFood) {
        blockedIngredients.push({
          ingredient: item,
          reason: isCommercialFood
            ? '属于商业成品粮/零食，不适合作为家庭自制水煮原料。'
            : check.rule_hits[0]?.reason || '命中毒理禁忌、医疗体质禁忌或个体过敏原',
        });
        blockedHits.push(...check.rule_hits);
      } else if (check.locked_level === 'YELLOW') {
        const hit = check.rule_hits[0];
        cautionIngredients.push({
          ingredient: item,
          max_ratio: hit?.recipe_max_ratio || null,
          note: hit?.action || '需严格控制用量并彻底煮熟',
        });
        safeIngredients.push(item);
      } else {
        safeIngredients.push(item);
      }
    }

    const nonLimitedSafe = safeIngredients.filter(
      (ing) => !cautionIngredients.some((c) => c.ingredient === ing && c.max_ratio)
    );

    if (safeIngredients.length === 0 || nonLimitedSafe.length === 0) {
      return res.json({
        ok: true,
        data: {
          safe_check: 'BLOCKED',
          blocked_ingredients: blockedIngredients,
          caution_ingredients: cautionIngredients,
          steps: [],
          portion_guide:
            nonLimitedSafe.length === 0 && safeIngredients.length > 0
              ? '当前可用食材仅含需严控占比（≤5%）的内脏/辅助食材，不可单独做成一餐；请搭配鸡胸肉、鸭胸肉或三文鱼等基础肉源。'
              : '所选食材均命中猫狗禁忌、商业成品粮或个体过敏原，请更换为纯鸡胸肉、鸭胸肉、南瓜或熟蛋黄等安全食材。',
          disclaimer: DISCLAIMER,
        },
      });
    }

    const recipe = await generateQuickRecipe({
      petProfile,
      safeIngredients,
      cautionIngredients,
      blockedHits,
    });

    const quotaConsume = await alipayMcp.timesAlipaySubscriptionConsume(userId);
    if (!quotaConsume.allowed) {
      return res.status(402).json({
        ok: false,
        code: 'QUOTA_EXCEEDED',
        error: quotaConsume.message,
        upgrade_plans: quotaConsume.upgrade_plans,
        quota: quotaConsume.status,
      });
    }

    return res.json({
      ok: true,
      data: {
        safe_check: blockedIngredients.length > 0 ? 'PARTIAL_BLOCKED' : 'SAFE',
        title: recipe.title,
        safe_ingredients: safeIngredients,
        caution_ingredients: cautionIngredients,
        blocked_ingredients: blockedIngredients,
        steps: recipe.steps,
        portion_guide: recipe.portion_guide,
        nutrition_plan: recipe.nutrition_plan,
        generation_mode: recipe.generation_mode,
        quota: quotaConsume.status,
        disclaimer: DISCLAIMER,
      },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
