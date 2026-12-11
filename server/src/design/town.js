// 小镇建造模式：把“单地块单栋建筑”扩展成多地块聚落。
// 输入一句任务书（可含主题/规模/密度关键词），输出确定性的小镇方案：
// 街道 + 地块 + 每栋建筑体量 + 水岸 + 广场 + 配景，前端直接按此建模。
// 所有随机量都由 seed 驱动，同一个 seed 永远得到同一个小镇。

export const TOWN_THEMES = {
  jiangnan: {
    label: '江南水乡',
    desc: '白墙黛瓦、临水吊脚、石板街与河埠头',
    floors: [2, 2, 1],
    storeyH: 3.05,
    wall: '#e8e2d4',
    roof: '#42474b',
    trim: '#4b3a2c',
    plinth: '#9b958a',
    paving: '#b9b3a6',
    timber: true,
    water: true,
    pitch: [28, 34],
    overhang: 0.85,
  },
  medieval: {
    label: '中世纪山麓',
    desc: '深色木构架、陡坡瓦顶、毛石基座与晒场',
    floors: [2, 1, 2],
    storeyH: 3.15,
    wall: '#cdb995',
    roof: '#463a30',
    trim: '#3a2a1f',
    plinth: '#8d8577',
    paving: '#a49a89',
    timber: true,
    water: false,
    pitch: [40, 46],
    overhang: 0.75,
  },
  modern: {
    label: '现代聚落',
    desc: '浅色抹灰、缓坡金属屋面、连续街墙',
    floors: [2, 3, 2],
    storeyH: 3.3,
    wall: '#dbd8d1',
    roof: '#69707a',
    trim: '#8a9099',
    plinth: '#b6b2a9',
    paving: '#c2bdb3',
    timber: false,
    water: false,
    pitch: [18, 24],
    overhang: 0.6,
  },
};

const SIZES = {
  small: { width: 96, depth: 72, label: '小村落' },
  medium: { width: 132, depth: 96, label: '小镇' },
  large: { width: 180, depth: 126, label: '大集镇' },
};

const DENSITY = {
  low: { lotW: 11.5, gap: 2.8, band: 17, label: '疏' },
  medium: { lotW: 9.4, gap: 1.9, band: 14.5, label: '中' },
  high: { lotW: 8.0, gap: 1.2, band: 12.0, label: '密' },
};

const KINDS = {
  house: '民居',
  shop: '临街店铺',
  barn: '仓房',
  tower: '望楼',
  boathouse: '船屋',
};

