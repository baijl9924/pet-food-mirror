const express = require('express');
const config = require('../config/env');

const router = express.Router();

// 标准 WGS-84（浏览器 Geolocation）→ GCJ-02（高德坐标系）本地零耗时纠偏
function outOfChina(lat, lng) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}
function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}
function wgs84ToGcj02(lat, lng) {
  if (outOfChina(lat, lng)) return { lat, lng };
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLat, lng: lng + dLng };
}

function formatDistance(distRaw) {
  const m = Number(distRaw);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m < 1000) return `${Math.round(m)}m`;
  return `${(m / 1000).toFixed(1)}km`;
}

function pickPrimaryTel(telRaw) {
  if (!telRaw || Array.isArray(telRaw)) return '';
  const first = String(telRaw)
    .split(/[;；,，\s/]+/)
    .map((s) => s.replace(/[^\d+\-]/g, ''))
    .find((s) => s.length >= 7);
  return first || '';
}

function normalizePois(pois = []) {
  const seen = new Set();
  const list = [];
  for (const p of pois) {
    if (!p || !p.name || !p.location) continue;
    const key = `${p.name}|${p.location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const [lngStr, latStr] = String(p.location).split(',');
    const lng = Number(lngStr);
    const lat = Number(latStr);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const distM = Number(p.distance);
    const name = String(p.name).trim();
    const addr = typeof p.address === 'string' && p.address.trim() ? p.address.trim() : [p.pname, p.cityname, p.adname].filter(Boolean).join('');
    const tel = pickPrimaryTel(p.tel);
    const is24h = /24小时|24h|急诊|全天|夜间/i.test(`${name} ${p.type || ''}`);
    list.push({
      id: p.id || key,
      name,
      address: addr,
      city: typeof p.cityname === 'string' ? p.cityname : '',
      district: typeof p.adname === 'string' ? p.adname : '',
      tel,
      is_24h: is24h,
      distance_m: Number.isFinite(distM) && distM > 0 ? Math.round(distM) : null,
      distance_text: formatDistance(distM),
      lng,
      lat,
      amap_nav_url: `https://uri.amap.com/navigation?to=${lng},${lat},${encodeURIComponent(name)}&mode=car&callnative=1`,
      amap_marker_url: `https://uri.amap.com/marker?position=${lng},${lat}&name=${encodeURIComponent(name)}&callnative=1`,
    });
  }
  return list.slice(0, 5);
}

