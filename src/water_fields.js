import { drainageSource } from './drainage.js';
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

  // Wall reflections: the incoming and reflected wave trains interfere
  // at the coping, with short waves damping away from the boundary.
  vec2 wall = max(vec2(0.0),min(p-vec2(5.5,3.75),vec2(30.5,16.25)-p));
  h += dot(exp(-wall*2.35)*cos(wall*16.0),sin(p.yx*4.1-4.6*t))*0.013;
  h += dot(exp(-wall*5.2)*cos(wall*27.0),sin(p.yx*8.7+6.3*t))*0.006;
  float ambientWaves=h;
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

  h=mix(h,ambientWaves,smoothstep(0.0,0.09,uRuin));
  float lanePhase = fract((p.y - 3.75) / 2.08333);
  float dRope = min(lanePhase, 1.0 - lanePhase) * 2.08333;
  h += sin(dRope * 20.0 - t * 3.1 + p.x * 0.9) * exp(-dRope * 3.1) * 0.0072 * (1.0-smoothstep(0.07,0.21,uRuin));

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
  float c = clamp(lap*0.34,-0.65,3.4);
  causticFocus = max(0.16,0.92+c*1.18+max(0.0,c)*max(0.0,c)*0.78);
  return normalize(vec3(-dhdx*1.55,1.0,-dhdz*1.55));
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

${drainageSource()}
float ruinBasinWaterDepth(vec2 xz) {
  return basinFilm(xz.x,xz.y);
}
`;