function hashSeed(input) {
  let h = 2166136261;
  const s = String(input || 'town');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  let t = a >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;

/** 从任务书里读主题 / 规模 / 密度 / 栋数。 */
export function parseTownBrief(brief = '') {
  const text = String(brief);
  let theme = 'medieval';
  if (/江南|水乡|白墙|黛瓦|徽派|河埠|乌镇|周庄|水街/.test(text)) theme = 'jiangnan';
  else if (/现代|简约|新城|社区|街区|钢|混凝土/.test(text)) theme = 'modern';
  else if (/中世纪|山麓|木构|农舍|village|medieval|城堡|石墙/.test(text)) theme = 'medieval';

  let size = 'medium';
  if (/大集|大镇|镇区|大型|大规模/.test(text)) size = 'large';
  else if (/小村|村落|小规模|聚落|小型/.test(text)) size = 'small';

  let density = 'medium';
  if (/疏|松散|低密度|田园/.test(text)) density = 'low';
  else if (/密集|高密度|紧凑|街屋|连排/.test(text)) density = 'high';

  let count = 0;
  const m = text.match(/(\d{1,3})\s*(栋|户|座|宅)/);
  if (m) count = Math.max(3, Math.min(80, Number(m[1])));
  return { theme, size, density, count };
}

function laneStreets(site, streetHalf, bands, width) {
  const streets = [{
    id: 'main',
    x1: -site.width / 2 + 3,
    z1: 0,
    x2: site.width / 2 - 3,
    z2: 0,
    width: width,
    kind: 'main',
    name: '主街',
  }];
  // 每一排地块后面留一条巷道
  bands.forEach((band, i) => {
    const z = band.backZ;
    if (Math.abs(z) < site.depth / 2 - 3) {
      streets.push({
        id: `lane-${i}`,
        x1: -site.width / 2 + 4,
        z1: z,
        x2: site.width / 2 - 4,
        z2: z,
        width: 3.2,
        kind: 'lane',
        name: `巷 ${i + 1}`,
      });
    }
  });
  return streets;
}

function makePlot(rng, themeDef, band, x, lotW, opts) {
  const { densityDef, sizeDef } = opts;
  const gap = densityDef.gap;
  const lotD = band.depth;
  const bw = Math.min(lotW - 1.3, 10.4);
  const yard = Math.max(2.6, lotD - bw * 0.0 - 7.6);
  const bd = Math.max(5.2, Math.min(lotD - 3.4, 8.6));
  const floors = themeDef.floors[Math.floor(rng() * themeDef.floors.length)];
  const roofPitch = themeDef.pitch[0] + rng() * (themeDef.pitch[1] - themeDef.pitch[0]);
  const kindRoll = rng();
  let kind = 'house';
  if (band.row === 0 && kindRoll > 0.78) kind = 'shop';
  else if (band.water && kindRoll > 0.55) kind = 'boathouse';
  else if (kindRoll > 0.93) kind = 'barn';

  const frontZ = band.frontZ - band.facing * (0.9 + rng() * 1.1);
  const centerZ = frontZ - band.facing * (bd / 2);
  const storeyH = themeDef.storeyH;
  const wallH = round2(floors * storeyH);
  const halfSpan = bd / 2 + themeDef.overhang;
  const rise = round2(halfSpan * Math.tan((roofPitch * Math.PI) / 180));

  return {
    id: `plot-${String(opts.index).padStart(2, '0')}`,
    index: opts.index,
    kind,
    kindLabel: KINDS[kind] || '民居',
    x: round2(x),
    z: round2(centerZ),
    rotation: band.facing > 0 ? 0 : Math.PI,
    facing: band.facing,
    lot: { w: round1(lotW), d: round1(lotD) },
    building: {
      w: round1(bw),
      d: round1(bd),
      floors,
      storeyH,
      wallH,
      rise,
      height: round2(wallH + rise),
      setback: 1.35,
      yard: round2(Math.max(1.8, lotD - bd - 2.4)),
    },
    roof: {
      type: 'gable',
      pitch: round1(roofPitch),
      overhang: themeDef.overhang,
      // 统一顺街屋脊会显得像兵营，约四分之一转 90°，形成山墙临街的错落
      ridge: rng() > 0.74 ? 'z' : 'x',
      material: themeDef.roof,
    },
    facade: {
      wall: themeDef.wall,
      trim: themeDef.trim,
      plinth: themeDef.plinth,
      timber: themeDef.timber,
      shopfront: kind === 'shop',
      awning: kind === 'shop' || rng() > 0.86,
      chimney: kind !== 'boathouse' && rng() > 0.45,
      stoneBase: rng() > 0.25,
    },
    yard: {
      fence: kind === 'house' && rng() > 0.45,
      trees: Array.from({ length: rng() > 0.55 ? 2 : 1 }, () => ({
        x: round2((rng() - 0.5) * Math.max(1, bw - 2)),
        z: round2(-(bd / 2) - 1.1 - rng() * Math.max(0.6, lotD - bd - 2.6)),
        r: round2(0.9 + rng() * 0.5),
      })),
      props: [],
    },
    area: {
      footprint: round1(bw * bd),
      gfa: round1(bw * bd * floors),
    },
  };
}

export function generateTown(brief = '', options = {}) {
  const parsed = parseTownBrief(brief);
  const themeKey = TOWN_THEMES[options.theme] ? options.theme : parsed.theme;
  const themeDef = TOWN_THEMES[themeKey];
  const sizeKey = SIZES[options.size] ? options.size : parsed.size;
  const sizeDef = SIZES[sizeKey];
  const densityKey = DENSITY[options.density] ? options.density : parsed.density;
  const densityDef = DENSITY[densityKey];

  const seed = options.seed ?? hashSeed(`${brief}|${themeKey}|${sizeKey}|${densityKey}|${Date.now()}`);
  const rng = mulberry32(seed);
  const width = Number(options.width) || sizeDef.width;
  const depth = Number(options.depth) || sizeDef.depth;
  const site = { width, depth, unit: 'm' };
  const margin = 4.5;
  const streetHalf = 4.0;
  const bandDepth = densityDef.band;

  const hasWater = options.water === true ? true : (options.water === false ? false : themeDef.water);
  const canalDepth = hasWater ? 10 : 0;
  const canalStart = streetHalf + 2.2;
  const canal = hasWater
    ? {
      x: 0,
      z: round2(canalStart + canalDepth / 2),
      w: round2(width - margin * 2),
      d: canalDepth,
      level: -1.15,
    }
    : null;

  const bands = [];
  const northUsable = depth / 2 - streetHalf - margin;
  // 用地要铺满：按可用进深均分排数，避免场地两侧留下大片空草地
  const rowsNorth = Math.max(1, Math.min(4, Math.round(northUsable / bandDepth)));
  const northBand = northUsable / rowsNorth;
  for (let i = 0; i < rowsNorth; i += 1) {
    const frontZ = -(streetHalf + 1.5 + i * northBand);
    bands.push({ side: 'north', row: i, facing: 1, frontZ, depth: northBand - densityDef.gap, backZ: frontZ - northBand, water: false });
  }
  const southStart = hasWater ? canalStart + canalDepth + 2.4 : streetHalf + 1.5;
  const southUsable = depth / 2 - southStart - margin;
  const rowsSouth = Math.max(1, Math.min(4, Math.round(southUsable / bandDepth)));
  const southBand = southUsable / rowsSouth;
  for (let i = 0; i < rowsSouth; i += 1) {
    const frontZ = southStart + i * southBand;
    bands.push({ side: 'south', row: i, facing: -1, frontZ, depth: southBand - densityDef.gap, backZ: frontZ + southBand, water: hasWater && i === 0 });
  }

  // 广场占位：主街西端，横跨街道两侧各半排
  const plaza = {
    x: round2(-width / 2 + 17),
    z: 0,
    w: 20,
    d: round2(streetHalf * 2 + 6),
    name: '村口广场',
  };
  const plazaRect = {
    x1: plaza.x - plaza.w / 2 - 1,
    x2: plaza.x + plaza.w / 2 + 1,
    z1: plaza.z - plaza.d / 2 - 1,
    z2: plaza.z + plaza.d / 2 + 1,
  };
  const inPlaza = (x, z, w, d) => !(x + w / 2 < plazaRect.x1 || x - w / 2 > plazaRect.x2 || z + d / 2 < plazaRect.z1 || z - d / 2 > plazaRect.z2);

  const plots = [];
  let index = 0;
  for (const band of bands) {
    let cursor = -width / 2 + margin;
    const limit = width / 2 - margin;
    while (cursor < limit - 6) {
      const lotW = densityDef.lotW * (0.86 + rng() * 0.3);
      if (cursor + lotW > limit) break;
      const cx = cursor + lotW / 2;
      const skip = inPlaza(cx, band.frontZ - band.facing * bandDepth * 0.5, lotW, band.depth);
      cursor += lotW + densityDef.gap;
      if (skip) continue;
      index += 1;
      plots.push(makePlot(rng, themeDef, band, cx, lotW, { densityDef, sizeDef, index }));
      if (options.count && plots.length >= Number(options.count)) break;
    }
    if (options.count && plots.length >= Number(options.count)) break;
  }

  // 地标：广场望楼
  const landmark = {
    id: 'landmark-tower',
    kind: 'tower',
    kindLabel: KINDS.tower,
    x: round2(plaza.x - 2),
    z: round2(plaza.z),
    rotation: 0,
    lot: { w: 8, d: 8 },
    building: {
      w: 5.4, d: 5.4, floors: 3, storeyH: 3.2, wallH: 9.6, rise: 3.1, height: 12.7, setback: 0, yard: 0,
    },
    roof: { type: 'gable', pitch: 34, overhang: 0.9, ridge: 'x', material: themeDef.roof },
    facade: { wall: themeDef.wall, trim: themeDef.trim, plinth: themeDef.plinth, timber: themeDef.timber, chimney: false, stoneBase: true },
    yard: { fence: false, trees: [], props: [] },
    area: { footprint: round1(5.4 * 5.4), gfa: round1(5.4 * 5.4 * 3) },
    landmark: true,
  };

  const streets = laneStreets(site, streetHalf, bands, 8);
  // 河埠头：面向水面的踏步入水
  const docks = hasWater
    ? Array.from({ length: 3 }, (_, i) => ({
      id: `dock-${i + 1}`,
      x: round2(-width / 2 + 22 + i * ((width - 44) / 2)),
      z: round2(canalStart + 1.5),
      w: 3.2,
      d: 3.6,
    }))
    : [];

  const lamps = [];
  for (let x = -width / 2 + 10; x <= width / 2 - 10; x += 16) {
    lamps.push({ x: round2(x), z: round2(-(streetHalf + 0.9)), rotY: 0 });
    lamps.push({ x: round2(x + 8), z: round2(streetHalf + 0.9), rotY: Math.PI });
  }

  const trees = [];
  const treeRows = Array.from({ length: 2 }, (_, i) => (i === 0 ? -(streetHalf + 1.1) : streetHalf + 1.1));
  for (const z of treeRows) {
    for (let x = -width / 2 + 14; x <= width / 2 - 12; x += 21) {
      trees.push({ x: round2(x), z: round2(z), r: round2(1.1 + rng() * 0.6) });
    }
  }

  const props = [];
  // 河岸木桶与灯笼、水面小船（对应本地混元组件）
  if (hasWater) {
    for (let i = 0; i < 4; i += 1) {
      props.push({ type: 'barrel', x: round2(-width / 2 + 18 + i * 22 + rng() * 4), z: round2(canalStart + 1.5), rotY: round2(rng() * 0.6), scale: 1 });
    }
    props.push({ type: 'boat', x: round2(width * 0.12), z: round2(canalStart + canalDepth * 0.6), rotY: round2(Math.PI / 2 + 0.1), scale: 1 });
    props.push({ type: 'boat', x: round2(-width * 0.28), z: round2(canalStart + canalDepth * 0.45), rotY: round2(Math.PI / 2 - 0.15), scale: 0.9 });
  }
  props.push({ type: 'well', x: round2(plaza.x + 5.5), z: round2(plaza.z - 2), rotY: 0, scale: 1 });
  props.push({ type: 'crate', x: round2(plaza.x + 3), z: round2(plaza.z + 4), rotY: 0.4, scale: 1 });

  const town = {
    version: 1,
    mode: 'town',
    meta: {
      title: `${themeDef.label} · ${sizeDef.label}`,
      theme: themeKey,
      themeLabel: themeDef.label,
      themeDesc: themeDef.desc,
      size: sizeKey,
      sizeLabel: sizeDef.label,
      density: densityKey,
      densityLabel: densityDef.label,
      brief: String(brief || ''),
      seed,
      generatedAt: Date.now(),
      engine: 'local-town-planner',
    },
    site,
    street: { width: 8, kind: 'main' },
    streets,
    canal,
    docks,
    plaza,
    plots,
    landmark,
    lamps,
    trees,
    props,
  };
  town.metrics = townMetrics(town);
  return town;
}

export function townMetrics(town) {
  const plots = [...(town.plots || []), ...(town.landmark ? [town.landmark] : [])];
  const footprint = plots.reduce((n, p) => n + (p.area?.footprint || 0), 0);
  const gfa = plots.reduce((n, p) => n + (p.area?.gfa || 0), 0);
  const roadArea = (town.streets || []).reduce((n, s) => n + Math.abs(s.x2 - s.x1) * s.width, 0);
  const waterArea = town.canal ? town.canal.w * town.canal.d : 0;
  const siteArea = town.site.width * town.site.depth;
  const green = Math.max(0, siteArea - footprint - roadArea - waterArea - (town.plaza ? town.plaza.w * town.plaza.d : 0));
  const maxHeight = plots.reduce((n, p) => Math.max(n, p.building?.height || 0), 0);
  const list = town.plots || [];
  const shops = list.filter((p) => p.kind === 'shop').length;
  const households = list.filter((p) => p.kind === 'house' || p.kind === 'shop').length;
  const population = Math.round(households * 3.2 + shops * 0.6);
  const metrics = {
    plots: list.length,
    households,
    shops,
    population,
    vacant: (town.vacant || []).length,
    footprint: Math.round(footprint),
    gfa: Math.round(gfa),
    siteArea: Math.round(siteArea),
    roadArea: Math.round(roadArea),
    waterArea: Math.round(waterArea),
    greenRatio: siteArea ? Math.round((green / siteArea) * 1000) / 1000 : 0,
    coverage: siteArea ? Math.round((footprint / siteArea) * 1000) / 1000 : 0,
    far: siteArea ? Math.round((gfa / siteArea) * 100) / 100 : 0,
    maxHeight: Math.round(maxHeight * 10) / 10,
    streets: (town.streets || []).length,
  };
  metrics.score = townScore(town, metrics);
  return metrics;
}

/**
 * 规划体检：把指标翻译成 0–100 的宜居分与逐条建议。
 * 每条 = 权重 + 达标判定（good / warn / bad），得分按命中程度线性给分。
 */
export function townScore(town, metrics) {
  const m = metrics || townMetrics(town);
  const plots = town.plots || [];
  const ha = m.siteArea / 10000;
  const density = ha ? m.population / ha : 0;
  const perShop = m.shops ? m.population / m.shops : 999;
  const floors = [...new Set(plots.map((p) => p.building?.floors || 1))];
  const vacantRate = m.plots ? m.vacant / m.plots : 0;

  const grade3 = (v, ok, warn, reverse = false) => {
    if (reverse) {
      if (v <= ok) return 'good';
      if (v <= warn) return 'warn';
      return 'bad';
    }
    if (v >= ok) return 'good';
    if (v >= warn) return 'warn';
    return 'bad';
  };

  const items = [
    {
      key: 'density',
      label: '人口密度',
      value: `${Math.round(density)} 人/ha`,
      state: density < 60 ? 'warn' : density > 320 ? 'bad' : 'good',
      hint: density < 60 ? '偏冷清：可把部分地块加层或增加宅地' : density > 320 ? '过密：留出空地或降低层数' : '密度适中，街区有烟火气',
      weight: 18,
    },
    {
      key: 'service',
      label: '商业配套',
      value: `每店 ${m.shops ? Math.round(perShop) : '—'} 人`,
      state: grade3(perShop === 999 ? 0 : 1 / perShop, 1 / 120, 1 / 200),
      hint: perShop === 999 ? '全镇没有店铺：把临街地块改成店铺' : perShop > 120 ? `店铺偏少，约 ${Math.ceil(m.population / 120)} 家更合适` : '沿街商业够用',
      weight: 16,
    },
    {
      key: 'green',
      label: '绿地率',
      value: `${Math.round((m.greenRatio || 0) * 100)}%`,
      state: grade3(m.greenRatio || 0, 0.3, 0.18),
      hint: (m.greenRatio || 0) < 0.18 ? '绿化不足，清掉一两栋宅地做林子或院子' : '绿化健康',
      weight: 18,
    },
    {
      key: 'coverage',
      label: '建筑密度',
      value: `${Math.round((m.coverage || 0) * 100)}%`,
      state: (m.coverage || 0) > 0.42 ? 'bad' : (m.coverage || 0) > 0.34 ? 'warn' : grade3(m.coverage || 0, 0.16, 0.1),
      hint: (m.coverage || 0) > 0.42 ? '房子压得太满，消防与采光都吃亏' : (m.coverage || 0) < 0.1 ? '过于空旷，可补几栋' : '疏密得当',
      weight: 14,
    },
    {
      key: 'variety',
      label: '层数层次',
      value: `${floors.length} 种层高`,
      state: floors.length >= 3 ? 'good' : floors.length === 2 ? 'warn' : 'bad',
      hint: floors.length < 3 ? '全是同一层高：给几栋加层或降层，天际线才有起伏' : '高低错落',
      weight: 12,
    },
    {
      key: 'water',
      label: '亲水岸线',
      value: town.canal ? `${Math.round(m.waterArea)} ㎡ 水面` : '无水面',
      state: town.canal ? 'good' : 'warn',
      hint: town.canal ? `河上有 ${(town.docks || []).length} 处码头，可再摆小船与摊棚` : '加一条河道，小镇会活起来',
      weight: 12,
    },
    {
      key: 'vacant',
      label: '空地利用',
      value: `${m.vacant} 块空地`,
      state: vacantRate === 0 ? 'good' : vacantRate <= 0.12 ? 'warn' : 'bad',
      hint: vacantRate > 0.12 ? '空地偏多：点空地即可重新起屋' : m.vacant ? '还有待建宅地，可继续填' : '没有闲置宅地',
      weight: 10,
    },
  ];

  const factor = { good: 1, warn: 0.55, bad: 0.15 };
  const totalWeight = items.reduce((n, i) => n + i.weight, 0);
  const score = Math.round(items.reduce((n, i) => n + i.weight * factor[i.state], 0) / totalWeight * 100);
  const grade = score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 66 ? 'B' : score >= 50 ? 'C' : 'D';
  return {
    score,
    grade,
    items,
    summary: items.filter((i) => i.state !== 'good').sort((a, b) => b.weight - a.weight)[0]?.hint || '各项指标均衡，是个宜居小镇',
  };
}

/** 单地块重建：只换这一栋的面宽/进深/层数/屋顶，不动街区格局。 */
export function varyPlot(town, plotId, seed) {
  const rng = mulberry32(seed || (Date.now() & 0xffffffff));
  const targets = [...town.plots, town.landmark].filter(Boolean);
  const plot = targets.find((p) => p.id === plotId);
  if (!plot) return null;
  const themeDef = TOWN_THEMES[town.meta?.theme] || TOWN_THEMES.medieval;
  const lotW = plot.lot?.w || 9;
  const lotD = plot.lot?.d || 14;
  const bw = round1(Math.max(4.6, Math.min(lotW - 1.3, lotW * (0.72 + rng() * 0.24))));
  const bd = round1(Math.max(5.4, Math.min(lotD - 3.2, (lotD - 4) * (0.8 + rng() * 0.18))));
  const floors = themeDef.floors[Math.floor(rng() * themeDef.floors.length)];
  const pitch = round1(themeDef.pitch[0] + rng() * (themeDef.pitch[1] - themeDef.pitch[0]));
  const storeyH = themeDef.storeyH;
  const wallH = round2(floors * storeyH);
  const halfSpan = bd / 2 + themeDef.overhang;
  const rise = round2(halfSpan * Math.tan((pitch * Math.PI) / 180));
  plot.building = {
    ...plot.building,
    w: bw,
    d: bd,
    floors,
    storeyH,
    wallH,
    rise,
    height: round2(wallH + rise),
    yard: round2(Math.max(1.8, lotD - bd - 2.4)),
  };
  plot.roof = { ...plot.roof, pitch, ridge: rng() > 0.74 ? 'z' : 'x' };
  plot.area = { footprint: round1(bw * bd), gfa: plotGfa(plot) };
  plot.seed = seed;
  town.metrics = townMetrics(town);
  return plot;
}

/** 单地块编辑：层数增减、用途变更、屋顶换向、清空地块、整栋重排。 */
export function updatePlot(town, plotId, patch = {}) {
  const op = patch.op || 'vary';
  const themeDef = TOWN_THEMES[town.meta?.theme] || TOWN_THEMES.medieval;
  const index = town.plots.findIndex((p) => p.id === plotId);
  const isLandmark = town.landmark?.id === plotId;
  const plot = index >= 0 ? town.plots[index] : (isLandmark ? town.landmark : null);
  if (!plot) return { error: '地块不存在' };

  if (op === 'remove') {
    if (isLandmark) return { error: '地标不能清空' };
    town.plots.splice(index, 1);
    town.vacant = Array.isArray(town.vacant) ? town.vacant : [];
    town.vacant.push({
      x: plot.x,
      z: plot.z,
      w: plot.lot?.w || plot.building.w,
      d: plot.lot?.d || plot.building.d,
      rotation: plot.rotation || 0,
      from: plot.kindLabel || '民居',
    });
    town.metrics = townMetrics(town);
    return { ok: true, removed: true, plot };
  }

  if (op === 'vary') {
    const next = varyPlot(town, plotId, patch.seed);
    return { ok: true, plot: next };
  }

  if (op === 'floors') {
    const delta = Number(patch.delta) || 1;
    plot.building.floors = Math.max(1, Math.min(4, (plot.building.floors || 1) + delta));
  } else if (op === 'kind') {
    const kind = KINDS[patch.kind] ? patch.kind : 'house';
    plot.kind = kind;
    plot.kindLabel = KINDS[kind];
    plot.facade = { ...plot.facade, shopfront: kind === 'shop', awning: kind === 'shop' };
  } else if (op === 'ridge') {
    // 批量时可指定固定朝向，单栋不带参数则翻转
    const want = patch.ridge === 'x' || patch.ridge === 'z' ? patch.ridge : null;
    plot.roof = { ...plot.roof, ridge: want || (plot.roof.ridge === 'z' ? 'x' : 'z') };
  } else if (op === 'arcade') {
    // 临街骑楼：沿街面加柱廊檐廊，批量可显式指定加/拆
    const next = typeof patch.on === 'boolean' ? patch.on : !plot.arcade;
    if (next) plot.arcade = true;
    else delete plot.arcade;
  } else {
    return { error: '不支持的操作' };
  }

  // 层数/用途变化后重算檐高、脊高与面积，保持指标与几何同源
  const b = plot.building;
  const storeyH = b.storeyH || themeDef.storeyH;
  b.storeyH = storeyH;
  b.wallH = round2(b.floors * storeyH);
  const rise = round2((b.d / 2 + (plot.roof.overhang ?? themeDef.overhang))
    * Math.tan(((plot.roof.pitch || 30) * Math.PI) / 180));
  b.rise = rise;
  b.height = round2(b.wallH + rise);
  plot.area = { footprint: round1(b.w * b.d), gfa: plotGfa(plot) };
  town.metrics = townMetrics(town);
  return { ok: true, plot };
}

/** 骑楼廊道按一半面积计入建面，保持指标与几何同源。 */
export function plotGfa(plot) {
  const b = plot.building || {};
  const base = (b.w || 0) * (b.d || 0) * (b.floors || 1);
  const arcade = plot.arcade ? (b.w || 0) * 1.9 * 0.5 : 0;
  return round1(base + arcade);
}

/** 批量编辑：同一操作作用到多块地，指标只在最后重算一次。 */
export function updatePlots(town, ids = [], patch = {}) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return { error: '未选择地块' };
  const results = [];
  list.forEach((id) => {
    const r = updatePlot(town, id, patch);
    if (r?.error) results.push({ id, error: r.error });
    else results.push({ id, ok: true });
  });
  town.metrics = townMetrics(town);
  return { ok: true, town, results, count: results.filter((r) => r.ok).length };
}

