// Azure Pool v3 — Physically-Based Gloss-Free Materials + Causal World-Space Traces + Separated GI
// Follows Afterlight method & LOGIC-CHECK.md:
//   - Zero highlights baked into albedo textures; all gloss comes from physically varied shader roughness.
//   - World-space 3-layer rotated noise (zero tiled stain repetition).
//   - Safe sstep() everywhere (zero undefined reversed-edge smoothstep on D3D11/ANGLE!).
//   - Separated RTX 5090 Baked Skylight + Multi-Bounce GI lightmaps (G key toggles Bounce cleanly!).

import { SPEC, normalize3 } from './spec.js';
import { MOSAIC_URI, BIRCH_BARK_URI, BIRCH_LEAF_URI } from './embedded_assets.js';
import { BAKED_GI } from './baked_gi.js';
import { VOL_TEXTURES } from './baked_textures.js';
import { POOL_WAVE_GLSL, DRAINAGE_TOPOGRAPHY_GLSL } from './water_fields.js';

export const SHARED_UNIFORMS = {
  uTime: { value: 12.0 },
  uRuin: { value: 0.0 },
  uVariant: { value: SPEC.variant === 'A' ? 0.0 : 1.0 },
  uBounceOn: { value: 1.0 },
  uCausticsOn: { value: 1.0 },
  uHasBakedGI: { value: 0.0 },
  uSunToInUse: { value: null },
  uSunToRuin: { value: null },
  uInUseSkyMap: { value: null },
  uInUseBounceMap: { value: null },
  uRuinSkyMap: { value: null },
  uRuinBounceMap: { value: null },
  uGIScales: { value: null },
  uDeckReflMap: { value: null },
  uDeckReflOn: { value: 0.0 },
  // RTX 5090 CUDA Volumetric 3D-Baked PBR Texture Sets (INTERVENE.md #17 & #17b)
  uWallPeelAlb: { value: null },
  uWallPeelNrm: { value: null },
  uWallPeelRma: { value: null },
  uFloorGrimeAlb: { value: null },
  uFloorGrimeNrm: { value: null },
  uFloorGrimeRma: { value: null },
  uDebrisAlb: { value: null },
  uDebrisNrm: { value: null },
  uDebrisRma: { value: null },
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function hash2(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function valueNoise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x-ix, fy = y-iy;
  fx=fx*fx*(3-2*fx); fy=fy*fy*(3-2*fy);
  return (hash2(ix,iy)*(1-fx)+hash2(ix+1,iy)*fx)*(1-fy)
    +(hash2(ix,iy+1)*(1-fx)+hash2(ix+1,iy+1)*fx)*fy;
}

// Gloss-free glazed-ceramic tile albedo + physical roughnessMap (low per-tile glaze vs rough matte grout)
// + hand-laid per-tile micro-tilt & recessed grout bevel normalMap (INTERVENE.md #13!)
function makeTileTextures(THREE, opts) {
  const {
    size = 512, tiles = 8, baseRGB, varRGB, groutRGB, speckle = 4,
    tileRough = 0.14, roughVar = 0.08, groutRough = 0.93, tiltAmp = 0.055,
  } = opts;
  const cAlb = makeCanvas(size, size);
  const ctxA = cAlb.getContext('2d');
  const cRough = makeCanvas(size, size);
  const ctxR = cRough.getContext('2d');
  const cNorm = makeCanvas(size, size);
  const ctxN = cNorm.getContext('2d');

  // Initialize recessed matte mortar grout
  ctxA.fillStyle = `rgb(${groutRGB[0]},${groutRGB[1]},${groutRGB[2]})`;
  ctxA.fillRect(0, 0, size, size);
  const grByte = Math.round(groutRough * 255);
  ctxR.fillStyle = `rgb(${grByte},${grByte},${grByte})`;
  ctxR.fillRect(0, 0, size, size);

  const imgN = ctxN.createImageData(size, size);
  const dN = imgN.data;
  const step = size / tiles;
  const gap = Math.max(2.0, step * 0.048);
  const bevel = Math.max(2.0, step * 0.055);

  // Precompute per-tile random hand-laid tilt & glaze roughness variation
  const tileTiltX = new Float32Array(tiles * tiles);
  const tileTiltY = new Float32Array(tiles * tiles);
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const h = hash2(tx * 13.7 + 1.1, ty * 29.3 + 4.7);
      const h2 = hash2(tx * 41.1 + 3.2, ty * 17.9 + 8.3);
      const h3 = hash2(tx * 73.9 + 5.6, ty * 53.1 + 2.1);
      const h4 = hash2(tx * 19.3 + 9.4, ty * 61.7 + 6.8);

      // Gloss-free diffuse albedo
      const r = Math.min(255, Math.max(0, Math.round(baseRGB[0] + (h - 0.5) * varRGB[0])));
      const g = Math.min(255, Math.max(0, Math.round(baseRGB[1] + (h - 0.5) * varRGB[1])));
      const b = Math.min(255, Math.max(0, Math.round(baseRGB[2] + (h2 - 0.5) * varRGB[2])));
      ctxA.fillStyle = `rgb(${r},${g},${b})`;
      const x0 = tx * step + gap * 0.5;
      const y0 = ty * step + gap * 0.5;
      const w = step - gap;
      ctxA.fillRect(x0, y0, w, w);

      // Per-tile low glazed ceramic roughness (0.09..0.28)
      const rv = Math.min(0.85, Math.max(0.06, tileRough + (h3 - 0.5) * roughVar));
      const rByte = Math.round(rv * 255);
      ctxR.fillStyle = `rgb(${rByte},${rByte},${rByte})`;
      ctxR.fillRect(x0 + 0.5, y0 + 0.5, w - 1.0, w - 1.0);

      // Hand-laid tile micro-tilt (+/- ~1.5 deg) so window streaks facet authentically across tiles!
      tileTiltX[ty * tiles + tx] = (h3 - 0.5) * 2.0 * tiltAmp;
      tileTiltY[ty * tiles + tx] = (h4 - 0.5) * 2.0 * tiltAmp;
    }
  }

  // Generate crisp tangent-space normal map: recessed grout joint + beveled ceramic lip + subtle per-tile tilt & kiln wave
  const halfGap = gap * 0.5;
  for (let py = 0; py < size; py++) {
    const ty = Math.min(tiles - 1, Math.floor(py / step));
    const ly = py - ty * step;
    for (let px = 0; px < size; px++) {
      const tx = Math.min(tiles - 1, Math.floor(px / step));
      const lx = px - tx * step;
      const idx = (py * size + px) * 4;

      const dLeft = lx - halfGap;
      const dRight = (step - halfGap) - lx;
      const dTop = ly - halfGap;
      const dBot = (step - halfGap) - ly;
      const inTile = (dLeft > 0 && dRight > 0 && dTop > 0 && dBot > 0);

      let nx = 0.0, ny = 0.0, nz = 1.0;
      if (inTile) {
        const ti = ty * tiles + tx;
        // Subtle kiln-glaze wave + per-tile hand-laid setting tilt
        nx = tileTiltX[ti] + Math.sin((lx / step) * Math.PI * 2.0 + ti) * 0.018;
        ny = tileTiltY[ti] + Math.cos((ly / step) * Math.PI * 2.0 - ti * 1.7) * 0.018;
        // Crisp rounded ceramic bevel sloping into recessed grout joint
        if (dLeft < bevel)  nx -= (1.0 - dLeft / bevel) * 0.42;
        if (dRight < bevel) nx += (1.0 - dRight / bevel) * 0.42;
        if (dTop < bevel)   ny -= (1.0 - dTop / bevel) * 0.42;
        if (dBot < bevel)   ny += (1.0 - dBot / bevel) * 0.42;
      } else {
        // Rough mortar grout grain
        const gn = (hash2(px * 0.9, py * 0.9) - 0.5) * 0.16;
        nx = gn;
        ny = (hash2(px * 1.3 + 7.1, py * 1.3) - 0.5) * 0.16;
      }
      const nl = Math.hypot(nx, ny, nz) || 1.0;
      dN[idx]     = Math.round((nx / nl * 0.5 + 0.5) * 255);
      dN[idx + 1] = Math.round((-ny / nl * 0.5 + 0.5) * 255);
      dN[idx + 2] = Math.round((nz / nl * 0.5 + 0.5) * 255);
      dN[idx + 3] = 255;
    }
  }
  ctxN.putImageData(imgN, 0, 0);

  // Within-tile mineral/kiln variation has a broad field and a fine grain field.
  // It is diffuse pigmentation only; the matching roughness varies independently of lighting.
  const img = ctxA.getImageData(0, 0, size, size);
  const roughImg = ctxR.getImageData(0, 0, size, size);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    const i = (py*size+px)*4, tx=Math.floor(px/step), ty=Math.floor(py/step);
    const lx=px%step, ly=py%step;
    const ceramic=lx>halfGap && lx<step-halfGap && ly>halfGap && ly<step-halfGap;
    const kiln=valueNoise2(px*0.055+tx*9.1,py*0.055+ty*7.3)-0.5;
    const micro=hash2(px+1.7,py+9.3)-0.5;
    const pigment=kiln*(ceramic?7.0:3.0)+micro*speckle*0.60;
    const glaze=kiln*8.0+micro*(ceramic?4.0:9.0);
    for(let ch=0;ch<3;ch++) {
      img.data[i+ch]=Math.max(0,Math.min(255,img.data[i+ch]+pigment));
      roughImg.data[i+ch]=Math.max(15,Math.min(250,roughImg.data[i+ch]+glaze));
    }
  }
  ctxA.putImageData(img,0,0); ctxR.putImageData(roughImg,0,0);

  const map = new THREE.CanvasTexture(cAlb);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(cRough);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 8;

  const normalMap = new THREE.CanvasTexture(cNorm);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.anisotropy = 8;

  return { map, roughnessMap, normalMap };
}

// 25x25mm glazed mosaic pool floor with 6 dark-cobalt Olympic lane lines + per-tile roughnessMap & grout recess!
function makePoolFloorTexture(THREE) {
  const w = 1024, h = 512;
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d');
  const cr = makeCanvas(w, h);
  const ctxR = cr.getContext('2d');
  const cb = makeCanvas(w, h);
  const ctxB = cb.getContext('2d');

  ctx.fillStyle = '#8db8be';
  ctx.fillRect(0, 0, w, h);
  ctxR.fillStyle = 'rgb(236,236,236)'; // rough recessed mosaic grout
  ctxR.fillRect(0, 0, w, h);
  ctxB.fillStyle = '#484848';
  ctxB.fillRect(0, 0, w, h);

  const nx = 160, ny = 80;
  const dx = w / nx, dy = h / ny;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const rnd = hash2(ix * 7.3, iy * 13.1);
      const rnd2 = hash2(ix * 31.7 + 2.1, iy * 19.3 + 5.4);
      const r = Math.round(166 + (rnd - 0.5) * 22);
      const g = Math.round(212 + (rnd - 0.5) * 20);
      const b = Math.round(218 + (rnd - 0.5) * 18);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(ix * dx + 0.6, iy * dy + 0.6, dx - 1.2, dy - 1.2);
      const rv = Math.round((0.12 + rnd2 * 0.14) * 255);
      ctxR.fillStyle = `rgb(${rv},${rv},${rv})`;
      ctxR.fillRect(ix * dx + 0.7, iy * dy + 0.7, dx - 1.4, dy - 1.4);
      const bv = Math.round(212 + (rnd - 0.5) * 26);
      ctxB.fillStyle = `rgb(${bv},${bv},${bv})`;
      ctxB.fillRect(ix * dx + 0.6, iy * dy + 0.6, dx - 1.2, dy - 1.2);
    }
  }

  ctx.fillStyle = '#123e56';
  const xStart = w * (2.0 / 25.0);
  const xEnd = w * (23.0 / 25.0);
  const lineH = h * (0.24 / 12.5);
  const tBarH = h * (1.00 / 12.5);
  const tBarW = w * (0.24 / 25.0);
  for (let lane = 0; lane < 6; lane++) {
    const cy = h * ((lane + 0.5) / 6.0);
    ctx.fillRect(xStart, cy - lineH * 0.5, xEnd - xStart, lineH);
    ctx.fillRect(xStart - tBarW * 0.5, cy - tBarH * 0.5, tBarW, tBarH);
    ctx.fillRect(xEnd - tBarW * 0.5, cy - tBarH * 0.5, tBarW, tBarH);
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const roughnessMap = new THREE.CanvasTexture(cr);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.anisotropy = 8;
  const bumpMap = new THREE.CanvasTexture(cb);
  bumpMap.anisotropy = 4;
  return { map, roughnessMap, bumpMap };
}

function makePlasterTextures(THREE, baseRGB, grain = 10) {
  const size = 512;
  const cA = makeCanvas(size, size);
  const ctxA = cA.getContext('2d');
  const cB = makeCanvas(size, size);
  const ctxB = cB.getContext('2d');

  ctxA.fillStyle = `rgb(${baseRGB[0]},${baseRGB[1]},${baseRGB[2]})`;
  ctxA.fillRect(0, 0, size, size);
  ctxB.fillStyle = 'rgb(140,140,140)';
  ctxB.fillRect(0, 0, size, size);

  const imgA = ctxA.getImageData(0, 0, size, size);
  const imgB = ctxB.getImageData(0, 0, size, size);
  const dA = imgA.data, dB = imgB.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const wave = Math.sin(u * 2 + Math.cos(v * 3)) * 0.35 + Math.cos(v * 5 - Math.sin(u * 4)) * 0.25;
      const fine = (hash2(x * 0.73, y * 0.73) - 0.5) * 1.1;
      const delta = (wave * 0.5 + fine) * grain;
      const idx = (y * size + x) * 4;
      dA[idx]     = Math.min(255, Math.max(0, baseRGB[0] + delta));
      dA[idx + 1] = Math.min(255, Math.max(0, baseRGB[1] + delta));
      dA[idx + 2] = Math.min(255, Math.max(0, baseRGB[2] + delta * 0.92));
      const bv = Math.min(255, Math.max(0, 140 + delta * 3.8));
      dB[idx] = dB[idx + 1] = dB[idx + 2] = bv;
    }
  }
  ctxA.putImageData(imgA, 0, 0);
  ctxB.putImageData(imgB, 0, 0);

  const map = new THREE.CanvasTexture(cA);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(cB);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.anisotropy = 4;
  return { map, bumpMap };
}

