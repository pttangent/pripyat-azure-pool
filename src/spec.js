// Azure Pool v3 — Single Source of Truth (Coordinates, Lighting, Cameras, Atlas Packer)
// Coordinate System (Right-handed Three.js Y-up, aligned 100% with plan/spec.json & floorplan-pro.svg):
//   X: East (0 = West entrance wall -> 36 = East cosmic mosaic wall)
//   Y: Up   (-4.5 = deep pool floor, 0.0 = water level, +0.30 = deck, +6.40 = vault springing, +11.00 = vault apex)
//   Z: South (0 = North porthole wall [plan y=0], 20 = South wall [plan y=20])

import { ARCH_VARIANT } from './variant_config.js';

// Centre x,z and full width, depth. The same reveals bound both rain
// ingress and the solar disc on the wash-room ceiling.
const slabs=[
  [14.85,23.07,4.76,6.06], [11.92,20.52,1.10,.96],
  [11.92,24.70,1.10,2.8], [11.48,22.15,.22,2.3],
  [14.3,27.58,5.86,1.44], [11.9,26.48,1.06,.76], [16.7,26.48,1.06,.76],
];
function opening(left,right,near,far){
  const x0=left[0]+left[2]/2, x1=right[0]-right[2]/2;
  const z0=near[1]+near[3]/2, z1=far[1]-far[3]/2;
  return [(x0+x1)/2,(z0+z1)/2,(x1-x0)/2,(z1-z0)/2];
}
export const SPEC = {
  annexRoof:{slabs,front:opening(slabs[3],slabs[0],slabs[1],slabs[2]),
    rear:opening(slabs[5],slabs[6],slabs[0],slabs[4])},
  variant: ARCH_VARIANT, // 'A' = Arched Windows on North wall; 'B' = Round Portholes + Vault Skylight Strip
  metalProbes: {clock:[.72,5.55,10],changing:[13.47,1.65,22.13],hall:[8.3,1.32,4.65],annex:[15.55,1.6,26.72]},
  hall: {
    lengthX: 36.0,
    widthZ: 20.0,
    wallThick: 0.68, // Deep Soviet structural masonry wall for true architectural window reveals!
    deckY: 0.30,
    waterY: 0.00,
    springingY: 7.34,
    apexY: 12.00,
    shellThick: 0.22,
    columnXs: [1.8, 7.2, 12.6, 18.0, 23.4, 28.8, 34.2], // 5.4m spacing framing the 6 bays
    ribXs: [1.8, 4.5, 7.2, 9.9, 12.6, 15.3, 18.0, 20.7, 23.4, 26.1, 28.8, 31.5, 34.2], // 2.7m aligned rhythm
    purlinZs: [3.2, 6.5, 10.0, 13.5, 16.8],
  },
  pool: {
    xMin: 5.5,
    xMax: 30.5,
    zMin: 3.75,
    zMax: 16.25,
    length: 25.0,
    width: 12.5,
    lanes: 6,
    laneWidth: 12.5 / 6, // 2.08333m
    depthWest: 1.40,
    depthEast: 4.50,
    slopeStartX: 12.0,
    slopeEndX: 25.0,
    startingBlockX: 4.78,
    ladders: [
      [8.0, 3.75, 1],   // North edge, facing +Z into pool
      [24.0, 3.75, 1],
      [8.0, 16.25, -1], // South edge, facing -Z into pool
      [24.0, 16.25, -1],
    ],
  },
  // INTERVENE.md #20, #21 & #25: Mathematically EQUAL margins on all 4 sides of each porthole!
  //   Bay clear width between columns = 5.40 - 0.48 = 4.92m (half = 2.46m);
  //   dado cap top = 2.035m; springing beam soffit = 6.94m (height = 4.905m, exact center = 4.49m!).
  //   Square plaster bay [4.92m x 4.905m] centered at y = 4.49m with phR = 1.50m (collar outerR = 1.69m):
  //     TOP = 0.76m, BOTTOM = 0.765m, LEFT = 0.77m, RIGHT = 0.77m outside sculpted collar (0.95m-0.96m to opening!)
  portholes: {
    count: 6,
    diameter: 3.00,
    radius: 1.50,
    centerY: 4.49,
    sillY: 2.99,
    lowerSillY: 1.05,
    lowerTopY: 2.95,
    centersX: [4.5, 9.9, 15.3, 20.7, 26.1, 31.5],
  },
  // Variant A: 6 Tall Soviet-Modernist Arched Windows replacing portholes on North (left) wall
  archedWindows: {
    count: 6,
    width: 3.60,
    halfW: 1.80,
    sillY: 1.20,
    archSpringY: 4.10,
    archRadius: 1.80, // Crown peaks at 5.90m (outer surround collar at 6.04m cleanly meets springing beam at 6.00m!)
    centersX: [4.5, 9.9, 15.3, 20.7, 26.1, 31.5],
  },
  // Variant B: Architectural Continuous Skylight Strip integrated into the Barrel Vault crown
  skylight: {
    bayWidth:2.7, northRemnantZ:9.18,
    openBays:[1,4,6,8],
    xMin: 4.5,
    xMax: 31.5,
    zMin: 8.15,
    zMax: 12.15,
    curbHeight: 0.48,
  },
  mosaic: {
    x: 35.93,
    zMin: 2.3,
    zMax: 17.7,
    width: 15.4,
    yMin: 2.25,
    yMax: 11.20,
  },
  divingTower: {
    // Southeast corner (RIGHT side of Camera A, matching concept v4!)
    baseX: 34.1,
    baseZ: 17.8,
    platforms: [
      { height: 3.0, width: 0.78, xTip: 28.5, zCenter: 3.75 + 4.5 * (12.5 / 6) },
      { height: 5.0, width: 0.78, xTip: 28.0, zCenter: 3.75 + 3.5 * (12.5 / 6) },
      { height: 7.5, width: 0.82, xTip: 27.5, zCenter: 3.75 + 2.5 * (12.5 / 6) },
    ],
    railingHeight: 1.0,
  },
  lamps: {
    // 2 rows x 6 Sputnik chandeliers bolted directly at transverse rib x longitudinal purlin intersections!
    xs: [4.5, 9.9, 15.3, 20.7, 26.1, 31.5],
    zs: [6.5, 13.5],
    hangY: 8.15,
    diameter: 0.56,
  },
  cameras: {
    litter: { pos:[9.15,0.58,1.98], lookAt:[9.81,0.38,1.18], fov:48, label:'窗下 · 風積物' },
    socket: { pos:[8.84,0.65,2.94], lookAt:[8.23,0.52,3.48], fov:54, label:'扶梯 · 接座' },
    rear: { pos:[4.48,1.72,24.10], lookAt:[4.50,1.8,28.2], fov:51, label:'南廊 · 後窗' },
    gallery: { pos:[27.25,1.74,17.08], lookAt:[18.6,2.35,19.82], fov:60, label:'看台下 · 反彈光' },
    dry: { pos:[2.75,1.6,15.65], lookAt:[4.69,0.62,11.26], fov:52, label:'池岸 · 起跳台' },
    silhouette: { pos:[14.33,1.6,24.76], lookAt:[15.55,1.78,26.6], fov:40, label:'硬光剪影 · 淋浴間' },
    contrast: { pos:[14.32,1.70,26.68], lookAt:[12.76,2.02,28.1], fov:47, label:'明暗對照 · 天井' },
    rim: { pos:[7.53,0.28,4.73], lookAt:[8.23,1.02,3.75], fov:51, label:'輪廓逆光 · 扶梯' },
    rays: { pos:[5.98,0.13,5.75], lookAt:[19.5,1.7,9.3], fov:59, label:'丁達爾光 · 淺池' },
    pool: { pos:[8.06,-0.94,11.95], lookAt:[8.65,-1.32,9.4], fov:55, label:'積水倒影 · 漏雨' },
    ribSide: { pos:[14.14,1.75,20.85], lookAt:[12.5,1.9,22.1], fov:49, label:'長虹玻璃 · 斜角' },
    ribBack: { pos:[12.02,1.75,22.1], lookAt:[12.5,1.9,22.1], fov:49, label:'長虹玻璃 · 反面' },
    ribNear: { pos:[13.24,1.65,22.8], lookAt:[12.5,1.93,22.43], fov:49, label:'長虹玻璃 · 近看凸紋' },
    prism: { pos:[14.14,1.75,22.43], lookAt:[12.48,1.85,22.17], fov:49, label:'長虹玻璃 · 更衣間' },
    rescue: { pos:[13.11,1.47,2.49], lookAt:[12.60,1.47,0.53], fov:53, label:'救生圈 · 抓繩與掛架' },
    pier: { pos:[11.83,1.43,1.43], lookAt:[12.58,1.73,0.49], fov:54, label:'材質近景 · 救生圈' },
    sunpatch: { era:0, pos:[11.9,1.7,10.1], lookAt:[11.9,-1.4,8.5], fov:46, label:'水下焦散 · 北窗日照' },
    caustic: { era:0, pos:[10.3,0.42,5.44], lookAt:[8.6,0.01,3.79], fov:48, label:'水線駐波 · 1986' },
    frame: { pos:[13.57,1.67,22.52], lookAt:[13.55,1.66,26.43], fov:51, label:'框景 · 暗室望向天光' },
    rain: { pos:[7.72,-1.1,10.68], lookAt:[8.55,-1.27,9.55], fov:49, label:'漣漪 · 排水格柵' },
    entrance: { pos:[15.3,1.93,17.20], lookAt:[15.28,1.61,22.8], fov:55, label:'探索入口 · 南廊' },
    // Anchor A: SW deck looking diagonally E-NE across pool (left=5 receding portholes, center=pool+mosaic, right=diving tower+gallery)
    A: { pos: [0.85, 2.08, 14.55], lookAt: [30.5, 4.70, 9.25], fov: 56 },
    B: { pos: [2.2, 1.85, 3.1], lookAt: [26.0, 3.3, 14.5], fov: 52 },
    C: { pos: [32.8, 1.95, 5.8], lookAt: [5.0, 3.7, 12.2], fov: 54 },
    // Structural joinery & margin verification closeups (INTERVENE.md #2, #20-#28!)
    joint:   { pos: [11.4, 4.9, 6.4], lookAt: [7.2, 6.65, 0.35], fov: 52 },
    window:  { pos: [9.9, 4.49, 7.35], lookAt: [9.9, 4.49, 0.0], fov: 50 },
    blocks:  { pos: [2.25, 1.18, 12.60], lookAt: [4.78, 0.68, 11.45], fov: 44 },
    tower:   { pos: [26.2, 3.2, 11.4], lookAt: [33.2, 3.8, 16.6], fov: 50 },
    pendant: { pos: [11.2, 7.2, 10.2], lookAt: [15.3, 9.2, 6.5], fov: 46 },
  },
  lighting: {
    // Pripyat 51.4N June Morning 07:20 (ENE azimuth ~62 deg, elevation 26.5 deg)
    // Light travels from (+X, +Y, -Z) into hall along (-0.34, -0.446, +0.828)
    // Direct sunlight is pure warm white (~5200K); green comes ONLY from subtle foliage bounce.
    inuse: {
      sunTo: [-0.34, -0.446, 0.828],
      sunColor: [1.0, 0.96, 0.88],
      sunIntensity: 36.0,
      skyZenith: [0.22, 0.50, 0.90],
      skyHorizon: [0.76, 0.86, 0.94],
      skyIntensity: 12.0,
      lampIntensity: 18.0, // warm 2900K Sputnik chandeliers ON
      lampColor: [1.0, 0.85, 0.65],
      fogDensity: 0.0020,
      exposure: 1.24,
    },
    // Pripyat 51.4N Oblique Sun Entering Abandoned Hall (NNE azimuth, elevation 34.4 deg)
    // Clears dense understory shrubs & gives true forward Mie scattering from Cam A & B in 5090 Truth + WebGL2!
    // Direct sunlight is warm golden-white (~4500K), NEVER tinted green.
    ruin: {
      sunTo: [-0.22, -0.565, 0.795],
      sunColor: [1.0, 0.82, 0.56],
      sunIntensity: 38.0,
      skyZenith: [0.24, 0.44, 0.68],
      skyHorizon: [0.64, 0.72, 0.76],
      skyIntensity: 8.6,
      lampIntensity: 0.0, // OFF
      lampColor: [0.0, 0.0, 0.0],
      fogDensity: 0.016,
      exposure: 1.18,
    },
  },
};

