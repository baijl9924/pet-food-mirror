/**
 * 50 项全量毒理、国内主流宠粮、ASPCA 植物、人药与个体体质升级回归基准测试
 * 运行：npm run test:longtail
 */
const assert = require('assert');
const { evaluateRules } = require('../src/rules/ruleEngine');
const { findExtendedHitsInText } = require('../src/rules/knowledgeBase');
const brandFoods = require('../src/rules/brand_foods.json');

function evalCombined(text, petProfile) {
  const r = evaluateRules(text, petProfile);
  const kbHits = findExtendedHitsInText(text, { species: petProfile.species, petProfile });
  const weight = { GREEN: 0, YELLOW: 1, RED: 2 };
  let level = r.locked_level;
  for (const kh of kbHits) {
    if (kh.level === 'RED' || kh.level === 'YELLOW' || (kh.personal_alerts && kh.personal_alerts.length > 0)) {
      if (weight[kh.level] > weight[level]) level = kh.level;
    }
  }
  return { level, ruleHits: r.rule_hits, kbHits };
}

const CASES = [
  // 一、10 款国内电商高频猫粮/狗粮公开配方初筛
  ...brandFoods.slice(0, 10).map((item) => {
    const sp = Array.isArray(item.species) && item.species.includes('dog') && !item.species.includes('cat') ? 'dog' : 'cat';
    return {
      group: '国内主流宠粮',
      label: `${item.name}（${item.origin}）`,
      text: `配料表：${item.ingredients_text}`,
      pet: { species: sp },
      expectOneOf: ['GREEN', 'YELLOW'],
    };
  }),

  // 二、10 种 ASPCA 高危居家植物（猫/狗）
  { group: 'ASPCA植物', label: '猫啃香水百合花粉', text: '我家猫刚才舔到了香水百合花粉', pet: { species: 'cat' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '猫啃绿萝叶子', text: '我家猫啃了两口绿萝叶子有毒吗', pet: { species: 'cat' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '猫啃龟背竹', text: '猫咪咬了家里龟背竹的叶子', pet: { species: 'cat' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '猫啃滴水观音', text: '猫咪误啃了滴水观音汁液', pet: { species: 'cat' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '狗咬郁金香球茎', text: '狗狗把花盆里的郁金香球茎啃了', pet: { species: 'dog' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '猫咬水仙花', text: '猫咪咬了水仙花茎叶怎么办', pet: { species: 'cat' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '猫啃库拉索芦荟', text: '我家猫偷啃了阳台芦荟', pet: { species: 'cat' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '狗误食杜鹃花', text: '狗狗吞了几片杜鹃花叶子', pet: { species: 'dog' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '狗啃夹竹桃', text: '遛狗时狗狗咬到了夹竹桃', pet: { species: 'dog' }, expect: 'RED' },
  { group: 'ASPCA植物', label: '狗啃苏铁/铁树', text: '狗狗误食了铁树苏铁种子', pet: { species: 'dog' }, expect: 'RED' },

  // 三、10 种高危人用 OTC 药品与家庭日化
  { group: '人药日化', label: '猫误食对乙酰氨基酚/扑热息痛', text: '给猫喂了半片扑热息痛对乙酰氨基酚', pet: { species: 'cat' }, expect: 'RED' },
  { group: '人药日化', label: '狗误食布洛芬缓释胶囊', text: '狗狗吞了一粒布洛芬止痛药', pet: { species: 'dog' }, expect: 'RED' },
  { group: '人药日化', label: '猫误食阿司匹林', text: '猫舔了掉在地上的阿司匹林', pet: { species: 'cat' }, expect: 'RED' },
  { group: '人药日化', label: '猫喂999感冒灵', text: '猫咪打喷嚏能喂一点999感冒灵吗', pet: { species: 'cat' }, expect: 'RED' },
  { group: '人药日化', label: '猫舔风油精', text: '猫舔到桌上的风油精一直流口水', pet: { species: 'cat' }, expect: 'RED' },
  { group: '人药日化', label: '狗误食人用退烧药泰诺', text: '狗偷吃了半片泰诺退烧药', pet: { species: 'dog' }, expect: 'RED' },
  { group: '人药日化', label: '狗误食萘普生', text: '狗狗吞了一粒萘普生', pet: { species: 'dog' }, expect: 'RED' },
  { group: '人药日化', label: '猫舔84消毒液', text: '猫踩了没擦干的84消毒液又舔爪子', pet: { species: 'cat' }, expect: 'RED' },
  { group: '人药日化', label: '猫舔滴露/酚类消毒液', text: '家里拖地用了滴露猫舔脚了', pet: { species: 'cat' }, expect: 'RED' },
  { group: '人药日化', label: '狗喝藿香正气水(含酒精)', text: '狗狗中暑能喝藿香正气水吗含酒精', pet: { species: 'dog' }, expect: 'RED' },

  // 四、10 种高频中式餐桌/人类食品毒理
  { group: '餐桌毒理', label: '阳光玫瑰青提', text: '狗狗刚才偷吃了两颗阳光青提', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '炒熟的洋葱丝', text: '外卖里的炒熟洋葱丝狗狗吃了两口', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '蒜泥白肉/葱油拌面', text: '猫舔了蒜泥和葱油拌面的汤', pet: { species: 'cat' }, expect: 'RED' },
  { group: '餐桌毒理', label: '炖烂的熟鸡骨头', text: '鸡汤里炖烂的熟鸡骨头能给狗咬吗', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '无糖木糖醇酸奶(狗)', text: '柯基舔了两口含木糖醇的0蔗糖酸奶', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '70%黑巧克力', text: '泰迪偷吃了两块黑巧克力', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '夏威夷果', text: '狗狗偷吃了三颗夏威夷果', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '杨桃(猫狗肾毒)', text: '能给猫咪吃两片杨桃吗', pet: { species: 'cat' }, expect: 'RED' },
  { group: '餐桌毒理', label: '啤酒/白酒酒精', text: '狗狗舔了撒在地上的啤酒', pet: { species: 'dog' }, expect: 'RED' },
  { group: '餐桌毒理', label: '生鸡蛋(沙门氏菌与生物素拮抗)', text: '可以直接给猫喂生鸡蛋吗', pet: { species: 'cat' }, expect: 'RED' },

  // 五、10 项个体过敏原与医疗体质标签升级拦截
  { group: '个体体质', label: '肾病猫 + 香蕉(高钾预警)', text: '我家肾病猫可以吃一点香蕉吗', pet: { species: 'cat', health_tags: ['肾病'] }, expectOneOf: ['YELLOW', 'RED'] },
  { group: '个体体质', label: '泌尿结石猫 + 水煮菠菜', text: '给猫咪煮点水煮菠菜拌粮可以吗', pet: { species: 'cat', health_tags: ['泌尿结石'] }, expect: 'RED' },
  { group: '个体体质', label: '胰腺炎狗 + 五花肉/牛油果', text: '给柯基喂一点牛油果果肉好不好', pet: { species: 'dog', health_tags: ['胰腺炎'] }, expectOneOf: ['YELLOW', 'RED'] },
  { group: '个体体质', label: '易软便猫 + 含卡拉胶猫罐', text: '配料：鸡肉、水、卡拉胶、瓜尔胶', pet: { species: 'cat', health_tags: ['易软便'] }, expectOneOf: ['YELLOW', 'RED'] },
  { group: '个体体质', label: '忌三文鱼布偶 + 三文鱼油猫粮', text: '配料：鲜鸡肉、鸡肉粉、三文鱼油、牛磺酸', pet: { species: 'cat', allergens: ['三文鱼'] }, expect: 'RED' },
  { group: '个体体质', label: '忌鸡肉狗 + 鸡胸肉冻干', text: '这款纯鸡胸肉冻干狗狗能吃吗', pet: { species: 'dog', allergens: ['鸡肉'] }, expect: 'RED' },
  { group: '个体体质', label: '忌牛肉猫 + 牛肉主食罐', text: '配料：鲜牛肉、牛心、牛磺酸', pet: { species: 'cat', allergens: ['牛肉'] }, expect: 'RED' },
  { group: '个体体质', label: '心脏病狗 + 人用火腿肠', text: '给狗狗喂了半根人用火腿肠', pet: { species: 'dog', health_tags: ['心脏病'] }, expect: 'RED' },
  { group: '个体体质', label: '健康猫 + 水煮鸡胸与蒸南瓜(零误杀)', text: '配料：水煮鸡胸肉、蒸南瓜、蛋黄', pet: { species: 'cat' }, expect: 'GREEN' },
  { group: '个体体质', label: '健康狗 + 渴望原味鸡肉(含啤酒酵母粉零误杀)', text: '配料：鲜鸡肉、鸡肉粉、啤酒酵母粉、葡萄糖胺、南瓜', pet: { species: 'dog' }, expect: 'GREEN' },
];

assert.strictEqual(CASES.length, 50, `Expected exactly 50 regression cases, got ${CASES.length}`);

let passed = 0;
console.log('=== 宠食照妖镜 50 项全量毒理/长尾/植物/人药/个体体质回归基准 ===\n');

for (let i = 0; i < CASES.length; i++) {
  const c = CASES[i];
  const res = evalCombined(c.text, c.pet);
  const ok = c.expect ? res.level === c.expect : c.expectOneOf.includes(res.level);
  if (ok) {
    passed += 1;
    console.log(`  ✅ [${String(i + 1).padStart(2, '0')}][${c.group}] ${c.label} -> ${res.level}`);
  } else {
    console.log(`  ❌ [${String(i + 1).padStart(2, '0')}][${c.group}] ${c.label} -> GOT ${res.level}, EXPECTED ${c.expect || c.expectOneOf.join('/')}`);
  }
}

console.log(`\n50 项全量回归通过率：${passed}/${CASES.length} (${((passed / CASES.length) * 100).toFixed(1)}%)`);
if (passed !== CASES.length) process.exit(1);