async function fetchAmapJson(url, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function extractClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = fwd || req.ip || '';
  const cleaned = raw.replace(/^::ffff:/, '');
  if (!cleaned || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|localhost)/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

// GET /api/vet/nearby?lat=...&lng=...&q=...
router.get('/nearby', async (req, res) => {
  const apiKey = config.amap?.apiKey || '';
  const fallbackSearchUrl = 'https://uri.amap.com/search?keyword=24%E5%B0%8F%E6%97%B6%E5%AE%A0%E7%89%A9%E5%8C%BB%E9%99%A2&callnative=1';
  if (!apiKey) {
    return res.json({
      ok: true,
      data: {
        configured: false,
        source: 'fallback_link',
        location_label: '',
        hospitals: [],
        fallback_search_url: fallbackSearchUrl,
      },
    });
  }

  const latNum = Number(req.query.lat);
  const lngNum = Number(req.query.lng);
  const qArea = String(req.query.q || '').trim().slice(0, 32);

  try {
    // 1. 手动输入区域/城市（如「杭州西湖」「北京朝阳」）→ 先地理编码取坐标，再按真实距离查周边宠物医院
    if (qArea) {
      const geoUrl = `https://restapi.amap.com/v3/geocode/geo?key=${encodeURIComponent(apiKey)}&address=${encodeURIComponent(qArea)}`;
      const geo = await fetchAmapJson(geoUrl);
      const loc = geo?.status === '1' && geo.geocodes?.[0]?.location ? geo.geocodes[0].location : null;
      if (loc) {
        const aroundUrl = `https://restapi.amap.com/v3/place/around?key=${encodeURIComponent(apiKey)}&location=${encodeURIComponent(loc)}&keywords=${encodeURIComponent('24小时宠物医院|宠物医院')}&radius=15000&sortrule=distance&offset=8&page=1`;
        const around = await fetchAmapJson(aroundUrl);
        const hospitals = normalizePois(around?.pois || []);
        if (hospitals.length > 0) {
          return res.json({
            ok: true,
            data: {
              configured: true,
              source: 'area_search',
              location_label: qArea,
              hospitals,
              fallback_search_url: `https://uri.amap.com/search?keyword=${encodeURIComponent(qArea + ' 24小时宠物医院')}&callnative=1`,
            },
          });
        }
      }
      const textUrl = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(apiKey)}&keywords=${encodeURIComponent(qArea + ' 24小时宠物医院')}&offset=6&page=1`;
      const textRes = await fetchAmapJson(textUrl);
      let hospitals = normalizePois(textRes?.pois || []);
      if (!hospitals.length) {
        const textUrl2 = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(apiKey)}&keywords=${encodeURIComponent(qArea + ' 宠物医院')}&offset=6&page=1`;
        const textRes2 = await fetchAmapJson(textUrl2);
        hospitals = normalizePois(textRes2?.pois || []);
      }
      return res.json({
        ok: true,
        data: {
          configured: true,
          source: 'area_search',
          location_label: qArea,
          hospitals,
          fallback_search_url: `https://uri.amap.com/search?keyword=${encodeURIComponent(qArea + ' 24小时宠物医院')}&callnative=1`,
        },
      });
    }

    // 2. 浏览器精准 GPS 定位（WGS-84 自动纠偏至高德 GCJ-02）→ 按真实距离由近到远返回附近宠物医院
    if (Number.isFinite(latNum) && Number.isFinite(lngNum) && Math.abs(latNum) > 0.1 && Math.abs(lngNum) > 0.1) {
      const gcj = wgs84ToGcj02(latNum, lngNum);
      const locStr = `${gcj.lng.toFixed(6)},${gcj.lat.toFixed(6)}`;
      const aroundUrl = `https://restapi.amap.com/v3/place/around?key=${encodeURIComponent(apiKey)}&location=${encodeURIComponent(locStr)}&keywords=${encodeURIComponent('24小时宠物医院|宠物医院')}&radius=12000&sortrule=distance&offset=8&page=1`;
      const around = await fetchAmapJson(aroundUrl);
      const hospitals = normalizePois(around?.pois || []);
      const cityLabel = hospitals[0]?.district || hospitals[0]?.city || '当前定位附近';
      return res.json({
        ok: true,
        data: {
          configured: true,
          source: 'gps',
          location_label: `${cityLabel}（已精准定位）`,
          hospitals,
          fallback_search_url: `https://uri.amap.com/search?keyword=24%E5%B0%8F%E6%97%B6%E5%AE%A0%E7%89%A9%E5%8C%BB%E9%99%A2&center=${encodeURIComponent(locStr)}&callnative=1`,
        },
      });
    }

    // 3. 免定位降级：通过高德 IP 定位识别用户所在城市，自动返回该市 24 小时宠物医院
    const clientIp = extractClientIp(req);
    const ipUrl = `https://restapi.amap.com/v3/ip?key=${encodeURIComponent(apiKey)}${clientIp ? `&ip=${encodeURIComponent(clientIp)}` : ''}`;
    const ipData = await fetchAmapJson(ipUrl);
    const city = typeof ipData?.city === 'string' && ipData.city.trim() ? ipData.city.trim() : '';
    const adcode = typeof ipData?.adcode === 'string' && ipData.adcode.trim() ? ipData.adcode.trim() : '';
    if (city || adcode) {
      const textUrl = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(apiKey)}&keywords=${encodeURIComponent('24小时宠物医院')}&city=${encodeURIComponent(adcode || city)}&citylimit=true&offset=6&page=1`;
      const textRes = await fetchAmapJson(textUrl);
      let hospitals = normalizePois(textRes?.pois || []);
      if (!hospitals.length) {
        const textUrl2 = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(apiKey)}&keywords=${encodeURIComponent('宠物医院')}&city=${encodeURIComponent(adcode || city)}&citylimit=true&offset=6&page=1`;
        const textRes2 = await fetchAmapJson(textUrl2);
        hospitals = normalizePois(textRes2?.pois || []);
      }
      return res.json({
        ok: true,
        data: {
          configured: true,
          source: 'ip_city',
          location_label: `${city}（按网络位置，可点定位或输区县更精准）`,
          hospitals,
          fallback_search_url: `https://uri.amap.com/search?keyword=${encodeURIComponent(city + ' 24小时宠物医院')}&callnative=1`,
        },
      });
    }

    return res.json({
      ok: true,
      data: {
        configured: true,
        source: 'need_area',
        location_label: '暂未获取到位置，请输入所在区县或点「重新定位」',
        hospitals: [],
        fallback_search_url: fallbackSearchUrl,
      },
    });
  } catch {
    return res.json({
      ok: true,
      data: {
        configured: true,
        source: 'error_fallback',
        location_label: '附近医院查询暂慢，可直接点高德地图查附近',
        hospitals: [],
        fallback_search_url: fallbackSearchUrl,
      },
    });
  }
});

module.exports = router;
