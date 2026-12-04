require('dotenv').config();

const aiApiKey = process.env.AI_API_KEY || process.env.DASHSCOPE_API_KEY || '';
const aiBaseUrl = (
  process.env.AI_BASE_URL ||
  process.env.DASHSCOPE_BASE_URL ||
  'https://dashscope.aliyuncs.com/compatible-mode/v1'
).replace(/\/+$/, '');
const aiTextModel = process.env.AI_TEXT_MODEL || process.env.QWEN_TEXT_MODEL || 'qwen-plus';
const aiVlModel = process.env.AI_VL_MODEL || process.env.QWEN_VL_MODEL || 'qwen3-vl-plus';
const aiProvider =
  process.env.AI_PROVIDER ||
  (aiBaseUrl.includes('opencode.ai')
    ? 'opencode'
    : aiBaseUrl.includes('dashscope.aliyuncs.com')
    ? 'dashscope'
    : 'openai_compatible');

const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  dashscope: {
    provider: aiProvider,
    apiKey: aiApiKey,
    baseUrl: aiBaseUrl,
    textModel: aiTextModel,
    vlModel: aiVlModel,
  },
  ai: {
    provider: aiProvider,
    apiKey: aiApiKey,
    baseUrl: aiBaseUrl,
    textModel: aiTextModel,
    vlModel: aiVlModel,
  },
  off: {
    apiBase: (process.env.OFF_API_BASE || 'https://world.openpetfoodfacts.org/api/v3/product').replace(/\/+$/, ''),
    userAgent: process.env.OFF_USER_AGENT || 'PetFoodMirror/1.0 (Alipay Agent)',
  },
  alipay: {
    env: process.env.AP_CURRENT_ENV || 'sandbox',
    appId: process.env.AP_APP_ID || '2021007131641235',
    appKey: process.env.AP_APP_KEY || '',
  },
  amap: {
    apiKey: process.env.AMAP_API_KEY || '',
  },
};

module.exports = config;
