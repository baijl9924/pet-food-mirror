const express = require('express');
const store = require('../db/store');
const { evaluateRules } = require('../rules/ruleEngine');
const { lookupBarcode } = require('../services/offService');
const { extractIngredientsDetailed, generateFoodVerdict } = require('../services/qwenService');
const { buildFoodVoiceSummary } = require('../services/voiceSummary');
const profileRouter = require('./profile');

const router = express.Router();

router.get('/history', (req, res) => {
  const userId = req.user.userId;
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  return res.json({ ok: true, data: store.listHistory(userId, limit) });
});

router.post('/analyze', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pet_id, species, barcode, image_base64, text } = req.body || {};

    if (!barcode && !image_base64 && !text) {
      return res.status(400).json({
        ok: false,
        code: 'EMPTY_INPUT',
        error: '请提供条码(barcode)、配料表图片(image_base64)或文字描述(text)中的至少一项。',
      });
    }

    // 1. 加载宠物档案（以服务端可信 userId 校验归属权）
    let petProfile = null;
    if (pet_id) {
      const candidate = store.getPet(pet_id);
      if (candidate && (candidate.user_id || 'default_user') !== userId) {
        return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: '无权使用他人宠物档案进行分析' });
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

    // 2. 获取待分析食品文本
    let sourceChannel = 'text';
    let productInfo = null;
    let combinedText = String(text || '').trim();

    if (barcode) {
      const offRes = await lookupBarcode(barcode);
      if (offRes.found && offRes.ingredients_text) {
        sourceChannel = offRes.cache_hit ? 'open_pet_food_facts_cache' : 'open_pet_food_facts';
        productInfo = offRes;
        combinedText = `${offRes.product_name} ${offRes.brands} 配料表：${offRes.ingredients_text} ${combinedText}`.trim();
      } else {
        productInfo = { found: false, barcode };
      }
    }

    if (!combinedText && image_base64) {
      const ocrDetail = await extractIngredientsDetailed(image_base64);
      if (ocrDetail.ok && ocrDetail.text) {
        sourceChannel = 'qwen_vl_ocr';
        combinedText = ocrDetail.text;
      } else if (ocrDetail.rejectedSubject) {
        return res.status(422).json({
          ok: false,
          code: 'NON_FOOD_IMAGE',
          error: `这张图片识别为「${ocrDetail.rejectedSubject}」，未检测到食物或配料表，请改拍食品包装背面配料表或餐桌食物。`,
        });
      } else {
        return res.status(422).json({
          ok: false,
          code: 'OCR_EMPTY',
          error: '未能从图片中清晰识别配料表，请对准配料表重新拍摄或直接输入食物名称。',
        });
      }
    }

    if (!combinedText) {
      return res.status(404).json({
        ok: false,
        code: 'BARCODE_NOT_FOUND',
        error: '开源宠粮库暂未收录该条码（常见于国内小众粮），请直接拍摄背面配料表即可秒出结论。',
        product_info: productInfo,
      });
    }

    // 3. 第一层：确定性毒理与配料硬拦截引擎
    const ruleResult = evaluateRules(combinedText, petProfile);

    // 4. 第二层：Qwen 人话红绿灯卡片生成
    const verdict = await generateFoodVerdict({
      foodText: combinedText,
      petProfile,
      ruleResult,
    });

    // 5. 原子轻记忆回写（单次 withWriteLock 内完成合并，杜绝并发覆盖）
    let memoryUpdated = false;
    if (verdict.memory_update && petProfile.pet_id) {
      memoryUpdated = await store.withWriteLock((db) => {
        const storedPet = db.pets[petProfile.pet_id];
        if (!storedPet || (storedPet.user_id || 'default_user') !== userId) return false;
        const mem = verdict.memory_update;
        const prevAllergens = new Set(storedPet.allergens || []);
        const prevTags = new Set(storedPet.health_tags || []);
        let changed = false;

        for (const a of mem.add_allergens || []) {
          if (!prevAllergens.has(a)) {
            prevAllergens.add(a);
            changed = true;
          }
        }
        for (const t of mem.add_health_tags || []) {
          if (!prevTags.has(t)) {
            prevTags.add(t);
            changed = true;
          }
        }
        if (mem.preference_note && storedPet.preference_note !== mem.preference_note) {
          storedPet.preference_note = mem.preference_note;
          changed = true;
        }
        if (changed) {
          storedPet.allergens = Array.from(prevAllergens);
          storedPet.health_tags = Array.from(prevTags);
          storedPet.memory_summary = profileRouter.buildMemorySummary(storedPet);
          storedPet.updated_at = new Date().toISOString();
          db.pets[storedPet.pet_id] = storedPet;
        }
        return changed;
      });
    }

    const responseData = {
      level: verdict.level,
      headline: verdict.headline,
      reasons: verdict.reasons,
      feeding_tip: verdict.feeding_tip,
      emergency_tip: ruleResult.emergency_tip,
      disclaimer: ruleResult.disclaimer,
      route: ruleResult.route,
      hard_locked: ruleResult.hard_locked,
      rule_hits: ruleResult.rule_hits,
      negated_mentions: ruleResult.negated_mentions,
      source_channel: sourceChannel,
      product_info: productInfo,
      pet_context: {
        pet_id: petProfile.pet_id || null,
        species: ruleResult.species,
        memory_updated: memoryUpdated,
        memory_update: verdict.memory_update,
      },
      generation_mode: verdict.generation_mode,
      voice_summary_30s: buildFoodVoiceSummary(verdict, ruleResult, petProfile),
    };

    await store.appendHistory({
      type: 'food_analyze',
      user_id: userId,
      pet_id: petProfile.pet_id || null,
      level: responseData.level,
      headline: responseData.headline,
      input_preview: combinedText.slice(0, 80),
    });

    return res.json({ ok: true, data: responseData });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
