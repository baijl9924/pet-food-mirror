require('dotenv').config();

const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  dashscope: {
    apiKey: process.env.DASHSCOPE_API_KEY || '',
    baseUrl: (process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, ''),
    textModel: process.env.QWEN_TEXT_MODEL || 'qwen-plus',
    vlModel: process.env.QWEN_VL_MODEL || 'qwen3-vl-plus',
  },
  off: {
    apiBase: (process.env.OFF_API_BASE || 'https://world.openpetfoodfacts.org/api/v3/product').replace(/\/+$/, ''),
    userAgent: process.env.OFF_USER_AGENT || 'PetFoodMirror/1.0 (Alipay Agent)',
  },
  alipay: {
    env: process.env.AP_CURRENT_ENV || 'sandbox',
    appId: process.env.AP_APP_ID || '',
    appKey: process.env.AP_APP_KEY || '',
    pubKey: process.env.AP_PUB_KEY || '',
    notifyUrl: process.env.AP_NOTIFY_URL || '',
  },
  quota: {
    freeDailyScanLimit: Number(process.env.FREE_DAILY_SCAN_LIMIT || 3),
    freePetLimit: Number(process.env.FREE_PET_LIMIT || 1),
  },
};

module.exports = config;
