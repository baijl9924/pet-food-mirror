const crypto = require('crypto');
const config = require('../config/env');
const store = require('../db/store');
const { evaluateRules, detectEmergencyContext, DISCLAIMER } = require('../rules/ruleEngine');
const { searchKnowledgeBase, findExtendedHitsInText } = require('../rules/knowledgeBase');
const brandFoods = require('../rules/brand_foods.json');
const { calculateNutritionPlan } = require('../services/nutritionCalculator');
const { lookupBarcode } = require('../services/offService');
const {
  extractIngredientsFromImage,
  generateFoodVerdict,
  generateQuickRecipe,
  ALLOWED_HEALTH_TAGS,
} = require('../services/qwenService');
const {
  buildFoodVoiceSummary,
  buildRecipeVoiceSummary,
  buildClarificationVoiceSummary,
  clampSpeech,
} = require('../services/voiceSummary');
const profileRouter = require('../routes/profile');

const COMMERCIAL_FOOD_RULE_IDS = new Set(['TOX_026', 'TOX_027', 'TOX_045', 'TOX_079']);

const AGENT_TOOLS_SPEC = [
  {
    type: 'function',
    function: {
      name: 'analyze_pet_food',
      description:
        '对宠粮配料表、人类食物、居家植物、人用药品、进口粮条码或用户误食描述执行“1,215 条大知识库与毒理规则硬锁 + 过敏原/医疗体质二次排查 + 人话结论”解析。凡用户问能不能吃、发配料表、发条码或反馈误食症状必须优先调用。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '食物名称、植物名、配料表或误食描述文本' },
          barcode: { type: 'string', description: '进口宠粮条码（可选）' },
          species: { type: 'string', enum: ['cat', 'dog'], description: '物种（可选，未传时读取档案）' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_knowledge_base',
      description:
        '按关键词检索 1,215 条猫狗大知识库（90 条核心毒理规则 + 120 条日常中式食物与人药 + 1,005 种 ASPCA 开源植物毒理），并结合当前宠物档案（过敏原、肾病/泌尿/胰腺炎/软便/肥胖）做个体化二次排查。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '待检索的食材、植物（支持中英文/学名）或添加剂关键词' },
          species: { type: 'string', enum: ['cat', 'dog'], description: '物种（可选）' },
          limit: { type: 'number', description: '返回条数上限（默认 5）' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_wsava_recipe',
      description:
        '根据用户家中冰箱现有食材，逐项经过毒理与过敏原排雷，剔除危险食材与商业成品粮后，按 WSAVA RER/DER 公式生成 3 步无油无盐自制加餐食谱与克重区间。',
      parameters: {
        type: 'object',
        properties: {
          ingredients: {
            type: 'array',
            items: { type: 'string' },
            description: '食材列表（如 ["鸭胸肉", "南瓜", "蛋黄", "洋葱"]）',
          },
          species: { type: 'string', enum: ['cat', 'dog'], description: '物种（可选）' },
          weight_kg: { type: 'number', description: '宠物体重（kg，可选）' },
        },
        required: ['ingredients'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_pet_profile',
      description:
        '读取、创建或更新宠物档案（物种、品种、体重、过敏原、医疗体质标签）。当用户说“记住它对三文鱼过敏”“我家狗叫旺财8公斤”“帮我看看宠物档案”时调用。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['get', 'upsert'], description: 'get 查询档案；upsert 创建或增量更新' },
          species: { type: 'string', enum: ['cat', 'dog'] },
          breed: { type: 'string' },
          weight_kg: { type: 'number' },
          life_stage: { type: 'string', enum: ['kitten_puppy', 'adult', 'senior'] },
          add_allergens: { type: 'array', items: { type: 'string' } },
          add_health_tags: { type: 'array', items: { type: 'string' } },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_barcode_product',
      description: '按商品条码查询 Open Pet Food Facts v3 开源宠粮数据库并补充中文双语配料对照。',
      parameters: {
        type: 'object',
        properties: {
          barcode: { type: 'string', description: '数字条码，如 3182550702157' },
        },
        required: ['barcode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_clarification',
      description:
        '当缺少关键决策信息（例如不知道猫还是狗、食谱缺体重、或误食急救缺误食时间与大概体重）时，生成聚焦的追问问题与可一键点击的快捷选项。注意：遇到误食毒物必须先调用 analyze_pet_food 给出红灯急救，再追问补充信息。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '简明礼貌的追问问题' },
          missing_slots: { type: 'array', items: { type: 'string' }, description: '缺失字段名列表' },
          quick_options: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                reply_text: { type: 'string' },
              },
              required: ['label', 'reply_text'],
            },
          },
        },
        required: ['question', 'quick_options'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recommend_safe_alternatives',
      description:
        '当某款粮命中红灯过敏原/禁忌或用户要求推荐替代粮时，结合毛孩子完整档案（物种、体重、过敏原、健康体质标签）从宠粮库自动剔除含过敏原与高危项，筛出 2 款更安全的替代主粮并算出 WSAVA 每日克重与换粮天数，生成可一键开启换粮打卡的主动照护卡。',
      parameters: {
        type: 'object',
        properties: {
          avoid_reason: { type: 'string', description: '避开原因摘要（如：三文鱼过敏、易软便）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'prepare_alipay_ecosystem_card',
      description:
        '生成符合支付宝生态 Human-in-the-Loop 规范的人工确认沙箱卡片（全程免费、绝不自主扣款）：1) vet_emergency_triage：红灯误食时的 24h 合作宠医急诊连线与导诊单确认卡；2) alipay_profile_sync：支付宝小程序授权档案跨端同步确认卡。',
      parameters: {
        type: 'object',
        properties: {
          card_kind: { type: 'string', enum: ['vet_emergency_triage', 'alipay_profile_sync'] },
          hazard_summary: { type: 'string', description: '危险物或同步摘要' },
          ingestion_time: { type: 'string', description: '误食时间（可选）' },
        },
        required: ['card_kind'],
      },
    },
  },
];

function extractWeightFromText(text = '') {
  const m = String(text).match(/(\d+(?:\.\d+)?)\s*(?:kg|公斤|千克)/i);
  if (m) {
    const w = Number(m[1]);
    if (Number.isFinite(w) && w > 0.2 && w <= 120) return w;
  }
  const jin = String(text).match(/(\d+(?:\.\d+)?)\s*斤/);
  if (jin) {
    const w = Number(jin[1]) / 2;
    if (Number.isFinite(w) && w > 0.2 && w <= 120) return Number(w.toFixed(1));
  }
  return null;
}

function extractSpeciesFromText(text = '') {
  const s = String(text || '');
  const hasDog = /狗|汪|犬|柯基|泰迪|柴犬|金毛|边牧|拉布拉多|比熊|哈士奇|博美|法斗/.test(s);
  const hasCat = /猫|喵|英短|美短|布偶|橘猫|银渐层|无毛猫|蓝猫|田园猫/.test(s);
  if (hasDog && !hasCat) return 'dog';
  if (hasCat && !hasDog) return 'cat';
  return null;
}

function extractBarcodeFromText(text = '') {
  const m = String(text || '').match(/(?<!\d)(\d{8,14})(?!\d)/);
  return m ? m[1] : null;
}

function extractBreedFromText(text = '') {
  const s = String(text || '');
  const breedMap = [
    ['英短蓝猫', '英短蓝猫'], ['英短', '英短'], ['美短', '美短'], ['布偶', '布偶猫'],
    ['银渐层', '银渐层'], ['金渐层', '金渐层'], ['橘猫', '橘猫'], ['无毛猫', '无毛猫'],
    ['蓝猫', '蓝猫'], ['田园猫', '中华田园猫'], ['三花', '三花猫'],
    ['柯基', '柯基'], ['泰迪', '泰迪'], ['柴犬', '柴犬'], ['金毛', '金毛'],
    ['边牧', '边牧'], ['拉布拉多', '拉布拉多'], ['比熊', '比熊'], ['哈士奇', '哈士奇'],
    ['博美', '博美'], ['法斗', '法斗'], ['萨摩耶', '萨摩耶'], ['雪纳瑞', '雪纳瑞'],
    ['田园犬', '中华田园犬'],
  ];
  for (const [kw, label] of breedMap) {
    if (s.includes(kw)) return label;
  }
  return null;
}

function extractIngredientsFromRecipeText(text = '') {
  let cleaned = String(text || '')
    .replace(/冰箱里?(?:只有|有|剩下|还剩|剩了|剩)?/g, ' ')
    .replace(/(?:还有|还剩|外加|加上|顺便|以及|想给|家里|小猫|小狗|怎么配|配什么|做顿|煮顿|自制餐)/g, ' ')
    .replace(/(?:半个|一个|两个|几个|一点|一些|少许|几块|两块|一块|几根|几颗)/g, ' ')
    .replace(/(?:请|帮我|给我|帮|给|为)\s*\d*(?:\.\d+)?\s*(?:kg|公斤|斤)?\s*(?:易软便|玻璃胃|肥胖|成年|幼年|老年|绝育)?(?:的)?(?:英短蓝猫|英短|美短|布偶猫?|银渐层|金渐层|橘猫|蓝猫|柯基|泰迪|柴犬|金毛|边牧|比熊|法斗|拉布拉多|猫咪?|狗狗?)?/g, ' ')
    .replace(/(?:英短蓝猫|英短|美短|布偶猫?|银渐层|金渐层|橘猫|蓝猫|柯基|泰迪|柴犬|金毛|边牧|比熊|法斗|拉布拉多|中华田园猫|中华田园犬)/g, ' ')
    .replace(/(?:易软便|玻璃胃|泌尿结石|胰腺炎|糖尿病|已绝育)/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:kg|公斤|斤)/gi, ' ')
    .replace(/(?:做|煮|蒸|炖|搭配|生成|来一份|做一顿|煮一顿|煮顿|做顿|自制|懒人|极简)?(?:食谱|加餐|饭|一顿|顿|做法|猫饭|狗饭|水煮|餐)/g, ' ')
    .replace(/(?:顺便|然后|并且|另外|怎么|可以|吗|呢|吧|呀|哦|谢谢|请问|帮我|给我|猫咪?|狗狗?|配|[？?！!。])/g, ' ')
    .trim();

  const items = cleaned
    .split(/[:：、,，+＋和跟与及\s]+/)
    .map((s) => s.replace(/^[有是给用放加点些个只块根颗剩想]+/, '').trim())
    .filter((s) => s.length >= 1 && s.length <= 16 && !/^(我|家|里|小|它|吃|能|想|要|这|那|一顿|什么|帮我|给我|猫|狗|的|肉|菜|点肉|剩肉|剩菜|自制|明天|带|去|露营|烧烤|顺便|份|便携|过年|火锅|摆了|无盐)$/.test(s));

  return Array.from(new Set(items)).slice(0, 15);
}

function resolveActivePet(userId, petId, explicitSpecies, explicitBreed = null) {
  let pet = null;
  if (petId) {
    const candidate = store.getPet(petId);
    if (candidate && (candidate.user_id || 'default_user') === userId) {
      pet = candidate;
    }
  }
  if (!pet) {
    const list = store.listPets(userId);
    pet = (explicitSpecies && list.find((p) => p.species === explicitSpecies)) || list[0] || null;
  }
  if (!pet) {
    return {
      pet_id: null,
      species: explicitSpecies === 'dog' ? 'dog' : 'cat',
      breed: explicitBreed || (explicitSpecies === 'dog' ? '狗狗（未建档）' : '猫咪（未建档）'),
      life_stage: 'adult',
      body_condition: '标准',
      weight_kg: null,
      allergens: [],
      health_tags: [],
      _unregistered: true,
    };
  }
  if (explicitSpecies && (explicitSpecies === 'cat' || explicitSpecies === 'dog') && pet.species !== explicitSpecies) {
    return {
      ...pet,
      species: explicitSpecies,
      breed: explicitBreed || (explicitSpecies === 'dog' ? '狗狗' : '猫咪'),
      memory_summary: explicitSpecies === 'dog' ? '狗狗（临时切换物种）' : '猫咪（临时切换物种）',
    };
  }
  return pet;
}

async function persistMemoryUpdate(userId, petProfile, mem) {
  if (!mem) return { updated: false, pet: petProfile };
  const addAllergens = Array.isArray(mem.add_allergens) ? mem.add_allergens : [];
  const addHealthTags = Array.isArray(mem.add_health_tags) ? mem.add_health_tags : [];
  const prefNote = mem.preference_note || null;
  const addIncident = mem.add_incident && mem.add_incident.hazard ? mem.add_incident : null;
  if (!addAllergens.length && !addHealthTags.length && !prefNote && !addIncident && !mem.weight_kg && !mem.species && !mem.breed) {
    return { updated: false, pet: petProfile };
  }

  return store.withWriteLock((db) => {
    const desiredSpecies = mem.species && ['cat', 'dog'].includes(mem.species) ? mem.species : null;
    let target = petProfile?.pet_id ? db.pets[petProfile.pet_id] : null;
    if (target && (target.user_id || 'default_user') !== userId) {
      return { updated: false, pet: petProfile };
    }
    if (target && desiredSpecies && target.species !== desiredSpecies) {
      target = Object.values(db.pets).find((p) => (p.user_id || 'default_user') === userId && p.species === desiredSpecies) || null;
    }
    if (!target) {
      const sp = desiredSpecies || (petProfile?.species === 'dog' ? 'dog' : 'cat');
      target = {
        pet_id: `pet_${crypto.randomBytes(4).toString('hex')}`,
        user_id: userId,
        name: sp === 'dog' ? '毛孩子(汪)' : '毛孩子(喵)',
        species: sp,
        breed: mem.breed || (sp === 'dog' ? '狗狗' : '猫咪'),
        life_stage: mem.life_stage || 'adult',
        body_condition: '标准',
        source: 'agent_memory',
        weight_kg: mem.weight_kg || null,
        allergens: [],
        health_tags: [],
        preference_note: null,
      };
    }

    const prevAllergens = new Set(target.allergens || []);
    const prevTags = new Set(target.health_tags || []);
    let changed = !db.pets[target.pet_id];

    if (mem.species && ['cat', 'dog'].includes(mem.species) && target.species !== mem.species) {
      target.species = mem.species;
      changed = true;
    }
    if (mem.breed && target.breed !== mem.breed) {
      target.breed = String(mem.breed).slice(0, 24);
      changed = true;
    }
    if (typeof mem.weight_kg === 'number' && mem.weight_kg > 0.2 && mem.weight_kg <= 120 && target.weight_kg !== mem.weight_kg) {
      target.weight_kg = mem.weight_kg;
      changed = true;
    }
    if (mem.life_stage && ['kitten_puppy', 'adult', 'senior'].includes(mem.life_stage) && target.life_stage !== mem.life_stage) {
      target.life_stage = mem.life_stage;
      changed = true;
    }
    for (const a of addAllergens) {
      const clean = String(a || '').trim().slice(0, 16);
      if (clean && !prevAllergens.has(clean)) {
        prevAllergens.add(clean);
        changed = true;
      }
    }
    for (const t of addHealthTags) {
      const clean = String(t || '').trim();
      if (clean && ALLOWED_HEALTH_TAGS.includes(clean) && !prevTags.has(clean)) {
        prevTags.add(clean);
        changed = true;
      }
    }
    if (prefNote && target.preference_note !== prefNote) {
      target.preference_note = String(prefNote).slice(0, 30);
      changed = true;
    }
    if (addIncident) {
      const cleanHazard = String(addIncident.hazard).trim().slice(0, 20);
      const prevInc = Array.isArray(target.recent_incidents) ? target.recent_incidents : [];
      if (cleanHazard && !prevInc.some((x) => x.hazard === cleanHazard)) {
        target.recent_incidents = [
          { hazard: cleanHazard, at: addIncident.at || new Date().toISOString().slice(0, 10) },
          ...prevInc,
        ].slice(0, 5);
        changed = true;
      }
    }

    if (changed) {
      target.allergens = Array.from(prevAllergens);
      target.health_tags = Array.from(prevTags);
      target.updated_at = new Date().toISOString();
      target.memory_summary = profileRouter.buildMemorySummary(target);
      db.pets[target.pet_id] = target;
    }
    return { updated: changed, pet: target };
  });
}

function buildAlipayEcosystemCard({ cardKind, petProfile, hazardSummary, ingestionTime }) {
  const sp = petProfile?.species === 'dog' ? '狗狗' : '猫咪';
  if (cardKind === 'vet_emergency_triage') {
    return {
      type: 'alipay_hitl_card',
      card_kind: 'vet_emergency_triage',
      requires_user_confirmation: true,
      free_service: true,
      title: '24小时宠物急诊交接单',
      badge: '本人确认后生成',
      summary: `已按${sp}当前情况整理好送医交接要点。点击确认后，会生成可直接发给值班兽医的完整说明；全程免费，不触发任何扣费。`,
      checklist: [
        '先收走剩余食物与包装，防止二次舔食',
        '拍下配料表或呕吐物，留给接诊医生判断剂量',
        '切勿自行灌盐水、灌肥皂水或盲目催吐',
      ],
      payload: {
        species: sp,
        breed: petProfile?.breed || '未填写品种',
        weight_kg: petProfile?.weight_kg || '待补充',
        hazard: hazardSummary || '疑似高危毒物或异物误食',
        ingestion_time: ingestionTime || '待补充',
        first_aid_redline: '切勿盲目自行催吐，保留包装与呕吐物照片',
      },
      confirm_label: '确认生成急诊交接单',
      cancel_label: '暂不生成',
    };
  }

  return {
    type: 'alipay_hitl_card',
    card_kind: 'alipay_profile_sync',
    coming_soon: true,
    requires_user_confirmation: true,
    free_service: true,
    title: '同步喂养档案到支付宝小程序（开发中）',
    badge: '开发中 · 预览',
    summary: '支付宝小程序端档案授权同步正在接入开发中（暂未实连支付宝开放平台）。现在可直接用上方「注册/登录」免费云端永久保存档案并跨设备同步。',
    payload: {
      pet_id: petProfile?.pet_id || '待创建',
      species: sp,
      breed: petProfile?.breed || '默认档案',
      weight_kg: petProfile?.weight_kg || '待建档补充',
      allergens: petProfile?.allergens || [],
      health_tags: petProfile?.health_tags || [],
    },
    confirm_label: '支付宝小程序接入中 · 敬请期待',
    cancel_label: '先用账号云端保存 ›',
  };
}

/**
 * 执行具体领域工具（供 Qwen Tool Calling 与离线确定性路由器共享）
 */
async function executeTool(toolName, rawArgs, ctx) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const t0 = Date.now();
  const labelMap = {
    analyze_pet_food: '核对 1,215 条猫狗大知识库与体质档案',
    search_knowledge_base: '检索 1,215 条猫狗大知识库与个体体质',
    generate_wsava_recipe: '逐项排查高危食材并按体重算克重',
    manage_pet_profile: '读取或更新毛孩子喂养档案',
    lookup_barcode_product: '查询 Open Pet Food Facts 条码与配料',
    recommend_safe_alternatives: '按体质与忌口主动筛安全替代粮',
    request_clarification: '整理待补充的关键信息',
    prepare_alipay_ecosystem_card: '整理需本人确认的服务单',
  };

  const stepStart = {
    id: `step_${ctx.steps.length + 1}`,
    tool: toolName,
    label: labelMap[toolName] || `调用工具 ${toolName}…`,
    status: 'running',
  };
  ctx.emit({ type: 'thought_step', step: stepStart });

  try {
    let toolOutput;
    let summary = '完成';

    if (toolName === 'search_knowledge_base') {
      const q = String(args.query || ctx.message || '').trim();
      const sp = args.species || ctx.petProfile?.species || 'cat';
      const kbRes = searchKnowledgeBase({
        q,
        species: sp,
        limit: Math.min(8, Math.max(1, Number(args.limit) || 5)),
        petProfile: ctx.petProfile,
      });
      toolOutput = {
        query: q,
        species: sp,
        total_matched: kbRes.total_matched,
        items: kbRes.items,
      };
      summary = kbRes.total_matched > 0
        ? `大知识库命中 ${kbRes.total_matched} 条（首条：${kbRes.items[0].name} · ${kbRes.items[0].level}）`
        : `大知识库暂未直接收录「${q}」，将结合临床营养原则排查`;
    } else if (toolName === 'lookup_barcode_product') {
      const code = String(args.barcode || ctx.barcode || '').trim();
      const offRes = await lookupBarcode(code);
      toolOutput = offRes;
      summary = offRes.found
        ? `命中条码「${offRes.product_name}」（${offRes.cache_hit ? '本地缓存' : '云端开源库'}）`
        : `未收录条码 ${code}，可改拍背面配料表`;
    } else if (toolName === 'manage_pet_profile') {
      if (args.action === 'get') {
        const list = store.listPets(ctx.userId);
        toolOutput = { pets: list, active_pet: ctx.petProfile };
        summary = `已读取 ${list.length} 份毛孩子档案`;
      } else {
        const saved = await persistMemoryUpdate(ctx.userId, ctx.petProfile, {
          species: args.species,
          breed: args.breed,
          weight_kg: args.weight_kg,
          life_stage: args.life_stage,
          add_allergens: args.add_allergens,
          add_health_tags: args.add_health_tags,
        });
        ctx.petProfile = saved.pet;
        if (saved.updated) {
          ctx.memoryUpdated = true;
          ctx.emit({ type: 'memory_update', pet: saved.pet });
        }
        toolOutput = { updated: saved.updated, pet: saved.pet };
        summary = saved.updated
          ? `已写入档案记忆：${saved.pet.memory_summary || saved.pet.breed}`
          : '宠物档案已是最新状态';
      }
    } else if (toolName === 'analyze_pet_food') {
      let combinedText = String(args.text || ctx.message || '').trim();
      let sourceChannel = 'text';
      let productInfo = null;
      const barcode = args.barcode || ctx.barcode;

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

      if (ctx.ocrText) {
        sourceChannel = 'qwen_vl_ocr';
        combinedText = `${combinedText} ${ctx.ocrText}`.trim();
      }

      const activePet = args.species
        ? resolveActivePet(ctx.userId, ctx.petProfile?.pet_id, args.species)
        : ctx.petProfile;

      // 1. 不可降级的 90 条核心毒理规则硬拦截
      const ruleResult = evaluateRules(combinedText, activePet);
      // 2. 融合 1,125 条扩展大知识库（日常中式食物 + 人药 + 1,005 种 ASPCA 植物）+ 个体体质二次排查
      const kbHits = findExtendedHitsInText(combinedText, {
        species: ruleResult.species,
        petProfile: activePet,
      });
      const existingKeywords = new Set(
        ruleResult.rule_hits.flatMap((h) => h.matched_keywords || []).map((k) => String(k).toLowerCase())
      );
      const levelWeight = { GREEN: 0, YELLOW: 1, RED: 2 };
      for (const kh of kbHits) {
        const termLow = String(kh.matched_term || kh.name || '').toLowerCase();
        if (existingKeywords.has(termLow)) continue;
        // 仅当扩展库命中红/黄灯或触发个体体质二次预警时，并入 rule_hits 并升级判定
        if (kh.level === 'RED' || kh.level === 'YELLOW' || (kh.personal_alerts && kh.personal_alerts.length > 0)) {
          ruleResult.rule_hits.push({
            id: kh.id,
            level: kh.level,
            category: kh.category,
            matched_keywords: [kh.matched_term || kh.zh_name || kh.name],
            ingredient_position: null,
            reason: (kh.personal_alerts && kh.personal_alerts[0]) || kh.reason,
            action: kh.action,
            source: kh.source,
            source_url: kh.source_url || '',
          });
          if (levelWeight[kh.level] > levelWeight[ruleResult.locked_level]) {
            ruleResult.locked_level = kh.level;
          }
          if (kh.level === 'RED') {
            ruleResult.hard_locked = true;
            if (!ruleResult.emergency_tip && ruleResult.is_emergency_ingestion) {
              ruleResult.emergency_tip =
                '切勿盲目自行催吐，请立即记录误食时间、估算分量并保留包装/植物照片，尽快联系附近 24 小时宠物医院。';
            }
          }
        }
      }

      const verdict = await generateFoodVerdict({
        foodText: combinedText,
        petProfile: activePet,
        ruleResult,
        kbEvidence: kbHits,
      });

      if (verdict.memory_update) {
        const saved = await persistMemoryUpdate(ctx.userId, activePet, verdict.memory_update);
        if (saved.updated) {
          ctx.petProfile = saved.pet;
          ctx.memoryUpdated = true;
          ctx.emit({ type: 'memory_update', pet: saved.pet });
        }
      }

      // 跨场景涌现记忆：红灯紧急误食事件自动落库至宠物档案 recent_incidents，后续冰箱配餐与买粮 PK 自动前置联动提醒
      let recordedIncidentHazard = null;
      if (verdict.level === 'RED' && ruleResult.is_emergency_ingestion) {
        const hazardKw = ruleResult.rule_hits?.[0]?.matched_keywords?.[0] || null;
        if (hazardKw && hazardKw.length <= 16) {
          const incSaved = await persistMemoryUpdate(ctx.userId, ctx.petProfile || activePet, {
            species: ruleResult.species,
            add_incident: { hazard: hazardKw, at: new Date().toISOString().slice(0, 10) },
          });
          if (incSaved.pet) {
            ctx.petProfile = incSaved.pet;
            recordedIncidentHazard = hazardKw;
            if (incSaved.updated) ctx.emit({ type: 'memory_update', pet: incSaved.pet });
          }
        }
      }

      const voiceSummary30s = buildFoodVoiceSummary(verdict, ruleResult, activePet);
      const cardData = {
        type: 'verdict_card',
        level: verdict.level,
        headline: verdict.headline,
        reasons: verdict.reasons,
        feeding_tip: verdict.feeding_tip,
        emergency_tip: ruleResult.emergency_tip,
        disclaimer: ruleResult.disclaimer,
        route: ruleResult.route,
        hard_locked: ruleResult.hard_locked,
        is_emergency_ingestion: ruleResult.is_emergency_ingestion,
        rule_hits: ruleResult.rule_hits,
        kb_evidence: kbHits.slice(0, 3),
        negated_mentions: ruleResult.negated_mentions,
        source_channel: sourceChannel,
        product_info: productInfo,
        pet_context: {
          pet_id: ctx.petProfile?.pet_id || null,
          species: ruleResult.species,
          memory_updated: ctx.memoryUpdated,
          incident_recorded: recordedIncidentHazard,
        },
        generation_mode: verdict.generation_mode,
        voice_summary_30s: voiceSummary30s,
      };

      ctx.cards.push(cardData);
      if (cardData.hard_locked) {
        ctx.hardLockedRed = true;
        ctx.redCard = cardData;
      }
      ctx.voiceCandidates.push(voiceSummary30s);
      ctx.emit({ type: 'card', card: cardData });

      await store.appendHistory({
        type: 'food_analyze',
        user_id: ctx.userId,
        pet_id: ctx.petProfile?.pet_id || null,
        level: cardData.level,
        headline: cardData.headline,
        input_preview: combinedText.slice(0, 80),
      });

      toolOutput = cardData;
      summary = `${cardData.level === 'RED' ? '红灯硬拦截' : cardData.level === 'YELLOW' ? '黄灯警惕' : '绿灯通过'} · ${cardData.headline}（命中 ${ruleResult.rule_hits.length} 条规则 / 知识库 ${kbHits.length} 条）`;
    } else if (toolName === 'generate_wsava_recipe') {
      const list = Array.isArray(args.ingredients)
        ? args.ingredients.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 15)
        : extractIngredientsFromRecipeText(String(args.ingredients || ctx.message || ''));

      const recipePet = {
        ...ctx.petProfile,
        ...(args.species ? { species: args.species } : {}),
        ...(typeof args.weight_kg === 'number' && args.weight_kg > 0.2 ? { weight_kg: args.weight_kg } : {}),
      };

      const safeIngredients = [];
      const cautionIngredients = [];
      const blockedIngredients = [];
      const blockedHits = [];

      for (const item of list) {
        const check = evaluateRules(item, recipePet);
        const isCommercial = check.rule_hits.some((h) => COMMERCIAL_FOOD_RULE_IDS.has(h.id));
        if (check.locked_level === 'RED' || isCommercial) {
          blockedIngredients.push({
            ingredient: item,
            reason: isCommercial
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

      let cardData;
      if (safeIngredients.length === 0 || nonLimitedSafe.length === 0) {
        cardData = {
          type: 'recipe_card',
          safe_check: 'BLOCKED',
          title: '食材均未通过安全排雷',
          safe_ingredients: safeIngredients,
          caution_ingredients: cautionIngredients,
          blocked_ingredients: blockedIngredients,
          steps: [],
          portion_guide:
            nonLimitedSafe.length === 0 && safeIngredients.length > 0
              ? '当前可用食材仅含需严控占比（≤5%）的内脏/辅助食材，不可单独做成一餐；请搭配鸡胸肉、鸭胸肉或三文鱼等基础肉源。'
              : '所选食材均命中猫狗禁忌、商业成品粮或个体过敏原，请更换为纯鸡胸肉、鸭胸肉、南瓜或熟蛋黄等安全食材。',
          disclaimer: DISCLAIMER,
        };
      } else {
        const recipe = await generateQuickRecipe({
          petProfile: recipePet,
          safeIngredients,
          cautionIngredients,
          blockedHits,
        });
        const recentIncList = Array.isArray(recipePet.recent_incidents) ? recipePet.recent_incidents : [];
        const guardParts = [];
        if (recentIncList.length > 0) {
          guardParts.push(`曾误食「${recentIncList.slice(0, 2).map((x) => x.hazard).join('、')}」`);
        }
        if ((recipePet.allergens || []).length > 0) {
          guardParts.push(`忌口「${recipePet.allergens.slice(0, 3).join('、')}」`);
        }
        const crossScenarioGuard = guardParts.length > 0
          ? `已联动跨场景记忆（${guardParts.join(' · ')}）：前置排雷并按温和清淡克重配比`
          : null;
        cardData = {
          type: 'recipe_card',
          safe_check: blockedIngredients.length > 0 ? 'PARTIAL_BLOCKED' : 'SAFE',
          title: recipe.title,
          safe_ingredients: safeIngredients,
          caution_ingredients: cautionIngredients,
          blocked_ingredients: blockedIngredients,
          cross_scenario_guard: crossScenarioGuard,
          steps: recipe.steps,
          portion_guide: recipe.portion_guide,
          nutrition_plan: recipe.nutrition_plan,
          generation_mode: recipe.generation_mode,
          disclaimer: DISCLAIMER,
        };
      }

      cardData.voice_summary_30s = buildRecipeVoiceSummary(cardData, recipePet);
      ctx.cards.push(cardData);
      ctx.voiceCandidates.push(cardData.voice_summary_30s);
      ctx.emit({ type: 'card', card: cardData });

      toolOutput = cardData;
      summary =
        cardData.safe_check === 'BLOCKED'
          ? `全部拦截 ${blockedIngredients.length} 项高危食材`
          : `安全排雷通过（剔除 ${blockedIngredients.length} 项，加餐 ${cardData.nutrition_plan?.treat_grams_range?.join('-')}g）`;
    } else if (toolName === 'request_clarification') {
      const clar = {
        question: String(args.question || '请补充一下毛孩子的物种与大概体重，方便我给更精准的建议。'),
        missing_slots: Array.isArray(args.missing_slots) ? args.missing_slots : [],
        quick_options: Array.isArray(args.quick_options) ? args.quick_options.slice(0, 6) : [],
      };
      ctx.clarification = clar;
      ctx.emit({ type: 'clarification', clarification: clar });
      toolOutput = clar;
      summary = `已生成聚焦追问（${clar.quick_options.length} 个快捷选项）`;
    } else if (toolName === 'recommend_safe_alternatives') {
      const pet = ctx.petProfile || { species: 'cat', allergens: [], health_tags: [] };
      const sp = pet.species === 'dog' ? 'dog' : 'cat';
      const tags = Array.isArray(pet.health_tags) ? pet.health_tags : [];
      const allergens = Array.isArray(pet.allergens) ? pet.allergens : [];
      const nutrition = calculateNutritionPlan(pet);
      const estMin = Math.max(20, Math.round((nutrition.der_kcal / 4.0) * 0.92));
      const estMax = Math.max(estMin + 8, Math.round((nutrition.der_kcal / 3.6) * 1.05));
      const needsGentle =
        tags.includes('易软便') || tags.includes('玻璃胃') || tags.includes('胰腺炎') || pet.life_stage === 'kitten_puppy' || pet.life_stage === 'senior';
      const trnDays = needsGentle ? 10 : 7;

      const candidates = brandFoods
        .filter((b) => Array.isArray(b.species) && b.species.includes(sp) && !/零食|小鱼干/.test(b.category || ''))
        .map((b) => {
          const ev = evaluateRules(`配料表：${b.ingredients_text || ''}`, pet);
          const gentleBonus =
            needsGentle && /益生菌|兔肉|单一|烘焙|南瓜/.test(`${b.name} ${b.ingredients_text} ${b.highlights || ''}`) ? 12 : 0;
          const score = (ev.locked_level === 'GREEN' ? 92 : ev.locked_level === 'YELLOW' ? 68 : 0) + gentleBonus;
          return { ...b, eval_level: ev.locked_level, rank_score: score };
        })
        .filter((b) => b.eval_level === 'GREEN')
        .sort((x, y) => y.rank_score - x.rank_score)
        .slice(0, 2);

      const card = {
        type: 'proactive_care_card',
        badge: '主动照护串联',
        title: `已按「${pet.breed || (sp === 'dog' ? '狗狗' : '猫咪')}」忌口与体质筛出安全替代方案`,
        summary: `已自动排除含${allergens.length ? '「' + allergens.join('、') + '」及同源油脂' : '高危成分'}的配方，优先保留护肠胃低敏主粮；支持一键开启 ${trnDays} 天换粮打卡或导出家庭防乱喂冰箱贴。`,
        pet_snapshot: {
          breed: pet.breed || (sp === 'dog' ? '狗狗' : '猫咪'),
          weight_kg: nutrition.weight_kg,
          allergens,
          health_tags: tags,
          daily_grams: `${estMin}–${estMax}g/日`,
          transition_days: trnDays,
        },
        alternatives: candidates.map((c) => ({
          id: c.id,
          name: c.name,
          origin: c.origin,
          protein_pct: c.protein_pct,
          price_per_kg: c.price_per_kg,
          highlights: c.highlights || '未检出当前宠物忌口与高危项',
        })),
      };
      ctx.cards.push(card);
      ctx.emit({ type: 'card', card });
      toolOutput = card;
      summary = `已自动剔除忌口成分，筛出 ${candidates.length} 款安全替代主粮（配 ${trnDays} 天换粮计划）`;
    } else if (toolName === 'prepare_alipay_ecosystem_card') {
      const card = buildAlipayEcosystemCard({
        cardKind: args.card_kind === 'alipay_profile_sync' ? 'alipay_profile_sync' : 'vet_emergency_triage',
        petProfile: ctx.petProfile,
        hazardSummary: args.hazard_summary,
        ingestionTime: args.ingestion_time,
      });
      ctx.cards.push(card);
      ctx.emit({ type: 'card', card });
      toolOutput = card;
      summary =
        card.card_kind === 'vet_emergency_triage'
          ? '已准备 24h 宠物急诊交接单人工确认卡'
          : '已展示支付宝小程序同步（开发中预览卡）';
    } else {
      throw new Error(`未知工具: ${toolName}`);
    }

    const stepDone = {
      ...stepStart,
      status: 'done',
      durationMs: Date.now() - t0,
      summary,
    };
    ctx.steps.push(stepDone);
    ctx.emit({ type: 'thought_step', step: stepDone });
    return toolOutput;
  } catch (err) {
    const stepErr = {
      ...stepStart,
      status: 'error',
      durationMs: Date.now() - t0,
      summary: err.message || '工具执行异常',
    };
    ctx.steps.push(stepErr);
    ctx.emit({ type: 'thought_step', step: stepErr });
    return { error: err.message || '工具执行异常' };
  }
}

async function callQwenWithTools(messages) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 14000);
  try {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.dashscope.apiKey}`,
    };
    if (config.dashscope.baseUrl.includes('opencode.ai')) {
      headers['x-opencode-session'] = crypto.randomUUID();
    }
    const res = await fetch(`${config.dashscope.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.dashscope.textModel,
        messages,
        tools: AGENT_TOOLS_SPEC,
        tool_choice: 'auto',
        temperature: 0.15,
        max_tokens: 700,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`DashScope ${res.status}`);
    }
    const data = await res.json();
    return data?.choices?.[0]?.message || null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * 零 Key / 离线确定性多意图规划器：
 * 保证无 API Key 时同样支持真流式 Tool Trace、多工具协同与缺参主动追问
 */
async function runOfflineIntentPlanner(ctx) {
  const msg = ctx.message;
  const inferredSpecies = extractSpeciesFromText(msg);
  const inferredBreed = extractBreedFromText(msg);
  const inferredWeight = extractWeightFromText(msg);
  const inferredBarcode = ctx.barcode || extractBarcodeFromText(msg);
  const emCtx = detectEmergencyContext(msg);

  // 1. 显式档案/记忆更新检测
  const allergenMatch = msg.match(/对([\u4e00-\u9fa5]{1,6}?)过敏|吃([\u4e00-\u9fa5]{1,6}?)(?:会|就|易|总是)?(?:拉软便|拉稀|软便|过敏|呕吐|吐)/);
  const detectedTags = ALLOWED_HEALTH_TAGS.filter((t) => msg.includes(t));
  if (/拉软便|总软便|容易软便/.test(msg) && !detectedTags.includes('易软便')) {
    detectedTags.push('易软便');
  }
  const wantsProfileUpdate =
    Boolean(allergenMatch) ||
    Boolean(inferredWeight && /公斤|kg|斤|体重|建档|记住/.test(msg)) ||
    /建档|记住|档案.*(?:改|更新|记录)/.test(msg);

  if (wantsProfileUpdate) {
    const addAllergens = allergenMatch ? [(allergenMatch[1] || allergenMatch[2]).trim()].filter(Boolean) : [];
    await executeTool(
      'manage_pet_profile',
      {
        action: 'upsert',
        ...(inferredSpecies ? { species: inferredSpecies } : {}),
        ...(inferredBreed ? { breed: inferredBreed } : {}),
        ...(inferredWeight ? { weight_kg: inferredWeight } : {}),
        ...(addAllergens.length ? { add_allergens: addAllergens } : {}),
        ...(detectedTags.length ? { add_health_tags: detectedTags } : {}),
      },
      ctx
    );
  }

  // 2. 支付宝小程序档案同步意图 / 主动安全替代粮推荐意图
  const wantsAlipaySync = /支付宝|小程序.*同步|同步.*档案/.test(msg);
  const wantsSafeAlternative = /替代|换什么粮|换哪款|推荐.*粮|安全替代/.test(msg);

  // 3. 冰箱食谱意图
  const wantsRecipe = /冰箱|食谱|自制|水煮|清蒸|煮一顿|煮顿|做饭|猫饭|狗饭|加餐/.test(msg);
  // 4. 食品/配料/居家植物/误食分析意图（纯冰箱做饭请求由食谱引擎内部逐项排雷，避免重复叠卡片）
  // 防止“帮我查查这款猫粮安不安全”等无配料表/无条码/无品牌泛问产生假绿灯：缺信息时必须先主动追问
  const hasIngredientDetail = /[：:、,，]/.test(msg) || brandFoods.some((b) => msg.includes(b.brand));
  const isVagueFoodQuery =
    !ctx.ocrText &&
    !inferredBarcode &&
    !emCtx.isEmergency &&
    !hasIngredientDetail &&
    /(?:这款|这袋|这个|某款|一款|一袋).*(?:猫粮|狗粮|罐头|零食|主食)/.test(msg) &&
    !/鲜|鸡|鸭|牛|鱼|肉|米|麦|豆|胶|盐|糖|油|粉|奶|蛋/.test(msg);

  if (isVagueFoodQuery) {
    await executeTool(
      'request_clarification',
      {
        question: '还没看到这款宠粮的具体配料表或条码哦！请直接粘贴配料文字、点左下角拍包装背面，或输条码我立刻帮你逐项排雷：',
        missing_slots: ['ingredients_or_barcode'],
        quick_options: [
          { label: '试查经典成猫粮配料', reply_text: '帮看下这款成猫粮配料：鲜鸡肉、鸡肉粉、大黄鱼、啤酒酵母粉、三文鱼油、牛磺酸、葡萄糖胺、无乳糖羊奶粉' },
          { label: '按条码查皇家进口粮', reply_text: '帮我按条码 3182550702157 查这款宠粮配料表安不安全' },
        ],
      },
      ctx
    );
    return '请把包装背面的配料表文字贴给我，或者点下方拍照/输条码，绝不凭空给安全结论。';
  }

  const explicitAnalyzeCue = /能吃吗|能不能吃|配料|成分|猫粮|狗粮|罐头|零食|有毒|啃了|排查/.test(msg);
  // 开放域复合生活场景自主规划（如「带狗露营烧烤 + 做便携加餐」「过年吃火锅有年宵百合 + 煮无盐加餐」同轮串联风险拦截 + WSAVA 配餐）
  const isOpenDomainCompound =
    wantsRecipe &&
    /露营|烧烤|火锅|过年|聚餐|野餐|春节|团圆饭|年宵/.test(msg) &&
    /百合|葡萄|青提|洋葱|大蒜|巧克力|木糖醇|骨头|烤串|酒精/.test(msg);
  const hasExtendedKbMention = (!wantsRecipe || isOpenDomainCompound) && findExtendedHitsInText(msg, { species: inferredSpecies || ctx.petProfile?.species || 'cat' }).length > 0;
  const wantsAnalyze =
    Boolean(ctx.ocrText) ||
    Boolean(inferredBarcode) ||
    emCtx.isEmergency ||
    explicitAnalyzeCue ||
    isOpenDomainCompound ||
    hasExtendedKbMention ||
    (!wantsRecipe && /酸奶|巧克力|木糖醇|葡萄|青提|洋葱|大蒜|骨头|药片|卡拉胶|牛油果|冻干|三文鱼|鸡肉/.test(msg));

  // 纯模糊提问且缺少宠物物种/具体食物 → 主动追问
  if (!wantsAnalyze && !wantsRecipe && !wantsProfileUpdate && !wantsAlipaySync) {
    await executeTool(
      'request_clarification',
      {
        question: '直接说食物名称、拍背面配料表，或者报一下冰箱里剩的食材；也可以先点下面常见情况试一下：',
        missing_slots: ['food_or_ingredients', 'species', 'weight_kg'],
        quick_options: [
          { label: '狗舔了含木糖醇酸奶', reply_text: '我家柯基刚偷舔了两口0蔗糖酸奶，配料表写着木糖醇，现在怎么办？' },
          { label: '看一款成猫粮配料表', reply_text: '帮看下这款成猫粮配料：鲜鸡肉、鸡肉粉、大黄鱼、啤酒酵母粉、三文鱼油、牛磺酸、葡萄糖胺、无乳糖羊奶粉' },
          { label: '冰箱剩菜煮顿加餐', reply_text: '冰箱里剩鸭胸肉、南瓜、蛋黄，还有半个洋葱，给 4.2kg 易软便英短煮顿加餐' },
          { label: '同步档案到支付宝', reply_text: '把我当前毛孩子的档案同步到支付宝小程序' },
        ],
      },
      ctx
    );
    return '告诉我你想查什么食物，或者直接点下面的常见场景。';
  }

  if (wantsAnalyze) {
    const analyzeOut = await executeTool(
      'analyze_pet_food',
      {
        text: msg || ctx.ocrText || '请分析图片中的食品配料',
        ...(inferredBarcode ? { barcode: inferredBarcode } : {}),
        ...(inferredSpecies ? { species: inferredSpecies } : {}),
      },
      ctx
    );

    // 过敏原红灯拦截或显式求替代粮时：主动触发安全替代粮筛选与换粮照护串联（真正的主动式多工具涌现！）
    const hitAllergenRed = analyzeOut && analyzeOut.level === 'RED' && (analyzeOut.rule_hits || []).some((h) => h.id === 'ALLERGEN_MATCH');
    if ((hitAllergenRed || wantsSafeAlternative) && !(analyzeOut && analyzeOut.is_emergency_ingestion)) {
      await executeTool(
        'recommend_safe_alternatives',
        { avoid_reason: (ctx.petProfile?.allergens || []).join('、') || '避开高危或敏感成分' },
        ctx
      );
    }

    // 红灯紧急误食：自动生成 24h 合作宠医人工确认卡 + 缺误食时间/体重时礼貌追问
    if (analyzeOut && analyzeOut.level === 'RED' && (analyzeOut.is_emergency_ingestion || emCtx.isEmergency)) {
      const hasTime = /\d+\s*(?:分钟|小时|刻钟)|刚才|刚刚|半小时/.test(msg);
      const timeMatch = msg.match(/(?:大约|大概)?\s*(?:\d+\s*(?:分钟|小时)前?|刚才|刚刚|半小时内?)/);
      await executeTool(
        'prepare_alipay_ecosystem_card',
        {
          card_kind: 'vet_emergency_triage',
          hazard_summary: analyzeOut.rule_hits?.[0]?.matched_keywords?.[0] || analyzeOut.headline,
          ingestion_time: timeMatch ? timeMatch[0].trim() : '待补充',
        },
        ctx
      );

      if (!inferredWeight || !hasTime) {
        const missing = [];
        if (!ctx.petProfile?.weight_kg && !inferredWeight) missing.push('weight_kg');
        if (!hasTime) missing.push('ingestion_time');
        if (missing.length > 0) {
          await executeTool(
            'request_clarification',
            {
              question: '补一下大概体重和吃下去的时间，我立刻更新到急诊交接单（先别催吐）：',
              missing_slots: missing,
              quick_options: [
                { label: '10 分钟内 · 约 4kg', reply_text: '大约 10 分钟前吃的，体重 4kg' },
                { label: '30 分钟内 · 约 10kg', reply_text: '大约 30 分钟前吃的，体重 10kg' },
                { label: '超过 1 小时 · 已呕吐', reply_text: '已经超过 1 小时，刚才有点呕吐发抖' },
              ],
            },
            ctx
          );
        }
      }
    } else if (!inferredSpecies && ctx.petProfile?._unregistered) {
      await executeTool(
        'request_clarification',
        {
          question: '当前暂按猫咪标准核对；猫狗禁忌差别很大（比如木糖醇对狗致命），你家是猫还是狗？',
          missing_slots: ['species'],
          quick_options: [
            { label: '我家是猫咪（约 4kg）', reply_text: `我家是 4kg 猫咪，再帮我核对一下：${msg.slice(0, 40)}` },
            { label: '我家是狗狗（约 8kg）', reply_text: `我家是 8kg 狗狗，再帮我核对一下：${msg.slice(0, 40)}` },
          ],
        },
        ctx
      );
    }
  }

  if (wantsRecipe) {
    const ings = extractIngredientsFromRecipeText(msg);
    if (ings.length === 0) {
      await executeTool(
        'request_clarification',
        {
          question: '告诉我冰箱里现在有哪些食材，我先排雷再按体重算好克重：',
          missing_slots: ['ingredients'],
          quick_options: [
            { label: '鸭胸肉 + 南瓜 + 蛋黄 + 洋葱', reply_text: '冰箱里剩鸭胸肉、南瓜、蛋黄，还有半个洋葱，给 4.2kg 易软便英短煮顿加餐' },
            { label: '鸡胸肉 + 西兰花 + 胡萝卜', reply_text: '冰箱里有鸡胸肉、西兰花和胡萝卜，按体重算一下加餐克重' },
          ],
        },
        ctx
      );
    } else {
      await executeTool(
        'generate_wsava_recipe',
        {
          ingredients: ings,
          ...(inferredSpecies ? { species: inferredSpecies } : {}),
          ...(inferredWeight ? { weight_kg: inferredWeight } : {}),
        },
        ctx
      );
      if (!ctx.petProfile?.weight_kg && !inferredWeight) {
        await executeTool(
          'request_clarification',
          {
            question: '先按常见体重算了克重；可以直接拖卡片里的体重滑块，或者点下面把真实体重存进档案：',
            missing_slots: ['weight_kg'],
            quick_options: [
              { label: '体重 3.5kg', reply_text: '我家毛孩子体重 3.5kg，帮我记住并按这个算' },
              { label: '体重 5kg', reply_text: '我家毛孩子体重 5kg，帮我记住并按这个算' },
              { label: '体重 12kg', reply_text: '我家毛孩子体重 12kg，帮我记住并按这个算' },
            ],
          },
          ctx
        );
      }
    }
  }

  if (wantsAlipaySync) {
    await executeTool('prepare_alipay_ecosystem_card', { card_kind: 'alipay_profile_sync' }, ctx);
  }

  // 汇总简明自然语言答复（不把卡片全文再重复一遍）
  const parts = [];
  for (const card of ctx.cards) {
    if (card.type === 'verdict_card') {
      if (card.level === 'RED') {
        parts.push(card.emergency_tip ? `${card.headline}。${card.emergency_tip}` : `${card.headline}，具体原因和避坑项看下面安检签。`);
      } else if (card.level === 'YELLOW') {
        parts.push(`${card.headline}，${card.feeding_tip || '注意控量并观察便便。'}`);
      } else {
        parts.push(`${card.headline}，配料核对与喂食建议已整理在下方。`);
      }
    } else if (card.type === 'recipe_card') {
      parts.push(
        card.safe_check === 'BLOCKED'
          ? card.portion_guide
          : `已排雷并算出加餐克重，可直接在下方拖动体重微调并勾选做饭步骤。`
      );
    } else if (card.type === 'proactive_care_card') {
      parts.push(`已结合档案为你筛出 ${card.alternatives?.length || 0} 款不含忌口成分的替代主粮，可直接一键开启 ${card.pet_snapshot?.transition_days || 7} 天换粮打卡或生成家庭忌口冰箱贴。`);
    } else if (card.type === 'alipay_hitl_card') {
      parts.push(
        card.card_kind === 'vet_emergency_triage'
          ? '急诊交接单已备好，核对信息后点下方确认即可一键复制给医生。'
          : '支付宝小程序同步功能正在开发中，当前可先注册账号把档案免费保存到云端。'
      );
    }
  }
  if (ctx.memoryUpdated && ctx.petProfile) {
    parts.push(`已记住档案更新：${ctx.petProfile.memory_summary || ctx.petProfile.breed}。`);
  }
  return parts.join('\n') || '核验已完成，请查看下方结果卡片。';
}

/**
 * 统一自主 Agent 对话编排入口
 */
async function runPetAgentChat({
  userId,
  message = '',
  history = [],
  petId = null,
  species = null,
  barcode = null,
  imageBase64 = null,
  forceOffline = false,
  onEvent = null,
}) {
  const emit = typeof onEvent === 'function' ? onEvent : () => {};
  const cleanMessage = String(message || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, 2000);
  const explicitSpecies = species || extractSpeciesFromText(cleanMessage);
  const explicitBreed = extractBreedFromText(cleanMessage);
  const petProfile = resolveActivePet(userId, petId, explicitSpecies, explicitBreed);

  const ctx = {
    userId,
    message: cleanMessage,
    barcode: barcode ? String(barcode).trim() : null,
    ocrText: '',
    petProfile,
    steps: [],
    cards: [],
    clarification: null,
    memoryUpdated: false,
    hardLockedRed: false,
    redCard: null,
    voiceCandidates: [],
    emit,
  };

  // 若用户上传图片，先走 Qwen-VL OCR（无 Key 时诚实降级并继续）
  if (imageBase64) {
    const t0 = Date.now();
    const ocrStep = { id: 'step_ocr', tool: 'qwen_vl_ocr', label: '正在识别图片中的配料表或餐桌食物…', status: 'running' };
    emit({ type: 'thought_step', step: ocrStep });
    const extracted = await extractIngredientsFromImage(imageBase64);
    if (extracted) {
      ctx.ocrText = extracted;
    }
    const ocrDone = {
      ...ocrStep,
      status: 'done',
      durationMs: Date.now() - t0,
      summary: extracted ? `已提取 ${extracted.length} 字图片配料内容` : '未配置视觉 Key 或图片偏模糊，将结合文字分析',
    };
    ctx.steps.push(ocrDone);
    emit({ type: 'thought_step', step: ocrDone });
  }

  let replyText = '';
  let runtimeMode = 'offline_deterministic_agent';

  // 若已配置 DASHSCOPE_API_KEY 且未强制离线，启用真实 Qwen Tool Calling 多步循环
  if (config.dashscope.apiKey && !forceOffline) {
    try {
      const systemMsg = {
        role: 'system',
        content: `你是猫狗食品安全与饮食排查助手“宠食照妖镜”，挂载了 1,215 条猫狗毒理/食材/ASPCA 植物大知识库与 Open Pet Food Facts 开源条码库。
当前宠物档案摘要：${petProfile.memory_summary || `${petProfile.species === 'dog' ? '狗狗' : '猫咪'}（未完整建档，体重=${petProfile.weight_kg || '未知'}）`}。
核心工作守则：
1. 你必须先调用 analyze_pet_food 或 search_knowledge_base 检索 1,215 条大知识库拿到客观依据，再**结合当前宠物档案（年龄、体重、过敏原与肾病/泌尿结石/胰腺炎/软便/肥胖体质）做二次个体化排查**，绝不可凭空编造配料结论或营养克重。
2. 安全红线：若 analyze_pet_food 返回 hard_locked=true 或 level=RED，最终答复必须明确禁止喂食且绝不可弱化风险；遇到误食毒物/异常症状必须置顶“切勿盲目自行催吐，记录误食时间与分量并立即联系附近24小时宠物医院”，并调用 prepare_alipay_ecosystem_card(card_kind="vet_emergency_triage")。
3. 缺参主动追问：若关键信息缺失（如物种/体重/误食时间），可调用 request_clarification 提供快捷选项（紧急误食必须先给红灯急救，再追问）。
4. 涉及支付宝生态卡片严禁自主扣款或模拟支付，必须走 Human-in-the-Loop 确认卡。
5. 最终总结保持简洁接地气（100字以内），引导用户看已生成的交互卡片。`,
      };

      const sanitizedHistory = (Array.isArray(history) ? history : [])
        .slice(-6)
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
        .map((h) => ({ role: h.role, content: h.content.slice(0, 400) }));

      const userPromptParts = [];
      if (cleanMessage) userPromptParts.push(cleanMessage);
      if (ctx.barcode) userPromptParts.push(`条码：${ctx.barcode}`);
      if (ctx.ocrText) userPromptParts.push(`图片识别文本：${ctx.ocrText}`);

      const loopMessages = [
        systemMsg,
        ...sanitizedHistory,
        { role: 'user', content: userPromptParts.join('\n') || '请帮我检查毛孩子的饮食安全' },
      ];

      let usedAnyTool = false;
      for (let round = 0; round < 5; round += 1) {
        const assistantMsg = await callQwenWithTools(loopMessages);
        if (!assistantMsg) break;

        if (Array.isArray(assistantMsg.tool_calls) && assistantMsg.tool_calls.length > 0) {
          usedAnyTool = true;
          loopMessages.push(assistantMsg);
          for (const tc of assistantMsg.tool_calls) {
            const fnName = tc.function?.name;
            let parsedArgs = {};
            try {
              parsedArgs = JSON.parse(tc.function?.arguments || '{}');
            } catch {
              parsedArgs = {};
            }
            const out = await executeTool(fnName, parsedArgs, ctx);
            loopMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: fnName,
              content: JSON.stringify(out).slice(0, 3000),
            });
          }
          continue;
        }

        replyText = String(assistantMsg.content || '').trim();
        break;
      }

      if (usedAnyTool) {
        runtimeMode = 'live_qwen_tool_calling';
      } else {
        // 若模型未调用任何工具且存在食品/误食/食谱意图，交回确定性规则路由器兜底确保安全不漏检
        replyText = await runOfflineIntentPlanner(ctx);
      }
    } catch (err) {
      console.warn('[petAgent] live tool-calling fallback to offline planner:', err.message);
      replyText = await runOfflineIntentPlanner(ctx);
    }
  } else {
    replyText = await runOfflineIntentPlanner(ctx);
  }

  // 红灯防弱化二次强护栏（绝对不可被大模型绕过）
  if (ctx.hardLockedRed && ctx.redCard) {
    const downplayRe = /(?<!不|别|禁)能吃|(?<!不)安全|(?<!不)推荐|放心吃|没事|无害/;
    if (!replyText || downplayRe.test(replyText)) {
      replyText = `红灯禁喂：${ctx.redCard.headline}。${ctx.redCard.emergency_tip || ctx.redCard.feeding_tip}`;
    } else if (ctx.redCard.emergency_tip && !replyText.includes('催吐')) {
      replyText = `急救提醒：${ctx.redCard.emergency_tip}\n${replyText}`;
    }
  }

  const voiceSummary30s =
    ctx.voiceCandidates[0] ||
    (ctx.clarification ? buildClarificationVoiceSummary(ctx.clarification.question) : clampSpeech(replyText));

  const result = {
    reply: replyText,
    voice_summary_30s: voiceSummary30s,
    runtime_mode: runtimeMode,
    steps: ctx.steps,
    cards: ctx.cards,
    clarification: ctx.clarification,
    pet_profile: ctx.petProfile,
    memory_updated: ctx.memoryUpdated,
    disclaimer: DISCLAIMER,
  };

  emit({ type: 'result', data: result });
  return result;
}

module.exports = {
  runPetAgentChat,
  AGENT_TOOLS_SPEC,
  buildAlipayEcosystemCard,
};
