const { request, compressAndReadBase64 } = require('../../utils/api');

const STAGE_MAP = {
  kitten_puppy: '幼年',
  adult: '成年',
  senior: '老年',
};

Page({
  data: {
    activePet: null,
    stageLabel: '成年',
    queryText: '',
    recipeInput: '',
    quotaText: '今日免费额度加载中...',
    isPro: false,
    loading: false,
  },

  onShow() {
    const app = getApp();
    const pet = app.globalData.activePet;
    this.setData({
      activePet: pet,
      stageLabel: pet ? STAGE_MAP[pet.life_stage] || '成年' : '成年',
    });
    this.refreshQuota();
  },

  async refreshQuota() {
    try {
      const res = await request('/api/billing/status', 'GET');
      const q = res.data;
      let text = `今日免费余 ${q.free_remaining_today}/${q.free_daily_limit} 次`;
      if (q.is_pro) text = '👑 月卡会员 · 无限扫描 + 多宠档案';
      else if (q.remaining_times > 0) text = `⚡ 按次加油包剩余 ${q.remaining_times} 次`;
      this.setData({ quotaText: text, isPro: Boolean(q.is_pro) });
    } catch {
      this.setData({ quotaText: '每日免费 3 次拍配料/查禁忌' });
    }
  },

  goProfile() {
    my.navigateTo({ url: '/pages/profile/profile' });
  },

  goHistory() {
    my.navigateTo({ url: '/pages/history/history' });
  },

  onInputText(e) {
    this.setData({ queryText: e.detail.value });
  },

  onInputRecipe(e) {
    this.setData({ recipeInput: e.detail.value });
  },

  async onOpenUpgrade() {
    my.showActionSheet({
      title: '升级照妖镜会员（支付宝收银台）',
      items: ['月卡会员 ¥19.90 / 30天（无限次+多宠）', '按次加油包 ¥9.90 / 10次'],
      success: async (res) => {
        if (res.index === -1) return;
        const planId = res.index === 0 ? 'monthly_pro' : 'times_10';
        try {
          my.showLoading({ content: '正在拉起支付宝...' });
          const orderRes = await request('/api/billing/order', 'POST', { plan_id: planId });
          const order = orderRes.data;
          my.hideLoading();
          if (order.mode === 'alipay_mcp_ready' && order.trade_no && typeof my.tradePay === 'function') {
            my.tradePay({
              tradeNO: order.trade_no,
              success: () => {
                my.showToast({ content: '支付完成，正在同步权益' });
                this.refreshQuota();
              },
              fail: () => my.showToast({ content: '已取消支付' }),
            });
          } else {
            my.confirm({
              title: '确认支付（沙箱演示）',
              content: `${order.plan.name}（¥${order.plan.price_cny}）\n单号：${order.out_trade_no}`,
              confirmButtonText: '模拟支付成功',
              cancelButtonText: '取消',
              success: async (c) => {
                if (!c.confirm) return;
                await request('/api/billing/mock-confirm', 'POST', { out_trade_no: order.out_trade_no });
                my.showToast({ content: '权益已生效' });
                this.refreshQuota();
              },
            });
          }
        } catch (err) {
          my.hideLoading();
          my.alert({ title: '提示', content: err.error || '创建订单失败' });
        }
      },
    });
  },

  async runAnalyze(payload) {
    const app = getApp();
    this.setData({ loading: true });
    my.showLoading({ content: '照妖镜解析中...' });
    try {
      const res = await request('/api/food/analyze', 'POST', {
        ...payload,
        pet_id: app.globalData.activePet ? app.globalData.activePet.pet_id : undefined,
      });
      app.globalData.lastResult = res.data;
      app.globalData.lastRecipe = null;
      my.navigateTo({ url: '/pages/result/result?mode=analyze' });
    } catch (err) {
      if (err.code === 'QUOTA_EXCEEDED' || err.status === 402) {
        this.onOpenUpgrade();
      } else if (err.code === 'BARCODE_NOT_FOUND' || err.status === 404) {
        my.confirm({
          title: '开源库暂未收录该条码',
          content: '国产或小众粮直接拍背面配料表即可秒出红绿灯（本次未扣次数）。',
          confirmButtonText: '直接拍配料表',
          cancelButtonText: '取消',
          success: (c) => {
            if (c.confirm) this.onTakeFoodPhoto();
          },
        });
      } else if (err.code === 'OCR_EMPTY' || err.status === 422) {
        my.confirm({
          title: '配料表不够清晰',
          content: err.error || '请拉近对准配料表重新拍摄（本次未扣次数）。',
          confirmButtonText: '重新拍摄',
          cancelButtonText: '取消',
          success: (c) => {
            if (c.confirm) this.onTakeFoodPhoto();
          },
        });
      } else {
        my.alert({ title: '提示', content: err.error || '解析失败，请重试。' });
      }
    } finally {
      this.setData({ loading: false });
      my.hideLoading();
    }
  },

  onTakeFoodPhoto() {
    my.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['camera', 'album'],
      success: async (res) => {
        const path = res.apFilePaths && res.apFilePaths[0];
        if (!path) return;
        try {
          const base64 = await compressAndReadBase64(path);
          this.runAnalyze({ image_base64: base64 });
        } catch (e) {
          my.alert({ title: '图片处理失败', content: e.error || '请重新拍摄配料表局部' });
        }
      },
    });
  },

  onScanBarcode() {
    my.scan({
      type: 'bar',
      success: (res) => {
        if (res.code) {
          this.runAnalyze({ barcode: res.code });
        }
      },
    });
  },

  onAskText() {
    const text = (this.data.queryText || '').trim();
    if (!text) {
      my.showToast({ content: '请输入食物名称或配料表' });
      return;
    }
    this.runAnalyze({ text });
  },

  async onGenerateRecipe() {
    const raw = (this.data.recipeInput || '').trim();
    if (!raw) {
      my.showToast({ content: '请输入家里现有食材' });
      return;
    }
    const app = getApp();
    this.setData({ loading: true });
    my.showLoading({ content: '排雷并测算克重...' });
    try {
      const res = await request('/api/recipe/quick', 'POST', {
        pet_id: app.globalData.activePet ? app.globalData.activePet.pet_id : undefined,
        ingredients: raw,
      });
      app.globalData.lastRecipe = res.data;
      app.globalData.lastResult = null;
      this.refreshQuota();
      my.navigateTo({ url: '/pages/result/result?mode=recipe' });
    } catch (err) {
      if (err.code === 'QUOTA_EXCEEDED' || err.status === 402) {
        this.onOpenUpgrade();
      } else {
        my.alert({ title: '提示', content: err.error || '食谱生成失败' });
      }
    } finally {
      this.setData({ loading: false });
      my.hideLoading();
    }
  },
});
