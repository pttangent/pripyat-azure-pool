// Azure Pool v3 — RTX 5090 CUDA Path Tracer (Ground Truth Reference + Separated Skylight/Bounce GI Baker)
// Compiles cleanly on Windows MSVC + CUDA 13.0: nvcc -O3 -arch=sm_120 -allow-unsupported-compiler pathtracer.cu -o pathtracer.exe

#include <cuda_runtime.h>
#include <cstdio>
#include <cstdlib>
#include <cstdint>
#include <cmath>
#include <vector>
#include <algorithm>
#include <cstring>

#define PI 3.14159265359f
#define INV_PI 0.31830988618f
#define LM_SIZE 1024

struct __align__(16) Vec3 {
    float x, y, z;
    __host__ __device__ Vec3() : x(0), y(0), z(0) {}
    __host__ __device__ Vec3(float a) : x(a), y(a), z(a) {}
    __host__ __device__ Vec3(float a, float b, float c) : x(a), y(b), z(c) {}
};

__host__ __device__ inline Vec3 operator+(const Vec3& a, const Vec3& b) { return Vec3(a.x+b.x, a.y+b.y, a.z+b.z); }
__host__ __device__ inline Vec3 operator-(const Vec3& a, const Vec3& b) { return Vec3(a.x-b.x, a.y-b.y, a.z-b.z); }
__host__ __device__ inline Vec3 operator*(const Vec3& a, const Vec3& b) { return Vec3(a.x*b.x, a.y*b.y, a.z*b.z); }
__host__ __device__ inline Vec3 operator*(const Vec3& a, float s) { return Vec3(a.x*s, a.y*s, a.z*s); }
__host__ __device__ inline Vec3 operator*(float s, const Vec3& a) { return Vec3(a.x*s, a.y*s, a.z*s); }
__host__ __device__ inline Vec3 operator/(const Vec3& a, float s) { float inv = 1.0f/s; return Vec3(a.x*inv, a.y*inv, a.z*inv); }
__host__ __device__ inline float dot3(const Vec3& a, const Vec3& b) { return a.x*b.x + a.y*b.y + a.z*b.z; }
__host__ __device__ inline Vec3 cross3(const Vec3& a, const Vec3& b) {
    return Vec3(a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x);
}
__host__ __device__ inline float len3(const Vec3& a) { return sqrtf(dot3(a,a)); }
__host__ __device__ inline Vec3 norm3(const Vec3& a) { float l = len3(a); return l > 1e-8f ? a / l : Vec3(0,1,0); }
__host__ __device__ inline Vec3 min3(const Vec3& a, const Vec3& b) { return Vec3(fminf(a.x,b.x), fminf(a.y,b.y), fminf(a.z,b.z)); }
__host__ __device__ inline Vec3 max3(const Vec3& a, const Vec3& b) { return Vec3(fmaxf(a.x,b.x), fmaxf(a.y,b.y), fmaxf(a.z,b.z)); }
__host__ __device__ inline float clampf(float x, float a, float b) { return fminf(fmaxf(x, a), b); }
__host__ __device__ inline Vec3 clamp3(const Vec3& v, float a, float b) { return Vec3(clampf(v.x,a,b), clampf(v.y,a,b), clampf(v.z,a,b)); }

struct RawMat {
    float r, g, b, rough, metal, glassT, isMosaic, isLamp;
};

struct RawLight {
    float sunTo[3];
    float sunCol[3];
    float sunInt;
    float skyZen[3];
    float skyHor[3];
    float skyInt;
    float lampInt;
};

struct RawTri {
    float v0[3], v1[3], v2[3];
    float n0[3], n1[3], n2[3];
    float uv0[2], uv1[2], uv2[2];
    float lm0[2], lm1[2], lm2[2];
    uint32_t matId;
    uint32_t flags;
};

struct BVHNode {
    float bmin[3];
    int leftFirst; // if count > 0: first tri idx; else left child node idx (right = left + 1)
    float bmax[3];
    int count;
};

// Fast PCG RNG on GPU
__device__ inline uint32_t pcg_next(uint32_t& state) {
    state = state * 747796405u + 2891336453u;
    uint32_t word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}
__device__ inline float randf(uint32_t& rng) {
    return (pcg_next(rng) & 0x00FFFFFFu) * (1.0f / 16777216.0f);
}

// CPU SAH-binned BVH Builder (builds ~80k tris in <0.15s)
struct CPUBuilder {
    const std::vector<RawTri>& tris;
    std::vector<int> triIdx;
    std::vector<Vec3> centroids, bmins, bmaxs;
    std::vector<BVHNode> nodes;

    CPUBuilder(const std::vector<RawTri>& t) : tris(t) {
        int n = (int)t.size();
        triIdx.resize(n);
        centroids.resize(n);
        bmins.resize(n);
        bmaxs.resize(n);
        for (int i = 0; i < n; i++) {
            triIdx[i] = i;
            Vec3 a(t[i].v0[0], t[i].v0[1], t[i].v0[2]);
            Vec3 b(t[i].v1[0], t[i].v1[1], t[i].v1[2]);
            Vec3 c(t[i].v2[0], t[i].v2[1], t[i].v2[2]);
            bmins[i] = min3(a, min3(b, c));
            bmaxs[i] = max3(a, max3(b, c));
            centroids[i] = (a + b + c) * (1.0f / 3.0f);
        }
        nodes.reserve(n * 2);
        nodes.push_back(BVHNode{});
        nodes[0].leftFirst = 0;
        nodes[0].count = n;
        updateBounds(0);
        subdivide(0);
    }

    void updateBounds(int nid) {
        BVHNode& nd = nodes[nid];
        Vec3 mn(1e30f), mx(-1e30f);
        for (int i = 0; i < nd.count; i++) {
            int idx = triIdx[nd.leftFirst + i];
            mn = min3(mn, bmins[idx]);
            mx = max3(mx, bmaxs[idx]);
        }
        nd.bmin[0] = mn.x - 1e-4f; nd.bmin[1] = mn.y - 1e-4f; nd.bmin[2] = mn.z - 1e-4f;
        nd.bmax[0] = mx.x + 1e-4f; nd.bmax[1] = mx.y + 1e-4f; nd.bmax[2] = mx.z + 1e-4f;
    }

    static float boxArea(const Vec3& mn, const Vec3& mx) {
        Vec3 e = mx - mn;
        if (e.x < 0 || e.y < 0 || e.z < 0) return 0.0f;
        return 2.0f * (e.x*e.y + e.y*e.z + e.z*e.x);
    }

    void subdivide(int nid) {
        int first = nodes[nid].leftFirst;
        int count = nodes[nid].count;
        if (count <= 4) return;

        Vec3 cMin(1e30f), cMax(-1e30f);
        for (int i = 0; i < count; i++) {
            const Vec3& c = centroids[triIdx[first + i]];
            cMin = min3(cMin, c);
            cMax = max3(cMax, c);
        }

        int bestAxis = -1;
        float bestPos = 0.0f;
        float bestCost = 1e30f;
        const int BINS = 12;

        for (int axis = 0; axis < 3; axis++) {
            float lo = (&cMin.x)[axis], hi = (&cMax.x)[axis];
            if (hi - lo < 1e-5f) continue;
            Vec3 binMin[BINS], binMax[BINS];
            int binCnt[BINS];
            for (int b = 0; b < BINS; b++) { binMin[b] = Vec3(1e30f); binMax[b] = Vec3(-1e30f); binCnt[b] = 0; }
            float scale = BINS / (hi - lo);
            for (int i = 0; i < count; i++) {
                int idx = triIdx[first + i];
                int b = std::min(BINS - 1, std::max(0, (int)(((&centroids[idx].x)[axis] - lo) * scale)));
                binCnt[b]++;
                binMin[b] = min3(binMin[b], bmins[idx]);
                binMax[b] = max3(binMax[b], bmaxs[idx]);
            }
            float leftArea[BINS - 1], rightArea[BINS - 1];
            int leftCnt[BINS - 1], rightCnt[BINS - 1];
            Vec3 lMn(1e30f), lMx(-1e30f), rMn(1e30f), rMx(-1e30f);
            int lSum = 0, rSum = 0;
            for (int i = 0; i < BINS - 1; i++) {
                lSum += binCnt[i];
                if (binCnt[i]) { lMn = min3(lMn, binMin[i]); lMx = max3(lMx, binMax[i]); }
                leftCnt[i] = lSum; leftArea[i] = boxArea(lMn, lMx);
                int j = BINS - 1 - i;
                rSum += binCnt[j];
                if (binCnt[j]) { rMn = min3(rMn, binMin[j]); rMx = max3(rMx, binMax[j]); }
                rightCnt[BINS - 2 - i] = rSum; rightArea[BINS - 2 - i] = boxArea(rMn, rMx);
            }
            float step = (hi - lo) / BINS;
            for (int i = 0; i < BINS - 1; i++) {
                if (leftCnt[i] == 0 || rightCnt[i] == 0) continue;
                float cost = leftCnt[i] * leftArea[i] + rightCnt[i] * rightArea[i];
                if (cost < bestCost) {
                    bestCost = cost;
                    bestAxis = axis;
                    bestPos = lo + (i + 1) * step;
                }
            }
        }
        if (bestAxis < 0) return;

        int i = first, j = first + count - 1;
        while (i <= j) {
            if ((&centroids[triIdx[i]].x)[bestAxis] < bestPos) i++;
            else std::swap(triIdx[i], triIdx[j--]);
        }
        int leftCount = i - first;
        if (leftCount == 0 || leftCount == count) return;

        int leftId = (int)nodes.size();
        nodes.push_back(BVHNode{});
        nodes.push_back(BVHNode{});
        nodes[leftId].leftFirst = first;
        nodes[leftId].count = leftCount;
        nodes[leftId + 1].leftFirst = i;
        nodes[leftId + 1].count = count - leftCount;
        nodes[nid].leftFirst = leftId;
        nodes[nid].count = 0;
        updateBounds(leftId);
        updateBounds(leftId + 1);
        subdivide(leftId);
        subdivide(leftId + 1);
    }
};

struct DeviceScene {
    const BVHNode* nodes;
    const RawTri* tris;
    const RawMat* mats;
    const Vec3* lamps;
    int numLamps;
    const uint8_t* leafAlpha; // 256x256
    const uint8_t* mosaicRGB; // 256x144x3
    RawLight light;
    int state; // 0 = inuse (1986), 1 = ruin (present)
};

__device__ inline bool intersectAABB(const Vec3& ro, const Vec3& invD, const float bmin[3], const float bmax[3], float tmax) {
    float t1 = (bmin[0] - ro.x) * invD.x, t2 = (bmax[0] - ro.x) * invD.x;
    float tmin = fminf(t1, t2), tmx = fmaxf(t1, t2);
    t1 = (bmin[1] - ro.y) * invD.y; t2 = (bmax[1] - ro.y) * invD.y;
    tmin = fmaxf(tmin, fminf(t1, t2)); tmx = fminf(tmx, fmaxf(t1, t2));
    t1 = (bmin[2] - ro.z) * invD.z; t2 = (bmax[2] - ro.z) * invD.z;
    tmin = fmaxf(tmin, fminf(t1, t2)); tmx = fminf(tmx, fmaxf(t1, t2));
    return tmx >= fmaxf(tmin, 0.0f) && tmin < tmax;
}

