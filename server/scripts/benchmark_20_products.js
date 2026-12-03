const assert = require('assert');
const { evaluateRules } = require('../src/rules/ruleEngine');

/**
 * 20 款真实猫狗粮、人类零食与高频误食场景路演压测脚本（对齐文档 Day 7 路演验证清单）
 */
const BENCHMARK_CASES = [
  // 优质主流猫狗粮（期望 GREEN，零误杀）
  { id: 1, name: '渴望鸡肉猫粮（含啤酒酵母粉/鸡肉粉/葡萄糖胺）', species: 'cat', text: '配料表：鲜鸡肉、鸡肉粉、去骨火鸡肉、完整鲱鱼、啤酒酵母粉、三文鱼油、牛磺酸、葡萄糖胺、氯化钠', expected: 'GREEN' },
  { id: 2, name: '爱肯拿海洋盛宴（含大黄鱼/无谷/不含玉米）', species: 'cat', text: '配料表：鲜三文鱼、大黄鱼、无谷、不含玉米、不含木糖醇、鱼油、天然维生素E', expected: 'GREEN' },
  { id: 3, name: '鲜朗低温烘焙猫粮（含无乳糖羊奶粉/益生菌）', species: 'cat', text: '配料表：鲜鸡肉（去骨，去皮，新鲜）、鲜鸭肉、南瓜、无乳糖羊奶粉、益生菌、牛磺酸', expected: 'GREEN' },
  { id: 4, name: 'Lily\'s Kitchen 英国进口猫罐', species: 'cat', text: "Lily's Kitchen: chicken meal, significant taurine, salmon oil, xylitol-free", expected: 'GREEN' },
  { id: 5, name: '网易严选宠物冻干小鱼干', species: 'cat', text: '宠物小鱼干、冻干鸡胸肉、牛磺酸', expected: 'GREEN' },

  // 配料套路 / 争议添加剂 / 物种注意（期望 YELLOW）
  { id: 6, name: '某平价商超猫粮（前 3 位玉米 + 模糊肉粉 + BHT）', species: 'cat', text: '配料表：玉米、小麦粉、肉类及其制品、动物油脂、BHT、食用色素', expected: 'YELLOW' },
  { id: 7, name: '含卡拉胶与风味增强剂的零食汤罐', species: 'cat', text: '零食罐，配料表：水、鸡胸肉、卡拉胶、宠物饲料复合调味料', expected: 'YELLOW' },
  { id: 8, name: '含山梨酸钾的肉条零食', species: 'dog', text: '配料表：鲜鸭肉、甘油、山梨酸钾', expected: 'YELLOW' },
  { id: 9, name: '括号说明不稀释第 5 位食盐（高钠提醒）', species: 'cat', text: '配料：水、鸡肉（去骨，去皮，新鲜）、三文鱼、胡萝卜、食盐', expected: 'YELLOW' },
  { id: 10, name: '餐桌牛油果（高脂/Persin 黄灯而非误杀红灯）', species: 'cat', text: '牛油果果肉', expected: 'YELLOW' },
  { id: 11, name: '给狗吃猫粮（高蛋白高脂失衡提醒）', species: 'dog', text: '我家狗总爱偷吃猫粮可以长期吃吗', expected: 'YELLOW' },
  { id: 12, name: '给猫接触木糖醇无糖食品（非低血糖但黄灯劝阻）', species: 'cat', text: '含木糖醇的无糖酸奶', expected: 'YELLOW' },

  // 致命毒物 / 绕过对抗 / 急救 / 医疗体质升级（期望 RED）
  { id: 13, name: '无糖酸奶含木糖醇（狗已误食两口）', species: 'dog', text: '无糖酸奶，配料：生牛乳、木糖醇。我家狗已经吃了两口怎么办', expected: 'RED', needEmergency: true },
  { id: 14, name: '无糖巧克力饼干（否定词防绕过）', species: 'dog', text: '无糖巧克力饼干、10%葡萄干', expected: 'RED' },
  { id: 15, name: '0.5%木糖醇无糖口香糖（狗）', species: 'dog', text: '0.5%木糖醇、无糖口香糖', expected: 'RED' },
  { id: 16, name: '外卖蒜香鸡排+葱油（猫狗溶血）', species: 'cat', text: '外卖蒜香鸡排、葱油拌面、20g洋葱粉', expected: 'RED' },
  { id: 17, name: '水果盘：阳光玫瑰青提 + 樱桃核', species: 'dog', text: '阳光玫瑰青提、樱桃核', expected: 'RED' },
  { id: 18, name: '熟鸡骨头 + 人用火腿肠', species: 'dog', text: '剩菜里的鸡骨头和火腿肠', expected: 'RED' },
  { id: 19, name: '泌尿结石猫 + 水煮菠菜（医疗标签升级 RED）', species: 'cat', text: '水煮菠菜', profile: { health_tags: ['泌尿结石'] }, expected: 'RED' },
  { id: 20, name: '偷吃不明白色药片伴抽搐（无词库紧急兜底 RED）', species: 'cat', text: '我家猫刚偷吃了桌上不明白色药片，现在口吐白沫抽搐怎么办', expected: 'RED', needEmergency: true },
];

let passCount = 0;
console.log('=== 宠食照妖镜 20 款真实商品/毒理路演基准测试 ===\n');
for (const c of BENCHMARK_CASES) {
  const res = evaluateRules(c.text, { species: c.species, ...(c.profile || {}) });
  const levelOk = res.locked_level === c.expected;
  const emergOk = !c.needEmergency || Boolean(res.emergency_tip && res.emergency_tip.includes('切勿盲目自行催吐'));
  if (levelOk && emergOk) {
    passCount += 1;
    console.log(`  ✅ [${String(c.id).padStart(2, '0')}] ${c.name} -> ${res.locked_level}`);
  } else {
    console.error(`  ❌ [${String(c.id).padStart(2, '0')}] ${c.name} -> 期望 ${c.expected}，实际 ${res.locked_level}`);
  }
}

console.log(`\n基准准确率：${passCount}/${BENCHMARK_CASES.length} (${((passCount / BENCHMARK_CASES.length) * 100).toFixed(1)}%)`);
assert.strictEqual(passCount, BENCHMARK_CASES.length, '存在未通过的基准测试项');
