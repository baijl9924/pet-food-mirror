const config = require('../config/env');
const store = require('../db/store');

/**
 * Open Pet Food Facts (ODbL 开源全球宠粮库，16,314+ 真实条码商品)
 * 1) v3 条码直查（带 7 天本地缓存）
 * 2) 实时关键词检索（支持按品牌/品名搜全球真实宠粮，带 10 分钟内存缓存）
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
  [/\bcorn\b/gi, 'corn(玉米)'],
  [/\bmaize\b/gi, 'maize(玉米)'],
  [/\bwheat\b/gi, 'wheat(小麦)'],
];

const ZH_BRAND_TO_OPFF_QUERY = {
  皇家: 'Royal Canin',
  渴望: 'Orijen',
  爱肯拿: 'Acana',
  冠能: 'Pro Plan',
  素力高: 'Solid Gold',
  法米娜: 'Farmina',
  百利: 'Instinct',
  巅峰: 'Ziwi',
  美士: 'Nutro',
  希尔思: 'Hills',
  希尔斯: 'Hills',
  伟嘉: 'Whiskas',
  宝路: 'Pedigree',
  珍致: 'Fancy Feast',
  喜跃: 'Friskies',
  西莎: 'Cesar',
  伊纳宝: 'Ciao',
  海洋之星: 'Fish4Dogs',
  纽翠斯: 'Nutrience',
  猫粮: 'cat food',
  狗粮: 'dog food',
  罐头: 'wet cat food',
};

const searchCache = new Map();
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

function enrichBilingualIngredients(text = '') {
  let out = String(text || '');
  for (const [re, replacement] of EN_TO_ZH_HINTS) {
    out = out.replace(re, replacement);
  }
  return out;
}

function mapSearchQueryForOpff(rawQuery = '') {
  const q = String(rawQuery || '').trim();
  if (!q) return '';
  for (const [zh, en] of Object.entries(ZH_BRAND_TO_OPFF_QUERY)) {
    if (q.includes(zh)) return en;
  }
  return q;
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
      opff_url: `https://world.openpetfoodfacts.org/product/${encodeURIComponent(cleanCode)}`,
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

/**
 * 实时关键词搜索 Open Pet Food Facts (ODbL 开源库 16,314+ 款真实扫码商品)
 */
async function searchOpenPetFoodFacts(rawQuery = '', { pageSize = 18 } = {}) {
  const mappedQuery = mapSearchQueryForOpff(rawQuery) || 'cat food';
  const safeSize = Math.min(30, Math.max(4, Number(pageSize) || 18));
  const cacheKey = `${mappedQuery.toLowerCase()}::${safeSize}`;

  const hit = searchCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < SEARCH_CACHE_TTL_MS) {
    return { ...hit.data, cache_hit: true };
  }

  const url =
    `https://world.openpetfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(mappedQuery)}` +
    `&search_simple=1&action=process&json=1&page_size=${safeSize}` +
    `&fields=code,product_name,product_name_zh,brands,ingredients_text,ingredients_text_en,ingredients_text_zh,categories,image_front_small_url`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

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
      return { ok: false, query: mappedQuery, total_remote: 0, products: [], error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    const rawList = Array.isArray(data.products) ? data.products : [];
    const products = rawList
      .filter((p) => p && p.code && (p.product_name || p.brands))
      .map((p) => {
        const rawIng = p.ingredients_text_zh || p.ingredients_text_en || p.ingredients_text || '';
        const name = (p.product_name_zh || p.product_name || p.brands || '未命名商品').trim();
        const brand = (p.brands || 'Open Pet Food Facts').split(',')[0].trim();
        return {
          id: `OPFF_${p.code}`,
          barcode: String(p.code),
          name: brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${brand} · ${name}` : name,
          brand,
          origin: '全球开源库',
          category: (p.categories || '开源条码录入商品').split(',')[0].trim(),
          ingredients_text: rawIng ? enrichBilingualIngredients(rawIng) : '',
          has_ingredients: Boolean(rawIng.trim()),
          image_url: p.image_front_small_url || '',
          opff_url: `https://world.openpetfoodfacts.org/product/${encodeURIComponent(p.code)}`,
          source: 'Open Pet Food Facts (ODbL)',
        };
      });

    // Prioritize items that actually have scanned ingredients_text
    products.sort((a, b) => Number(b.has_ingredients) - Number(a.has_ingredients));

    const payload = {
      ok: true,
      cache_hit: false,
      query: rawQuery,
      mapped_query: mappedQuery,
      total_remote: Number(data.count) || products.length,
      products,
    };
    searchCache.set(cacheKey, { ts: Date.now(), data: payload });
    if (searchCache.size > 120) {
      const oldestKey = searchCache.keys().next().value;
      searchCache.delete(oldestKey);
    }
    return payload;
  } catch (err) {
    return {
      ok: false,
      query: mappedQuery,
      total_remote: 0,
      products: [],
      error: err.name === 'AbortError' ? 'Open Pet Food Facts 接口响应超时' : err.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  lookupBarcode,
  searchOpenPetFoodFacts,
  enrichBilingualIngredients,
  mapSearchQueryForOpff,
};
