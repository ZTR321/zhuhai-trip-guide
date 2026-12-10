import {
  toLayerLatLng,
  haversineMeters,
  formatLegMeta,
  createGeoProjector,
  buildViewConeLatLngs,
} from './core/geo-engine.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function niceScaleMeters(targetMeters) {
  const steps = [25, 50, 100, 150, 200, 300, 500, 1000, 2000, 3000, 5000, 10000, 20000];
  for (const s of steps) {
    if (s >= targetMeters) return s;
  }
  return 20000;
}

function formatScaleLabel(meters) {
  return meters >= 1000 ? `${meters / 1000} km` : `${meters} m`;
}

/**
 * 在两个经纬度点之间采样平滑弧线（用于总览闭环图的跨海航线与打车路线）
 */
function sampleArcLatLngs(p1, p2, bend = 0.14, samples = 20) {
  const lat1 = p1[0];
  const lng1 = p1[1];
  const lat2 = p2[0];
  const lng2 = p2[1];
  const midLat = (lat1 + lat2) / 2;
  const midLng = (lng1 + lng2) / 2;
  const dLat = lat2 - lat1;
  const dLng = lng2 - lng1;
  const ctrlLat = midLat - dLng * bend;
  const ctrlLng = midLng + dLat * bend;

  const out = [];
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const inv = 1 - t;
    const lat = inv * inv * lat1 + 2 * inv * t * ctrlLat + t * t * lat2;
    const lng = inv * inv * lng1 + 2 * inv * t * ctrlLng + t * t * lng2;
    out.push([lat, lng]);
  }
  return out;
}

function getGsColor(item) {
  if (item.isHotel) return '#d97706';
  if (item.group === 'east') return '#f97316';
  if (item.group === 'north') return '#10b981';
  if (item.group === 'south') return '#f43f5e';
  return '#0284c7';
}

// 桂山岛 12 步离线等比例 SVG 标签微调，防止相邻真实坐标文字重叠
const GS_LABEL_OFFSET = {
  1: { dx: 18, dy: 4, anchor: 'start' },
  2: { dx: 20, dy: 2, anchor: 'start' },
  3: { dx: 16, dy: -12, anchor: 'start' },
  4: { dx: 0, dy: -24, anchor: 'middle' },
  5: { dx: 18, dy: 20, anchor: 'start' },
  6: { dx: -16, dy: -2, anchor: 'end' },
  7: { dx: 0, dy: -24, anchor: 'middle' },
  8: { dx: -16, dy: -18, anchor: 'end' },
  9: { dx: 16, dy: 6, anchor: 'start' },
  10: { dx: -18, dy: -4, anchor: 'end' },
  11: { dx: 0, dy: -24, anchor: 'middle' },
  12: { dx: -16, dy: 26, anchor: 'end' },
};

const CL_LABEL_OFFSET = {
  1: { dx: 16, dy: -14, anchor: 'start' },
  2: { dx: 16, dy: -12, anchor: 'start' },
  3: { dx: 0, dy: -24, anchor: 'middle' },
  4: { dx: -14, dy: -16, anchor: 'end' },
  5: { dx: 0, dy: 27, anchor: 'middle' },
  6: { dx: -14, dy: 6, anchor: 'end' },
  7: { dx: -14, dy: -16, anchor: 'end' },
  8: { dx: -14, dy: 18, anchor: 'end' },
  9: { dx: 0, dy: 28, anchor: 'middle' },
  10: { dx: 16, dy: -12, anchor: 'start' },
  11: { dx: 0, dy: 26, anchor: 'middle' },
  12: { dx: 16, dy: 6, anchor: 'start' },
  13: { dx: 16, dy: 6, anchor: 'start' },
  14: { dx: 16, dy: 18, anchor: 'start' },
};

// A(机场) -> B(环宇城/全季) -> C(香洲港) -> D(桂山岛) -> E(九洲港) -> F(长隆/横琴) -> A(机场)
const OV_ARC_CONFIG = [
  { bend: -0.15, color: '#f97316', short: '🚕 36km · 40–45分' },
  { bend: -0.14, color: '#ec4899', short: '🚕 接她 · 20–25分' },
  { bend: -0.18, color: '#0284c7', short: '⛴️ 周日09:00新海滨' },
  { bend: 0.14, color: '#7c3aed', short: '⛴️ 周一10:20海尧JZ(45分)' },
  { bend: 0.12, color: '#10b981', short: '🚕 打车30–35分' },
  { bend: 0.18, color: '#2563eb', short: '🚄 城际25分 / 打车59分' },
];

export const BASE_MODE_META = {
  amap_road: { label: '高德街道', coordTag: 'GCJ-02 实测纠偏' },
  amap_sat: { label: '卫星实景', coordTag: 'GCJ-02 实测纠偏' },
  svg: { label: '离线详图', coordTag: 'WGS-84 等比例矢量' },
  osm: { label: 'OSM 备用', coordTag: 'WGS-84 原始坐标' },
};

export class TripMapController {
  constructor(options) {
    this.kind = options.kind; // 'gs' | 'cl' | 'ov'
    this.stageWrapEl = options.stageWrapEl;
    this.leafletEl = options.leafletEl;
    this.svgStageEl = options.svgStageEl;
    this.statusEl = options.statusEl;
    this.items = options.items || [];
    this.extraPois = options.extraPois || [];
    this.polygon = options.polygon || null;
    this.onSelect = options.onSelect || (() => {});
    this.onToast = options.onToast || (() => {});

    this.mode = options.initialMode || 'amap_road';
    this.activeIdx = 0;
    this.filter = 'all';
    this.showExtraPois = true;
    this.svgZoom = 1;

    this.map = null;
    this.baseGroup = null;
    this.routeGroup = null;
    this.coneGroup = null;
    this.poiGroup = null;
    this.markerGroup = null;
    this.userGroup = null;

    this.userGeo = null;
    this.tileLoadedCount = 0;
    this.tileErrorCount = 0;
    this.hasFittedOnce = false;

    this.renderOfflineSvg();
    this.applyContainerModeClass();
  }

  getLayerCoordMode() {
    return this.mode === 'osm' ? 'osm' : 'amap_road';
  }

  applyContainerModeClass() {
    if (!this.stageWrapEl) return;
    this.stageWrapEl.classList.toggle('is-svg-mode', this.mode === 'svg');
  }

