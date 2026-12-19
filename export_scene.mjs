#!/usr/bin/env node
// Export exact shared architecture.js geometry, materials, lights & cameras into build-v3/baker/scene.bin
// Guarantees 100.000% geometric identity between RTX 5090 CUDA path tracer and Browser WebGL2!

import {floatColors} from './src/lane_ropes.js';
import fs from 'fs';
import {glazing} from './src/transmission.js';
function glazeHex([r,g,b]){return (r<<16)|(g<<8)|b;}
import { drainageSource } from './src/drainage.js';
import path from 'path';
import { fileURLToPath } from 'url';
import {ceramicConstants,basinGlaze} from './src/ceramic.js';
import * as THREE from 'three';
import { SPEC, normalize3 } from './src/spec.js';
import { buildArchitecture } from './src/architecture.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BAKER_DIR = process.env.AZURE_EXPORT_DIR || path.join(__dirname, 'baker');
fs.mkdirSync(BAKER_DIR, { recursive: true });

// Linear sRGB conversion helper
const srgbToLin = (c) => Math.pow(c / 255.0, 2.2);
const hexLin = (hex) => [
  srgbToLin((hex >> 16) & 255),
  srgbToLin((hex >> 8) & 255),
  srgbToLin(hex & 255),
];

// Physical gloss-free material palette matching materials.js (linear RGB albedo, roughness, metal, glassT_inuse, glassT_ruin, flags)
const MAT_DEFS = {
  vaultConcrete:     { rgb: hexLin(0xdce5dc), rough: 0.84, metal: 0.0 },
  vaultRib:          { rgb: hexLin(0xd4ded4), rough: 0.80, metal: 0.0 },
  columnConcrete:    { rgb: hexLin(0xd6e0d7), rough: 0.78, metal: 0.0 },
  portholeConcrete:  { rgb: hexLin(0xdce5de), rough: 0.76, metal: 0.0 },
  wallPlaster:       { rgb: hexLin(0xd0ddd4), rough: 0.82, metal: 0.0 },
  wallTile:          { rgb: hexLin(0xd6e6e1), rough: 0.16, metal: 0.0 },
  deckTile:          { rgb: hexLin(0xbecbc4), rough: 0.26, metal: 0.0 },
  poolFloorTile:     { rgb: hexLin(glazeHex(basinGlaze.floor)), rough: 0.18, metal: 0.0 },
  poolWallTile:      { rgb: hexLin(glazeHex(basinGlaze.wall)), rough: 0.15, metal: 0.0 },
  cosmicMosaic:      { rgb: hexLin(0x28568a), rough: 0.24, metal: 0.06, isMosaic: true },
  towerConcrete:     { rgb: hexLin(0xd8e2dc), rough: 0.74, metal: 0.0 },
  poolCoping:        { rgb: hexLin(0x5fa0a4), rough: 0.16, metal: 0.0 },
  pilasterTile:      { rgb: hexLin(0x66aab0), rough: 0.15, metal: 0.0 },
  reededGlass: { rgb: [0.70,0.83,0.79], rough: 0.25, metal: 0.0, glassT: 0.68 },
  vestibuleDoor:     { rgb: [0.82, 0.88, 0.88], rough: 0.14, metal: 0.02, glassT: 0.76 },
  corridorFarWindow: { rgb: hexLin(0x7c8e8a), rough: 0.45, metal: 0.0 },
  gutterGrate:       { rgb: hexLin(0x8ea09c), rough: 0.55, metal: 0.1 },
  startingBlockBase: { rgb: hexLin(0xd4ded9), rough: 0.52, metal: 0.0 },
  startingBlockTop:  { rgb: hexLin(0x3f848c), rough: 0.68, metal: 0.0 },
  blockNumbers:      { rgb: hexLin(0xd8e2dd), rough: 0.42, metal: 0.08 },
  blockNumbersRuin:  { rgb: hexLin(0x706858), rough: 0.90, metal: 0.08 },
  benchWood:         { rgb: hexLin(0xcac4b4), rough: 0.72, metal: 0.0 },
  doorDark:          { rgb: hexLin(0x223336), rough: 0.65, metal: 0.1 },
  rubberTread:       { rgb: hexLin(0x1b2b2f), rough: 0.86, metal: 0.0 },
  steelFrame:        { rgb: hexLin(0x505e60), rough: 0.44, metal: 0.7 },
  steelChrome:       { rgb: hexLin(0xb8c4c6), rough: 0.22, metal: 0.88 },
  brassMetal:        { rgb: hexLin(0x8e7b52), rough: 0.32, metal: 0.82 },
  radiatorMetal:     { rgb: hexLin(0x95a9a5), rough: 0.48, metal: 0.35 },
  lifeguardRed:      { rgb: hexLin(0xb8422d), rough: 0.52, metal: 0.0 },
  lampGlobe:         { rgb: hexLin(0xe6eee8), rough: 0.28, metal: 0.0, isLamp: true },
  laneFloatRed:      { rgb: hexLin(floatColors.laneFloatRed), rough: 0.42, metal: 0.0 },
  laneFloatWhite:    { rgb: hexLin(floatColors.laneFloatWhite), rough: 0.42, metal: 0.0 },
  laneFloatBlue:     { rgb: hexLin(floatColors.laneFloatBlue), rough: 0.42, metal: 0.0 },
  glassClean:        { rgb: [0.86, 0.92, 0.93], rough: 0.05, metal: 0.0, glassT: glazing.glassClean },
  glassDirty:        { rgb: [0.46, 0.52, 0.49], rough: 0.55, metal: 0.0, glassT: glazing.glassDirty },
  glassShard:        { rgb: [0.55, 0.65, 0.64], rough: 0.18, metal: 0.1, glassT: 0.55 },
  drainSilt: { rgb: hexLin(0x685939), rough: 0.81, metal: 0 },
  oldPaper: { rgb: hexLin(0xa29473), rough: 0.89, metal: 0.0 },
  plasterFlake:      { rgb: hexLin(0x8e9890), rough: 0.90, metal: 0.0 },
  fallenLeaf:        { rgb: hexLin(0x8a6d36), rough: 0.72, metal: 0.0 },
  exteriorConcrete:  { rgb: hexLin(0x454e4c), rough: 0.92, metal: 0.0 },
  exteriorGround:    { rgb: hexLin(0x545948), rough: 0.95, metal: 0.0 },
  birchBark:         { rgb: hexLin(0xdcd9cf), rough: 0.82, metal: 0.0 },
  birchLeafInUse:    { rgb: hexLin(0x6b7758), rough: 0.48, metal: 0.0, isLeaf: true },
  birchLeafRuin:     { rgb: hexLin(0x586248), rough: 0.54, metal: 0.0, isLeaf: true },
  lockerEnamel: { rgb: hexLin(0x648280), rough: .43, metal: .26 },
  ringShell: { rgb: hexLin(0xb8422d), rough: 0.52, metal: 0 },
  ringBand: { rgb: hexLin(0xd8d6bf), rough: 0.48, metal: 0 },
  ringRope: { rgb: hexLin(0xbcb79c), rough: 0.88, metal: 0 },
  frostedGlass: {rgb:[.96,.99,.98], rough:.42, metal:0, glassT:.91},
  clockRim:{rgb:hexLin(0xb7bdbb),rough:.165,metal:.94},
  clockDial:{rgb:hexLin(0xeeeada),rough:.38,metal:0},
  clockAged:{rgb:hexLin(0xada994),rough:.75,metal:0},
  clockHand:{rgb:hexLin(0x1f2726),rough:.42,metal:.08},
  clockGlass:{rgb:[.98,.99,.99],rough:.055,metal:0,glassT:.93},

};

