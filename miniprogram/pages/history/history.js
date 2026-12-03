const { request } = require('../../utils/api');

Page({
  data: {
    items: [],
  },

  async onShow() {
    try {
      const res = await request('/api/food/history?limit=30', 'GET');
      this.setData({ items: res.data || [] });
    } catch {
      this.setData({ items: [] });
    }
  },
});
