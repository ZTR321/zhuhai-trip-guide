import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

import {
  wgs84ToGcj02,
  toLayerLatLng,
  haversineMeters,
  formatLegMeta,
  buildAmapNavUrl,
  buildAmapSearchUrl,
  createGeoProjector,
  computeChecklistStats,
  buildViewConeLatLngs,
} from '../src/core/geo-engine.js';

import {
  GS_STEPS,
  GS_EXTRA_POIS,
  CL_STEPS,
  CL_EXTRA_POIS,
  CL_SHOW_TABLE,
  OV_HUBS,
  SAT_PLANS,
  SAT_BOOKED_CARDS,
  SAT_FLOWER_SHOPS,
  CHECKLIST_DATA,
} from '../src/data/trip-data.js';

test('wgs84ToGcj02 对珠海坐标执行合理范围火星纠偏，对海外与非法输入安全兜底', () => {
  const lat = 22.137813;
  const lng = 113.815873;
  const [gLat, gLng] = wgs84ToGcj02(lat, lng);
  const shiftM = haversineMeters(lat, lng, gLat, gLng);
  assert.ok(shiftM >= 200 && shiftM <= 800, `期望珠海偏移在 200~800m，实际 ${shiftM}m`);
  assert.ok(gLng > lng, '珠三角 GCJ-02 经度应略大于 WGS-84');

  assert.deepEqual(wgs84ToGcj02(35.6812, 139.7671), [35.6812, 139.7671]);

  for (const bad of [undefined, 'abc', NaN, Infinity]) {
    const [bLat, bLng] = wgs84ToGcj02(bad, bad);
    assert.ok(Number.isFinite(bLat) && Number.isFinite(bLng));
    assert.deepEqual([bLat, bLng], [0, 0]);
  }
});

test('toLayerLatLng 按底图自动切换 WGS-84 与 GCJ-02', () => {
  const raw = [22.101229, 113.532922];
  assert.deepEqual(toLayerLatLng(raw[0], raw[1], 'osm'), raw);
  const amap = toLayerLatLng(raw[0], raw[1], 'amap_road');
  const sat = toLayerLatLng(raw[0], raw[1], 'amap_sat');
  assert.deepEqual(amap, sat);
  assert.notDeepEqual(amap, raw);
});

test('haversineMeters 与 formatLegMeta 距离耗时估算准确', () => {
  // 金湾机场 T1 (A) <-> 香洲港 (C) 直线约 35~42km
  const airport = OV_HUBS[0];
  const xiangzhou = OV_HUBS[2];
  const jiuzhou = OV_HUBS[4];
  const chimelong = OV_HUBS[5];

  const airToPort = haversineMeters(airport.lat, airport.lng, xiangzhou.lat, xiangzhou.lng);
  assert.ok(airToPort >= 35000 && airToPort <= 42000, `实际直线距离 ${airToPort}m`);

  // 九洲港确实比香洲港更靠近长隆海洋王国
  const jzToCl = haversineMeters(jiuzhou.lat, jiuzhou.lng, chimelong.lat, chimelong.lng);
  const xzToCl = haversineMeters(xiangzhou.lat, xiangzhou.lng, chimelong.lat, chimelong.lng);
  assert.ok(jzToCl < xzToCl, `九洲港(${jzToCl}m)应近于香洲港(${xzToCl}m)`);

  // 桂山码头 (id 1) <-> 桂山舰纪念公园 (id 9) 直线约 550~700m
  const pier = GS_STEPS.find((s) => s.id === 1);
  const park = GS_STEPS.find((s) => s.id === 9);
  const pierToPark = haversineMeters(pier.lat, pier.lng, park.lat, park.lng);
  assert.ok(pierToPark >= 550 && pierToPark <= 700, `实际直线距离 ${pierToPark}m`);

  assert.equal(formatLegMeta(null, park, 'walk'), null);
  assert.match(formatLegMeta(pier, park, 'walk').text, /步行/);
  assert.match(formatLegMeta(pier, GS_STEPS[2], 'bus').text, /观光车/);
  assert.match(formatLegMeta(xiangzhou, pier, 'ferry').text, /航程/);
  assert.match(formatLegMeta(airport, xiangzhou, 'car').text, /车程/);
});

