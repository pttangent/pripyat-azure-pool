// Azure Pool v3 — RTX 5090 CUDA Volumetric 3D Cause-Baked PBR Texture Baker (INTERVENE.md #17 & #17b)
// Inspired by koguGameDev's stackable volumetric 3D texture tool:
//   Constructs genuine multi-layer 3D volumetric micro-geometry on a seamless toroidal domain:
//     Set 1: WALL PEELING & SPALLING (substrate concrete -> cracked plaster -> 3D curling paint shells -> efflorescence)
//     Set 2: FLOOR STAINS, GRIME & SPALLED MORTAR (recessed pitted mortar -> mineral lime crusts -> biofilm/silt ridges -> grit)
//     Set 3: FALLEN BIRCH LEAVES, TWIGS & RUBBLE DEBRIS (crushed dust -> angular 3D rubble chunks -> cupped 3D birch leaves -> twigs & glass)
//   Then computes true 3D heightfields, analytical/central-diff tangent-space normal maps,
//   32-direction hemisphere horizon-based 3D micro-AO (real shadows under curled paint lips, leaves & rubble!),
//   strictly gloss-free physical albedo, physical roughness, and continuous wear-progression coverage masks!

#include <cuda_runtime.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <math.h>

#define TEX_SZ 512
#define PI 3.14159265359f