__device__ inline float sampleLeafAlpha(const uint8_t* alphaMap, float u, float v) {
    u = clampf(u, 0.0f, 0.999f);
    v = clampf(1.0f - v, 0.0f, 0.999f); // Three.js flipY=true image convention
    int ix = (int)(u * 255.0f);
    int iy = (int)(v * 255.0f);
    return alphaMap[iy * 256 + ix] * (1.0f / 255.0f);
}

__device__ inline Vec3 sampleMosaic(const uint8_t* rgb, float u, float v) {
    u = clampf(u, 0.0f, 0.999f);
    v = clampf(1.0f - v, 0.0f, 0.999f);
    int ix = (int)(u * 255.0f);
    int iy = (int)(v * 143.0f);
    int off = (iy * 256 + ix) * 3;
    return Vec3(powf(rgb[off]/255.0f, 2.2f), powf(rgb[off+1]/255.0f, 2.2f), powf(rgb[off+2]/255.0f, 2.2f));
}

struct HitInfo {
    float t;
    float u, v;
    int triId;
    int waterHit; // 0=tri, 1=inuse water y=0, 2=ruin puddle
    Vec3 p, n, geomN;
};

// Shared physical indoor pool wave field (wind gusts from 6 north portholes, circulation jets, lane buoys, swells + crisp capillary ripples)
__device__ inline float poolWaveH_pt(float x, float z, float t) {
    float h = 0.0f;
    h += sinf(x * 0.72f + z * 0.48f + t * 1.15f) * 0.018f;
    h += cosf(x * 0.54f - z * 0.92f - t * 0.95f) * 0.015f;
    float windAtten = clampf(1.22f - (z - 3.75f) * 0.048f, 0.45f, 1.22f);
    h += sinf(z * 2.55f + x * 0.62f - t * 2.15f + sinf(x * 0.85f) * 0.7f) * 0.0155f * windAtten;
    h += sinf(z * 4.55f - x * 1.35f - t * 3.10f) * 0.0095f * windAtten;
    h += cosf(z * 7.20f + x * 2.35f - t * 3.95f) * 0.0052f * windAtten;
    h += sinf(z * 11.4f - x * 3.80f - t * 4.80f) * 0.0028f * windAtten;
    // Reflected capillary waves at the four coping edges (water_fields.js).
    float wx = fmaxf(0.f,fminf(x-5.5f,30.5f-x));
    float wz = fmaxf(0.f,fminf(z-3.75f,16.25f-z));
    h += 0.013f*(expf(-2.35f*wx)*cosf(16*wx)*sinf(z*4.1f-4.6f*t)
                +expf(-2.35f*wz)*cosf(16*wz)*sinf(x*4.1f-4.6f*t));
    h += 0.006f*(expf(-5.2f*wx)*cosf(27*wx)*sinf(z*8.7f-6.3f*t)
                +expf(-5.2f*wz)*cosf(27*wz)*sinf(x*8.7f-6.3f*t));
    float dJ1 = hypotf(x - 9.5f, z - 3.75f);
    float dJ2 = hypotf(x - 18.0f, z - 3.75f);
    float dJ3 = hypotf(x - 26.5f, z - 3.75f);
    float dJ4 = hypotf(x - 5.5f, z - 7.2f);
    float dJ5 = hypotf(x - 5.5f, z - 12.8f);
    h += sinf(dJ1 * 5.4f - t * 3.4f) * expf(-dJ1 * 0.22f) * 0.012f;
    h += sinf(dJ2 * 5.2f - t * 3.2f + 1.1f) * expf(-dJ2 * 0.22f) * 0.012f;
    h += sinf(dJ3 * 5.5f - t * 3.5f + 2.3f) * expf(-dJ3 * 0.22f) * 0.012f;
    h += sinf(dJ4 * 5.8f - t * 3.6f + 0.7f) * expf(-dJ4 * 0.25f) * 0.011f;
    h += sinf(dJ5 * 5.6f - t * 3.3f + 1.9f) * expf(-dJ5 * 0.25f) * 0.011f;
    float lp = (z - 3.75f) / 2.08333f;
    lp = lp - floorf(lp);
    float dRope = fminf(lp, 1.0f - lp) * 2.08333f;
    h += sinf(dRope * 20.0f - t * 3.1f + x * 0.9f) * expf(-dRope * 3.1f) * 0.0072f;
    h += sinf(x * 9.2f + z * 6.8f + t * 4.2f) * 0.0030f;
    h += cosf(x * -7.8f + z * 10.4f - t * 4.7f) * 0.0026f;
    h += sinf(x * 14.5f - z * 13.2f + t * 5.4f) * 0.0014f;
    return h;
}

__device__ inline Vec3 poolWaveNormal_pt(float x, float z, float t, float* outCaustic = nullptr) {
    const float eps = 0.036f;
    float h0 = poolWaveH_pt(x, z, t);
    float hpx = poolWaveH_pt(x + eps, z, t);
    float hmx = poolWaveH_pt(x - eps, z, t);
    float hpz = poolWaveH_pt(x, z + eps, t);
    float hmz = poolWaveH_pt(x, z - eps, t);
    float dhdx = (hpx - hmx) / (2.0f * eps);
    float dhdz = (hpz - hmz) / (2.0f * eps);
    if (outCaustic) {
        // Wave convergence (negative Laplacian) focuses refracted sunlight into real wave-tied caustics!
        float lap = -(hpx + hmx + hpz + hmz - 4.0f * h0) / (eps * eps);
        float c = clampf(lap * 0.34f, -0.65f, 3.4f);
        *outCaustic = fmaxf(0.16f, 0.92f + c * 1.18f + fmaxf(0.0f, c) * fmaxf(0.0f, c) * 0.78f);
    }
    return norm3(Vec3(-dhdx * 1.55f, 1.0f, -dhdz * 1.55f));
}