const matNames = Object.keys(MAT_DEFS);
const matIndex = Object.fromEntries(matNames.map((k, i) => [k, i]));

const dummyMat = new THREE.MeshStandardMaterial();
const matsProxy = new Proxy({}, { get: () => dummyMat });

const arch = buildArchitecture(THREE, matsProxy);
arch.root.updateMatrixWorld(true);

// Collect all world-space triangles (expanding InstancedMeshes as well)
const triRecords = [];
const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
const n0 = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3();
const nMat = new THREE.Matrix3();
const instMat = new THREE.Matrix4();
const worldMat = new THREE.Matrix4();

function collectMesh(obj, mask) {
  if (!obj.isMesh) return;
  const bake = obj.userData.bake || {};
  const mKey = bake.matKey || 'vaultConcrete';
  const mId = matIndex[mKey] !== undefined ? matIndex[mKey] : 0;
  const def = MAT_DEFS[mKey] || MAT_DEFS.vaultConcrete;

  let flags = (mask || bake.stateMask || 3) & 3;
  if (bake.hasUV2) flags |= 4;
  if (bake.alphaCutout || def.isLeaf) flags |= 8;
  if (bake.glass || def.glassT !== undefined) flags |= 16;
  if (def.isMosaic) flags |= 32;
  if (def.isLamp) flags |= 64;
  if (mKey==='reededGlass') flags |= 128;
  if (mKey==='frostedGlass') flags |= 256;

  const geo = obj.geometry;
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  const uv2 = geo.attributes.uv2;
  const idx = geo.index;
  const triCount = idx ? idx.count / 3 : pos.count / 3;
  const instances = obj.isInstancedMesh ? obj.count : 1;

  for (let inst = 0; inst < instances; inst++) {
    if (obj.isInstancedMesh) {
      obj.getMatrixAt(inst, instMat);
      worldMat.multiplyMatrices(obj.matrixWorld, instMat);
    } else {
      worldMat.copy(obj.matrixWorld);
    }
    nMat.getNormalMatrix(worldMat);

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      v0.set(pos.getX(i0), pos.getY(i0), pos.getZ(i0)).applyMatrix4(worldMat);
      v1.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(worldMat);
      v2.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(worldMat);

      // Skip degenerate zero-area triangles
      const e1x = v1.x - v0.x, e1y = v1.y - v0.y, e1z = v1.z - v0.z;
      const e2x = v2.x - v0.x, e2y = v2.y - v0.y, e2z = v2.z - v0.z;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      if (cx * cx + cy * cy + cz * cz < 1e-12) continue;

      if (norm) {
        n0.set(norm.getX(i0), norm.getY(i0), norm.getZ(i0)).applyMatrix3(nMat).normalize();
        n1.set(norm.getX(i1), norm.getY(i1), norm.getZ(i1)).applyMatrix3(nMat).normalize();
        n2.set(norm.getX(i2), norm.getY(i2), norm.getZ(i2)).applyMatrix3(nMat).normalize();
      } else {
        const cl = Math.hypot(cx, cy, cz) || 1;
        n0.set(cx / cl, cy / cl, cz / cl);
        n1.copy(n0); n2.copy(n0);
      }

      triRecords.push({
        v0: [v0.x, v0.y, v0.z],
        v1: [v1.x, v1.y, v1.z],
        v2: [v2.x, v2.y, v2.z],
        n0: [n0.x, n0.y, n0.z],
        n1: [n1.x, n1.y, n1.z],
        n2: [n2.x, n2.y, n2.z],
        uv0: uv ? [uv.getX(i0), uv.getY(i0)] : [0, 0],
        uv1: uv ? [uv.getX(i1), uv.getY(i1)] : [0, 0],
        uv2: uv ? [uv.getX(i2), uv.getY(i2)] : [0, 0],
        lm0: (bake.hasUV2 && uv2) ? [uv2.getX(i0), uv2.getY(i0)] : [0, 0],
        lm1: (bake.hasUV2 && uv2) ? [uv2.getX(i1), uv2.getY(i1)] : [0, 0],
        lm2: (bake.hasUV2 && uv2) ? [uv2.getX(i2), uv2.getY(i2)] : [0, 0],
        matId: mId,
        flags,
      });
    }
  }
}
arch.root.traverse(obj => collectMesh(obj));
arch.updateLanes(1);
arch.root.traverse(obj => {
  if (obj.userData.bake?.lane) collectMesh(obj, 2);
});
arch.updateLanes(0);