function makeBlockNumbersTexture(THREE) {
  const c = makeCanvas(768, 128);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#d6dfdb';
  ctx.fillRect(0, 0, 768, 128);
  ctx.strokeStyle = '#5c7c80';
  ctx.lineWidth = 4;
  ctx.fillStyle = '#183238';
  ctx.font = 'bold 84px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 6; i++) {
    ctx.strokeRect(i * 128 + 8, 8, 112, 112);
    ctx.fillText(String(i + 1), i * 128 + 64, 68);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeGutterTexture(THREE) {
  const c = makeCanvas(128, 128);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#b4c7c2';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#25373a';
  for (let i = 8; i < 128; i += 16) ctx.fillRect(i, 10, 6, 108);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Texture lane iter16: one corrosion field drives enamel loss, relief and roughness.
// No painted highlights/outlines: the normal/bump and BRDF supply the edge response.
function makeBlockNumbersRuinTexture(THREE) {
  const tile = 192, w = tile * 6, h = tile;
  const albedo = makeCanvas(w, h), height = makeCanvas(w, h), rough = makeCanvas(w, h);
  const ac = albedo.getContext('2d'), hc = height.getContext('2d'), rc = rough.getContext('2d');
  const ghost = makeCanvas(w, h), gc = ghost.getContext('2d');
  gc.font = `bold ${tile * 0.625}px Arial, sans-serif`;
  gc.textAlign = 'center'; gc.textBaseline = 'middle'; gc.fillStyle = 'white';
  for (let lane = 0; lane < 6; lane++) gc.fillText(String(lane + 1), (lane + 0.5) * tile, h * 0.53);
  const glyph = gc.getImageData(0, 0, w, h).data;
  const ai = ac.createImageData(w, h), hi = hc.createImageData(w, h), ri = rc.createImageData(w, h);
  const smooth = (lo, up, x) => { const t = Math.max(0, Math.min(1, (x-lo)/(up-lo))); return t*t*(3-2*t); };
  const noise = (x, y, seed) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = smooth(0,1,x-ix), fy = smooth(0,1,y-iy);
    const v = (dx,dy) => hash2(ix+dx+seed*13.71, iy+dy+seed*7.13);
    return (v(0,0)*(1-fx)+v(1,0)*fx)*(1-fy)+(v(0,1)*(1-fx)+v(1,1)*fx)*fy;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const lane = Math.floor(x/tile), u = (x%tile)/tile, v = y/tile, k = (y*w+x)*4;
    // Distinct per-lane corrosion angle, moisture drift & flake severity so adjacent foreground blocks NEVER repeat!
    const ang = lane * 1.13 + 0.4;
    const ru = (u - 0.5) * Math.cos(ang) - (v - 0.5) * Math.sin(ang) + 0.5;
    const rv = (u - 0.5) * Math.sin(ang) + (v - 0.5) * Math.cos(ang) + 0.5;
    const macro = noise(ru * (3.4 + (lane % 3) * 0.9), rv * (3.9 + ((lane + 1) % 3) * 0.8), lane * 3 + 1);
    const grain = noise(u*43,v*43,lane+7);
    const detail = noise(ru*16,rv*18,lane*2+3);
    const edge = Math.min(u,1-u,v,1-v);
    // Moisture enters from exposed cut edges and four fasteners, then migrates beneath the enamel.
    let boltFlow = 0;
    for (const bx of [0.09,0.91]) for (const by of [0.08,0.92]) {
      const dy = v-by, dx = u-bx-(noise(v*6,1,lane)-0.5)*0.012;
      if (dy > 0) boltFlow = Math.max(boltFlow, Math.exp(-dx*dx/(0.0018+dy*0.003))*Math.exp(-dy*3.2));
    }
    const laneBias = [-0.10, 0.14, -0.05, 0.09, -0.14, 0.04][lane] || 0;
    const diagGrad = (lane % 2 === 0 ? u : (1 - u)) * 0.14 + v * 0.12 - 0.13;
    const attack = macro*0.66+detail*0.30+(1-smooth(0.0,0.12,edge))*0.30+boltFlow*0.34+laneBias+diagGrad;
    const enamel = 1-smooth(0.41,0.47,attack);
    const primer = 1-smooth(0.51,0.57,attack);
    // Pigment survives only as disconnected weak fragments; never draw a complete faded digit.
    const ink = glyph[k+3]/255 * enamel * smooth(0.72,0.84,detail) * 0.10;
    const oxide = [87+grain*23,66+grain*19,45+grain*15];
    const undercoat = [137+grain*18,134+grain*17,119+grain*16];
    const paint = [161+grain*14,164+grain*13,152+grain*12];
    for (let c = 0; c < 3; c++) {
      const substrate = oxide[c]*(1-primer)+undercoat[c]*primer;
      ai.data[k+c] = (substrate*(1-enamel)+paint[c]*enamel)*(1-ink)*(1-boltFlow*0.13);
      hi.data[k+c] = 55+primer*48+enamel*92+grain*9;
      ri.data[k+c] = 235-enamel*81+grain*11;
    }
    ai.data[k+3]=hi.data[k+3]=ri.data[k+3]=255;
  }
  ac.putImageData(ai,0,0); hc.putImageData(hi,0,0); rc.putImageData(ri,0,0);
  const make = (canvas, srgb) => {
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.anisotropy = 8;
    return texture;
  };
  return { map: make(albedo,true), bumpMap: make(height,false), roughnessMap: make(rough,false) };
}

let pendingEmbeddedTextures = 0;
export function getPendingTextures() {
  return pendingEmbeddedTextures;
}

function loadEmbeddedTexture(THREE, uri, opts = {}) {
  const tex = new THREE.Texture();
  tex.colorSpace = opts.linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.wrapS = opts.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = opts.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.flipY = opts.flipY !== undefined ? opts.flipY : true;
  tex.anisotropy = opts.anisotropy || 8;
  pendingEmbeddedTextures++;
  const img = new Image();
  img.onload = () => {
    tex.image = img;
    tex.needsUpdate = true;
    pendingEmbeddedTextures = Math.max(0, pendingEmbeddedTextures - 1);
  };
  img.onerror = () => {
    pendingEmbeddedTextures = Math.max(0, pendingEmbeddedTextures - 1);
  };
  img.src = uri;
  return tex;
}

// Master world-space GLSL library: SAFE sstep() (zero reversed smoothstep UB on D3D11!),
// 3-scale rotated noise, causal architectural traces, organic solar caustics, and separated RTX 5090 GI!
const WORLD_TRACE_GLSL = /* glsl */`
uniform float uTime;
uniform float uRuin;
uniform float uVariant; // 0.0 = Variant A (Arched Windows), 1.0 = Variant B (Portholes + Vault Skylight)
uniform float uBounceOn;
uniform float uCausticsOn;
uniform float uHasBakedGI;
uniform vec3 uSunToInUse;
uniform vec3 uSunToRuin;
uniform sampler2D uInUseSkyMap;
uniform sampler2D uInUseBounceMap;
uniform sampler2D uRuinSkyMap;
uniform sampler2D uRuinBounceMap;
uniform vec4 uGIScales;
uniform sampler2D uDeckReflMap;
uniform float uDeckReflOn;
uniform sampler2D uVolAlb;
uniform sampler2D uVolNrm;
uniform sampler2D uVolRma;
uniform float uHasVolPrimary;
uniform sampler2D uDebrisAlb;
uniform sampler2D uDebrisNrm;
uniform sampler2D uDebrisRma;
uniform float uHasVolDebris;
uniform int uMatClass; // 0=generic, 1=vault/rib, 2=wall, 3=deck, 4=poolFloor, 5=poolWall, 6=metal, 7=mosaic, 8=tower
uniform float uHasUV2Mat;
uniform float uIsGlazedTile;

varying vec3 vWorldPos;
varying vec3 vWorldNorm;
varying vec2 vBakedUv2;
varying vec4 vClipPos;

// Direction-safe smoothstep: 100% immune to D3D11/ANGLE undefined behavior when a > b!
float sstep(float a, float b, float x) {
  float denom = (abs(b - a) < 1e-5) ? 1e-5 : (b - a);
  float t = clamp((x - a) / denom, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float vnoise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), f.x),
        mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x),
        mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y),
    f.z
  );
}

// 3-layer rotated non-repeating world-space FBM (anti-tiling rule!)
float fbmWorld(vec3 p) {
  float v = 0.0;
  float a = 0.52;
  mat3 rot1 = mat3(0.80, 0.60, 0.0, -0.60, 0.80, 0.0, 0.0, 0.0, 1.0);
  mat3 rot2 = mat3(0.76, 0.0, 0.65, 0.0, 1.0, 0.0, -0.65, 0.0, 0.76);
  v += a * vnoise3(p); p = rot1 * p * 2.13 + vec3(17.3, 9.1, 5.4); a *= 0.5;
  v += a * vnoise3(p); p = rot2 * p * 2.07 + vec3(4.7, 23.8, 11.2); a *= 0.5;
  v += a * vnoise3(p);
  return v;
}

// Organic non-grid caustic filament network (dual-layer warped wave interference)
float organicCaustic(vec2 p, float t) {
  vec2 q1 = p * 1.15 + vec2(t * 0.28, -t * 0.19);
  vec2 q2 = mat2(0.82, -0.57, 0.57, 0.82) * p * 1.55 + vec2(-t * 0.22, t * 0.31);
  vec2 w1 = vec2(sin(q1.y * 1.7 + t * 0.6), cos(q1.x * 1.6 - t * 0.5)) * 0.44;
  vec2 w2 = vec2(cos(q2.y * 1.9 - t * 0.45), sin(q2.x * 1.8 + t * 0.55)) * 0.38;
  float a = abs(sin((q1.x + w1.x) * 2.1) + cos((q1.y + w1.y) * 2.1));
  float b = abs(sin((q2.x + w2.x) * 2.4) + cos((q2.y + w2.y) * 2.4));
  float c1 = pow(clamp(1.0 - a * 0.55, 0.0, 1.0), 4.0);
  float c2 = pow(clamp(1.0 - b * 0.55, 0.0, 1.0), 4.2);
  float nMod = 0.52 + 0.48 * vnoise3(vec3(p * 0.55, t * 0.15));
  return clamp((c1 + c2 * 0.95 + c1 * c2 * 1.7) * nMod, 0.0, 2.3);
}

// Exact geometric aperture test:
//   Variant A (uVariant < 0.5): 6 tall Soviet arched windows on North wall
//   Variant B (uVariant >= 0.5): 6 Ø3.6m round portholes + continuous barrel-vault skylight strip
float portholeRayMask(vec3 P, vec3 sunTo) {
  float best = 0.0;
  if (sunTo.z > 0.05 && P.z >= 0.0) {
    float tHit = P.z / sunTo.z;
    vec3 W = P - sunTo * tHit;
    if (uVariant < 0.5) {
      // Variant A: 6 tall arched windows (halfW=1.73, sillY=1.22, archSpringY=4.10, R=1.73)
      for (int i = 0; i < 6; i++) {
        float cx = 4.5 + float(i) * 5.4;
        float dx = abs(W.x - cx);
        float inRect = sstep(1.75, 1.62, dx) * sstep(1.18, 1.28, W.y) * sstep(4.18, 4.02, W.y);
        float inArch = sstep(1.75, 1.62, length(vec2(W.x - cx, W.y - 4.10))) * sstep(4.02, 4.16, W.y);
        float openA = max(inRect, inArch);
        float mX = sstep(0.025, 0.075, abs(dx - 0.62)) * sstep(0.02, 0.06, dx);
        float mY = sstep(0.03, 0.08, abs(W.y - 4.10));
        best = max(best, openA * (0.48 + 0.52 * mX * mY));
      }
    } else {
      // Variant B: 6 circular portholes (R=1.46, cy=4.49 — exact equal 4-sided margins!)
      for (int i = 0; i < 6; i++) {
        float cx = 4.5 + float(i) * 5.4;
        float d = length(vec2(W.x - cx, W.y - 4.49));
        float circleOpen = sstep(1.48, 1.35, d);
        float mX = sstep(0.025, 0.08, abs(abs(W.x - cx) - 0.76)) * sstep(0.025, 0.08, abs(W.x - cx));
        best = max(best, circleOpen * (0.44 + 0.56 * mX));
      }
    }
  }
  // Variant B overhead continuous barrel-vault skylight strip [x=4.5..31.5, z=8.15..12.15] at y~12.00!
  if (uVariant >= 0.5 && sunTo.y < -0.08 && P.y < 11.95) {
    float tSky = (12.00 - P.y) / (-sunTo.y);
    vec3 S = P - sunTo * tSky;
    float inX = sstep(4.45, 4.75, S.x) * sstep(31.55, 31.25, S.x);
    float inZ = sstep(8.10, 8.38, S.z) * sstep(12.20, 11.92, S.z);
    // Transverse concrete vault ribs every 2.7m across the skylight strip
    float ribMod = abs(fract((S.x - 1.8) / 2.7 + 0.5) - 0.5) * 2.7;
    float ribShadow = sstep(0.14, 0.24, ribMod);
    best = max(best, inX * inZ * ribShadow * 0.92);
  }
  return best;
}

float nearestPortholeDistX(float x) {
  float d = 99.0;
  for (int i = 0; i < 6; i++) d = min(d, abs(x - (4.5 + float(i) * 5.4)));
  return d;
}

// Discrete leaky roof-rib joints (rhythm of heavy-decay zones vs intact zones — NEVER uniform!)
float leakJointMask(float x) {
  float m = 0.0;
  m = max(m, exp(-pow((x - 7.2) / 0.65, 2.0)) * 0.95);
  m = max(m, exp(-pow((x - 12.6) / 0.85, 2.0)) * 1.00);
  m = max(m, exp(-pow((x - 18.0) / 0.55, 2.0)) * 0.72);
  m = max(m, exp(-pow((x - 23.4) / 0.78, 2.0)) * 0.94);
  m = max(m, exp(-pow((x - 28.8) / 0.62, 2.0)) * 0.82);
  return m;
}

vec3 decodeBakedIrr(sampler2D tex, vec2 uv, float peakScale) {
  vec3 s = texture2D(tex, uv).rgb;
  return pow(max(s, vec3(0.0)), vec3(2.2)) * peakScale;
}

${POOL_WAVE_GLSL}
${DRAINAGE_TOPOGRAPHY_GLSL}

// Ruin low-point puddle depth fields (synced 1:1 with water_fields.js!)
float ruinPoolPuddleField(vec3 wp) {
  return ruinBasinWaterDepth(wp.xz);
}
float ruinDeckPuddleField(vec3 wp) {
  return ruinDeckWaterDepth(wp.xz);
}

// Texture lane iter17: stochastic triangular patches. Adjacent triangles share
// vertex transforms, so offsets/rotations do not produce hard cell seams.
void sampleVolPatch(sampler2D ta, sampler2D tn, sampler2D tr, vec2 p, vec2 id,
                    out vec3 a, out vec3 n, out vec3 r) {
  float angle = hash31(vec3(id, 7.31)) * 6.2831853;
  float cs = cos(angle), sn = sin(angle);
  mat2 rot = mat2(cs, -sn, sn, cs);
  vec2 offset = vec2(hash31(vec3(id, 19.2)), hash31(vec3(id, 42.7)));
  vec2 uv = rot * p + offset;
  // Baker encodes pow(linear, 1/2.2); NoColorSpace upload requires exact inverse.
  a = pow(max(texture2D(ta, uv).rgb, vec3(0.0)), vec3(2.2));
  r = texture2D(tr, uv).rgb;
  n = texture2D(tn, uv).rgb * 2.0 - 1.0;
  n.xy = mat2(cs, sn, -sn, cs) * n.xy;
}
void sampleVolDeTiled(
  sampler2D tAlb, sampler2D tNrm, sampler2D tRma,
  vec2 p, float scale, float macroN, float preserveShapes,
  out vec3 alb, out vec3 tnrm, out vec3 rma
) {
  vec2 q = p * scale;
  vec2 grid = mat2(1.0, 0.0, -0.57735027, 1.15470054) * (q * 0.72);
  vec2 cell = floor(grid), f = fract(grid);
  vec2 i0, i1, i2;
  vec3 w;
  if (f.x + f.y < 1.0) {
    i0=cell; i1=cell+vec2(1,0); i2=cell+vec2(0,1);
    w=vec3(1.0-f.x-f.y,f.x,f.y);
  } else {
    i0=cell+vec2(1,1); i1=cell+vec2(0,1); i2=cell+vec2(1,0);
    w=vec3(f.x+f.y-1.0,1.0-f.x,1.0-f.y);
  }
  vec3 a0,a1,a2,n0,n1,n2,r0,r1,r2;
  sampleVolPatch(tAlb,tNrm,tRma,q,i0,a0,n0,r0);
  sampleVolPatch(tAlb,tNrm,tRma,q,i1,a1,n1,r1);
  sampleVolPatch(tAlb,tNrm,tRma,q,i2,a2,n2,r2);
  // Smooth shared edge weights; height-weighted debris retains opaque silhouettes.
  w=w*w*w;
  w*=exp2(vec3(r0.b,r1.b,r2.b)*mix(2.0,7.0,preserveShapes));
  w/=max(dot(w,vec3(1.0)),0.00001);
  alb=a0*w.x+a1*w.y+a2*w.z;
  tnrm=normalize(n0*w.x+n1*w.y+n2*w.z);
  rma=r0*w.x+r1*w.y+r2*w.z;
}

// Convert planar volumetric tangent normal into world space using continuous surface TBN
vec3 volTangentToWorld(vec3 tnrm, vec3 wn, out vec2 projUV) {
  // Match the actual planar sample coordinates, including opposite-facing walls.
  // A cross-product-only frame reversed the relief on +X walls and +Y floors.
  vec3 T, B;
  projUV = vec2(0.0);
  if (abs(wn.y) > 0.62) { T=vec3(1.0,0.0,0.0); B=vec3(0.0,0.0,1.0); }
  else if (abs(wn.x) > abs(wn.z)) { T=vec3(0.0,0.0,1.0); B=vec3(0.0,1.0,0.0); }
  else { T=vec3(1.0,0.0,0.0); B=vec3(0.0,1.0,0.0); }
  T=normalize(T-wn*dot(T,wn)); B=normalize(B-wn*dot(B,wn));
  return normalize(T*tnrm.x+B*tnrm.y+wn*tnrm.z);
}
`;

function enhanceArchitecturalMaterial(mat, matClass, hasUV2 = true, isGlazedTile = false) {
  mat.userData.matClass = matClass;
  mat.customProgramCacheKey = () => 'textures-iter17-class-' + matClass;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = SHARED_UNIFORMS.uTime;
    shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
    shader.uniforms.uVariant = SHARED_UNIFORMS.uVariant;
    shader.uniforms.uBounceOn = SHARED_UNIFORMS.uBounceOn;
    shader.uniforms.uCausticsOn = SHARED_UNIFORMS.uCausticsOn;
    shader.uniforms.uHasBakedGI = SHARED_UNIFORMS.uHasBakedGI;
    shader.uniforms.uSunToInUse = SHARED_UNIFORMS.uSunToInUse;
    shader.uniforms.uSunToRuin = SHARED_UNIFORMS.uSunToRuin;
    shader.uniforms.uInUseSkyMap = SHARED_UNIFORMS.uInUseSkyMap;
    shader.uniforms.uInUseBounceMap = SHARED_UNIFORMS.uInUseBounceMap;
    shader.uniforms.uRuinSkyMap = SHARED_UNIFORMS.uRuinSkyMap;
    shader.uniforms.uRuinBounceMap = SHARED_UNIFORMS.uRuinBounceMap;
    shader.uniforms.uGIScales = SHARED_UNIFORMS.uGIScales;
    shader.uniforms.uDeckReflMap = SHARED_UNIFORMS.uDeckReflMap;
    shader.uniforms.uDeckReflOn = SHARED_UNIFORMS.uDeckReflOn;
    // Bind strictly relevant volumetric 3D-baked PBR maps per matClass (keeps total units <= 15!)
    const isWallClass = (matClass === 1 || matClass === 2 || matClass === 8);
    const isFloorClass = (matClass === 3 || matClass === 4 || matClass === 5);
    const hasDebrisClass = (matClass === 3 || matClass === 4);
    shader.uniforms.uVolAlb = isWallClass ? SHARED_UNIFORMS.uWallPeelAlb : SHARED_UNIFORMS.uFloorGrimeAlb;
    shader.uniforms.uVolNrm = isWallClass ? SHARED_UNIFORMS.uWallPeelNrm : SHARED_UNIFORMS.uFloorGrimeNrm;
    shader.uniforms.uVolRma = isWallClass ? SHARED_UNIFORMS.uWallPeelRma : SHARED_UNIFORMS.uFloorGrimeRma;
    shader.uniforms.uHasVolPrimary = { value: (isWallClass || isFloorClass) ? 1.0 : 0.0 };
    shader.uniforms.uDebrisAlb = SHARED_UNIFORMS.uDebrisAlb;
    shader.uniforms.uDebrisNrm = SHARED_UNIFORMS.uDebrisNrm;
    shader.uniforms.uDebrisRma = SHARED_UNIFORMS.uDebrisRma;
    shader.uniforms.uHasVolDebris = { value: hasDebrisClass ? 1.0 : 0.0 };
    shader.uniforms.uMatClass = { value: matClass };
    shader.uniforms.uHasUV2Mat = { value: hasUV2 ? 1.0 : 0.0 };
    shader.uniforms.uIsGlazedTile = { value: isGlazedTile ? 1.0 : 0.0 };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 uv2;
varying vec3 vWorldPos;
varying vec3 vWorldNorm;
varying vec2 vBakedUv2;
varying vec4 vClipPos;`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
vec4 wp4 = modelMatrix * vec4(transformed, 1.0);
vWorldPos = wp4.xyz;
vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
vBakedUv2 = uv2;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vClipPos = gl_Position;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WORLD_TRACE_GLSL.replace('uniform int uMatClass;', 'const int uMatClass = ' + matClass + ';')}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
// =====================================================================
// CAUSAL ARCHITECTURAL TRACES (LOGIC-CHECK.md — BOTH 1986 & RUIN!)
// =====================================================================
vec3 wp = vWorldPos;
vec3 wn = normalize(vWorldNorm);
float nMacro = fbmWorld(wp * 0.22);
float nMid   = fbmWorld(wp * 0.88 + vec3(5.2, 1.7, 9.3));
float nFine  = fbmWorld(wp * 2.90 + vec3(13.1, 7.4, 2.6));
float causalWet = 0.0;
float causalDust = 0.0;
float causalRust = 0.0;
float causalMold = 0.0;
float causalPeel = 0.0;
float causalDebris = 0.0;
float causalLeafDrift = 0.0;
float ceramicLoss = 0.0;
float volMicroAO = 1.0;
float volRoughTarget = 0.85;
float volRoughW = 0.0;
vec3 volWorldNorm = wn;
float volNormW = 0.0;

// 1. DECK (uMatClass == 3): Wet pool margins, footpaths, drip rings & Ruin rain fans/leak rings/puddle rims
float deckFilmWet = 0.0;
if (uMatClass == 3) {
  float dxP = max(5.5 - wp.x, max(wp.x - 30.5, 0.0));
  float dzP = max(3.75 - wp.z, max(wp.z - 16.25, 0.0));
  float distPool = length(vec2(dxP, dzP));

  // 1986 IN-USE: natural swimmer-use wet deck margins (irregular scalloped splash rim, ladder drip trails,
  // starting-block splash zones, diving tower drip & West changing-room wet foot-traffic path — ZERO geometric ovals!)
  float rimNoise = drFbm(wp.xz * 0.62 + vec2(2.1, 4.7));
  float fineSplash = drNoise(wp.xz * 2.95 + vec2(8.3, 1.9));
  float wetSplash = sstep(2.15 + (rimNoise - 0.45) * 1.65 + (fineSplash - 0.5) * 0.45, 0.04, distPool);
  float rimSheen = sstep(0.55 + (fineSplash - 0.5) * 0.25, 0.01, distPool);

  // Narrow irregular dripping water trails from the 4 ladders heading toward benches/changing rooms
  float ladN1 = exp(-pow((wp.x - 8.0 + (nMid - 0.5) * 0.6) / 0.85, 2.0)) * sstep(0.7, 2.2, wp.z) * sstep(3.8, 2.8, wp.z);
  float ladN2 = exp(-pow((wp.x - 24.0 + (nMid - 0.5) * 0.6) / 0.85, 2.0)) * sstep(0.7, 2.2, wp.z) * sstep(3.8, 2.8, wp.z);
  float ladS1 = exp(-pow((wp.x - 8.0 + (nMid - 0.5) * 0.6) / 0.90, 2.0)) * sstep(19.2, 17.6, wp.z) * sstep(16.1, 17.0, wp.z);
  float ladS2 = exp(-pow((wp.x - 24.0 + (nMid - 0.5) * 0.6) / 0.90, 2.0)) * sstep(19.2, 17.6, wp.z) * sstep(16.1, 17.0, wp.z);
  float towerSplash = exp(-length((wp.xz - vec2(31.8, 16.9)) * vec2(0.85, 1.15)) * 0.68) * (0.55 + 0.45 * rimNoise);
  float ladderDrip = (ladN1 + ladN2 + ladS1 + ladS2) * (0.55 + 0.45 * fineSplash) + towerSplash;

  // Starting-block splash pockets & West changing-room wet footprint corridor (x=0.3..5.4, z~9.2..13.5)
  float sbDrip = sstep(1.55 + (rimNoise - 0.5) * 0.75, 0.08, abs(wp.x - 4.75)) * sstep(3.6, 4.6, wp.z) * sstep(16.4, 15.4, wp.z) * (0.52 + 0.48 * fineSplash);
  float footPath = sstep(2.1 + (rimNoise - 0.5) * 1.1, 0.0, abs(wp.z - 10.6 + (nMacro - 0.5) * 1.4))
                 * sstep(0.15, 1.5, wp.x) * sstep(5.6, 3.6, wp.x) * (0.38 + 0.62 * drNoise(wp.xz * 2.2));
  float inUseWet = clamp((wetSplash * (0.58 + 0.42 * fineSplash) + rimSheen * 0.48 + ladderDrip * 0.85 + sbDrip * 0.68 + footPath * 0.65), 0.0, 1.0);
  causalWet = max(causalWet, inUseWet * (1.0 - uRuin));

  // RUIN: Synced drainage-topography deck puddles + thin damp capillary shoreline + pale dried mineral tidemark!
  float dpField = ruinDeckPuddleField(wp);
  float inDeckPuddle = sstep(-0.01, 0.06, dpField) * uRuin;
  float deckDampRim  = sstep(-0.18, 0.02, dpField) * (1.0 - inDeckPuddle * 0.45) * uRuin;
  float deckEvapRing = sstep(0.055, 0.0, abs(dpField + 0.045)) * (0.55 + 0.45 * nFine) * uRuin;

  // RUIN: Diagonal rainwater ingress fans below the 6 broken North portholes (wind vector +0.34x, +1.0z)
  float shiftedX = wp.x - wp.z * 0.34;
  float dPort = nearestPortholeDistX(shiftedX);
  float rainFan = sstep(2.15 + (nMid - 0.5) * 0.75, 0.25, dPort)
                * sstep(3.65, 0.35, wp.z) * sstep(0.05, 0.45, wp.z);
  float rainRing = sstep(0.24, 0.0, abs(rainFan - 0.26)) * uRuin;

  // RUIN: Damp/stain rings directly under discrete leaky vault rib joints along North & South walls
  float leakWall = leakJointMask(wp.x) * (sstep(2.4, 0.1, wp.z) + sstep(16.8, 19.6, wp.z));
  float leakRing = sstep(0.22, 0.0, abs(leakWall - 0.32)) * uRuin;

  // RUIN: Overflow gutter grime + mineral staining near pool rim
  float gutterGrime = sstep(1.05, 0.05, distPool) * (0.55 + 0.45 * nMid) * uRuin;

  causalWet = max(causalWet, clamp(inDeckPuddle * 1.0 + deckDampRim * 0.78 + rainFan * 0.78 + leakWall * 0.68, 0.0, 1.0) * uRuin);
  causalMold = clamp((deckDampRim * 0.55 + rainFan * 0.58 + leakWall * 0.78 + gutterGrime * 0.65) * (0.5 + 0.5 * nMid), 0.0, 1.0) * uRuin;
  causalDust = clamp((1.0 - causalWet) * (0.45 + 0.55 * nMacro) * (0.6 + 0.4 * nFine), 0.0, 1.0) * uRuin;
  // Causal Ruin debris: windblown birch leaf drifts under North windows (+wind vector) + gravity rubble under leaky walls/ribs!
  float southWallBase = sstep(17.6, 19.6, wp.z) * (0.45 + 0.55 * leakJointMask(wp.x));
  float eastWallBase = sstep(33.2, 35.6, wp.x) * (0.35 + 0.65 * nMacro);
  float cornerDrift = sstep(4.2, 0.4, wp.z) * (0.35 + 0.65 * rainFan);
  causalLeafDrift = clamp((rainFan * 1.05 + cornerDrift * 0.75 + gutterGrime * 0.35) * (0.45 + 0.75 * nMid), 0.0, 1.0) * uRuin;
  causalDebris = clamp(max(causalLeafDrift, max(leakWall * 0.92, max(southWallBase * 0.72, eastWallBase * 0.55))) * (1.0 - inDeckPuddle * 0.72), 0.0, 1.0) * uRuin;
  // Wet tiles darken subtly (clear water over glazed ceramic, NEVER black tar — INTERVENE #41!)
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.64, 0.61, 0.53), clamp(rainRing * 0.46 + leakRing * 0.42 + deckEvapRing * 0.72, 0.0, 0.85));
  diffuseColor.rgb *= mix(1.0, 0.66, inDeckPuddle * uRuin);
  diffuseColor.rgb *= mix(1.0, 0.82, deckDampRim * 0.65 * uRuin);
  deckFilmWet = causalWet;
}

// 2. POOL FLOOR (uMatClass == 4): Ruin drained dirty tiles, drainage-topography puddles, evaporation rings & silt
if (uMatClass == 4) {
  float pField = ruinPoolPuddleField(wp);
  float inPuddle = sstep(-0.01, 0.06, pField) * uRuin;
  float dampRim  = sstep(-0.20, 0.02, pField) * (1.0 - inPuddle * 0.45) * uRuin;
  float evapRing = sstep(0.060, 0.0, abs(pField + 0.050)) * (0.6 + 0.4 * nFine) * uRuin;
  float deepBias = sstep(11.0, 26.5, wp.x);
  // Windblown leaves & washed spalled tiles/silt collect along North/South wall coves & drains!
  float basinCove = max(sstep(5.8, 3.8, wp.z), sstep(14.2, 16.2, wp.z));
  float basinEndCove = max(sstep(7.8, 5.6, wp.x), sstep(28.0, 30.4, wp.x));
  causalDebris = clamp((basinCove * 0.82 + basinEndCove * 0.65 + dampRim * 0.58 + deepBias * 0.42 * nMacro) * (0.48 + 0.68 * nMid) * (1.0 - inPuddle * 0.78), 0.0, 1.0) * uRuin;

  // In Ruin, drained basin tiles & Olympic lane lines are heavily faded, silted & weathered (INTERVENE.md #28: no crisp graphics!)
  float flLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 fadedBasin = mix(diffuseColor.rgb, vec3(flLuma * 0.82 + 0.08) * vec3(0.86, 0.90, 0.84), 0.74);
  diffuseColor.rgb = mix(diffuseColor.rgb, fadedBasin * vec3(0.62, 0.66, 0.60), uRuin * 0.88);
  causalWet = max(causalWet, (inPuddle * 1.0 + dampRim * 0.76));
  causalMold = clamp((dampRim * 0.68 + deepBias * 0.55 * nMid + nMacro * 0.25) * uRuin, 0.0, 1.0);
  causalDust = clamp((1.0 - inPuddle - dampRim * 0.5) * (0.52 + 0.48 * nMacro) * uRuin, 0.0, 1.0);
  // Missing/cracked ceramic mosaic tile patches exposing dark grey mortar bed
  float chip = sstep(0.69, 0.75, nMacro * 0.55 + nFine * 0.55 + deepBias * 0.14) * uRuin;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.18, 0.20, 0.19), chip * 0.82);
  // Subtle mineral/lime evaporation dry ring around organic puddle shorelines + natural wet tile darkening beneath clear water
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.45, 0.44, 0.39), evapRing * 0.34);
  diffuseColor.rgb *= mix(1.0, 0.62, inPuddle);
  diffuseColor.rgb *= mix(1.0, 0.84, dampRim * 0.60);
}

// 3. POOL WALLS (uMatClass == 5): Dark-teal top trim + crisp WATERLINE MARKS in BOTH 1986 & Ruin!
if (uMatClass == 5) {
  float topStripe = sstep(0.08, 0.10, wp.y) * sstep(0.29, 0.27, wp.y);
  // Fade & break up top trim stripe in Ruin (INTERVENE.md #28)
  float stripeFade = mix(0.86, 0.30 * (0.45 + 0.55 * nMid), uRuin);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.10, 0.38, 0.45), topStripe * stripeFade);
  // Age drained pool walls in Ruin
  float pwLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 agedPw = mix(diffuseColor.rgb, vec3(pwLuma) * vec3(0.88, 0.90, 0.84), 0.58);
  diffuseColor.rgb = mix(diffuseColor.rgb, agedPw * vec3(0.62, 0.66, 0.60), uRuin * 0.78);

  // PRIMARY WATERLINE TIDE MARKS around former/active surface y = 0.00 (BOTH 1986 & Ruin!)
  float wlWave = (nMid - 0.5) * 0.055 + (nFine - 0.5) * 0.02;
  float wlY = wp.y - wlWave;
  // 1986: glossy wet capillary splash meniscus (y = -0.02..+0.11) + delicate whitish mineral/chlorine tide band (+0.03..+0.11)
  float meniscus1986 = sstep(0.13, 0.00, wlY) * sstep(-0.08, 0.01, wlY) * (1.0 - uRuin);
  float chlorine1986 = sstep(0.06, 0.01, abs(wlY - 0.055)) * (0.55 + 0.45 * nFine) * (1.0 - uRuin);
  causalWet = max(causalWet, meniscus1986 * 0.92);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.88, 0.85), chlorine1986 * 0.42);

  // RUIN: unmistakable 40-year historical waterline band (dark dried algae/scum line at y=-0.07..+0.05 + crusty chalky mineral rim above!)
  float scumRuin = sstep(0.09, 0.01, abs(wlY + 0.02)) * (0.65 + 0.35 * nFine) * uRuin;
  float limeRuin = sstep(0.07, 0.01, abs(wlY - 0.085)) * (0.55 + 0.45 * nFine) * uRuin;
  // Secondary receding evaporation rings lower down the drained basin walls (water dropped in stages!)
  float evap1 = sstep(0.06, 0.01, abs(wlY + 0.68)) * (0.45 + 0.55 * nMid) * uRuin;
  float evap2 = sstep(0.07, 0.01, abs(wlY + 1.24)) * (0.50 + 0.50 * nMid) * uRuin;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.13, 0.09), scumRuin * 0.86);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.68, 0.60), limeRuin * 0.58);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.18, 0.22, 0.17), (evap1 * 0.52 + evap2 * 0.60));

  // Damp seepage streaks running vertically DOWN pool walls from deck gutter & ladders in Ruin
  float vStreak = fbmWorld(vec3(wp.x * 1.4, wp.y * 0.22, wp.z * 1.4));
  float wallDrip = sstep(0.48, 0.80, vStreak) * sstep(-4.4, 0.2, wp.y) * uRuin;
  // Ladder downward rust strictly below the 4 pool ladders
  float ladProx = min(min(length(wp.xz - vec2(8.0, 3.75)), length(wp.xz - vec2(24.0, 3.75))),
                      min(length(wp.xz - vec2(8.0, 16.25)), length(wp.xz - vec2(24.0, 16.25))));
  float ladRust = sstep(0.55, 0.08, ladProx) * sstep(0.28, -0.1, wp.y) * sstep(-2.4, -0.3, wp.y);
  causalRust = max(causalRust, ladRust * (0.18 + 0.82 * uRuin));
  causalMold = max(causalMold, wallDrip * 0.68);
  // Bottom submerged damp capillary rise near drained basin floor & puddles
  float floorYEst = -4.5 + sstep(25.0, 12.0, wp.x) * 3.1;
  float floorRise = sstep(0.75, 0.0, wp.y - floorYEst);
  causalWet = max(causalWet, (floorRise * 0.82 + wallDrip * 0.45) * uRuin);
  // Repeated wet/dry cycles attack grout and adhesive at the former waterline,
  // ladder runoff and basin foot. Failures follow actual ceramic UV cells.
  #ifdef USE_MAP
  vec2 ceramicGrid = vMapUv * 16.0;
  vec2 ceramicId = floor(ceramicGrid), ceramicF = fract(ceramicGrid);
  float adhesion = fbmWorld(wp * vec3(0.73, 1.10, 0.73) + vec3(11.0, 3.0, 7.0));
  float tideAttack = exp(-abs(wp.y + 0.10) * 2.2);
  float wetCycle = clamp(tideAttack * 0.70 + wallDrip * 0.82 + floorRise * 0.52 + ladRust * 0.55, 0.0, 1.0);
  float lossCluster = sstep(0.46, 0.67, adhesion) * wetCycle;
  float tileStrength = hash31(vec3(ceramicId, floor(wp.z + wp.x * 0.01)));
  float detach = sstep(tileStrength, tileStrength + 0.06, lossCluster * 0.66);
  float edgeDist = min(min(ceramicF.x,1.0-ceramicF.x),min(ceramicF.y,1.0-ceramicF.y));
  float edgeChip = sstep(0.12,0.015,edgeDist) * sstep(0.58,0.77,nFine) * wetCycle;
  ceramicLoss = clamp(detach + edgeChip * 0.72,0.0,1.0) * uRuin;
  vec3 exposedMortar = mix(vec3(0.14,0.155,0.135),vec3(0.28,0.285,0.25),nFine);
  diffuseColor.rgb = mix(diffuseColor.rgb,exposedMortar,ceramicLoss);
  // Mineral salts settle in surviving grout; roughness supplies the dry response.
  float salt = sstep(0.08,0.015,edgeDist) * wetCycle * (1.0-ceramicLoss) * uRuin;
  diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.42,0.425,0.36),salt*0.32);
  #endif

}

// 4. BARREL VAULT & RIBS (uMatClass == 1): Roof-seam leak stains strictly at discrete leak ribs + peeling!
if (uMatClass == 1) {
  float lk = leakJointMask(wp.x);
  float arcFlow = fbmWorld(vec3(wp.x * 1.05, wp.y * 0.32, wp.z * 0.40));
  float seamDamp = sstep(2.4, 0.0, min(wp.z, 20.0 - wp.z)) * (0.45 + 0.55 * nMid);
  float vaultStain = clamp((lk * (0.48 + 0.55 * arcFlow) + seamDamp * 0.92 + nMacro * 0.25) * uRuin, 0.0, 1.0);
  causalMold = vaultStain * 0.86;
  causalPeel = sstep(0.40, 0.72, vaultStain * 0.85 + nFine * 0.38) * uRuin;
  diffuseColor.rgb *= mix(1.0, 0.94, seamDamp * 0.32 * (1.0 - uRuin));
}

// 5. WALLS & COLUMNS (uMatClass == 2): Window-sill condensation/rain streaks down solid lower wall, downward rust, rising damp!
if (uMatClass == 2) {
  float onNorth = sstep(0.95, 0.15, wp.z);
  float underPorthole = sstep(1.95, 0.25, nearestPortholeDistX(wp.x));
  float vStreak = fbmWorld(vec3(wp.x * 1.85, wp.y * 0.22, wp.z * 1.2));
  // Rainwater & condensation flow strictly downward from window bottom sill (y=2.99 in Variant B, y=1.25 in Variant A!)
  float sillH = mix(1.32, 3.05, uVariant);
  float condStreak = onNorth * underPorthole * sstep(sillH, sillH - 0.30, wp.y) * sstep(0.28, 0.55, wp.y) * sstep(0.34, 0.72, vStreak);
  causalWet = max(causalWet, condStreak * (0.38 * (1.0 - uRuin) + 0.88 * uRuin));
  causalMold = max(causalMold, condStreak * 0.90 * uRuin);

  // Downward rust strictly below North cast-iron radiators (y < 0.92, z < 0.45)
  float radRust = onNorth * underPorthole * sstep(0.95, 0.72, wp.y) * sstep(0.28, 0.55, wp.y) * sstep(0.32, 0.72, vStreak);
  causalRust = max(causalRust, radRust * (0.14 + 0.86 * uRuin));

  // INTERVENE.md #27: Downward rust streaks strictly below starting-block lane number plate fixings on West pedestal faces!
  float onSBWest = sstep(0.38, 0.05, abs(wp.x - 4.54)) * sstep(3.8, 4.4, wp.z) * sstep(16.2, 15.6, wp.z) * sstep(0.70, 0.30, wp.y) * sstep(-0.35, -0.75, wn.x);
  if (onSBWest > 0.01) {
    float sbRustStreak = fbmWorld(vec3(wp.x * 2.0, wp.y * 0.9, wp.z * 9.5));
    float underBolts = sstep(0.68, 0.52, wp.y) * sstep(0.28, 0.44, wp.y) * sstep(0.26, 0.64, sbRustStreak);
    causalRust = max(causalRust, onSBWest * underBolts * uRuin * 0.96);
    causalMold = max(causalMold, onSBWest * sstep(0.46, 0.30, wp.y) * uRuin * 0.65);
  }

  // Vertical roof-leak paths descending strictly down from leaky vault ribs onto North, South, East & West walls + springing cornice!
  float onSouth = sstep(17.8, 19.6, wp.z);
  float onEast = sstep(34.5, 35.9, wp.x);
  float onWest = sstep(1.4, 0.08, wp.x);
  float corniceDamp = sstep(6.0, 7.10, wp.y) * (onNorth + onSouth + onEast + onWest) * (0.42 + 0.58 * nMid);
  float westArchDamp = onWest * sstep(1.9, 0.0, abs(wp.y - (7.15 + 4.65 * (1.0 - pow((wp.z - 10.0) * 0.1, 2.0))))) * (0.45 + 0.55 * vStreak);
  float galleryEdge = sstep(0.55, 0.0, abs(wp.y - 4.05)) * sstep(17.5, 19.2, wp.z) * (0.45 + 0.55 * nMid);
  float ribLeak = leakJointMask(wp.x) * (onNorth + onSouth) * sstep(0.30, 7.15, wp.y);
  float leakV = (ribLeak * sstep(0.26, 0.68, vStreak) + corniceDamp * 0.65 + westArchDamp * 0.85 + galleryEdge * 0.55) * uRuin;
  // Capillary rising damp near deck floor (y = 0.30 .. 1.35m)
  float baseDamp = sstep(1.35, 0.30, wp.y) * (0.45 + 0.55 * nMid);
  causalWet = max(causalWet, baseDamp * 0.45 * (1.0 - uRuin));
  causalMold = max(causalMold, clamp(leakV * 0.92 + baseDamp * 0.74 * uRuin, 0.0, 1.0));
  causalPeel = max(causalPeel, sstep(0.30, 0.66, leakV + condStreak * 0.85 * uRuin + baseDamp * 0.65 * uRuin + nFine * 0.24) * uRuin);
}

// 6. COSMIC MOSAIC (uMatClass == 7): Vivid hero art in 1986; after 40 years in Ruin authentically aged/dusty
//    with localized salt efflorescence & ~12% spall, while swimmer mural REMAINS READABLE (INTERVENE.md #45!)
if (uMatClass == 7) {
  float vStreak = fbmWorld(vec3(wp.z * 1.4, wp.y * 0.25, 1.0));
  float vStreakFine = fbmWorld(vec3(wp.z * 3.2, wp.y * 0.42, 4.1));
  float topSeep = sstep(4.8, 9.8, wp.y) * sstep(0.32, 0.76, vStreak) * uRuin;
  float sideDamp = sstep(3.8, 0.0, min(wp.z - 2.3, 17.7 - wp.z)) * (0.45 + 0.55 * nMid) * uRuin;
  float efflor = clamp((topSeep * 0.65 + sideDamp * 0.52 + nMacro * 0.36 + vStreakFine * 0.24) * uRuin, 0.0, 1.0);
  // Localized fallen/spalled tesserae patches near damp seams (~10-12% loss, swimmer figure clearly preserved!)
  float spallNoise = topSeep * 0.55 + sideDamp * 0.52 + nMacro * 0.38 + nFine * 0.28;
  float missingTile = sstep(0.76, 0.83, spallNoise) * uRuin;
  float mosLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  // Moderate 40-year aging & dust patina (keeps cosmic swimmer & gold stars readable!)
  vec3 fadedMos = mix(diffuseColor.rgb, vec3(mosLuma * 0.78 + 0.05) * vec3(0.92, 0.93, 0.88), 0.42);
  vec3 mineralVeil = vec3(0.26, 0.27, 0.24) * (0.86 + 0.26 * nMid);
  fadedMos = mix(fadedMos, mineralVeil, 0.16 + efflor * 0.30);
  diffuseColor.rgb = mix(diffuseColor.rgb, fadedMos, uRuin * 0.88);
  // Exposed raw mortar bed only at localized spall pockets
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.18, 0.19, 0.17) * (0.82 + 0.34 * nFine), missingTile * 0.88);
  causalMold = max(causalMold, (topSeep * 0.62 + sideDamp * 0.50) * uRuin);
  causalDust = max(causalDust, (0.30 + 0.35 * efflor + missingTile * 0.40) * uRuin);
}

// 9. PAINTED POOLSIDE GRAPHICS & PROPS (uMatClass == 9: buoys, lifeguard chair, starting-block tops):
//    Vibrant Soviet color in 1986; sun-bleached, chalky, peeling & weathered after 40 years in Ruin (INTERVENE.md #28!)
if (uMatClass == 9) {
  float pLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 bleached = mix(diffuseColor.rgb, vec3(pLuma * 0.74 + 0.07) * vec3(0.94, 0.91, 0.84), 0.74);
  diffuseColor.rgb = mix(diffuseColor.rgb, bleached * (0.76 + 0.34 * nMid), uRuin * 0.90);
  causalPeel = max(causalPeel, sstep(0.46, 0.74, nMid * 0.65 + nFine * 0.45) * uRuin);
  causalDust = max(causalDust, (0.48 + 0.42 * nMacro) * uRuin);
  causalMold = max(causalMold, sstep(0.50, 0.80, nMacro) * 0.42 * uRuin);
}

// 7. DIVING TOWER (uMatClass == 8): Splash wear at base; downward rust under railings + damp peeling in Ruin
if (uMatClass == 8) {
  float baseWet = sstep(1.5, 0.3, wp.y) * (0.5 + 0.5 * nMid);
  causalWet = max(causalWet, baseWet * 0.55 * (1.0 - uRuin));
  float below3 = sstep(3.05, 2.85, wp.y) * sstep(2.0, 2.85, wp.y);
  float below5 = sstep(5.05, 4.85, wp.y) * sstep(4.0, 4.85, wp.y);
  float below7 = sstep(7.55, 7.35, wp.y) * sstep(6.4, 7.35, wp.y);
  float vS = fbmWorld(vec3(wp.x * 2.5, wp.y * 0.4, wp.z * 2.5));
  causalRust = max(causalRust, (below3 + below5 + below7) * sstep(0.42, 0.74, vS) * (0.14 + 0.82 * uRuin));
  causalMold = max(causalMold, (baseWet * 0.80 + sstep(0.46, 0.80, nMacro) * 0.45) * uRuin);
  causalPeel = max(causalPeel, sstep(0.54, 0.76, nMacro * 0.7 + nFine * 0.45) * uRuin);
}

// 8. METALS (uMatClass == 6): Clean chrome/paint in 1986; heavy oxide rust & flaking in Ruin!
if (uMatClass == 6) {
  float rNoise = fbmWorld(wp * 2.2);
  causalRust = clamp((0.06 * (1.0 - uRuin) + (0.48 + 0.52 * rNoise) * uRuin), 0.0, 1.0);
}

// HORIZONTAL DUST RULE (LOGIC-CHECK.md #17): Horizontal upward faces collect dust in Ruin; vertical faces stay cleaner!
float horizDust = sstep(0.45, 0.88, wn.y) * (0.35 + 0.65 * nMacro) * uRuin * (1.0 - causalWet);
causalDust = max(causalDust, horizDust * 0.78);

// =====================================================================
// STACKABLE VOLUMETRIC 3D CAUSE-BAKED PBR TEXTURE LAYERS (INTERVENE.md #17 & #17b)
// De-tiled world-space triplanar + continuous causal wear progression + 3D normal & 32-ray Micro-AO!
// =====================================================================
if (uHasVolPrimary > 0.5 && uRuin > 0.02) {
  vec2 triP = abs(wn.y) > 0.62 ? wp.xz : (abs(wn.x) > abs(wn.z) ? wp.zy : wp.xy);
  vec2 dummyP;
  // A. WALLS, VAULT, RIBS & DIVING TOWER: 3D Curling Paint Peeling & Concrete Spalling!
  if (uMatClass == 1 || uMatClass == 2 || uMatClass == 8) {
    float peelDrive = clamp(causalPeel * 1.15 + causalMold * 0.52, 0.0, 1.0) * uRuin;
    if (peelDrive > 0.04) {
      vec3 vAlb, vNrm, vRma;
      // Realistic architectural flake scale (finer organic scale on vertical columns/beams so close-ups NEVER look Voronoi!)
      float sc = (uMatClass == 1) ? 0.76 : 1.08;
      sampleVolDeTiled(uVolAlb, uVolNrm, uVolRma, triP, sc, nMacro, 0.0, vAlb, vNrm, vRma);
      // Continuous wear progression: low peelDrive reveals hairline cracks & blisters; high reveals full curled paint & spalled concrete!
      float wearProg = sstep(1.0 - peelDrive * 1.08, 1.0 - peelDrive * 0.30 + 0.10, vRma.b + 0.12);
      float peelBlend = clamp(wearProg * sstep(0.05, 0.36, peelDrive), 0.0, 0.86);
      // Preserve clean glazed ceramic tile faces & refine vertical plastered columns so close-up detail looks natural!
      float tileMod = mix(1.0, 0.48, uIsGlazedTile);
      float colSoft = (uMatClass == 2) ? 0.68 : 1.0;
      float effPeel = peelBlend * tileMod * colSoft;
      // Suppress the source albedo's dark drawn crevice borders; cavity response comes from normal + AO.
      float survivingPaint = 1.0 - sstep(0.45, 0.51, vRma.b);
      vAlb = max(vAlb, mix(vec3(0.16,0.18,0.16), vec3(0.42,0.46,0.41), survivingPaint));
      diffuseColor.rgb = mix(diffuseColor.rgb, vAlb * vec3(0.90, 0.92, 0.88) * (0.90 + 0.20 * nFine), effPeel * 0.82);
      volMicroAO = min(volMicroAO, mix(1.0, vRma.g, effPeel * 0.92));
      volRoughTarget = mix(volRoughTarget, vRma.r, effPeel);
      volRoughW = max(volRoughW, effPeel * 0.90);
      vec3 wVolN = volTangentToWorld(vec3(vNrm.xy * 1.08, vNrm.z), wn, dummyP);
      volWorldNorm = normalize(mix(volWorldNorm, wVolN, effPeel * 0.84));
      volNormW = max(volNormW, effPeel * 0.84);
    }
  }
  // B. DECK, POOL FLOOR & POOL WALLS: Volumetric Floor Grime, Mineral Crusts & Biofilm!
  if (uMatClass == 3 || uMatClass == 4 || uMatClass == 5) {
    float grimeDrive = clamp(causalMold * 1.05 + causalDust * 0.42, 0.0, 1.0) * uRuin;
    if (grimeDrive > 0.04) {
      vec3 gAlb, gNrm, gRma;
      sampleVolDeTiled(uVolAlb, uVolNrm, uVolRma, triP, 0.58, nMacro, 0.0, gAlb, gNrm, gRma);
      float gProg = sstep(0.82 - grimeDrive * 0.85, 1.02 - grimeDrive * 0.25, gRma.b + 0.18);
      float gBlend = clamp(gProg * sstep(0.05, 0.38, grimeDrive) * 0.78, 0.0, 0.78);
      diffuseColor.rgb = mix(diffuseColor.rgb, gAlb * vec3(0.84, 0.88, 0.80), gBlend);
      volMicroAO = min(volMicroAO, mix(1.0, gRma.g, gBlend * 0.85));
      volRoughTarget = mix(volRoughTarget, gRma.r, gBlend);
      volRoughW = max(volRoughW, gBlend * 0.85);
      vec3 wGrN = volTangentToWorld(vec3(gNrm.xy * 1.15, gNrm.z), wn, dummyP);
      volWorldNorm = normalize(mix(volWorldNorm, wGrN, gBlend * 0.65));
      volNormW = max(volNormW, gBlend * 0.65);
    }
  }
  // C. STACKABLE 3D FALLEN BIRCH LEAVES, TWIGS & SPALLED RUBBLE CARPET (Deck & Drained Pool Floor!)
  if (uHasVolDebris > 0.5 && (uMatClass == 3 || uMatClass == 4) && causalDebris > 0.05 && wn.y > 0.65) {
    vec3 dAlb, dNrm, dRma;
    sampleVolDeTiled(uDebrisAlb, uDebrisNrm, uDebrisRma, wp.xz, 0.82, nMid, 1.0, dAlb, dNrm, dRma);
    // Continuous density threshold on baked volumetric stack height (dRma.b):
    //   Low causalDebris -> isolated scattered birch leaves & angular plaster chunks over visible tiles!
    //   High causalDebris (window sills, wall bases, pool coves) -> rich overlapping leaf + rubble drifts!
    float thresh = mix(0.86, 0.24, causalDebris);
    float dCov = sstep(thresh, thresh + 0.14, dRma.b) * sstep(0.04, 0.18, causalDebris);
    if (dCov > 0.01) {
      diffuseColor.rgb = mix(diffuseColor.rgb, dAlb * vec3(0.78, 0.76, 0.70), dCov * 0.88);
      // Real 32-ray CUDA micro-AO shadows cast beneath cupped leaves & rubble chunks onto tiles!
      volMicroAO = min(volMicroAO, mix(1.0, dRma.g, clamp(dCov * 1.15 + causalDebris * 0.35, 0.0, 0.95)));
      volRoughTarget = mix(volRoughTarget, dRma.r, dCov);
      volRoughW = max(volRoughW, dCov * 0.95);
      vec3 wDebN = volTangentToWorld(vec3(dNrm.xy * 1.45, dNrm.z), wn, dummyP);
      volWorldNorm = normalize(mix(volWorldNorm, wDebN, dCov * 0.92));
      volNormW = max(volNormW, dCov * 0.92);
    }
  }
}

// APPLY PHYSICAL ALBEDO MODULATION (strictly gloss-free diffuse!)
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.26, 0.24) * (0.78 + 0.44 * nFine), causalPeel * 0.38);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.10, 0.06), causalMold * 0.56);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.13, 0.045), causalRust * 0.86);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.36), causalDust * 0.38);
// Wet tiles darken subtly in 1986 (glazed porcelain retains luminous value!) & deeper on porous Ruin grime
diffuseColor.rgb *= mix(1.0, mix(0.80, 0.56, uRuin), clamp(causalWet, 0.0, 1.0));
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
// PHYSICALLY VARIED ROUGHNESS IN SHADER (Never painted into albedo textures!)
// On glazed ceramic tiles (uIsGlazedTile > 0.5), preserve crisp roughnessMap separation between low-roughness
// glazed tile faces (0.09..0.28) and high-roughness recessed mortar grout (>0.85)!
float rVar = (nMid - 0.5) * (uIsGlazedTile > 0.5 ? 0.06 : 0.16) + (nFine - 0.5) * 0.05;
float isGroutR = uIsGlazedTile * sstep(0.68, 0.86, roughnessFactor);
roughnessFactor = clamp(roughnessFactor + rVar * (1.0 - isGroutR), 0.06, 0.98);
// Blend CUDA volumetric-baked roughness (matte curled plaster/dust, waxy birch leaves, sharp glass chips!)
roughnessFactor = mix(roughnessFactor, volRoughTarget, volRoughW);
// Mold/dust/grime/rust dull the ceramic glaze cleanly in Ruin while intact patches stay glossy!
roughnessFactor = mix(roughnessFactor, 0.94, clamp(causalDust * 0.72 + causalMold * 0.58 + causalRust * 0.78 + causalPeel * 0.52, 0.0, 1.0));
roughnessFactor = mix(roughnessFactor, mix(0.055, 0.24, isGroutR), clamp(causalWet, 0.0, 1.0));
roughnessFactor = mix(roughnessFactor, mix(0.94,0.66,causalWet), ceramicLoss);
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
// Exposed mortar loses the manufactured ceramic bevel/tilt normal.
normal = normalize(mix(normal, normalize((viewMatrix * vec4(wn,0.0)).xyz), ceramicLoss * 0.88));
// Perturb view-space shading normal with de-tiled RTX 5090 CUDA volumetric 3D relief normal (curled paint, rubble, leaves!)
if (volNormW > 0.01) {
  vec3 volViewN = normalize((viewMatrix * vec4(volWorldNorm, 0.0)).xyz);
  normal = normalize(mix(normal, volViewN, volNormW));
}
`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
// =====================================================================
// SEPARATED RTX 5090 BAKED GI (SKYLIGHT + BOUNCE, G-KEY TOGGLE) + CAUSTICS
// =====================================================================
vec3 gWp = vWorldPos;
vec3 gWn = normalize(vWorldNorm);

if (uHasBakedGI > 0.5 && uHasUV2Mat > 0.5) {
  // TRUE RTX 5090 CUDA PATH-TRACED SEPARATED LIGHTMAPS!
  vec3 sky1986 = decodeBakedIrr(uInUseSkyMap, vBakedUv2, uGIScales.x);
  vec3 bnc1986 = decodeBakedIrr(uInUseBounceMap, vBakedUv2, uGIScales.y);
  vec3 skyRuin = decodeBakedIrr(uRuinSkyMap, vBakedUv2, uGIScales.z);
  vec3 bncRuin = decodeBakedIrr(uRuinBounceMap, vBakedUv2, uGIScales.w);
  // Balanced physical sky + multi-bounce fill: crisp photographic daylight in 1986 (no deck washout); moody readable-black Ruin!
  // Zero artificial green bias on baked GI (INTERVENE.md #36 & #37: direct sun is warm white, green is subtle canopy bounce only!)
  vec3 bakedSky = mix(sky1986 * vec3(0.96, 0.92, 0.90), skyRuin * vec3(1.16, 1.10, 1.04), uRuin);
  vec3 bakedBounce = mix(bnc1986 * vec3(1.12, 1.08, 1.04), bncRuin * vec3(1.36, 1.30, 1.22), uRuin);

  // Subtle physical birch-canopy bounce strictly near the 6 North porthole reveals (never washes the room green!)
  vec3 canopyBounce = vec3(0.0);
  if (gWp.z < 4.8) {
    float zFade = sstep(4.8, 0.0, gWp.z);
    for (int ci = 0; ci < 6; ci++) {
      vec3 pC = vec3(4.5 + float(ci) * 5.4, 4.49, -0.35);
      vec3 toPort = pC - gWp;
      float d2 = dot(toPort, toPort) + 2.4;
      vec3 dirP = normalize(toPort);
      float wrapN = clamp(dot(gWn, dirP) * 0.62 + 0.38, 0.0, 1.0);
      canopyBounce += vec3(0.18, 0.26, 0.14) * (wrapN / d2);
    }
    bakedBounce += canopyBounce * mix(0.22, 0.28, uRuin) * zFade;
  }

  // INTERVENE.md #44: Physical multi-bounce probe fill under South gallery balcony & between pilasters!
  // Light bouncing upward from deck/pool & horizontally from bright hall reaches deep under-balcony recesses
  // (gated by uBounceOn so G-key toggle still cleanly isolates multi-bounce GI!).
  float underBalcMask = sstep(17.2, 18.7, gWp.z) * sstep(4.35, 3.70, gWp.y) * sstep(20.6, 19.8, gWp.z);
  if (underBalcMask > 0.01) {
    float hallOpen = clamp(-gWn.z * 0.55 - gWn.y * 0.35 + 0.55, 0.25, 1.0);
    vec3 balcFill = mix(vec3(0.66, 0.76, 0.78), vec3(0.48, 0.52, 0.50), uRuin) * (underBalcMask * hallOpen);
    bakedBounce += balcFill;
    bakedSky += mix(vec3(0.16, 0.20, 0.22), vec3(0.11, 0.13, 0.13), uRuin) * (underBalcMask * hallOpen);
  }
  vec3 totalBakedIrr = bakedSky + bakedBounce * uBounceOn;

  // Grounded physical crevice AO at North column-wall junctions (soft smooth floor gradient, INTERVENE #38 & #41!)
  float colDistX = abs(fract((gWp.x - 1.8) / 5.4 + 0.5) - 0.5) * 5.4;
  float nJunctionAO = 1.0 - 0.40 * sstep(0.22, 0.0, abs(colDistX - 0.24)) * sstep(0.55, 0.0, gWp.z) * sstep(7.35, 0.25, gWp.y);
  float wallCornerAO = 1.0 - 0.26 * sstep(0.36, 0.0, gWp.z) * sstep(0.48, 0.0, abs(colDistX - 0.24)) * sstep(7.35, 0.25, gWp.y);
  float floorWallAO = 1.0 - 0.10 * sstep(0.24, 0.0, abs(gWp.y - 0.30)) * (sstep(0.45, 0.0, gWp.z) + sstep(19.55, 20.0, gWp.z));
  totalBakedIrr *= min(nJunctionAO, wallCornerAO) * floorWallAO;

  reflectedLight.indirectDiffuse = totalBakedIrr * diffuseColor.rgb * RECIPROCAL_PI * volMicroAO;
  reflectedLight.directDiffuse *= mix(1.0, volMicroAO, 0.72);
  float irrLum = dot(totalBakedIrr, vec3(0.2126, 0.7152, 0.0722));
  float specFloor = mix(0.03, 0.34, uIsGlazedTile * (1.0 - uRuin * 0.30));
  reflectedLight.indirectSpecular *= clamp(irrLum * mix(0.45, 1.25, uIsGlazedTile) + specFloor, 0.02, 2.85) * nJunctionAO * volMicroAO;
} else {
  // Spatially grounded indirect irradiance for small non-UV2 details & deep 8.2m South corridors (z > 20.0)
  float zNorm = clamp(gWp.z / 20.0, 0.0, 1.0);
  float corrDepthAtten = 1.0;
  float corrFarLight = 0.0;
  float corrLampGlow = 0.0;
  if (gWp.z > 20.0) {
    float dzC = gWp.z - 20.0;
    // Deep architectural shadowing in mid-corridor (z=21..25) transitioning to soft daylight spill from far window (z=28.2)!
    corrDepthAtten = mix(0.26, 0.85, exp(-dzC * mix(0.45, 0.56, uRuin)));
    corrFarLight = exp(-max(0.0, 8.2 - dzC) * 0.58) * mix(0.95, 0.62, uRuin);
    // Warm ceiling bulkhead pools at dz=2.45, 4.15, 5.85 in 1986 (off in Ruin) for unmistakable perspective rhythm!
    float l1 = exp(-pow((dzC - 2.45) * 1.15, 2.0));
    float l2 = exp(-pow((dzC - 4.15) * 1.15, 2.0));
    float l3 = exp(-pow((dzC - 5.85) * 1.15, 2.0));
    corrLampGlow = (l1 + l2 + l3) * (1.0 - uRuin) * 0.58;
  }
  float winFalloff = mix(1.0, 0.48, pow(zNorm, 0.85)) * corrDepthAtten + corrFarLight + corrLampGlow;
  float northGreen = sstep(6.0, 0.0, gWp.z);
  float skyBase1986 = 1.95 * winFalloff * (0.65 + 0.35 * max(0.0, gWn.y * 0.5 + 0.5));
  float skyBaseRuin = (0.94 * pow(winFalloff, 1.0) + 0.62 * uVariant * max(0.22, gWn.y * 0.6 + 0.4)) * (0.60 + 0.40 * max(0.0, -gWn.z));
  vec3 skyCol1986 = mix(vec3(0.84, 0.90, 0.96), vec3(0.76, 0.88, 0.76), northGreen * 0.18);
  if (gWp.z > 20.0) skyCol1986 = mix(skyCol1986, vec3(1.05, 0.92, 0.74), clamp(corrLampGlow * 1.35, 0.0, 0.78));
  vec3 skyColRuin = mix(vec3(0.58, 0.64, 0.68), vec3(0.50, 0.62, 0.50), northGreen * 0.22);
  vec3 fbSky = mix(skyCol1986 * skyBase1986, skyColRuin * skyBaseRuin, uRuin);

  float abovePool = sstep(5.0, 8.0, gWp.x) * sstep(31.5, 28.5, gWp.x) * sstep(1.5, 5.5, gWp.z) * sstep(19.0, 14.5, gWp.z);
  vec3 bnc1986 = (vec3(0.30, 0.76, 0.80) * (0.50 + 0.70 * abovePool) * max(0.0, -gWn.y * 0.7 + 0.3)
                + vec3(0.84, 0.80, 0.72) * 0.44 * (0.5 + 0.5 * gWn.y)) * 1.18;
  vec3 bncRuin = vec3(0.46, 0.48, 0.44) * 0.70 * winFalloff * max(0.38, -gWn.y * 0.45 + 0.55);
  vec3 fbBounce = mix(bnc1986, bncRuin, uRuin);

  vec3 totalIrr = fbSky + fbBounce * uBounceOn;
  reflectedLight.indirectDiffuse = totalIrr * diffuseColor.rgb * RECIPROCAL_PI;
  float irrLum = dot(totalIrr, vec3(0.2126, 0.7152, 0.0722));
  reflectedLight.indirectSpecular *= clamp(irrLum * mix(0.42, 0.95, uIsGlazedTile) + 0.04, 0.02, 2.25);
}

// =====================================================================
// GLAZED-CERAMIC TILE WINDOW / SKYLIGHT / SPUTNIK SPECULAR STREAKS (INTERVENE.md #13, #32 & #34!)
// Strictly driven by shader roughnessFactor & perturbed tile normal (zero baked gloss!)
// Fixed double-attenuation so glazed wall/pilaster/pool/deck tiles catch crisp warm daylight streaks!
// =====================================================================
if (uIsGlazedTile > 0.5 && roughnessFactor < 0.78) {
  vec3 wTileN = normalize(vec3(
    dot(viewMatrix[0].xyz, normal),
    dot(viewMatrix[1].xyz, normal),
    dot(viewMatrix[2].xyz, normal)
  ));
  vec3 Vw = normalize(cameraPosition - gWp);
  float NdotV_t = max(dot(wTileN, Vw), 0.03);
  float F_glaze = 0.055 + 0.945 * pow(1.0 - NdotV_t, 4.4);
  float alphaR = max(0.025, roughnessFactor * roughnessFactor);
  float glazeMask = sstep(0.76, 0.28, roughnessFactor);

  // Representative-point GGX reflection of the 6 North portholes (warm daylight white + subtle natural tint!)
  vec3 portColor = mix(vec3(1.00, 0.98, 0.92) * 2.40, vec3(0.98, 0.92, 0.80) * 1.95, uRuin);
  vec3 streakAcc = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float cx = 4.5 + float(i) * 5.4;
    float winY0 = mix(2.75, 4.49, uVariant);
    vec3 pCenter = vec3(cx, winY0, 0.0);
    vec3 toP = pCenter - gWp;
    float dist = length(toP);
    if (dist >= 0.5) {
      vec3 L = toP / dist;
      float NdotL_t = dot(wTileN, L);
      if (NdotL_t > 0.01) {
        float apR = mix(1.95, 1.55, uVariant);
        float aPrime = clamp(alphaR + apR / (2.6 * dist), 0.045, 0.92);
        float a2 = aPrime * aPrime;
        vec3 H = normalize(L + Vw);
        float NdotH_t = max(dot(wTileN, H), 0.0);
        float denom = NdotH_t * NdotH_t * (a2 - 1.0) + 1.0;
        float D = a2 / (3.14159265 * denom * denom + 1e-4);
        float atten = 1.0 / (1.0 + 0.0085 * dist * dist);
        streakAcc += portColor * (min(D, 22.0) * F_glaze * NdotL_t * atten * 0.28);
      }
    }
  }
  // Variant B: overhead barrel-vault skylight strip reflections streaking down glazed wall, pilaster, deck & basin tiles!
  if (uVariant >= 0.5) {
    vec3 skyStripCol = mix(vec3(0.92, 0.97, 1.04) * 2.25, vec3(0.88, 0.90, 0.92) * 1.65, uRuin);
    for (int s = 0; s < 5; s++) {
      vec3 sPos = vec3(7.2 + float(s) * 5.4, 11.85, 10.15);
      vec3 toS = sPos - gWp;
      float dS = length(toS);
      vec3 Ls = toS / max(0.5, dS);
      float ndlS = dot(wTileN, Ls);
      if (ndlS > 0.01) {
        float aS = clamp(alphaR + 2.0 / (2.6 * dS), 0.055, 0.94);
        float aS2 = aS * aS;
        vec3 Hs = normalize(Ls + Vw);
        float ndhS = max(dot(wTileN, Hs), 0.0);
        float denS = ndhS * ndhS * (aS2 - 1.0) + 1.0;
        float Ds = aS2 / (3.14159265 * denS * denS + 1e-4);
        float attenS = 1.0 / (1.0 + 0.0065 * dS * dS);
        streakAcc += skyStripCol * (min(Ds, 18.0) * F_glaze * ndlS * attenS * 0.24);
      }
    }
  }
  // Subtle warm Sputnik ceiling reflections on glazed tiles in 1986 ONLY
  if (uRuin < 0.5) {
    vec3 lampCol = vec3(1.0, 0.86, 0.64) * (1.0 - uRuin * 2.0) * 1.45;
    for (int i = 0; i < 6; i++) {
      vec3 lPos = vec3(4.5 + float(i) * 5.4, 7.25, gWp.z > 10.0 ? 13.5 : 6.5);
      vec3 toL = lPos - gWp;
      float dL = length(toL);
      vec3 Ll = toL / max(0.3, dL);
      float ndlL = max(dot(wTileN, Ll), 0.0);
      if (ndlL > 0.01) {
        float aL = clamp(alphaR + 0.35 / (2.0 * dL), 0.05, 0.95);
        float aL2 = aL * aL;
        vec3 Hl = normalize(Ll + Vw);
        float ndhL = max(dot(wTileN, Hl), 0.0);
        float denL = ndhL * ndhL * (aL2 - 1.0) + 1.0;
        float Dl = aL2 / (3.14159265 * denL * denL + 1e-4);
        streakAcc += lampCol * (min(Dl, 20.0) * F_glaze * ndlL * (0.42 / (dL * dL + 1.5)));
      }
    }
  }
  float subFade = (uMatClass == 4 || uMatClass == 5) && gWp.y < 0.0 ? mix(0.22, 1.0, uRuin) : 1.0;
  // Tiny mosaic tesserae (uMatClass == 7) & East/West end walls (+/-X) scatter subtly without mirror glare blowout!
  float mosaicAtten = (uMatClass == 7) ? 0.10 : mix(1.0, 0.36, sstep(0.35, 0.85, abs(gWn.x)));
  reflectedLight.indirectSpecular += streakAcc * glazeMask * subFade * mosaicAtten;
}

// =====================================================================
// PHYSICALLY-TRACED 1986 SNELL REFRACTION (n=1.333) & WAVE-LOCKED CAUSTICS
// =====================================================================
float inUseWeight = (1.0 - uRuin);
if (inUseWeight > 0.01) {
  vec3 sunTo = normalize(uSunToInUse);

  // A. TRUE SNELL-REFRACTED UNDERWATER SUNLIGHT & WAVE-FOCUSED CAUSTICS (Pool Floor & Submerged Walls, y < 0.01)
  //    Suppresses un-refracted straight-through (n=1.0) DirectionalLight underwater in 1986 and replaces it with
  //    exact Snell refraction (n=1.333) bent & broken by the SAME physical poolWaveNormalAndCaustic field as water.js!
  if ((uMatClass == 4 || uMatClass == 5) && gWp.y < 0.01) {
    // Eliminate straight-through un-refracted n=1.0 projection underwater in 1986!
    reflectedLight.directDiffuse *= uRuin;
    reflectedLight.directSpecular *= uRuin;

    vec3 refr0 = refract(sunTo, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
    float depth = max(0.0, -gWp.y);
    vec3 pW0 = gWp - refr0 * (depth / max(0.15, -refr0.y));

    // Sample EXACT shared water surface normal & wave-curvature caustic focus at entry point!
    float waveCaus = 0.0;
    vec3 Nw = poolWaveNormalAndCaustic(pW0.xz, uTime, waveCaus);
    vec3 refrW = refract(sunTo, Nw, 1.0 / 1.333);
    float pathLen = depth / max(0.18, -refrW.y);
    vec3 pW = gWp - refrW * pathLen;

    // Smooth wall shadow check (refracted ray must enter through open water surface [5.5..30.5, 3.75..16.25])
    float inPool = sstep(5.40, 5.65, pW.x) * sstep(30.60, 30.35, pW.x)
                 * sstep(3.65, 3.90, pW.z) * sstep(16.35, 16.10, pW.z);

    // Porthole & mullion shadow evaluated at WAVE-DISPLACED Snell entry point pW -> sun patch is displaced,
    // compressed by n=1.333, dappled by exterior birch canopy, and broken into crisp cellular caustic filaments!
    float portVis = portholeRayMask(pW, sunTo);
    float canopyDapple = mix(0.82, 1.0, sstep(0.26, 0.74, fbmWorld(vec3(pW.x * 0.95 + uTime * 0.04, 1.4, pW.z * 0.95))));
    float cosIw = max(0.05, dot(-sunTo, Nw));
    float fresnelT = 1.0 - (0.02 + 0.98 * pow(1.0 - cosIw, 5.0));
    vec3 waterAtten = exp(-vec3(0.18, 0.030, 0.026) * pathLen);
    float facingSun = max(0.0, dot(gWn, -refrW));

    // Vivid high-contrast cellular caustic web (bright golden-aqua filaments pop against deep turquoise troughs, Concept v4!)
    float causFine = organicCaustic(pW.xz * 1.18 + Nw.xz * 1.38, uTime);
    float causticNet = mix(1.0, (0.14 + waveCaus * 1.46 + causFine * 1.88), uCausticsOn);
    reflectedLight.directDiffuse += diffuseColor.rgb * vec3(0.96, 1.50, 1.34) * waterAtten
      * (3.25 * causticNet * portVis * canopyDapple * inPool * facingSun * fresnelT * inUseWeight);
  }

  // B. SPECULARLY REFLECTED WATER CAUSTICS ON BARREL VAULT, RIBS, SOUTH & EAST WALLS (locked to same wave field!)
  // Accounts for real +/-14 deg rippled water facet slopes fanning reflected sunbeams upward onto the curved barrel vault!
  if (uCausticsOn > 0.5 && (uMatClass == 1 || uMatClass == 2 || uMatClass == 7 || uMatClass == 8) && gWp.y > 2.2) {
    vec3 reflDir = normalize(vec3(sunTo.x * 0.85, -sunTo.y * 1.82, sunTo.z * 0.65));
    if (reflDir.y > 0.12) {
      float tUp = gWp.y / reflDir.y;
      vec3 pWater = gWp - reflDir * tUp;
      float inPoolX = sstep(3.6, 6.2, pWater.x) * sstep(32.4, 29.8, pWater.x);
      float inPoolZ = sstep(2.4, 4.8, pWater.z) * sstep(17.8, 15.2, pWater.z);
      float portV = 0.44 * portholeRayMask(pWater, sunTo)
                  + 0.28 * portholeRayMask(pWater + vec3(0.85, 0.0, 0.75), sunTo)
                  + 0.28 * portholeRayMask(pWater - vec3(0.85, 0.0, 0.75), sunTo);
      float facingWater = clamp(dot(gWn, -reflDir) * 1.10 + 0.32, 0.0, 1.0);
      float vaultWaveCaus = 0.0;
      vec3 NwVault = poolWaveNormalAndCaustic(pWater.xz, uTime, vaultWaveCaus);
      float causVault = vaultWaveCaus * 0.96 + organicCaustic(pWater.xz * 0.86 + NwVault.xz * 0.92, uTime * 0.90) * 0.94;
      float distAtten = 1.0 / (1.0 + 0.0024 * tUp * tUp);
      // Soft shoulder so vault caustics shimmer warmly in golden sunlight without blowing out springing beam!
      float strength = inPoolX * inPoolZ * (0.28 + 0.72 * portV) * facingWater * distAtten * inUseWeight;
      reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.48, 1.26, 0.80) * (causVault * 1.58 * strength);
    }
  }
}

// =====================================================================
// REAL PLANAR SCENE REFLECTIONS ON GLAZED CERAMIC DECK & WET MARGINS (BOTH 1986 & RUIN!)
// Uses live reflDeckRT rendered at planeY = 0.30 — restores glazed ceramic tile reflections + wet sheen!
// =====================================================================
if (uMatClass == 3 && uDeckReflOn > 0.5 && gWn.y > 0.75) {
  vec2 ndcD = (vClipPos.xy / max(0.001, vClipPos.w)) * 0.5 + 0.5;
  // Crisp ceramic tile grout & hand-laid per-tile micro-tilt distortion (glaze reflects, recessed matte grout does not!)
  vec2 tileCell = abs(fract(gWp.xz * 2.0) - 0.5);
  float groutMask = sstep(0.45, 0.492, max(tileCell.x, tileCell.y));
  vec2 tileId = floor(gWp.xz * 2.0);
  vec2 tileTilt = (vec2(hash31(vec3(tileId, 1.7)), hash31(vec3(tileId, 5.3))) - 0.5) * 0.0085;
  float glazeAlive = clamp((1.0 - groutMask) * (1.0 - causalDust * 0.78 - causalMold * 0.68), 0.0, 1.0);
  float baseGlaze = glazeAlive * mix(0.84, 0.34, uRuin);
  float reflMask = max(baseGlaze, deckFilmWet * (1.0 - groutMask * 0.45));
  if (reflMask > 0.03) {
    vec2 microPerturb = tileTilt * (1.0 - deckFilmWet * 0.65)
                      + vec2(nFine - 0.5, nMid - 0.5) * mix(0.0065, 0.0018, deckFilmWet)
                      + vec2(groutMask * 0.005, groutMask * 0.005);
    vec2 rUV = clamp(vec2(ndcD.x, 1.0 - ndcD.y) + microPerturb, vec2(0.003), vec2(0.997));

    // Roughness-aware 5-tap reflection filter: crisp glazed ceramic reflections + mirror-sharp wet margins!
    float blurR = mix(0.0052, 0.0010, sstep(0.08, 0.80, deckFilmWet));
    vec3 deckRefl = texture2D(uDeckReflMap, rUV).rgb * 0.44
                  + texture2D(uDeckReflMap, clamp(rUV + vec2(blurR, 0.0), vec2(0.003), vec2(0.997))).rgb * 0.14
                  + texture2D(uDeckReflMap, clamp(rUV - vec2(blurR, 0.0), vec2(0.003), vec2(0.997))).rgb * 0.14
                  + texture2D(uDeckReflMap, clamp(rUV + vec2(0.0, blurR), vec2(0.003), vec2(0.997))).rgb * 0.14
                  + texture2D(uDeckReflMap, clamp(rUV - vec2(0.0, blurR), vec2(0.003), vec2(0.997))).rgb * 0.14;

    vec3 viewDirW = normalize(cameraPosition - gWp);
    float NdotVW = max(dot(gWn, viewDirW), 0.03);
    float fresnelWet = 0.065 + 0.935 * pow(1.0 - NdotVW, 3.4);
    float reflWeight = clamp(fresnelWet * reflMask * mix(0.96, 1.08, uRuin) + reflMask * reflMask * mix(0.12, 0.08, uRuin), 0.0, 0.86);

    // Energy-conserving glazed ceramic + thin water film reflection over deck tiles
    reflectedLight.directDiffuse *= (1.0 - reflWeight * 0.56);
    reflectedLight.indirectDiffuse *= (1.0 - reflWeight * 0.60);
    reflectedLight.indirectSpecular += deckRefl * reflWeight;
  }
}
`);
  };
  return mat;
}

export function createMaterials(THREE) {
  SHARED_UNIFORMS.uSunToInUse.value = new THREE.Vector3(...normalize3(SPEC.lighting.inuse.sunTo));
  SHARED_UNIFORMS.uSunToRuin.value  = new THREE.Vector3(...normalize3(SPEC.lighting.ruin.sunTo));
  SHARED_UNIFORMS.uGIScales.value   = new THREE.Vector4(
    BAKED_GI.scales.inuseSky,
    BAKED_GI.scales.inuseBounce,
    BAKED_GI.scales.ruinSky,
    BAKED_GI.scales.ruinBounce
  );

  const blackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  blackTex.needsUpdate = true;
  SHARED_UNIFORMS.uDeckReflMap.value = blackTex;
  SHARED_UNIFORMS.uDeckReflOn.value = 0.0;

  if (BAKED_GI.available && BAKED_GI.inuseSkyUri) {
    SHARED_UNIFORMS.uHasBakedGI.value = 1.0;
    const giOpts = { linear: true, flipY: false, repeat: false, anisotropy: 4 };
    SHARED_UNIFORMS.uInUseSkyMap.value    = loadEmbeddedTexture(THREE, BAKED_GI.inuseSkyUri, giOpts);
    SHARED_UNIFORMS.uInUseBounceMap.value = loadEmbeddedTexture(THREE, BAKED_GI.inuseBounceUri, giOpts);
    SHARED_UNIFORMS.uRuinSkyMap.value     = loadEmbeddedTexture(THREE, BAKED_GI.ruinSkyUri, giOpts);
    SHARED_UNIFORMS.uRuinBounceMap.value  = loadEmbeddedTexture(THREE, BAKED_GI.ruinBounceUri, giOpts);
  } else {
    SHARED_UNIFORMS.uHasBakedGI.value = 0.0;
    SHARED_UNIFORMS.uInUseSkyMap.value = blackTex;
    SHARED_UNIFORMS.uInUseBounceMap.value = blackTex;
    SHARED_UNIFORMS.uRuinSkyMap.value = blackTex;
    SHARED_UNIFORMS.uRuinBounceMap.value = blackTex;
  }

  // Load RTX 5090 CUDA Stackable Volumetric 3D PBR Texture Sets (INTERVENE.md #17 & #17b)
  const volLinOpts = { linear: true, repeat: true, anisotropy: 8 };
  const volAlbOpts = { linear: true, repeat: true, anisotropy: 8 }; // decoded manually via pow(2.2) in shader!
  SHARED_UNIFORMS.uWallPeelAlb.value   = loadEmbeddedTexture(THREE, VOL_TEXTURES.wall_peel_alb, volAlbOpts);
  SHARED_UNIFORMS.uWallPeelNrm.value   = loadEmbeddedTexture(THREE, VOL_TEXTURES.wall_peel_nrm, volLinOpts);
  SHARED_UNIFORMS.uWallPeelRma.value   = loadEmbeddedTexture(THREE, VOL_TEXTURES.wall_peel_rma, volLinOpts);
  SHARED_UNIFORMS.uFloorGrimeAlb.value = loadEmbeddedTexture(THREE, VOL_TEXTURES.floor_grime_alb, volAlbOpts);
  SHARED_UNIFORMS.uFloorGrimeNrm.value = loadEmbeddedTexture(THREE, VOL_TEXTURES.floor_grime_nrm, volLinOpts);
  SHARED_UNIFORMS.uFloorGrimeRma.value = loadEmbeddedTexture(THREE, VOL_TEXTURES.floor_grime_rma, volLinOpts);
  SHARED_UNIFORMS.uDebrisAlb.value     = loadEmbeddedTexture(THREE, VOL_TEXTURES.debris_alb, volAlbOpts);
  SHARED_UNIFORMS.uDebrisNrm.value     = loadEmbeddedTexture(THREE, VOL_TEXTURES.debris_nrm, volLinOpts);
  SHARED_UNIFORMS.uDebrisRma.value     = loadEmbeddedTexture(THREE, VOL_TEXTURES.debris_rma, volLinOpts);

  const wallTileTex = makeTileTextures(THREE, {
    size: 512, tiles: 8, baseRGB: [222, 232, 228], varRGB: [10, 10, 10], groutRGB: [152, 166, 162], speckle: 3,
    tileRough: 0.13, roughVar: 0.09, groutRough: 0.94, tiltAmp: 0.052,
  });
  const deckTileTex = makeTileTextures(THREE, {
    size: 512, tiles: 8, baseRGB: [194, 206, 200], varRGB: [12, 12, 11], groutRGB: [128, 140, 136], speckle: 5,
    tileRough: 0.22, roughVar: 0.12, groutRough: 0.95, tiltAmp: 0.042,
  });
  const poolWallTex = makeTileTextures(THREE, {
    size: 512, tiles: 16, baseRGB: [172, 214, 220], varRGB: [16, 14, 14], groutRGB: [110, 152, 158], speckle: 3,
    tileRough: 0.12, roughVar: 0.08, groutRough: 0.94, tiltAmp: 0.048,
  });
  const poolFloorTex = makePoolFloorTexture(THREE);
  const plasterTex = makePlasterTextures(THREE, [224, 230, 224], 9);
  const concreteTex = makePlasterTextures(THREE, [212, 218, 212], 12);
  const gutterTex = makeGutterTexture(THREE);
  const blockNumTex = makeBlockNumbersTexture(THREE);
  const blockNumRuinTex = makeBlockNumbersRuinTexture(THREE);

  const mosaicMap = loadEmbeddedTexture(THREE, MOSAIC_URI, { repeat: false, anisotropy: 8 });
  const barkMap = loadEmbeddedTexture(THREE, BIRCH_BARK_URI, { repeat: true, anisotropy: 8 });
  const leafMap = loadEmbeddedTexture(THREE, BIRCH_LEAF_URI, { repeat: false, anisotropy: 8 });

  const mats = {};

  mats.vaultConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: plasterTex.map, bumpMap: plasterTex.bumpMap, bumpScale: 0.015,
    color: 0xf4f7f2, roughness: 0.84, metalness: 0.0,
  }), 1, true);

  mats.vaultRib = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, bumpMap: concreteTex.bumpMap, bumpScale: 0.018,
    color: 0xedf2ec, roughness: 0.80, metalness: 0.0,
  }), 1, true);

  mats.columnConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, bumpMap: concreteTex.bumpMap, bumpScale: 0.016,
    color: 0xeff4ef, roughness: 0.78, metalness: 0.0,
  }), 2, true);

  mats.portholeConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, bumpMap: concreteTex.bumpMap, bumpScale: 0.014,
    color: 0xf3f7f2, roughness: 0.76, metalness: 0.0,
  }), 2, true);

  mats.wallPlaster = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: plasterTex.map, bumpMap: plasterTex.bumpMap, bumpScale: 0.016,
    color: 0xeaf0ea, roughness: 0.82, metalness: 0.0,
  }), 2, true);

  mats.wallTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: wallTileTex.map, normalMap: wallTileTex.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: wallTileTex.roughnessMap, roughness: 1.0, color: 0xf0f6f3, metalness: 0.0,
  }), 2, true, true);

  mats.deckTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: deckTileTex.map, normalMap: deckTileTex.normalMap, normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: deckTileTex.roughnessMap, roughness: 1.0, color: 0xeaf0eb, metalness: 0.0,
  }), 3, true, true);

  mats.poolFloorTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: poolFloorTex.map, bumpMap: poolFloorTex.bumpMap, bumpScale: 0.012,
    roughnessMap: poolFloorTex.roughnessMap, roughness: 1.0, color: 0xffffff, metalness: 0.0,
  }), 4, true, true);

  mats.poolWallTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: poolWallTex.map, normalMap: poolWallTex.normalMap, normalScale: new THREE.Vector2(0.80, 0.80),
    roughnessMap: poolWallTex.roughnessMap, roughness: 1.0, color: 0xffffff, metalness: 0.0,
  }), 5, true, true);

  mats.cosmicMosaic = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: mosaicMap, bumpMap: poolFloorTex.bumpMap, bumpScale: 0.010,
    color: 0xffffff, roughness: 0.24, metalness: 0.06,
  }), 7, true, true);

  mats.towerConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, bumpMap: concreteTex.bumpMap, bumpScale: 0.014,
    color: 0xe3ebe6, roughness: 0.74, metalness: 0.0,
  }), 8, true);

  mats.poolCoping = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: wallTileTex.map, normalMap: wallTileTex.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: wallTileTex.roughnessMap, roughness: 1.0, color: 0x6eaeb0, metalness: 0.0,
  }), 0, false, true);

  // UV2-BAKED turquoise glazed ceramic pilasters along South arcade (samples TRUE RTX 5090 skylight+porthole GI!)
  mats.pilasterTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: wallTileTex.map, normalMap: wallTileTex.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: wallTileTex.roughnessMap, roughness: 1.0, color: 0x74b8bc, metalness: 0.0,
  }), 2, true, true);

  // Clean translucent architectural vestibule door glass (1986) — NO tile texture! Reveals real 8.2m 3D corridor depth behind! (INTERVENE #46 & #47!)
  mats.vestibuleDoor = new THREE.MeshPhysicalMaterial({
    color: 0xd8eae8, transparent: true, opacity: 0.14,
    roughness: 0.08, metalness: 0.02, reflectivity: 0.72,
    depthWrite: false, side: THREE.DoubleSide,
  });

  // Far corridor frosted end-window (luminous cool daylight horizon at z=28.2m giving unmistakable 3D perspective depth!)
  mats.corridorFarWindow = new THREE.MeshBasicMaterial({
    color: 0xc8dcd8,
  });
  mats.corridorFarWindow.onBeforeCompile = (shader) => {
    shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uRuin;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      diffuseColor.rgb = mix(vec3(1.45, 1.56, 1.54), vec3(0.76, 0.84, 0.80), uRuin);`);
  };

  mats.gutterGrate = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: gutterTex, color: 0xd0dcd8, roughness: 0.52, metalness: 0.08,
  }), 3, false);

  mats.startingBlockBase = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, color: 0xdfe7e3, roughness: 0.52, metalness: 0.0,
  }), 2, true);

  mats.startingBlockTop = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, color: 0x458b94, roughness: 0.68, metalness: 0.0,
  }), 9, true);

  // Route ALL secondary interior items through GI-aware shading so ZERO items glow artificially in dark Ruin!
  mats.blockNumbers = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: blockNumTex, roughness: 0.42, metalness: 0.08,
  }), 0, false);

  // INTERVENE.md #27 & #28: Oxidized, blistered, peeling & completely illegible lane number plates in Ruin!
  mats.blockNumbersRuin = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: blockNumRuinTex.map, bumpMap: blockNumRuinTex.bumpMap, bumpScale: 0.0012,
    roughnessMap: blockNumRuinTex.roughnessMap, roughness: 1.0, metalness: 0.04,
  }), 0, false);

  mats.benchWood = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: concreteTex.map, color: 0xd8d3c4, roughness: 0.72, metalness: 0.0,
  }), 0, true);

  mats.doorDark = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x26393c, roughness: 0.65, metalness: 0.1,
  }), 2, true);

  mats.rubberTread = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x1e3034, roughness: 0.86, metalness: 0.0,
  }), 0, false);

  mats.steelFrame = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x5c6b6d, roughness: 0.44, metalness: 0.72,
  }), 6, false);

  mats.steelChrome = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xcbd5d6, roughness: 0.22, metalness: 0.90,
  }), 6, false);

  mats.brassMetal = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x9c885c, roughness: 0.32, metalness: 0.85,
  }), 6, false);

  mats.radiatorMetal = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xa2b6b2, roughness: 0.48, metalness: 0.35,
  }), 6, false);

  mats.lifeguardRed = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xc24833, roughness: 0.52, metalness: 0.0,
  }), 9, true);

  // Sputnik opalescent glass globes (GI-aware + emissive dynamically controlled by state!)
  mats.lampGlobe = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xe6eee9,
    emissive: new THREE.Color(1.0, 0.82, 0.58),
    emissiveIntensity: 1.65,
    roughness: 0.32,
    metalness: 0.0,
  }), 0, false);

  mats.laneFloatRed   = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({ color: 0xc63c2c, roughness: 0.42, metalness: 0.0 }), 0, false);
  mats.laneFloatWhite = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({ color: 0xedf2ef, roughness: 0.42, metalness: 0.0 }), 0, false);
  mats.laneFloatBlue  = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({ color: 0x1c6596, roughness: 0.42, metalness: 0.0 }), 0, false);

  mats.glassClean = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, transparent: true, opacity: 0.06,
    roughness: 0.04, metalness: 0.02, reflectivity: 0.68,
    depthWrite: false, side: THREE.DoubleSide,
  });
  mats.glassDirty = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x5c6e68, transparent: true, opacity: 0.28,
    roughness: 0.42, metalness: 0.12,
    depthWrite: false, side: THREE.DoubleSide,
  }), 0, false);

  // Ruin debris (GI-aware muted weathered plaster & glass shards — ZERO glowing white confetti!)
  mats.glassShard = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x627c7a, transparent: true, opacity: 0.68,
    roughness: 0.18, metalness: 0.22, side: THREE.DoubleSide,
  }), 0, false);
  mats.plasterFlake = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x8e968e, roughness: 0.92, metalness: 0.0,
  }), 0, false);
  // 3D Hero Fallen Silver Birch Leaves on Deck & Pool Basin (uses real birch leaf cutout + warm ochre/russet vertex tint!)
  mats.fallenLeaf = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: leafMap, color: 0x9c7b3c, alphaTest: 0.34,
    roughness: 0.72, metalness: 0.0, side: THREE.DoubleSide,
  }), 0, false);

  mats.exteriorConcrete = new THREE.MeshStandardMaterial({
    color: 0x454e4c, roughness: 0.92, metalness: 0.0, shadowSide: THREE.DoubleSide,
  });

  // Natural woodland forest floor outside (lush Ukrainian meadow/moss/fern humus + true distance aerial perspective!)
  mats.exteriorGround = new THREE.MeshStandardMaterial({ color: 0x3b4d30, roughness: 0.95, metalness: 0.0 });
  mats.exteriorGround.onBeforeCompile = (shader) => {
    shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vExtWp;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvExtWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uRuin;
varying vec3 vExtWp;
float extH(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float extN(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(extH(i),extH(i+vec2(1,0)),f.x),mix(extH(i+vec2(0,1)),extH(i+vec2(1,1)),f.x),f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float gn1 = extN(vExtWp.xz * 0.24);
float gn2 = extN(vExtWp.xz * 1.15 + vec2(4.1, 7.3));
float gn3 = extN(vExtWp.xz * 4.20 + vec2(9.2, 2.7));
float patchM = gn1 * 0.52 + gn2 * 0.30 + gn3 * 0.18;
// Dappled sunlit woodland grass glades vs calm desaturated natural forest floor (INTERVENE #40!)
float dapple = smoothstep(0.32, 0.74, extN(vExtWp.xz * 0.44 + vec2(3.1, 1.7)) * 0.65 + gn2 * 0.35);
vec3 parkLawn = mix(vec3(0.056, 0.068, 0.044), vec3(0.118, 0.138, 0.088), patchM);
vec3 wildFloor = mix(vec3(0.046, 0.054, 0.036), vec3(0.088, 0.102, 0.068), patchM);
vec3 leafLitter = vec3(0.092, 0.082, 0.056);
wildFloor = mix(wildFloor, leafLitter, smoothstep(0.56, 0.85, gn2 * 0.6 + gn3 * 0.4) * 0.46);
diffuseColor.rgb = mix(parkLawn, wildFloor, uRuin) * (0.64 + 0.54 * dapple);`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
vec3 extSky = mix(vec3(0.46, 0.50, 0.48) * 0.68, vec3(0.32, 0.36, 0.34) * 0.58, uRuin);
reflectedLight.indirectDiffuse += diffuseColor.rgb * extSky * RECIPROCAL_PI;`)
      .replace('#include <dithering_fragment>', `
// Calm natural woodland atmospheric perspective strictly beyond z < -11m (never neon green!)
float dGnd = max(0.0, -vExtWp.z - 11.0);
float gHaze = 1.0 - exp(-dGnd * 0.024);
vec3 gHazeCol = mix(vec3(0.14, 0.16, 0.14), vec3(0.10, 0.12, 0.11), uRuin);
gl_FragColor.rgb = mix(gl_FragColor.rgb, gHazeCol, gHaze * 0.56);
#include <dithering_fragment>`);
  };

  // Silver birch bark (vertex-colored dark base -> papery white upper trunk + natural woodland bounce!)
  mats.birchBark = new THREE.MeshStandardMaterial({
    map: barkMap, color: 0xf0f4e8, roughness: 0.82, metalness: 0.0, vertexColors: true,
  });
  mats.birchBark.onBeforeCompile = (shader) => {
    shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBarkN;\nvarying vec3 vBarkWp;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvBarkWp = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvBarkN = normalize(mat3(modelMatrix) * objectNormal);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uRuin;\nvarying vec3 vBarkN;\nvarying vec3 vBarkWp;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
vec3 bn = normalize(vBarkN);
float upH = clamp(bn.y * 0.5 + 0.5, 0.0, 1.0);
float heightVis = smoothstep(0.0, 4.5, vBarkWp.y);
// Organic dappled canopy shadow bands across silver birch trunks + calm woodland bounce
float trunkDapple = 0.52 + 0.48 * sin(vBarkWp.x * 0.95 + vBarkWp.y * 1.15 + vBarkWp.z * 0.72);
float depthShade = exp(-max(0.0, -vBarkWp.z - 4.0) * 0.038);
vec3 skyFill = mix(vec3(0.54, 0.64, 0.62) * 0.80, vec3(0.40, 0.48, 0.46) * 0.74, uRuin);
vec3 gndBounce = mix(vec3(0.18, 0.26, 0.16) * 0.58, vec3(0.13, 0.19, 0.12) * 0.52, uRuin);
vec3 outdoorIrr = mix(gndBounce, skyFill, 0.40 + 0.60 * upH) * (0.48 + 0.52 * heightVis) * (0.64 + 0.40 * trunkDapple) * (0.50 + 0.50 * depthShade);
reflectedLight.indirectDiffuse += diffuseColor.rgb * outdoorIrr * RECIPROCAL_PI;`)
      .replace('#include <dithering_fragment>', `
float dBark = max(0.0, -vBarkWp.z - 10.5);
float bHaze = 1.0 - exp(-dBark * 0.028);
vec3 bHazeCol = mix(vec3(0.13, 0.19, 0.16), vec3(0.10, 0.14, 0.12), uRuin);
gl_FragColor.rgb = mix(gl_FragColor.rgb, bHazeCol, bHaze * 0.62);
#include <dithering_fragment>`);
  };

  const makeLeafMat = (tintHex, isRuinLeaf) => {
    const m = new THREE.MeshStandardMaterial({
      map: leafMap,
      color: tintHex,
      alphaTest: 0.30,
      roughness: 0.62,
      metalness: 0.0,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    m.userData.isWindLeaf = true;
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = SHARED_UNIFORMS.uTime;
      shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
      shader.uniforms.uSunToInUse = SHARED_UNIFORMS.uSunToInUse;
      shader.uniforms.uSunToRuin = SHARED_UNIFORMS.uSunToRuin;
      shader.vertexShader = 'uniform float uTime;\nvarying vec3 vLeafWp;\nvarying vec3 vLeafN;\n' + shader.vertexShader
        .replace('#include <begin_vertex>', `#include <begin_vertex>
        float sway = sin(uTime * 1.15 + position.x * 0.72 + position.y * 0.55) * 0.075;
        float flutter = cos(uTime * 2.4 + position.z * 1.3 + position.y * 1.1) * 0.025;
        transformed.x += sway;
        transformed.z += flutter;`)
        .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vLeafWp = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vLeafN = normalize(mat3(modelMatrix) * objectNormal);`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform float uRuin;
uniform vec3 uSunToInUse;
uniform vec3 uSunToRuin;
varying vec3 vLeafWp;
varying vec3 vLeafN;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
// Megascans/SpeedTree PBR forest-green calibration (INTERVENE #40!):
// Eliminates triple-stacked leafMap * tint * vertexColor saturation!
// Preserves 3D crown luminance gradient while calibrating to muted earthy olive-sage (Hue ~84 deg, Sat ~25-30%) + subtle +/-4 deg organic hue shift!
float lLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
float hueVar = sin(vLeafWp.x * 1.9 + vLeafWp.y * 2.3 + vLeafWp.z * 1.7) * 0.5 + 0.5;
vec3 oliveWarm = vec3(0.145, 0.172, 0.094); // sunlit young olive-sage birch leaf
vec3 oliveCool = vec3(0.105, 0.132, 0.088); // shaded/older muted forest birch leaf
vec3 targetChroma = mix(oliveCool, oliveWarm, hueVar);
vec3 desatLeaf = mix(vec3(lLum), diffuseColor.rgb, 0.24);
diffuseColor.rgb = mix(desatLeaf, targetChroma * (0.58 + 1.32 * lLum), 0.74) * mix(0.84, 0.80, uRuin);`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
// Calm, photographic Ukrainian silver-birch canopy + waxy cuticle sky reflection + gentle warm-olive backlit SSS (INTERVENE #40!)
vec3 sunToL = normalize(mix(uSunToInUse, uSunToRuin, uRuin));
vec3 ln = normalize(vLeafN);
vec3 viewL = normalize(cameraPosition - vLeafWp);
float sunWrap = clamp(dot(ln, -sunToL) * 0.55 + 0.45, 0.0, 1.0);
float upWrap = clamp(ln.y * 0.5 + 0.5, 0.0, 1.0);
float backlit = pow(max(dot(viewL, sunToL), 0.0), 2.4);
float heightSun = smoothstep(1.2, 8.5, vLeafWp.y);
float forestDepth = exp(-max(0.0, -vLeafWp.z - 4.5) * 0.044);
vec3 deepShadeCol = mix(vec3(0.040, 0.050, 0.036), vec3(0.032, 0.040, 0.030), uRuin);
vec3 sssCol = mix(vec3(0.42, 0.46, 0.24) * 0.68, vec3(0.36, 0.39, 0.20) * 0.64, uRuin);
vec3 skyAmb = mix(vec3(0.28, 0.32, 0.30) * 0.76, vec3(0.22, 0.26, 0.25) * 0.74, uRuin);
vec3 canopyIrr = mix(deepShadeCol, skyAmb, upWrap * 0.70 + 0.30) * (0.48 + 0.52 * heightSun)
               + sssCol * (0.16 + 0.84 * backlit * sunWrap) * (0.40 + 0.60 * heightSun) * (0.55 + 0.45 * forestDepth);
// Subtle waxy dielectric cuticle sky sheen (natural birch foliage, never chalky/frosted!)
float fCuticle = 0.04 + 0.26 * pow(1.0 - max(dot(abs(ln), viewL), 0.05), 3.8);
vec3 skySheen = mix(vec3(0.24, 0.28, 0.32), vec3(0.20, 0.23, 0.26), uRuin) * fCuticle * (0.45 + 0.55 * upWrap);
reflectedLight.directDiffuse *= (0.48 + 0.68 * sunWrap) * (0.55 + 0.45 * forestDepth);
reflectedLight.indirectDiffuse += diffuseColor.rgb * canopyIrr * RECIPROCAL_PI + skySheen * 0.14;`)
        .replace('#include <dithering_fragment>', `
float dLeaf = max(0.0, -vLeafWp.z - 12.0);
float lHaze = 1.0 - exp(-dLeaf * 0.022);
vec3 lHazeCol = mix(vec3(0.11, 0.13, 0.12), vec3(0.08, 0.10, 0.09), uRuin);
gl_FragColor.rgb = mix(gl_FragColor.rgb, lHazeCol, lHaze * 0.44);
#include <dithering_fragment>`);
    };
    return m;
  };
  mats.birchLeafInUse = makeLeafMat(0x889476, false);
  mats.birchLeafRuin  = makeLeafMat(0x748066, true);

  return { mats, leafMap };
}

export function attachSwayingLeafShadows(THREE, foliageMeshes, leafMap) {
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: leafMap,
    alphaTest: 0.34,
    side: THREE.DoubleSide,
  });
  depthMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = SHARED_UNIFORMS.uTime;
    shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      float sway = sin(uTime * 1.15 + position.x * 0.72 + position.y * 0.55) * 0.075;
      float flutter = cos(uTime * 2.4 + position.z * 1.3 + position.y * 1.1) * 0.025;
      transformed.x += sway;
      transformed.z += flutter;`
    );
  };
  for (const mesh of foliageMeshes) {
    mesh.customDepthMaterial = depthMat;
  }
}