// Drainage micro-topography heightfields synced 1:1 with water_fields.js!
__device__ inline float drHash_pt(float px, float py) {
    px = px * 127.1f; px = px - floorf(px);
    py = py * 311.7f; py = py - floorf(py);
    float d = px * (px + 43.23f) + py * (py + 43.23f);
    px += d; py += d;
    float r = px * py;
    return r - floorf(r);
}
__device__ inline float drNoise_pt(float px, float py) {
    float ix = floorf(px), iy = floorf(py);
    float fx = px - ix, fy = py - iy;
    fx = fx * fx * (3.0f - 2.0f * fx);
    fy = fy * fy * (3.0f - 2.0f * fy);
    float a = drHash_pt(ix, iy), b = drHash_pt(ix + 1.0f, iy);
    float c = drHash_pt(ix, iy + 1.0f), d = drHash_pt(ix + 1.0f, iy + 1.0f);
    return (a * (1.0f - fx) + b * fx) * (1.0f - fy) + (c * (1.0f - fx) + d * fx) * fy;
}
__device__ inline float drFbm_pt(float px, float py) {
    float v = 0.0f, a = 0.50f;
    for (int k = 0; k < 4; k++) {
        v += a * drNoise_pt(px, py);
        float nx = (0.80f * px - 0.60f * py) * 2.08f + 13.4f;
        float ny = (0.60f * px + 0.80f * py) * 2.08f + 7.1f;
        px = nx; py = ny; a *= 0.50f;
    }
    return v;
}
__device__ inline float sstep_pt(float a, float b, float x) {
    float denom = fabsf(b - a) < 1e-5f ? 1e-5f : (b - a);
    float t = clampf((x - a) / denom, 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}
#include "drainage.inc"
#include "ceramic.inc"

__device__ inline float lipSlope(float offset, float gap, float lip) {
    float distance = fabsf(offset)-gap*0.5f;
    if (distance < 0.f || distance > lip) return 0.f;
    float t=1.f-distance/lip;
    return copysignf(LIP_SLOPE*t*t,-offset);
}

__device__ inline bool traceBVH(const DeviceScene& sc, const Vec3& ro, const Vec3& rd, float tmax, HitInfo& hit, bool skipGlass) {
    hit.t = tmax;
    hit.triId = -1;
    hit.waterHit = 0;

    Vec3 invD(1.0f / (fabsf(rd.x) > 1e-8f ? rd.x : 1e-8f),
              1.0f / (fabsf(rd.y) > 1e-8f ? rd.y : 1e-8f),
              1.0f / (fabsf(rd.z) > 1e-8f ? rd.z : 1e-8f));

    int stack[64];
    int sp = 0;
    stack[sp++] = 0;

    while (sp > 0) {
        const BVHNode& nd = sc.nodes[stack[--sp]];
        if (!intersectAABB(ro, invD, nd.bmin, nd.bmax, hit.t)) continue;
        if (nd.count > 0) {
            for (int i = 0; i < nd.count; i++) {
                int tid = nd.leftFirst + i;
                const RawTri& tr = sc.tris[tid];
                if (skipGlass && (tr.flags & 16u)) continue;

                Vec3 v0(tr.v0[0], tr.v0[1], tr.v0[2]);
                Vec3 e1(tr.v1[0]-v0.x, tr.v1[1]-v0.y, tr.v1[2]-v0.z);
                Vec3 e2(tr.v2[0]-v0.x, tr.v2[1]-v0.y, tr.v2[2]-v0.z);
                Vec3 h = cross3(rd, e2);
                float a = dot3(e1, h);
                if (fabsf(a) < 1e-8f) continue;
                float f = 1.0f / a;
                Vec3 s = ro - v0;
                float u = f * dot3(s, h);
                if (u < 0.0f || u > 1.0f) continue;
                Vec3 q = cross3(s, e1);
                float v = f * dot3(rd, q);
                if (v < 0.0f || u + v > 1.0f) continue;
                float t = f * dot3(e2, q);
                if (t <= 0.0015f || t >= hit.t) continue;

                // Alpha-cutout silver birch leaf test!
                if (tr.flags & 8u) {
                    float w = 1.0f - u - v;
                    float tu = w * tr.uv0[0] + u * tr.uv1[0] + v * tr.uv2[0];
                    float tv = w * tr.uv0[1] + u * tr.uv1[1] + v * tr.uv2[1];
                    if (sampleLeafAlpha(sc.leafAlpha, tu, tv) < 0.36f) continue;
                }

                hit.t = t;
                hit.u = u;
                hit.v = v;
                hit.triId = tid;
            }
        } else {
            int c0 = nd.leftFirst;
            int c1 = c0 + 1;
            stack[sp++] = c0;
            stack[sp++] = c1;
        }
    }

    // Check analytic water plane (1986 y=0.0) or low-point puddles (Ruin)!
    if (sc.state == 0 && fabsf(rd.y) > 1e-5f) {
        float tw = (0.0f - ro.y) / rd.y;
        if (tw > 0.002f && tw < hit.t) {
            Vec3 pw = ro + rd * tw;
            if (pw.x >= 5.5f && pw.x <= 30.5f && pw.z >= 3.75f && pw.z <= 16.25f) {
                hit.t = tw;
                hit.triId = -1;
                hit.waterHit = 1;
                hit.p = pw;
                // Physically driven ripple normal field (wind gusts from portholes, circulation jets, lane buoys, swells!)
                hit.geomN = Vec3(0, 1, 0);
                hit.n = poolWaveNormal_pt(pw.x, pw.z, 12.0f);
                if (dot3(hit.n, rd) > 0.0f) { hit.n = hit.n * -1.0f; hit.geomN = Vec3(0, -1, 0); }
                return true;
            }
        }
    } else if (sc.state == 1 && rd.y < -1e-5f) {
        // Drainage-topography driven low-point puddles (synced 1:1 with water_fields.js — ZERO ovals!)
        const float yPlanes[2] = {-1.380f,-4.478f};
        for (int k=0;k<2;k++) {
            float tw = (yPlanes[k] - ro.y) / rd.y;
            if (tw > 0.002f && tw < hit.t) {
                Vec3 pw = ro + rd * tw;
                bool ok = ((k==0 && pw.x>5.52f && pw.x<11.99f) ||
                          (k==1 && pw.x>25.01f && pw.x<30.48f)) &&
                          pw.z>3.78f && pw.z<16.22f && basinFilm(pw.x,pw.z)>0.01f;
                if (ok) {
                    hit.t = tw;
                    hit.triId = -1;
                    hit.waterHit = 2;
                    hit.p = pw;
                    hit.n = Vec3(0, 1, 0);
                    hit.geomN = Vec3(0, 1, 0);
                    return true;
                }
            }
        }
    }

    if (hit.triId >= 0) {
        const RawTri& tr = sc.tris[hit.triId];
        float w = 1.0f - hit.u - hit.v;
        hit.p = ro + rd * hit.t;
        Vec3 e1(tr.v1[0]-tr.v0[0], tr.v1[1]-tr.v0[1], tr.v1[2]-tr.v0[2]);
        Vec3 e2(tr.v2[0]-tr.v0[0], tr.v2[1]-tr.v0[1], tr.v2[2]-tr.v0[2]);
        hit.geomN = norm3(cross3(e1, e2));
        hit.n = norm3(Vec3(
            w * tr.n0[0] + hit.u * tr.n1[0] + hit.v * tr.n2[0],
            w * tr.n0[1] + hit.u * tr.n1[1] + hit.v * tr.n2[1],
            w * tr.n0[2] + hit.u * tr.n1[2] + hit.v * tr.n2[2]
        ));
        if (dot3(hit.geomN, rd) > 0.0f) { hit.geomN = hit.geomN * -1.0f; hit.n = hit.n * -1.0f; }
        return true;
    }
    return false;
}

// Trace spectral shadow transmittance (RGB): opaque walls block 100%, glass transmits glassT,
// and thin birch leaves transmit physical chlorophyll-filtered emerald-green sunlight (INTERVENE.md #26)!
__device__ inline Vec3 traceSunTransmittanceRGB(const DeviceScene& sc, const Vec3& ro, const Vec3& rd, float tmax) {
    Vec3 invD(1.0f / (fabsf(rd.x) > 1e-8f ? rd.x : 1e-8f),
              1.0f / (fabsf(rd.y) > 1e-8f ? rd.y : 1e-8f),
              1.0f / (fabsf(rd.z) > 1e-8f ? rd.z : 1e-8f));
    Vec3 trans(1.0f);
    int stack[64];
    int sp = 0;
    stack[sp++] = 0;

    while (sp > 0) {
        const BVHNode& nd = sc.nodes[stack[--sp]];
        if (!intersectAABB(ro, invD, nd.bmin, nd.bmax, tmax)) continue;
        if (nd.count > 0) {
            for (int i = 0; i < nd.count; i++) {
                const RawTri& tr = sc.tris[nd.leftFirst + i];
                Vec3 v0(tr.v0[0], tr.v0[1], tr.v0[2]);
                Vec3 e1(tr.v1[0]-v0.x, tr.v1[1]-v0.y, tr.v1[2]-v0.z);
                Vec3 e2(tr.v2[0]-v0.x, tr.v2[1]-v0.y, tr.v2[2]-v0.z);
                Vec3 h = cross3(rd, e2);
                float a = dot3(e1, h);
                if (fabsf(a) < 1e-8f) continue;
                float f = 1.0f / a;
                Vec3 s = ro - v0;
                float u = f * dot3(s, h);
                if (u < 0.0f || u > 1.0f) continue;
                Vec3 q = cross3(s, e1);
                float v = f * dot3(rd, q);
                if (v < 0.0f || u + v > 1.0f) continue;
                float t = f * dot3(e2, q);
                if (t <= 0.002f || t >= tmax) continue;

                if (tr.flags & 8u) {
                    float w = 1.0f - u - v;
                    float tu = w * tr.uv0[0] + u * tr.uv1[0] + v * tr.uv2[0];
                    float tv = w * tr.uv0[1] + u * tr.uv1[1] + v * tr.uv2[1];
                    if (sampleLeafAlpha(sc.leafAlpha, tu, tv) < 0.36f) continue;
                    // Real birch twig clusters let ~26-30% neutral warm-white dappled sunlight filter through micro-gaps
                    // between tiny leaves (INTERVENE.md #35/#36/#37: warm-white dappled sunbeams, NEVER neon green!)
                    Vec3 leafT = (sc.state == 0) ? Vec3(0.30f) : Vec3(0.27f);
                    trans = trans * leafT;
                    if (trans.y < 0.025f) return Vec3(0.0f);
                    continue;
                }
                if (tr.flags & 16u) {
                    trans = trans * sc.mats[tr.matId].glassT;
                    if (trans.y < 0.02f) return Vec3(0.0f);
                    continue;
                }
                return Vec3(0.0f);
            }
        } else {
            int c0 = nd.leftFirst;
            stack[sp++] = c0;
            stack[sp++] = c0 + 1;
        }
    }
    return trans;
}

// Scalar shadow transmittance for opaque/lamp visibility checks
__device__ inline float traceTransmittance(const DeviceScene& sc, const Vec3& ro, const Vec3& rd, float tmax) {
    Vec3 tr = traceSunTransmittanceRGB(sc, ro, rd, tmax);
    return tr.x * 0.2126f + tr.y * 0.7152f + tr.z * 0.0722f;
}

__device__ inline Vec3 evalSky(const RawLight& L, const Vec3& rd, bool isDirectCameraVis = false) {
    Vec3 d = norm3(rd);
    float h = clampf(d.y, 0.0f, 1.0f);
    Vec3 zen(L.skyZen[0], L.skyZen[1], L.skyZen[2]);
    Vec3 hor(L.skyHor[0], L.skyHor[1], L.skyHor[2]);
    // Direct camera sky uses balanced visual luminance, while GI rays use full physical sky irradiance
    // (brighter interior bounce & readable blacks in BOTH 1986 and Ruin!)
    bool isInUse = (L.skyInt > 10.0f);
    float power = isDirectCameraVis ? (isInUse ? 1.40f : 1.12f) : (isInUse ? L.skyInt * 0.72f : L.skyInt * 0.70f);
    Vec3 sky = (hor * (1.0f - powf(h, 0.48f)) + zen * powf(h, 0.48f)) * power;
    // Distant dense Pripyat woodland canopy treeline (photographic deep birch/pine forest, NEVER fluorescent neon!)
    float treeLine = 0.275f + 0.042f * sinf(d.x * 15.0f + d.z * 7.0f) + 0.026f * cosf(d.x * 39.0f - d.z * 13.0f);
    if (d.y < treeLine + 0.04f) {
        float fm = clampf((treeLine + 0.04f - d.y) / 0.07f, 0.0f, 1.0f);
        fm = fm * fm * (3.0f - 2.0f * fm);
        float cT = clampf(d.y / fmaxf(0.05f, treeLine), 0.0f, 1.0f);
        Vec3 fCol = isDirectCameraVis
            ? (Vec3(0.052f, 0.062f, 0.044f) * (1.0f - cT) + Vec3(0.105f, 0.122f, 0.088f) * cT)
            : (isInUse
                ? (Vec3(0.20f, 0.23f, 0.17f) * (L.skyInt * 0.22f))
                : (Vec3(0.17f, 0.20f, 0.14f) * (L.skyInt * 0.24f)));
        sky = sky * (1.0f - fm) + fCol * fm;
    }
    if (d.y < 0.0f) {
        float g = clampf(-d.y * 4.0f, 0.0f, 1.0f);
        Vec3 gndCol = isDirectCameraVis ? Vec3(0.046f, 0.054f, 0.040f) : Vec3(0.11f, 0.13f, 0.095f) * (L.skyInt * 0.14f);
        sky = sky * (1.0f - g) + gndCol * g;
    }
    Vec3 sunDir(-L.sunTo[0], -L.sunTo[1], -L.sunTo[2]);
    float sDot = fmaxf(0.0f, dot3(d, norm3(sunDir)));
    Vec3 sCol(L.sunCol[0], L.sunCol[1], L.sunCol[2]);
    float aboveTree = clampf((d.y - treeLine) * 8.0f, 0.0f, 1.0f);
    sky = sky + sCol * (powf(sDot, 10.0f) * aboveTree * (isDirectCameraVis ? 0.20f : (0.35f * L.skyInt * 0.34f)));
    return sky;
}

__device__ inline void makeBasis(const Vec3& n, Vec3& t, Vec3& b) {
    Vec3 up = fabsf(n.y) < 0.99f ? Vec3(0,1,0) : Vec3(1,0,0);
    t = norm3(cross3(up, n));
    b = cross3(n, t);
}

__device__ inline Vec3 sampleCosHemisphere(const Vec3& n, uint32_t& rng) {
    float r1 = randf(rng), r2 = randf(rng);
    float phi = 2.0f * PI * r1;
    float r = sqrtf(r2);
    float x = r * cosf(phi), y = r * sinf(phi), z = sqrtf(fmaxf(0.0f, 1.0f - r2));
    Vec3 t, b;
    makeBasis(n, t, b);
    return norm3(t * x + b * y + n * z);
}

__device__ inline Vec3 sampleCone(const Vec3& dir, float cosMax, uint32_t& rng) {
    float r1 = randf(rng), r2 = randf(rng);
    float cosT = 1.0f - r1 * (1.0f - cosMax);
    float sinT = sqrtf(fmaxf(0.0f, 1.0f - cosT * cosT));
    float phi = 2.0f * PI * r2;
    Vec3 t, b;
    makeBasis(dir, t, b);
    return norm3(t * (cosf(phi) * sinT) + b * (sinf(phi) * sinT) + dir * cosT);
}

// Evaluate direct NEE (Sun + 12 Sputnik Lamps in 1986) at diffuse hit point
// Enforces TRUE Snell refraction (n=1.333) + wave-field breakup for submerged 1986 pool floor/walls!
__device__ inline Vec3 evalDirectNEE(const DeviceScene& sc, const Vec3& p, const Vec3& n, const Vec3& geomN, uint32_t& rng) {
    Vec3 direct(0.0f);
    Vec3 sunTo = norm3(Vec3(sc.light.sunTo[0], sc.light.sunTo[1], sc.light.sunTo[2]));
    Vec3 sunDir = sunTo * -1.0f;
    Vec3 jitterSun = sampleCone(sunDir, 0.9997f, rng); // 1.4 deg soft physical sun disc

    bool isSubmerged1986 = (sc.state == 0 && p.y < -0.005f && p.x >= 5.5f && p.x <= 30.5f && p.z >= 3.75f && p.z <= 16.25f);
    if (isSubmerged1986) {
        // TRUE SNELL REFRACTION AT y=0.0 (n_air=1.0 -> n_water=1.333) broken by the exact pool wave normal field!
        Vec3 inAir = jitterSun * -1.0f; // pointing downward into water (inAir.y < 0)
        float eta = 1.0f / 1.333f;
        float cosI0 = fmaxf(0.05f, -inAir.y);
        float k0 = 1.0f - eta * eta * (1.0f - cosI0 * cosI0);
        if (k0 > 0.0f) {
            Vec3 refr0 = norm3(inAir * eta + Vec3(0, 1, 0) * (eta * cosI0 - sqrtf(k0)));
            float tSurf0 = -p.y / fmaxf(0.15f, -refr0.y);
            Vec3 pW0 = p - refr0 * tSurf0;
            // Sample physical wave normal & convergence caustic focus at water entry point!
            float causFocus = 1.0f;
            Vec3 Nw = poolWaveNormal_pt(pW0.x, pW0.z, 12.0f, &causFocus);
            float cosIw = fmaxf(0.05f, -dot3(inAir, Nw));
            float kw = 1.0f - eta * eta * (1.0f - cosIw * cosIw);
            if (kw > 0.0f) {
                Vec3 refrW = norm3(inAir * eta + Nw * (eta * cosIw - sqrtf(kw)));
                if (refrW.y < -0.10f) {
                    float tSurf = -p.y / (-refrW.y);
                    Vec3 pW = p - refrW * tSurf;
                    Vec3 toSurf = refrW * -1.0f;
                    float ndl = dot3(n, toSurf);
                    if (ndl > 0.0f && dot3(geomN, toSurf) > 0.0f &&
                        pW.x >= 5.5f && pW.x <= 30.5f && pW.z >= 3.75f && pW.z <= 16.25f) {
                        // Check underwater occlusion (pool walls/ladders) from p -> pW, then air sun ray (with chlorophyll green leaf transmission!) from pW -> sun!
                        float trSub = traceTransmittance(sc, p + geomN * 0.015f, toSurf, tSurf - 0.02f);
                        if (trSub > 0.0f) {
                            Vec3 trAir = traceSunTransmittanceRGB(sc, Vec3(pW.x, 0.02f, pW.z), jitterSun, 120.0f);
                            if (trAir.y > 0.005f) {
                                float fresnelAir = 0.02f + 0.98f * powf(1.0f - cosIw, 5.0f);
                                float T_fresnel = 1.0f - fresnelAir;
                                Vec3 sCol(sc.light.sunCol[0], sc.light.sunCol[1], sc.light.sunCol[2]);
                                Vec3 atten(expf(-0.18f * tSurf), expf(-0.042f * tSurf), expf(-0.032f * tSurf));
                                direct = direct + sCol * trAir * atten * (sc.light.sunInt * 0.50f * ndl * trSub * T_fresnel * causFocus * INV_PI);
                            }
                        }
                    }
                }
            }
        }
    } else {
        float ndl = dot3(n, jitterSun);
        if (ndl > 0.0f && dot3(geomN, jitterSun) > 0.0f) {
            Vec3 tr = traceSunTransmittanceRGB(sc, p + geomN * 0.015f, jitterSun, 120.0f);
            if (tr.y > 0.005f) {
                Vec3 sCol(sc.light.sunCol[0], sc.light.sunCol[1], sc.light.sunCol[2]);
                direct = direct + sCol * tr * (sc.light.sunInt * 0.48f * ndl * INV_PI);
            }
        }
    }

    // 12 Sputnik 2900K warm ceiling lamps (1986 ONLY)
    if (sc.state == 0 && sc.light.lampInt > 0.01f && sc.numLamps > 0) {
        int li = (int)(randf(rng) * sc.numLamps) % sc.numLamps;
        Vec3 lp = sc.lamps[li];
        Vec3 toL = lp - p;
        float dist2 = dot3(toL, toL);
        float dist = sqrtf(dist2);
        if (dist > 0.35f) {
            Vec3 ld = toL / dist;
            float lndl = dot3(n, ld);
            if (lndl > 0.0f && dot3(geomN, ld) > 0.0f) {
                float tr = traceTransmittance(sc, p + geomN * 0.015f, ld, dist - 0.35f);
                if (tr > 0.0f) {
                    Vec3 lCol(1.0f, 0.78f, 0.52f);
                    direct = direct + lCol * (sc.light.lampInt * sc.numLamps * 0.065f * lndl * tr / (dist2 + 0.5f) * INV_PI);
                }
            }
        }
    }
    return direct;
}

// Trace multi-bounce path starting from (ro, rd)
// Two interfaces of the reeded privacy screen (front ribs, flat rear).
__device__ inline bool bendGlass(Vec3 incident, Vec3 n, float eta, Vec3& outDir) {
    float ci = -dot3(incident,n);
    float k = 1.0f-eta*eta*(1.0f-ci*ci);
    if(ci<=0.0f || k<=0.0f) return false;
    outDir=norm3(incident*eta+n*(eta*ci-sqrtf(k)));
    return true;
}
// Acid-etched outer pane. Sample the same angular lobe for camera
// paths and hemispherical sky visibility. Reject back-scattering here.
__device__ inline Vec3 frostLobe(Vec3 d, Vec3 n, float width, uint32_t& rng) {
    float angle = width * (randf(rng)<0.20f ? 2.1f : 1.0f);
    Vec3 v = sampleCone(d,cosf(angle),rng);
    return dot3(v,n)*dot3(d,n)>0.f ? v : d;
}
__device__ Vec3 tracePath(const DeviceScene& sc, Vec3 ro, Vec3 rd, int maxBounces, uint32_t& rng, bool isCameraRay) {
    Vec3 radiance(0.0f);
    Vec3 throughput(1.0f);

    for (int b = 0; b <= maxBounces; b++) {
        HitInfo hit;
        if (!traceBVH(sc, ro, rd, 150.0f, hit, false)) {
            radiance = radiance + throughput * evalSky(sc.light, rd, isCameraRay && b <= 1);
            break;
        }

        // Handle analytic 1986 pool water surface (Fresnel reflect + Snell refract with Beer-Lambert aqua!)
        if (hit.waterHit == 1) {
            float cosI = fmaxf(0.02f, -dot3(rd, hit.n));
            float fresnel = 0.02f + 0.98f * powf(1.0f - cosI, 5.0f);
            // Direct sun specular glint / upward water-reflection caustic bounce!
            Vec3 refl = norm3(rd - hit.n * (2.0f * dot3(rd, hit.n)));
            Vec3 sunDir = norm3(Vec3(-sc.light.sunTo[0], -sc.light.sunTo[1], -sc.light.sunTo[2]));
            float sDot = fmaxf(0.0f, dot3(refl, sunDir));
            if (sDot > 0.92f) {
                float tr = traceTransmittance(sc, hit.p + Vec3(0, 0.02f, 0), sunDir, 120.0f);
                if (tr > 0.0f) {
                    Vec3 sCol(sc.light.sunCol[0], sc.light.sunCol[1], sc.light.sunCol[2]);
                    float lobe = powf(sDot, isCameraRay ? 180.0f : 32.0f) * (isCameraRay ? 8.0f : 3.2f);
                    radiance = radiance + throughput * sCol * (fresnel * lobe * sc.light.sunInt * 0.14f * tr);
                }
            }
            if (randf(rng) < fresnel) {
                ro = hit.p + Vec3(0, 0.015f, 0);
                rd = refl;
            } else {
                // Refract into turquoise water
                float eta = (rd.y < 0.0f) ? (1.0f / 1.333f) : 1.333f;
                float k = 1.0f - eta * eta * (1.0f - cosI * cosI);
                if (k < 0.0f) {
                    ro = hit.p + hit.geomN * 0.015f;
                    rd = refl;
                } else {
                    rd = norm3(rd * eta + hit.n * (eta * cosI - sqrtf(k)));
                    ro = hit.p - hit.geomN * 0.015f;
                    // Beer-Lambert shallow-to-deep crystal-clear Soviet turquoise absorption (never dark/oily, INTERVENE #41!)
                    // Absorb only along the underwater leg, including early
                    // intersections with the wall, steps or shallow floor.
                    HitInfo bottom;
                    float dEst=0.0f;
                    if(rd.y<0.0f && traceBVH(sc,ro,rd,150.0f,bottom,false))
                        dEst=bottom.t;
                    Vec3 beer(expf(-0.26f * dEst), expf(-0.045f * dEst), expf(-0.040f * dEst));
                    // Subtle suspended pool-water turquoise scattering
                    radiance = radiance + throughput * Vec3(0.012f, 0.068f, 0.072f) * (1.0f - beer.x) * 0.85f;
                    throughput = throughput * beer;
                }
            }
            continue;
        }

        // Handle Ruin low-point CLEAR rainwater puddles (INTERVENE #41: clear water over wet tiles, NEVER black oil!)
        if (hit.waterHit == 2) {
            float cosI = fmaxf(0.02f, -dot3(rd, hit.n));
            float fresnel = 0.02037f + 0.97963f * powf(1.0f - cosI, 5.0f);
            if (randf(rng) < fresnel) {
                ro = hit.p + Vec3(0, 0.012f, 0);
                rd = norm3(rd - hit.n * (2.0f * dot3(rd, hit.n)));
                throughput = throughput * 0.94f;
                continue;
            } else {
                // Transmit cleanly through 2cm of clear rainwater onto the actual wet ceramic tile floor beneath!
                // Step strictly <= 2.2mm vertically so ray NEVER tunnels through deck slab (y=0.300f) into black void!
                throughput = throughput * Vec3(0.62f, 0.68f, 0.67f);
                float safeStep = fminf(0.0022f, 0.0022f / fmaxf(0.25f, -rd.y));
                ro = hit.p + rd * safeStep;
                continue;
            }
        }

        const RawTri& tr = sc.tris[hit.triId];
        const RawMat& mt = sc.mats[tr.matId];

        if (tr.flags & 256u) {
            float f=powf(1.f-fminf(1.f,fabsf(dot3(rd,hit.geomN))),5.f);
            bool pass=randf(rng)<mt.glassT*(1.f-f);
            if(!pass) rd=rd-hit.geomN*(2.f*dot3(rd,hit.geomN));
            else throughput=throughput*Vec3(mt.r,mt.g,mt.b);
            rd=frostLobe(rd,hit.geomN,mt.rough,rng);
            ro=hit.p+hit.geomN*(pass ? -.002f : .002f);
            continue;
        }
        if (tr.flags & 128u) {
            float uv = (1.0f-hit.u-hit.v)*tr.uv0[0] + hit.u*tr.uv1[0] + hit.v*tr.uv2[0];
            float phase = uv*66.0f;
            float slope = (2.0f*(phase-floorf(phase))-1.0f)*0.76f;
            // PlaneGeometry rotated around Y: local U points towards -Z.
            Vec3 rib = norm3(Vec3(sqrtf(1.0f-slope*slope),0,-0.82f*slope));
            bool front = hit.geomN.x>0.0f;
            Vec3 entry = front ? rib : hit.geomN;
            Vec3 exitN = front ? hit.geomN : rib*(-1.0f);
            Vec3 internal, transmitted;
            if (randf(rng)<mt.glassT && bendGlass(rd,entry,1.0f/1.51f,internal)
                    && bendGlass(internal,exitN,1.51f,transmitted)
                    && dot3(transmitted,hit.geomN)<0.0f) {
                ro = hit.p + internal*0.008f;
                rd = transmitted;
            } else {
                Vec3 reflected = rd-entry*(2.0f*dot3(rd,entry));
                if(dot3(reflected,hit.geomN)<=0.0f)
                    reflected = rd-hit.geomN*(2.0f*dot3(rd,hit.geomN));
                rd = reflected;
                ro = hit.p + hit.geomN*0.002f;
                throughput = throughput*Vec3(mt.r,mt.g,mt.b);
            }
            continue;
        }

        // Glass pane transmission vs faint reflection
        if (tr.flags & 16u) {
            if (randf(rng) < mt.glassT) {
                ro = hit.p + rd * 0.015f;
                continue;
            } else {
                // Subtle glass reflection / dusty scatter
                ro = hit.p + hit.geomN * 0.015f;
                rd = norm3(rd - hit.n * (2.0f * dot3(rd, hit.n)));
                throughput = throughput * Vec3(mt.r, mt.g, mt.b);
                continue;
            }
        }

        // Emissive Sputnik lamps (1986 ON; Ruin OFF -> dusty opalescent glass bouncing ambient light, NOT black!)
        if (tr.flags & 64u) {
            if (sc.state == 0 && b == 0) {
                radiance = radiance + throughput * Vec3(1.0f, 0.80f, 0.56f) * 3.8f;
                Vec3 alb(mt.r, mt.g, mt.b);
                radiance = radiance + throughput * alb * evalDirectNEE(sc, hit.p, hit.n, hit.geomN, rng);
                break;
            }
            if (sc.state == 0) {
                Vec3 alb(mt.r, mt.g, mt.b);
                radiance = radiance + throughput * alb * evalDirectNEE(sc, hit.p, hit.n, hit.geomN, rng);
                break;
            }
            // Ruin state: lamps OFF -> dusty matte glass globe receives indirect GI bounces cleanly!
            Vec3 alb(0.28f, 0.30f, 0.29f);
            radiance = radiance + throughput * alb * evalDirectNEE(sc, hit.p, hit.n, hit.geomN, rng);
            throughput = throughput * alb;
            ro = hit.p + hit.geomN * 0.015f;
            rd = sampleCosHemisphere(hit.n, rng);
            continue;
        }

        // Far corridor frosted exterior window (matId == 14): soft backlit sky daylight inside 8.2m South corridors!
        if (tr.matId == 14u) {
            Vec3 fwCol = (sc.state == 0) ? Vec3(1.15f, 1.25f, 1.24f) : Vec3(0.52f, 0.60f, 0.58f);
            radiance = radiance + throughput * fwCol;
            break;
        }

        // Evaluate albedo (sampling cosmic mosaic texture when flags & 32!)
        Vec3 albedo(mt.r, mt.g, mt.b);
        bool mortar=false;
        if (tr.flags & 32u) {
            float w = 1.0f - hit.u - hit.v;
            float tu = w * tr.uv0[0] + hit.u * tr.uv1[0] + hit.v * tr.uv2[0];
            float tv = w * tr.uv0[1] + hit.u * tr.uv1[1] + hit.v * tr.uv2[1];
            albedo = sampleMosaic(sc.mosaicRGB, tu, tv);
            if (sc.state == 1) {
                // INTERVENE.md #45: 40-year aged/dusty mosaic in Ruin, keeping swimmer mural clearly readable!
                float lum = albedo.x * 0.2126f + albedo.y * 0.7152f + albedo.z * 0.0722f;
                Vec3 faded = albedo * 0.56f + Vec3(lum * 0.32f + 0.03f) * Vec3(0.92f, 0.92f, 0.88f);
                albedo = faded * 0.86f;
            }
        } else if (tr.matId == 5u || tr.matId == 6u || tr.matId == 7u || tr.matId == 8u) {
            // Physical ceramic tile grout + per-tile shade variation + Ruin drained-basin waterline & patina!
            bool smallTile=tr.matId==7u || tr.matId==8u;
            float pitch=smallTile?SMALL_PITCH:LARGE_PITCH;
            float joint=smallTile?SMALL_JOINT:LARGE_JOINT;
            float lip=smallTile?SMALL_LIP:LARGE_LIP;
            float tileFreq=1.f/pitch;
            float uCoord = (fabsf(hit.geomN.y) > 0.5f) ? hit.p.x : ((fabsf(hit.geomN.x) > 0.5f) ? hit.p.z : hit.p.x);
            float vCoord = (fabsf(hit.geomN.y) > 0.5f) ? hit.p.z : hit.p.y;
            // Six dark-blue lane guides and 1 m crossbars on the floor.
            // Match the world dimensions and sRGB #123e56 of makePoolFloorTexture.
            if(tr.matId==7u){
                float lane=(hit.p.z-3.75f)*(6.0f/12.5f);
                float dz=fabsf(lane-floorf(lane)-0.5f)*(12.5f/6.0f);
                float endX=fminf(fabsf(hit.p.x-7.5f),fabsf(hit.p.x-28.5f));
                bool stripe = hit.p.x>=7.5f && hit.p.x<=28.5f && dz<0.12f;
                if(stripe || (endX<0.12f && dz<0.5f))
                    albedo=Vec3(0.00605f,0.04817f,0.09306f);
            }
            float du=uCoord-pitch*floorf(uCoord*tileFreq+.5f);
            float dv=vCoord-pitch*floorf(vCoord*tileFreq+.5f);
            mortar=fminf(fabsf(du),fabsf(dv))<joint*.5f;
            float tileHash=drHash_pt(floorf(uCoord*tileFreq),floorf(vCoord*tileFreq));
            if(mortar) {
                // Mortar is continuous through the cobalt ceramic lane markings.
                albedo=Vec3(mt.r,mt.g,mt.b)*.52f;
            } else {
                albedo=albedo*(.93f+.14f*tileHash);
                float su=lipSlope(du,joint,lip), sv=lipSlope(dv,joint,lip);
                Vec3 gradient=fabsf(hit.geomN.y)>.5f ? Vec3(su,0,sv) :
                    (fabsf(hit.geomN.x)>.5f ? Vec3(0,sv,su) : Vec3(su,sv,0));
                hit.n=norm3(hit.n+gradient-hit.n*dot3(hit.n,gradient));
            }
            if (sc.state == 1) {
                float grime = drFbm_pt(hit.p.x * 0.38f + 2.1f, (fabsf(hit.geomN.y) > 0.5f ? hit.p.z : hit.p.y) * 0.38f + 5.3f);
                if (tr.matId == 7u || tr.matId == 8u) {
                    // Drained Ruin pool basin: desaturated aged tiles + unmistakable dark waterline scum band at y~0!
                    float lum = albedo.x * 0.2126f + albedo.y * 0.7152f + albedo.z * 0.0722f;
                    albedo = (albedo * 0.46f + Vec3(lum) * Vec3(0.46f, 0.48f, 0.44f)) * (0.58f + 0.28f * grime);
                    if (tr.matId == 8u) {
                        float wl = sstep_pt(0.11f, 0.01f, fabsf(hit.p.y + 0.02f));
                        float topTrim = sstep_pt(0.08f, 0.11f, hit.p.y) * sstep_pt(0.29f, 0.26f, hit.p.y);
                        albedo = albedo * (1.0f - wl * 0.65f) + Vec3(0.05f, 0.08f, 0.05f) * (wl * 0.65f);
                        albedo = albedo * (1.0f - topTrim * 0.35f) + Vec3(0.08f, 0.24f, 0.28f) * (topTrim * 0.35f);
                    }
                    // Subtle deep-basin moisture darkening so the -1.4m -> -4.5m drop-off reads crisply in Truth!
                    if (tr.matId == 7u && hit.p.x > 12.0f) {
                        float slopeT = clampf((hit.p.x - 12.0f) / 13.0f, 0.0f, 1.0f);
                        albedo = albedo * (0.94f - 0.16f * slopeT);
                    }
                } else {
                    albedo = albedo * (0.76f + 0.18f * grime);
                }
            }
        } else if (sc.state == 1 && (tr.flags & 8u) == 0u) {
            // Preserve readable multi-bounce energy in aged Ruin interior (0.90 prevents exponential shadow crush!)
            albedo = albedo * 0.90f;
        }

        // Megascans/SpeedTree PBR olive-sage birch leaves + waxy dielectric cuticle specular + warm backlit SSS (INTERVENE #40!)
        if (tr.flags & 8u) {
            Vec3 sunDirL = norm3(Vec3(-sc.light.sunTo[0], -sc.light.sunTo[1], -sc.light.sunTo[2]));
            Vec3 trSun = traceSunTransmittanceRGB(sc, hit.p + sunDirL * 0.025f, sunDirL, 120.0f);
            if (trSun.y > 0.005f) {
                Vec3 sCol(sc.light.sunCol[0], sc.light.sunCol[1], sc.light.sunCol[2]);
                // Subtle warm yellow-olive backlit leaf SSS (never saturated green!)
                Vec3 sssLeaf = (sc.state == 0) ? Vec3(0.12f, 0.14f, 0.06f) : Vec3(0.10f, 0.115f, 0.05f);
                radiance = radiance + throughput * sCol * trSun * sssLeaf * (sc.light.sunInt * 0.14f * INV_PI);
            }
            radiance = radiance + throughput * albedo * evalDirectNEE(sc, hit.p, hit.n, hit.geomN, rng);
            // Waxy cuticle Fresnel reflection (reflects sky/sun neutrally, naturally desaturating sunlit foliage!)
            float cosIL = fmaxf(0.04f, -dot3(rd, hit.n));
            float fLeaf = 0.04f + 0.36f * powf(1.0f - cosIL, 4.0f);
            float uRnd = randf(rng);
            if (uRnd < fLeaf) {
                Vec3 refl = norm3(rd - hit.n * (2.0f * dot3(rd, hit.n)));
                Vec3 nextD = norm3(refl + sampleCosHemisphere(hit.n, rng) * 0.38f);
                if (dot3(nextD, hit.geomN) <= 0.01f) nextD = sampleCosHemisphere(hit.n, rng);
                throughput = throughput * Vec3(0.88f, 0.90f, 0.88f);
                ro = hit.p + hit.geomN * 0.018f;
                rd = nextD;
            } else if (uRnd < fLeaf + 0.28f) {
                Vec3 transTint = (sc.state == 0) ? Vec3(0.16f, 0.20f, 0.11f) : Vec3(0.13f, 0.16f, 0.09f);
                throughput = throughput * transTint;
                ro = hit.p - hit.geomN * 0.018f;
                rd = sampleCosHemisphere(hit.geomN * -1.0f, rng);
            } else {
                throughput = throughput * albedo;
                ro = hit.p + hit.geomN * 0.018f;
                rd = sampleCosHemisphere(hit.n, rng);
            }
        } else {
            // Direct NEE lighting at hit
            radiance = radiance + throughput * albedo * evalDirectNEE(sc, hit.p, hit.n, hit.geomN, rng);

            // Next bounce: Fresnel-driven glazed ceramic tile reflections + metallic specular vs diffuse cosine hemisphere!
            float cosI = fmaxf(0.02f, -dot3(rd, hit.n));
            float fresnelTile = 0.055f + 0.88f * powf(1.0f - cosI, 4.2f);
            float tileSpecProb = (!mortar && mt.rough < 0.36f) ? clampf(fresnelTile * (1.0f - mt.rough * 1.15f) * 1.35f, 0.04f, 0.78f) : 0.0f;
            float specProb = (mt.metal > 0.4f) ? 0.68f : tileSpecProb;
            if (randf(rng) < specProb) {
                Vec3 refl = norm3(rd - hit.n * (2.0f * dot3(rd, hit.n)));
                Vec3 nextD = norm3(refl + sampleCosHemisphere(hit.n, rng) * (mt.rough * 0.38f));
                if (dot3(nextD, hit.geomN) <= 0.01f) nextD = sampleCosHemisphere(hit.n, rng);
                throughput = throughput * (mt.metal > 0.4f ? albedo : Vec3(0.95f));
                ro = hit.p + hit.geomN * 0.015f;
                rd = nextD;
            } else {
                throughput = throughput * albedo;
                ro = hit.p + hit.geomN * 0.015f;
                rd = sampleCosHemisphere(hit.n, rng);
            }
        }

        // Russian roulette after bounce 2
        if (b >= 2) {
            float pSurv = clampf(fmaxf(throughput.x, fmaxf(throughput.y, throughput.z)), 0.08f, 0.92f);
            if (randf(rng) > pSurv) break;
            throughput = throughput / pSurv;
        }
    }
    return radiance;
}

// =========================================================================
// KERNEL 1: GROUND TRUTH PATH-TRACED CAMERA RENDER (with volumetric scattering!)
// =========================================================================
__global__ void renderGTKernel(
    DeviceScene sc, Vec3 camPos, Vec3 camFwd, Vec3 camRight, Vec3 camUp,
    float tanHalfFov, int W, int H, int spp, Vec3* outHDR
) {
    int px = blockIdx.x * blockDim.x + threadIdx.x;
    int py = blockIdx.y * blockDim.y + threadIdx.y;
    if (px >= W || py >= H) return;
    uint32_t rng = (uint32_t)(py * 1973 + px * 9277 + sc.state * 26699 + 1337) | 1u;
    float aspect = (float)W / (float)H;

    Vec3 acc(0.0f);
    Vec3 sunDir = norm3(Vec3(-sc.light.sunTo[0], -sc.light.sunTo[1], -sc.light.sunTo[2]));
    Vec3 sunCol(sc.light.sunCol[0], sc.light.sunCol[1], sc.light.sunCol[2]);

    for (int s = 0; s < spp; s++) {
        float u = ((px + randf(rng)) / (float)W) * 2.0f - 1.0f;
        float v = 1.0f - ((py + randf(rng)) / (float)H) * 2.0f;
        Vec3 rd = norm3(camFwd + camRight * (u * aspect * tanHalfFov) + camUp * (v * tanHalfFov));

        // Primary hit distance for volumetric bounds
        HitInfo firstHit;
        bool hasHit = traceBVH(sc, camPos, rd, 150.0f, firstHit, false);
        float maxD = hasHit ? fminf(firstHit.t, 38.0f) : 38.0f;

        Vec3 col = tracePath(sc, camPos, rd, 5, rng, true);

        // True BVH-traced volumetric Tyndall single scattering inside the pool hall (portholes + skylight)!
        // Warm-white direct sunlight scattering on humid mist (1986) / dry plaster dust (Ruin), dual-lobe Mie phase!
        float sigma = (sc.state == 0) ? 0.014f : 0.026f;
        float extinction = (sc.state == 0) ? 0.014f : 0.046f;
        float g1 = (sc.state == 0) ? 0.62f : 0.68f;
        float g2 = -0.22f;
        float cosT = dot3(rd, sunDir);
        float pFwd = (1.0f - g1*g1) / (4.0f * PI * powf(fmaxf(0.08f, 1.0f + g1*g1 - 2.0f*g1*cosT), 1.5f));
        float pBck = (1.0f - g2*g2) / (4.0f * PI * powf(fmaxf(0.12f, 1.0f + g2*g2 - 2.0f*g2*cosT), 1.5f));
        float pW = clampf((pFwd * 0.72f + pBck * 0.28f) * 4.5f, 0.35f, 3.2f);
        // 16 stratified volumetric samples per camera sample (x256 spp = 4096 volumetric samples/pixel!)
        const int VSTEPS = 16;
        float stepL = maxD / (float)VSTEPS;
        Vec3 volAcc(0.0f);
        for (int vi = 0; vi < VSTEPS; vi++) {
            float t = (vi + randf(rng)) * stepL;
            Vec3 sp = camPos + rd * t;
            if (sp.x > 0.15f && sp.x < 35.85f && sp.z > 0.15f && sp.z < 19.85f && sp.y > -4.4f && sp.y < 11.6f) {
                // Suspended dust/humidity slightly denser near floor/pool and sunlit apertures
                float dustH = 0.78f + 0.42f * clampf(1.0f - (sp.y + 1.0f) / 12.0f, 0.0f, 1.0f);
                volAcc = volAcc + traceSunTransmittanceRGB(sc, sp, sunDir, 120.0f) * (stepL * dustH * expf(-extinction*t));
            }
        }
        col = col + sunCol * volAcc * (sigma * pW * sc.light.sunInt * 0.16f);

        // Firefly clamp per sample
        float lum = col.x * 0.2126f + col.y * 0.7152f + col.z * 0.0722f;
        if (lum > 18.0f) col = col * (18.0f / lum);
        acc = acc + col;
    }
    outHDR[py * W + px] = acc / (float)spp;
}

// =========================================================================
// KERNEL 2: SEPARATED GI LIGHTMAP BAKER (Skylight vs Multi-Bounce Indirect!)
// =========================================================================
struct TexelGBuf {
    Vec3 pos;
    Vec3 shN;
    Vec3 geomN;
    int valid; // 0=empty, 1=border, 2=interior
};

__global__ void bakeLightmapKernel(
    DeviceScene sc, TexelGBuf* gbuf, int spp, Vec3* outSky, Vec3* outBounce, int* outValid
) {
    int tx = blockIdx.x * blockDim.x + threadIdx.x;
    int ty = blockIdx.y * blockDim.y + threadIdx.y;
    if (tx >= LM_SIZE || ty >= LM_SIZE) return;
    int idx = ty * LM_SIZE + tx;
    TexelGBuf g = gbuf[idx];
    if (g.valid == 0) {
        outSky[idx] = Vec3(0.0f);
        outBounce[idx] = Vec3(0.0f);
        outValid[idx] = 0;
        return;
    }

    uint32_t rng = (uint32_t)(ty * 4099 + tx * 131071 + sc.state * 7919 + 42) | 1u;
    Vec3 skyAcc(0.0f);
    Vec3 bncAcc(0.0f);
    Vec3 p0 = g.pos + g.geomN * 0.010f;
    int validRays = 0;
    int buriedHits = 0;

    for (int s = 0; s < spp; s++) {
        // Cosine-weighted hemisphere ray around shading normal (pdf = cos(theta)/PI -> weight = PI!)
        Vec3 rd = sampleCosHemisphere(g.shN, rng);
        if (dot3(rd, g.geomN) <= 0.005f) continue;
        validRays++;

        // Trace primary hemisphere ray allowing clean glass transmission to see direct sky!
        Vec3 curRo = p0;
        float glassTrans = 1.0f;
        bool hitOpaque = false;
        HitInfo hit;

        for (int gStep = 0; gStep < 4; gStep++) {
            if (!traceBVH(sc, curRo, rd, 150.0f, hit, false)) {
                // Escaped cleanly to physical sky dome -> DIRECT SKYLIGHT!
                skyAcc = skyAcc + evalSky(sc.light, rd) * (glassTrans * PI);
                hitOpaque = false;
                break;
            }
            if (hit.waterHit == 0 && hit.triId >= 0 && (sc.tris[hit.triId].flags & 16u)) {
                glassTrans *= sc.mats[sc.tris[hit.triId].matId].glassT;
                if(sc.tris[hit.triId].flags & 256u)
                    rd=frostLobe(rd,hit.geomN,sc.mats[sc.tris[hit.triId].matId].rough,rng);
                curRo = hit.p + rd * 0.018f;
                if (glassTrans < 0.02f) { hitOpaque = false; break; }
                continue;
            }
            hitOpaque = true;
            break;
        }

        if (hitOpaque) {
            // Detect ONLY texels genuinely buried INSIDE solid masonry (<1.4cm, e.g., embedded bevel end-caps),
            // NEVER erasing real exposed architectural crevices beside columns, ribs, capitals, or plinths (INTERVENE #38)!
            if (hit.waterHit == 0 && hit.triId >= 0 && (sc.tris[hit.triId].flags & 8u) == 0u && hit.t < 0.014f) {
                buriedHits++;
            }
            // Primary hemisphere ray hit interior geometry (or pool water / birch trunk / leaf) -> TRUE MULTI-BOUNCE GI!
            Vec3 incoming = tracePath(sc, curRo, rd, 4, rng, false) * (glassTrans * PI);
            // Clamp extreme fireflies for crisp clean lightmap convergence
            float lum = incoming.x * 0.2126f + incoming.y * 0.7152f + incoming.z * 0.0722f;
            if (lum > 14.0f) incoming = incoming * (14.0f / lum);
            bncAcc = bncAcc + incoming;
        }
    }

    // Add direct Sputnik 2900K chandelier irradiance to 1986 sky/direct-ambient layer (so G-key isolates pure multi-bounce!)
    Vec3 lampIrr(0.0f);
    if (sc.state == 0 && sc.light.lampInt > 0.01f) {
        for (int li = 0; li < sc.numLamps; li++) {
            Vec3 toL = sc.lamps[li] - g.pos;
            float d2 = dot3(toL, toL);
            float d = sqrtf(d2);
            if (d < 0.35f) continue;
            Vec3 ld = toL / d;
            float ndl = dot3(g.shN, ld);
            if (ndl > 0.0f && dot3(g.geomN, ld) > 0.0f) {
                float tr = traceTransmittance(sc, p0, ld, d - 0.35f);
                if (tr > 0.0f) {
                    lampIrr = lampIrr + Vec3(1.0f, 0.84f, 0.64f) * (sc.light.lampInt * 0.055f * ndl * tr / (d2 + 0.5f));
                }
            }
        }
    }

    // Reject ONLY genuinely buried interior-of-solid texels (>86% hitting solid within 1.4cm), preserving true crevice AO!
    float invDen = 1.0f / (float)max(1, validRays);
    Vec3 skyRes = skyAcc * invDen + lampIrr;
    Vec3 bncRes = bncAcc * invDen;
    float totalLum = (skyRes.x + bncRes.x) * 0.2126f + (skyRes.y + bncRes.y) * 0.7152f + (skyRes.z + bncRes.z) * 0.0722f;
    bool isBuried = (validRays > 0 && buriedHits * 100 > validRays * 86) || (totalLum < 0.004f && buriedHits * 100 > validRays * 58);
    if (isBuried) {
        outSky[idx] = Vec3(0.0f);
        outBounce[idx] = Vec3(0.0f);
        outValid[idx] = 0;
        gbuf[idx].valid = 0;
    } else {
        outSky[idx] = skyRes;
        outBounce[idx] = bncRes;
        outValid[idx] = g.valid;
    }
}

// Edge-preserving Bilateral À-Trous denoiser respecting UV2 charts, normals, world proximity AND irradiance contrast!
// Preserves dark architectural occlusion beside columns, capitals, ribs & corners (INTERVENE #38)!
__global__ void denoiseLMKernel(const TexelGBuf* gbuf, const Vec3* src, Vec3* dst, int step) {
    int tx = blockIdx.x * blockDim.x + threadIdx.x;
    int ty = blockIdx.y * blockDim.y + threadIdx.y;
    if (tx >= LM_SIZE || ty >= LM_SIZE) return;
    int idx = ty * LM_SIZE + tx;
    TexelGBuf gc = gbuf[idx];
    if (gc.valid == 0) { dst[idx] = Vec3(0.0f); return; }

    Vec3 cVal = src[idx];
    float cLum = cVal.x * 0.2126f + cVal.y * 0.7152f + cVal.z * 0.0722f;
    float invSigR2 = 1.0f / fmaxf(0.04f, (cLum * 0.34f + 0.14f) * (cLum * 0.34f + 0.14f));

    const float kw[3] = { 1.0f, 0.62f, 0.22f };
    Vec3 sum(0.0f);
    float wSum = 0.0f;

    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            int nx = tx + dx * step, ny = ty + dy * step;
            if (nx < 0 || nx >= LM_SIZE || ny < 0 || ny >= LM_SIZE) continue;
            int nIdx = ny * LM_SIZE + nx;
            TexelGBuf gn = gbuf[nIdx];
            if (gn.valid == 0) continue;
            if (dot3(gc.shN, gn.shN) < 0.92f) continue;
            Vec3 dp = gc.pos - gn.pos;
            float dist2 = dot3(dp, dp);
            // Tight spatial + irradiance bilateral stopping preserves razor-crisp column & rib contact shadows!
            if (dist2 > 0.045f * step) continue;
            if (gc.pos.z < 0.85f && fabsf(gc.pos.z - gn.pos.z) > 0.16f) continue;
            Vec3 nVal = src[nIdx];
            float nLum = nVal.x * 0.2126f + nVal.y * 0.7152f + nVal.z * 0.0722f;
            float dLum = cLum - nLum;
            float wRange = expf(-(dLum * dLum) * invSigR2);
            float w = kw[abs(dx)] * kw[abs(dy)] * expf(-dist2 * 6.0f) * wRange;
            sum = sum + nVal * w;
            wSum += w;
        }
    }
    dst[idx] = (wSum > 1e-6f) ? (sum / wSum) : cVal;
}