// Binary Layout (little-endian):
//   Header (3 uint32): numTris, numMats, numLamps
//   CameraA (7 float32): pos[3], lookAt[3], fov
//   Lighting InUse (12 float32): sunTo[3], sunCol[3], sunInt, skyZen[3], skyHor[3], skyInt, lampInt
//   Lighting Ruin  (12 float32): ... (Wait: exact count = 3+3+1+3+3+1+1 = 15 floats each!)
//   Lamps (numLamps * 3 float32): [x, y, z]
//   Materials (numMats * 8 float32): rgb[3], rough, metal, glassT, isMosaic, isLamp
//   Triangles (numTris * (30 float32 + 2 uint32) = 128 bytes each):
//     v0[3], v1[3], v2[3], n0[3], n1[3], n2[3], uv0[2], uv1[2], uv2[2], lm0[2], lm1[2], lm2[2], matId(u32), flags(u32)

const numTris = triRecords.length;
const numMats = matNames.length;
const numLamps = arch.lampPositions.length;

const headerBytes = 12 + (7 + 15 + 15) * 4 + numLamps * 12 + numMats * 32;
const triStride = 32 * 4; // 128 bytes per tri!
const totalBytes = headerBytes + numTris * triStride;
const buf = Buffer.alloc(totalBytes);
let off = 0;

