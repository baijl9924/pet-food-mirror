function getApiBase() {
  const app = typeof getApp === 'function' ? getApp() : null;
  return (app && app.globalData && app.globalData.apiBase) || 'http://localhost:3000';
}

function getStoredToken() {
  try {
    return my.getStorageSync({ key: 'pfm_token' }).data || '';
  } catch {
    return '';
  }
}

function saveStoredToken(token) {
  try {
    my.setStorageSync({ key: 'pfm_token', data: token });
  } catch {
    // ignore
  }
}

function rawRequest(path, method = 'GET', data = {}, token = '') {
  const headers = { 'Content-Type': 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Promise((resolve, reject) => {
    my.request({
      url: `${getApiBase()}${path}`,
      method,
      data,
      headers,
      timeout: 30000,
      success(res) {
        if (res.status >= 200 && res.status < 300) {
          resolve(res.data);
        } else {
          reject({ status: res.status, ...(res.data || { error: `请求失败 (${res.status})` }) });
        }
      },
      fail(err) {
        reject({ status: 0, code: 'NETWORK_ERROR', error: err.errorMessage || '网络开小差了，请检查网络后重试' });
      },
    });
  });
}

/**
 * 自动获取服务端签名会话 Token（优先支付宝 auth_code 静默登录，模拟器兜底游客会话）
 */
async function ensureAuthToken() {
  const existing = getStoredToken();
  if (existing) return existing;

  try {
    const authRes = await new Promise((resolve, reject) => {
      if (typeof my.getAuthCode !== 'function') return reject(new Error('no_auth_code'));
      my.getAuthCode({
        scopes: 'auth_base',
        success: resolve,
        fail: reject,
      });
    });
    if (authRes && authRes.authCode) {
      const loginRes = await rawRequest('/api/auth/alipay-login', 'POST', { auth_code: authRes.authCode });
      if (loginRes && loginRes.data && loginRes.data.token) {
        saveStoredToken(loginRes.data.token);
        return loginRes.data.token;
      }
    }
  } catch {
    // 模拟器或未配置开放平台时自动降级游客会话
  }

  const guestRes = await rawRequest('/api/auth/guest', 'POST', {});
  const token = guestRes && guestRes.data && guestRes.data.token;
  if (token) saveStoredToken(token);
  return token || '';
}

async function request(path, method = 'GET', data = {}) {
  const token = await ensureAuthToken();
  try {
    return await rawRequest(path, method, data, token);
  } catch (err) {
    // Token 过期时自动重签一次
    if (err && err.status === 401) {
      saveStoredToken('');
      const freshToken = await ensureAuthToken();
      return rawRequest(path, method, data, freshToken);
    }
    throw err;
  }
}

/**
 * 拍照/相册图片先压缩再转 Base64，彻底解决真机原图直传触发 413 爆包
 */
function compressAndReadBase64(filePath) {
  return new Promise((resolve, reject) => {
    const readFile = (targetPath) => {
      const fs = my.getFileSystemManager();
      fs.readFile({
        filePath: targetPath,
        encoding: 'base64',
        success: (res) => {
          // 约 2.6MB Base64 对应 ~2MB 图片，确保远低于服务端 4MB 限制
          if (res.data && res.data.length > 2.8 * 1024 * 1024) {
            return reject({ code: 'IMAGE_TOO_LARGE', error: '图片体积仍然偏大，请拉近对准配料表局部重新拍摄。' });
          }
          resolve(res.data);
        },
        fail: (err) => reject(err),
      });
    };

    if (typeof my.compressImage === 'function') {
      my.compressImage({
        apFilePaths: [filePath],
        compressLevel: 1,
        success: (compRes) => {
          const compressed = (compRes.apFilePaths && compRes.apFilePaths[0]) || filePath;
          readFile(compressed);
        },
        fail: () => readFile(filePath),
      });
    } else {
      readFile(filePath);
    }
  });
}

module.exports = {
  request,
  ensureAuthToken,
  compressAndReadBase64,
};
