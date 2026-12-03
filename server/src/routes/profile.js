const express = require('express');
const crypto = require('crypto');
const store = require('../db/store');
const config = require('../config/env');
const { identifyPetFromImage, ALLOWED_HEALTH_TAGS } = require('../services/qwenService');
const alipayMcp = require('../mcp/alipayMcp');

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
 * 单次 withWriteLock 原子校验多宠上限与写入，消除并发突破免费宠数限制的竞态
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

      if (!existing) {
        const userPets = Object.values(db.pets).filter((p) => (p.user_id || 'default_user') === userId);
        const sub = db.subscriptions[userId];
        const isPro = alipayMcp.isProActive(sub);
        if (!isPro && userPets.length >= config.quota.freePetLimit) {
          return {
            status: 402,
            body: {
              ok: false,
              code: 'PET_LIMIT_REACHED',
              error: `免费版仅支持 ${config.quota.freePetLimit} 只宠物档案，升级月卡可解锁多宠档案管理。`,
              upgrade_plans: Object.values(alipayMcp.PLANS),
            },
          };
        }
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
                .filter((s) => s && (ALLOWED_HEALTH_TAGS.includes(s) || s.length <= 10))
            )
          )
        : existing?.health_tags || [];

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

router.buildMemorySummary = buildMemorySummary;
module.exports = router;