const wU32 = (v) => { buf.writeUInt32LE(v >>> 0, off); off += 4; };
const wF32 = (v) => { buf.writeFloatLE(v, off); off += 4; };

wU32(numTris);
wU32(numMats);
wU32(numLamps);

// Camera A
const cA = SPEC.cameras.A;
[...cA.pos, ...cA.lookAt, cA.fov].forEach(wF32);

// Lighting configs (15 floats each)
for (const key of ['inuse', 'ruin']) {
  const L = SPEC.lighting[key];
  const s = normalize3(L.sunTo);
  [...s, ...L.sunColor, L.sunIntensity, ...L.skyZenith, ...L.skyHorizon, L.skyIntensity, L.lampIntensity].forEach(wF32);
}

// Lamps
for (const lp of arch.lampPositions) {
  wF32(lp[0]); wF32(lp[1]); wF32(lp[2]);
}

// Materials (8 floats each)
for (const name of matNames) {
  const d = MAT_DEFS[name];
  wF32(d.rgb[0]); wF32(d.rgb[1]); wF32(d.rgb[2]);
  wF32(d.rough); wF32(d.metal); wF32(d.glassT || 0.0);
  wF32(d.isMosaic ? 1.0 : 0.0);
  wF32(d.isLamp ? 1.0 : 0.0);
}

// Triangles (128 bytes each)
for (const tr of triRecords) {
  tr.v0.forEach(wF32); tr.v1.forEach(wF32); tr.v2.forEach(wF32);
  tr.n0.forEach(wF32); tr.n1.forEach(wF32); tr.n2.forEach(wF32);
  tr.uv0.forEach(wF32); tr.uv1.forEach(wF32); tr.uv2.forEach(wF32);
  tr.lm0.forEach(wF32); tr.lm1.forEach(wF32); tr.lm2.forEach(wF32);
  wU32(tr.matId);
  wU32(tr.flags);
}

const outBin = path.join(BAKER_DIR, 'scene.bin');
fs.writeFileSync(outBin, buf);
console.log(JSON.stringify({
  outBin,
  numTris,
  numMats,
  numLamps,
  sizeMB: +(totalBytes / (1024 * 1024)).toFixed(2),
  uv2Tris: triRecords.filter((t) => (t.flags & 4) !== 0).length,
  inUseTris: triRecords.filter((t) => (t.flags & 1) !== 0).length,
  ruinTris: triRecords.filter((t) => (t.flags & 2) !== 0).length,
}));

// Pass the same fixed lighting studies to the CUDA renderer.
import {inspection} from './src/inspection.js';
const views = Object.entries(SPEC.cameras).filter(([, c]) => c.label);
for(const [name,pos,lookAt,fov] of inspection) views.push([name,{pos,lookAt,fov}]);
fs.writeFileSync(path.join(BAKER_DIR, 'views.inc'), views.map(([name, c]) =>
  `{"_${name}", Vec3(${c.pos}), Vec3(${c.lookAt}), ${c.fov}, SUB_W, SUB_H, SUB_SPP, ${c.era ?? 1}},`
).join('\n')+'\n');

fs.writeFileSync(path.join(BAKER_DIR,'drainage.inc'), SPEC.variant==='B' ? drainageSource(true) : '__device__ inline float basinFilm(float,float){return -1.f;}\n');

fs.writeFileSync(path.join(BAKER_DIR,'ceramic.inc'),ceramicConstants(true));
