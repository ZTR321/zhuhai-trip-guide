// 纯函数地理与业务逻辑引擎（供浏览器与 Node 单测直接复用）

const PI = Math.PI;
const EARTH_A = 6378245.0;
const EARTH_EE = 0.00669342162296594323;

function outOfChina(lat, lng) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

/**
 * 标准 WGS-84（GPS / OpenStreetMap）转 GCJ-02（高德/腾讯火星坐标系）
 * 解决国内高德地图底图 300~500 米偏移问题
 */
export function wgs84ToGcj02(lat, lng) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
    return [0, 0];
  }
  if (outOfChina(numLat, numLng)) {
    return [numLat, numLng];
  }
  let dLat = transformLat(numLng - 105.0, numLat - 35.0);
  let dLng = transformLng(numLng - 105.0, numLat - 35.0);
  const radLat = (numLat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EARTH_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((EARTH_A * (1 - EARTH_EE)) / (magic * sqrtMagic)) * PI);
  dLng = (dLng * 180.0) / ((EARTH_A / sqrtMagic) * Math.cos(radLat) * PI);
  return [Number((numLat + dLat).toFixed(6)), Number((numLng + dLng).toFixed(6))];
}

/**
 * 根据底图类型自动返回适配坐标（高德系用 GCJ-02，OSM/Carto 用 WGS-84）
 */
export function toLayerLatLng(lat, lng, baseLayerId = 'amap_road') {
  if (baseLayerId === 'osm') {
    return [Number(lat), Number(lng)];
  }
  return wgs84ToGcj02(lat, lng);
}

/**
 * Haversine 球面距离（米）
 */
export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * 格式化两站之间的距离与预估耗时
 */
export function formatLegMeta(fromPoint, toPoint, mode = 'walk') {
  if (!fromPoint || !toPoint) return null;
  const straightM = haversineMeters(fromPoint.lat, fromPoint.lng, toPoint.lat, toPoint.lng);
  const roadFactor = mode === 'ferry' ? 1.12 : mode === 'bus' ? 1.38 : mode === 'walk' ? 1.24 : 1.28;
  const estM = Math.round(straightM * roadFactor);
  const distText = estM >= 1000 ? `${(estM / 1000).toFixed(1)} 公里` : `${Math.max(30, estM)} 米`;

  if (mode === 'bus') {
    const mins = Math.max(3, Math.round(estM / 320));
    return { meters: estM, distText, mins, text: `🚌 观光车约 ${distText} · ${mins} 分钟` };
  }
  if (mode === 'ferry') {
    const mins = Math.max(10, Math.round(estM / 600));
    return { meters: estM, distText, mins, text: `⛴️ 航程约 ${distText} · ${mins} 分钟` };
  }
  if (mode === 'car') {
    const mins = Math.max(5, Math.round(estM / 800));
    return { meters: estM, distText, mins, text: `🚕 车程约 ${distText} · ${mins} 分钟` };
  }
  const mins = Math.max(1, Math.round(estM / 68)); // 悠闲散步 ~4.1 km/h
  return { meters: estM, distText, mins, text: `👣 步行约 ${distText} · ${mins} 分钟` };
}

/**
 * 生成高德地图一键定位/导航 URI（使用精确 GCJ-02 坐标）
 */
export function buildAmapNavUrl(lat, lng, name) {
  const [gLat, gLng] = wgs84ToGcj02(lat, lng);
  const encodedName = encodeURIComponent(String(name || '目的地'));
  return `https://uri.amap.com/marker?position=${gLng},${gLat}&name=${encodedName}&coordinate=gaode&callnative=1`;
}

/**
 * 生成高德地图按关键词搜 POI 链接（适合酒店/餐厅精确到正门入口）
 */
export function buildAmapSearchUrl(keyword, city = '珠海') {
  const kw = encodeURIComponent(String(keyword || '珠海'));
  const ct = encodeURIComponent(String(city || '珠海'));
  return `https://uri.amap.com/search?keyword=${kw}&city=${ct}&callnative=1`;
}

/**
 * 生成等比例真实经纬度 -> 离线 SVG 画布投影器（考虑纬度 cos 缩放，绝不变形）
 */
export function createGeoProjector(points, width = 920, height = 620, padding = 76) {
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);

  const midLatRad = (((minLat + maxLat) / 2) * PI) / 180;
  const cosLat = Math.cos(midLatRad);

  const spanX = Math.max(0.001, (maxLng - minLng) * cosLat);
  const spanY = Math.max(0.001, maxLat - minLat);

  const usableW = width - padding * 2;
  const usableH = height - padding * 2;
  const scale = Math.min(usableW / spanX, usableH / spanY);

  const drawnW = spanX * scale;
  const drawnH = spanY * scale;
  const offsetX = (width - drawnW) / 2;
  const offsetY = (height - drawnH) / 2;

  const project = (lat, lng) => ({
    x: Number((offsetX + (lng - minLng) * cosLat * scale).toFixed(1)),
    y: Number((offsetY + (maxLat - lat) * scale).toFixed(1)),
  });

  // 计算每像素对应多少米，用于绘制真实比例尺
  const metersPerDegLat = 111132;
  const metersPerPx = metersPerDegLat / scale;

  return { project, metersPerPx, width, height };
}

/**
 * 计算行前清单完成统计
 */
export function computeChecklistStats(groups, savedMap) {
  const map = savedMap && typeof savedMap === 'object' ? savedMap : {};
  let total = 0;
  let done = 0;
  for (const g of groups || []) {
    for (const it of g.items || []) {
      total += 1;
      if (map[it.id]) done += 1;
    }
  }
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return { total, done, pct };
}

/**
 * 计算从中心点出发的视角扇形多边形（用于长隆烟花秀最佳朝向可视化）
 */
export function buildViewConeLatLngs(originLat, originLng, bearingDeg, spreadDeg, radiusM, baseLayerId = 'amap_road') {
  const pts = [toLayerLatLng(originLat, originLng, baseLayerId)];
  const steps = 16;
  const start = bearingDeg - spreadDeg / 2;
  const metersPerDegLat = 111132;
  const metersPerDegLng = 111320 * Math.cos((originLat * PI) / 180);

  for (let i = 0; i <= steps; i += 1) {
    const angle = ((start + (spreadDeg * i) / steps) * PI) / 180;
    const dLat = (Math.cos(angle) * radiusM) / metersPerDegLat;
    const dLng = (Math.sin(angle) * radiusM) / metersPerDegLng;
    pts.push(toLayerLatLng(originLat + dLat, originLng + dLng, baseLayerId));
  }
  return pts;
}
