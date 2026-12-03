const { request, compressAndReadBase64 } = require('../../utils/api');

const TAG_NAMES = ['易软便', '玻璃胃', '泌尿结石', '肾病', '胰腺炎', '糖尿病', '肥胖', '已绝育', '挑食'];

function buildTagList(selected = []) {
  const set = new Set(selected);
  return TAG_NAMES.map((name) => ({ name, selected: set.has(name) }));
}

Page({
  data: {
    pets: [],
    pet_id: null,
    species: 'cat',
    breed: '中华田园猫',
    life_stage: 'adult',
    body_condition: '标准',
    weight_kg: '',
    allergensText: '',
    allHealthTags: buildTagList([]),
    source: 'manual',
    editableHint: '',
    identifying: false,
    saving: false,
  },

  async onShow() {
    await this.loadPets();
  },

  async loadPets() {
    const app = getApp();
    try {
      const res = await request('/api/pet/profile', 'GET');
      const pets = res.data || [];
      this.setData({ pets });
      const current = app.globalData.activePet || pets[0];
      if (current) {
        const matched = pets.find((p) => p.pet_id === current.pet_id) || pets[0];
        if (matched) this.fillForm(matched);
      }
    } catch {
      const pet = app.globalData.activePet;
      if (pet) this.fillForm(pet);
    }
  },

  fillForm(pet) {
    this.setData({
      pet_id: pet.pet_id,
      species: pet.species || 'cat',
      breed: pet.breed || '',
      life_stage: pet.life_stage || 'adult',
      body_condition: pet.body_condition || '标准',
      weight_kg: pet.weight_kg ? String(pet.weight_kg) : '',
      allergensText: (pet.allergens || []).join('、'),
      allHealthTags: buildTagList(pet.health_tags || []),
      source: pet.source || 'manual',
    });
  },

  onSwitchPet(e) {
    const id = e.currentTarget.dataset.id;
    const target = this.data.pets.find((p) => p.pet_id === id);
    if (target) {
      getApp().setActivePet(target);
      this.fillForm(target);
      my.showToast({ content: `已切换至 ${target.breed}` });
    }
  },

  onNewPet() {
    this.setData({
      pet_id: null,
      species: 'cat',
      breed: '',
      life_stage: 'adult',
      body_condition: '标准',
      weight_kg: '',
      allergensText: '',
      allHealthTags: buildTagList([]),
      editableHint: '',
      source: 'manual',
    });
  },

  onSelectSpecies(e) { this.setData({ species: e.currentTarget.dataset.val }); },
  onSelectStage(e) { this.setData({ life_stage: e.currentTarget.dataset.val }); },
  onSelectBody(e) { this.setData({ body_condition: e.currentTarget.dataset.val }); },
  onInputBreed(e) { this.setData({ breed: e.detail.value }); },
  onInputWeight(e) { this.setData({ weight_kg: e.detail.value }); },
  onInputAllergens(e) { this.setData({ allergensText: e.detail.value }); },

  onToggleHealthTag(e) {
    const name = e.currentTarget.dataset.name;
    const next = this.data.allHealthTags.map((t) => (t.name === name ? { ...t, selected: !t.selected } : t));
    this.setData({ allHealthTags: next });
  },

  onIdentifyByPhoto() {
    my.chooseImage({
      count: 1,
      sizeType: ['compressed'],
      sourceType: ['camera', 'album'],
      success: async (res) => {
        const path = res.apFilePaths && res.apFilePaths[0];
        if (!path) return;
        this.setData({ identifying: true });
        try {
          const base64 = await compressAndReadBase64(path);
          const apiRes = await request('/api/pet/identify', 'POST', { image_base64: base64 });
          const d = apiRes.data;
          this.setData({
            species: d.species || 'cat',
            breed: d.breed || '',
            life_stage: d.life_stage || 'adult',
            body_condition: d.body_condition || '标准',
            weight_kg: d.estimated_weight_kg ? String(d.estimated_weight_kg) : '',
            source: 'ai_vision_confirmed',
            editableHint: d.editable_hint || 'AI 预估，点选即可修改',
          });
        } catch (err) {
          my.showToast({ content: err.error || '识别失败，请手动选择' });
        } finally {
          this.setData({ identifying: false });
        }
      },
    });
  },

  async onSaveProfile() {
    const app = getApp();
    this.setData({ saving: true });
    try {
      const allergens = (this.data.allergensText || '')
        .split(/[、,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const health_tags = this.data.allHealthTags.filter((t) => t.selected).map((t) => t.name);

      const res = await request('/api/pet/profile', 'POST', {
        pet_id: this.data.pet_id || undefined,
        species: this.data.species,
        breed: this.data.breed,
        life_stage: this.data.life_stage,
        body_condition: this.data.body_condition,
        weight_kg: this.data.weight_kg ? Number(this.data.weight_kg) : undefined,
        allergens,
        health_tags,
        source: this.data.source,
      });

      app.setActivePet(res.data);
      my.showToast({ content: '档案已保存' });
      my.navigateBack();
    } catch (err) {
      my.alert({ title: '提示', content: err.error || '保存失败' });
    } finally {
      this.setData({ saving: false });
    }
  },

  onDeletePet() {
    const id = this.data.pet_id;
    if (!id) return;
    my.confirm({
      title: '确认删除档案？',
      content: '删除后该宠物的过敏原与饮食记忆将一并清除。',
      success: async (c) => {
        if (!c.confirm) return;
        try {
          await request(`/api/pet/profile/${id}`, 'DELETE');
          const app = getApp();
          if (app.globalData.activePet && app.globalData.activePet.pet_id === id) {
            app.setActivePet(null);
          }
          my.showToast({ content: '已删除' });
          this.onNewPet();
          await this.loadPets();
        } catch (err) {
          my.alert({ title: '删除失败', content: err.error || '请稍后重试' });
        }
      },
    });
  },
});
