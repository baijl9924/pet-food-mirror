# 🐾 能喂吗（猫狗禁食排雷与饮食安全智能体）

> 喂毛孩子之前，3 秒查清红绿灯。面向猫狗宠物主的「一句话 / 拍张照即用」饮食安全与急救智能体，集 Web / 手机自适应应用、多模态自主 Agent（Qwen-Plus + Qwen-VL）、标准 Streamable HTTP MCP Server（SEP-1865 MCP Apps）与 `SKILL.md` 技能包于一体。

## 核心架构亮点

- **双层防幻觉毒理硬拦截（规则锁死 + 大模型解释）**：[ruleEngine.js](server/src/rules/ruleEngine.js) + [toxic_rules.json](server/src/rules/toxic_rules.json)（**90 条**基于 ASPCA / 临床兽医毒理的确定性硬规则）永远先于大模型执行并锁死 `RED` 与急救红线，支持括号深度配料位次解析、严格否定窗口防绕过、繁简与 OCR 错字纠偏、过敏原同义词家族与 19 项健康体质红灯升级。
- **1,215 条猫狗毒理大词典 + 238 款主流宠粮 AI 个体化 PK**：内置 90 条核心红线 + 120 条日常食材与常见人药 + 1,005 种 ASPCA 开源植物毒理；内置 **238 款**市售国产/进口宠粮公开配方参考，支持实时联网检索 **16,314+** 款 Open Pet Food Facts（ODbL）条码库、拍背面配料表 OCR 与结合个体档案/WSAVA 体重热量的双粮 AI 深度 PK。
- **统一多模态自主 Agent 内核（`POST /api/agent/chat`）**：支持 Qwen Function Calling 多步工具编排与 NDJSON/SSE 真流式 `ThoughtChain`；支持拍照识宠建档、拍餐桌/冰箱食材剔除毒物并生成 WSAVA RER/DER 自制加餐食谱、7/10 天科学换粮打卡与家人共享忌口档案链接；未配置 `DASHSCOPE_API_KEY` 时自动降级为确定性规则路由器，零配置即可本地体验。
- **黄金急救闭环（ASPCA 剂量速算 + 24h 宠医实查 + 30 秒语音）**：误食高危毒物时自动置顶「切勿盲目催吐」红线、弹出按体重换算的 ASPCA 毒理剂量卡与记录时间轴、接入高德地图实查附近 24 小时宠物医院距离/电话与一键急诊交接单，并原生输出 **≤30 秒语音播报**（Edge Neural TTS + 浏览器语音无缝兜底）。
- **标准 Streamable HTTP MCP Server + MCP Apps（`ALL /api/mcp`）**：基于 `@modelcontextprotocol/sdk` 注册 **6 个标准工具**（`pet_analyze_food`、`pet_generate_recipe`、`pet_lookup_barcode`、`pet_manage_profile`、`pet_emergency_triage_card`、`search_pet_knowledge_base`）、**2 张 SEP-1865 `ui://` 交互卡片**与 2 个标准 Prompt，MCP 沙箱自动按 `mcp_` 命名空间与网页注册账号隔离。
- **对外交付标准 `skill/SKILL.md`**：内置正反触发边界、完整参数 Schema、30 秒语音规范与 12 条意图触发自测集（[skill/evals/evals.json](skill/evals/evals.json)）。

## 快速启动

### 本地 Node.js 启动

```bash
cd server
cp .env.example .env
npm install
npm start
# 浏览器打开 http://localhost:3000/
# 标准 Streamable HTTP MCP 端点：http://localhost:3000/api/mcp
```

### Docker 一键运行

```bash
docker build -t nengweima .
docker run -p 3000:3000 \
  -e AUTH_TOKEN_SECRET="replace_with_at_least_32_chars_random_secret_key" \
  -e DASHSCOPE_API_KEY="your_dashscope_key" \
  -e AMAP_API_KEY="your_amap_key" \
  nengweima
```

## 自动化测试与基准验证

```bash
cd server
npm test                 # 毒理防误杀/防绕过 + 鉴权/IDOR/CORS + 自主 Agent + 标准 MCP 全链路测试
npm run benchmark        # 20 款真实宠粮与高危人食路演基准 (20/20)
npm run test:adversarial # 12 条红灯硬锁 Prompt 注入与民间偏方对抗测试 (12/12)
npm run test:longtail    # 50 项主流粮/ASPCA植物/人药/餐桌/个体体质全量回归 (50/50)
npm run test:mcp-client  # 外部第三方 MCP SDK 客户端端到端互操作实测 (8/8)
```

## 环境变量说明

| 环境变量 | 是否必填 | 用途 |
| :--- | :---: | :--- |
| `NODE_ENV` | 生产推荐 `production` | 生产环境强制开启严格 JWT 鉴权、隐藏内部配置与错误堆栈 |
| `AUTH_TOKEN_SECRET` | 生产必填（≥32位） | 服务端 HMAC-SHA256 会话签名密钥 |
| `ENABLE_WEB_UI` | 生产按需设为 `true` | 生产环境下是否托管 `server/public` 前端静态页面（与鉴权解耦） |
| `ALLOW_GUEST_SESSION` | 生产按需设为 `true` | 生产环境下是否允许免登录签发游客 JWT（仍强制走完整 Bearer 鉴权） |
| `DASHSCOPE_API_KEY` | 推荐（无 Key 可离线演示） | 阿里云百炼 Qwen-VL（识图/OCR）与 Qwen-Plus（自主 Tool Calling） |
| `AMAP_API_KEY` | 推荐（用于附近宠医） | 高德开放平台 Web 服务 Key，用于急诊卡实时检索附近 24h 宠物医院 |
| `CORS_ORIGIN` | 可选 | 额外允许的跨源域名（逗号分隔；默认已按白名单放行本站及官方托管域） |
| `AP_APP_ID` / `AP_APP_KEY` | 可选（小程序登录） | 支付宝开放平台应用 ID 与私钥，用于生产环境 `/api/auth/alipay-login` |
| `OFF_API_BASE` | 免 Key 开箱可用 | Open Pet Food Facts v3 开源宠粮条码库（内置 7 天缓存） |

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。分析结果基于公开配料与毒理规则，仅供日常喂养参考，不能替代执业兽医诊断。
