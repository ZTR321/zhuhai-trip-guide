import {
  wgs84ToGcj02,
  formatLegMeta,
  buildAmapNavUrl,
  computeChecklistStats,
} from './core/geo-engine.js';
import {
  GS_STEPS,
  GS_EXTRA_POIS,
  GS_REAL_COASTLINE,
  CL_STEPS,
  CL_EXTRA_POIS,
  CL_LAKE_POLYGON,
  OV_HUBS,
  CHECKLIST_DATA,
} from './data/trip-data.js';
import { TripMapController, BASE_MODE_META } from './map-renderer.js';

const LS_KEY_V3 = 'zhuhai_trip_checklist_2026_v3';
const LS_KEY_V2 = 'zhuhai_trip_checklist_2026_v2';

const state = {
  tab: 'guishan',
  gs: { idx: 0, filter: 'all', timer: null },
  cl: { idx: 0, timer: null },
  ov: { idx: 0 },
};

// ============================================================
// TOAST & CLIPBOARD
// ============================================================
let toastTimer = null;
function showToast(msg, durationMs = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.hidden = true;
  }, durationMs);
}

async function copyText(text, label) {
  const value = String(text || '');
  if (!value) return;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      showToast(`✅ 已复制「${label || value}」，去高德/微信粘贴即可`);
      return;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast(`✅ 已复制「${label || value}」`);
  } catch {
    showToast(`搜店词：${value}`);
  }
}

