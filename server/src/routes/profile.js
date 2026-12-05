const express = require('express');
const crypto = require('crypto');
const store = require('../db/store');
const { identifyPetFromImage, ALLOWED_HEALTH_TAGS } = require('../services/qwenService');

const router = express.Router();

const LIFE_STAGE_LABEL = {
  kitten_puppy: '幼年',
  adult: '成年',
  senior: '老年',
};

function buildMemorySummary(pet) {
  const stage = LIFE_STAGE_LABEL[pet.life_stage] || '成年';
  const species = pet.species === 'dog' ? '狗狗' : '猫咪';
  const parts = [`${stage}${pet.breed || species}`];
  if (pet.body_condition && pet.body_condition !== '标准') parts.push(`体况${pet.body_condition}`);
  if (pet.weight_kg) parts.push(`体重${pet.weight_kg}kg`);
  if (pet.allergens?.length) parts.push(`过敏原：${pet.allergens.slice(0, 6).join('、')}`);
  if (pet.health_tags?.length) parts.push(`体质：${pet.health_tags.slice(0, 6).join('、')}`);
  if (pet.preference_note) parts.push(pet.preference_note);
  return parts.join('，').slice(0, 120);
}

router.post('/identify', async (req, res, next) => {
  try {
    const { image_base64 } = req.body || {};
    const result = await identifyPetFromImage(image_base64);
    res.json({ ok: true, data: result });
  } catch (err) {
    return next(err);
  }
});

router.get('/profile', (req, res) => {
  const userId = req.user.userId;
  const { pet_id } = req.query;
  if (pet_id) {
    const pet = store.getPet(pet_id);
    if (!pet) return res.status(404).json({ ok: false, error: '宠物档案不存在' });
    if ((pet.user_id || 'default_user') !== userId) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: '无权访问该宠物档案' });
    }
    return res.json({ ok: true, data: pet });
  }
  const pets = store.listPets(userId);
  return res.json({ ok: true, data: pets });
});

/**
 * POST /api/pet/profile
 * 单次 withWriteLock 原子校验归属权并保存多宠档案
 */