// Gutter dilation pass: fills invalid border texels from nearest valid neighbors to prevent dark seams!
__global__ void dilateLMKernel(const int* validIn, const Vec3* colIn, int* validOut, Vec3* colOut) {
    int tx = blockIdx.x * blockDim.x + threadIdx.x;
    int ty = blockIdx.y * blockDim.y + threadIdx.y;
    if (tx >= LM_SIZE || ty >= LM_SIZE) return;
    int idx = ty * LM_SIZE + tx;
    if (validIn[idx] > 0) {
        validOut[idx] = validIn[idx];
        colOut[idx] = colIn[idx];
        return;
    }
    Vec3 sum(0.0f);
    int cnt = 0;
    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            if (dx == 0 && dy == 0) continue;
            int nx = tx + dx, ny = ty + dy;
            if (nx < 0 || nx >= LM_SIZE || ny < 0 || ny >= LM_SIZE) continue;
            int nIdx = ny * LM_SIZE + nx;
            if (validIn[nIdx] > 0) { sum = sum + colIn[nIdx]; cnt++; }
        }
    }
    if (cnt > 0) {
        validOut[idx] = 1;
        colOut[idx] = sum / (float)cnt;
    } else {
        validOut[idx] = 0;
        colOut[idx] = Vec3(0.0f);
    }
}

