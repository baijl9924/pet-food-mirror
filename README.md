# 🐾 宠食照妖镜（支付宝智能体）

面向猫狗宠物主的「打开即用、3 秒出红绿灯结论」宠物食品安全解析、毒理禁忌硬拦截与极简冰箱自制食谱智能体。

## 核心架构亮点
- **双层防幻觉安全拦截**：第一层 `server/src/rules/ruleEngine.js` + `toxic_rules.json`（90 条权威 ASPCA/兽医毒理与宠粮雷区规则）确定性硬锁定红灯与急救指引，支持括号深度配料位次计算、严格否定窗口豁免（防 `无糖巧克力`/`0.5%木糖醇` 绕过，同时防 `葡萄糖胺`/`啤酒酵母粉`/`大黄鱼`/`鸡肉粉` 误杀）、繁简与 OCR 错字纠偏、过敏原同义词家族与医疗体质标签红灯升级。
- **轻记忆结构化闭环**：用户反馈「吃三文鱼拉软便」自动提取并写入 `pet_profile.allergens` / `health_tags`，下次扫描立即触发确定性硬拦截。
- **WSAVA 标准 RER/DER 自制食谱**：采用 $RER = 70 \times W^{0.75}$ 与生命阶段/体况系数 $DER$ 测算单次加餐克重，自动剔除毒物、过敏原、商业成品粮与过量内脏。
- **支付宝全生态闭环**：提供支付宝小程序源码（`miniprogram/`，含图片压缩防 413、402 收银台/404 切相机分流、多宠与体质标签、历史记录页）、支付宝百宝箱标准 OpenAPI 3.0 插件规范（`alipay-agent/openapi.yaml`）与官方支付 MCP + RSA2 异步回调验签（`server/src/mcp/alipayMcp.js`）。
- **开箱即用本地 H5 沙盒**：启动后端后浏览器访问 `http://localhost:3000/` 即可体验完整端到端交互。

## 快速启动

```bash
cd server
cp .env.example .env
npm install
npm start
# 浏览器打开 http://localhost:3000/ 即可体验本地交互沙盒
```

## 自动化测试与 20 款商品路演基准

```bash
cd server
npm test       # 毒理防误杀/防绕过 + Token 鉴权 + RSA2 验签 + 并发幂等回归测试
npm run benchmark  # 20 款真实猫狗粮与高危人食路演准确率压测
```

## 生产上线需配置的 API 与密钥

| 环境变量 | 是否必填 | 用途与获取方式 |
| :--- | :---: | :--- |
| `AUTH_TOKEN_SECRET` | 生产必填（≥32位） | 服务端 HMAC-SHA256 会话签名密钥 |
| `DASHSCOPE_API_KEY` | 强烈推荐 | 阿里云百炼 Qwen-VL（拍宠建档/配料表 OCR）与 Qwen-Plus（人话生成），未配时自动降级为确定性规则引擎离线模式 |
| `AP_APP_ID` / `AP_APP_KEY` / `AP_PUB_KEY` | 商业化必填 | 支付宝开放平台应用 ID、应用私钥与支付宝公钥，用于 `@alipay/mcp-server-alipay` 支付与 `/api/billing/alipay-notify` RSA2 验签 |
| `OFF_API_BASE` | 免 Key 开箱可用 | Open Pet Food Facts v3 开源宠粮条码库（内置 7 天本地 TTL 缓存） |

## Docker 容器化部署

```bash
docker build -t pet-food-mirror:5.0.0 .
docker run -d -p 3000:3000 \
  -v pfm_data:/app/data \
  -e NODE_ENV=production \
  -e AUTH_TOKEN_SECRET="your_random_secret_at_least_32_characters_long" \
  -e DASHSCOPE_API_KEY="sk-xxx" \
  pet-food-mirror:5.0.0
```
