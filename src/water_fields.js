// Azure Pool v3 — Shared Physical Wave Field & Drainage Micro-Topography GLSL
// Imported identically by water.js (pool surface + Ruin puddle surfaces) and materials.js
// (Snell-refracted floor caustics, vault reflected caustics, wet deck rims & evaporation tidemarks).

export const POOL_WAVE_GLSL = /* glsl */`
// Physically driven indoor pool wave heightfield (meters):
//   1. Broad basin seiche swells
//   2. Cross-breeze capillary wave trains entering from the 6 North portholes (z=0 -> +Z)
//   3. 5 submerged circulation return jets along North & West pool walls
//   4. 5 floating lane-buoy interference ripples
float poolWaveH(vec2 p, float t) {
  float h = 0.0;
  h += sin(p.x * 0.72 + p.y * 0.48 + t * 1.15) * 0.018;
  h += cos(p.x * 0.54 - p.y * 0.92 - t * 0.95) * 0.015;

  float windAtten = clamp(1.22 - (p.y - 3.75) * 0.048, 0.45, 1.22);
  h += sin(p.y * 2.55 + p.x * 0.62 - t * 2.15 + sin(p.x * 0.85) * 0.7) * 0.0155 * windAtten;
  h += sin(p.y * 4.55 - p.x * 1.35 - t * 3.10) * 0.0095 * windAtten;
  h += cos(p.y * 7.20 + p.x * 2.35 - t * 3.95) * 0.0052 * windAtten;
  h += sin(p.y * 11.40 - p.x * 3.80 - t * 4.80) * 0.0028 * windAtten;

  float dJ1 = length(p - vec2(9.5, 3.75));
  float dJ2 = length(p - vec2(18.0, 3.75));
  float dJ3 = length(p - vec2(26.5, 3.75));
  float dJ4 = length(p - vec2(5.5, 7.2));
  float dJ5 = length(p - vec2(5.5, 12.8));
  h += sin(dJ1 * 5.4 - t * 3.4) * exp(-dJ1 * 0.22) * 0.012;
  h += sin(dJ2 * 5.2 - t * 3.2 + 1.1) * exp(-dJ2 * 0.22) * 0.012;
  h += sin(dJ3 * 5.5 - t * 3.5 + 2.3) * exp(-dJ3 * 0.22) * 0.012;
  h += sin(dJ4 * 5.8 - t * 3.6 + 0.7) * exp(-dJ4 * 0.25) * 0.011;
  h += sin(dJ5 * 5.6 - t * 3.3 + 1.9) * exp(-dJ5 * 0.25) * 0.011;

  float lanePhase = fract((p.y - 3.75) / 2.08333);
  float dRope = min(lanePhase, 1.0 - lanePhase) * 2.08333;
  h += sin(dRope * 20.0 - t * 3.1 + p.x * 0.9) * exp(-dRope * 3.1) * 0.0072;

  h += sin(p.x * 9.2 + p.y * 6.8 + t * 4.2) * 0.0030;
  h += cos(p.x * -7.8 + p.y * 10.4 - t * 4.7) * 0.0026;
  h += sin(p.x * 14.5 - p.y * 13.2 + t * 5.4) * 0.0014;
  return h;
}

vec3 poolWaveNormalAndCaustic(vec2 p, float t, out float causticFocus) {
  float eps = 0.036;
  float h0  = poolWaveH(p, t);
  float hpx = poolWaveH(p + vec2(eps, 0.0), t);
  float hmx = poolWaveH(p - vec2(eps, 0.0), t);
  float hpz = poolWaveH(p + vec2(0.0, eps), t);
  float hmz = poolWaveH(p - vec2(0.0, eps), t);
  float dhdx = (hpx - hmx) / (2.0 * eps);
  float dhdz = (hpz - hmz) / (2.0 * eps);
  // Wave convergence (negative Laplacian) focuses refracted/reflected sunlight into moving caustic webs!
  float lap = -(hpx + hmx + hpz + hmz - 4.0 * h0) / (eps * eps);
  float eps2 = 0.016;
  float c2 = -(poolWaveH(p + vec2(eps2, 0.0), t) + poolWaveH(p - vec2(eps2, 0.0), t)
             + poolWaveH(p + vec2(0.0, eps2), t) + poolWaveH(p - vec2(0.0, eps2), t) - 4.0 * h0) / (eps2 * eps2);
  float conv = clamp(lap * 0.32 + c2 * 0.14, -0.85, 3.6);
  causticFocus = pow(max(0.0, conv * 0.54 + 0.30), 2.35) * 1.18;
  return normalize(vec3(-dhdx * 1.68, 1.0, -dhdz * 1.68));
}
`;

