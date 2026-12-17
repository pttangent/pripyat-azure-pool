// Azure Pool v3 — Single Source of Truth (Coordinates, Lighting, Cameras, Atlas Packer)
// Coordinate System (Right-handed Three.js Y-up, aligned 100% with plan/spec.json & floorplan-pro.svg):
//   X: East (0 = West entrance wall -> 36 = East cosmic mosaic wall)
//   Y: Up   (-4.5 = deep pool floor, 0.0 = water level, +0.30 = deck, +6.40 = vault springing, +11.00 = vault apex)
//   Z: South (0 = North porthole wall [plan y=0], 20 = South wall [plan y=20])

import { ARCH_VARIANT } from './variant_config.js';

export const SPEC = {
  variant: ARCH_VARIANT, // 'A' = Arched Windows on North wall; 'B' = Round Portholes + Vault Skylight Strip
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
      { height: 3.0, width: 0.78, length: 2.75, xTip: 30.85, zCenter: 15.65 },
      { height: 5.0, width: 0.78, length: 3.05, xTip: 30.55, zCenter: 15.55 },
      { height: 7.5, width: 0.82, length: 3.35, xTip: 30.25, zCenter: 15.45 },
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
      exposure: 1.14,
    },
    // Pripyat 51.4N Oblique Sun Entering Abandoned Hall (NNE azimuth, elevation 23.6 deg)
    // Clears dense understory shrubs & gives true forward Mie scattering from Cam A & B in 5090 Truth + WebGL2!
    // Direct sunlight is warm golden-white (~4500K), NEVER tinted green.
    ruin: {
      sunTo: [-0.22, -0.40, 0.890],
      sunColor: [1.0, 0.90, 0.72],
      sunIntensity: 38.0,
      skyZenith: [0.24, 0.44, 0.68],
      skyHorizon: [0.64, 0.72, 0.76],
      skyIntensity: 8.6,
      lampIntensity: 0.0, // OFF
      lampColor: [0.0, 0.0, 0.0],
      fogDensity: 0.016,
      exposure: 1.34,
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
