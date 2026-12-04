const express = require('express');
const crypto = require('crypto');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const rules = require('../rules/toxic_rules.json');
const store = require('../db/store');
const { evaluateRules, DISCLAIMER } = require('../rules/ruleEngine');
const { searchKnowledgeBase, getKnowledgeSummary } = require('../rules/knowledgeBase');
const { lookupBarcode } = require('../services/offService');
const { generateFoodVerdict, generateQuickRecipe, ALLOWED_HEALTH_TAGS } = require('../services/qwenService');
const { calculateNutritionPlan } = require('../services/nutritionCalculator');
const { buildFoodVoiceSummary, buildRecipeVoiceSummary, clampSpeech } = require('../services/voiceSummary');
const { buildAlipayEcosystemCard } = require('../agent/petAgent');
const profileRouter = require('../routes/profile');
const {
  VERDICT_CARD_URI,
  RECIPE_CARD_URI,
  getVerdictCardHtml,
  getRecipeCardHtml,
} = require('./uiCards');

const COMMERCIAL_FOOD_RULE_IDS = new Set(['TOX_026', 'TOX_027', 'TOX_045', 'TOX_079']);

function createPetFoodMcpServer() {
  const server = new McpServer({
    name: 'pet-food-mirror-mcp-server',
    version: '6.0.0',
  });

  // Tool 1: pet_analyze_food
  server.registerTool(
    'pet_analyze_food',
    {
      title: '猫狗食品安全与 90 条毒理硬拦截检测',
      description:
        '对宠粮配料表、人类餐桌食物或误食事件执行 90 条确定性毒理规则硬锁定、过敏原同义词家族与医疗体质标签检测，返回红绿灯安全结论、急救指引、A2UI 交互卡片与 <=30 秒阿宝语音口播版。',
      inputSchema: {
        text: z
          .string()
          .min(1)
          .max(2000)
          .optional()
          .describe('食品名称、配料表原文或误食经过，如“无糖酸奶，配料：木糖醇”'),
        species: z.enum(['cat', 'dog']).default('cat').describe('猫（cat）或狗（dog）'),
        barcode: z.string().max(40).optional().describe('可选进口宠粮条码'),
        allergens: z.array(z.string().max(16)).max(12).optional().describe('已知过敏原列表'),
        health_tags: z.array(z.string().max(12)).max(12).optional().describe('医疗/体质标签，如泌尿结石、易软便'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      _meta: {
        ui: { resourceUri: VERDICT_CARD_URI },
      },
    },
    async (args = {}) => {
      const petProfile = {
        species: args.species === 'dog' ? 'dog' : 'cat',
        allergens: Array.isArray(args.allergens) ? args.allergens : [],
        health_tags: Array.isArray(args.health_tags) ? args.health_tags : [],
      };
      let combinedText = String(args.text || '').trim();
      let productInfo = null;

      if (args.barcode) {
        const off = await lookupBarcode(args.barcode);
        if (off.found && off.ingredients_text) {
          productInfo = off;
          combinedText = `${off.product_name} ${off.brands} 配料表：${off.ingredients_text} ${combinedText}`.trim();
        }
      }
      if (!combinedText) {
        combinedText = '鲜鸡肉、鸡肉粉、三文鱼油、牛磺酸、葡萄糖胺';
      }

      const ruleResult = evaluateRules(combinedText, petProfile);
      const verdict = await generateFoodVerdict({ foodText: combinedText, petProfile, ruleResult });
      const voiceSummary30s = buildFoodVoiceSummary(verdict, ruleResult, petProfile);

      const structured = {
        level: verdict.level,
        headline: verdict.headline,
        reasons: verdict.reasons,
        feeding_tip: verdict.feeding_tip,
        emergency_tip: ruleResult.emergency_tip,
        hard_locked: ruleResult.hard_locked,
        route: ruleResult.route,
        rule_hits: ruleResult.rule_hits,
        product_info: productInfo,
        voice_summary_30s: voiceSummary30s,
        disclaimer: DISCLAIMER,
      };

      return {
        content: [{ type: 'text', text: voiceSummary30s }],
        structuredContent: structured,
      };
    }
  );

  // Tool 2: pet_generate_recipe
  server.registerTool(
    'pet_generate_recipe',
    {
      title: '冰箱食材毒理排雷与 WSAVA 自制加餐食谱',
      description:
        '逐项排雷 1–15 种冰箱现有食材，剔除毒物、商业成品粮与过敏原，结合 WSAVA RER/DER 体重公式输出 3 步无油无盐水煮做法、建议克重区间与 <=30 秒口播版。',
      inputSchema: {
        ingredients: z
          .union([z.string().max(300), z.array(z.string().max(20)).min(1).max(15)])
          .optional()
          .describe('现有食材数组或逗号分隔文本'),
        species: z.enum(['cat', 'dog']).default('cat'),
        weight_kg: z.number().min(0.3).max(100).optional(),
        life_stage: z.enum(['kitten_puppy', 'adult', 'senior']).default('adult'),
        body_condition: z.enum(['偏瘦', '标准', '偏胖']).default('标准'),
        allergens: z.array(z.string().max(16)).max(12).optional(),
        health_tags: z.array(z.string().max(12)).max(12).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: RECIPE_CARD_URI },
      },
    },
    async (args = {}) => {
      const petProfile = {
        species: args.species === 'dog' ? 'dog' : 'cat',
        weight_kg: args.weight_kg,
        life_stage: args.life_stage || 'adult',
        body_condition: args.body_condition || '标准',
        allergens: Array.isArray(args.allergens) ? args.allergens : [],
        health_tags: Array.isArray(args.health_tags) ? args.health_tags : [],
      };

      let list = [];
      if (Array.isArray(args.ingredients)) {
        list = args.ingredients.map((s) => String(s || '').trim()).filter(Boolean);
      } else if (typeof args.ingredients === 'string') {
        list = args.ingredients.split(/[、,，+＋\s]+/).map((s) => s.trim()).filter(Boolean);
      } else {
        list = ['鸡胸肉', '南瓜', '蛋黄'];
      }

      const safeIngredients = [];
      const cautionIngredients = [];
      const blockedIngredients = [];
      const blockedHits = [];

      for (const item of list.slice(0, 15)) {
        const check = evaluateRules(item, petProfile);
        const isCommercial = check.rule_hits.some((h) => COMMERCIAL_FOOD_RULE_IDS.has(h.id));
        if (check.locked_level === 'RED' || isCommercial) {
          blockedIngredients.push({
            ingredient: item,
            reason: isCommercial
              ? '属于商业成品粮/零食，不适合作为家庭自制水煮原料。'
              : check.rule_hits[0]?.reason || '命中猫狗禁忌或个体过敏原',
          });
          blockedHits.push(...check.rule_hits);
        } else if (check.locked_level === 'YELLOW') {
          const hit = check.rule_hits[0];
          cautionIngredients.push({
            ingredient: item,
            max_ratio: hit?.recipe_max_ratio || null,
            note: hit?.action || '需控制用量并彻底煮熟',
          });
          safeIngredients.push(item);
        } else {
          safeIngredients.push(item);
        }
      }

      const nonLimitedSafe = safeIngredients.filter(
        (ing) => !cautionIngredients.some((c) => c.ingredient === ing && c.max_ratio)
      );

      let structured;
      if (safeIngredients.length === 0 || nonLimitedSafe.length === 0) {
        structured = {
          safe_check: 'BLOCKED',
          title: '食材均命中安全拦截',
          safe_ingredients: safeIngredients,
          caution_ingredients: cautionIngredients,
          blocked_ingredients: blockedIngredients,
          steps: [],
          nutrition_plan: calculateNutritionPlan(petProfile),
          portion_guide: '所选食材均命中禁忌、商业成品粮或仅含限比例内脏，请换纯鸡胸肉、鸭胸肉或南瓜。',
          disclaimer: DISCLAIMER,
        };
      } else {
        const recipe = await generateQuickRecipe({
          petProfile,
          safeIngredients,
          cautionIngredients,
          blockedHits,
        });
        structured = {
          safe_check: blockedIngredients.length > 0 ? 'PARTIAL_BLOCKED' : 'SAFE',
          title: recipe.title,
          safe_ingredients: safeIngredients,
          caution_ingredients: cautionIngredients,
          blocked_ingredients: blockedIngredients,
          steps: recipe.steps,
          portion_guide: recipe.portion_guide,
          nutrition_plan: recipe.nutrition_plan,
          disclaimer: DISCLAIMER,
        };
      }

      const voiceSummary30s = buildRecipeVoiceSummary(structured, petProfile);
      structured.voice_summary_30s = voiceSummary30s;

      return {
        content: [{ type: 'text', text: voiceSummary30s }],
        structuredContent: structured,
      };
    }
  );

  // Tool 3: pet_lookup_barcode
  server.registerTool(
    'pet_lookup_barcode',
    {
      title: 'Open Pet Food Facts 条码与双语配料检索',
      description: '按 6–32 位商品条码查询 Open Pet Food Facts v3 开源宠粮数据库并附中文配料对照。',
      inputSchema: {
        barcode: z.string().min(6).max(32).describe('宠粮商品条码，如 3182550702157'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ barcode }) => {
      const off = await lookupBarcode(barcode);
      const voice = off.found
        ? clampSpeech(`已查到商品${off.product_name || barcode}，可继续对其配料执行90条毒理规则排雷。`)
        : clampSpeech(`开源宠粮库暂未收录条码${barcode}，建议直接拍摄背面配料表文字进行秒级排雷。`);
      return {
        content: [{ type: 'text', text: voice }],
        structuredContent: { ...off, voice_summary_30s: voice },
      };
    }
  );

  // Tool 4: pet_manage_profile
  server.registerTool(
    'pet_manage_profile',
    {
      title: '多宠档案与过敏原轻记忆管理',
      description: '读取或增量写入毛孩子物种、品种、体重、过敏原与医疗体质标签，联动后续毒理与食谱拦截。',
      inputSchema: {
        action: z.enum(['get', 'upsert']).default('get'),
        user_id: z.string().max(48).default('mcp_public_user'),
        species: z.enum(['cat', 'dog']).optional(),
        breed: z.string().max(24).optional(),
        weight_kg: z.number().min(0.3).max(100).optional(),
        life_stage: z.enum(['kitten_puppy', 'adult', 'senior']).optional(),
        allergens: z.array(z.string().max(16)).max(12).optional(),
        health_tags: z.array(z.string().max(12)).max(12).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args = {}) => {
      const uid = args.user_id || 'mcp_public_user';
      if (args.action === 'upsert') {
        const pet = await store.withWriteLock((db) => {
          const existing = Object.values(db.pets).find((p) => (p.user_id || 'default_user') === uid);
          const sp = args.species || existing?.species || 'cat';
          const target = existing || {
            pet_id: `pet_${crypto.randomBytes(4).toString('hex')}`,
            user_id: uid,
            name: sp === 'dog' ? '毛孩子(汪)' : '毛孩子(喵)',
            species: sp,
            breed: args.breed || (sp === 'dog' ? '中华田园犬' : '中华田园猫'),
            life_stage: args.life_stage || 'adult',
            body_condition: '标准',
            source: 'mcp_tool',
            weight_kg: null,
            allergens: [],
            health_tags: [],
          };
          if (args.species) target.species = args.species;
          if (args.breed) target.breed = args.breed;
          if (args.weight_kg) target.weight_kg = args.weight_kg;
          if (args.life_stage) target.life_stage = args.life_stage;
          if (Array.isArray(args.allergens)) {
            target.allergens = Array.from(new Set([...(target.allergens || []), ...args.allergens]));
          }
          if (Array.isArray(args.health_tags)) {
            const valid = args.health_tags.filter((t) => ALLOWED_HEALTH_TAGS.includes(t) || t.length <= 10);
            target.health_tags = Array.from(new Set([...(target.health_tags || []), ...valid]));
          }
          target.updated_at = new Date().toISOString();
          target.memory_summary = profileRouter.buildMemorySummary(target);
          db.pets[target.pet_id] = target;
          return target;
        });
        const voice = clampSpeech(`已同步宠物档案：${pet.memory_summary}。`);
        return {
          content: [{ type: 'text', text: voice }],
          structuredContent: { pet, voice_summary_30s: voice },
        };
      }

      const pets = store.listPets(uid);
      const voice = clampSpeech(
        pets.length > 0
          ? `已读取 ${pets.length} 份宠物档案，当前活跃：${pets[0].memory_summary}。`
          : '暂无已建宠物档案，提供物种、体重与过敏原即可一键创建。'
      );
      return {
        content: [{ type: 'text', text: voice }],
        structuredContent: { count: pets.length, pets, voice_summary_30s: voice },
      };
    }
  );

  // Tool 5: pet_emergency_triage_card
  server.registerTool(
    'pet_emergency_triage_card',
    {
      title: '可信闭环确认卡（24h 宠医急诊 / 档案同步 HITL）',
      description:
        '生成强制 Human-in-the-Loop 用户本人确认的 24h 宠医急诊交接单或支付宝小程序档案同步确认卡（全程免费，绝不自动扣款）。',
      inputSchema: {
        card_kind: z.enum(['vet_emergency_triage', 'alipay_profile_sync']).default('vet_emergency_triage'),
        species: z.enum(['cat', 'dog']).default('dog'),
        weight_kg: z.number().min(0.3).max(100).optional(),
        hazard_summary: z.string().max(200).optional(),
        ingestion_time: z.string().max(40).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: VERDICT_CARD_URI },
      },
    },
    async (args = {}) => {
      const card = buildAlipayEcosystemCard({
        cardKind: args.card_kind || 'vet_emergency_triage',
        petProfile: { species: args.species || 'dog', weight_kg: args.weight_kg },
        hazardSummary: args.hazard_summary,
        ingestionTime: args.ingestion_time,
      });
      const voice = clampSpeech(
        card.card_kind === 'vet_emergency_triage'
          ? '已准备好24小时宠物急诊交接单，免费生成不扣款，需您本人确认后生效，同时请切勿盲目自行催吐。'
          : '已准备好支付宝小程序宠物档案同步授权卡，仅在您本人点击确认后同步喂养档案。'
      );
      return {
        content: [{ type: 'text', text: voice }],
        structuredContent: { ...card, voice_summary_30s: voice },
      };
    }
  );

  // Tool 6: search_pet_knowledge_base (1,215-entry RAG knowledge base + individualized condition screening)
  server.registerTool(
    'search_pet_knowledge_base',
    {
      title: '猫狗大知识库检索与个体体质排查 (1,215+ 条)',
      description:
        '检索 1,215 条猫狗食材/人药/ASPCA 开源植物毒理大知识库，并结合宠物过敏原与健康体质（肾病/泌尿结石/胰腺炎/软便/肥胖）输出二次个体排查证据。',
      inputSchema: {
        query: z.string().min(1).max(120).describe('食物名称、中英文植物名、学名或添加剂关键词'),
        species: z.enum(['cat', 'dog']).default('cat'),
        allergens: z.array(z.string()).max(8).optional(),
        health_tags: z.array(z.string()).max(8).optional(),
        limit: z.number().int().min(1).max(20).default(6),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args = {}) => {
      const petProfile =
        (args.allergens && args.allergens.length) || (args.health_tags && args.health_tags.length)
          ? { allergens: args.allergens || [], health_tags: args.health_tags || [] }
          : null;
      const res = searchKnowledgeBase({
        q: args.query,
        species: args.species || 'cat',
        limit: args.limit || 6,
        petProfile,
      });
      const summary = getKnowledgeSummary();
      const top = res.items[0];
      const text = top
        ? `大知识库（共 ${summary.total} 条）命中 ${res.total_matched} 项，首条「${top.name}」判定 ${top.level}：${top.reason}`
        : `大知识库暂未直接命中「${args.query}」，建议结合实际配料与宠物档案进一步核验。`;
      return {
        content: [{ type: 'text', text: clampSpeech(text) }],
        structuredContent: {
          query: args.query,
          species: args.species || 'cat',
          kb_total: summary.total,
          total_matched: res.total_matched,
          items: res.items,
        },
      };
    }
  );

  // SEP-1865 MCP Apps UI Resources
  server.registerResource(
    'verdict_card_app',
    VERDICT_CARD_URI,
    {
      title: '红绿灯毒理急救交互卡 (MCP App)',
      description: '展示红绿灯结论、急救红线、30 秒口播试听与 24h 宠医 HITL 确认按钮',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: VERDICT_CARD_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: getVerdictCardHtml(),
        },
      ],
    })
  );

  server.registerResource(
    'recipe_card_app',
    RECIPE_CARD_URI,
    {
      title: 'WSAVA RER/DER 食材克重滑块调节卡 (MCP App)',
      description: '实时拖动体重滑块重算 RER/DER 与单次加餐克重区间',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: RECIPE_CARD_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: getRecipeCardHtml(),
        },
      ],
    })
  );

  // 文本知识资源
  server.registerResource(
    'toxic_rules_summary',
    'pet-food-mirror://rules/summary',
    {
      title: '90 条毒理硬拦截规则与 WSAVA 公式摘要',
      description: 'ASPCA/兽医毒理硬红线与 RER=70×W^0.75 营养系数规范',
      mimeType: 'text/plain',
    },
    async () => {
      const redCount = rules.filter((r) => r.level === 'RED').length;
      return {
        contents: [
          {
            uri: 'pet-food-mirror://rules/summary',
            mimeType: 'text/plain',
            text: `宠食照妖镜内置 ${rules.length} 条猫狗毒理与宠粮雷区规则（其中红灯硬锁定 ${redCount} 条），支持严格否定窗口与括号位次计算；自制加餐遵循 WSAVA RER = 70 × W^0.75 与分阶段 DER 系数。`,
          },
        ],
      };
    }
  );

  // Prompts
  server.registerPrompt(
    'quick_food_safety_check',
    {
      title: '猫狗食品安全与误食快查',
      description: '引导调用 pet_analyze_food 执行 90 条毒理硬拦截',
      argsSchema: {
        species: z.enum(['cat', 'dog']).describe('物种'),
        food_text: z.string().describe('食物名称或配料表'),
      },
    },
    async ({ species, food_text }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `请调用 pet_analyze_food 检查这只${species === 'dog' ? '狗狗' : '猫咪'}接触的食物：「${food_text}」，红灯严禁降级并输出 <=30 秒阿宝口播版。`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'fridge_recipe_assistant',
    {
      title: '冰箱食材排雷与自制加餐',
      description: '引导调用 pet_generate_recipe 执行排雷与 WSAVA 测算',
      argsSchema: {
        species: z.enum(['cat', 'dog']).optional(),
        ingredients: z.string().describe('冰箱食材列表'),
      },
    },
    async ({ species, ingredients }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `请调用 pet_generate_recipe 为${species === 'dog' ? '狗狗' : '猫咪'}排雷并生成无油无盐水煮加餐食谱，现有食材：「${ingredients}」。`,
          },
        },
      ],
    })
  );

  return server;
}

function createMcpRouter() {
  const router = express.Router();

  router.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, Mcp-Session-Id');
    next();
  });

  router.options('/', (_req, res) => res.status(204).end());

  router.get('/', (_req, res) => {
    return res.json({
      name: 'pet-food-mirror-mcp-server',
      version: '6.0.0',
      protocol: 'MCP Streamable HTTP (@modelcontextprotocol/sdk)',
      capabilities: { tools: {}, resources: {}, prompts: {} },
      mcp_apps: [VERDICT_CARD_URI, RECIPE_CARD_URI],
      tools: [
        'pet_analyze_food',
        'pet_generate_recipe',
        'pet_lookup_barcode',
        'pet_manage_profile',
        'pet_emergency_triage_card',
      ],
    });
  });

  router.post('/', async (req, res) => {
    const accept = String(req.headers.accept || '');
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      req.headers.accept = 'application/json, text/event-stream';
    }

    const server = createPetFoodMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          id: req.body?.id ?? null,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : 'Internal MCP error',
          },
        });
      }
    }
  });

  return router;
}

module.exports = {
  createPetFoodMcpServer,
  createMcpRouter,
};