export const DRAINAGE_TOPOGRAPHY_GLSL = /* glsl */`
float drHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 43.23);
  return fract(p.x * p.y);
}
float drNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(drHash(i), drHash(i + vec2(1.0, 0.0)), f.x),
             mix(drHash(i + vec2(0.0, 1.0)), drHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float drFbm(vec2 p) {
  float v = 0.0;
  float a = 0.50;
  mat2 r = mat2(0.80, 0.60, -0.60, 0.80);
  v += a * drNoise(p); p = r * p * 2.08 + vec2(13.4, 7.1); a *= 0.50;
  v += a * drNoise(p); p = r * p * 2.12 + vec2(5.2, 19.8); a *= 0.50;
  v += a * drNoise(p); p = r * p * 2.05 + vec2(21.1, 3.7); a *= 0.50;
  v += a * drNoise(p);
  return v;
}

// Physical Ruin Deck Water Depth (>0 = standing water puddle, -0.14..0 = damp capillary rim & mineral tidemark):
// Derived strictly from physical drainage topography: deck slope toward gutter, broken-porthole rainwater trickle,
// concrete expansion joints, ladder/starting-block drip lines, worn West & South walkways & tile-grout fingering!
float ruinDeckWaterDepth(vec2 xz) {
  if (xz.x > 5.38 && xz.x < 30.62 && xz.y > 3.63 && xz.y < 16.37) return -1.0;

  float dxP = max(5.5 - xz.x, max(xz.x - 30.5, 0.0));
  float dzP = max(3.75 - xz.y, max(xz.y - 16.25, 0.0));
  float distPool = length(vec2(dxP, dzP));

  float gutterLow = exp(-pow(distPool / 1.25, 1.6)) * 0.46;

  float shiftX = xz.x - xz.y * 0.34;
  float dPort = 99.0;
  for (int i = 0; i < 6; i++) dPort = min(dPort, abs(shiftX - (4.5 + float(i) * 5.4)));
  float northRain = exp(-pow(dPort / 1.55, 2.0)) * smoothstep(3.85, 2.0, xz.y) * smoothstep(0.25, 1.25, xz.y) * 0.58;
  float northGutter = smoothstep(0.85, 2.65, xz.y) * smoothstep(3.75, 2.90, xz.y) * 0.34;

  float westPath = exp(-pow((xz.x - 3.45) / 1.75, 2.0)) * smoothstep(6.2, 10.0, xz.y) * smoothstep(17.8, 14.0, xz.y) * 0.54;
  float sbLow = exp(-pow((xz.x - 4.30) / 0.90, 2.0)) * smoothstep(4.0, 5.4, xz.y) * smoothstep(16.6, 14.8, xz.y) * 0.30;
  float southWalk = exp(-pow((xz.y - 17.65) / 1.05, 2.0)) * smoothstep(5.5, 8.0, xz.x) * smoothstep(30.5, 27.5, xz.x) * 0.25;

  float eastLow = exp(-pow((xz.x - 32.3) / 1.55, 2.0)) * smoothstep(4.2, 7.5, xz.y) * smoothstep(16.8, 13.5, xz.y) * 0.42;

  float bayPhase = abs(fract((xz.x - 1.8) / 5.4 + 0.5) - 0.5) * 5.4;
  float slabJoint = exp(-pow(bayPhase / 0.48, 2.0)) * 0.18;
  float ladLow = (exp(-length(xz - vec2(8.0, 3.05)) * 1.05)
                + exp(-length(xz - vec2(24.0, 3.05)) * 1.05)
                + exp(-length(xz - vec2(8.2, 17.15)) * 0.92)
                + exp(-length(xz - vec2(17.6, 17.60)) * 0.88)
                + exp(-length(xz - vec2(25.0, 17.05)) * 0.92)) * 0.46;

  float topoLow = max(max(northRain + northGutter, westPath + sbLow), max(max(eastLow, southWalk), ladLow)) + gutterLow * 0.48 + slabJoint;

  vec2 warp = vec2(drNoise(xz * 0.56 + vec2(1.9, 6.4)) - 0.5, drNoise(xz * 0.56 + vec2(7.3, 2.1)) - 0.5) * 1.55;
  float slabUndul = drFbm((xz + warp) * 0.52);
  float fineMicro = drNoise(xz * 3.10 + vec2(3.1, 8.7));
  vec2 tc = abs(fract(xz * 2.0) - 0.5);
  float groutChannel = smoothstep(0.41, 0.495, max(tc.x, tc.y)) * 0.058;

  return (topoLow + slabUndul * 0.52 + fineMicro * 0.12 + groutChannel) - 0.68;
}

// Physical Ruin Drained Pool Basin Water Depth (shallow & deep drains, wall-floor coves, concrete pour joints):
float ruinBasinWaterDepth(vec2 xz) {
  float dShal = length((xz - vec2(8.35, 9.6)) * vec2(1.0, 0.72));
  float dDeep = length((xz - vec2(27.8, 10.2)) * vec2(1.0, 0.62));
  float shalDrain = exp(-pow(dShal / 2.65, 1.80)) * 0.64;
  float deepDrain = exp(-pow(dDeep / 3.55, 1.75)) * 0.74;

  float dCoveZ = min(xz.y - 3.75, 16.25 - xz.y);
  float dCoveX = min(xz.x - 5.5, 30.5 - xz.x);
  float coveLow = (exp(-max(0.0, dCoveZ) * 0.95) * 0.30 + exp(-max(0.0, dCoveX) * 0.85) * 0.32);
  float laneSag = exp(-pow((fract((xz.y - 3.75) / 2.08333) - 0.5) * 3.2, 2.0)) * 0.09;

  // Organic warped slope transition so puddles terminate in ragged natural lobes BEFORE x=12.0 (zero straight white stripe!)
  float slopeWarp = (drFbm(xz * 0.42 + vec2(3.1, 7.4)) - 0.5) * 2.2;
  float flatMask = max(smoothstep(11.6 + slopeWarp, 9.2 + slopeWarp, xz.x),
                       smoothstep(24.4 + slopeWarp * 0.6, 26.0 + slopeWarp * 0.6, xz.x));

  vec2 warp = vec2(drNoise(xz * 0.55 + vec2(4.2, 1.8)) - 0.5, drNoise(xz * 0.55 + vec2(9.1, 5.5)) - 0.5) * 1.55;
  float slabUndul = drFbm((xz + warp) * 0.48);
  float fineMicro = drNoise(xz * 2.80 + vec2(6.4, 2.3));

  float topo = (max(shalDrain, deepDrain) + coveLow * 0.72 + laneSag) * flatMask;
  return (topo + slabUndul * 0.48 * flatMask + fineMicro * 0.10) - 0.50;
}
`;