  setStatusBanner(html, showFallbackBtn = false) {
    if (!this.statusEl) return;
    if (!html) {
      this.statusEl.hidden = true;
      this.statusEl.innerHTML = '';
      return;
    }
    this.statusEl.hidden = false;
    this.statusEl.innerHTML = `
      <span>${html}</span>
      ${showFallbackBtn ? '<button type="button" class="status-switch-btn" data-switch-svg="1">切到离线详图</button>' : ''}
    `;
    const btn = this.statusEl.querySelector('[data-switch-svg]');
    if (btn) {
      btn.addEventListener('click', () => {
        this.setBaseMode('svg', { emitUiSync: true });
      });
    }
  }

  ensureInit() {
    if (this.mode === 'svg') return false;
    if (!this.leafletEl || this.leafletEl.offsetWidth === 0) return false;
    if (typeof window === 'undefined' || !window.L) {
      this.setStatusBanner('⚠️ 地图引擎未就绪，已为你准备离线等比例详图', true);
      return false;
    }

    if (!this.map) {
      const L = window.L;
      this.map = L.map(this.leafletEl, {
        zoomControl: false,
        attributionControl: true,
        preferCanvas: false,
        tapTolerance: 20,
      });

      this.map.attributionControl.setPrefix('');
      L.control.scale({ imperial: false, metric: true, position: 'bottomleft' }).addTo(this.map);

      this.baseGroup = L.layerGroup().addTo(this.map);
      this.coneGroup = L.layerGroup().addTo(this.map);
      this.routeGroup = L.layerGroup().addTo(this.map);
      this.poiGroup = L.layerGroup().addTo(this.map);
      this.markerGroup = L.layerGroup().addTo(this.map);
      this.userGroup = L.layerGroup().addTo(this.map);

      this.mountBaseTiles();
      this.renderLeafletOverlays();
      this.fitAll(false);
      this.hasFittedOnce = true;
    }
    return true;
  }