// Host UV2 Triangle Rasterizer (4x4 stratified subpixel coverage + world-area priority!)
// Guarantees narrow <1px box faces (North columns, South tie-walls) NEVER drop out and tiny 2.4cm
// beveled corner slivers NEVER overwrite major visible architectural face texels!
static void rasterizeUV2(const std::vector<RawTri>& tris, std::vector<TexelGBuf>& gbuf) {
    gbuf.assign(LM_SIZE * LM_SIZE, TexelGBuf{ Vec3(0), Vec3(0,1,0), Vec3(0,1,0), 0 });
    std::vector<float> bestArea(LM_SIZE * LM_SIZE, -1.0f);
    for (const auto& tr : tris) {
        if ((tr.flags & 4u) == 0) continue;
        float u0 = tr.lm0[0] * LM_SIZE, v0 = tr.lm0[1] * LM_SIZE;
        float u1 = tr.lm1[0] * LM_SIZE, v1 = tr.lm1[1] * LM_SIZE;
        float u2 = tr.lm2[0] * LM_SIZE, v2 = tr.lm2[1] * LM_SIZE;
        float area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        if (fabsf(area) < 1e-7f) continue;

        int minX = std::max(0, (int)floorf(std::min({u0, u1, u2})) - 1);
        int maxX = std::min(LM_SIZE - 1, (int)ceilf(std::max({u0, u1, u2})) + 1);
        int minY = std::max(0, (int)floorf(std::min({v0, v1, v2})) - 1);
        int maxY = std::min(LM_SIZE - 1, (int)ceilf(std::max({v0, v1, v2})) + 1);

        Vec3 p0(tr.v0[0], tr.v0[1], tr.v0[2]);
        Vec3 p1(tr.v1[0], tr.v1[1], tr.v1[2]);
        Vec3 p2(tr.v2[0], tr.v2[1], tr.v2[2]);
        Vec3 crossE = cross3(p1 - p0, p2 - p0);
        float worldArea = 0.5f * len3(crossE);
        Vec3 gn = norm3(crossE);
        Vec3 n0(tr.n0[0], tr.n0[1], tr.n0[2]);
        Vec3 n1(tr.n1[0], tr.n1[1], tr.n1[2]);
        Vec3 n2(tr.n2[0], tr.n2[1], tr.n2[2]);

        float invA = 1.0f / area;
        for (int py = minY; py <= maxY; py++) {
            for (int px = minX; px <= maxX; px++) {
                // 4x4 stratified subpixel test so narrow <1px faces never miss pixel centers
                int hits = 0;
                float sw0 = 0.0f, sw1 = 0.0f, sw2 = 0.0f;
                for (int sy = 0; sy < 4; sy++) {
                    float cy = py + (sy + 0.5f) * 0.25f;
                    for (int sx = 0; sx < 4; sx++) {
                        float cx = px + (sx + 0.5f) * 0.25f;
                        float tw0 = ((u1 - cx) * (v2 - cy) - (u2 - cx) * (v1 - cy)) * invA;
                        float tw1 = ((u2 - cx) * (v0 - cy) - (u0 - cx) * (v2 - cy)) * invA;
                        float tw2 = 1.0f - tw0 - tw1;
                        if (tw0 >= -0.002f && tw1 >= -0.002f && tw2 >= -0.002f) {
                            sw0 += clampf(tw0, 0.0f, 1.0f);
                            sw1 += clampf(tw1, 0.0f, 1.0f);
                            sw2 += clampf(tw2, 0.0f, 1.0f);
                            hits++;
                        }
                    }
                }
                bool inside = (hits > 0);
                float w0 = 0.0f, w1 = 0.0f, w2 = 0.0f;
                bool border = false;
                if (inside) {
                    float s = sw0 + sw1 + sw2;
                    w0 = sw0 / s; w1 = sw1 / s; w2 = sw2 / s;
                } else {
                    float cx = px + 0.5f, cy = py + 0.5f;
                    float tw0 = ((u1 - cx) * (v2 - cy) - (u2 - cx) * (v1 - cy)) * invA;
                    float tw1 = ((u2 - cx) * (v0 - cy) - (u0 - cx) * (v2 - cy)) * invA;
                    float tw2 = 1.0f - tw0 - tw1;
                    float cw0 = clampf(tw0, 0.0f, 1.0f), cw1 = clampf(tw1, 0.0f, 1.0f), cw2 = clampf(tw2, 0.0f, 1.0f);
                    float s = cw0 + cw1 + cw2;
                    if (s > 1e-6f) {
                        cw0 /= s; cw1 /= s; cw2 /= s;
                        float nu = cw0 * u0 + cw1 * u1 + cw2 * u2;
                        float nv = cw0 * v0 + cw1 * v1 + cw2 * v2;
                        if ((nu - cx)*(nu - cx) + (nv - cy)*(nv - cy) < 0.90f) {
                            border = true;
                            w0 = cw0; w1 = cw1; w2 = cw2;
                        }
                    }
                }
                if (!inside && !border) continue;
                int idx = py * LM_SIZE + px;
                int newValid = inside ? 2 : 1;
                // Prefer interior coverage over border, and larger visible face over tiny beveled corner sliver!
                bool take = (gbuf[idx].valid == 0)
                         || (newValid > gbuf[idx].valid)
                         || (newValid == gbuf[idx].valid && worldArea > bestArea[idx]);
                if (take) {
                    gbuf[idx].pos = p0 * w0 + p1 * w1 + p2 * w2;
                    gbuf[idx].shN = norm3(n0 * w0 + n1 * w1 + n2 * w2);
                    gbuf[idx].geomN = gn;
                    gbuf[idx].valid = newValid;
                    bestArea[idx] = worldArea;
                }
            }
        }
    }
}