// Parabolic barrel vault profile matching floorplan-pro.svg section A-A
export function vaultY(z) {
  const t = (z - 10.0) / 10.0;
  return SPEC.hall.springingY + (SPEC.hall.apexY - SPEC.hall.springingY) * (1.0 - t * t);
}

// Vault inward normal at z (pointing inward/downward into hall)
export function vaultInwardNormal(z) {
  const dydz = -(SPEC.hall.apexY - SPEC.hall.springingY) * 2.0 * (z - 10.0) / 100.0;
  const len = Math.hypot(1.0, dydz);
  return [0, -1.0 / len, dydz / len];
}

// Pool basin floor Y at X
export function poolFloorY(x) {
  const { slopeStartX, slopeEndX, depthWest, depthEast } = SPEC.pool;
  if (x <= slopeStartX) return -depthWest;
  if (x >= slopeEndX) return -depthEast;
  const t = (x - slopeStartX) / (slopeEndX - slopeStartX);
  return -(depthWest + (depthEast - depthWest) * t);
}

export function normalize3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// Deterministic Lightmap UV2 Shelf Atlas Packer (1024x1024, 3px gutter to prevent bleeding)
export class AtlasPacker {
  constructor(size = 1024, pad = 3) {
    this.size = size;
    this.pad = pad;
    this.charts = [];
  }

