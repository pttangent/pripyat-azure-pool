import {dialTexture} from './clock.js';
import {applySurfaces} from './surfaces.js';
import {impactGLSL} from './weather.js';
import {glazing,canopy} from './transmission.js';
import {floatColors} from './lane_ropes.js';
import {faceY,faceZ,risers} from './shower.js';
import {frostedGlass} from "./frosted.js";
import {ceramicGLSL,ceramics,basinGlaze} from './ceramic.js';
import {dryLeafMaps} from './windfall.js';
import {reededGlass} from './reeded.js';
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
  uRain:{value:0}, uWet:{value:0},
  uTime: { value: 12.0 },
  uDeckCharts:{value:null},
  uRuin: { value: 0.0 },
  uVariant: { value: SPEC.variant === 'A' ? 0.0 : 1.0 },
  uBounceOn: { value: 1.0 },
  uCausticsOn: { value: 1.0 },
  uHasBakedGI: { value: 0.0 },
  uDeckSun:{value:null},
  uPoolSun: {value:null}, uSunBounds:{value:null},
  uSunMatrix: {value:null},
  uIncidentSun: {value:null},
  uSunToInUse: { value: null },
  uSunToRuin: { value: null },
  uInUseSkyMap: { value: null },
  uInUseBounceMap: { value: null },
  uRuinSkyMap: { value: null },
  uRuinBounceMap: { value: null },
  uGIScales: { value: null },
  uDeckVP:{value:null},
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
    continuous = false, size = 512, tiles = 8, baseRGB, varRGB, groutRGB, speckle = 4,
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
  const gap = continuous ? 0 : Math.max(2.0, step * 0.048);
  const bevel = continuous ? 0 : Math.max(2.0, step * 0.055);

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
      if(continuous) ctxR.fillRect(x0,y0,w,w);
      else ctxR.fillRect(x0 + 0.5, y0 + 0.5, w - 1.0, w - 1.0);

      // Hand-laid tile micro-tilt (+/- ~1.5 deg) so window streaks facet authentically across tiles!
      tileTiltX[ty * tiles + tx] = (h3 - 0.5) * 2.0 * tiltAmp;
      tileTiltY[ty * tiles + tx] = (h4 - 0.5) * 2.0 * tiltAmp;
    }
  }

  // Generate crisp tangent-space normal map: recessed grout joint + beveled ceramic lip + subtle per-tile tilt & kiln wave
  const halfGap = gap * 0.5;
  for (let py = 0; py < size; py++) {
    const ty = Math.min(tiles - 1, Math.floor(py / step));
    const ly = py + .5 - ty * step;
    for (let px = 0; px < size; px++) {
      const tx = Math.min(tiles - 1, Math.floor(px / step));
      const lx = px + .5 - tx * step;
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
    const lx=px%step+.5, ly=py%step+.5;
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
  const normalMap = new THREE.CanvasTexture(cNorm);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.anisotropy = 8;

  if(opts.packGlaze){
    const packed=glazeTexture(THREE,img.data,roughImg.data,size,size);
    packed.wrapS=packed.wrapT=THREE.RepeatWrapping;
    return {map:packed,normalMap};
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

  return { map, roughnessMap, normalMap };
}

function glazeTexture(THREE,pixels,rough,w,h){
  // Store linear glaze roughness in the unused alpha of the opaque
  // basin tiles. Upload bytes directly to avoid canvas premultiplication.
  for(let i=0;i<pixels.length;i+=4)pixels[i+3]=rough[i];
  const map=new THREE.DataTexture(new Uint8Array(pixels.buffer),w,h);
  map.colorSpace=THREE.SRGBColorSpace;
  map.flipY=true;
  map.magFilter=THREE.LinearFilter;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.generateMipmaps=true;
  map.anisotropy=8;
  map.needsUpdate=true;
  return map;
}

// 250 mm glazed ceramic pool floor with 6 dark-cobalt Olympic lane lines + per-tile roughnessMap & grout recess!
function makePoolFloorTexture(THREE) {
  const w = 1000, h = 500;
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

  const nx = 100, ny = 50;
  const dx = w / nx, dy = h / ny;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const rnd = hash2(ix * 7.3, iy * 13.1);
      const rnd2 = hash2(ix * 31.7 + 2.1, iy * 19.3 + 5.4);
      const r = Math.round(basinGlaze.floor[0] + (rnd - 0.5) * 22);
      const g = Math.round(basinGlaze.floor[1] + (rnd - 0.5) * 20);
      const b = Math.round(basinGlaze.floor[2] + (rnd - 0.5) * 18);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(ix*dx, iy*dy, dx, dy);
      const rv = Math.round((0.12 + rnd2 * 0.14) * 255);
      ctxR.fillStyle = `rgb(${rv},${rv},${rv})`;
      ctxR.fillRect(ix*dx, iy*dy, dx, dy);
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

  const map=glazeTexture(THREE,ctx.getImageData(0,0,w,h).data,ctxR.getImageData(0,0,w,h).data,w,h);
  const bumpMap = new THREE.CanvasTexture(cb);
  bumpMap.anisotropy = 4;
  return { map, bumpMap };
}

// One repeat per lay of a three-strand line. Both ends of the height
// field wrap so the relief remains continuous through the hanging coil.
function ropeTexture(THREE) {
  const c=makeCanvas(128,128), ctx=c.getContext('2d'), img=ctx.createImageData(128,128);
  for(let y=0;y<128;y++) for(let x=0;x<128;x++) {
    const a=2*Math.PI*(x+y)/128;
    const strand=Math.pow(Math.abs(Math.cos(1.5*a)),0.44);
    const fiber=Math.cos(a*27+2*Math.sin(y*Math.PI/64));
    const i=(y*128+x)*4;
    const v=108+125*strand+10*fiber+10*hash2(x,y);
    img.data.set([v,v,v,255],i);
  }
  ctx.putImageData(img,0,0);
  const tex=new THREE.CanvasTexture(c);
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  tex.anisotropy=8;
  return tex;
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
const slotBounds=key=>SPEC.annexRoof[key].map(v=>v.toFixed(5)).join(',');
const WORLD_TRACE_GLSL = /* glsl */`
${ceramicGLSL}
float openingDistance(vec2 p) {
  const vec4 rear=vec4(${slotBounds('rear')});
  const vec4 front=vec4(${slotBounds('front')});
  return min(length(max(abs(p-rear.xy)-rear.zw,0.)),
             length(max(abs(p-front.xy)-front.zw,0.)));
}
uniform float uRain,uWet;
uniform float uTime;
uniform float uRuin;
uniform float uVariant; // 0.0 = Variant A (Arched Windows), 1.0 = Variant B (Portholes + Vault Skylight)
uniform float uBounceOn;
uniform float uCausticsOn;
uniform float uHasBakedGI;
uniform sampler2D uDeckSun;
uniform sampler2D uPoolSun;
uniform vec4 uSunBounds;
uniform mat4 uSunMatrix;
uniform vec3 uIncidentSun;
uniform vec3 uSunToInUse;
uniform vec3 uSunToRuin;
uniform sampler2D uInUseSkyMap;
uniform sampler2D uInUseBounceMap;
uniform sampler2D uRuinSkyMap;
uniform sampler2D uRuinBounceMap;
uniform vec4 uGIScales;
uniform sampler2D uDeckReflMap;
uniform mat4 uDeckVP;
vec2 deckCaptureUV(vec3 world){
  vec3 ray=world-cameraPosition;
  // A virtual point one metre below the tile approximates the depth
  // of the reflected benches, rails and lower window surrounds.
  vec4 clip=uDeckVP*vec4(world+ray/max(.3,abs(ray.y)),1.);
  return clip.xy/max(.001,clip.w)*.5+.5;
}
uniform float uDeckReflOn;
uniform sampler2D uVolAlb;
uniform sampler2D uVolNrm;
uniform sampler2D uVolRma;
uniform float uHasVolPrimary;
uniform sampler2D uDebrisAlb;
uniform sampler2D uDebrisNrm;
uniform sampler2D uDebrisRma;
uniform float uHasVolDebris;
uniform vec4 uDeckCharts[4];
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

float nearestPortholeDistX(float x) {
  float d = 99.0;
  for (int i = 0; i < 6; i++) d = min(d, abs(x - (4.5 + float(i) * 5.4)));
  return d;
}

// Discrete leaky roof-rib joints (rhythm of heavy-decay zones vs intact zones — NEVER uniform!)
float leakJointMask(float x) {
  float m = 0.0;
  m = max(m, exp(-pow(abs((x - 7.2) / 0.65), 2.0)) * 0.95);
  m = max(m, exp(-pow(abs((x - 12.6) / 0.85), 2.0)) * 1.00);
  m = max(m, exp(-pow(abs((x - 18.0) / 0.55), 2.0)) * 0.72);
  m = max(m, exp(-pow(abs((x - 23.4) / 0.78), 2.0)) * 0.94);
  m = max(m, exp(-pow(abs((x - 28.8) / 0.62), 2.0)) * 0.82);
  return m;
}

vec3 decodeBakedIrr(sampler2D tex, vec2 uv, float peakScale) {
  vec3 s = texture2D(tex, uv).rgb;
  return pow(max(s, vec3(0.0)), vec3(2.2)) * peakScale;
}

${POOL_WAVE_GLSL}
${DRAINAGE_TOPOGRAPHY_GLSL}
${impactGLSL(false)}

// Ruin low-point puddle depth fields (synced 1:1 with water_fields.js!)
float ruinPoolPuddleField(vec3 wp) {
  return ruinBasinWaterDepth(wp.xz);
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

let directLights;
function enhanceArchitecturalMaterial(mat, matClass, hasUV2 = true, isGlazedTile = false) {
  mat.userData.matClass = matClass;
  mat.customProgramCacheKey = () => 'textures-iter17-class-' + matClass + '-' + (mat.userData.uvScale || 0);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRain=SHARED_UNIFORMS.uRain;
    shader.uniforms.uWet=SHARED_UNIFORMS.uWet;
    shader.uniforms.uTime = SHARED_UNIFORMS.uTime;
    shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
    shader.uniforms.uVariant = SHARED_UNIFORMS.uVariant;
    shader.uniforms.uBounceOn = SHARED_UNIFORMS.uBounceOn;
    shader.uniforms.uCausticsOn = SHARED_UNIFORMS.uCausticsOn;
    shader.uniforms.uHasBakedGI = SHARED_UNIFORMS.uHasBakedGI;
    shader.uniforms.uDeckSun=SHARED_UNIFORMS.uDeckSun;
    shader.uniforms.uPoolSun = SHARED_UNIFORMS.uPoolSun;
    shader.uniforms.uSunBounds = SHARED_UNIFORMS.uSunBounds;
    shader.uniforms.uSunMatrix = SHARED_UNIFORMS.uSunMatrix;
    shader.uniforms.uIncidentSun = SHARED_UNIFORMS.uIncidentSun;
    shader.uniforms.uSunToInUse = SHARED_UNIFORMS.uSunToInUse;
    shader.uniforms.uSunToRuin = SHARED_UNIFORMS.uSunToRuin;
    shader.uniforms.uInUseSkyMap = SHARED_UNIFORMS.uInUseSkyMap;
    shader.uniforms.uInUseBounceMap = SHARED_UNIFORMS.uInUseBounceMap;
    shader.uniforms.uRuinSkyMap = SHARED_UNIFORMS.uRuinSkyMap;
    shader.uniforms.uRuinBounceMap = SHARED_UNIFORMS.uRuinBounceMap;
    shader.uniforms.uGIScales = SHARED_UNIFORMS.uGIScales;
    shader.uniforms.uDeckVP=SHARED_UNIFORMS.uDeckVP;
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
    shader.uniforms.uDeckCharts=SHARED_UNIFORMS.uDeckCharts;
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
vec4 localPoint = vec4(transformed,1.);
vec3 localNormal = objectNormal;
#ifdef USE_INSTANCING
  localPoint = instanceMatrix*localPoint;
  mat3 basis = mat3(instanceMatrix);
  vec3 scale2=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
  localNormal=basis*(localNormal/max(scale2,vec3(1.e-9)));
#endif
vec4 wp4 = modelMatrix * localPoint;
vWorldPos = wp4.xyz;
vWorldNorm = normalize(mat3(modelMatrix) * localNormal);
vBakedUv2 = uv2;
${mat.userData.uvScale ? `
// World-aligned ceramic seams share the pitch of the exported material.
vec3 axis = abs(vWorldNorm);
vec2 tileUV = (axis.y > 0.5 ? vWorldPos.xz :
              (axis.x > 0.5 ? vWorldPos.zy : vWorldPos.xy)) * ${mat.userData.uvScale};
vMapUv = tileUV;
vNormalMapUv = tileUV;
#ifdef USE_ROUGHNESSMAP
vRoughnessMapUv = tileUV;
#endif` : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vClipPos = gl_Position;`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_fragment_begin>',directLights)
      .replace('#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>
bool washRoom(vec3 p){
  return p.x>=11.35 && p.x<=17.25 && p.z>=24.08 && p.z<=28.31;
}
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
float apertureShadow(sampler2D depthMap, vec2 size, float bias, float radius, vec4 coord) {
  if(uMatClass==3 && vWorldNorm.y>.99 && abs(vWorldPos.y-.30)<.015 && vWorldPos.z<20. && vWorldPos.z>0.){
    vec2 uv=vWorldPos.xz/vec2(36.,20.);
    vec2 h=vec2(.65/1152.,.65/640.);
    return .25*(texture2D(uDeckSun,uv+h).r+texture2D(uDeckSun,uv-h).r+
                texture2D(uDeckSun,uv+vec2(h.x,-h.y)).r+texture2D(uDeckSun,uv+vec2(-h.x,h.y)).r);
  }
  bool floorSun = uMatClass==4 && uRuin>0.82;
  // Test the north-facing doorway before rejecting rays at the roof.
  // Full-height masonry otherwise leaks direct sun at shadow-map bias distances.
  vec3 sunTo = normalize(mix(uSunToInUse,uSunToRuin,uRuin));
  bool annexRoof=false;
  if(vWorldPos.z>20.01 && vWorldPos.z<28.3 && vWorldPos.y<3.30 && sunTo.z>.01){
    float t=(vWorldPos.z-20.)/sunTo.z;
    vec2 atDoor=vWorldPos.xy-sunTo.xy*t;
    float dx=abs(mod(atDoor.x-4.5+5.4,10.8)-5.4);
    float penumbra=.025+t*.025;
    if(dx>1.02+penumbra || atDoor.y>2.8+penumbra){
      if(vWorldPos.x<11.35 || vWorldPos.x>17.25) return 0.;
      // The south facade is a single-sided finish facing into the hall.
      // A roof slot beyond it cannot see the solar disc below the eaves.
      // Leave partial coverage at the roofline to the shadow map.
      float spread=.025*t*length(vec2(1.,sunTo.y/sunTo.z));
      if(atDoor.x>spread && atDoor.x<${SPEC.hall.lengthX.toFixed(2)}-spread &&
         atDoor.y+spread<${SPEC.hall.springingY.toFixed(3)}) return 0.;
      annexRoof=true;
    }
  }
  // The projected solar disc covers several slender mullions at grazing
  // incidence. Resolve their partial visibility on the receiver plane.
  float travel=(3.30-vWorldPos.y)/max(.01,-sunTo.y);
  if(!annexRoof){
    const float curve=${((SPEC.hall.apexY-SPEC.hall.springingY)/100).toFixed(6)};
    float a=curve*sunTo.z*sunTo.z;
    float b=-sunTo.y-2.*curve*(vWorldPos.z-10.)*sunTo.z;
    float c=vWorldPos.y-${SPEC.hall.apexY.toFixed(2)}+curve*(vWorldPos.z-10.)*(vWorldPos.z-10.);
    float roof=(-b+sqrt(max(0.,b*b-4.*a*c)))/(2.*a);
    vec2 hit=vWorldPos.xz-sunTo.xz*roof;
    vec2 margin=vec2(.025*roof+.05)/vec2(1.,max(.1,-sunTo.y));
    vec2 lower=vec2(${SPEC.skylight.xMin},${SPEC.skylight.zMin})-margin;
    vec2 upper=vec2(${SPEC.skylight.xMax},${SPEC.skylight.zMax})+margin;
    if(!floorSun && (uVariant<.5 || roof<=0. || any(lessThan(hit,lower)) || any(greaterThan(hit,upper))))
      return getShadow(depthMap,size,bias,radius,coord);
    travel=min(roof,vWorldPos.z/max(.01,sunTo.z));
  }else{
    // Cull the disc only when it misses a solid roof aperture entirely.
    // The shadow map still resolves the jambs, bars and partial penumbra.
    // Expand the projected solar disc for the oblique horizontal plane
    // and for the actual centimetre bevel on each concrete reveal.
    vec2 atSlab=vWorldPos.xz-sunTo.xz*travel;
    float margin=.024+travel*.025/max(.01,-sunTo.y-.025);
    if(openingDistance(atSlab)>margin) return 0.;
  }
  vec3 sc = coord.xyz/coord.w;
  vec2 rotor = vec2(1.,0.);
  float visibility = 0.;
  // Move the depth comparison along the receiving plane, so oblique
  // rays do not treat their own tile as a blocker.
  vec3 n = normalize(vWorldNorm);
  // Orthographic axes are perpendicular. Undo their scale without
  // evaluating a matrix inverse per pixel.
  vec3 slope = (mat3(uSunMatrix)*n)*vec3(2500.,1296.,7396.);
  if(abs(slope.z)<0.0001) return getShadow(depthMap,size,bias,radius,coord);
  for(int i=0;i<48;i++){
    vec2 offset = rotor*sqrt((float(i)+0.5)/48.0)*travel*0.0245/vec2(50.,36.);
    float depth = unpackRGBAToDepth(texture2D(depthMap,sc.xy+offset));
    visibility += step(sc.z+bias-dot(slope.xy,offset)/slope.z,depth)/48.;
    rotor=mat2(-0.737369,0.67549,-0.67549,-0.737369)*rotor;
  }
  return visibility;
}
#endif`)
      .replace('#include <common>', `#include <common>\n${WORLD_TRACE_GLSL.replace('uniform int uMatClass;', 'const int uMatClass = ' + matClass + ';')}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
// =====================================================================
// CAUSAL ARCHITECTURAL TRACES (LOGIC-CHECK.md — BOTH 1986 & RUIN!)
// =====================================================================
vec3 wp = vWorldPos;
// The long tiled wall crosses the privacy partition. The shower side
// has the cooler glaze specified by the reference ceramic palette.
if(uMatClass==2 && uIsGlazedTile>0.5 && washRoom(wp))
  diffuseColor.rgb *= vec3(0.772,0.858,0.842);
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
float jointMask=0.;
float groutDamage=0.;
float basinFilmDepth=-2.;
if(uMatClass==4 && uRuin>0. && uVariant>.5)
  basinFilmDepth=ruinPoolPuddleField(wp);
vec3 jointSlope=vec3(0.);
${mat.userData.uvScale || matClass===4 ? `
  const float pitch=${matClass===4 || matClass===5?'SMALL_PITCH':'LARGE_PITCH'};
  const float gap=${matClass===4 || matClass===5?'SMALL_JOINT':'LARGE_JOINT'};
  const float shoulder=${matClass===4 || matClass===5?'SMALL_LIP':'LARGE_LIP'};
  vec3 axisTile=abs(wn);
  vec2 ceramicPoint=axisTile.y>.5?wp.xz:(axisTile.x>.5?wp.zy:wp.xy);
  vec2 grid=ceramicPoint/pitch;
  vec2 footprint=fwidth(grid);
  // Grout is porous. Repeated wetting damages the edges first. Rain
  // exposure follows the open slots and the established basin film.
  float cycles=0.;
  if(uMatClass==2){
    float splash=washRoom(wp) ? sstep(2.25,.55,wp.y)*sstep(25.,27.7,wp.z) : 0.;
    float sill=sstep(.55,.10,wp.z)*sstep(1.94,.44,nearestPortholeDistX(wp.x));
    cycles=max(max(splash,sill),sstep(1.2,.30,wp.y));
  }else if(uMatClass==3){
    cycles=wp.z>20. ? sstep(.20,0.,openingDistance(wp.xz)) :
      sstep(2.4,.15,wp.z)*sstep(1.65,.43,nearestPortholeDistX(wp.x));
  }else if(uMatClass==4){
    cycles=sstep(-.32,.08,basinFilmDepth)*uVariant;
  }else if(uMatClass==5){
    float footY=-1.4-3.1*clamp((wp.x-12.)/13.,0.,1.);
    cycles=max(sstep(.45,.015,abs(wp.y+.08)),sstep(.52,.03,wp.y-footY));
  }
  float pixelSpan=max(footprint.x,footprint.y)*pitch;
  float detail=1.-smoothstep(.003,.022,pixelSpan);
  float age=cycles*uRuin;
  float sandy=vnoise3(wp*153.);
  float weakness=.45*vnoise3(wp*17.+9.)+.32*vnoise3(wp*53.)+.23*sandy;
  float crumble=smoothstep(.75-.27*age,.83-.12*age,weakness)*age*detail;
  float localGap=gap*(1.+.12*detail*(sandy-.5)+2.4*crumble);
  jointMask=jointCoverage(grid,footprint,localGap/pitch);
  groutDamage=jointMask*crumble;
  // Use the same offsets for the glazed shoulder and the bed edge.

  vec2 delta=(fract(grid+.5)-.5)*pitch;
  vec2 tilt=lipGradient(delta,localGap,shoulder,footprint*pitch)*(1.-jointMask);
  jointSlope=axisTile.y>.5 ? vec3(tilt.x,0.,tilt.y) :
             (axisTile.x>.5 ? vec3(0.,tilt.y,tilt.x) : vec3(tilt,0.));
  vec3 bed=${matClass===4 ? 'vec3(.369,.665,.715)' : 'diffuseColor.rgb'};
  float kiln=hash31(vec3(floor(grid),17.));
  float pores=(sandy-.5)*detail;
  vec3 mortar=bed*(.48+.08*nFine+.22*pores)*(1.-age*(.16+.34*weakness));
  diffuseColor.rgb*=1.+.078*(kiln-.5)+.032*pores;
  diffuseColor.rgb=mix(diffuseColor.rgb,mortar,jointMask);
  // Small chips expose the unglazed clay at the fractured edge.
  float edge=min(abs(delta.x),abs(delta.y))-.5*localGap;
  float bare=crumble*(1.-jointMask)*sstep(.004,0.,edge);
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.34,.30,.23),bare);
  groutDamage=max(groutDamage,bare);
` : ''}
float volMicroAO = 1.0;
float volRoughTarget = 0.85;
float volRoughW = 0.0;
vec3 volWorldNorm = wn;
float volNormW = 0.0;

// 1. DECK (uMatClass == 3): Wet pool margins, footpaths, drip rings & Ruin rain fans/leak rings/puddle rims
float deckFilmWet = 0.0, pooled=0.;
vec2 rippleUV=vec2(0.);
float rainCover = 0.0;
if (uMatClass == 3) {
  float dxP = max(5.5 - wp.x, max(wp.x - 30.5, 0.0));
  float dzP = max(3.75 - wp.z, max(wp.z - 16.25, 0.0));
  float distPool = length(vec2(dxP, dzP));

  // 1986 IN-USE: natural swimmer-use wet deck margins (irregular scalloped splash rim, ladder drip trails,
  // starting-block splash zones, diving tower drip & West changing-room wet foot-traffic path — ZERO geometric ovals!)
  if(uRuin<1.){
  float rimNoise = drFbm(wp.xz * 0.62 + vec2(2.1, 4.7));
  float fineSplash = drNoise(wp.xz * 2.95 + vec2(8.3, 1.9));
  float wetSplash = sstep(2.15 + (rimNoise - 0.45) * 1.65 + (fineSplash - 0.5) * 0.45, 0.04, distPool);
  float rimSheen = sstep(0.55 + (fineSplash - 0.5) * 0.25, 0.01, distPool);

  // Narrow irregular dripping water trails from the 4 ladders heading toward benches/changing rooms
  float ladN1 = exp(-pow(abs((wp.x - 8.0 + (nMid - 0.5) * 0.6) / 0.85), 2.0)) * sstep(0.7, 2.2, wp.z) * sstep(3.8, 2.8, wp.z);
  float ladN2 = exp(-pow(abs((wp.x - 24.0 + (nMid - 0.5) * 0.6) / 0.85), 2.0)) * sstep(0.7, 2.2, wp.z) * sstep(3.8, 2.8, wp.z);
  float ladS1 = exp(-pow(abs((wp.x - 8.0 + (nMid - 0.5) * 0.6) / 0.90), 2.0)) * sstep(19.2, 17.6, wp.z) * sstep(16.1, 17.0, wp.z);
  float ladS2 = exp(-pow(abs((wp.x - 24.0 + (nMid - 0.5) * 0.6) / 0.90), 2.0)) * sstep(19.2, 17.6, wp.z) * sstep(16.1, 17.0, wp.z);
  float towerSplash = exp(-length((wp.xz - vec2(31.8, 16.9)) * vec2(0.85, 1.15)) * 0.68) * (0.55 + 0.45 * rimNoise);
  float ladderDrip = (ladN1 + ladN2 + ladS1 + ladS2) * (0.55 + 0.45 * fineSplash) + towerSplash;

  // Starting-block splash pockets & West changing-room wet footprint corridor (x=0.3..5.4, z~9.2..13.5)
  float sbDrip = sstep(1.55 + (rimNoise - 0.5) * 0.75, 0.08, abs(wp.x - 4.75)) * sstep(3.6, 4.6, wp.z) * sstep(16.4, 15.4, wp.z) * (0.52 + 0.48 * fineSplash);
  float footPath = sstep(2.1 + (rimNoise - 0.5) * 1.1, 0.0, abs(wp.z - 10.6 + (nMacro - 0.5) * 1.4))
                 * sstep(0.15, 1.5, wp.x) * sstep(5.6, 3.6, wp.x) * (0.38 + 0.62 * drNoise(wp.xz * 2.2));
  float inUseWet = clamp((wetSplash * (0.58 + 0.42 * fineSplash) + rimSheen * 0.48 + ladderDrip * 0.85 + sbDrip * 0.68 + footPath * 0.65), 0.0, 1.0);
  causalWet = max(causalWet, inUseWet * (1.0 - uRuin));

  }
  if(uRuin>0.){
  // Old wind-driven rain deposits and dry overflow salts.
  float fan = sstep(1.5,0.24,nearestPortholeDistX(wp.x-0.34*wp.z))
            * sstep(3.65,0.25,wp.z) * step(0.0,wp.z) * uRuin;
  float saltRim = sstep(0.85,0.04,distPool)*uRuin;
  causalDust = (0.36+0.44*nMacro)*(1.0-causalWet)*uRuin;
  causalMold = fan*nMid*0.52;
  // A passing leaf is modelled separately. Fine debris settles behind
  // the radiator and catches against the two feet of the bench.
  float bay=nearestPortholeDistX(wp.x);
  float leg=length(vec2(max(0.,abs(bay-0.85)-0.05),max(0.,abs(wp.z-0.52)-0.16)));
  float alongWall=sstep(0.55,0.14,wp.z)*sstep(1.18,0.90,bay);
  float trap=max(alongWall,sstep(0.32,0.02,leg));
  float drift=drFbm(wp.xz*vec2(5.,8.));
  causalLeafDrift=fan*trap*sstep(0.21,0.72,drift);
  causalDebris = causalLeafDrift;
  diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.55,0.51,0.39),saltRim*nFine*0.26);
  if(uWet>0. && wp.y<.33 && wn.y>.8){
    vec2 p=wp.xz;
    float north=length(vec2(nearestPortholeDistX(p.x-.23*p.y)/1.94,(p.y-1.55)/1.39));
    float south=length(vec2(nearestPortholeDistX(p.x+.42)/2.28,(p.y-18.29)/1.18));
    float edge=1.-min(north,south)+.91*(drFbm(p*1.33)-.5)+.28*(drNoise(p*6.)-.5)+.11*(drNoise(p*26.)-.5);
    float film=uWet*sstep(-.29,.12,edge);
    pooled=uWet*sstep(-.018,.035,edge+.055*jointMask);
    causalWet=max(causalWet,max(pooled,.55*film));
    diffuseColor.rgb*=1.-.26*film-.24*pooled;
    if(pooled>0. && uRain>0.){
      vec2 slope=stormSlope(p);
      rippleUV=(mat3(viewMatrix)*vec3(slope.x,0.,slope.y)).xy*.019*uRain*pooled;
    }
  }
  }
  deckFilmWet = causalWet;
}

// 2. POOL FLOOR (uMatClass == 4): Ruin drained dirty tiles, drainage-topography puddles, evaporation rings & silt
if (uMatClass == 4 && uRuin>0.) {
  float pField = basinFilmDepth;
  rainCover = smoothstep(0.0,0.055,pField)*smoothstep(0.89,0.91,uRuin);
  float inPuddle = rainCover;
  float dampRim  = sstep(-0.20, 0.02, pField) * (1.0 - inPuddle) * uRuin;
  float evapRing = sstep(0.060, 0.0, abs(pField + 0.050)) * (0.6 + 0.4 * nFine) * uRuin;
  float deepBias = sstep(11.0, 26.5, wp.x);
  // Windblown leaves & washed spalled tiles/silt collect along North/South wall coves & drains!
  float basinCove = max(sstep(5.8, 3.8, wp.z), sstep(14.2, 16.2, wp.z));
  float basinEndCove = max(sstep(7.8, 5.6, wp.x), sstep(28.0, 30.4, wp.x));
  causalDebris = clamp((basinCove * 0.82 + basinEndCove * 0.65 + dampRim * 0.58 + deepBias * 0.42 * nMacro) * (0.48 + 0.68 * nMid) * (1.0 - inPuddle * 0.78), 0.0, 1.0) * uRuin;

  // In Ruin, drained basin tiles & Olympic lane lines are heavily faded, silted & weathered (INTERVENE.md #28: no crisp graphics!)
  float flLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  float grime=drFbm(wp.xz*0.38+vec2(2.1,5.3));
  // Preserve the dark cobalt guides under the silt, as in the CUDA floor.
  vec3 fired=diffuseColor.rgb*0.46+flLuma*vec3(0.46,0.48,0.44);
  fired*=(0.58+0.28*grime)*mix(0.94,0.78,clamp((wp.x-12.)/13.,0.,1.));
  diffuseColor.rgb=mix(diffuseColor.rgb,fired,uRuin);
  causalWet = max(causalWet, max(inPuddle,dampRim * 0.76));
  causalMold = clamp((dampRim * 0.68 + deepBias * 0.55 * nMid + nMacro * 0.25) * uRuin, 0.0, 1.0)*(1.0-inPuddle);
  causalDust = clamp((1.0 - inPuddle - dampRim * 0.5) * (0.52 + 0.48 * nMacro) * uRuin, 0.0, 1.0);
  // Missing/cracked ceramic mosaic tile patches exposing dark grey mortar bed
  float chip = sstep(0.69, 0.75, nMacro * 0.55 + nFine * 0.55 + deepBias * 0.14) * uRuin;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.18, 0.20, 0.19), chip * 0.82);
  // Subtle mineral/lime evaporation dry ring around organic puddle shorelines + natural wet tile darkening beneath clear water
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.45, 0.44, 0.39), evapRing * 0.34);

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
  float socketX = abs(min(abs(wp.x-8.0),abs(wp.x-24.0))-0.26);
  float ladProx = length(vec2(socketX,min(abs(wp.z-3.75),abs(wp.z-16.25))));
  float ladRust = sstep(0.16,0.025,ladProx)*sstep(0.28,-0.1,wp.y)*sstep(-1.5,-0.3,wp.y)*nFine;
  causalRust = max(causalRust, ladRust * (0.18 + 0.82 * uRuin));
  causalMold = max(causalMold, wallDrip * 0.68);
  // Bottom submerged damp capillary rise near drained basin floor & puddles
  float floorYEst = -1.4 - clamp((wp.x-12.)/13.,0.,1.)*3.1;
  float floorRise = sstep(0.75, 0.0, wp.y - floorYEst);
  causalWet = max(causalWet, (floorRise * 0.82 + wallDrip * 0.45) * uRuin);
  // Repeated wet/dry cycles attack grout and adhesive at the former waterline,
  // ladder runoff and basin foot. Failures follow actual ceramic UV cells.
  #ifdef USE_MAP
  vec2 ceramicGrid = vMapUv * 16.;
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
  // Runoff starts at the open bay's sill, follows the downslope
  // direction, and dries before reaching the eaves. The north lip of
  // each damaged bay still has glazing up to the first purlin.
  float arcFlow=fbmWorld(vec3(wp.x*1.05,wp.y*.32,wp.z*.40));
  float seamDamp=sstep(1.1,0.,min(wp.z,20.-wp.z))*(.45+.55*nMid);
  float drop=wp.z>10. ? wp.z-${SPEC.skylight.zMax} : ${SPEC.skylight.zMin}-wp.z;
  float runoff=0.;
  if(uVariant>.5 && drop>-.25){
    float downstream=max(drop,0.);
    float track=wp.x+.14*(arcFlow-.5)+.025*downstream*(nMid-.5);
    float spread=.12+.035*downstream;
    ${SPEC.skylight.openBays.map(bay=>{
      const x=SPEC.skylight.xMin+bay*SPEC.skylight.bayWidth;
      return `runoff=max(runoff,exp(-min(abs(track-${x.toFixed(2)}),abs(track-${(x+SPEC.skylight.bayWidth).toFixed(2)}))/spread));`;
    }).join('\n')}
    runoff*=sstep(-.25,.05,drop)*exp(-downstream*.30)*(wp.z>10.?1.:.28);
  }
  float vaultStain=clamp((runoff*(.54+.72*arcFlow)+seamDamp*.58)*uRuin,0.,1.);
  // The hall barrel ends at z=20. The annex has a separate flat roof.
  // Moisture enters at the two open slot reveals, not the hall ribs.
  if(wp.z>20.0 && wp.y<3.6) {
    float edge=openingDistance(wp.xz);
    vaultStain=uRuin*exp(-edge*5.0)*(.28+.56*arcFlow);
  }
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
  float onSouth = sstep(17.8, 19.6, wp.z) * sstep(20.28,20.0,wp.z);
  float onEast = sstep(34.5, 35.9, wp.x);
  float onWest = sstep(1.4, 0.08, wp.x);
  float corniceDamp = sstep(6.0, 7.10, wp.y) * (onNorth + onSouth + onEast + onWest) * (0.42 + 0.58 * nMid);
  float westArchDamp = onWest * sstep(1.9, 0.0, abs(wp.y - (7.15 + 4.65 * (1.0 - pow(abs((wp.z - 10.0) * 0.1), 2.0))))) * (0.45 + 0.55 * vStreak);
  float galleryEdge = sstep(0.55, 0.0, abs(wp.y - 4.05)) * onSouth * (0.45 + 0.55 * nMid);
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
  vec3 fadedMos = 0.86*(diffuseColor.rgb*0.56+(mosLuma*0.32+0.03)*vec3(0.92,0.92,0.88));
  vec3 mineralVeil = vec3(0.26, 0.27, 0.24) * (0.86 + 0.26 * nMid);
  fadedMos = mix(fadedMos, mineralVeil, efflor * 0.17);
  diffuseColor.rgb = mix(diffuseColor.rgb, fadedMos, uRuin);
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
  float ox = fbmWorld(wp*7.5)*0.56 + fbmWorld(wp*38.0)*0.32 + nMid*0.12;
  float foot = sstep(0.32,0.03,abs(wp.y-0.30));
  float sill = sstep(0.95,0.15,abs(wp.z))*sstep(0.26,0.03,abs(wp.y-mix(1.32,3.05,uVariant)));
  float moisture = max(foot,sill);
  float threshold = 0.94 - moisture*0.51*uRuin;
  // The painted cast iron fins trap condensation where the two
  // collector pipes meet the casting. Runoff follows the lower seam.
  if(metalness<0.40 && wp.z<0.25){
    float spacing=2.05/13.;
    float horizontal=wp.x-4.5;
    float bay=floor(horizontal/5.4+0.5);
    float fin=floor((horizontal-bay*5.4)/spacing)+0.5;
    float xOffset=horizontal-bay*5.4-fin*spacing;
    float low=1.-step(0.70,wp.y);
    float jointY=mix(0.92,0.48,low);
    float drop=jointY-wp.y;
    // Independent paint failure at each joint. Downward streaks start
    // from the chipped shoulder of the fin and taper as the flow dries.
    float pinhole=hash31(vec3(fin+9.,bay+13.,low+5.));
    float weakness=sstep(0.32,0.89,pinhole+0.12*low);
    float pits=vnoise3(wp*178.);
    float channel=(hash31(vec3(fin,low+7.,bay+1.))-0.5)*0.044;
    float seam=abs(xOffset-channel-0.005*(pits-0.5));
    float footprint=length(vec2(seam,drop*0.85));
    float jointWet=sstep(0.038,0.009,footprint+(pits-0.5)*0.022);
    float lengthY=0.04+0.18*weakness;
    float stain=sstep(0.013,0.003,seam)*sstep(-0.008,0.014,drop)*sstep(lengthY,0.015,drop);
    moisture=max(moisture,weakness*max(jointWet,stain));
    ox=mix(ox,pits,0.32);
    threshold=0.85-moisture*0.46*uRuin;
    float runoff=weakness*stain*uRuin*(0.12+0.48*pits);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.18,0.075,0.025),runoff);
    diffuseColor.rgb*=0.80+0.30*pits;
  }
  // Condensation collects along folded enamel, louvres and hinge pins.
  if(abs(metalness-.26)<.001 && wp.z>23.3 && wp.z<24.){
    float x=mod(wp.x-14.6+.285,.57)-.285;
    float vent=length(vec2(max(abs(x)-.165,0.),wp.y-clamp(2.02+.065*floor((wp.y-2.02)/.065+.5),2.02,2.15)));
    float hinge=length(vec2(x-.25,wp.y-clamp(.56+.75*floor((wp.y-.56)/.75+.5),.56,2.06)));
    float chip=max(sstep(.032,.006,vent),sstep(.08,.025,hinge));
    moisture=max(moisture,max(chip,.57*sstep(.25,.275,abs(x))));
    threshold=.91-moisture*.49*uRuin;
    diffuseColor.rgb*=1.-.25*uRuin*chip;
  }
  // Brass and stainless fittings retain their base metal.
  causalRust = (1.0-step(0.8,metalness))*moisture*uRuin*smoothstep(threshold-0.035,threshold+0.045,ox);
  diffuseColor.rgb *= 0.88 + 0.22 * nFine;
}

// Abrasion along the exposed rim and around the two steel saddles.
float ringWear=0.0;
if(uMatClass==11 || uMatClass==12){
  float dx=min(abs(wp.x-12.6),abs(wp.x-23.4));
  float bearing=length(vec2(dx-0.085,wp.y-2.028));
  float contact=sstep(0.05,0.012,bearing);
  float roughSkin=0.55*vnoise3(wp*165.)+0.45*fbmWorld(wp*41.);
  float edge=sstep(0.345,0.375,length(vec2(dx,wp.y-1.82)));
  float exposure=clamp(0.52+0.35*wn.y+0.13*wn.z,0.,1.);
  ringWear=sstep(0.80-0.16*uRuin,0.88-0.16*uRuin,roughSkin+0.23*contact+0.065*edge);
  diffuseColor.rgb*=0.85+0.28*roughSkin;
  if(uMatClass==11){
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.49,0.117,0.053),exposure*uRuin*0.48);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(0.56,0.37,0.20),ringWear*(0.08+0.48*uRuin));
  }else{
    diffuseColor.rgb*=1.-uRuin*(0.10+0.39*ringWear);
  }
}
// Residual scale forms around drilled outlets and compressed gaskets.
// Once supply stops, the last film evaporates and the deposit stays.
float scaleCrust=0.;
float enamelChip=0.;
float machined=0.;
vec3 fittingNormal=vec3(0.);
bool plumbing=(uMatClass==6 || uMatClass==10) && wp.z>27.63 && wp.z<28.21 &&
              wp.x>12.0 && wp.x<14.39;
if(plumbing){
  float pitchX=${(risers[1]-risers[0]).toFixed(3)};
  float dx=wp.x-${risers[0]};
  dx-=pitchX*floor(dx/pitchX+.5);
  vec2 cap=vec2(dx,wp.z-${faceZ});
  float r=length(cap);
  float grain=vnoise3(wp*802.);
  float pits=.46*vnoise3(wp*144.)+.34*vnoise3(wp*422.)+.20*grain;
  float seam=0.;
  if(abs(wp.y-${faceY})<.006 && r<.116){
    // The nearest polar cell has the same stagger as jets() in shower.js.
    float ring=clamp(floor(r/.018+.5),1.,5.);
    float sector=6.2831853/(6.*ring);
    float angle=atan(cap.y,cap.x+.0000001);
    float a=(floor(angle/sector+.5-.5*mod(ring,2.))+.5*mod(ring,2.))*sector;
    vec2 port=.018*ring*vec2(cos(a),sin(a));
    float edge=length(cap-port);
    float source=hash31(floor(vec3(port*2400.,(wp.x-dx)*3.)));
    float halo=sstep(.0023+.0018*source,.0017,edge);
    float lip=min(abs(r-.098),abs(r-.106));
    seam=max(halo,.55*sstep(.002,.0006,lip));
    seam=max(seam,.5*sstep(.002,.0005,abs(r-.012)));
    // Brushed finishing marks follow the turning radius of the sheet.
    float micro=sin(r*4100.+pits*2.)*(1.-smoothstep(.0005,.002,fwidth(r)));
    machined=.035*micro+.11*(grain-.5);
    fittingNormal=vec3(cap.x,0.,cap.y)/max(r,.001)*(.018*micro);
  }
  if(wp.z>27.96 && wp.y<2.7){
    float joint=min(abs(wp.y-1.35),min(abs(wp.y-.63),abs(wp.y-2.24)));
    seam=max(seam,.68*sstep(.044,.009,joint));
    machined=.06*(pits-.5);
  }
  float dried=.35+.65*smoothstep(.0,.14,uRuin);
  scaleCrust=seam*dried*smoothstep(.39,.64,pits+seam*.135);
  if(uMatClass==10){
    float radius=length(vec2(dx,wp.y-1.35));
    float grip=sstep(.066,.086,radius);
    float hub=sstep(.039,.024,radius);
    float wear=max(grip,hub);
    enamelChip=wear*smoothstep(.77-.21*uRuin,.85-.19*uRuin,pits+.06*wear);
    // Only cast iron exposed by broken paint can oxidise.
    causalRust=enamelChip*uRuin*smoothstep(.31,.62,pits);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.16,.16,.14),enamelChip);
    diffuseColor.rgb*=1.+.12*(pits-.5);
  }
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.60,.56,.44)*(.68+.5*pits),scaleCrust);
  fittingNormal+=vec3(grain-.5,pits-.5,vnoise3(wp*605.)-.5)*(.026+.46*scaleCrust+.30*enamelChip);
}
if (uMatClass == 10 && !plumbing) {
  float scuffs = fbmWorld(wp*42.0);
  float chalk = sstep(0.75-0.17*uRuin,0.82-0.13*uRuin,scuffs);
  diffuseColor.rgb *= 0.76 + 0.38 * nFine;
  diffuseColor.rgb = mix(diffuseColor.rgb,vec3(0.49,0.31,0.17),chalk*uRuin);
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
  if (uHasVolDebris > 0.5 && uMatClass == 3 && causalLeafDrift > 0.05 && wn.y > 0.65) {
    vec3 dAlb, dNrm, dRma;
    sampleVolDeTiled(uDebrisAlb, uDebrisAlb, uDebrisRma, wp.xz, 0.82, nMid, 1.0, dAlb, dNrm, dRma);
    // Continuous density threshold on baked volumetric stack height (dRma.b):
    //   Low causalDebris -> isolated scattered birch leaves & angular plaster chunks over visible tiles!
    //   High causalDebris (window sills, wall bases, pool coves) -> rich overlapping leaf + rubble drifts!
    float thresh = mix(0.94, 0.54, causalDebris);
    float dCov = sstep(thresh, thresh + 0.14, dRma.b) * sstep(0.04, 0.18, causalDebris);
    if (dCov > 0.01) {
      diffuseColor.rgb = mix(diffuseColor.rgb, dAlb * vec3(0.78, 0.76, 0.70), dCov * 0.88);
      // Real 32-ray CUDA micro-AO shadows cast beneath cupped leaves & rubble chunks onto tiles!
      volMicroAO = min(volMicroAO, mix(1.0, dRma.g, clamp(dCov * 1.15 + causalDebris * 0.35, 0.0, 0.95)));
      volRoughTarget = mix(volRoughTarget, dRma.r, dCov);
      volRoughW = max(volRoughW, dCov * 0.95);
      vec3 sx=cross(dFdy(wp),wn),sy=cross(wn,dFdx(wp));
      float det=dot(dFdx(wp),sx);
      vec3 wDebN=normalize(wn-.004*sign(det)*(dFdx(dRma.b)*sx+dFdy(dRma.b)*sy)/max(abs(det),1e-9));
      volWorldNorm = normalize(mix(volWorldNorm, wDebN, dCov * 0.92));
      volNormW = max(volNormW, dCov * 0.92);
    }
  }
}

// APPLY PHYSICAL ALBEDO MODULATION (strictly gloss-free diffuse!)
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.26, 0.24) * (0.78 + 0.44 * nFine), causalPeel * 0.38);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.10, 0.06), causalMold * 0.56);
vec3 oxide = mix(vec3(0.048,0.024,0.015),vec3(0.40,0.114,0.026),sstep(0.35,0.72,nFine));
diffuseColor.rgb = mix(diffuseColor.rgb, oxide, causalRust);
if (uMatClass == 2 && uIsGlazedTile < 0.5) {
  float chips = fbmWorld(wp*9.0)*0.46 + nFine*0.36 + nMid*0.18;
  float failure = uRuin;
  if(washRoom(wp)){
    // The wash wall retains salt and mineral damage from its years in
    // service. No active water supply is required after abandonment.
    float rear=sstep(28.10,28.19,wp.z)*sstep(.65,.96,-wn.z);
    float sill=sstep(1.2,1.13,wp.y)*sstep(14.4,14.54,wp.x)*sstep(16.8,16.66,wp.x);
    float riser=clamp(floor((wp.x-12.15)/1.05+.5),0.,2.);
    float dx=wp.x-(12.15+1.05*riser);
    float spread=.045+.09*max(1.35-wp.y,0.);
    float trail=exp(-abs(dx+.03*(nFine-.5))/spread)*sstep(1.43,1.32,wp.y);
    float splash=sstep(2.65,.8,wp.y)*exp(-dx*dx*6.);
    float damage=max(causalMold,rear*max(sill*.62,.48*splash+trail));
    failure*=.58+.52*min(1.,damage);
    float scale=rear*trail*sstep(.30,.74,nFine);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.65,.63,.53),scale*(.07+.28*uRuin));
  }
  float exposed = sstep(1.02-0.44*failure,1.08-0.44*failure,chips);
  diffuseColor.rgb *= (0.83 + 0.30*nFine) * (1.0 - exposed * 0.53);
  causalPeel = max(causalPeel,exposed);
}
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.36), causalDust * 0.38);
// Match the aged ceramic substrate in the CUDA integrator. Keep
// surface deposits separate from the changes in the fired glaze.
if (uMatClass == 3) {
  float grime=drFbm(wp.xz*0.38+vec2(2.1,5.3));
  diffuseColor.rgb*=mix(1.0,0.76+0.18*grime,uRuin);
}
// Wet tiles darken subtly in 1986 (glazed porcelain retains luminous value!) & deeper on porous Ruin grime
diffuseColor.rgb *= mix(1.0, mix(0.80, 0.56, uRuin), clamp(causalWet-rainCover, 0.0, 1.0));
`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
${matClass===4||matClass===5?'roughnessFactor *= diffuseColor.a; diffuseColor.a=1.0;':''}
// PHYSICALLY VARIED ROUGHNESS IN SHADER (Never painted into albedo textures!)
// On glazed ceramic tiles (uIsGlazedTile > 0.5), preserve crisp roughnessMap separation between low-roughness
// glazed tile faces (0.09..0.28) and high-roughness recessed mortar grout (>0.85)!
float rVar = (nMid - 0.5) * (uIsGlazedTile > 0.5 ? 0.06 : 0.16) + (nFine - 0.5) * 0.05;
roughnessFactor=mix(roughnessFactor,0.85,ringWear);
roughnessFactor=mix(roughnessFactor,.94,max(jointMask,groutDamage));
float isGroutR = max(jointMask,uIsGlazedTile * sstep(0.68, 0.86, roughnessFactor));
roughnessFactor = clamp(roughnessFactor + rVar * (1.0 - isGroutR), 0.06, 0.98);
// Blend CUDA volumetric-baked roughness (matte curled plaster/dust, waxy birch leaves, sharp glass chips!)
roughnessFactor = mix(roughnessFactor, volRoughTarget, volRoughW);
// Mold/dust/grime/rust dull the ceramic glaze cleanly in Ruin while intact patches stay glossy!
roughnessFactor = mix(roughnessFactor, 0.94, clamp(causalDust * 0.72 + causalMold * 0.58 + causalRust * 0.78 + causalPeel * 0.52, 0.0, 1.0));
roughnessFactor = mix(roughnessFactor, mix(0.055, 0.24, isGroutR), clamp(causalWet, 0.0, 1.0));
roughnessFactor = mix(roughnessFactor, mix(0.94,0.66,causalWet), ceramicLoss);
// Fine abrasion on the glazed side walls broadens reflected slots.
if(uMatClass == 2 && uIsGlazedTile>0.5 && washRoom(wp))
  roughnessFactor=max(roughnessFactor,0.16+0.12*uRuin*nFine);
if(uMatClass == 3) {
  // Fired shower tiles retain a broad dry glaze between scuffed paths.
  // Keep the outdoor deck, mineral deposits and grout matte.
  float wear=washRoom(wp) ? mix(.36,.68,clamp(causalDust+causalMold,0.,1.)) : .68;
  roughnessFactor=max(roughnessFactor,wear*uRuin);
}
`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
if (uMatClass == 6) {
  metalnessFactor *= (1.0 - causalRust)*(1.-scaleCrust);
  roughnessFactor = mix(clamp(roughness + 0.12*(nFine-0.5),0.09,0.48),0.89,causalRust);
  roughnessFactor=mix(roughnessFactor+machined,.87,scaleCrust);
}
if(uMatClass==10 && plumbing){
  roughnessFactor=mix(.32,.85,enamelChip);
  metalnessFactor=enamelChip*(1.-causalRust)*.8;
}
`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if(plumbing) normal=normalize(normal+mat3(viewMatrix)*(fittingNormal-wn*dot(wn,fittingNormal)));
normal=normalize(normal+mat3(viewMatrix)*(jointSlope-wn*dot(wn,jointSlope))*(1.-ceramicLoss));
if(uMatClass==11 || uMatClass==12){
  vec3 grain=vec3(vnoise3(wp*330.),vnoise3(wp*330.+8.),vnoise3(wp*330.+17.))-0.5;
  normal=normalize(normal+mat3(viewMatrix)*grain*(0.035+0.14*ringWear));
}
// Corrosion pits break up the specular lobe only on the oxide layer.
if (uMatClass == 6 && causalRust>0.02) {
  vec3 p=wp*190.0;
  vec3 pits=vec3(vnoise3(p),vnoise3(p+13.1),vnoise3(p+27.3))-0.5;
  normal=normalize(normal+(mat3(viewMatrix)*pits)*causalRust*0.46);
}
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

if (uHasBakedGI > 0.5 && uHasUV2Mat > 0.5 && dot(vBakedUv2,vBakedUv2)>1e-9) {
  // Use the BRDF diffuse term so conductor reflections do not also receive Lambertian fill.
  // TRUE RTX 5090 CUDA PATH-TRACED SEPARATED LIGHTMAPS!
  vec3 sky1986 = decodeBakedIrr(uInUseSkyMap, vBakedUv2, uGIScales.x);
  vec3 bnc1986 = decodeBakedIrr(uInUseBounceMap, vBakedUv2, uGIScales.y);
  vec3 skyRuin = decodeBakedIrr(uRuinSkyMap, vBakedUv2, uGIScales.z);
  vec3 bncRuin = decodeBakedIrr(uRuinBounceMap, vBakedUv2, uGIScales.w);
  // The atlas includes canopy and balcony transport. Preserve its spatial
  // contrast and keep all secondary illumination on the bounce switch.
  vec3 bakedSky = mix(sky1986, skyRuin, uRuin);
  vec3 bakedBounce = mix(bnc1986, bncRuin, uRuin);
  vec3 totalBakedIrr = bakedSky + bakedBounce * uBounceOn;

  // The atlas already contains indirect occlusion at structural
  // junctions. Leave sub-texel contacts to the depth pass.
  reflectedLight.indirectDiffuse = totalBakedIrr * material.diffuseColor * RECIPROCAL_PI * volMicroAO;
  reflectedLight.directDiffuse *= mix(1.0, volMicroAO, 0.72);
  float irrLum = dot(totalBakedIrr, vec3(0.2126, 0.7152, 0.0722));
  // The hall probe sees the north windows. Behind the south wall, use
  // local sky irradiance to estimate the visible fraction of the probe.
  float annex = smoothstep(19.85,20.14,gWp.z);
  float skyAccess = clamp(dot(bakedSky,vec3(0.2126,0.7152,0.0722)),0.0,1.0);
  // Only intact glaze can preserve a strong environment response.
  float intactGlaze = uIsGlazedTile * (1.0 - uRuin * 0.30);
  if(uMatClass==3){
    intactGlaze *= 1.0-uRuin*smoothstep(0.48,0.80,roughnessFactor);
    intactGlaze *= mix(0.25,1.0,uRuin);
  }
  // The tiled mural reflects the opposite end of the hall. Avoid
  // treating its entire surface as a window-facing specular highlight.
  if(uMatClass==7) intactGlaze *= 0.12;
  float specFloor = mix(0.03, 0.34, intactGlaze);
  reflectedLight.indirectSpecular *= clamp(irrLum * mix(0.45, 1.25, intactGlaze) + specFloor, 0.02, 2.85) * volMicroAO * mix(1.0,mix(skyAccess,1.0,(gWp.x>11.35 && gWp.x<17.25) ? intactGlaze : 0.0),annex);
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
    float sideBay = min(abs(gWp.x-4.5),abs(gWp.x-26.1));
    float rearWindow = min(sideBay,abs(gWp.x-15.6));
    corrFarLight = sstep(1.6,0.85,rearWindow)*exp(-max(0.0, 8.2 - dzC) * 0.58) * mix(0.95, 0.62, uRuin);
    // Warm ceiling bulkhead pools at dz=2.45, 4.15, 5.85 in 1986 (off in Ruin) for unmistakable perspective rhythm!
    float l1 = exp(-pow(abs((dzC - 2.45) * 1.15), 2.0));
    float l2 = exp(-pow(abs((dzC - 4.15) * 1.15), 2.0));
    float l3 = exp(-pow(abs((dzC - 5.85) * 1.15), 2.0));
    corrLampGlow = sstep(1.55,1.42,sideBay)*(l1 + l2 + l3) * (1.0 - uRuin) * 0.58;
  }
  float winFalloff = mix(1.0, 0.48, pow(zNorm, 0.85)) * corrDepthAtten + corrFarLight + corrLampGlow;
  float northGreen = sstep(6.0, 0.0, gWp.z);
  float skyBase1986 = 1.95 * winFalloff * (0.65 + 0.35 * max(0.0, gWn.y * 0.5 + 0.5));
  float skyBaseRuin = (0.94 * pow(winFalloff, 1.0) + 0.62 * uVariant * corrDepthAtten * max(0.22, gWn.y * 0.6 + 0.4)) * (0.60 + 0.40 * max(0.0, -gWn.z));
  vec3 skyCol1986 = mix(vec3(0.84, 0.90, 0.96), vec3(0.76, 0.88, 0.76), northGreen * 0.18);
  if (gWp.z > 20.0) skyCol1986 = mix(skyCol1986, vec3(1.05, 0.92, 0.74), clamp(corrLampGlow * 1.35, 0.0, 0.78));
  vec3 skyColRuin = mix(vec3(0.58, 0.64, 0.68), vec3(0.50, 0.62, 0.50), northGreen * 0.22);
  vec3 fbSky = mix(skyCol1986 * skyBase1986, skyColRuin * skyBaseRuin, uRuin);

  // On the inner returns the hall is behind the receiving hemisphere.
  // Estimate the front slot's projected solid angle by four area samples.
  // The partition at z=24 hides the rear skylight from this wall.
  if(gWp.z>20. && gWp.z<20.16 && gWn.z>0.){
    const vec4 slot=vec4(${slotBounds('front')});
    float projected=0.;
    if(gWp.x>11.35 && gWp.x<17.25){
      for(int j=0;j<4;j++){
        vec2 sampleXZ=slot.xy+slot.zw*(vec2(float(j%2),float(j/2))-.5);
        vec3 ray=vec3(sampleXZ.x,3.30,sampleXZ.y)-gWp;
        float d2=max(.01,dot(ray,ray));
        projected+=slot.z*slot.w*max(0.,dot(gWn,ray))*max(0.,ray.y)/(d2*d2);
      }
    }
    fbSky*=mix(1.,clamp(projected*RECIPROCAL_PI*5.,0.,1.),gWn.z);
  }

  float abovePool = sstep(5.0, 8.0, gWp.x) * sstep(31.5, 28.5, gWp.x) * sstep(1.5, 5.5, gWp.z) * sstep(19.0, 14.5, gWp.z);
  vec3 bnc1986 = (vec3(0.30, 0.76, 0.80) * (0.50 + 0.70 * abovePool) * max(0.0, -gWn.y * 0.7 + 0.3)
                + vec3(0.84, 0.80, 0.72) * 0.44 * (0.5 + 0.5 * gWn.y)) * 1.18;
  vec3 bncRuin = vec3(0.46, 0.48, 0.44) * 0.70 * winFalloff * max(0.38, -gWn.y * 0.45 + 0.55);
  vec3 fbBounce = mix(bnc1986, bncRuin, uRuin);

  vec3 totalIrr = fbSky + fbBounce * uBounceOn;
  // Thin objects on a slab share its diffuse incident hemisphere.
  // Blend back to the volume estimate as a curled edge turns upright.
  if((uMatClass==14 || uMatClass==15) && uHasBakedGI>0.5 && gWp.y>=0.299 && gWp.y<0.4 &&
     gWp.z>=0. && gWp.z<=20. && gWp.x>=0. && gWp.x<=36.) {
    vec2 uv=vec2(0.);
    vec4 chart=vec4(0.);
    if(gWp.x<5.5){ chart=uDeckCharts[0];uv=gWp.xz/vec2(5.5,20.); }
    else if(gWp.x>30.5){ chart=uDeckCharts[1];uv=(gWp.xz-vec2(30.5,0.))/vec2(5.5,20.); }
    else if(gWp.z<3.75){ chart=uDeckCharts[2];uv=(gWp.xz-vec2(5.5,0.))/vec2(25.,3.75); }
    else if(gWp.z>16.25){ chart=uDeckCharts[3];uv=(gWp.xz-vec2(5.5,16.25))/vec2(25.,3.75); }
    if(chart.z>0.){
      vec2 at=chart.xy+clamp(chart.zw*uv,vec2(0.5/1024.),chart.zw-0.5/1024.);
      vec3 localSky=decodeBakedIrr(uRuinSkyMap,at,uGIScales.z);
      vec3 localBounce=decodeBakedIrr(uRuinBounceMap,at,uGIScales.w);
      float coupling=abs(gWn.y)*(1.-smoothstep(0.31,0.39,gWp.y))*uRuin;
      totalIrr=mix(totalIrr,localSky+uBounceOn*localBounce,coupling);
    }
  }
  reflectedLight.indirectDiffuse = totalIrr * material.diffuseColor * RECIPROCAL_PI;
  float irrLum = dot(totalIrr, vec3(0.2126, 0.7152, 0.0722));
  // A local capture already contains the visibility of its own room.
  // Use the diffuse visibility estimate only as the surface leaves it.
  vec3 probeEye = gWp.z>20.05 ? vec3(${SPEC.metalProbes.annex}) : vec3(${SPEC.metalProbes.hall});
  if(gWp.z>20.05 && gWp.z<24. && gWp.x>11.35 && gWp.x<17.25) probeEye=vec3(${SPEC.metalProbes.changing});
  float locality = 1.0-smoothstep(0.75,4.0,distance(gWp,probeEye));
  // The box-projected annex probe already includes the walls, roof and
  // rear opening. A second diffuse visibility factor crushes grazing steel.
  float probeWeight=locality*(1.0-roughnessFactor)*sqrt(metalnessFactor);
  if(uMatClass==6 && gWp.x<.24 && length(gWp.yz-vec2(5.55,10.))<.57)
    probeWeight=1.;
  if(washRoom(gWp) && uMatClass==6)
    probeWeight=mix(probeWeight,1.,smoothstep(.72,.85,metalnessFactor));
  if(washRoom(gWp) && uMatClass==10) probeWeight=1.;
  reflectedLight.indirectSpecular *= (uMatClass == 6 || (washRoom(gWp) && uMatClass==10))
      ? mix(clamp(irrLum*0.85,0.22,1.4),1.0,probeWeight)
      : clamp(irrLum * mix(0.42, 0.95, uIsGlazedTile) + 0.04, 0.02, 2.25);
}

// =====================================================================
// GLAZED-CERAMIC TILE WINDOW / SKYLIGHT / SPUTNIK SPECULAR STREAKS (INTERVENE.md #13, #32 & #34!)
// Strictly driven by shader roughnessFactor & perturbed tile normal (zero baked gloss!)
// Fixed double-attenuation so glazed wall/pilaster/pool/deck tiles catch crisp warm daylight streaks!
// =====================================================================
if (gWp.z < 20.0 && uIsGlazedTile > 0.5 && roughnessFactor < 0.78) {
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
  float subFade = (uMatClass == 4 || uMatClass == 5) && gWp.y < 0.0 ? mix(0.22, 1.0, uRuin) : 1.0;
  // Tiny mosaic tesserae (uMatClass == 7) & East/West end walls (+/-X) scatter subtly without mirror glare blowout!
  float mosaicAtten = (uMatClass == 7) ? 0.10 : mix(1.0, 0.36, sstep(0.35, 0.85, abs(gWn.x)));
  reflectedLight.indirectSpecular += streakAcc * glazeMask * subFade * mosaicAtten * mix(0.42, 0.24, uRuin);
}

// =====================================================================
// With the air-water interface rendered separately, the remaining
// ceramic-water reflection has only the index contrast of those media.
if(rainCover>0.0) {
  vec3 through=mix(vec3(1.),vec3(0.62,0.68,0.67),rainCover);
  reflectedLight.indirectDiffuse*=through;
  reflectedLight.directDiffuse*=through;
  float ratio=(1.5-1.333)/(1.5+1.333);
  vec3 glazed=through*mix(1.,ratio*ratio/0.04,rainCover);
  reflectedLight.indirectSpecular*=glazed;
  reflectedLight.directSpecular*=glazed;
}

// PHYSICALLY-TRACED 1986 SNELL REFRACTION (n=1.333) & WAVE-LOCKED CAUSTICS
// =====================================================================
float surfaceY = -4.50 * smoothstep(0.15,0.90,uRuin);
float inUseWeight = 1.0 - smoothstep(0.14,0.82,uRuin);
if (inUseWeight > 0.01) {
  vec3 sunTo = normalize(mix(uSunToInUse,uSunToRuin,uRuin));

  // A. TRUE SNELL-REFRACTED UNDERWATER SUNLIGHT & WAVE-FOCUSED CAUSTICS (Pool Floor & Submerged Walls, y < 0.01)
  //    Suppresses un-refracted straight-through (n=1.0) DirectionalLight underwater in 1986 and replaces it with
  //    exact Snell refraction (n=1.333) bent & broken by the SAME physical poolWaveNormalAndCaustic field as water.js!
  if ((uMatClass == 4 || uMatClass == 5) && gWp.y < surfaceY+0.01) {
    // Eliminate straight-through un-refracted n=1.0 projection underwater in 1986!
    // The probe models air against glazed ceramic (n=1.5). Below
    // water the refractive-index contrast is much smaller.
    const float submergedF0 = (1.5-1.333)/(1.5+1.333);
    reflectedLight.indirectSpecular *= mix(1.0,submergedF0*submergedF0/0.04,inUseWeight);
    reflectedLight.directDiffuse *= uRuin;
    reflectedLight.directSpecular *= uRuin;

    vec3 refr0 = refract(sunTo, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
    float depth = max(0.0, surfaceY-gWp.y);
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

    vec2 entryUV=(pW.xz-uSunBounds.xy)/uSunBounds.zw;
    float visible=${matClass===4||matClass===5?'texture2D(uPoolSun,entryUV).r':'0.'};
    float cosIw = clamp(dot(-sunTo,Nw),0.0,1.0);
    float fresnelT = 0.98*(1.0-pow(1.0-cosIw,5.0));
    vec3 waterAtten = exp(-vec3(0.18,0.042,0.032)*pathLen);
    float facingSun = max(0.0,dot(gWn,-refrW));
    float focus = mix(1.0,waveCaus,uCausticsOn);
    reflectedLight.directDiffuse += material.diffuseColor*uIncidentSun*waterAtten
      * (RECIPROCAL_PI*0.50*focus*visible*inPool*facingSun*fresnelT*inUseWeight);
  }

  // Inverse trace of a specular water reflection to an upper surface.
  // Refine the level-water hit with a slope from the animated wave field.
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  if (uCausticsOn>0.5 && gWp.y>2.2 && gWp.z<20.0 &&
      (uMatClass==1 || uMatClass==2 || uMatClass==7 || uMatClass==8)) {
    vec3 ideal = reflect(sunTo,vec3(0,1,0));
    vec3 seed = gWp - ideal*((gWp.y-surfaceY)/max(ideal.y,0.01));
    float convergence;
    vec3 slope = poolWaveNormalAndCaustic(seed.xz,uTime,convergence);
    vec3 upward = reflect(sunTo,slope);
    float path = (gWp.y-surfaceY)/max(upward.y,0.01);
    vec3 entry = gWp-upward*path;
    if (upward.y>0.0 && entry.x>5.5 && entry.x<30.5 && entry.z>3.75 && entry.z<16.25) {
      vec3 samplePoint=mix(seed,entry,.25);
      float vis=getShadow(directionalShadowMap[0],directionalLightShadows[0].shadowMapSize,-.00016,1.,uSunMatrix*vec4(samplePoint,1.));
      convergence=1.+.65*(min(convergence,3.)-1.);
      float incidence = clamp(dot(-sunTo,slope),0.0,1.0);
      float fresnel = 0.02037+0.97963*pow(1.0-incidence,5.0);
      float receiving = max(0.0,dot(gWn,-upward));
      float footprint = 1.0/(1.0+0.012*path*path);
      reflectedLight.directDiffuse += material.diffuseColor*uIncidentSun*RECIPROCAL_PI
        * (vis*fresnel*receiving*footprint*convergence*inUseWeight);
    }
  }
  #endif
}

// =====================================================================
// REAL PLANAR SCENE REFLECTIONS ON GLAZED CERAMIC DECK & WET MARGINS (BOTH 1986 & RUIN!)
// Uses live reflDeckRT rendered at planeY = 0.30 — restores glazed ceramic tile reflections + wet sheen!
// =====================================================================
// A flat shard sits 3 mm above the same slab as the reflection
// camera. Its face transmits the floor and reflects the real window.
if(uMatClass==15 && uDeckReflOn>0.5 && gWn.y>0.95){
  vec2 screen=deckCaptureUV(gWp);
  vec3 mirror=texture2D(uDeckReflMap,vec2(screen.x,1.-screen.y)).rgb;
  reflectedLight.indirectSpecular=mirror*vec3(0.55,0.65,0.64);
  reflectedLight.indirectDiffuse*=0.08;
  reflectedLight.directDiffuse*=0.08;
  reflectedLight.directSpecular*=0.08;
}
// Uncharted ladder foot under the slab.
if(uMatClass==8 && dot(vBakedUv2,vBakedUv2)<1e-9){
  reflectedLight.indirectDiffuse*=mix(.27,.11,uRuin)*mix(.42,1.,smoothstep(.3,.85,gWp.y));
}
if (uMatClass == 3 && uDeckReflOn > 0.5 && gWn.y > 0.75) {
  vec2 ndcD=deckCaptureUV(gWp);
  // Crisp ceramic tile grout & hand-laid per-tile micro-tilt distortion (glaze reflects, recessed matte grout does not!)
  float groutMask = max(jointMask,groutDamage);
  vec2 tileId = floor(gWp.xz * 2.5);
  vec2 tileTilt = (vec2(hash31(vec3(tileId, 1.7)), hash31(vec3(tileId, 5.3))) - 0.5) * 0.0085;
  float glazeAlive = clamp((1.0 - groutMask) * (1.0 - causalDust * 0.78 - causalMold * 0.68), 0.0, 1.0);
  float baseGlaze = glazeAlive * (1.0-uRuin) * pow(1.0-roughnessFactor, 3.0);
  float reflMask = max(baseGlaze, deckFilmWet * (1.0 - groutMask * 0.45));
  reflMask=max(reflMask,pooled);
  if (reflMask > 0.03) {
    vec2 microPerturb = tileTilt * (1.0 - deckFilmWet * 0.65)
                      + vec2(nFine - 0.5, nMid - 0.5) * mix(0.0065, 0.0018, deckFilmWet)
                      + vec2(groutMask * 0.005, groutMask * 0.005);
    vec2 rUV = clamp(vec2(ndcD.x, 1.0 - ndcD.y) + microPerturb*(1.-.85*pooled)+rippleUV, vec2(0.003), vec2(0.997));

    // Roughness-aware 5-tap reflection filter: crisp glazed ceramic reflections + mirror-sharp wet margins!
    float blurR = mix(0.0052, 0.0010, sstep(0.08, 0.80, deckFilmWet));
    vec3 deckRefl = texture2D(uDeckReflMap, rUV).rgb * 0.44
                  + texture2D(uDeckReflMap, clamp(rUV + vec2(blurR, 0.0), vec2(0.003), vec2(0.997))).rgb * 0.14
                  + texture2D(uDeckReflMap, clamp(rUV - vec2(blurR, 0.0), vec2(0.003), vec2(0.997))).rgb * 0.14
                  + texture2D(uDeckReflMap, clamp(rUV + vec2(0.0, blurR), vec2(0.003), vec2(0.997))).rgb * 0.14
                  + texture2D(uDeckReflMap, clamp(rUV - vec2(0.0, blurR), vec2(0.003), vec2(0.997))).rgb * 0.14;

    vec3 viewDirW = normalize(cameraPosition - gWp);
    float NdotVW = max(dot(gWn, viewDirW), 0.03);
    float fresnelWet = mix(0.04, 0.021, deckFilmWet) + mix(0.96, 0.979, deckFilmWet) * pow(1.0 - NdotVW, 5.0);
    fresnelWet += .045*pooled*(1.-fresnelWet);
    float reflWeight = clamp(fresnelWet * reflMask, 0.0, 0.86);

    // Energy-conserving glazed ceramic + thin water film reflection over deck tiles
    reflectedLight.directDiffuse *= (1.0 - reflWeight);
    reflectedLight.indirectDiffuse *= (1.0 - reflWeight);
    // Replace the probe where the planar capture supplies the same reflection.
    reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, deckRefl * fresnelWet, reflMask);
  }
}
`);
    // Do not let non-finite specular values poison the HDR mip chain.
    shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
      if(any(isnan(outgoingLight))||any(isinf(outgoingLight))) outgoingLight=diffuseColor.rgb*.2;
      outgoingLight=clamp(outgoingLight,vec3(0.),vec3(60000.));
      #include <opaque_fragment>`);
  };
  return mat;
}

