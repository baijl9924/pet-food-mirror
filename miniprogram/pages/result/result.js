const { request } = require('../../utils/api');

const BADGE_MAP = {
  GREEN: '🟢 绿灯 · 放心吃',
  YELLOW: '🟡 黄灯 · 少吃或注意',
  RED: '🔴 红灯 · 绝对不能吃',
};

Page({
  data: {
    mode: 'analyze',
    result: null,
    recipe: null,
    levelBadge: '',
  },

  async onLoad(query) {
    const app = getApp();
    const mode = (query && query.mode) || 'analyze';
    const result = app.globalData.lastResult;
    const recipe = app.globalData.lastRecipe;
    this.setData({
      mode,
      result,
      recipe,
      levelBadge: result ? BADGE_MAP[result.level] || '' : '',
    });

    // 若本次触发了轻记忆自动入库，静默刷新本地缓存的 activePet
    if (result && result.pet_context && result.pet_context.memory_updated && result.pet_context.pet_id) {
      try {
        const res = await request(`/api/pet/profile?pet_id=${result.pet_context.pet_id}`, 'GET');
        if (res && res.data) {
          app.setActivePet(res.data);
        }
      } catch {
        // ignore
      }
    }
  },

  goBack() {
    my.navigateBack();
  },
});