static void saveBinaryFloatRGB(const char* path, const std::vector<Vec3>& img, int w, int h) {
    FILE* f = fopen(path, "wb");
    uint32_t hdr[2] = {(uint32_t)w, (uint32_t)h};
    fwrite(hdr, 4, 2, f);
    std::vector<float> flat(w * h * 3);
    for (int i = 0; i < w * h; i++) {
        flat[i*3] = img[i].x; flat[i*3+1] = img[i].y; flat[i*3+2] = img[i].z;
    }
    fwrite(flat.data(), 4, flat.size(), f);
    fclose(f);
}

int main(int argc, char** argv) {
    FILE* f = fopen("scene.bin", "rb");
    if (!f) { fprintf(stderr, "Missing scene.bin\n"); return 1; }
    uint32_t numTris = 0, numMats = 0, numLamps = 0;
    fread(&numTris, 4, 1, f);
    fread(&numMats, 4, 1, f);
    fread(&numLamps, 4, 1, f);
    float camData[7];
    fread(camData, 4, 7, f);
    RawLight lights[2];
    fread(&lights[0], sizeof(RawLight), 1, f);
    fread(&lights[1], sizeof(RawLight), 1, f);
    std::vector<Vec3> lamps(numLamps);
    for (uint32_t i = 0; i < numLamps; i++) {
        float p[3]; fread(p, 4, 3, f); lamps[i] = Vec3(p[0], p[1], p[2]);
    }
    std::vector<RawMat> mats(numMats);
    fread(mats.data(), sizeof(RawMat), numMats, f);
    std::vector<RawTri> allTris(numTris);
    fread(allTris.data(), sizeof(RawTri), numTris, f);
    fclose(f);

    std::vector<uint8_t> leafAlpha(256 * 256, 255);
    if (FILE* fl = fopen("birch_leaf_alpha_256.bin", "rb")) { fread(leafAlpha.data(), 1, 256*256, fl); fclose(fl); }
    std::vector<uint8_t> mosaicRGB(256 * 144 * 3, 128);
    if (FILE* fm = fopen("cosmic_mosaic_256x144.rgb", "rb")) { fread(mosaicRGB.data(), 1, 256*144*3, fm); fclose(fm); }

    printf("Loaded scene.bin: %u tris, %u mats, %u lamps\n", numTris, numMats, numLamps);

    // Upload shared GPU buffers
    RawMat* dMats; cudaMalloc(&dMats, numMats * sizeof(RawMat));
    cudaMemcpy(dMats, mats.data(), numMats * sizeof(RawMat), cudaMemcpyHostToDevice);
    Vec3* dLamps; cudaMalloc(&dLamps, numLamps * sizeof(Vec3));
    cudaMemcpy(dLamps, lamps.data(), numLamps * sizeof(Vec3), cudaMemcpyHostToDevice);
    uint8_t* dLeaf; cudaMalloc(&dLeaf, 256 * 256);
    cudaMemcpy(dLeaf, leafAlpha.data(), 256 * 256, cudaMemcpyHostToDevice);
    uint8_t* dMosaic; cudaMalloc(&dMosaic, 256 * 144 * 3);
    cudaMemcpy(dMosaic, mosaicRGB.data(), 256 * 144 * 3, cudaMemcpyHostToDevice);

    // Rasterize shared UV2 atlas G-buffer (same static architecture for both states!)
    std::vector<TexelGBuf> hGbuf;
    rasterizeUV2(allTris, hGbuf);
    int validTexels = 0;
    for (auto& g : hGbuf) if (g.valid > 0) validTexels++;
    printf("UV2 Rasterized: %d valid texels (%.1f%% of 1024x1024)\n", validTexels, 100.0f * validTexels / (LM_SIZE * LM_SIZE));

    TexelGBuf* dGbuf; cudaMalloc(&dGbuf, LM_SIZE * LM_SIZE * sizeof(TexelGBuf));
    TexelGBuf* dGbufState; cudaMalloc(&dGbufState, LM_SIZE * LM_SIZE * sizeof(TexelGBuf));
    cudaMemcpy(dGbuf, hGbuf.data(), LM_SIZE * LM_SIZE * sizeof(TexelGBuf), cudaMemcpyHostToDevice);

    // Afterlight GI magnitude (INTERVENE #39): 768 spp / 5 bounces separated Sky + Bounce lightmaps!
    // Multi-camera RTX 5090 Truth (INTERVENE #40): Cam A (1280x720 256spp) + Cam B & Cam C (960x540 160spp)!
    const int GT_W = 1280, GT_H = 720, GT_SPP = 256, LM_SPP = 768;
    const int SUB_W = 960, SUB_H = 540, SUB_SPP = 160;
    Vec3* dGT; cudaMalloc(&dGT, GT_W * GT_H * sizeof(Vec3));
    Vec3* dSky; cudaMalloc(&dSky, LM_SIZE * LM_SIZE * sizeof(Vec3));
    Vec3* dBnc; cudaMalloc(&dBnc, LM_SIZE * LM_SIZE * sizeof(Vec3));
    Vec3* dTmp; cudaMalloc(&dTmp, LM_SIZE * LM_SIZE * sizeof(Vec3));
    int *dValA, *dValB, *dValBaked;
    cudaMalloc(&dValA, LM_SIZE * LM_SIZE * sizeof(int));
    cudaMalloc(&dValB, LM_SIZE * LM_SIZE * sizeof(int));
    cudaMalloc(&dValBaked, LM_SIZE * LM_SIZE * sizeof(int));
    std::vector<int> hValInit(LM_SIZE * LM_SIZE);
    for (int i = 0; i < LM_SIZE * LM_SIZE; i++) hValInit[i] = hGbuf[i].valid;

    // 3 synced cameras matching SPEC.cameras (A = hero SW deck, B = NW across pool, C = NE diving tower back toward portholes!)
    struct CamSpec { const char* suffix; Vec3 pos; Vec3 look; float fov; int w; int h; int spp; int era; };
    CamSpec gtCams[] = {
        { "",   Vec3(camData[0], camData[1], camData[2]), Vec3(camData[3], camData[4], camData[5]), camData[6], GT_W,  GT_H,  GT_SPP  },
        { "_B", Vec3(2.2f, 1.85f, 3.1f),                  Vec3(26.0f, 3.3f, 14.5f),                 52.0f,      SUB_W, SUB_H, SUB_SPP },
        { "_C", Vec3(32.8f, 1.95f, 5.8f),                 Vec3(5.0f, 3.7f, 12.2f),                  54.0f,      SUB_W, SUB_H, SUB_SPP },
#if __has_include("views.inc")
#include "views.inc"
#endif
    };

    cudaEvent_t ev0, ev1;
    cudaEventCreate(&ev0);
    cudaEventCreate(&ev1);
    float gtTimes[2][3] = {};
    float lmTimes[2] = {};

    // A single study must not emit lightmaps from an earlier era.
    int requestedEra = -1;
    if (argc == 2) {
        for (int i = 3; i < sizeof(gtCams)/sizeof(CamSpec); ++i)
            if (strcmp(argv[1], gtCams[i].suffix) == 0) requestedEra = gtCams[i].era;
        if (requestedEra < 0) return 2;
    }
    const char* stateNames[2] = { "inuse", "ruin" };
    for (int st = 0; st < 2; st++) {
        if (requestedEra >= 0 && requestedEra != st) continue;
        uint32_t mask = (st == 0) ? 1u : 2u;
        std::vector<RawTri> stTris;
        stTris.reserve(numTris);
        for (const auto& t : allTris) if (t.flags & mask) stTris.push_back(t);

        CPUBuilder builder(stTris);
        // Reorder triangles in BVH leaf order for coalesced GPU memory reads!
        std::vector<RawTri> orderedTris(stTris.size());
        for (size_t i = 0; i < stTris.size(); i++) orderedTris[i] = stTris[builder.triIdx[i]];
        printf("[%s] Built BVH: %zu tris, %zu nodes\n", stateNames[st], orderedTris.size(), builder.nodes.size());

        BVHNode* dNodes; cudaMalloc(&dNodes, builder.nodes.size() * sizeof(BVHNode));
        cudaMemcpy(dNodes, builder.nodes.data(), builder.nodes.size() * sizeof(BVHNode), cudaMemcpyHostToDevice);
        RawTri* dTris; cudaMalloc(&dTris, orderedTris.size() * sizeof(RawTri));
        cudaMemcpy(dTris, orderedTris.data(), orderedTris.size() * sizeof(RawTri), cudaMemcpyHostToDevice);

        DeviceScene dsc{ dNodes, dTris, dMats, dLamps, (int)numLamps, dLeaf, dMosaic, lights[st], st };

        // 1. Render Multi-Camera Ground Truth Path-Traced Reference Images (Cameras A, B, C!)
        dim3 blk(16, 16);
        char fn[128];
        for (int ci = 0; ci < sizeof(gtCams)/sizeof(CamSpec); ci++) {
            const CamSpec& cs = gtCams[ci];
            if (ci >= 3 && cs.era != st) continue;
            // Optional study-only render for a changed camera on a fixed scene.
            if (argc == 2 && (ci < 3 || strcmp(argv[1],cs.suffix)!=0)) continue;
            float thf = tanf(cs.fov * 0.5f * PI / 180.0f);
            Vec3 cFwd = norm3(cs.look - cs.pos);
            Vec3 cRight = norm3(cross3(cFwd, Vec3(0,1,0)));
            Vec3 cUp = cross3(cRight, cFwd);
            dim3 grdGT((cs.w + 15) / 16, (cs.h + 15) / 16);
            cudaEventRecord(ev0);
            renderGTKernel<<<grdGT, blk>>>(dsc, cs.pos, cFwd, cRight, cUp, thf, cs.w, cs.h, cs.spp, dGT);
            cudaEventRecord(ev1);
            cudaEventSynchronize(ev1);
            float ms = 0.0f; cudaEventElapsedTime(&ms, ev0, ev1);
            if (ci < 3) gtTimes[st][ci] = ms * 0.001f;
            std::vector<Vec3> hGT(cs.w * cs.h);
            cudaMemcpy(hGT.data(), dGT, cs.w * cs.h * sizeof(Vec3), cudaMemcpyDeviceToHost);
            snprintf(fn, sizeof(fn), "out/gt_%s%s.hdrbin", stateNames[st], cs.suffix);
            saveBinaryFloatRGB(fn, hGT, cs.w, cs.h);
            if (argc==2) return 0;
        }
        printf("[%s] Multi-camera Ground Truth PT (A=%.2fs, B=%.2fs, C=%.2fs) done!\n",
               stateNames[st], gtTimes[st][0], gtTimes[st][1], gtTimes[st][2]);

        // 2. Bake Separated Skylight & Multi-Bounce GI Lightmaps (1024x1024, 768 spp, 5 bounces!)
        cudaMemcpy(dGbufState, dGbuf, LM_SIZE * LM_SIZE * sizeof(TexelGBuf), cudaMemcpyDeviceToDevice);
        dim3 grdLM((LM_SIZE + 15) / 16, (LM_SIZE + 15) / 16);
        cudaEventRecord(ev0);
        bakeLightmapKernel<<<grdLM, blk>>>(dsc, dGbufState, LM_SPP, dSky, dBnc, dValBaked);
        cudaEventRecord(ev1);
        cudaEventSynchronize(ev1);
        float lmMs = 0.0f; cudaEventElapsedTime(&lmMs, ev0, ev1);
        lmTimes[st] = lmMs * 0.001f;
        printf("[%s] 768spp 5-bounce GI bake kernel: %.2fs\n", stateNames[st], lmTimes[st]);

        // Edge-preserving À-Trous denoise (3 passes: step 1, 2, 4) + 14-pass gutter/buried-seam dilation!
        auto postProcessLM = [&](Vec3* dMap, const char* tag) {
            denoiseLMKernel<<<grdLM, blk>>>(dGbufState, dMap, dTmp, 1);
            denoiseLMKernel<<<grdLM, blk>>>(dGbufState, dTmp, dMap, 2);
            denoiseLMKernel<<<grdLM, blk>>>(dGbufState, dMap, dTmp, 4);
            cudaMemcpy(dMap, dTmp, LM_SIZE * LM_SIZE * sizeof(Vec3), cudaMemcpyDeviceToDevice);
            cudaMemcpy(dValA, dValBaked, LM_SIZE * LM_SIZE * sizeof(int), cudaMemcpyDeviceToDevice);
            for (int p = 0; p < 14; p++) {
                dilateLMKernel<<<grdLM, blk>>>(dValA, dMap, dValB, dTmp);
                std::swap(dValA, dValB);
                std::swap(dMap, dTmp);
            }
            cudaDeviceSynchronize();
            std::vector<Vec3> hOut(LM_SIZE * LM_SIZE);
            cudaMemcpy(hOut.data(), dMap, LM_SIZE * LM_SIZE * sizeof(Vec3), cudaMemcpyDeviceToHost);
            snprintf(fn, sizeof(fn), "out/%s_%s.hdrbin", stateNames[st], tag);
            saveBinaryFloatRGB(fn, hOut, LM_SIZE, LM_SIZE);
        };
        postProcessLM(dSky, "sky");
        postProcessLM(dBnc, "bounce");
        printf("[%s] Separated GI lightmaps (sky + bounce) baked & denoised!\n", stateNames[st]);

        cudaFree(dNodes);
        cudaFree(dTris);
    }

    if (FILE* tf = fopen("out/timing.json", "w")) {
        fprintf(tf,
            "{\n"
            "  \"lm_spp\": %d, \"lm_bounces\": 5, \"lm_res\": %d,\n"
            "  \"gt_A_res\": \"%dx%d\", \"gt_A_spp\": %d,\n"
            "  \"gt_BC_res\": \"%dx%d\", \"gt_BC_spp\": %d,\n"
            "  \"inuse\": {\"gt_A_s\": %.3f, \"gt_B_s\": %.3f, \"gt_C_s\": %.3f, \"lm_bake_s\": %.3f},\n"
            "  \"ruin\":  {\"gt_A_s\": %.3f, \"gt_B_s\": %.3f, \"gt_C_s\": %.3f, \"lm_bake_s\": %.3f}\n"
            "}\n",
            LM_SPP, LM_SIZE, GT_W, GT_H, GT_SPP, SUB_W, SUB_H, SUB_SPP,
            gtTimes[0][0], gtTimes[0][1], gtTimes[0][2], lmTimes[0],
            gtTimes[1][0], gtTimes[1][1], gtTimes[1][2], lmTimes[1]);
        fclose(tf);
    }
    printf("ALL RTX 5090 CUDA PATH-TRACING & GI BAKING COMPLETE!\n");
    return 0;
}
