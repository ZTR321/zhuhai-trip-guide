import test from 'node:test';
import assert from 'node:assert/strict';

import {
  wgs84ToGcj02,
  toLayerLatLng,
  haversineMeters,
  formatLegMeta,
  buildAmapNavUrl,
  createGeoProjector,
  computeChecklistStats,
  buildViewConeLatLngs,
} from '../src/core/geo-engine.js';

import {
  GS_STEPS,
  GS_EXTRA_POIS,
  CL_STEPS,
  CL_EXTRA_POIS,
  OV_HUBS,
  CHECKLIST_DATA,
} from '../src/data/trip-data.js';

test('wgs84ToGcj02 对珠海坐标执行合理范围火星纠偏，对海外与非法输入安全兜底', () => {
  const lat = 22.137813;
  const lng = 113.815873;
  const [gLat, gLng] = wgs84ToGcj02(lat, lng);
  const shiftM = haversineMeters(lat, lng, gLat, gLng);
  assert.ok(shiftM >= 200 && shiftM <= 800, `期望珠海偏移在 200~800m，实际 ${shiftM}m`);
  assert.ok(gLng > lng, '珠三角 GCJ-02 经度应略大于 WGS-84');

  // 海外坐标（东京）保持原值
  assert.deepEqual(wgs84ToGcj02(35.6812, 139.7671), [35.6812, 139.7671]);

  // 非法输入不产生 NaN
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
  // 金湾机场 T1 <-> 香洲港 直线约 35~42km
  const airport = OV_HUBS[0];
  const xiangzhou = OV_HUBS[1];
  const airToPort = haversineMeters(airport.lat, airport.lng, xiangzhou.lat, xiangzhou.lng);
  assert.ok(airToPort >= 35000 && airToPort <= 42000, `实际直线距离 ${airToPort}m`);

  // 桂山码头 <-> 桂山舰纪念公园 直线约 550~700m
  const pier = GS_STEPS[0];
  const park = GS_STEPS[9];
  const pierToPark = haversineMeters(pier.lat, pier.lng, park.lat, park.lng);
  assert.ok(pierToPark >= 550 && pierToPark <= 700, `实际直线距离 ${pierToPark}m`);

  assert.equal(formatLegMeta(null, park, 'walk'), null);
  const walkMeta = formatLegMeta(pier, park, 'walk');
  assert.match(walkMeta.text, /步行/);
  assert.ok(walkMeta.mins >= 5 && walkMeta.mins <= 20);

  const busMeta = formatLegMeta(pier, GS_STEPS[2], 'bus');
  assert.match(busMeta.text, /观光车/);

  const ferryMeta = formatLegMeta(xiangzhou, pier, 'ferry');
  assert.match(ferryMeta.text, /航程/);

  const carMeta = formatLegMeta(airport, xiangzhou, 'car');
  assert.match(carMeta.text, /车程/);
});

test('buildAmapNavUrl 输出编码后的 GCJ-02 经度在前 URI', () => {
  const lat = 22.139806;
  const lng = 113.812367;
  const [gLat, gLng] = wgs84ToGcj02(lat, lng);
  const url = buildAmapNavUrl(lat, lng, '桂山灯塔一号堤');
  assert.ok(url.startsWith('https://uri.amap.com/marker?'));
  assert.ok(url.includes(`position=${gLng},${gLat}`), `期望 position=${gLng},${gLat}，实际 ${url}`);
  assert.ok(url.includes(`name=${encodeURIComponent('桂山灯塔一号堤')}`));
  assert.ok(url.includes('coordinate=gaode'));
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
  for (const [lat, lng] of cone) {
    assert.ok(Number.isFinite(lat) && Number.isFinite(lng));
  }
  // 扇形中轴点（索引 9）位于起点正西侧
  assert.ok(cone[9][1] < fw.lng, '烟花视角应朝西指向鲸鲨馆');
});

test('computeChecklistStats 正确统计空值、部分勾选、全选并忽略未知 ID', () => {
  assert.deepEqual(computeChecklistStats(CHECKLIST_DATA, null), { total: 13, done: 0, pct: 0 });
  assert.deepEqual(computeChecklistStats(CHECKLIST_DATA, { c1: true, c6: true, unknown_id: true }), {
    total: 13,
    done: 2,
    pct: 15,
  });
  const all = {};
  for (const g of CHECKLIST_DATA) {
    for (const it of g.items) all[it.id] = true;
  }
  assert.deepEqual(computeChecklistStats(CHECKLIST_DATA, all), { total: 13, done: 13, pct: 100 });
});

test('真实地理方位不变量：防止桂山岛南北颠倒与长隆朝向回退', () => {
  assert.equal(GS_STEPS.length, 11);
  assert.equal(CL_STEPS.length, 14);
  assert.equal(OV_HUBS.length, 6);
  assert.ok(GS_EXTRA_POIS.some((p) => p.icon === '⚠️' && p.label.includes('海事灯塔')));
  assert.ok(CL_EXTRA_POIS.some((p) => p.label.includes('雨林餐厅')));

  // 桂山岛不变量
  const pier = GS_STEPS.find((s) => s.id === 1);
  const dolphinBay = GS_STEPS.find((s) => s.id === 5);
  const yiwanBeach = GS_STEPS.find((s) => s.id === 8);
  const breakwaterTower = GS_STEPS.find((s) => s.id === 9);
  const shipPark = GS_STEPS.find((s) => s.id === 10);

  assert.ok(dolphinBay.lat > pier.lat, '海豚湾沙滩应在桂山码头东北偏北');
  assert.ok(yiwanBeach.lat > pier.lat, '一湾沙滩应在桂山码头北侧（出码头往左）');
  assert.ok(breakwaterTower.lng < pier.lng, '一号堤网红灯塔应伸向西侧海面');
  assert.ok(shipPark.lat < pier.lat, '桂山舰纪念公园应在桂山码头南侧（出码头往右）');

  // 长隆不变量
  const gate = CL_STEPS.find((s) => s.id === 1);
  const dolphinTheater = CL_STEPS.find((s) => s.id === 3);
  const whaleShark = CL_STEPS.find((s) => s.id === 6);
  const belugaTheater = CL_STEPS.find((s) => s.id === 8);
  const lake = CL_EXTRA_POIS.find((p) => p.label.includes('横琴海'));

  assert.ok(gate.lng > lake.lng && lake.lng > whaleShark.lng, '海洋大街在东、横琴海居中、鲸鲨馆在西');
  assert.ok(dolphinTheater.lat > lake.lat && lake.lat > belugaTheater.lat, '海豚剧场在北、白鲸剧场在南');
});