struct float3_t { float x, y, z; };
__device__ __host__ inline float3_t mk3(float x, float y, float z) { return {x, y, z}; }
__device__ __host__ inline float3_t add3(float3_t a, float3_t b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
__device__ __host__ inline float3_t sub3(float3_t a, float3_t b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
__device__ __host__ inline float3_t mul3(float3_t a, float s) { return {a.x * s, a.y * s, a.z * s}; }
__device__ __host__ inline float3_t lerp3(float3_t a, float3_t b, float t) {
    return {a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t};
}
__device__ __host__ inline float clampf(float x, float a, float b) { return x < a ? a : (x > b ? b : x); }
__device__ __host__ inline float lerpf(float a, float b, float t) { return a + (b - a) * t; }
__device__ __host__ inline float sstep(float a, float b, float x) {
    float denom = b - a;
    if (fabsf(denom) < 1e-6f) denom = denom < 0.0f ? -1e-6f : 1e-6f;
    float t = clampf((x - a) / denom, 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}
__device__ __host__ inline float sqr(float x) { return x * x; }

// Deterministic periodic integer hash for seamless toroidal tiling on [0, period)
__device__ inline float hash2p(int ix, int iy, int period, uint32_t seed) {
    ix = ((ix % period) + period) % period;
    iy = ((iy % period) + period) % period;
    uint32_t h = (uint32_t)ix * 374761393u + (uint32_t)iy * 668265263u + seed * 1442695041u;
    h = (h ^ (h >> 13)) * 1274126177u;
    h ^= (h >> 16);
    return (float)(h & 0x00FFFFFFu) / 16777216.0f;
}

__device__ inline float vnoise2p(float u, float v, int period, uint32_t seed) {
    float x = u * period;
    float y = v * period;
    int ix = (int)floorf(x);
    int iy = (int)floorf(y);
    float fx = x - ix;
    float fy = y - iy;
    fx = fx * fx * (3.0f - 2.0f * fx);
    fy = fy * fy * (3.0f - 2.0f * fy);
    float a = hash2p(ix, iy, period, seed);
    float b = hash2p(ix + 1, iy, period, seed);
    float c = hash2p(ix, iy + 1, period, seed);
    float d = hash2p(ix + 1, iy + 1, period, seed);
    return lerpf(lerpf(a, b, fx), lerpf(c, d, fx), fy);
}

__device__ inline float fbm2p(float u, float v, int basePeriod, int octaves, uint32_t seed) {
    float sum = 0.0f, amp = 0.5f, norm = 0.0f;
    int p = basePeriod;
    for (int i = 0; i < octaves; i++) {
        sum += amp * vnoise2p(u, v, p, seed + i * 97u);
        norm += amp;
        p *= 2;
        amp *= 0.5f;
    }
    return sum / norm;
}

// Seamless toroidal Voronoi returning (F1, F2 - F1, cellIdHash)
__device__ inline void voronoi2p(float u, float v, int cells, uint32_t seed, float &f1, float &edgeDist, float &cellId) {
    float x = u * cells;
    float y = v * cells;
    int ix = (int)floorf(x);
    int iy = (int)floorf(y);
    f1 = 1e9f;
    float f2 = 1e9f;
    cellId = 0.0f;
    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            int cx = ix + dx;
            int cy = iy + dy;
            float rx = hash2p(cx, cy, cells, seed + 11u);
            float ry = hash2p(cx, cy, cells, seed + 29u);
            float px = (float)cx + 0.14f + rx * 0.72f;
            float py = (float)cy + 0.14f + ry * 0.72f;
            float d = hypotf(px - x, py - y);
            if (d < f1) {
                f2 = f1;
                f1 = d;
                cellId = hash2p(cx, cy, cells, seed + 71u);
            } else if (d < f2) {
                f2 = d;
            }
        }
    }
    edgeDist = f2 - f1;
}

// Shortest toroidal delta in [-0.5, 0.5]
__device__ inline float wrapDelta(float a, float b) {
    float d = a - b;
    if (d > 0.5f) d -= 1.0f;
    if (d < -0.5f) d += 1.0f;
    return d;
}

// ============================================================================
// VOLUMETRIC PIXEL RECORD (Height in mm, gloss-free linear RGB, Roughness, WearMask)
// ============================================================================
struct VolSample {
    float heightMm;   // True physical 3D relief height (mm)
    float3_t albedo;  // Strictly gloss-free linear RGB albedo
    float rough;      // Physical microsurface roughness [0.08..0.98]
    float mask;       // Continuous wear/coverage progression channel [0..1]
};

// ============================================================================
// SET 1: VOLUMETRIC WALL PEELING, SPALLING & 3D CURLING PAINT SHELLS
// ============================================================================
__global__ void kBuildWallPeel(VolSample *out) {
    int px = blockIdx.x * blockDim.x + threadIdx.x;
    int py = blockIdx.y * blockDim.y + threadIdx.y;
    if (px >= TEX_SZ || py >= TEX_SZ) return;
    float u = ((float)px + 0.5f) / TEX_SZ;
    float v = ((float)py + 0.5f) / TEX_SZ;

    // Domain warp for organic water-damaged spalling fracture boundaries
    float wx = (fbm2p(u, v, 4, 4, 101u) - 0.5f) * 0.14f;
    float wy = (fbm2p(u, v, 4, 4, 211u) - 0.5f) * 0.14f;
    float uu = u + wx;
    float vv = v + wy;

    // Continuous spall/delamination field: 0 = deep spalled concrete core, 0.5 = fracture/curl rim, 1.0 = intact blistered paint
    float macroSpall = fbm2p(uu, vv, 3, 5, 307u);
    float f1, edgeD, cellId;
    voronoi2p(uu, vv, 7, 409u, f1, edgeD, cellId);
    float fineCrackF1, fineEdge, fineId;
    voronoi2p(u + wx * 0.35f, v + wy * 0.35f, 16, 521u, fineCrackF1, fineEdge, fineId);

    // Combine macro water-damage patches with MULTI-SCALE Voronoi plaster flake geometry (large curls + fine 2-8cm chips!)
    float peelField = macroSpall * 0.66f + cellId * 0.22f + fineId * 0.12f;
    // Continuous wear mask stored in alpha/mask channel so shader can interpolate smoothly from hairline cracks -> full spall!
    float wearOrder = clampf(1.0f - peelField, 0.0f, 1.0f);

    // Layer 0: Deep porous exposed Soviet concrete/brick-mortar substrate (0..1.9 mm) with mineral aggregate & recessed mortar pores
    float aggGrain = fbm2p(u, v, 24, 4, 601u);
    float fineGrit = fbm2p(u, v, 48, 3, 619u);
    float pits = sstep(0.66f, 0.84f, fbm2p(u, v, 32, 3, 643u));
    float hSub = 0.55f + aggGrain * 1.15f + fineGrit * 0.35f - pits * 0.85f;
    float3_t colSub = lerp3(mk3(0.10f, 0.115f, 0.10f), mk3(0.24f, 0.245f, 0.215f), aggGrain * 0.7f + fineGrit * 0.3f);
    colSub = mul3(colSub, 1.0f - pits * 0.38f);
    float rSub = clampf(0.92f + pits * 0.06f, 0.85f, 0.98f);

    // Layer 1: Cracked lime-plaster undercoat (2.2..4.4 mm) — survives further into the cavity than paint
    float plasterMask = sstep(0.35f, 0.43f, peelField);
    float plasterEdge = sstep(0.06f, 0.0f, fabsf(peelField - 0.39f));
    float pGrain = fbm2p(u, v, 16, 4, 709u);
    float hPlaster = 2.6f + pGrain * 1.3f - sstep(0.035f, 0.0f, fineEdge) * 0.90f;
    float3_t colPlaster = lerp3(mk3(0.27f, 0.295f, 0.26f), mk3(0.47f, 0.48f, 0.43f), pGrain);
    // White chalky efflorescence salt crust clinging along damp plaster fracture edge!
    float effl = plasterEdge * sstep(0.36f, 0.74f, fbm2p(u, v, 14, 3, 787u));
    colPlaster = lerp3(colPlaster, mk3(0.64f, 0.65f, 0.58f), effl * 0.58f);
    float rPlaster = 0.88f;

    // Layer 2: Delaminating & 3D-CURLING Soviet pale-mint paint shell (4.5..11.5 mm!) + fine secondary chips!
    float paintStart = 0.53f;
    float paintMask = sstep(paintStart - 0.012f, paintStart + 0.012f, peelField);
    float distFromRim = max(0.0f, peelField - paintStart);
    // Primary curled paint tongues + secondary smaller lifted micro-chips along fine Voronoi cracks!
    float curlBand = expf(-sqr((distFromRim - 0.024f) / 0.034f)) * paintMask;
    float flakeCurl = curlBand * (0.45f + 0.85f * sstep(0.03f, 0.16f, edgeD)) * (0.65f + 0.55f * cellId);
    float microChip = sstep(0.022f, 0.085f, fineEdge) * sstep(0.24f, 0.04f, distFromRim) * paintMask * (0.4f + 0.6f * fineId);
    float crackLine = sstep(0.030f, 0.004f, edgeD) * 0.85f + sstep(0.026f, 0.004f, fineEdge) * 0.52f;
    float blister = sstep(0.64f, 0.84f, fbm2p(u, v, 10, 3, 829u)) * paintMask;

    float hPaint = 4.6f + fbm2p(u, v, 12, 3, 881u) * 0.55f + flakeCurl * 6.8f + microChip * 2.1f + blister * 1.15f - crackLine * 1.50f;
    // Gloss-free weathered paint albedo + downward gravity-aligned damp/mineral drip streaks!
    float pTone = fbm2p(u, v, 8, 4, 919u);
    float vDrip = fbm2p(u * 2.4f, v * 0.35f, 8, 4, 953u); // vertically stretched water runoff streaks!
    float3_t colPaint = lerp3(mk3(0.45f, 0.51f, 0.46f), mk3(0.64f, 0.68f, 0.63f), pTone);
    colPaint = lerp3(colPaint, mk3(0.22f, 0.25f, 0.20f), sstep(0.56f, 0.82f, vDrip) * 0.36f);
    // Slightly paler chalked underside on curled lip, darker grime inside cracks
    colPaint = lerp3(colPaint, mk3(0.69f, 0.71f, 0.66f), clampf((flakeCurl + microChip * 0.45f) * 0.52f, 0.0f, 0.58f));
    colPaint = mul3(colPaint, 1.0f - clampf(crackLine * 0.44f, 0.0f, 0.46f));
    float rPaint = clampf(0.74f + flakeCurl * 0.16f + crackLine * 0.18f, 0.62f, 0.96f);

    // Composite physical stack bottom-to-top
    float h = hSub;
    float3_t col = colSub;
    float r = rSub;

    if (plasterMask > 0.01f) {
        h = lerpf(h, hPlaster, plasterMask);
        col = lerp3(col, colPlaster, plasterMask);
        r = lerpf(r, rPlaster, plasterMask);
    }
    if (paintMask > 0.01f) {
        h = lerpf(h, hPaint, paintMask);
        col = lerp3(col, colPaint, paintMask);
        r = lerpf(r, rPaint, paintMask);
    }

    // Add deep dark shadow crevice strictly along the undercut edge right beside lifted curls
    float undercut = sstep(0.025f, 0.0f, fabsf(peelField - paintStart)) * (1.0f - paintMask * 0.6f);
    h -= undercut * 0.9f;
    col = mul3(col, 1.0f - undercut * 0.35f);

    out[py * TEX_SZ + px] = {h, col, r, wearOrder};
}

// ============================================================================
// SET 2: VOLUMETRIC FLOOR STAINS, MINERAL CRUSTS, BIOFILM GRIME & SPALLED MORTAR
// ============================================================================
__global__ void kBuildFloorGrime(VolSample *out) {
    int px = blockIdx.x * blockDim.x + threadIdx.x;
    int py = blockIdx.y * blockDim.y + threadIdx.y;
    if (px >= TEX_SZ || py >= TEX_SZ) return;
    float u = ((float)px + 0.5f) / TEX_SZ;
    float v = ((float)py + 0.5f) / TEX_SZ;

    float wx = (fbm2p(u, v, 4, 4, 1103u) - 0.5f) * 0.16f;
    float wy = (fbm2p(u, v, 4, 4, 1217u) - 0.5f) * 0.16f;
    float flowN = fbm2p(u + wx, v + wy, 3, 5, 1301u);
    float midN  = fbm2p(u, v, 9, 4, 1409u);
    float gritN = fbm2p(u, v, 28, 3, 1511u);
    float f1, edgeD, cid;
    voronoi2p(u + wx * 0.4f, v + wy * 0.4f, 12, 1607u, f1, edgeD, cid);

    // Layer 0: Pitted mortar/silt sediment base (0..2.2mm)
    float h = 0.7f + gritN * 1.4f + midN * 0.8f;
    float3_t col = lerp3(mk3(0.14f, 0.16f, 0.13f), mk3(0.28f, 0.29f, 0.24f), midN * 0.65f + gritN * 0.35f);
    float r = 0.88f;

    // Layer 1: Raised dried mineral/calcium evaporation tidemark crusts (stepped concentric rings!)
    float ring1 = expf(-sqr((flowN - 0.44f) / 0.055f));
    float ring2 = expf(-sqr((flowN - 0.61f) / 0.040f));
    float crust = clampf((ring1 + ring2 * 0.85f) * (0.45f + 0.75f * gritN), 0.0f, 1.0f);
    h += crust * 1.9f;
    col = lerp3(col, mk3(0.56f, 0.55f, 0.46f), crust * 0.72f);
    r = lerpf(r, 0.94f, crust);

    // Layer 2: Organic moss/algae/mud biofilm mats settled in damp micro-pockets
    float biofilm = sstep(0.50f, 0.78f, flowN * 0.72f + (1.0f - midN) * 0.28f);
    float bioClump = biofilm * (0.55f + 0.45f * sstep(0.15f, 0.65f, 1.0f - f1));
    h += bioClump * 2.2f;
    float3_t bioCol = lerp3(mk3(0.055f, 0.085f, 0.042f), mk3(0.13f, 0.17f, 0.085f), gritN);
    col = lerp3(col, bioCol, bioClump * 0.84f);
    r = lerpf(r, 0.78f, bioClump);

    // Layer 3: Localized cracked dried mud/silt platelets ONLY inside heavy dry sediment pockets (no uniform grid!)
    float wxC = (fbm2p(u, v, 7, 3, 1657u) - 0.5f) * 0.08f;
    float wyC = (fbm2p(u, v, 7, 3, 1699u) - 0.5f) * 0.08f;
    float f1c, edgeC, cidC;
    voronoi2p(u + wxC, v + wyC, 9, 1607u, f1c, edgeC, cidC);
    float dryPocket = sstep(0.58f, 0.78f, flowN) * (1.0f - bioClump * 0.75f);
    float mudCrack = sstep(0.032f, 0.005f, edgeC) * dryPocket;
    h -= mudCrack * 1.45f;
    col = mul3(col, 1.0f - mudCrack * 0.45f);

    // Granular fine mortar grit & mineral streaks
    float pebbles = sstep(0.74f, 0.89f, fbm2p(u, v, 40, 2, 1721u));
    h += pebbles * 1.55f;
    col = lerp3(col, mk3(0.36f, 0.36f, 0.31f), pebbles * 0.52f);
    r = clampf(r + pebbles * 0.08f, 0.65f, 0.98f);

    float wearOrder = clampf(flowN * 0.75f + crust * 0.35f + bioClump * 0.35f, 0.0f, 1.0f);
    out[py * TEX_SZ + px] = {h, col, r, wearOrder};
}

// ============================================================================
// SET 3: STACKABLE 3D VOLUMETRIC BIRCH LEAVES, RUBBLE CHUNKS, TWIGS & GLASS
//        Rendered as real stacked 3D primitives on a seamless toroidal slab!
// ============================================================================
struct RubbleChunk {
    float cx, cy;     // Toroidal center [0..1]
    float rx, ry;     // Semi-axes [0..1]
    float ang;        // Yaw
    float heightMm;   // Peak 3D thickness (mm)
    float facetTiltX, facetTiltY;
    float tone;       // 0..1 color variation
    int kind;         // 0=concrete/plaster chunk, 1=broken ceramic tile shard, 2=glass splinter
};

struct BirchLeaf3D {
    float cx, cy;
    float len, wid;
    float ang;
    float baseZ;      // Resting stack elevation (mm)
    float cupMm;      // 3D upward leaf curl / cupping (mm)
    float dryT;       // 0=fresh olive-green, 0.5=ochre-gold, 1.0=curled russet-brown
    float shade;
};

struct Twig3D {
    float cx, cy;
    float len, rad;
    float ang;
    float baseZ;
};

#define NUM_RUBBLE 180
#define NUM_LEAVES 240
#define NUM_TWIGS  48

__constant__ RubbleChunk cRubble[NUM_RUBBLE];
__constant__ BirchLeaf3D cLeaves[NUM_LEAVES];
__constant__ Twig3D      cTwigs[NUM_TWIGS];

__global__ void kBuildDebrisScatter(VolSample *out) {
    int px = blockIdx.x * blockDim.x + threadIdx.x;
    int py = blockIdx.y * blockDim.y + threadIdx.y;
    if (px >= TEX_SZ || py >= TEX_SZ) return;
    float u = ((float)px + 0.5f) / TEX_SZ;
    float v = ((float)py + 0.5f) / TEX_SZ;

    // Layer 0: Fine crushed mortar dust & windblown grit mound (0..3.0mm)
    float dustMacro = fbm2p(u, v, 4, 4, 2003u);
    float dustFine  = fbm2p(u, v, 32, 3, 2111u);
    float h = dustMacro * 2.2f + dustFine * 0.9f;
    float3_t col = lerp3(mk3(0.19f, 0.20f, 0.17f), mk3(0.36f, 0.36f, 0.31f), dustMacro * 0.55f + dustFine * 0.45f);
    float r = 0.94f;
    float cov = clampf(dustMacro * 0.48f, 0.0f, 0.48f);

    // Layer 1: Stackable 3D angular spalled plaster/concrete rubble chunks & broken glazed tile chips
    for (int i = 0; i < NUM_RUBBLE; i++) {
        RubbleChunk rc = cRubble[i];
        float dx = wrapDelta(u, rc.cx);
        float dy = wrapDelta(v, rc.cy);
        float ca = cosf(rc.ang), sa = sinf(rc.ang);
        float lx = (dx * ca + dy * sa) / rc.rx;
        float ly = (-dx * sa + dy * ca) / rc.ry;
        // Sharp angular convex polygon (5-sided fractured rock/plaster/tile silhouette via half-plane max!)
        float dPoly = 0.0f;
        for (int s = 0; s < 5; s++) {
            float saP = (float)s * 1.256637f + rc.tone * 2.7f + ((s & 1) ? 0.18f : -0.14f);
            float proj = lx * cosf(saP) + ly * sinf(saP);
            float radLim = 0.78f + 0.24f * sinf((float)s * 2.1f + rc.tone * 5.0f);
            dPoly = fmaxf(dPoly, proj / radLim);
        }
        float d = dPoly;
        if (d < 1.0f) {
            // Faceted 3D bevel height profile (flat tilted top face + sharp fractured cliff sides!)
            float bevel = sstep(1.0f, 0.80f, d);
            float topPlane = 1.0f + (lx * rc.facetTiltX + ly * rc.facetTiltY) * 0.28f;
            float zChunk = 1.4f + bevel * rc.heightMm * clampf(topPlane, 0.55f, 1.35f) + (dustFine - 0.5f) * 0.8f;
            if (zChunk > h) {
                h = zChunk;
                if (rc.kind == 0) {
                    // Spalled Soviet plaster/concrete chunk (chalky underside / muted grey-olive outer face)
                    col = lerp3(mk3(0.24f, 0.26f, 0.23f), mk3(0.46f, 0.48f, 0.43f), rc.tone * 0.7f + bevel * 0.3f);
                    r = 0.90f;
                } else if (rc.kind == 1) {
                    // Broken glazed pool/wall ceramic tile chip (turquoise-white glaze top, rough terracotta/bisque broken edge!)
                    float isEdge = 1.0f - sstep(0.88f, 0.74f, d);
                    float3_t glaze = lerp3(mk3(0.42f, 0.58f, 0.58f), mk3(0.62f, 0.68f, 0.65f), rc.tone);
                    float3_t bisque = mk3(0.46f, 0.37f, 0.30f);
                    col = lerp3(glaze, bisque, isEdge);
                    r = lerpf(0.22f, 0.90f, isEdge);
                } else {
                    // Broken window glass splinter (cool bottle-green tint, low roughness!)
                    col = mk3(0.24f, 0.34f, 0.33f);
                    r = 0.12f;
                }
                cov = fmaxf(cov, 0.75f + 0.25f * bevel);
            }
        }
    }

    // Layer 2: Slender fallen 3D birch twigs resting atop rubble
    for (int i = 0; i < NUM_TWIGS; i++) {
        Twig3D tw = cTwigs[i];
        float dx = wrapDelta(u, tw.cx);
        float dy = wrapDelta(v, tw.cy);
        float ca = cosf(tw.ang), sa = sinf(tw.ang);
        float lx = dx * ca + dy * sa;
        float ly = -dx * sa + dy * ca;
        // Gentle natural twig bend
        float bend = sinf((lx / tw.len) * 2.4f) * tw.rad * 1.4f;
        float distAxis = fabsf(ly - bend);
        if (fabsf(lx) < tw.len * 0.5f && distAxis < tw.rad) {
            float profile = sqrtf(fmaxf(0.0f, 1.0f - (distAxis / tw.rad) * (distAxis / tw.rad)));
            float endTaper = sstep(tw.len * 0.5f, tw.len * 0.42f, fabsf(lx));
            float zTwig = tw.baseZ + profile * endTaper * 4.5f;
            if (zTwig > h) {
                h = zTwig;
                col = lerp3(mk3(0.11f, 0.085f, 0.06f), mk3(0.24f, 0.19f, 0.14f), profile);
                r = 0.86f;
                cov = fmaxf(cov, 0.88f);
            }
        }
    }

    // Layer 3: Stackable 3D cupped silver birch leaves (true ovate Betula pendula silhouette + slender petiole!)
    for (int i = 0; i < NUM_LEAVES; i++) {
        BirchLeaf3D lf = cLeaves[i];
        float dx = wrapDelta(u, lf.cx);
        float dy = wrapDelta(v, lf.cy);
        float ca = cosf(lf.ang), sa = sinf(lf.ang);
        float lx = (dx * ca + dy * sa) / lf.len; // [-1..1] along petiole -> pointed tip
        float ly = (-dx * sa + dy * ca) / lf.wid; // [-1..1] across blade
        // Gentle natural curve along leaf midrib
        float lyC = ly - 0.14f * sinf(lx * 2.2f + lf.shade * 6.28f) * (lx * lx);
        if (lx > -1.05f && lx < 1.02f && fabsf(lyC) < 1.15f) {
            // True birch leaf profile: smooth rounded base at lx=-0.75, widest at lx=-0.15, graceful acuminate point at lx=+1.0
            float t = clampf((lx + 0.78f) / 1.78f, 0.0f, 1.0f);
            float baseRound = sqrtf(fmaxf(0.0f, sinf(t * PI)));
            float tipTaper = 1.0f - 0.42f * t * t;
            float halfW = baseRound * tipTaper * 0.92f;
            float serr = 1.0f + 0.07f * sinf(t * 26.0f) * sstep(0.08f, 0.25f, t) * sstep(0.96f, 0.80f, t);
            // Tiny petiole stem at lx in [-1.02..-0.75]
            bool inStem = (lx > -1.02f && lx <= -0.74f && fabsf(lyC) < 0.065f);
            float absY = fabsf(lyC);
            if ((t > 0.005f && t < 0.995f && absY < halfW * serr) || inStem) {
                float across = inStem ? 0.1f : clampf(absY / fmaxf(0.04f, halfW * serr), 0.0f, 1.0f);
                // 3D cupped leaf profile: midrib V-crease + curled upturned edges + tip arch!
                float midrib = expf(-across * 7.5f) * 0.70f;
                float cup = (across * across * 0.90f + sqr(t - 0.45f) * 0.75f) * lf.cupMm;
                float veins = sinf((t * 14.0f - across * 4.5f) * PI) * 0.22f * (1.0f - across * 0.35f);
                float zLeaf = lf.baseZ + 1.1f + (inStem ? 0.4f : (cup - midrib + veins));
                if (zLeaf > h) {
                    h = zLeaf;
                    float3_t cFresh  = mk3(0.16f, 0.23f, 0.075f);
                    float3_t cGold   = mk3(0.38f, 0.27f, 0.075f);
                    float3_t cRusset = mk3(0.21f, 0.115f, 0.048f);
                    float3_t cLeaf = inStem ? mk3(0.14f, 0.10f, 0.06f) : (
                        lf.dryT < 0.5f
                            ? lerp3(cFresh, cGold, lf.dryT * 2.0f)
                            : lerp3(cGold, cRusset, (lf.dryT - 0.5f) * 2.0f)
                    );
                    cLeaf = mul3(cLeaf, (0.82f + 0.28f * lf.shade) * (0.86f + 0.16f * across));
                    col = cLeaf;
                    r = lerpf(0.56f, 0.84f, lf.dryT);
                    cov = fmaxf(cov, 0.95f);
                }
            }
        }
    }

    out[py * TEX_SZ + px] = {h, col, r, cov};
}

// ============================================================================
// TRUE 3D NORMAL + 32-RAY HORIZON MICRO-AO BAKER (from 3D Volumetric Heightfield!)
// ============================================================================
__global__ void kBakeNormalAndAO(const VolSample *in, uint8_t *albOut, uint8_t *nrmOut, uint8_t *rmaOut, float mmPerTile) {
    int px = blockIdx.x * blockDim.x + threadIdx.x;
    int py = blockIdx.y * blockDim.y + threadIdx.y;
    if (px >= TEX_SZ || py >= TEX_SZ) return;

    auto sampleH = [&](int x, int y) -> float {
        x = ((x % TEX_SZ) + TEX_SZ) % TEX_SZ;
        y = ((y % TEX_SZ) + TEX_SZ) % TEX_SZ;
        return in[y * TEX_SZ + x].heightMm;
    };

    float hC = sampleH(px, py);
    float mmPerPx = mmPerTile / (float)TEX_SZ;

    // Sobel 3x3 gradient for crisp artifact-free tangent-space normal map!
    float hTL = sampleH(px - 1, py - 1), hT = sampleH(px, py - 1), hTR = sampleH(px + 1, py - 1);
    float hL  = sampleH(px - 1, py),                               hR  = sampleH(px + 1, py);
    float hBL = sampleH(px - 1, py + 1), hB = sampleH(px, py + 1), hBR = sampleH(px + 1, py + 1);

    float dhdx = ((hTR + 2.0f * hR + hBR) - (hTL + 2.0f * hL + hBL)) / (8.0f * mmPerPx);
    float dhdy = ((hBL + 2.0f * hB + hBR) - (hTL + 2.0f * hT + hTR)) / (8.0f * mmPerPx);
    float nx = -dhdx;
    float ny =  dhdy; // OpenGL/Three.js +Y up tangent normal
    float nz =  1.0f;
    float nl = sqrtf(nx * nx + ny * ny + nz * nz) + 1e-6f;
    nx /= nl; ny /= nl; nz /= nl;

    // 32-azimuth multi-step Horizon-Based 3D Micro-AO (casts real shadows under curled paint edges, rubble & leaves!)
    float aoSum = 0.0f;
    const int DIRS = 32;
    const int STEPS = 14;
    for (int d = 0; d < DIRS; d++) {
        float ang = (float)d * (2.0f * PI / DIRS) + 0.13f;
        float dx = cosf(ang);
        float dy = sinf(ang);
        float maxSlope = 0.0f;
        for (int s = 1; s <= STEPS; s++) {
            float distPx = (float)s * 1.35f;
            int sx = (int)roundf((float)px + dx * distPx);
            int sy = (int)roundf((float)py + dy * distPx);
            float hS = sampleH(sx, sy);
            float distMm = distPx * mmPerPx;
            float slope = (hS - hC) / fmaxf(0.15f, distMm);
            // Distance attenuation so distant peaks don't over-darken flat open patches
            float atten = 1.0f - ((float)s / (float)(STEPS + 2));
            maxSlope = fmaxf(maxSlope, slope * atten);
        }
        float sinH = maxSlope / sqrtf(1.0f + maxSlope * maxSlope);
        aoSum += (1.0f - clampf(sinH, 0.0f, 0.92f));
    }
    float ao = powf(clampf(aoSum / (float)DIRS, 0.18f, 1.0f), 1.35f);

    VolSample cur = in[py * TEX_SZ + px];
    int idx = (py * TEX_SZ + px) * 3;

    // Encode sRGB Albedo (gloss-free! AO kept strictly separate in RMA channel so lighting stays physically clean!)
    albOut[idx + 0] = (uint8_t)clampf(powf(clampf(cur.albedo.x, 0.0f, 1.0f), 1.0f / 2.2f) * 255.0f, 0.0f, 255.0f);
    albOut[idx + 1] = (uint8_t)clampf(powf(clampf(cur.albedo.y, 0.0f, 1.0f), 1.0f / 2.2f) * 255.0f, 0.0f, 255.0f);
    albOut[idx + 2] = (uint8_t)clampf(powf(clampf(cur.albedo.z, 0.0f, 1.0f), 1.0f / 2.2f) * 255.0f, 0.0f, 255.0f);

    // Encode Tangent-Space Normal Map
    nrmOut[idx + 0] = (uint8_t)clampf((nx * 0.5f + 0.5f) * 255.0f, 0.0f, 255.0f);
    nrmOut[idx + 1] = (uint8_t)clampf((ny * 0.5f + 0.5f) * 255.0f, 0.0f, 255.0f);
    nrmOut[idx + 2] = (uint8_t)clampf((nz * 0.5f + 0.5f) * 255.0f, 0.0f, 255.0f);

    // Encode Linear RMA Packed Map: R = Roughness, G = 3D Micro-AO, B = Continuous Wear/Coverage Mask!
    rmaOut[idx + 0] = (uint8_t)clampf(cur.rough * 255.0f, 0.0f, 255.0f);
    rmaOut[idx + 1] = (uint8_t)clampf(ao * 255.0f, 0.0f, 255.0f);
    rmaOut[idx + 2] = (uint8_t)clampf(cur.mask * 255.0f, 0.0f, 255.0f);
}

static uint32_t gSeed = 20261217u;
static float frand() {
    gSeed = gSeed * 1664525u + 1013904223u;
    return (float)((gSeed >> 8) & 0x00FFFFFFu) / 16777216.0f;
}

static void writeRawRGB(const char *path, const uint8_t *buf, int sz) {
    FILE *f = fopen(path, "wb");
    if (!f) { fprintf(stderr, "Failed to open %s\n", path); exit(1); }
    fwrite(buf, 1, sz * sz * 3, f);
    fclose(f);
}

int main() {
    // Generate deterministic 3D volumetric scatter primitives (rubble chunks, twigs, birch leaves)
    RubbleChunk hRubble[NUM_RUBBLE];
    for (int i = 0; i < NUM_RUBBLE; i++) {
        hRubble[i].cx = frand();
        hRubble[i].cy = frand();
        float big = (i < 42) ? (0.022f + frand() * 0.036f) : (0.008f + frand() * 0.018f);
        hRubble[i].rx = big;
        hRubble[i].ry = big * (0.55f + frand() * 0.65f);
        hRubble[i].ang = frand() * 2.0f * PI;
        hRubble[i].heightMm = (i < 42) ? (5.5f + frand() * 9.5f) : (2.2f + frand() * 4.2f);
        hRubble[i].facetTiltX = (frand() - 0.5f) * 1.4f;
        hRubble[i].facetTiltY = (frand() - 0.5f) * 1.4f;
        hRubble[i].tone = frand();
        float rk = frand();
        hRubble[i].kind = (rk < 0.62f) ? 0 : (rk < 0.88f ? 1 : 2);
    }

    Twig3D hTwigs[NUM_TWIGS];
    for (int i = 0; i < NUM_TWIGS; i++) {
        hTwigs[i].cx = frand();
        hTwigs[i].cy = frand();
        hTwigs[i].len = 0.075f + frand() * 0.14f;
        hTwigs[i].rad = 0.0028f + frand() * 0.0035f;
        hTwigs[i].ang = frand() * 2.0f * PI;
        hTwigs[i].baseZ = 4.0f + frand() * 5.0f;
    }

    BirchLeaf3D hLeaves[NUM_LEAVES];
    for (int i = 0; i < NUM_LEAVES; i++) {
        hLeaves[i].cx = frand();
        hLeaves[i].cy = frand();
        float sz = 0.022f + frand() * 0.024f;
        hLeaves[i].len = sz;
        hLeaves[i].wid = sz * (0.68f + frand() * 0.24f);
        hLeaves[i].ang = frand() * 2.0f * PI;
        // Stack leaves progressively higher so later leaves genuinely overlap earlier leaves in 3D!
        hLeaves[i].baseZ = 3.5f + ((float)i / (float)NUM_LEAVES) * 11.5f;
        hLeaves[i].cupMm = 2.0f + frand() * 4.5f;
        hLeaves[i].dryT = frand();
        hLeaves[i].shade = frand();
    }

    cudaMemcpyToSymbol(cRubble, hRubble, sizeof(hRubble));
    cudaMemcpyToSymbol(cTwigs, hTwigs, sizeof(hTwigs));
    cudaMemcpyToSymbol(cLeaves, hLeaves, sizeof(hLeaves));

    VolSample *dVol;
    uint8_t *dAlb, *dNrm, *dRma;
    size_t pixCount = (size_t)TEX_SZ * TEX_SZ;
    cudaMalloc(&dVol, pixCount * sizeof(VolSample));
    cudaMalloc(&dAlb, pixCount * 3);
    cudaMalloc(&dNrm, pixCount * 3);
    cudaMalloc(&dRma, pixCount * 3);

    uint8_t *hBuf = (uint8_t *)malloc(pixCount * 3);
    dim3 blk(16, 16);
    dim3 grd((TEX_SZ + 15) / 16, (TEX_SZ + 15) / 16);

    // 1. Wall Peeling & Curling Paint Shells (1.2m physical tile -> crisp millimeter relief!)
    kBuildWallPeel<<<grd, blk>>>(dVol);
    kBakeNormalAndAO<<<grd, blk>>>(dVol, dAlb, dNrm, dRma, 1200.0f);
    cudaDeviceSynchronize();
    cudaMemcpy(hBuf, dAlb, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/wall_peel_alb.rgb", hBuf, TEX_SZ);
    cudaMemcpy(hBuf, dNrm, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/wall_peel_nrm.rgb", hBuf, TEX_SZ);
    cudaMemcpy(hBuf, dRma, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/wall_peel_rma.rgb", hBuf, TEX_SZ);

    // 2. Floor Stains, Mineral Crusts & Biofilm Grime (1.6m physical tile)
    kBuildFloorGrime<<<grd, blk>>>(dVol);
    kBakeNormalAndAO<<<grd, blk>>>(dVol, dAlb, dNrm, dRma, 1600.0f);
    cudaDeviceSynchronize();
    cudaMemcpy(hBuf, dAlb, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/floor_grime_alb.rgb", hBuf, TEX_SZ);
    cudaMemcpy(hBuf, dNrm, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/floor_grime_nrm.rgb", hBuf, TEX_SZ);
    cudaMemcpy(hBuf, dRma, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/floor_grime_rma.rgb", hBuf, TEX_SZ);

    // 3. Fallen Birch Leaves, Twigs & Spalled Rubble Scatter (1.1m physical tile)
    kBuildDebrisScatter<<<grd, blk>>>(dVol);
    kBakeNormalAndAO<<<grd, blk>>>(dVol, dAlb, dNrm, dRma, 1100.0f);
    cudaDeviceSynchronize();
    cudaMemcpy(hBuf, dAlb, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/debris_alb.rgb", hBuf, TEX_SZ);
    cudaMemcpy(hBuf, dNrm, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/debris_nrm.rgb", hBuf, TEX_SZ);
    cudaMemcpy(hBuf, dRma, pixCount * 3, cudaMemcpyDeviceToHost); writeRawRGB("out/debris_rma.rgb", hBuf, TEX_SZ);

    printf("VOL_TEX_BAKE_OK 3 sets x 512x512 (alb+nrm+rma)\n");
    free(hBuf);
    cudaFree(dVol); cudaFree(dAlb); cudaFree(dNrm); cudaFree(dRma);
    return 0;
}