test('buildAmapNavUrl 与 buildAmapSearchUrl 生成正确高德调起 URI', () => {
  const lat = 22.139806;
  const lng = 113.812367;
  const [gLat, gLng] = wgs84ToGcj02(lat, lng);
  const url = buildAmapNavUrl(lat, lng, '桂山灯塔一号堤');
  assert.ok(url.startsWith('https://uri.amap.com/marker?'));
  assert.ok(url.includes(`position=${gLng},${gLat}`));
  assert.ok(url.includes(`name=${encodeURIComponent('桂山灯塔一号堤')}`));
  assert.ok(url.includes('coordinate=gaode'));

  const searchUrl = buildAmapSearchUrl('里苑中桂岛度假酒店', '珠海');
  assert.ok(searchUrl.startsWith('https://uri.amap.com/search?'));
  assert.ok(searchUrl.includes(`keyword=${encodeURIComponent('里苑中桂岛度假酒店')}`));
  assert.ok(searchUrl.includes(`city=${encodeURIComponent('珠海')}`));
});

test('createGeoProjector 等比例投影落在画布安全边距内且比例尺为正数', () => {
  const W = 920;
  const H = 600;
  const pad = 76;
  const proj = createGeoProjector(GS_STEPS, W, H, pad);
  assert.ok(Number.isFinite(proj.metersPerPx) && proj.metersPerPx > 0);
  for (const s of GS_STEPS) {
    const p = proj.project(s.lat, s.lng);
    assert.ok(p.x >= pad - 0.5 && p.x <= W - pad + 0.5, `x=${p.x} 越界`);
    assert.ok(p.y >= pad - 0.5 && p.y <= H - pad + 0.5, `y=${p.y} 越界`);
  }
});

test('buildViewConeLatLngs 生成 18 顶点朝西烟花视角扇形', () => {
  const fw = CL_STEPS[13];
  const cone = buildViewConeLatLngs(fw.lat, fw.lng, 260, 52, 240, 'osm');
  assert.equal(cone.length, 18);
  assert.ok(cone.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng)));
  assert.ok(cone[9][1] < fw.lng, '烟花视角应朝西指向鲸鲨馆');
});

test('computeChecklistStats 正确统计 18 项清单与边界输入', () => {
  assert.deepEqual(computeChecklistStats(CHECKLIST_DATA, null), { total: 18, done: 0, pct: 0 });
  assert.deepEqual(
    computeChecklistStats(CHECKLIST_DATA, { v4_f1: true, v4_f2: true, v4_h1: true, unknown: true }),
    { total: 18, done: 3, pct: 17 },
  );
  const all = {};
  for (const g of CHECKLIST_DATA) {
    for (const it of g.items) all[it.id] = true;
  }
  assert.deepEqual(computeChecklistStats(CHECKLIST_DATA, all), { total: 18, done: 18, pct: 100 });
});