// CUDA exports the undeformed canopy at the comparison time of 12 s.
// Subtract its reference displacement from the travelling gust in both passes.
const leafMotion=`
  float tWind=uTime-12.;
  float bend=position.x*.72+position.y*.55;
  float tip=position.z*1.3+position.y*1.1;
  transformed.x+=.053*(sin(bend+1.15*tWind)-sin(bend));
  transformed.z+=.018*(cos(tip+2.4*tWind)-cos(tip));`;

export function createMaterials(THREE) {
  directLights=THREE.ShaderChunk.lights_fragment_begin.replace('getShadow( directionalShadowMap','apertureShadow( directionalShadowMap');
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

  const trimTileTex = makeTileTextures(THREE, {
    size: 512, tiles: 8, baseRGB: [222, 232, 228], varRGB: [10, 10, 10], groutRGB: [152, 166, 162], speckle: 3,
    tileRough: 0.13, roughVar: 0.09, groutRough: 0.94, tiltAmp: 0.052,
  });
  const wallTileTex = makeTileTextures(THREE, {
    continuous:true, tiles:8, baseRGB:[222,232,228], varRGB:[10,10,10],
    groutRGB:[152,166,162], speckle:3, tileRough:.13,roughVar:.09,tiltAmp:.028,
  });
  const deckTileTex = makeTileTextures(THREE, {
    continuous:true,
    size: 512, tiles: 8, baseRGB: [194, 206, 200], varRGB: [12, 12, 11], groutRGB: [128, 140, 136], speckle: 5,
    tileRough: 0.22, roughVar: 0.12, groutRough: 0.95, tiltAmp: 0.042,
  });
  const poolWallTex = makeTileTextures(THREE, {
    continuous:true, packGlaze:true,
    size: 512, tiles: 16, baseRGB: basinGlaze.wall, varRGB: [16, 14, 14], groutRGB: [110, 152, 158], speckle: 3,
    tileRough: 0.12, roughVar: 0.08, groutRough: 0.94, tiltAmp: 0.048,
  });
  const poolFloorTex = makePoolFloorTexture(THREE);
  const gutterTex = makeGutterTexture(THREE);
  const blockNumTex = makeBlockNumbersTexture(THREE);
  const blockNumRuinTex = makeBlockNumbersRuinTexture(THREE);

  const mosaicMap = loadEmbeddedTexture(THREE, MOSAIC_URI, { repeat: false, anisotropy: 8 });
  const barkMap = loadEmbeddedTexture(THREE, BIRCH_BARK_URI, { repeat: true, anisotropy: 8 });
  const leafMap = loadEmbeddedTexture(THREE, BIRCH_LEAF_URI, { repeat: false, anisotropy: 8 });

  const mats = {};

  mats.vaultConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xe2e5df, roughness: 0.84, metalness: 0.0,
  }), 1, true);

  mats.vaultRib = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.80, metalness: 0.0,
  }), 1, true);

  mats.columnConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xdde2dc, roughness: 0.78, metalness: 0.0,
  }), 2, true);

  mats.portholeConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xd1d6d1, roughness: 0.76, metalness: 0.0,
  }), 2, true);

  mats.wallPlaster = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xd0d6d0, roughness: 0.82, metalness: 0.0,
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
    map: poolFloorTex.map,
    roughness: 1.0, color: 0xffffff, metalness: 0.0,
  }), 4, true, true);

  mats.poolWallTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: poolWallTex.map, normalMap: poolWallTex.normalMap, normalScale: new THREE.Vector2(0.80, 0.80),
    roughness: 1.0, color: 0xffffff, metalness: 0.0,
  }), 5, true, true);

  mats.wallTile.userData.uvScale=1/(ceramics.large.pitch*8);
  mats.deckTile.userData.uvScale=1/(ceramics.large.pitch*8);
  mats.poolWallTile.userData.uvScale=1/(ceramics.small.pitch*16);
  mats.cosmicMosaic = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: mosaicMap, bumpMap: poolFloorTex.bumpMap, bumpScale: 0.010,
    color: 0xffffff, roughness: 0.24, metalness: 0.06,
  }), 7, true, true);

  mats.towerConcrete = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xc5ceca, roughness: 0.74, metalness: 0.0,
  }), 8, true);

  mats.poolCoping = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: trimTileTex.map, normalMap: trimTileTex.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: trimTileTex.roughnessMap, roughness: 1.0, color: 0x6eaeb0, metalness: 0.0,
  }), 0, false, true);

  // UV2-BAKED turquoise glazed ceramic pilasters along South arcade (samples TRUE RTX 5090 skylight+porthole GI!)
  mats.pilasterTile = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: wallTileTex.map, normalMap: wallTileTex.normalMap, normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: wallTileTex.roughnessMap, roughness: 1.0, color: 0x74b8bc, metalness: 0.0,
  }), 2, true, true);

  mats.pilasterTile.userData.uvScale=mats.wallTile.userData.uvScale;
  mats.reededGlass=reededGlass(THREE);
  mats.frostedGlass=frostedGlass(THREE,SHARED_UNIFORMS.uRuin);
  // Paper found in a changing room: notices, timetables, log sheets
  // and their blank reverses. Leave gutters for mipmap filtering.
  const paper=makeCanvas(1024,768), ink=paper.getContext('2d');
  ink.scale(2,2);
  for(let i=0;i<4;i++){
    ink.save();
    ink.translate((i%2)*256,Math.floor(i/2)*192);
    ink.beginPath(); ink.rect(0,0,256,192); ink.clip();
    ink.fillStyle=['#b1a783','#9d9e86','#aaa17e','#958965'][i];
    ink.fillRect(0,0,256,192);
    ink.fillStyle=['#683e2e','#425654','#49483b','#736843'][i];
    ink.font='bold 12px serif';
    ink.globalAlpha=0.68;
    ink.fillText(['БАСЕЙН «ЛАЗУРНИЙ»','РОЗКЛАД ЗАНЯТЬ','ЖУРНАЛ ОБЛІКУ',''][i],15,25);
    if(i===0) ink.fillRect(15,30,224,2);
    if(i===1 || i===2){
      for(let x=15;x<=240;x+=i===1?32:56) ink.fillRect(x,40,0.6,132);
      for(let y=40;y<=172;y+=12) ink.fillRect(15,y,224,0.55);
    }
    if(i<3) for(let y=44;y<171;y+=i===0?5:12) for(let x=18;x<234;x+=i===0?75:i===1?32:56){
      const n=hash2(x+11*i,y);
      if(n<0.12+i*0.14) continue;
      ink.globalAlpha=0.2+n*0.42;
      const width=(i===0?68:i===1?24:46)*(0.4+0.6*n);
      for(let word=0;word<width;word+=9) ink.fillRect(x+word,y,4+4*hash2(word,y),1.4);
    }
    ink.globalAlpha=1;
    for(let j=0;j<18;j++){
      const x=hash2(i+j,81)*256,y=hash2(61,j+i)*192;
      const stain=ink.createRadialGradient(x,y,0,x,y,3+hash2(j*i,7)*31);
      stain.addColorStop(0,'rgba(67,46,12,0.18)');
      stain.addColorStop(0.85,'rgba(80,48,16,0.24)');
      stain.addColorStop(1,'rgba(56,28,8,0)');
      ink.fillStyle=stain;ink.fillRect(x-36,y-36,72,72);
    }
    ink.restore();
  }
  const print=new THREE.CanvasTexture(paper);
  print.colorSpace=THREE.SRGBColorSpace;
  print.anisotropy=4;
  mats.oldPaper=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map:print,roughness:0.93,side:THREE.DoubleSide
  }),14,false);
  mats.vestibuleDoor = new THREE.MeshPhysicalMaterial({
    color: 0xd8eae8, transparent: true, opacity: 0.14,
    roughness: 0.08, metalness: 0.02, reflectivity: 0.72,
    depthWrite: false, side: THREE.DoubleSide,
  });

  mats.gutterGrate = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    map: gutterTex, color: 0xd0dcd8, roughness: 0.52, metalness: 0.08,
  }), 3, false);

  mats.startingBlockBase = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xdfe7e3, roughness: 0.52, metalness: 0.0,
  }), 2, true);

  mats.startingBlockTop = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x458b94, roughness: 0.68, metalness: 0.0,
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
    color: 0xd8d3c4, roughness: 0.72, metalness: 0.0,
  }), 0, true);

  mats.doorDark = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x26393c, roughness: 0.65, metalness: 0.1,
  }), 2, true);

  mats.drainSilt = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0x685939,roughness:0.81,metalness:0
  }),0,false);
  mats.rubberTread = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x1e3034, roughness: 0.86, metalness: 0.0,
  }), 0, false);

  mats.lockerEnamel=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0x648280,roughness:.43,metalness:.26
  }),6,true);
  mats.steelFrame = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x5c6b6d, roughness: 0.44, metalness: 0.72,
  }), 6, false);

  mats.steelChrome = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xb8c4c6, roughness: 0.22, metalness: 0.88,
  }), 6, false);

  mats.brassMetal = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x9c885c, roughness: 0.32, metalness: 0.85,
  }), 6, false);

  mats.radiatorMetal = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x95a9a5, roughness: 0.48, metalness: 0.35,
  }), 6, false);

  mats.ringShell=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0xb8422d,roughness:0.52
  }),11,true);
  mats.ringBand=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0xd8d6bf,roughness:0.48
  }),12,true);
  const braid=ropeTexture(THREE);
  mats.ringRope=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0xccc7aa,roughness:0.88,map:braid,bumpMap:braid,bumpScale:0.0012
  }),13,false);

  mats.lifeguardRed = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xd43d22, roughness: 0.52, metalness: 0.0,
  }), 10, false);

  // Sputnik opalescent glass globes (GI-aware + emissive dynamically controlled by state!)
  mats.lampGlobe = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0xe6eee9,
    emissive: new THREE.Color(1.0, 0.82, 0.58),
    emissiveIntensity: 1.65,
    roughness: 0.32,
    metalness: 0.0,
  }), 0, false);

  mats.laneFloatRed   = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({ color: floatColors.laneFloatRed, roughness: 0.42, metalness: 0.0 }), 0, false);
  mats.laneFloatWhite = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({ color: floatColors.laneFloatWhite, roughness: 0.42, metalness: 0.0 }), 0, false);
  mats.laneFloatBlue  = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({ color: floatColors.laneFloatBlue, roughness: 0.42, metalness: 0.0 }), 0, false);

  mats.glassClean = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, transparent: true, opacity: 0.06,
    roughness: 0.04, metalness: 0.02, reflectivity: 0.68,
    depthWrite: false, side: THREE.DoubleSide,
  });
  // Clear glass transmits the background. No diffuse solar projection.
  mats.glassClean.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_end>',
      '#include <lights_fragment_end>\nreflectedLight.directDiffuse=vec3(0.);');
  };
  mats.glassDirty = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x5c6e68, transparent: true, opacity: 0.28,
    roughness: 0.42, metalness: 0.12,
    depthWrite: false, side: THREE.DoubleSide,
  }), 0, false);

  // Ruin debris (GI-aware muted weathered plaster & glass shards — ZERO glowing white confetti!)
  mats.glassShard = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x869ea2, transparent: true, opacity: 0.45, depthWrite:false,
    roughness: 0.18, metalness: 0.10, side: THREE.FrontSide,
  }), 15, false);
  mats.plasterFlake = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color: 0x8e968e, roughness: 0.92, metalness: 0.0,
  }), 14, false);
  // Individual curled leaves carry their own pigment and raised veins.
  mats.fallenLeaf = enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    ...dryLeafMaps(THREE),
    roughness: 0.72, metalness: 0.0, side: THREE.DoubleSide,
  }), 14, false);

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
      alphaTest: 0.36,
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
        ${leafMotion}`)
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

  mats.clockRim=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0xb7bdbb,roughness:.165,metalness:.94
  }),6,false);
  for(const name of ['clockDial','clockAged']){
    mats[name]=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
      map:dialTexture(THREE,name==='clockAged'),roughness:name==='clockDial'?.38:.75
    }),0,false);
  }
  mats.clockHand=enhanceArchitecturalMaterial(new THREE.MeshStandardMaterial({
    color:0x1f2726,metalness:.08,roughness:.42
  }),0,false);
  mats.clockGlass=new THREE.MeshStandardMaterial({color:0x141919,roughness:.055,
    metalness:0,transparent:true,opacity:.11,depthWrite:false});
  applySurfaces(THREE,mats,loadEmbeddedTexture);
  for(const [key,mat] of Object.entries(mats)) mat.name=key;
  return { mats, leafMap };
}

export function attachSwayingLeafShadows(THREE, foliageMeshes, leafMap) {
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: leafMap,
    alphaTest: 0.36,
    side: THREE.DoubleSide,
  });
  depthMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = SHARED_UNIFORMS.uTime;
    shader.uniforms.uRuin = SHARED_UNIFORMS.uRuin;
    // Stochastic coverage in the directional depth map. The hash is
    // fixed per shadow texel and decorrelated per four-vertex leaf card.
    shader.fragmentShader = 'uniform float uRuin; varying float vCard;\n'+shader.fragmentShader.replace(
      '#include <alphatest_fragment>', `#include <alphatest_fragment>
      vec3 p=fract(vec3(floor(gl_FragCoord.xy),vCard)*vec3(.1031,.1030,.0973));
      p+=dot(p,p.yzx+33.33);
      float rank=fract((p.x+p.y)*p.z);
      if(rank<mix(${canopy[0]},${canopy[1]},uRuin))discard;`);
    shader.vertexShader = 'varying float vCard;\nuniform float uTime;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vCard=float(gl_VertexID/4);
      ${leafMotion}`
    );
  };
  for (const mesh of foliageMeshes) {
    mesh.customDepthMaterial = depthMat;
  }
}

export function attachPaneShadows(T,root){
  const depths=new Map();
  root.traverse(obj=>{
    if(!obj.isMesh)return;
    const key=obj.userData.bake?.matKey;
    if(!obj.castShadow || !Object.hasOwn(glazing,key))return;
    if(!depths.has(key)){
      const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,side:T.DoubleSide});
      depth.customProgramCacheKey=()=>key+'-transmit';
      depth.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace('#include <alphatest_fragment>',`
          #include <alphatest_fragment>
          float rank=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
          if(rank<${glazing[key]})discard;`);
      };
      depths.set(key,depth);
    }
    obj.customDepthMaterial=depths.get(key);
  });
}
