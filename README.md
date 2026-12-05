# 🐾 能喂吗 v6.0（猫狗禁食排雷与饮食安全 AI 助手 · 支付宝阿宝 / AHA / MCP）

面向猫狗宠物主的「一句话即用、3 秒出红绿灯结论」自主宠物食品安全智能体，深度对齐支付宝阿宝语音 / AI 眼镜、AHA 与标准 Streamable HTTP MCP Apps（SEP-1865）生态，全功能永久免费开放。

## 核心架构亮点
- **统一自然语言/多模态自主 Agent 内核（`POST /api/agent/chat`）**：支持 Qwen Function Calling 多步工具编排与 NDJSON 流式 `ThoughtChain` 输出，在缺物种/体重/误食时间时主动追问并生成一键快捷选项；未配置 `DASHSCOPE_API_KEY` 时自动降级为确定性多意图路由器，零配置即可体验完整流式工具调用链。
- **双层防幻觉毒理硬拦截（绝对不可降级）**：`server/src/rules/ruleEngine.js` + `toxic_rules.json`（90 条权威 ASPCA/兽医毒理规则）永远先于大模型执行并锁死 `RED` 与急救置顶红线，支持括号深度配料位次计算、严格否定窗口防绕过、繁简与 OCR 错字纠偏、过敏原同义词家族与医疗体质标签红灯升级。
- **标准 Streamable HTTP MCP Server + MCP Apps（`ALL /api/mcp`）**：基于 `@modelcontextprotocol/sdk` 注册 5 个工具（`pet_analyze_food`、`pet_generate_recipe`、`pet_lookup_barcode`、`pet_manage_profile`、`pet_emergency_triage_card`）、2 张 SEP-1865 `ui://` 交互卡片（红绿灯毒理急救卡、WSAVA 体重滑块克重调节卡）及 2 个标准 Prompt，全部工具输出面向阿宝语音/AI 眼镜的 `voice_summary_30s`（≤120 字 / ≤30 秒）。
- **支付宝生态 Human-in-the-Loop 可信闭环**：提供免费公益的「24h 合作宠医急诊连线导诊确认卡」与「支付宝小程序档案授权同步确认卡」，严格由用户本人点击确认，绝无模拟支付或自动扣款。
- **Ant Design X RICH 范式对话式界面**：重构 [server/public/index.html](server/public/index.html) 为顶部宠物上下文胶囊 + Welcome/Prompts + 流式 ThoughtChain + 对话内交互业务卡 + 底部多模态 Sender，彻底去除传统表单感。
- **对外交付标准 `skill/SKILL.md`**：附带正反触发边界、完整参数 Schema、AHA 跨端语音规范与 12 条意图触发自测集（[skill/evals/evals.json](skill/evals/evals.json)）。

## 快速启动

```bash
cd server
cp .env.example .env
npm install
npm start
# 浏览器打开 http://localhost:3000/ 即可体验对话式智能体
# 标准 MCP 端点：http://localhost:3000/api/mcp
```

## 自动化测试与 20 款商品路演基准

```bash
cd server
npm test           # 毒理防误杀/防绕过 + Token 鉴权 + 自主 Agent 流式/追问 + 标准 MCP/ui:// 回归测试
npm run benchmark  # 20 款真实猫狗粮与高危人食路演准确率压测 (20/20)
```

## 环境变量说明

| 环境变量 | 是否必填 | 用途 |
| :--- | :---: | :--- |
| `AUTH_TOKEN_SECRET` | 生产必填（≥32位） | 服务端 HMAC-SHA256 会话签名密钥 |
| `DASHSCOPE_API_KEY` | 推荐（无 Key 可离线演示） | 阿里云百炼 Qwen-VL（OCR/识图）与 Qwen-Plus（自主 Tool Calling），未配时自动走确定性规则意图规划器 |
| `AP_APP_ID` / `AP_APP_KEY` | 可选（小程序登录） | 支付宝开放平台应用 ID 与私钥，用于生产环境 `/api/auth/alipay-login` |
| `OFF_API_BASE` | 免 Key 开箱可用 | Open Pet Food Facts v3 开源宠粮条码库（内置 7 天缓存） |