test('v3.2 真实地理方位、实体花店与零 PII 公开仓库护栏', () => {
  assert.equal(GS_STEPS.length, 12);
  assert.equal(CL_STEPS.length, 14);
  assert.equal(OV_HUBS.length, 6);
  assert.equal(SAT_BOOKED_CARDS.length, 3);
  assert.equal(SAT_FLOWER_SHOPS.length, 5);
  assert.deepEqual(Object.keys(SAT_PLANS), ['mall', 'beishan']);
  assert.ok(CL_SHOW_TABLE.length >= 6);
  assert.match(SAT_BOOKED_CARDS[0].addr, /金鸡路\s*1\s*号/);

  // 公开仓库零敏感隐私泄漏检查（通用模式：身份证号、手机号、邮箱、电子客票号）
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const dataSrc = fs.readFileSync(path.join(__dirname, '../src/data/trip-data.js'), 'utf8');
  for (const content of [html, dataSrc]) {
    assert.ok(!/\d{17}[\dXx]/.test(content), '检测到疑似身份证号');
    assert.ok(!/1[3-9]\d{9}/.test(content), '检测到疑似手机号');
    assert.ok(!/1[3-9]\d\*{4}\d{4}/.test(content), '检测到疑似脱敏手机号');
    assert.ok(!/[\w.-]+@[\w.-]+\.\w+/.test(content), '检测到疑似邮箱');
    assert.ok(!/\b\d{13}\b/.test(content), '检测到疑似电子客票号');
  }

  // 机场到环宇城比到香洲港更近
  const airToMall = haversineMeters(OV_HUBS[0].lat, OV_HUBS[0].lng, OV_HUBS[1].lat, OV_HUBS[1].lng);
  const airToXz = haversineMeters(OV_HUBS[0].lat, OV_HUBS[0].lng, OV_HUBS[2].lat, OV_HUBS[2].lng);
  assert.ok(airToMall < airToXz, `机场到环宇城(${airToMall}m)应近于到香洲港(${airToXz}m)`);

  // 确认已订里苑使用精搜导航且已标注 isHotel
  const hotel = GS_STEPS.find((s) => s.isHotel);
  assert.ok(hotel && hotel.useSearchNav === true);
  assert.match(hotel.title, /里苑·中桂岛/);

  // 确认桂山岛真实方位
  const pier = GS_STEPS.find((s) => s.id === 1);
  const dolphinBay = GS_STEPS.find((s) => s.id === 4);
  const yiwanBeach = GS_STEPS.find((s) => s.id === 8);
  const shipPark = GS_STEPS.find((s) => s.id === 9);
  const breakwaterTower = GS_STEPS.find((s) => s.id === 10);
  const returnStep = GS_STEPS.find((s) => s.id === 12);

  assert.ok(dolphinBay.lat > pier.lat, '海豚湾应在码头东北偏北');
  assert.ok(yiwanBeach.lat > pier.lat, '一湾沙滩应在码头北侧');
  assert.ok(shipPark.lat < pier.lat, '桂山舰纪念公园应在码头南侧');
  assert.ok(breakwaterTower.lng < pier.lng, '一号堤网红灯塔应在西侧防波堤');
  assert.match(returnStep.title, /10:20.*九洲港/);
  assert.ok(GS_EXTRA_POIS.some((p) => p.icon === '⚠️' && p.label.includes('海事灯塔')));

  // 确认总览闭环：B 环宇城/全季（西）、C 香洲港（东北）、E 九洲港（东南）
  assert.match(OV_HUBS[1].name, /环宇城.*全季/);
  assert.match(OV_HUBS[2].name, /香洲港/);
  assert.match(OV_HUBS[4].name, /九洲港/);
  assert.ok(OV_HUBS[1].lng < OV_HUBS[4].lng, '环宇城位于九洲港西侧');
  assert.ok(OV_HUBS[2].lat > OV_HUBS[4].lat, '香洲港位于九洲港北侧');

  // 确认长隆东西南北真实方位
  const gate = CL_STEPS.find((s) => s.id === 1);
  const dolphinTheater = CL_STEPS.find((s) => s.id === 3);
  const whaleShark = CL_STEPS.find((s) => s.id === 6);
  const belugaTheater = CL_STEPS.find((s) => s.id === 8);
  const lake = CL_EXTRA_POIS.find((p) => p.label.includes('横琴海'));

  assert.ok(gate.lng > lake.lng && lake.lng > whaleShark.lng);
  assert.ok(dolphinTheater.lat > lake.lat && lake.lat > belugaTheater.lat);
});

test('CSS 回归护栏：防止时间轴表格在移动端撑宽卡片与总览离线 SVG 截断', () => {
  const css = fs.readFileSync(path.join(__dirname, '../styles.css'), 'utf8');
  assert.match(css, /\.timeline-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.day-block\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.map-stage-ov\s+\.svg-fallback-wrap\s*\{[^}]*max-height:\s*7[0-9]{2}px/);
  assert.match(css, /\.geo-fix-item\s*>\s*strong\s*\{/);
});