  mountBaseTiles() {
    if (!this.map || !this.baseGroup) return;
    const L = window.L;
    this.baseGroup.clearLayers();
    this.tileLoadedCount = 0;
    this.tileErrorCount = 0;
    this.setStatusBanner('');

    const bindTileEvents = (layer) => {
      layer.on('tileload', () => {
        this.tileLoadedCount += 1;
        if (this.tileLoadedCount >= 1 && this.statusEl && !this.statusEl.hidden) {
          this.setStatusBanner('');
        }
      });
      layer.on('tileerror', () => {
        this.tileErrorCount += 1;
        if (this.tileLoadedCount === 0 && this.tileErrorCount >= 3 && this.mode !== 'svg') {
          this.setStatusBanner(
            '📡 当前网络暂未加载在线瓦片（如在海上/弱网），路线与点位仍完整精确',
            true,
          );
        }
      });
    };

    if (this.mode === 'amap_road') {
      const road = L.tileLayer(
        'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=2&style=8&x={x}&y={y}&z={z}',
        {
          subdomains: '1234',
          maxZoom: 18,
          maxNativeZoom: 18,
          crossOrigin: false,
          attribution: '高德街道 · GCJ-02',
        },
      );
      bindTileEvents(road);
      road.addTo(this.baseGroup);
    } else if (this.mode === 'amap_sat') {
      const sat = L.tileLayer(
        'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
        {
          subdomains: '1234',
          maxZoom: 18,
          maxNativeZoom: 18,
          attribution: '高德卫星 · GCJ-02',
        },
      );
      const labels = L.tileLayer(
        'https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}',
        {
          subdomains: '1234',
          maxZoom: 18,
          maxNativeZoom: 18,
          opacity: 0.92,
        },
      );
      bindTileEvents(sat);
      sat.addTo(this.baseGroup);
      labels.addTo(this.baseGroup);
    } else if (this.mode === 'osm') {
      const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap · WGS-84',
      });
      bindTileEvents(osm);
      osm.addTo(this.baseGroup);
    }
  }

  refreshLayout(shouldFit = false) {
    this.applyContainerModeClass();
    if (this.mode === 'svg') {
      this.renderOfflineSvg();
      return;
    }
    const ready = this.ensureInit();
    if (!ready || !this.map) return;

    const doResize = () => {
      if (!this.map) return;
      this.map.invalidateSize({ animate: false });
      if (shouldFit || !this.hasFittedOnce) {
        this.fitAll(false);
        this.hasFittedOnce = true;
      }
    };
    requestAnimationFrame(doResize);
    window.setTimeout(doResize, 140);
  }

  setBaseMode(nextMode, opts = {}) {
    if (!BASE_MODE_META[nextMode]) return;
    const prevCoord = this.getLayerCoordMode();
    this.mode = nextMode;
    this.applyContainerModeClass();

    if (nextMode === 'svg') {
      this.setStatusBanner('');
      this.renderOfflineSvg();
    } else {
      const wasInit = Boolean(this.map);
      const ok = this.ensureInit();
      if (ok && wasInit) {
        this.mountBaseTiles();
        if (prevCoord !== this.getLayerCoordMode()) {
          this.renderLeafletOverlays();
          this.renderUserMarker();
        }
        requestAnimationFrame(() => {
          if (this.map) this.map.invalidateSize({ animate: false });
        });
      }
    }

    if (opts.emitUiSync && typeof this.onModeChange === 'function') {
      this.onModeChange(nextMode);
    }
  }

  setActiveIndex(idx, { fly = false } = {}) {
    const safeIdx = Math.max(0, Math.min(this.items.length - 1, idx));
    this.activeIdx = safeIdx;
    this.renderLeafletOverlays();
    this.renderOfflineSvg();
    if (fly && this.mode !== 'svg' && this.map) {
      this.flyToStep(safeIdx);
    }
  }

  setFilter(nextFilter) {
    this.filter = nextFilter || 'all';
    this.renderLeafletOverlays();
    this.renderOfflineSvg();
    if (this.mode !== 'svg' && this.map) {
      this.fitFiltered();
    }
  }

  setShowExtraPois(flag) {
    this.showExtraPois = Boolean(flag);
    this.renderLeafletOverlays();
    this.renderOfflineSvg();
  }

  isStepDimmed(item) {
    if (this.kind !== 'gs' || this.filter === 'all') return false;
    if (item.id === 1 || item.isHotel) return false; // 始终保留原点码头与已订里苑方便对照方向
    return item.group !== this.filter;
  }

  flyToStep(idx) {
    if (!this.map || this.mode === 'svg') return;
    const item = this.items[idx];
    if (!item) return;
    const pt = toLayerLatLng(item.lat, item.lng, this.getLayerCoordMode());
    const targetZoom =
      this.kind === 'cl'
        ? Math.max(this.map.getZoom(), 17)
        : this.kind === 'gs'
          ? Math.max(this.map.getZoom(), 15)
          : idx === 1 || idx === 2 || idx === 4
            ? 12
            : 11;
    this.map.flyTo(pt, targetZoom, { duration: 0.45, easeLinearity: 0.35 });
  }

  fitAll(animate = true) {
    if (this.mode === 'svg') {
      this.svgZoom = 1;
      this.applySvgZoom();
      return;
    }
    if (!this.map || !window.L) return;
    const coordMode = this.getLayerCoordMode();
    const pts = this.items.map((it) => toLayerLatLng(it.lat, it.lng, coordMode));
    if (pts.length === 0) return;
    const bounds = window.L.latLngBounds(pts);
    const pad = this.kind === 'ov' ? [48, 48] : [42, 42];
    const maxZoom = this.kind === 'cl' ? 17 : this.kind === 'gs' ? 15 : 11;
    this.map.fitBounds(bounds, { padding: pad, maxZoom, animate });
  }

  fitFiltered() {
    if (!this.map || !window.L || this.kind !== 'gs') return;
    if (this.filter === 'all') {
      this.fitAll(true);
      return;
    }
    const coordMode = this.getLayerCoordMode();
    const matched = this.items
      .filter((it) => it.id === 1 || it.isHotel || it.group === this.filter)
      .map((it) => toLayerLatLng(it.lat, it.lng, coordMode));
    if (matched.length >= 2) {
      this.map.fitBounds(window.L.latLngBounds(matched), { padding: [52, 52], maxZoom: 16, animate: true });
    }
  }

  zoomIn() {
    if (this.mode === 'svg') {
      this.svgZoom = Math.min(2.3, Number((this.svgZoom + 0.25).toFixed(2)));
      this.applySvgZoom();
      return;
    }
    if (this.map) this.map.zoomIn();
  }

  zoomOut() {
    if (this.mode === 'svg') {
      this.svgZoom = Math.max(1, Number((this.svgZoom - 0.25).toFixed(2)));
      this.applySvgZoom();
      return;
    }
    if (this.map) this.map.zoomOut();
  }

  applySvgZoom() {
    if (!this.svgStageEl) return;
    this.svgStageEl.style.width = `${Math.round(this.svgZoom * 100)}%`;
  }

  locateUser() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this.onToast('当前浏览器不支持 GPS 定位，可直接点右侧「高德地图导航」');
      return;
    }
    this.onToast('📍 正在获取你的 GPS 实时位置…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        this.userGeo = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Math.min(800, Math.round(pos.coords.accuracy || 30)),
        };
        this.renderUserMarker();
        const cur = this.items[this.activeIdx];
        let distNote = '';
        if (cur) {
          const d = haversineMeters(this.userGeo.lat, this.userGeo.lng, cur.lat, cur.lng);
          distNote = d >= 1000 ? `，距当前点位约 ${(d / 1000).toFixed(1)} km` : `，距当前点位约 ${d} 米`;
        }
        if (this.mode !== 'svg' && this.map) {
          const pt = toLayerLatLng(this.userGeo.lat, this.userGeo.lng, this.getLayerCoordMode());
          this.map.flyTo(pt, this.kind === 'ov' ? 12 : 16, { duration: 0.55 });
        }
        this.onToast(`✅ 定位成功（精度 ±${this.userGeo.accuracy}m）${distNote}`);
      },
      (err) => {
        if (err && err.code === 1) {
          this.onToast('未授权定位权限，请在手机浏览器设置里允许定位，或直接点「高德导航」');
        } else {
          this.onToast('暂未获取到 GPS 信号（室内常见），可到室外重试或点「高德导航」');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
    );
  }

  renderUserMarker() {
    if (!this.map || !this.userGroup || !window.L) return;
    const L = window.L;
    this.userGroup.clearLayers();
    if (!this.userGeo) return;
    const pt = toLayerLatLng(this.userGeo.lat, this.userGeo.lng, this.getLayerCoordMode());
    L.circle(pt, {
      radius: this.userGeo.accuracy,
      color: '#2563eb',
      weight: 1.5,
      fillColor: '#60a5fa',
      fillOpacity: 0.18,
      interactive: false,
    }).addTo(this.userGroup);
    L.marker(pt, {
      zIndexOffset: 900,
      icon: L.divIcon({
        className: 'gps-dot-wrap',
        html: '<span class="gps-dot-pulse"></span><span class="gps-dot-core"></span>',
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      }),
    })
      .bindPopup('<strong>📍 你的实时位置</strong><br><small>已自动做高德火星坐标纠偏</small>')
      .addTo(this.userGroup);
  }

  renderLeafletOverlays() {
    if (!this.map || !window.L) return;
    const L = window.L;
    const coordMode = this.getLayerCoordMode();

    this.coneGroup.clearLayers();
    this.routeGroup.clearLayers();
    this.poiGroup.clearLayers();
    this.markerGroup.clearLayers();

    const byId = (id) => this.items.find((it) => it.id === id);
    const ptOf = (it) => toLayerLatLng(it.lat, it.lng, coordMode);

    // 1. 路线折线
    if (this.kind === 'gs') {
      if (this.polygon) {
        L.polygon(
          this.polygon.map(([lat, lng]) => toLayerLatLng(lat, lng, coordMode)),
          {
            color: '#0284c7',
            weight: 1,
            opacity: 0.25,
            fillColor: '#dcfce7',
            fillOpacity: 0.12,
            interactive: false,
          },
        ).addTo(this.routeGroup);
      }

      const drawGsLine = (ids, color, groupKey, dashed) => {
        const pts = ids.map(byId).filter(Boolean).map(ptOf);
        const isMuted = this.filter !== 'all' && this.filter !== groupKey;
        L.polyline(pts, {
          color,
          weight: isMuted ? 2.5 : 4.2,
          opacity: isMuted ? 0.18 : 0.84,
          dashArray: dashed ? '10 7' : undefined,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false,
        }).addTo(this.routeGroup);
      };

      // 东线观光车（1→3→4→5）+ 周一早班日出车（2→11）
      drawGsLine([1, 3, 4, 5], '#f97316', 'east', true);
      drawGsLine([2, 11], '#f97316', 'east', true);
      // 北线步行（1→5→2→6→7→8→1→10）
      drawGsLine([1, 5, 2, 6, 7, 8, 1], '#10b981', 'north', false);
      drawGsLine([1, 10], '#10b981', 'north', false);
      // 南线步行（1→9→10，日落前趁天亮走）
      drawGsLine([1, 9], '#f43f5e', 'south', false);
    } else if (this.kind === 'cl') {
      if (this.polygon) {
        L.polygon(
          this.polygon.map(([lat, lng]) => toLayerLatLng(lat, lng, coordMode)),
          {
            color: '#0ea5e9',
            weight: 1.5,
            opacity: 0.35,
            fillColor: '#38bdf8',
            fillOpacity: 0.14,
            interactive: false,
          },
        ).addTo(this.routeGroup);
      }

      const ringPts = [...this.items, this.items[0]].map(ptOf);
      L.polyline(ringPts, {
        color: '#f43f5e',
        weight: 4,
        opacity: 0.68,
        dashArray: '8 7',
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(this.routeGroup);

      const fwStep = this.items[13];
      if (fwStep) {
        const isFwActive = this.activeIdx === 13;
        const conePts = buildViewConeLatLngs(fwStep.lat, fwStep.lng, 260, 52, 240, coordMode);
        L.polygon(conePts, {
          color: '#e11d48',
          weight: isFwActive ? 2.5 : 1.5,
          dashArray: '6 5',
          opacity: isFwActive ? 0.92 : 0.5,
          fillColor: '#fb7185',
          fillOpacity: isFwActive ? 0.3 : 0.12,
          interactive: false,
        }).addTo(this.coneGroup);

        if (isFwActive) {
          const tipPt = toLayerLatLng(22.09985, 113.52955, coordMode);
          L.marker(tipPt, {
            interactive: false,
            icon: L.divIcon({
              className: 'leg-pill-wrap',
              html: '<div class="leg-pill leg-pill-fw">🎆 20:00 烟花最佳视角（面朝正西鲸鲨）</div>',
              iconSize: [0, 0],
            }),
          }).addTo(this.coneGroup);
        }
      }
    } else if (this.kind === 'ov') {
      for (let i = 0; i < this.items.length; i += 1) {
        const cur = this.items[i];
        const next = this.items[(i + 1) % this.items.length];
        const cfg = OV_ARC_CONFIG[i] || { bend: 0.12, color: '#0284c7', short: '' };
        const isAct = i === this.activeIdx;
        const arc = sampleArcLatLngs(ptOf(cur), ptOf(next), cfg.bend, 24);

        L.polyline(arc, {
          color: cfg.color,
          weight: isAct ? 5.5 : 3.5,
          opacity: isAct ? 0.96 : 0.68,
          dashArray: cur.nextMode === 'ferry' ? '10 7' : isAct ? '12 6' : undefined,
          className: isAct ? 'leaflet-dash-flow' : '',
          interactive: false,
        }).addTo(this.routeGroup);

        // 长距离段显示中点芯片（跳过极短 B->C 除非激活）
        if (i !== 1 || isAct) {
          const mid = arc[Math.floor(arc.length / 2)];
          L.marker(mid, {
            interactive: false,
            icon: L.divIcon({
              className: 'leg-pill-wrap',
              html: `<div class="leg-pill${isAct ? ' is-active' : ''}" style="border-color:${cfg.color};">${escapeHtml(cfg.short)}</div>`,
              iconSize: [0, 0],
            }),
          }).addTo(this.routeGroup);
        }
      }
    }

    // 2. 当前选中站 -> 下一站高亮动态连线 + 距离耗时芯片（gs / cl）
    if (this.kind === 'gs' || this.kind === 'cl') {
      const cur = this.items[this.activeIdx];
      const next = this.items[this.activeIdx + 1];
      if (cur && next && cur.nextMode) {
        const p1 = ptOf(cur);
        const p2 = ptOf(next);
        L.polyline([p1, p2], {
          color: '#ffffff',
          weight: 8,
          opacity: 0.85,
          interactive: false,
        }).addTo(this.routeGroup);
        L.polyline([p1, p2], {
          color: '#e11d48',
          weight: 4.5,
          opacity: 0.98,
          dashArray: '10 8',
          className: 'leaflet-dash-flow',
          interactive: false,
        }).addTo(this.routeGroup);

        const meta = formatLegMeta(cur, next, cur.nextMode);
        if (meta) {
          const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
          L.marker(mid, {
            interactive: false,
            zIndexOffset: 300,
            icon: L.divIcon({
              className: 'leg-pill-wrap',
              html: `<div class="leg-pill is-active">${escapeHtml(meta.text)}</div>`,
              iconSize: [0, 0],
            }),
          }).addTo(this.routeGroup);
        }
      }
    }

    // 3. 辅助参考 / 避坑 POI 图层
    if (this.showExtraPois && this.extraPois.length > 0) {
      for (const poi of this.extraPois) {
        const isWarn = poi.icon === '⚠️';
        const pt = toLayerLatLng(poi.lat, poi.lng, coordMode);
        L.marker(pt, {
          zIndexOffset: isWarn ? 260 : 120,
          icon: L.divIcon({
            className: 'poi-pin-wrap',
            html: `<div class="poi-pin${isWarn ? ' poi-warn' : ''}"><span>${escapeHtml(poi.icon)}</span><span class="poi-text">${escapeHtml(poi.label)}</span></div>`,
            iconSize: [0, 0],
          }),
        })
          .bindPopup(
            `<div class="map-popup"><strong>${escapeHtml(poi.icon)} ${escapeHtml(poi.label)}</strong><p>${escapeHtml(poi.desc)}</p></div>`,
          )
          .addTo(this.poiGroup);
      }
    }

    // 4. 主步骤自定义 HTML 编号标记（禁用默认 PNG 杜绝 404）
    this.items.forEach((item, idx) => {
      const isAct = idx === this.activeIdx;
      const isDim = this.isStepDimmed(item);
      const pt = ptOf(item);

      if (this.kind === 'ov') {
        const html = `
          <div class="ov-pin${isAct ? ' is-active' : ''}" style="--pin-color:${escapeHtml(item.color)}">
            ${isAct ? '<span class="pin-pulse"></span>' : ''}
            <span class="ov-pin-badge">${escapeHtml(item.code)}</span>
            <span class="ov-pin-emoji">${escapeHtml(item.emoji)}</span>
            <span class="ov-pin-label">${escapeHtml(item.name.replace(/（.*?）/g, '').replace(/\(.*?\)/g, ''))}</span>
          </div>
        `;
        const marker = L.marker(pt, {
          zIndexOffset: isAct ? 700 : 400 + idx,
          icon: L.divIcon({
            className: 'custom-pin-root',
            html,
            iconSize: [0, 0],
          }),
        });
        marker.on('click', () => this.onSelect(idx));
        marker.addTo(this.markerGroup);
        return;
      }

      const color = this.kind === 'gs' ? getGsColor(item) : item.zoneColor || '#0284c7';
      const label = item.shortName || item.title;
      const numText = item.isHotel ? '🏡' : String(item.id);
      const html = `
        <div class="step-pin${isAct ? ' is-active' : ''}${isDim ? ' is-dimmed' : ''}${item.isHotel ? ' is-hotel' : ''}" style="--pin-color:${escapeHtml(color)}">
          ${isAct ? '<span class="pin-pulse"></span>' : ''}
          <span class="step-pin-num">${escapeHtml(numText)}</span>
          <span class="step-pin-name">${escapeHtml(label)}</span>
        </div>
      `;
      const marker = L.marker(pt, {
        zIndexOffset: isAct ? 700 : item.isHotel ? 560 : isDim ? 100 : 400 + idx,
        icon: L.divIcon({
          className: 'custom-pin-root',
          html,
          iconSize: [0, 0],
        }),
      });
      marker.on('click', () => this.onSelect(idx));
      marker.addTo(this.markerGroup);
    });
  }

  /**
   * 离线等比例真实经纬度矢量 SVG 详图（零网络可用 + 打印 PDF 永不空白）
   */
  renderOfflineSvg() {
    if (!this.svgStageEl) return;

    const W = 920;
    const H = this.kind === 'ov' ? 540 : 600;
    const pad = this.kind === 'ov' ? 76 : 76;

    const allPts = this.items.map((it) => ({ lat: it.lat, lng: it.lng }));
    if (this.polygon) {
      for (const [lat, lng] of this.polygon) {
        allPts.push({ lat, lng });
      }
    }
    if (this.showExtraPois) {
      for (const poi of this.extraPois) {
        allPts.push({ lat: poi.lat, lng: poi.lng });
      }
    }

    const { project, metersPerPx } = createGeoProjector(allPts, W, H, pad);
    const scaleMeters = niceScaleMeters(metersPerPx * 110);
    const scalePx = Math.max(40, Math.min(180, Math.round(scaleMeters / metersPerPx)));

    const parts = [];
    parts.push(`<svg viewBox="0 0 ${W} ${H}" xmlns="${SVG_NS}" class="offline-geo-svg" role="img" aria-label="等比例真实坐标离线地图">`);
    parts.push(`
      <defs>
        <linearGradient id="seaGrad-${this.kind}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${this.kind === 'cl' ? '#f0f9ff' : '#dbeafe'}"/>
          <stop offset="55%" stop-color="${this.kind === 'cl' ? '#e0f2fe' : '#bae6fd'}"/>
          <stop offset="100%" stop-color="${this.kind === 'cl' ? '#ecfeff' : '#7dd3fc'}"/>
        </linearGradient>
        <linearGradient id="landGrad-${this.kind}" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#fefce8"/>
          <stop offset="55%" stop-color="#dcfce7"/>
          <stop offset="100%" stop-color="#bbf7d0"/>
        </linearGradient>
        <pattern id="gridPat-${this.kind}" width="48" height="48" patternUnits="userSpaceOnUse">
          <path d="M 48 0 L 0 0 0 48" fill="none" stroke="#0284c7" stroke-opacity="0.08" stroke-width="1"/>
        </pattern>
      </defs>
    `);

    parts.push(`<rect width="${W}" height="${H}" rx="16" fill="url(#seaGrad-${this.kind})"/>`);
    parts.push(`<rect width="${W}" height="${H}" rx="16" fill="url(#gridPat-${this.kind})"/>`);

    // 真实地形轮廓
    if (this.kind === 'gs' && this.polygon) {
      const polyPts = this.polygon
        .map(([lat, lng]) => {
          const p = project(lat, lng);
          return `${p.x},${p.y}`;
        })
        .join(' ');
      parts.push(`<polygon points="${polyPts}" fill="#67e8f9" fill-opacity="0.45" stroke="#38bdf8" stroke-width="16" stroke-linejoin="round"/>`);
      parts.push(`<polygon points="${polyPts}" fill="url(#landGrad-gs)" stroke="#16a34a" stroke-width="2.6" stroke-linejoin="round"/>`);

      // 一号堤防波堤真实线段
      const pPier = project(22.1388, 113.8162);
      const pTower = project(22.139806, 113.812367);
      parts.push(`<line x1="${pPier.x}" y1="${pPier.y}" x2="${pTower.x}" y2="${pTower.y}" stroke="#64748b" stroke-width="7" stroke-linecap="round"/>`);
      parts.push(`<line x1="${pPier.x}" y1="${pPier.y}" x2="${pTower.x}" y2="${pTower.y}" stroke="#e2e8f0" stroke-width="3.2" stroke-linecap="round"/>`);

      parts.push(`
        <g transform="translate(${W - 98}, 58)" pointer-events="none">
          <rect x="-78" y="-22" width="156" height="44" rx="12" fill="#fffbeb" fill-opacity="0.94" stroke="#f59e0b" stroke-width="1.6"/>
          <text x="0" y="-3" text-anchor="middle" font-size="11.2" font-weight="800" fill="#b45309">🌅 周一日出 06:56(东)</text>
          <text x="0" y="13" text-anchor="middle" font-size="10" font-weight="700" fill="#92400e">🌇 周日日落 17:43(西)</text>
        </g>
        <g transform="translate(116, 58)" pointer-events="none">
          <rect x="-96" y="-22" width="192" height="44" rx="12" fill="#ffffff" fill-opacity="0.94" stroke="#0ea5e9" stroke-width="1.5"/>
          <text x="0" y="-3" text-anchor="middle" font-size="10.8" font-weight="800" fill="#0369a1">🧭 出码头面向岛内(朝东)</text>
          <text x="0" y="13" text-anchor="middle" font-size="9.8" font-weight="700" fill="#334155">往左=北(里苑/灯塔) · 往右=南(公园)</text>
        </g>
      `);
    } else if (this.kind === 'cl' && this.polygon) {
      parts.push(`<rect x="28" y="28" width="${W - 56}" height="${H - 56}" rx="28" fill="#f8fafc" fill-opacity="0.65" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="6 6"/>`);

      const lakePts = this.polygon
        .map(([lat, lng]) => {
          const p = project(lat, lng);
          return `${p.x},${p.y}`;
        })
        .join(' ');
      parts.push(`<polygon points="${lakePts}" fill="#38bdf8" fill-opacity="0.38" stroke="#0284c7" stroke-width="3" stroke-linejoin="round"/>`);
      const cLake = project(22.10023, 113.529241);
      parts.push(`<text x="${cLake.x}" y="${cLake.y - 2}" text-anchor="middle" font-size="15" font-weight="900" fill="#0369a1" pointer-events="none">🌊 横琴海</text>`);
      parts.push(`<text x="${cLake.x}" y="${cLake.y + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#0284c7" pointer-events="none">逆时针绕湖·始终在左手</text>`);

      const fwStep = this.items[13];
      if (fwStep) {
        const isFwAct = this.activeIdx === 13;
        const coneGeo = buildViewConeLatLngs(fwStep.lat, fwStep.lng, 260, 52, 240, 'osm');
        const coneStr = coneGeo
          .map(([lat, lng]) => {
            const p = project(lat, lng);
            return `${p.x},${p.y}`;
          })
          .join(' ');
        parts.push(`<polygon points="${coneStr}" fill="#fb7185" fill-opacity="${isFwAct ? '0.32' : '0.14'}" stroke="#e11d48" stroke-width="${isFwAct ? '2.4' : '1.4'}" stroke-dasharray="6 4"/>`);
      }

      parts.push(`
        <g transform="translate(124, 56)" pointer-events="none">
          <rect x="-102" y="-20" width="204" height="40" rx="12" fill="#ffffff" fill-opacity="0.94" stroke="#6366f1" stroke-width="1.5"/>
          <text x="0" y="-2" text-anchor="middle" font-size="11" font-weight="800" fill="#4338ca">🐋 周一 11:50–20:20 淡季线</text>
          <text x="0" y="13" text-anchor="middle" font-size="10" font-weight="700" fill="#334155">正东入园 → 鲸鲨馆在正西</text>
        </g>
      `);
    } else if (this.kind === 'ov') {
      const seaLabel = project(22.19, 113.69);
      parts.push(`<text x="${seaLabel.x}" y="${seaLabel.y}" text-anchor="middle" font-size="16" font-weight="800" fill="#0369a1" fill-opacity="0.32" letter-spacing="8" pointer-events="none">珠江口 · 伶仃洋</text>`);
      parts.push(`
        <g transform="translate(132, 52)" pointer-events="none">
          <rect x="-110" y="-19" width="220" height="38" rx="12" fill="#ffffff" fill-opacity="0.92" stroke="#0284c7" stroke-width="1.4"/>
          <text x="0" y="-1" text-anchor="middle" font-size="11" font-weight="800" fill="#0369a1">🔁 4天真实比例大闭环</text>
          <text x="0" y="13" text-anchor="middle" font-size="9.8" font-weight="700" fill="#475569">香洲港去 · 九洲港回(横琴线停运)</text>
        </g>
      `);
    }

    // 路线折线
    const byId = (id) => this.items.find((it) => it.id === id);
    if (this.kind === 'gs') {
      const drawPath = (ids, color, groupKey, dashed) => {
        const d = ids
          .map(byId)
          .filter(Boolean)
          .map((it, i) => {
            const p = project(it.lat, it.lng);
            return `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`;
          })
          .join(' ');
        const muted = this.filter !== 'all' && this.filter !== groupKey;
        parts.push(
          `<path d="${d}" fill="none" stroke="${color}" stroke-width="${muted ? 2.5 : 4}" stroke-opacity="${muted ? 0.18 : 0.85}" ${dashed ? 'stroke-dasharray="9 6"' : ''} stroke-linecap="round" stroke-linejoin="round"/>`,
        );
      };
      drawPath([1, 3, 4, 5], '#f97316', 'east', true);
      drawPath([2, 11], '#f97316', 'east', true);
      drawPath([1, 5, 2, 6, 7, 8, 1], '#10b981', 'north', false);
      drawPath([1, 10], '#10b981', 'north', false);
      drawPath([1, 9], '#f43f5e', 'south', false);
    } else if (this.kind === 'cl') {
      const ringD = [...this.items, this.items[0]]
        .map((it, i) => {
          const p = project(it.lat, it.lng);
          return `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`;
        })
        .join(' ');
      parts.push(`<path d="${ringD}" fill="none" stroke="#f43f5e" stroke-width="3.8" stroke-opacity="0.65" stroke-dasharray="8 6" stroke-linecap="round" stroke-linejoin="round"/>`);
    } else if (this.kind === 'ov') {
      for (let i = 0; i < this.items.length; i += 1) {
        const cur = this.items[i];
        const next = this.items[(i + 1) % this.items.length];
        const cfg = OV_ARC_CONFIG[i] || { bend: 0.12, color: '#0284c7', short: '' };
        const isAct = i === this.activeIdx;
        const arc = sampleArcLatLngs([cur.lat, cur.lng], [next.lat, next.lng], cfg.bend, 22);
        const d = arc
          .map(([lat, lng], k) => {
            const p = project(lat, lng);
            return `${k === 0 ? 'M' : 'L'}${p.x} ${p.y}`;
          })
          .join(' ');
        parts.push(
          `<path d="${d}" fill="none" stroke="${cfg.color}" stroke-width="${isAct ? 5 : 3.2}" stroke-opacity="${isAct ? 0.96 : 0.68}" ${cur.nextMode === 'ferry' || isAct ? 'stroke-dasharray="9 6"' : ''} class="${isAct ? 'route-path-active' : ''}" stroke-linecap="round"/>`,
        );

        if (i !== 1) {
          const m = arc[Math.floor(arc.length / 2)];
          const mp = project(m[0], m[1]);
          const w = Math.max(92, cfg.short.length * 7.6);
          parts.push(`
            <g transform="translate(${mp.x}, ${mp.y})" pointer-events="none">
              <rect x="${-w / 2}" y="-11" width="${w}" height="22" rx="11" fill="#ffffff" fill-opacity="0.94" stroke="${cfg.color}" stroke-width="1.5"/>
              <text x="0" y="3.5" text-anchor="middle" font-size="9.6" font-weight="800" fill="#0f172a">${escapeHtml(cfg.short)}</text>
            </g>
          `);
        }
      }
    }

    // 当前活跃 leg 高亮（gs / cl）
    if (this.kind === 'gs' || this.kind === 'cl') {
      const cur = this.items[this.activeIdx];
      const next = this.items[this.activeIdx + 1];
      if (cur && next && cur.nextMode) {
        const p1 = project(cur.lat, cur.lng);
        const p2 = project(next.lat, next.lng);
        parts.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#ffffff" stroke-width="7.5" stroke-opacity="0.9" stroke-linecap="round"/>`);
        parts.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#e11d48" stroke-width="4.2" class="route-path-active" stroke-linecap="round"/>`);
        const pxDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const meta = formatLegMeta(cur, next, cur.nextMode);
        // 像素间距足够时才在 SVG 中点放红标签，避免短距离遮挡旁边点位圆点
        if (meta && pxDist >= 64) {
          const mx = (p1.x + p2.x) / 2;
          const my = (p1.y + p2.y) / 2;
          const tw = Math.max(114, meta.text.length * 7.6);
          parts.push(`
            <g transform="translate(${mx}, ${my})" pointer-events="none">
              <rect x="${-tw / 2}" y="-12" width="${tw}" height="24" rx="12" fill="#e11d48"/>
              <text x="0" y="4" text-anchor="middle" font-size="10" font-weight="800" fill="#ffffff">${escapeHtml(meta.text)}</text>
            </g>
          `);
        }
      }
    }

    // 辅助 POI
    if (this.showExtraPois && this.extraPois.length > 0) {
      for (const poi of this.extraPois) {
        const p = project(poi.lat, poi.lng);
        const isWarn = poi.icon === '⚠️';
        const label = `${poi.icon} ${poi.label}`;
        const tw = Math.max(66, label.length * 7.6);
        parts.push(`
          <g transform="translate(${p.x}, ${p.y})" pointer-events="none" opacity="${isWarn ? '0.98' : '0.84'}">
            <circle r="3.8" fill="${isWarn ? '#dc2626' : '#475569'}" stroke="#fff" stroke-width="1.4"/>
            <rect x="${-tw / 2}" y="7" width="${tw}" height="17" rx="8.5" fill="${isWarn ? '#fef2f2' : '#ffffff'}" fill-opacity="0.92" stroke="${isWarn ? '#f87171' : '#cbd5e1'}" stroke-width="1"/>
            <text x="0" y="18.8" text-anchor="middle" font-size="8.8" font-weight="700" fill="${isWarn ? '#991b1b' : '#334155'}">${escapeHtml(label)}</text>
          </g>
        `);
      }
    }

    // 交互节点圆点（text 均加 pointer-events="none"，避免拦截圆点点击）
    const labelLayer = [];
    this.items.forEach((item, idx) => {
      const rawP = project(item.lat, item.lng);
      // 桂山岛①登岛与⑫离岛为同一座码头（仅距45米），在缩略离线 SVG 上微错开像素方便分别点按（不改真实 GPS）
      const p =
        this.kind === 'gs' && item.id === 12
          ? { x: Number((rawP.x - 10).toFixed(1)), y: Number((rawP.y + 24).toFixed(1)) }
          : rawP;
      const isAct = idx === this.activeIdx;
      const isDim = this.isStepDimmed(item);

      if (this.kind === 'ov') {
        const isClustered = idx === 1 || idx === 2 || idx === 4; // B/C/E 在香洲-九洲海岸较近，用右下角放大窗展示
        parts.push(`
          <g class="map-node${isAct ? ' is-active' : ''}" data-svg-idx="${idx}" transform="translate(${p.x}, ${p.y})">
            <g class="node-inner">
              ${isAct ? `<circle class="pulse-ring" r="24" fill="none" stroke="${escapeHtml(item.color)}" stroke-width="3.5"/>` : ''}
              <circle r="${isClustered ? 13 : 19}" fill="#ffffff" stroke="${escapeHtml(item.color)}" stroke-width="3.2"/>
              <text x="0" y="${isClustered ? 4 : 5}" text-anchor="middle" font-size="${isClustered ? 10.5 : 14.5}" font-weight="900" fill="${escapeHtml(item.color)}" pointer-events="none">${escapeHtml(item.code)}</text>
            </g>
          </g>
        `);
        if (!isClustered) {
          const cleanName = item.name.replace(/（.*?）/g, '').replace(/\(.*?\)/g, '').trim();
          const dx = idx === 5 ? 42 : 0;
          const dy = idx === 0 ? -32 : 31;
          const lw = Math.max(122, cleanName.length * 10.8 + 26);
          labelLayer.push(`
            <g transform="translate(${p.x + dx}, ${p.y + dy})" pointer-events="none">
              <rect x="${-lw / 2}" y="-12" width="${lw}" height="24" rx="8" fill="#0f172a" fill-opacity="0.9"/>
              <text x="0" y="4" text-anchor="middle" font-size="10.2" font-weight="800" fill="#ffffff">${escapeHtml(item.code)}·${escapeHtml(cleanName)}</text>
            </g>
          `);
        }
        return;
      }

      const color = this.kind === 'gs' ? getGsColor(item) : item.zoneColor || '#0284c7';
      const numText = item.isHotel ? '🏡' : String(item.id);
      parts.push(`
        <g class="map-node${isAct ? ' is-active' : ''}${isDim ? ' is-dimmed' : ''}" data-svg-idx="${idx}" transform="translate(${p.x}, ${p.y})">
          <g class="node-inner">
            ${isAct ? '<circle class="pulse-ring" r="21" fill="none" stroke="#e11d48" stroke-width="3.5"/>' : ''}
            <circle r="${isAct ? 15 : item.isHotel ? 14 : 12}" fill="${isAct ? '#e11d48' : escapeHtml(color)}" stroke="#ffffff" stroke-width="2.5"/>
            <text x="0" y="${item.isHotel ? 4.5 : 4}" text-anchor="middle" font-size="${isAct ? 11.8 : 10.6}" font-weight="900" fill="#ffffff" pointer-events="none">${escapeHtml(numText)}</text>
          </g>
        </g>
      `);

      const offMap = this.kind === 'gs' ? GS_LABEL_OFFSET : CL_LABEL_OFFSET;
      const off = offMap[item.id] || { dx: 0, dy: -22, anchor: 'middle' };
      const label = item.shortName || '';
      const pillW = Math.max(54, label.length * 10.2 + 12);
      const pillX = off.anchor === 'start' ? p.x + off.dx : off.anchor === 'end' ? p.x + off.dx - pillW : p.x + off.dx - pillW / 2;
      const pillY = p.y + off.dy - 10;
      labelLayer.push(`
        <g pointer-events="none" opacity="${isDim ? '0.26' : '1'}">
          <rect x="${pillX}" y="${pillY}" width="${pillW}" height="18.5" rx="6" fill="${isAct ? '#0f172a' : item.isHotel ? '#fffbeb' : '#ffffff'}" fill-opacity="0.94" stroke="${isAct ? '#e11d48' : item.isHotel ? '#f59e0b' : '#cbd5e1'}" stroke-width="1.2"/>
          <text x="${pillX + pillW / 2}" y="${pillY + 12.6}" text-anchor="middle" font-size="9.3" font-weight="800" fill="${isAct ? '#ffffff' : item.isHotel ? '#92400e' : '#0f172a'}">${escapeHtml(label)}</text>
        </g>
      `);
    });

    parts.push(...labelLayer);

    // 总览图右下角：香洲·九洲市区三点局部放大窗（B · C · E）
    if (this.kind === 'ov' && this.items.length >= 6) {
      const boxW = 272;
      const boxH = 152;
      const boxX = W - boxW - 22;
      const boxY = H - boxH - 20;
      const subIndices = [1, 2, 4]; // B(环宇城/全季), C(香洲港), E(九洲港)
      const subItems = subIndices.map((i) => ({ item: this.items[i], realIdx: i }));
      const subProj = createGeoProjector(
        subItems.map(({ item }) => ({ lat: item.lat, lng: item.lng })),
        boxW,
        boxH - 28,
        34,
      );
      parts.push(`<g transform="translate(${boxX}, ${boxY})">`);
      parts.push(`<rect width="${boxW}" height="${boxH}" rx="14" fill="#ffffff" fill-opacity="0.95" stroke="#94a3b8" stroke-width="1.6"/>`);
      parts.push(`<text x="12" y="19" font-size="10.2" font-weight="800" fill="#0f172a">🔍 市区三点相对位置（B·C·E）</text>`);
      parts.push(`<line x1="0" y1="26" x2="${boxW}" y2="26" stroke="#e2e8f0" stroke-width="1"/>`);

      const pB = subProj.project(this.items[1].lat, this.items[1].lng);
      const pC = subProj.project(this.items[2].lat, this.items[2].lng);
      const pE = subProj.project(this.items[4].lat, this.items[4].lng);
      parts.push(`<path d="M${pB.x} ${pB.y + 24} L${pC.x} ${pC.y + 24}" fill="none" stroke="#ec4899" stroke-width="2.4" stroke-dasharray="5 4"/>`);

      const labelCfg = {
        1: { text: 'B 环宇城/全季', dx: -14, dy: 3.6, anchor: 'end' },
        2: { text: 'C 香洲港(09:00去)', dx: -14, dy: 3.6, anchor: 'end' },
        4: { text: 'E 九洲港(11:05回)', dx: 14, dy: 3.6, anchor: 'start' },
      };
      subItems.forEach(({ item, realIdx }) => {
        const isAct = this.activeIdx === realIdx;
        const sp = subProj.project(item.lat, item.lng);
        const cx = sp.x;
        const cy = sp.y + 24;
        const lc = labelCfg[realIdx];
        parts.push(`
          <g class="map-node${isAct ? ' is-active' : ''}" data-svg-idx="${realIdx}" transform="translate(${cx}, ${cy})">
            <g class="node-inner">
              <circle r="${isAct ? 12.5 : 10.5}" fill="${escapeHtml(item.color)}" stroke="#ffffff" stroke-width="2.2"/>
              <text x="0" y="3.6" text-anchor="middle" font-size="9.6" font-weight="900" fill="#ffffff" pointer-events="none">${escapeHtml(item.code)}</text>
            </g>
          </g>
          <text x="${cx + lc.dx}" y="${cy + lc.dy}" text-anchor="${lc.anchor}" font-size="9.2" font-weight="800" fill="#0f172a" pointer-events="none">${escapeHtml(lc.text)}</text>
        `);
      });
      parts.push('</g>');
    }

    // 指北针
    const compX = W - 44;
    const compY = this.kind === 'gs' ? H - 46 : 52;
    parts.push(`
      <g transform="translate(${compX}, ${compY})" pointer-events="none">
        <circle r="21" fill="#ffffff" fill-opacity="0.92" stroke="#94a3b8" stroke-width="1.4"/>
        <polygon points="0,-14 -5,2 0,-1 5,2" fill="#e11d48"/>
        <polygon points="0,14 -5,2 0,-1 5,2" fill="#94a3b8"/>
        <text x="0" y="-16" text-anchor="middle" font-size="8.5" font-weight="900" fill="#0f172a">N</text>
      </g>
    `);

    // 真实计算比例尺
    parts.push(`
      <g transform="translate(26, ${H - 28})" pointer-events="none">
        <rect x="-8" y="-14" width="${scalePx + 66}" height="28" rx="8" fill="#ffffff" fill-opacity="0.9" stroke="#cbd5e1" stroke-width="1.1"/>
        <path d="M0 4 L0 8 L${scalePx} 8 L${scalePx} 4" fill="none" stroke="#0f172a" stroke-width="2.2"/>
        <text x="${scalePx / 2}" y="1" text-anchor="middle" font-size="9.5" font-weight="800" fill="#0f172a">${escapeHtml(formatScaleLabel(scaleMeters))}</text>
        <text x="${scalePx + 10}" y="4" font-size="8.8" font-weight="700" fill="#64748b">实测比例</text>
      </g>
    `);

    parts.push('</svg>');

    this.svgStageEl.innerHTML = parts.join('');
    this.applySvgZoom();

    this.svgStageEl.querySelectorAll('[data-svg-idx]').forEach((node) => {
      node.addEventListener('click', () => {
        const idx = Number(node.getAttribute('data-svg-idx'));
        if (Number.isInteger(idx)) {
          this.onSelect(idx);
        }
      });
    });
  }
}