  request(name, worldW, worldH, priority = 1.0) {
    const chart = {
      name,
      worldW: Math.max(0.15, worldW),
      worldH: Math.max(0.15, worldH),
      priority,
      u0: 0, v0: 0, uw: 0.01, vh: 0.01,
    };
    this.charts.push(chart);
    return chart;
  }

  pack() {
    const sorted = [...this.charts].sort(
      (a, b) => (b.worldH * b.priority) - (a.worldH * a.priority)
    );
    const tryScale = (ppm) => {
      let cx = this.pad, cy = this.pad, rowH = 0;
      const placements = [];
      for (const c of sorted) {
        const pw = Math.max(4, Math.ceil(c.worldW * ppm * c.priority));
        const ph = Math.max(4, Math.ceil(c.worldH * ppm * c.priority));
        if (pw + this.pad * 2 > this.size || ph + this.pad * 2 > this.size) return null;
        if (cx + pw + this.pad > this.size) {
          cx = this.pad;
          cy += rowH + this.pad;
          rowH = 0;
        }
        if (cy + ph + this.pad > this.size) return null;
        placements.push([c, cx, cy, pw, ph]);
        cx += pw + this.pad;
        if (ph > rowH) rowH = ph;
      }
      return placements;
    };

    let lo = 1.0, hi = 40.0, best = null;
    for (let i = 0; i < 24; i++) {
      const mid = 0.5 * (lo + hi);
      const p = tryScale(mid);
      if (p) { best = p; lo = mid; }
      else { hi = mid; }
    }
    if (!best) throw new Error('AtlasPacker failed to fit charts');
    const inv = 1.0 / this.size;
    for (const [c, x, y, w, h] of best) {
      c.px = x; c.py = y; c.pw = w; c.ph = h;
      c.u0 = x * inv;
      c.v0 = y * inv;
      c.uw = w * inv;
      c.vh = h * inv;
    }
    return { texelsPerMeter: lo, count: best.length };
  }
}

// Helper: assign planar UV2 inside a packed chart rect on any BufferGeometry
export function applyChartUV2(geo, chart, mapFn) {
  const pos = geo.attributes.position;
  const uv2 = new Float32Array(pos.count * 2);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  const raw = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const [u, v] = mapFn(pos.getX(i), pos.getY(i), pos.getZ(i), i);
    raw[i * 2] = u;
    raw[i * 2 + 1] = v;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const du = Math.max(1e-5, maxU - minU);
  const dv = Math.max(1e-5, maxV - minV);
  for (let i = 0; i < pos.count; i++) {
    const nu = (raw[i * 2] - minU) / du;
    const nv = (raw[i * 2 + 1] - minV) / dv;
    uv2[i * 2] = chart.u0 + nu * chart.uw;
    uv2[i * 2 + 1] = chart.v0 + nv * chart.vh;
  }
  geo.setAttribute('uv2', new pos.constructor(uv2, 2));
}
