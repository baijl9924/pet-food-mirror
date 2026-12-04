App({
  globalData: {
    appId: '2021007131641235',
    apiBase: 'https://petfood.cc.cd',
    userId: 'alipay_demo_user',
    activePet: null,
    lastResult: null,
    lastRecipe: null,
  },
  onLaunch() {
    try {
      const cachedPet = my.getStorageSync({ key: 'active_pet' }).data;
      if (cachedPet) {
        this.globalData.activePet = cachedPet;
      }
    } catch (e) {
      console.warn('load active_pet failed', e);
    }
  },
  setActivePet(pet) {
    this.globalData.activePet = pet;
    try {
      my.setStorageSync({ key: 'active_pet', data: pet });
    } catch (e) {
      console.warn('save active_pet failed', e);
    }
  },
});
