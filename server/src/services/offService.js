const config = require('../config/env');
const store = require('../db/store');

/**
 * Open Pet Food Facts v3 条码查询封装 v3
 * 升级：就地同位附加中文双语对照（不再拼在末尾污染配料位次）
 */
const EN_TO_ZH_HINTS = [
  [/\bmeat and animal derivatives\b/gi, 'meat and animal derivatives(肉类及动物副产品)'],
  [/\banimal by-products?\b/gi, 'animal by-products(动物副产品)'],
  [/\bpoultry by-products?\b/gi, 'poultry by-products(禽肉副产品)'],
  [/\bcarrageenan\b/gi, 'carrageenan(卡拉胶)'],
  [/\bxylitol\b/gi, 'xylitol(木糖醇)'],
  [/\bonion powder\b/gi, 'onion powder(洋葱粉)'],
  [/\bgarlic powder\b/gi, 'garlic powder(大蒜粉)'],
  [/\bpropylene glycol\b/gi, 'propylene glycol(丙二醇)'],
  [/\bethoxyquin\b/gi, 'ethoxyquin(乙氧基喹啉)'],
  [/\bsodium nitrite\b/gi, 'sodium nitrite(亚硝酸钠)'],
  [/\btaurine\b/gi, 'taurine(牛磺酸)'],
  [/\bsalmon oil\b/gi, 'salmon oil(三文鱼油)'],
];

function enrichBilingualIngredients(text = '') {
  let out = String(text || '');
  for (const [re, replacement] of EN_TO_ZH_HINTS) {
    out = out.replace(re, replacement);
  }
  return out;
}

async function lookupBarcode(barcode) {
  const cleanCode = String(barcode || '').replace(/[^0-9A-Za-z]/g, '').trim();
  if (!cleanCode || cleanCode.length < 6) {
    return { found: false, reason: 'invalid_barcode' };
  }

  const cached = store.getCachedOffProduct(cleanCode);
  if (cached) {
    return { ...cached, cache_hit: true };
  }

  const url = `${config.off.apiBase}/${encodeURIComponent(cleanCode)}.json`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': config.off.userAgent,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      return { found: false, status: res.status, barcode: cleanCode };
    }

    const data = await res.json();
    const product = data && data.product;
    if (!product || data.status === 'failure') {
      return { found: false, barcode: cleanCode };
    }

    const rawIngredients =
      product.ingredients_text_zh ||
      product.ingredients_text_en ||
      product.ingredients_text ||
      '';

    const result = {
      found: true,
      cache_hit: false,
      source: 'open_pet_food_facts',
      barcode: cleanCode,
      product_name: product.product_name_zh || product.product_name || '未知宠粮产品',
      brands: product.brands || '',
      ingredients_text: enrichBilingualIngredients(rawIngredients),
      categories: product.categories || '',
      image_url: product.image_front_small_url || product.image_url || '',
    };

    await store.setCachedOffProduct(cleanCode, result);
    return result;
  } catch (err) {
    return {
      found: false,
      barcode: cleanCode,
      error: err.name === 'AbortError' ? 'timeout' : err.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  lookupBarcode,
  enrichBilingualIngredients,
};