function formatCoordReadout(lat, lng, mode) {
  if (mode === 'osm' || mode === 'svg') {
    return `WGS-84 实测：${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  }
  const [gLat, gLng] = wgs84ToGcj02(lat, lng);
  return `GCJ-02 高德坐标：${gLat.toFixed(6)}, ${gLng.toFixed(6)}`;
}

// ============================================================
// MAP CONTROLLERS
// ============================================================
const controllers = {};

function syncModeButtons(mapKey, mode) {
  document.querySelectorAll(`.seg-btn[data-map="${mapKey}"]`).forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  const badge = document.getElementById(`${mapKey}-coord-mode`);
  if (badge && BASE_MODE_META[mode]) {
    badge.textContent = BASE_MODE_META[mode].coordTag;
  }
  if (mapKey === 'gs') renderGuideCard('gs');
  if (mapKey === 'cl') renderGuideCard('cl');
  if (mapKey === 'ov') renderOvDetail();
}

controllers.gs = new TripMapController({
  kind: 'gs',
  stageWrapEl: document.getElementById('wrap-gs'),
  leafletEl: document.getElementById('leaflet-gs'),
  svgStageEl: document.getElementById('svg-stage-gs'),
  statusEl: document.getElementById('status-gs'),
  items: GS_STEPS,
  extraPois: GS_EXTRA_POIS,
  polygon: GS_REAL_COASTLINE,
  initialMode: 'amap_road',
  onSelect: (idx) => {
    stopPlay('gs');
    selectStep('gs', idx, true);
  },
  onToast: showToast,
});
controllers.gs.onModeChange = (mode) => syncModeButtons('gs', mode);

controllers.cl = new TripMapController({
  kind: 'cl',
  stageWrapEl: document.getElementById('wrap-cl'),
  leafletEl: document.getElementById('leaflet-cl'),
  svgStageEl: document.getElementById('svg-stage-cl'),
  statusEl: document.getElementById('status-cl'),
  items: CL_STEPS,
  extraPois: CL_EXTRA_POIS,
  polygon: CL_LAKE_POLYGON,
  initialMode: 'amap_road',
  onSelect: (idx) => {
    stopPlay('cl');
    selectStep('cl', idx, true);
  },
  onToast: showToast,
});
controllers.cl.onModeChange = (mode) => syncModeButtons('cl', mode);

controllers.ov = new TripMapController({
  kind: 'ov',
  stageWrapEl: document.getElementById('wrap-ov'),
  leafletEl: document.getElementById('leaflet-ov'),
  svgStageEl: document.getElementById('svg-stage-ov'),
  statusEl: document.getElementById('status-ov'),
  items: OV_HUBS,
  extraPois: [],
  polygon: null,
  initialMode: 'amap_road',
  onSelect: (idx) => {
    selectOvHub(idx, true);
  },
  onToast: showToast,
});
controllers.ov.onModeChange = (mode) => syncModeButtons('ov', mode);

// ============================================================
// STEP GUIDE RENDERING (GS / CL)
// ============================================================
function getSteps(key) {
  return key === 'gs' ? GS_STEPS : CL_STEPS;
}

function renderStepStrip(key) {
  const steps = getSteps(key);
  const strip = document.getElementById(`${key}-step-strip`);
  if (!strip) return;
  strip.innerHTML = '';

  steps.forEach((step, idx) => {
    const isAct = state[key].idx === idx;
    const isDim =
      key === 'gs' &&
      state.gs.filter !== 'all' &&
      step.id !== 1 &&
      step.group !== state.gs.filter;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `step-pill${isAct ? ' active' : ''}${isDim ? ' is-dimmed' : ''}`;
    btn.dataset.stepIdx = String(idx);

    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(step.id);

    const label = document.createElement('span');
    label.textContent = step.shortName;

    btn.append(num, label);
    btn.addEventListener('click', () => {
      stopPlay(key);
      selectStep(key, idx, true);
    });
    strip.appendChild(btn);
  });

  const activePill = strip.querySelector('.step-pill.active');
  if (activePill && typeof activePill.scrollIntoView === 'function') {
    activePill.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

function renderGuideCard(key) {
  const steps = getSteps(key);
  const idx = state[key].idx;
  const step = steps[idx];
  if (!step) return;

  const ctrl = controllers[key];
  document.getElementById(`${key}-badge`).textContent = `${step.badge} · ${idx + 1}/${steps.length}`;
  document.getElementById(`${key}-time`).textContent = step.time;
  document.getElementById(`${key}-title`).textContent = step.title;
  document.getElementById(`${key}-gps`).textContent = formatCoordReadout(step.lat, step.lng, ctrl.mode);
  document.getElementById(`${key}-walk`).textContent = step.walk;
  document.getElementById(`${key}-play`).textContent = step.play;
  document.getElementById(`${key}-tip`).textContent = step.tip;

  const navBtn = document.getElementById(`${key}-nav-btn`);
  navBtn.href = buildAmapNavUrl(step.lat, step.lng, step.searchKey || step.shortName);

  const legBar = document.getElementById(`${key}-next-leg`);
  legBar.innerHTML = '';
  const next = steps[idx + 1];
  if (next && step.nextMode) {
    const meta = formatLegMeta(step, next, step.nextMode);
    const span = document.createElement('span');
    span.textContent = `下一站 → ${next.shortName}（${meta ? meta.text : ''}）`;
    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'next-leg-btn';
    jumpBtn.textContent = '下一站 ▶';
    jumpBtn.addEventListener('click', () => {
      stopPlay(key);
      selectStep(key, idx + 1, true);
    });
    legBar.append(span, jumpBtn);
  } else {
    const doneSpan = document.createElement('span');
    doneSpan.textContent =
      key === 'gs'
        ? '🏁 已到桂山岛终点站！17:15 直达横琴码头 →'
        : '🎆 已到长隆压轴终站！20:00 烟花秀完美收官';
    legBar.appendChild(doneSpan);
  }
}

function selectStep(key, idx, fly = false) {
  const steps = getSteps(key);
  const wrapped = ((idx % steps.length) + steps.length) % steps.length;
  state[key].idx = wrapped;
  controllers[key].setActiveIndex(wrapped, { fly });
  renderStepStrip(key);
  renderGuideCard(key);
}

// ============================================================
// AUTO PLAY
// ============================================================
function stopPlay(key) {
  if (state[key].timer) {
    window.clearInterval(state[key].timer);
    state[key].timer = null;
  }
  const btn = document.getElementById(`${key}-play-btn`);
  if (btn) {
    btn.textContent = '▶ 自动演示';
    btn.classList.remove('is-playing');
  }
}

function togglePlay(key) {
  if (state[key].timer) {
    stopPlay(key);
    return;
  }
  const btn = document.getElementById(`${key}-play-btn`);
  if (btn) {
    btn.textContent = '⏸ 暂停演示';
    btn.classList.add('is-playing');
  }
  state[key].timer = window.setInterval(() => {
    selectStep(key, state[key].idx + 1, true);
  }, 3200);
}

// ============================================================
// OVERVIEW HUBS (A - F)
// ============================================================
function renderOvStrip() {
  const strip = document.getElementById('ov-step-strip');
  if (!strip) return;
  strip.innerHTML = '';
  OV_HUBS.forEach((hub, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `step-pill${state.ov.idx === idx ? ' active' : ''}`;

    const badge = document.createElement('span');
    badge.className = 'num';
    badge.textContent = hub.code;

    const text = document.createElement('span');
    text.textContent = `${hub.emoji} ${hub.name.replace(/（.*?）/g, '')}`;

    btn.append(badge, text);
    btn.addEventListener('click', () => selectOvHub(idx, true));
    strip.appendChild(btn);
  });
}

function renderOvDetail() {
  const hub = OV_HUBS[state.ov.idx];
  if (!hub) return;
  const next = OV_HUBS[(state.ov.idx + 1) % OV_HUBS.length];
  document.getElementById('ov-leg-chip').textContent = `下段 ${hub.code}→${next.code}：${hub.legLabel}`;
  document.getElementById('ov-gps').textContent = formatCoordReadout(hub.lat, hub.lng, controllers.ov.mode);
  // hub.detail 来自本地静态 trip-data.js，含 <strong> 排版强调
  document.getElementById('ov-detail-text').innerHTML = hub.detail;
  document.getElementById('ov-nav-btn').href = buildAmapNavUrl(hub.lat, hub.lng, hub.searchKey || hub.name);
}

function selectOvHub(idx, fly = false) {
  const safe = ((idx % OV_HUBS.length) + OV_HUBS.length) % OV_HUBS.length;
  state.ov.idx = safe;
  controllers.ov.setActiveIndex(safe, { fly });
  renderOvStrip();
  renderOvDetail();
}

// ============================================================
// TABS & DEEP JUMP
// ============================================================
function switchTab(tabId) {
  stopPlay('gs');
  stopPlay('cl');
  state.tab = tabId;

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  document.querySelectorAll('.panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `panel-${tabId}`);
  });

  if (tabId === 'guishan') controllers.gs.refreshLayout(false);
  if (tabId === 'chimelong') controllers.cl.refreshLayout(false);
  if (tabId === 'overview') controllers.ov.refreshLayout(false);
}

function jumpToMapStep(tabId, idx) {
  switchTab(tabId);
  if (tabId === 'guishan') {
    // 若当前筛选把目标点灰掉了，自动恢复全部11步
    const step = GS_STEPS[idx];
    if (step && state.gs.filter !== 'all' && step.id !== 1 && step.group !== state.gs.filter) {
      state.gs.filter = 'all';
      document.querySelectorAll('[data-gs-filter]').forEach((c) => {
        c.classList.toggle('active', c.dataset.gsFilter === 'all');
      });
      controllers.gs.setFilter('all');
    }
    selectStep('gs', idx, false);
    window.setTimeout(() => controllers.gs.flyToStep(idx), 180);
  } else if (tabId === 'chimelong') {
    selectStep('cl', idx, false);
    window.setTimeout(() => controllers.cl.flyToStep(idx), 180);
  } else if (tabId === 'overview') {
    selectOvHub(idx, false);
    window.setTimeout(() => controllers.ov.flyToStep(idx), 180);
  }

  const tabsEl = document.getElementById('mainTabs');
  if (tabsEl) {
    tabsEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

// ============================================================
// CHECKLIST (LOCALSTORAGE)
// ============================================================
function loadChecks() {
  try {
    const rawV3 = localStorage.getItem(LS_KEY_V3);
    if (rawV3) return JSON.parse(rawV3) || {};
    const rawV2 = localStorage.getItem(LS_KEY_V2);
    if (rawV2) {
      const migrated = JSON.parse(rawV2) || {};
      localStorage.setItem(LS_KEY_V3, JSON.stringify(migrated));
      return migrated;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function saveChecks(obj) {
  try {
    localStorage.setItem(LS_KEY_V3, JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}

function renderChecklist() {
  const saved = loadChecks();
  const container = document.getElementById('checklistContainer');
  if (!container) return;
  container.innerHTML = '';

  CHECKLIST_DATA.forEach((grp) => {
    const card = document.createElement('div');
    card.className = 'check-group';

    const h3 = document.createElement('h3');
    h3.textContent = grp.group;
    card.appendChild(h3);

    grp.items.forEach((item) => {
      const checked = Boolean(saved[item.id]);
      const label = document.createElement('label');
      label.className = `check-item${checked ? ' done' : ''}`;

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = checked;
      input.dataset.checkId = item.id;
      input.addEventListener('change', () => {
        const cur = loadChecks();
        cur[item.id] = input.checked;
        saveChecks(cur);
        renderChecklist();
      });

      const textSpan = document.createElement('span');
      textSpan.className = 'check-text';
      textSpan.textContent = item.text;

      const subSpan = document.createElement('span');
      subSpan.className = 'check-sub';
      subSpan.textContent = item.sub;
      textSpan.appendChild(subSpan);

      label.append(input, textSpan);
      card.appendChild(label);
    });

    container.appendChild(card);
  });

  const stats = computeChecklistStats(CHECKLIST_DATA, saved);
  document.getElementById('checkBar').style.width = `${stats.pct}%`;
  document.getElementById('checkPct').textContent = `${stats.done}/${stats.total} (${stats.pct}%)`;
  document.getElementById('checkBadge').textContent = `${stats.done}/${stats.total}`;
}

// ============================================================
// EVENT WIRING
// ============================================================
document.getElementById('btnPrint')?.addEventListener('click', () => window.print());

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// 底图模式切换
document.querySelectorAll('.seg-btn[data-map]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mapKey = btn.dataset.map;
    const mode = btn.dataset.mode;
    controllers[mapKey]?.setBaseMode(mode);
    syncModeButtons(mapKey, mode);
    showToast(`已切换为「${BASE_MODE_META[mode]?.label || mode}」`);
  });
});

// 缩放与重置
document.querySelectorAll('[data-zoom]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const [mapKey, action] = btn.dataset.zoom.split(':');
    const ctrl = controllers[mapKey];
    if (!ctrl) return;
    if (action === 'in') ctrl.zoomIn();
    else if (action === 'out') ctrl.zoomOut();
    else if (action === 'fit') ctrl.fitAll(true);
  });
});

// GPS 定位
document.querySelectorAll('[data-locate]').forEach((btn) => {
  btn.addEventListener('click', () => {
    controllers[btn.dataset.locate]?.locateUser();
  });
});

// 辅助 POI 开关
document.querySelectorAll('[data-poi-toggle]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mapKey = btn.dataset.poiToggle;
    const next = !btn.classList.contains('active');
    btn.classList.toggle('active', next);
    btn.setAttribute('aria-pressed', String(next));
    controllers[mapKey]?.setShowExtraPois(next);
  });
});

// 桂山岛路线筛选
document.querySelectorAll('[data-gs-filter]').forEach((chip) => {
  chip.addEventListener('click', () => {
    const filter = chip.dataset.gsFilter;
    document.querySelectorAll('[data-gs-filter]').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    stopPlay('gs');
    state.gs.filter = filter;

    if (filter !== 'all') {
      const firstIdx = GS_STEPS.findIndex((s) => s.group === filter);
      if (firstIdx >= 0) state.gs.idx = firstIdx;
    }
    controllers.gs.setActiveIndex(state.gs.idx, { fly: false });
    controllers.gs.setFilter(filter);
    renderStepStrip('gs');
    renderGuideCard('gs');
  });
});

// 长隆直看烟花机位按钮
document.getElementById('btnJumpFirework')?.addEventListener('click', () => {
  stopPlay('cl');
  selectStep('cl', 13, true);
  showToast('🎆 已定位到 20:00 烟花秀东岸最佳视角扇形');
});

// 上一步 / 自动演示 / 下一步 / 复制搜店词
['gs', 'cl'].forEach((key) => {
  document.getElementById(`${key}-prev`)?.addEventListener('click', () => {
    stopPlay(key);
    selectStep(key, state[key].idx - 1, true);
  });
  document.getElementById(`${key}-next`)?.addEventListener('click', () => {
    stopPlay(key);
    selectStep(key, state[key].idx + 1, true);
  });
  document.getElementById(`${key}-play-btn`)?.addEventListener('click', () => togglePlay(key));
  document.getElementById(`${key}-copy-btn`)?.addEventListener('click', () => {
    const step = getSteps(key)[state[key].idx];
    if (step) copyText(step.searchKey || step.shortName, step.searchKey || step.shortName);
  });
});

document.getElementById('ov-copy-btn')?.addEventListener('click', () => {
  const hub = OV_HUBS[state.ov.idx];
  if (hub) copyText(hub.searchKey || hub.name, hub.searchKey || hub.name);
});

// 时间轴与总览卡片快捷跳转
document.querySelectorAll('[data-jump-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tabId = btn.dataset.jumpTab;
    const idx = Number(btn.dataset.jumpIdx || 0);
    jumpToMapStep(tabId, Number.isInteger(idx) ? idx : 0);
  });
});

document.querySelectorAll('[data-goto-day]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const dayKey = btn.dataset.gotoDay;
    switchTab('timeline');
    const target = document.getElementById(`tl-${dayKey}`);
    if (target) {
      requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  });
});

// 重置清单
document.getElementById('btnResetChecklist')?.addEventListener('click', () => {
  saveChecks({});
  renderChecklist();
  showToast('已重置全部行前清单勾选');
});

// ============================================================
// INIT
// ============================================================
renderStepStrip('gs');
renderGuideCard('gs');
renderStepStrip('cl');
renderGuideCard('cl');
renderOvStrip();
renderOvDetail();
renderChecklist();

// 初始化默认激活的桂山岛地图
controllers.gs.refreshLayout(true);

// 窗口尺寸变化时自动刷新当前可见 Leaflet 地图
window.addEventListener('resize', () => {
  if (state.tab === 'guishan') controllers.gs.refreshLayout(false);
  else if (state.tab === 'chimelong') controllers.cl.refreshLayout(false);
  else if (state.tab === 'overview') controllers.ov.refreshLayout(false);
});