router.post('/profile', async (req, res, next) => {
  try {
    const body = req.body || {};
    const userId = req.user.userId;
    const species = body.species === 'dog' ? 'dog' : 'cat';

    const outcome = await store.withWriteLock((db) => {
      const existing = body.pet_id ? db.pets[body.pet_id] : null;
      if (existing && (existing.user_id || 'default_user') !== userId) {
        return { status: 403, body: { ok: false, code: 'FORBIDDEN', error: '无权修改他人的宠物档案' } };
      }

      const rawWeight = body.weight_kg !== undefined && body.weight_kg !== '' ? Number(body.weight_kg) : existing?.weight_kg;
      const weightKg = Number.isFinite(rawWeight) && rawWeight > 0.2 && rawWeight <= 120 ? rawWeight : null;

      const cleanAllergens = Array.isArray(body.allergens)
        ? Array.from(new Set(body.allergens.map((s) => String(s || '').trim()).filter((s) => s && s.length <= 16)))
        : existing?.allergens || [];

      const cleanHealthTags = Array.isArray(body.health_tags)
        ? Array.from(
            new Set(
              body.health_tags
                .map((s) => String(s || '').trim())
                .filter((s) => s && (ALLOWED_HEALTH_TAGS.includes(s) || s.length <= 14))
            )
          )
        : existing?.health_tags || [];

      const cleanAvatar =
        typeof body.avatar_data_url === 'string' &&
        body.avatar_data_url.length <= 70000 &&
        /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.avatar_data_url)
          ? body.avatar_data_url
          : body.avatar_data_url === null
          ? null
          : existing?.avatar_data_url || null;

      const pet = {
        pet_id: existing ? existing.pet_id : `pet_${crypto.randomBytes(4).toString('hex')}`,
        user_id: userId,
        name: String(body.name || existing?.name || (species === 'dog' ? '毛孩子(汪)' : '毛孩子(喵)')).slice(0, 20),
        species,
        breed: String(body.breed || existing?.breed || (species === 'dog' ? '中华田园犬' : '中华田园猫')).slice(0, 24),
        life_stage: ['kitten_puppy', 'adult', 'senior'].includes(body.life_stage)
          ? body.life_stage
          : existing?.life_stage || 'adult',
        body_condition: ['偏瘦', '标准', '偏胖'].includes(body.body_condition)
          ? body.body_condition
          : existing?.body_condition || '标准',
        source: body.source || existing?.source || 'manual',
        weight_kg: weightKg,
        allergens: cleanAllergens,
        health_tags: cleanHealthTags,
        avatar_data_url: cleanAvatar,
        preference_note: body.preference_note !== undefined ? String(body.preference_note || '').replace(/[\r\n<>]/g, ' ').trim().slice(0, 30) || null : existing?.preference_note || null,
        updated_at: new Date().toISOString(),
      };

      pet.memory_summary = buildMemorySummary(pet);
      db.pets[pet.pet_id] = pet;
      return { status: 200, body: { ok: true, data: pet } };
    });

    return res.status(outcome.status).json(outcome.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/pet/profile/:pet_id
 * 支持删除宠物档案（强校验归属权）
 */
router.delete('/profile/:pet_id', async (req, res, next) => {
  try {
    const result = await store.deletePet(req.params.pet_id, req.user.userId);
    if (!result.ok) {
      return res.status(result.status || 400).json({ ok: false, error: result.error });
    }
    return res.json({ ok: true, data: result });
  } catch (err) {
    return next(err);
  }
});

/* ============ 7/10 天科学换粮日历 & 每日便便打卡追踪（强留存闭环，随账号云端持久化） ============ */
const GENTLE_RATIOS_10 = [10, 15, 25, 35, 50, 60, 75, 85, 90, 100];
const STANDARD_RATIOS_7 = [20, 25, 40, 50, 75, 85, 100];

router.get('/transitions', (req, res) => {
  const plans = store.listTransitions(req.user.userId);
  return res.json({ ok: true, data: plans });
});

router.post('/transitions', async (req, res, next) => {
  try {
    const body = req.body || {};
    const targetFood = String(body.target_food || '').trim().slice(0, 60);
    if (!targetFood) {
      return res.status(400).json({ ok: false, error: '请提供目标新粮名称' });
    }
    let pet = null;
    if (body.pet_id) {
      const candidate = store.getPet(body.pet_id);
      if (candidate && (candidate.user_id || 'default_user') !== req.user.userId) {
        return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: '无权使用他人宠物档案创建换粮计划' });
      }
      pet = candidate;
    } else {
      pet = store.listPets(req.user.userId)[0] || null;
    }
    const tags = Array.isArray(body.health_tags) ? body.health_tags : pet?.health_tags || [];
    const stage = body.life_stage || pet?.life_stage || 'adult';
    const needsGentle =
      tags.includes('易软便') ||
      tags.includes('玻璃胃') ||
      tags.includes('胰腺炎') ||
      stage === 'kitten_puppy' ||
      stage === 'senior';
    const ratios = needsGentle ? GENTLE_RATIOS_10 : STANDARD_RATIOS_7;
    const plan = {
      plan_id: `trn_${crypto.randomBytes(4).toString('hex')}`,
      pet_id: pet?.pet_id || null,
      pet_name: String(body.pet_name || pet?.breed || (pet?.species === 'dog' ? '狗狗' : '猫咪')).slice(0, 24),
      species: body.species === 'dog' || pet?.species === 'dog' ? 'dog' : 'cat',
      target_food: targetFood,
      old_food: String(body.old_food || '当前旧粮').slice(0, 40),
      total_days: ratios.length,
      current_day: 1,
      ratios,
      today_new_pct: ratios[0],
      status: 'active',
      gentle_mode: needsGentle,
      advice: needsGentle
        ? '已按敏感肠胃/特殊阶段自动匹配 10 天温和梯度，前两天仅混入 10%–15% 新粮。'
        : '已匹配标准 7 天科学换粮梯度，每天喂完观察便便成形度并打卡。',
      checkins: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const saved = await store.saveTransition(req.user.userId, plan);
    return res.status(201).json({ ok: true, data: saved });
  } catch (err) {
    return next(err);
  }
});

router.post('/transitions/:plan_id/checkin', async (req, res, next) => {
  try {
    const { stool_status = 'normal' } = req.body || {};
    const plans = store.listTransitions(req.user.userId);
    const plan = plans.find((p) => p.plan_id === req.params.plan_id);
    if (!plan) return res.status(404).json({ ok: false, error: '未找到对应的换粮计划' });

    const statusKey = ['normal', 'soft', 'diarrhea'].includes(stool_status) ? stool_status : 'normal';
    const today = store.getShanghaiDateStr();
    const record = {
      date: today,
      day: plan.current_day,
      new_pct: plan.today_new_pct,
      stool_status: statusKey,
      at: new Date().toISOString(),
    };

    const nextPlan = { ...plan, checkins: [record, ...(plan.checkins || [])].slice(0, 20), updated_at: new Date().toISOString() };
    if (statusKey === 'normal') {
      if (plan.current_day >= plan.total_days) {
        nextPlan.status = 'completed';
        nextPlan.today_new_pct = 100;
        nextPlan.advice = '恭喜！已完成全部换粮过渡且便便成形，后续按每日参考克重稳定喂食即可。';
      } else {
        nextPlan.current_day = plan.current_day + 1;
        nextPlan.today_new_pct = plan.ratios[Math.min(nextPlan.current_day - 1, plan.ratios.length - 1)];
        nextPlan.status = 'active';
        nextPlan.advice = `便便成形状态很棒！明天进入第 ${nextPlan.current_day}/${nextPlan.total_days} 天：新粮 ${nextPlan.today_new_pct}% + 旧粮 ${100 - nextPlan.today_new_pct}%。`;
      }
    } else if (statusKey === 'soft') {
      // 便便偏软：不急着提高新粮比例，自动维持当前比例多巩固 1-2 天
      nextPlan.status = 'slowed';
      nextPlan.advice = `便便偏软，已自动帮你放缓节奏：明天继续维持新粮 ${plan.today_new_pct}% 巩固 1–2 天，可加少量宠物益生菌或蒸南瓜泥，等便便成形再升级。`;
    } else {
      // 明显拉稀：立即暂停换粮并提醒排查过敏原或联系兽医
      nextPlan.status = 'paused';
      nextPlan.advice = '出现明显拉稀，已自动暂停换粮！建议先停喂新粮退回纯旧粮、注意补水，检查新粮是否含隐性过敏原；若 24 小时未好转或精神差请及时就医。';
    }

    const saved = await store.saveTransition(req.user.userId, nextPlan);
    return res.json({ ok: true, data: saved });
  } catch (err) {
    return next(err);
  }
});

router.delete('/transitions/:plan_id', async (req, res, next) => {
  try {
    const result = await store.deleteTransition(req.user.userId, req.params.plan_id);
    return res.json({ ok: true, data: result });
  } catch (err) {
    return next(err);
  }
});

/* ============ 家人实时共享忌口档案链接 & 一键同步导入（多成员防乱喂协作闭环） ============ */
router.post('/share', async (req, res, next) => {
  try {
    const userId = req.user.userId;
    const { pet_id } = req.body || {};
    const pet = pet_id ? store.getPet(pet_id) : store.listPets(userId)[0] || null;
    if (!pet) {
      return res.status(404).json({ ok: false, error: '请先保存至少一只毛孩子档案后再生成家人共享链接' });
    }
    if ((pet.user_id || 'default_user') !== userId) {
      return res.status(403).json({ ok: false, error: '无权分享他人的宠物档案' });
    }
    const share = await store.createFamilyShare({
      petId: pet.pet_id,
      ownerUserId: userId,
      ownerNickname: req.user.nickname || '家长',
    });
    return res.status(201).json({
      ok: true,
      data: {
        share_code: share.share_code,
        share_path: `/?family=${share.share_code}`,
        pet_breed: pet.breed || (pet.species === 'dog' ? '狗狗' : '猫咪'),
        allergens: pet.allergens || [],
        health_tags: pet.health_tags || [],
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/share/:code/adopt', async (req, res, next) => {
  try {
    const live = store.getFamilyShareLive(req.params.code);
    if (!live) {
      return res.status(404).json({ ok: false, error: '该家人共享口令不存在或档案已删除' });
    }
    const src = live.pet;
    const now = new Date().toISOString();
    const adoptedPet = {
      pet_id: `pet_${crypto.randomBytes(4).toString('hex')}`,
      user_id: req.user.userId,
      species: src.species === 'dog' ? 'dog' : 'cat',
      breed: src.breed ? `${src.breed}（家人共享）`.slice(0, 24) : (src.species === 'dog' ? '狗狗（家人共享）' : '猫咪（家人共享）'),
      weight_kg: src.weight_kg,
      life_stage: src.life_stage || 'adult',
      body_condition: src.body_condition || '标准',
      allergens: src.allergens || [],
      health_tags: src.health_tags || [],
      preference_note: src.preference_note || '',
      shared_from_code: live.share_code,
      created_at: now,
      updated_at: now,
    };
    adoptedPet.memory_summary = buildMemorySummary(adoptedPet);
    await store.savePet(adoptedPet);
    return res.status(201).json({ ok: true, data: adoptedPet });
  } catch (err) {
    return next(err);
  }
});

router.buildMemorySummary = buildMemorySummary;
module.exports = router;