/** 可手动摆放的街道小品（与生成阶段自动铺的船/桶区分，带 custom 标记）。 */
export const TOWN_PROPS = [
  { key: 'tree', label: '行道树' },
  { key: 'bench', label: '长椅' },
  { key: 'planter', label: '花坛' },
  { key: 'stall', label: '摊棚' },
  { key: 'barrel', label: '木桶' },
  { key: 'stone', label: '置石' },
];

const PROP_LIMIT = 160;

/** 编辑小镇配景：add / remove / clear（只清手动摆放的，不动生成阶段自动铺的）。 */
export function updateProps(town, patch = {}) {
  const op = patch.op || 'add';
  town.props = Array.isArray(town.props) ? town.props : [];
  if (op === 'add') {
    const type = TOWN_PROPS.some((p) => p.key === patch.type) ? patch.type : 'tree';
    const x = Math.max(-town.site.width / 2, Math.min(town.site.width / 2, Number(patch.x) || 0));
    const z = Math.max(-town.site.depth / 2, Math.min(town.site.depth / 2, Number(patch.z) || 0));
    if (town.props.length >= PROP_LIMIT) return { error: `配景上限 ${PROP_LIMIT} 个` };
    const prop = {
      id: `prop-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`,
      type,
      x: Math.round(x * 10) / 10,
      z: Math.round(z * 10) / 10,
      rotY: Number(patch.rotY) || 0,
      scale: Number(patch.scale) || 1,
      custom: true,
    };
    town.props.push(prop);
    return { ok: true, prop };
  }
  if (op === 'remove') {
    const idx = town.props.findIndex((p) => p.id === patch.id);
    if (idx < 0) return { error: '配景不存在' };
    const [prop] = town.props.splice(idx, 1);
    return { ok: true, removed: prop.id };
  }
  if (op === 'clear') {
    const before = town.props.length;
    town.props = town.props.filter((p) => !p.custom);
    return { ok: true, cleared: before - town.props.length };
  }
  return { error: '不支持的操作' };
}

export function emptyTown() {
  return {
    version: 1,
    mode: 'town',
    meta: null,
    site: { width: 0, depth: 0, unit: 'm' },
    streets: [],
    plots: [],
    props: [],
    metrics: { plots: 0 },
  };
}
