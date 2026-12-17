// Azure Pool v3 — Shared Architectural & Exterior Birch Forest Geometry Builder
// Runs identically in Node.js (for RTX 5090 CUDA path-tracer export) and Browser WebGL2.
// Every static architectural mesh receives non-overlapping UV2 atlas coordinates.
// Phase 1: no structural ruin breaches, interior vines or giant; selected B includes the designed skylight.

import { SPEC, vaultY, vaultInwardNormal, poolFloorY, AtlasPacker, applyChartUV2 } from './spec.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Create Beveled/Chamfered BoxGeometry with smooth small-radius edge fillets (INTERVENE.md #22: ZERO knife-sharp CG edges!)
// Preserves exact 6-slot non-overlapping unfolded UV2 layout with >=2.2 texel gutter!
function makeBeveledBoxCore(THREE, w, h, d, bevelReq = 0.022) {
  const geo = new THREE.BoxGeometry(w, h, d, 3, 3, 3);
  const hx = w * 0.5, hy = h * 0.5, hz = d * 0.5;
  const b = Math.min(bevelReq, Math.min(hx, hy, hz) * 0.28);
  const cx = Math.max(0, hx - b);
  const cy = Math.max(0, hy - b);
  const cz = Math.max(0, hz - b);
  const remapAxis = (v, half, core) => {
    const av = Math.abs(v);
    if (av > half * 0.99) return Math.sign(v) * half;
    if (av > half * 0.1) return Math.sign(v) * core;
    return v;
  };
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const x = remapAxis(pos.getX(i), hx, cx);
    const y = remapAxis(pos.getY(i), hy, cy);
    const z = remapAxis(pos.getZ(i), hz, cz);
    const qx = Math.max(-cx, Math.min(cx, x));
    const qy = Math.max(-cy, Math.min(cy, y));
    const qz = Math.max(-cz, Math.min(cz, z));
    let dx = x - qx, dy = y - qy, dz = z - qz;
    const dl = Math.hypot(dx, dy, dz);
    if (dl > 1e-6 && b > 1e-5) {
      dx /= dl; dy /= dl; dz /= dl;
      pos.setXYZ(i, qx + dx * b, qy + dy * b, qz + dz * b);
      norm.setXYZ(i, dx, dy, dz);
    } else {
      pos.setXYZ(i, x, y, z);
    }
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  return geo;
}

// Turned metal/plastic parts retain their full envelope, with a small chamfer at
// each exposed end. Three axial bands provide real silhouettes at modest cost.
function makeBeveledCylinder(THREE, topR, bottomR, h, segments = 8) {
  const geo = new THREE.CylinderGeometry(topR, bottomR, h, segments, 3);
  const b = Math.min(0.006, h * 0.12, Math.min(topR, bottomR) * 0.16);
  const half = h * 0.5;
  const p = geo.attributes.position, n = geo.attributes.normal;
  const sideCount = (segments + 1) * 4;
  for (let i = 0; i < p.count; i++) {
    const oldY = p.getY(i), radial = Math.hypot(p.getX(i), p.getZ(i));
    const isEnd = Math.abs(oldY) > half * 0.99;
    const y = isEnd ? oldY : Math.sign(oldY) * (half - b);
    const surfaceR = bottomR + (topR - bottomR) * (y + half) / h;
    const r = radial < 1e-8 ? 0 : surfaceR - (isEnd ? b : 0);
    const nx = radial > 1e-8 ? p.getX(i) / radial : 0;
    const nz = radial > 1e-8 ? p.getZ(i) / radial : 0;
    p.setXYZ(i, nx * r, y, nz * r);
    if (i < sideCount) {
      const ny = (bottomR - topR) / h + Math.sign(y) * (isEnd ? 1 : 0.25);
      const len = Math.hypot(1, ny);
      n.setXYZ(i, nx / len, ny / len, nz / len);
    }
  }
  geo.userData.edgeRadius = b;
  return geo;
}

function makeUnwrappedBoxGeo(THREE, w, h, d, chart) {
  const geo = makeBeveledBoxCore(THREE, w, h, d, 0.024);
  const uv = geo.attributes.uv;
  const uv2 = new Float32Array(uv.count * 2);
  const cw = chart.uw / 3.0;
  const ch = chart.vh / 2.0;
  const epsU = Math.min(cw * 0.22, Math.max(cw * 0.06, 2.2 / 1024.0));
  const epsV = Math.min(ch * 0.22, Math.max(ch * 0.06, 2.2 / 1024.0));
  const vertsPerFace = uv.count / 6; // 16 verts per 3x3 face!
  for (let face = 0; face < 6; face++) {
    const col = face % 3;
    const row = Math.floor(face / 3);
    const fu0 = chart.u0 + col * cw + epsU;
    const fv0 = chart.v0 + row * ch + epsV;
    const fuw = Math.max(1e-5, cw - 2 * epsU);
    const fvh = Math.max(1e-5, ch - 2 * epsV);
    for (let k = 0; k < vertsPerFace; k++) {
      const idx = face * vertsPerFace + k;
      uv2[idx * 2] = fu0 + uv.getX(idx) * fuw;
      uv2[idx * 2 + 1] = fv0 + uv.getY(idx) * fvh;
    }
  }
  geo.setAttribute('uv2', new THREE.BufferAttribute(uv2, 2));
  return geo;
}

// Assign world-scale tiled UV1 on any geometry based on face normals (box projection)
function applyWorldBoxUV1(geo, scale = 1.0) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i)), ny = Math.abs(norm.getY(i)), nz = Math.abs(norm.getZ(i));
    if (ny >= nx && ny >= nz) {
      uv[i * 2] = x * scale; uv[i * 2 + 1] = z * scale;
    } else if (nx >= ny && nx >= nz) {
      uv[i * 2] = z * scale; uv[i * 2 + 1] = y * scale;
    } else {
      uv[i * 2] = x * scale; uv[i * 2 + 1] = y * scale;
    }
  }
  geo.setAttribute('uv', new pos.constructor(uv, 2));
}

// Build arched end-wall geometry (West x=0 or East x=36) from yMin to vaultY(z) + yExtra
function makeArchedWallGeo(THREE, xPos, zMin, zMax, yMin, facingSign, segs = 44, yExtra = 0.0) {
  const positions = [], normals = [], uvs = [], indices = [];
  const nx = facingSign;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = zMin + (zMax - zMin) * t;
    const yTop = vaultY(z) + yExtra;
    positions.push(xPos, yMin, z);
    normals.push(nx, 0, 0);
    uvs.push(z, yMin);
    positions.push(xPos, yTop, z);
    normals.push(nx, 0, 0);
    uvs.push(z, yTop);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    if (facingSign > 0) indices.push(a, b, c, b, d, c);
    else indices.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build barrel vault shell (intact for Variant A; clean architectural skylight strip cutout for Variant B!)
function makeVaultShellGeo(THREE, xMin, xMax, yOffset, inward, zSegs = 56, xSegs = 32, skylightCut = null) {
  // Build deterministic X and Z grid samples that hit skylight cutout boundaries EXACTLY (zero jagged edges!)
  const makeAxisGrid = (a, b, segs, cuts) => {
    const pts = [];
    for (let i = 0; i <= segs; i++) pts.push(a + (b - a) * (i / segs));
    if (cuts) {
      for (const c of cuts) {
        if (c > a + 1e-4 && c < b - 1e-4) pts.push(c);
      }
    }
    pts.sort((u, v) => u - v);
    const dedup = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i] - dedup[dedup.length - 1] > 1e-4) dedup.push(pts[i]);
    }
    return dedup;
  };

  const xs = makeAxisGrid(xMin, xMax, xSegs, skylightCut ? [skylightCut.xMin, skylightCut.xMax] : null);
  const zs = makeAxisGrid(0.0, 20.0, zSegs, skylightCut ? [skylightCut.zMin, skylightCut.zMax] : null);

  const arcLen = new Float32Array(zs.length);
  for (let j = 1; j < zs.length; j++) {
    arcLen[j] = arcLen[j - 1] + Math.hypot(zs[j] - zs[j - 1], vaultY(zs[j]) - vaultY(zs[j - 1]));
  }

  const positions = [], normals = [], uvs = [], indices = [];
  for (let ix = 0; ix < xs.length; ix++) {
    const x = xs[ix];
    for (let iz = 0; iz < zs.length; iz++) {
      const z = zs[iz];
      const n = vaultInwardNormal(z);
      const sign = inward ? 1.0 : -1.0;
      const py = vaultY(z) - n[1] * yOffset;
      const pz = z - n[2] * yOffset;
      positions.push(x, py, pz);
      normals.push(0, n[1] * sign, n[2] * sign);
      uvs.push(x, arcLen[iz]);
    }
  }
  const stride = zs.length;
  for (let ix = 0; ix < xs.length - 1; ix++) {
    const xMid = 0.5 * (xs[ix] + xs[ix + 1]);
    for (let iz = 0; iz < zs.length - 1; iz++) {
      const zMid = 0.5 * (zs[iz] + zs[iz + 1]);
      if (skylightCut && xMid > skylightCut.xMin && xMid < skylightCut.xMax &&
          zMid > skylightCut.zMin && zMid < skylightCut.zMax) {
        continue;
      }
      const a = ix * stride + iz;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      if (inward) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build skylight strip glazing surface following exact barrel vault curvature at yOffset above vault
function makeSkylightStripGeo(THREE, x0, x1, z0, z1, yOffset, zSegs = 12, xSegs = 2) {
  const positions = [], normals = [], uvs = [], indices = [];
  for (let ix = 0; ix <= xSegs; ix++) {
    const x = x0 + (x1 - x0) * (ix / xSegs);
    for (let iz = 0; iz <= zSegs; iz++) {
      const z = z0 + (z1 - z0) * (iz / zSegs);
      const n = vaultInwardNormal(z);
      positions.push(x, vaultY(z) + yOffset, z);
      normals.push(0, n[1], n[2]);
      uvs.push((x - x0) / Math.max(0.1, x1 - x0), (z - z0) / Math.max(0.1, z1 - z0));
    }
  }
  const stride = zSegs + 1;
  for (let ix = 0; ix < xSegs; ix++) {
    for (let iz = 0; iz < zSegs; iz++) {
      const a = ix * stride + iz, b = a + 1, c = a + stride, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build a structural transverse arch rib curving cleanly along the barrel vault from z=0 to z=20
// INTERVENE.md #22: 5-strip chamfered cross-section (small-radius 45 deg lower bevels catch natural rim highlights!)
function makeVaultRibGeo(THREE, xCenter, widthX, depth, chart, zSegs = 44) {
  const hw = widthX * 0.5;
  const bev = Math.min(0.024, hw * 0.22, depth * 0.20);
  const positions = [], normals = [], uvs = [], uv2s = [], indices = [];
  const arcLen = new Float32Array(zSegs + 1);
  for (let j = 1; j <= zSegs; j++) {
    const z0 = (j - 1) / zSegs * 20.0;
    const z1 = j / zSegs * 20.0;
    arcLen[j] = arcLen[j - 1] + Math.hypot(z1 - z0, vaultY(z1) - vaultY(z0));
  }
  const totalArc = arcLen[zSegs];
  const addStrip = (stripIdx, getPts, getNorm) => {
    const base = positions.length / 3;
    const sv0 = chart.v0 + (stripIdx / 5.0) * chart.vh + chart.vh * 0.008;
    const sv1 = chart.v0 + ((stripIdx + 1) / 5.0) * chart.vh - chart.vh * 0.008;
    for (let iz = 0; iz <= zSegs; iz++) {
      const z = (iz / zSegs) * 20.0;
      const [p0, p1] = getPts(z);
      const n = getNorm(z);
      const u = chart.u0 + (arcLen[iz] / totalArc) * chart.uw;
      positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
      normals.push(n[0], n[1], n[2], n[0], n[1], n[2]);
      uvs.push(arcLen[iz] * 0.5, 0, arcLen[iz] * 0.5, 0.4);
      uv2s.push(u, sv0, u, sv1);
    }
    for (let iz = 0; iz < zSegs; iz++) {
      const a = base + iz * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  };
  const outerP = (x, z) => [x, vaultY(z) + 0.003, z];
  const depthP = (x, z, dOff) => {
    const n = vaultInwardNormal(z);
    return [x, vaultY(z) + n[1] * dOff, z + n[2] * dOff];
  };
  const diagNorm = (sx, z) => {
    const n = vaultInwardNormal(z);
    const nx = sx * 0.7071, ny = n[1] * 0.7071, nz = n[2] * 0.7071;
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  };
  addStrip(0, (z) => [outerP(xCenter - hw, z), depthP(xCenter - hw, z, depth - bev)], () => [-1, 0, 0]);
  addStrip(1, (z) => [depthP(xCenter - hw, z, depth - bev), depthP(xCenter - hw + bev, z, depth)], (z) => diagNorm(-1, z));
  addStrip(2, (z) => [depthP(xCenter - hw + bev, z, depth), depthP(xCenter + hw - bev, z, depth)], (z) => vaultInwardNormal(z));
  addStrip(3, (z) => [depthP(xCenter + hw - bev, z, depth), depthP(xCenter + hw, z, depth - bev)], (z) => diagNorm(1, z));
  addStrip(4, (z) => [depthP(xCenter + hw, z, depth - bev), outerP(xCenter + hw, z)], () => [1, 0, 0]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('uv2', new THREE.Float32BufferAttribute(uv2s, 2));
  geo.setIndex(indices);
  return geo;
}

// Build Solid North Wall [yMin .. yMax] with ONLY the 6 Ø3.6m circular porthole openings punched cleanly!
function makeNorthSolidPortholeWallGeo(THREE, yMin, yMax, zPlane, facingSign, segs = 48) {
  const shape = new THREE.Shape();
  shape.moveTo(0, yMin);
  shape.lineTo(36, yMin);
  shape.lineTo(36, yMax);
  shape.lineTo(0, yMax);
  shape.closePath();

  const holes = SPEC.portholes.centersX;
  const R = SPEC.portholes.radius;
  const cy = SPEC.portholes.centerY; // 4.20 (bottom=2.40 > 2.25, top=6.00 < 6.40)

  for (let i = 0; i < holes.length; i++) {
    const hole = new THREE.Path();
    hole.absarc(holes[i], cy, R, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }

  const geo = new THREE.ShapeGeometry(shape, segs);
  geo.translate(0, 0, zPlane);
  if (facingSign < 0) {
    const idx = geo.index;
    for (let i = 0; i < idx.count; i += 3) {
      const tmp = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, tmp);
    }
    idx.needsUpdate = true;
  }
  const pos = geo.attributes.position;
  const norm = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    norm[i * 3] = 0;
    norm[i * 3 + 1] = 0;
    norm[i * 3 + 2] = facingSign > 0 ? 1 : -1;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return geo;
}

// Build Solid North Wall [yMin .. yMax] for Variant A with 6 tall Soviet-Modernist Arched Windows!
// Supports BOTH interior full/partial bands (zero horizontal seam bar across glass!) and exterior wall.
function makeNorthArchedWindowWallGeo(THREE, yMin, yMax, zPlane, facingSign, archSegs = 28) {
  const { centersX, halfW, sillY, archSpringY, archRadius } = SPEC.archedWindows;
  const shape = new THREE.Shape();

  if (yMin >= sillY - 0.01) {
    // Upper band starting ABOVE sillY (e.g. y=2.25..6.40): trace bottom edge cleanly UP & OVER each arch!
    // ZERO thin bottom sliver cutting across the open glass!
    shape.moveTo(0, yMin);
    for (let i = 0; i < centersX.length; i++) {
      const cx = centersX[i];
      const xL = cx - halfW;
      const xR = cx + halfW;
      shape.lineTo(xL, yMin);
      shape.lineTo(xL, archSpringY);
      for (let s = 1; s <= archSegs; s++) {
        const a = Math.PI - (s / archSegs) * Math.PI; // PI -> 0 over top of arch
        shape.lineTo(cx + Math.cos(a) * archRadius, archSpringY + Math.sin(a) * archRadius);
      }
      shape.lineTo(xR, yMin);
    }
    shape.lineTo(36, yMin);
    shape.lineTo(36, yMax);
    shape.lineTo(0, yMax);
    shape.closePath();
  } else {
    // Full wall spanning below sillY to above arch crown (e.g. exterior z=-wallThick, y=0..6.70): punch 6 clean holes!
    shape.moveTo(0, yMin);
    shape.lineTo(36, yMin);
    shape.lineTo(36, yMax);
    shape.lineTo(0, yMax);
    shape.closePath();
    for (let i = 0; i < centersX.length; i++) {
      const cx = centersX[i];
      const xL = cx - halfW;
      const xR = cx + halfW;
      const hole = new THREE.Path();
      hole.moveTo(xL, sillY);
      hole.lineTo(xL, archSpringY);
      for (let s = 1; s <= archSegs; s++) {
        const a = Math.PI - (s / archSegs) * Math.PI;
        hole.lineTo(cx + Math.cos(a) * archRadius, archSpringY + Math.sin(a) * archRadius);
      }
      hole.lineTo(xR, sillY);
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const geo = new THREE.ShapeGeometry(shape, 1);
  geo.translate(0, 0, zPlane);
  if (facingSign < 0) {
    const idx = geo.index;
    for (let i = 0; i < idx.count; i += 3) {
      const tmp = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, tmp);
    }
    idx.needsUpdate = true;
  }
  const pos = geo.attributes.position;
  const norm = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    norm[i * 3] = 0;
    norm[i * 3 + 1] = 0;
    norm[i * 3 + 2] = facingSign > 0 ? 1 : -1;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  return geo;
}

// Build complete sculpted Ø3.6m circular porthole with REAL 0.68m wall reveal depth,
// recessed glazing rebate, splayed concrete reveal, 45° light-catching inner bevel & sculpted collar (INTERVENE.md #15!)
function makePortholeRingAndReveal(THREE, cx, cy, R, wallThick, ringDepth, ringOuterR, segs = 48) {
  const positions = [], normals = [], uvs = [], indices = [];
  // Multi-stepped watertight architectural reveal profile in (r, z):
  //   At z=0.0, r=R matches punched wall hole EXACTLY (zero protruding wall lip!).
  //   Glazing & dark rubber gasket seat deeply recessed at z=-0.42 (r=R-0.075),
  //   followed by a 33cm splayed interior concrete reveal + crisp 45° light-catching bevel + collar!
  const collarWidth = ringOuterR - R;
  const profile = [
    [R + 0.06, -wallThick],
    [R, -wallThick],
    [R, -0.48],
    [R - 0.075, -0.46],
    [R - 0.075, -0.37],
    [R - 0.055, -0.35],
    [R, -0.025],                     // Deep 33cm splayed interior reveal catching raking daylight!
    [R + collarWidth * 0.116, ringDepth * 0.16],   // Rounded lower fillet into bevel (INTERVENE #22!)
    [R + collarWidth * 0.395, ringDepth * 0.62],   // Crisp 45° inner bevel catching direct highlight!
    [R + collarWidth * 0.526, ringDepth * 0.90],   // Small-radius rounded collar nose
    [R + collarWidth * 0.642, ringDepth],
    [R + collarWidth * 0.779, ringDepth],
    [R + collarWidth * 0.921, ringDepth * 0.90], // Smooth outer fillet catching rim light
    [ringOuterR, ringDepth * 0.62],
    [ringOuterR, 0.0],
  ];
  const pLen = [0];
  for (let p = 1; p < profile.length; p++) {
    pLen.push(pLen[p - 1] + Math.hypot(profile[p][0] - profile[p - 1][0], profile[p][1] - profile[p - 1][1]));
  }
  const totalP = pLen[pLen.length - 1];

  for (let p = 0; p < profile.length - 1; p++) {
    const [r0, z0] = profile[p];
    const [r1, z1] = profile[p + 1];
    const dr = r1 - r0, dz = z1 - z0;
    const dl = Math.hypot(dr, dz) || 1;
    const nr = -dz / dl, nz = dr / dl;
    const base = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      positions.push(cx + r0 * ca, cy + r0 * sa, z0);
      normals.push(nr * ca, nr * sa, nz);
      uvs.push(s / segs, pLen[p] / totalP);
      positions.push(cx + r1 * ca, cy + r1 * sa, z1);
      normals.push(nr * ca, nr * sa, nz);
      uvs.push(s / segs, pLen[p + 1] / totalP);
    }
    for (let s = 0; s < segs; s++) {
      const a = base + s * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build deep architectural reveal + 45° bevel + sculpted trim around an Arched Window (Variant A)
function makeArchedWindowReveal(THREE, cx, sillY, archSpringY, halfW, wallThick, ringDepth, archSegs = 28) {
  // Construct ordered CCW perimeter loop of (x, y, outNx, outNy) around the arched window opening:
  // Right jamb up -> semicircular arch CCW -> Left jamb down -> Sill left-to-right
  const loop = [];
  const pushPt = (x, y, nx, ny) => loop.push([x, y, nx, ny]);

  // Right jamb (bottom to spring)
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    pushPt(cx + halfW, sillY + (archSpringY - sillY) * t, 1, 0);
  }
  // Semicircular arch (0 -> PI)
  for (let i = 1; i < archSegs; i++) {
    const a = (i / archSegs) * Math.PI;
    pushPt(cx + Math.cos(a) * halfW, archSpringY + Math.sin(a) * halfW, Math.cos(a), Math.sin(a));
  }
  // Left jamb (spring to bottom)
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    pushPt(cx - halfW, archSpringY - (archSpringY - sillY) * t, -1, 0);
  }
  // Sill (left to right)
  for (let i = 1; i <= 6; i++) {
    const t = i / 6;
    pushPt(cx - halfW + (2 * halfW) * t, sillY, 0, -1);
  }
  // Close loop cleanly back to first point (bottom-right corner)
  loop.push([...loop[0]]);

  // Cumulative perimeter distance for smooth UV mapping
  const sLen = [0];
  for (let i = 1; i < loop.length; i++) {
    sLen.push(sLen[i - 1] + Math.hypot(loop[i][0] - loop[i - 1][0], loop[i][1] - loop[i - 1][1]));
  }
  const totalS = sLen[sLen.length - 1] || 1;

  // Watertight deep architectural profile in (offsetOutward, z):
  //   Matches punched wall hole at offset=0.0, z=0.0 cleanly (zero inward lip!).
  //   Deep 0.68m wall thickness, glazing pocket at z=-0.42, 33cm splayed reveal, 45° inner bevel & collar!
  const profile = [
    [0.06, -wallThick],
    [0.0, -wallThick],
    [0.0, -0.48],
    [-0.07, -0.46],
    [-0.07, -0.37],
    [-0.05, -0.35],
    [0.0, -0.02],
    [0.065, ringDepth * 0.58],
    [0.095, ringDepth],
    [0.15, ringDepth],
    [0.175, ringDepth * 0.62],
    [0.175, 0.0],
  ];
  const pLen = [0];
  for (let p = 1; p < profile.length; p++) {
    pLen.push(pLen[p - 1] + Math.hypot(profile[p][0] - profile[p - 1][0], profile[p][1] - profile[p - 1][1]));
  }
  const totalP = pLen[pLen.length - 1] || 1;

  const positions = [], normals = [], uvs = [], indices = [];
  for (let p = 0; p < profile.length - 1; p++) {
    const [o0, z0] = profile[p];
    const [o1, z1] = profile[p + 1];
    const doff = o1 - o0, dz = z1 - z0;
    const dl = Math.hypot(doff, dz) || 1;
    const no = -dz / dl, nz = doff / dl;
    const base = positions.length / 3;
    for (let i = 0; i < loop.length; i++) {
      const [bx, by, onx, ony] = loop[i];
      // Prevent sill corner blowout by clamping outward offset smoothly along sharp corners
      const nx = no * onx, ny = no * ony;
      positions.push(bx + o0 * onx, by + o0 * ony, z0);
      normals.push(nx, ny, nz);
      uvs.push(sLen[i] / totalS, pLen[p] / totalP);
      positions.push(bx + o1 * onx, by + o1 * ony, z1);
      normals.push(nx, ny, nz);
      uvs.push(sLen[i] / totalS, pLen[p + 1] / totalP);
    }
    for (let i = 0; i < loop.length - 1; i++) {
      const a = base + i * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build arched window glass pane (1986 intact) or fractured shards (Ruin)
function makeArchedGlassGeo(THREE, cx, sillY, archSpringY, halfW, zPos, archSegs = 28) {
  const s = new THREE.Shape();
  const r = halfW - 0.04;
  s.moveTo(cx - r, sillY + 0.03);
  s.lineTo(cx + r, sillY + 0.03);
  s.lineTo(cx + r, archSpringY);
  for (let i = 1; i <= archSegs; i++) {
    const a = (i / archSegs) * Math.PI;
    s.lineTo(cx + Math.cos(a) * r, archSpringY + Math.sin(a) * r);
  }
  s.closePath();
  const geo = new THREE.ShapeGeometry(s, 1);
  geo.translate(0, 0, zPos);
  return geo;
}

function makeBrokenArchedGlassGeo(THREE, cx, sillY, archSpringY, halfW, zPos, seed) {
  const rnd = mulberry32(seed);
  const positions = [], normals = [], uvs = [], indices = [];
  let vOff = 0;
  const r = halfW - 0.04;
  // Jagged glass remnants clinging to semicircular arch bezel
  for (let c = 0; c < 3; c++) {
    const aStart = 0.12 + c * 0.95 + rnd() * 0.25;
    const span = 0.25 + rnd() * 0.35;
    for (let s = 0; s < 3; s++) {
      const a0 = aStart + (s / 3) * span;
      const a1 = aStart + ((s + 1) / 3) * span;
      const am = 0.5 * (a0 + a1);
      const rIn = r * (0.82 + rnd() * 0.11);
      positions.push(
        cx + r * Math.cos(a0), archSpringY + r * Math.sin(a0), zPos,
        cx + r * Math.cos(a1), archSpringY + r * Math.sin(a1), zPos,
        cx + rIn * Math.cos(am), archSpringY + rIn * Math.sin(am), zPos
      );
      normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
      uvs.push(0, 0, 1, 0, 0.5, 1);
      indices.push(vOff, vOff + 1, vOff + 2);
      vOff += 3;
    }
  }
  // Small splinters clinging to lower corners & jambs
  for (const sgn of [-1, 1]) {
    for (let k = 0; k < 4; k++) {
      const y0 = sillY + 0.06 + rnd() * 2.4;
      const h = 0.18 + rnd() * 0.32;
      const w = 0.10 + rnd() * 0.22;
      const xEdge = cx + sgn * r;
      positions.push(
        xEdge, y0, zPos,
        xEdge, y0 + h, zPos,
        xEdge - sgn * w, y0 + h * (0.3 + rnd() * 0.4), zPos
      );
      normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
      uvs.push(0, 0, 1, 0, 0.5, 1);
      indices.push(vOff, vOff + 1, vOff + 2);
      vOff += 3;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build arched cosmic mosaic panel filling the East lunette under the barrel vault
function makeArchedMosaicGeo(THREE, xPos, zMin, zMax, yMin, segs = 48) {
  const positions = [], normals = [], uvs = [], indices = [];
  const yMaxCap = SPEC.mosaic.yMax;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = zMin + (zMax - zMin) * t;
    const yTop = Math.min(yMaxCap, vaultY(z) - 0.28);
    // U runs 0..1 from North (left, zMin) to South (right, zMax) facing East
    const u = t;
    const vBot = 0.0;
    const vTop = (yTop - yMin) / (yMaxCap - yMin);
    positions.push(xPos, yMin, z);
    normals.push(-1, 0, 0);
    uvs.push(u, vBot);
    positions.push(xPos, yTop, z);
    normals.push(-1, 0, 0);
    uvs.push(u, vTop);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build arched thin frame border around the East cosmic mosaic
function makeArchedMosaicFrameGeo(THREE, xPos, zMin, zMax, yMin, segs = 48) {
  const positions = [], normals = [], uvs = [], indices = [];
  const yMaxCap = SPEC.mosaic.yMax;
  const thick = 0.09, border = 0.14;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = zMin + (zMax - zMin) * t;
    const yIn = Math.min(yMaxCap, vaultY(z) - 0.28);
    const yOut = Math.min(yMaxCap + border, vaultY(z) - 0.14);
    positions.push(xPos - thick, yIn, z, xPos - thick, yOut, z);
    normals.push(-1, 0, 0, -1, 0, 0);
    uvs.push(t * 8, 0, t * 8, 1);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    indices.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Build pool sloped floor with exact depth profile (-1.4m shallow west -> -4.5m deep east)
function makePoolFloorGeo(THREE) {
  const { xMin, xMax, zMin, zMax } = SPEC.pool;
  const xs = [xMin, 7.5, 10.0, 12.0, 14.6, 17.2, 19.8, 22.4, 25.0, 27.8, xMax];
  const zSegs = 14;
  const positions = [], normals = [], uvs = [], indices = [];
  for (let ix = 0; ix < xs.length; ix++) {
    const x = xs[ix];
    const y = poolFloorY(x);
    const eps = 0.05;
    const dydx = (poolFloorY(Math.min(xMax, x + eps)) - poolFloorY(Math.max(xMin, x - eps))) /
                 Math.max(1e-4, Math.min(xMax, x + eps) - Math.max(xMin, x - eps));
    const nl = Math.hypot(-dydx, 1.0);
    for (let iz = 0; iz <= zSegs; iz++) {
      const t = iz / zSegs;
      const z = zMin + (zMax - zMin) * t;
      positions.push(x, y, z);
      normals.push(-dydx / nl, 1.0 / nl, 0);
      uvs.push((x - xMin) / (xMax - xMin), t);
    }
  }
  const stride = zSegs + 1;
  for (let ix = 0; ix < xs.length - 1; ix++) {
    for (let iz = 0; iz < zSegs; iz++) {
      const a = ix * stride + iz;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function makePoolLongWallGeo(THREE, zPos, facingZ) {
  const { xMin, xMax } = SPEC.pool;
  const yTop = SPEC.hall.deckY;
  const xs = [xMin, 12.0, 18.5, 25.0, xMax];
  const positions = [], normals = [], uvs = [], indices = [];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const yBot = poolFloorY(x);
    positions.push(x, yBot, zPos, x, yTop, zPos);
    normals.push(0, 0, facingZ, 0, 0, facingZ);
    uvs.push(x * 0.5, yBot * 0.5, x * 0.5, yTop * 0.5);
  }
  for (let i = 0; i < xs.length - 1; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    if (facingZ > 0) indices.push(a, c, b, b, c, d);
    else indices.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function makePoolEndWallGeo(THREE, xPos, yBot, facingX) {
  const { zMin, zMax } = SPEC.pool;
  const yTop = SPEC.hall.deckY;
  const positions = [
    xPos, yBot, zMin, xPos, yTop, zMin,
    xPos, yBot, zMax, xPos, yTop, zMax,
  ];
  const normals = [
    facingX, 0, 0, facingX, 0, 0,
    facingX, 0, 0, facingX, 0, 0,
  ];
  const uvs = [
    zMin * 0.5, yBot * 0.5, zMin * 0.5, yTop * 0.5,
    zMax * 0.5, yBot * 0.5, zMax * 0.5, yTop * 0.5,
  ];
  const indices = facingX > 0 ? [0, 1, 2, 1, 3, 2] : [0, 2, 1, 1, 2, 3];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// Sculptural concave Soviet rocket-gantry diving tower spine curve (shared by spine mesh + ladder brackets!)
export function divingSpineSample(t) {
  const y = 0.30 + t * 8.45; // 0.30m deck -> 8.75m sculptural apex (< vaultY(16.0) = 9.34m!)
  const sweep = Math.pow(t, 0.58);
  // Graceful flared foot at SE deck sweeping prominently West & North toward deep pool edge (concept v4!)
  const x = 33.85 - sweep * 1.15;
  const z = 18.65 - Math.sin(t * Math.PI * 0.58) * 2.65;
  // Tapered aerodynamic blade cross-section (wide concave foot -> sleek spire fin)
  const footFlare = Math.pow(1.0 - t, 2.5) * 0.80;
  const halfX = 0.58 * (1.0 - t * 0.70) + footFlare * 0.42;
  const halfZ = 0.64 * (1.0 - t * 0.65) + footFlare * 0.82;
  return { x, y, z, halfX, halfZ };
}

function makeDivingSpineGeo(THREE, chart) {
  const segs = 28;
  const positions = [], normals = [], uvs = [], uv2s = [], indices = [];
  // 8-sided chamfered aerodynamic concrete blade (INTERVENE.md #22: small-radius beveled corners catch sunlight!)
  const b = 0.048;
  const ringPts = (c) => {
    const x0 = c.x - c.halfX, x1 = c.x + c.halfX;
    const z0 = c.z - c.halfZ, z1 = c.z + c.halfZ;
    const bx = Math.min(b, c.halfX * 0.22), bz = Math.min(b, c.halfZ * 0.22);
    return [
      [x0,      c.y, z0 + bz], [x0,      c.y, z1 - bz],
      [x0 + bx, c.y, z1     ], [x1 - bx, c.y, z1     ],
      [x1,      c.y, z1 - bz], [x1,      c.y, z0 + bz],
      [x1 - bx, c.y, z0     ], [x0 + bx, c.y, z0     ],
    ];
  };
  const invS2 = 0.70710678;
  const faceNormals = [
    [-1, 0, 0], [-invS2, 0, invS2], [0, 0, 1], [invS2, 0, invS2],
    [1, 0, 0],  [invS2, 0, -invS2], [0, 0, -1], [-invS2, 0, -invS2],
  ];
  for (let sIdx = 0; sIdx < 8; sIdx++) {
    const base = positions.length / 3;
    const u0 = chart.u0 + (sIdx / 8.0) * chart.uw + chart.uw * 0.006;
    const u1 = chart.u0 + ((sIdx + 1) / 8.0) * chart.uw - chart.uw * 0.006;
    const n = faceNormals[sIdx];
    const nextIdx = (sIdx + 1) % 8;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const pts = ringPts(divingSpineSample(t));
      const a = pts[sIdx], bPt = pts[nextIdx];
      const v = chart.v0 + t * chart.vh;
      positions.push(a[0], a[1], a[2], bPt[0], bPt[1], bPt[2]);
      normals.push(n[0], n[1], n[2], n[0], n[1], n[2]);
      uvs.push(0, t * 4.5, 1, t * 4.5);
      uv2s.push(u0, v, u1, v);
    }
    for (let i = 0; i < segs; i++) {
      const a = base + i * 2, bI = a + 1, cI = a + 2, dI = a + 3;
      indices.push(a, bI, cI, bI, dI, cI);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('uv2', new THREE.Float32BufferAttribute(uv2s, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Build realistic delicate fractured glass splinters hugging the circular porthole bezel (Ruin state)
function makeBrokenGlassGeo(THREE, cx, cy, R, zPos, seed) {
  const rnd = mulberry32(seed);
  const positions = [], normals = [], uvs = [], indices = [];
  const clusters = 3 + Math.floor(rnd() * 2);
  let vOff = 0;
  for (let c = 0; c < clusters; c++) {
    const startA = (c / clusters) * Math.PI * 2 + rnd() * 0.9;
    const spanA = 0.22 + rnd() * 0.38;
    const segs = 3 + Math.floor(rnd() * 3);
    for (let s = 0; s < segs; s++) {
      const a0 = startA + (s / segs) * spanA;
      const a1 = startA + ((s + 1) / segs) * spanA;
      const am = a0 + (a1 - a0) * (0.25 + rnd() * 0.5);
      // Delicate small glass shards right along the recessed circular steel bezel
      const rIn = R * (0.86 + rnd() * 0.09);
      const rOut = R - 0.03;
      positions.push(
        cx + rOut * Math.cos(a0), cy + rOut * Math.sin(a0), zPos,
        cx + rOut * Math.cos(a1), cy + rOut * Math.sin(a1), zPos,
        cx + rIn * Math.cos(am), cy + rIn * Math.sin(am), zPos
      );
      normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
      uvs.push(0, 0, 1, 0, 0.5, 1);
      indices.push(vOff, vOff + 1, vOff + 2);
      vOff += 3;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Main scene architecture builder.
 */
export function buildArchitecture(THREE, mats) {
  const root = new THREE.Group();
  root.name = 'AzurePoolArchitecture';

  const groupBoth = new THREE.Group();
  groupBoth.name = 'StateBoth';
  const groupInUse = new THREE.Group();
  groupInUse.name = 'StateInUse';
  const groupRuin = new THREE.Group();
  groupRuin.name = 'StateRuin';
  root.add(groupBoth, groupInUse, groupRuin);

  const packer = new AtlasPacker(1024, 3);
  const pendingUV2 = [];

  const addStatic = (parent, geo, matKey, opts = {}) => {
    const mat = mats[matKey];
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = opts.castShadow !== undefined ? opts.castShadow : true;
    mesh.receiveShadow = opts.receiveShadow !== undefined ? opts.receiveShadow : true;
    mesh.userData.bake = {
      matKey,
      hasUV2: !!opts.hasUV2,
      stateMask: opts.stateMask || 3, // 1=inuse, 2=ruin, 3=both
      alphaCutout: !!opts.alphaCutout,
      glass: !!opts.glass,
      noBake: !!opts.noBake,
    };
    parent.add(mesh);
    return mesh;
  };

  const reqPlanar = (geo, name, w, h, priority, mapFn) => {
    const chart = packer.request(name, w, h, priority);
    pendingUV2.push({ type: 'planar', geo, chart, mapFn });
    return chart;
  };

  const boxSpecs = [];
  const addBox = (parent, name, w, h, d, pos, matKey, priority = 0.75, opts = {}) => {
    const chart = packer.request(name, (w + d) * 1.35, (h + d) * 1.05, priority);
    const holder = new THREE.Group();
    holder.name = name;
    holder.position.set(pos[0], pos[1], pos[2]);
    if (opts.rot) holder.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
    parent.add(holder);
    boxSpecs.push({ holder, w, h, d, chart, matKey, opts });
    return holder;
  };

  const { lengthX, widthZ, wallThick, deckY, springingY, shellThick, columnXs, ribXs, purlinZs } = SPEC.hall;
  const { xMin: pxMin, xMax: pxMax, zMin: pzMin, zMax: pzMax } = SPEC.pool;
  const isVariantA = SPEC.variant === 'A'; // Arched windows on North wall, solid barrel vault
  const isVariantB = !isVariantA;          // Round portholes + continuous skylight strip in barrel vault
  const skyCut = isVariantB ? SPEC.skylight : null;

  // =========================================================================
  // 1. BARREL VAULT SHELL (Intact for Variant A; Architectural Skylight Strip for Variant B)
  // =========================================================================
  const vaultInnerGeo = makeVaultShellGeo(THREE, 0, lengthX, 0.0, true, 56, 32, skyCut);
  reqPlanar(vaultInnerGeo, 'vault_inner', 36.0, 24.5, 1.50, (x, y, z, i) => [
    vaultInnerGeo.attributes.uv.getX(i),
    vaultInnerGeo.attributes.uv.getY(i),
  ]);
  addStatic(groupBoth, vaultInnerGeo, 'vaultConcrete', { hasUV2: true });

  const vaultOuterGeo = makeVaultShellGeo(THREE, -wallThick, lengthX + wallThick, shellThick, false, 36, 12, skyCut);
  addStatic(groupBoth, vaultOuterGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

  // Variant B: Architectural Vault Crown Skylight Curb Well, Glazing Bars & Skylight Panes
  if (isVariantB) {
    const sk = SPEC.skylight;
    const skLen = sk.xMax - sk.xMin;
    const skMidX = 0.5 * (sk.xMin + sk.xMax);
    const skW = sk.zMax - sk.zMin;
    const skMidZ = 0.5 * (sk.zMin + sk.zMax);
    const curbH = sk.curbHeight;

    // Deep longitudinal splayed concrete skylight curb walls (catch zenith sky light & bounce gently!)
    for (const [tag, sz, zSign] of [['N', sk.zMin, -1], ['S', sk.zMax, 1]]) {
      const py = vaultY(sz);
      // Inner light-well concrete curb rising upward above vault opening
      addBox(
        groupBoth, `skylight_curb_${tag}`, skLen + 0.36, curbH + 0.12, 0.24,
        [skMidX, py + curbH * 0.44, sz + zSign * 0.12],
        'portholeConcrete', 0.85
      );
      // Interior bevel trim frame along vault shell edge
      addBox(
        groupBoth, `skylight_lip_${tag}`, skLen + 0.36, 0.12, 0.16,
        [skMidX, py - 0.04, sz + zSign * 0.08],
        'vaultRib', 0.45
      );
      // Exterior waterproof coping cap on top of curb
      const cap = makeBeveledBoxCore(THREE, skLen + 0.50, 0.10, 0.34);
      cap.translate(skMidX, py + curbH + 0.05, sz + zSign * 0.12);
      addStatic(groupBoth, cap, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
    }
    // End curb walls sealing skylight strip cleanly at x = 4.5 and x = 31.5
    for (const [tag, sx, xSign] of [['W', sk.xMin, -1], ['E', sk.xMax, 1]]) {
      const py = vaultY(skMidZ);
      addBox(
        groupBoth, `skylight_end_${tag}`, 0.28, curbH + 0.22, skW + 0.32,
        [sx + xSign * 0.14, py + curbH * 0.38, skMidZ],
        'portholeConcrete', 0.45
      );
    }

    // Steel skylight glazing ridge & side purlin bars at top of curb well (beveled per INTERVENE #22!)
    for (const lz of [sk.zMin + 0.06, 9.18, 10.0, 10.82, sk.zMax - 0.06]) {
      const ly = vaultY(lz) + curbH - 0.04;
      const bar = makeBeveledBoxCore(THREE, skLen, 0.07, 0.065, 0.008);
      bar.translate(skMidX, ly, lz);
      addStatic(groupBoth, bar, 'steelFrame', { hasUV2: false, castShadow: false });
    }
    // Slender transverse steel skylight mullions every 1.35m (2 bays per rib spacing!)
    for (let mx = sk.xMin; mx <= sk.xMax + 0.05; mx += 1.35) {
      for (let seg = 0; seg < 6; seg++) {
        const z0 = sk.zMin + (seg / 6) * skW;
        const z1 = sk.zMin + ((seg + 1) / 6) * skW;
        const y0 = vaultY(z0) + curbH - 0.04;
        const y1 = vaultY(z1) + curbH - 0.04;
        const len = Math.hypot(z1 - z0, y1 - y0);
        const ang = Math.atan2(y1 - y0, z1 - z0);
        const bar = makeBeveledBoxCore(THREE, 0.052, 0.06, len + 0.02, 0.007);
        bar.rotateX(-ang);
        bar.translate(mx, 0.5 * (y0 + y1), 0.5 * (z0 + z1));
        addStatic(groupBoth, bar, 'steelFrame', { hasUV2: false, castShadow: false });
      }
    }

    // 1986 In-Use: clean full-length translucent architectural skylight glazing
    const skyGlassInUse = makeSkylightStripGeo(THREE, sk.xMin, sk.xMax, sk.zMin, sk.zMax, curbH - 0.04, 12, 10);
    addStatic(groupInUse, skyGlassInUse, 'glassClean', {
      hasUV2: false, castShadow: false, receiveShadow: false, glass: true, stateMask: 1,
    });

    // Present Ruin: alternating weathered dirty skylight panes & open shattered bays (real overhead shafts + sky fill!)
    const bayCount = 10; // 2.7m per structural bay from x=4.5..31.5
    for (let b = 0; b < bayCount; b++) {
      // Leave bays 1, 3, 5, 7, 8 partially open / missing panes for organic daylight shafts & zenith sky bounce!
      const bx0 = sk.xMin + b * 2.7;
      const bx1 = bx0 + 2.7;
      const isOpen = (b === 1 || b === 4 || b === 6 || b === 8);
      if (!isOpen) {
        const gRuin = makeSkylightStripGeo(THREE, bx0, bx1, sk.zMin, sk.zMax, curbH - 0.04, 8, 2);
        addStatic(groupRuin, gRuin, 'glassDirty', {
          hasUV2: false, castShadow: false, receiveShadow: false, glass: true, stateMask: 2,
        });
      } else {
        // Leave partial side panes on open bays (center shattered out cleanly between glazing bars)
        const gSideN = makeSkylightStripGeo(THREE, bx0, bx1, sk.zMin, 9.18, curbH - 0.04, 3, 1);
        addStatic(groupRuin, gSideN, 'glassDirty', {
          hasUV2: false, castShadow: false, receiveShadow: false, glass: true, stateMask: 2,
        });
      }
    }
  }

  // =========================================================================
  // 2. STRUCTURAL ARCH RIBS, CROWN SPINE, PURLINS, SPRINGING BEAMS & COLUMNS
  // =========================================================================
  const ribSpecs = [];
  for (let i = 0; i < ribXs.length; i++) {
    const rx = ribXs[i];
    const isPrimary = columnXs.some((cx) => Math.abs(cx - rx) < 0.05);
    const w = isPrimary ? 0.36 : 0.25;
    const d = isPrimary ? 0.36 : 0.25;
    const chart = packer.request(`rib_${i}`, 24.0, 1.15, isPrimary ? 0.72 : 0.58);
    ribSpecs.push({ rx, w, d, chart });
  }

  // Longitudinal purlin beams (in Variant B, center crown purlin only spans solid end bays outside skylight!)
  for (let i = 0; i < purlinZs.length; i++) {
    const pz = purlinZs[i];
    const py = vaultY(pz);
    const n = vaultInwardNormal(pz);
    const isCenter = Math.abs(pz - 10.0) < 0.1;
    const bw = isCenter ? 0.54 : 0.24;
    const bh = isCenter ? 0.30 : 0.20;
    const tilt = Math.atan2(n[2], -n[1]);
    if (isVariantB && isCenter) {
      // Solid end bays only (x=0..4.5 and x=31.5..36.0)
      addBox(groupBoth, `purlin_${i}_W`, 4.5, bh, bw, [2.25, py + n[1] * (bh * 0.45), pz + n[2] * (bh * 0.45)], 'vaultRib', 0.42, { rot: [-tilt, 0, 0] });
      addBox(groupBoth, `purlin_${i}_E`, 4.5, bh, bw, [33.75, py + n[1] * (bh * 0.45), pz + n[2] * (bh * 0.45)], 'vaultRib', 0.42, { rot: [-tilt, 0, 0] });
    } else {
      addBox(
        groupBoth, `purlin_${i}`, lengthX, bh, bw,
        [lengthX * 0.5, py + n[1] * (bh * 0.45), pz + n[2] * (bh * 0.45)],
        'vaultRib', isCenter ? 0.68 : 0.52, { rot: [-tilt, 0, 0] }
      );
    }
  }
  // Twin flanking crown ribs along z = 9.45 & 10.55 (Variant A full length; Variant B solid end bays only!)
  if (isVariantA) {
    for (const cz of [9.45, 10.55]) {
      const py = vaultY(cz);
      const n = vaultInwardNormal(cz);
      const tilt = Math.atan2(n[2], -n[1]);
      addBox(
        groupBoth, `crown_flank_${cz}`, lengthX, 0.22, 0.14,
        [lengthX * 0.5, py + n[1] * 0.10, cz + n[2] * 0.10],
        'vaultRib', 0.42, { rot: [-tilt, 0, 0] }
      );
    }
  }

  // Continuous longitudinal springing ring beams (North z=0.22 & South z=19.78 — strictly inside hall!)
  addBox(groupBoth, 'springing_N', lengthX, 0.42, 0.44, [lengthX * 0.5, springingY - 0.19, 0.22], 'vaultRib', 0.65, { geometryScale: [1, 0.40 / 0.42, 1] });
  addBox(groupBoth, 'springing_S', lengthX, 0.42, 0.44, [lengthX * 0.5, springingY - 0.19, widthZ - 0.22], 'vaultRib', 0.65);

  // Structural columns aligned 100% with primary vault ribs + flared capitals + plinths
  // Parameterized cleanly to springingY (7.45m) with ZERO z-fighting & ZERO buried UV2 texels!
  const colShaftH = springingY - 0.66 - deckY;
  const colUpperSBot = 4.21; // Rests cleanly ON TOP of south_gallery_slab (y=3.88..4.22) -> zero buried dark UV2 bleed!
  const colUpperSH = springingY - 0.36 - colUpperSBot;
  const colTieH = springingY - 0.36 - deckY;
  for (let i = 0; i < columnXs.length; i++) {
    const cx = columnXs[i];
    // Interior North column pier (z = -0.03 .. +0.44: 3cm buried cleanly inside 68cm solid wall -> ZERO z-fighting at z=0, ZERO sky leak!)
    addBox(groupBoth, `col_N_${i}`, 0.48, colShaftH, 0.47, [cx, deckY + colShaftH * 0.5, 0.205], 'columnConcrete', 0.72);
    // Exterior light-tight structural pier backing behind wall (no UV2 -> zero exterior light bleed!)
    const extPier = makeBeveledBoxCore(THREE, 0.58, springingY + 0.15, wallThick + 0.04);
    extPier.translate(cx, (springingY + 0.15) * 0.5, -wallThick * 0.5 + 0.01);
    addStatic(groupBoth, extPier, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

    addBox(groupBoth, `colPlinth_N_${i}`, 0.58, 0.22, 0.50, [cx, deckY + 0.11, 0.25], 'columnConcrete', 0.38);
    // Flared capital connecting North column smoothly to springing beam & primary arch rib
    addBox(groupBoth, `colCap1_N_${i}`, 0.58, 0.34, 0.56, [cx, springingY - 0.66, 0.28], 'vaultRib', 0.44);
    addBox(groupBoth, `colCap2_N_${i}`, 0.64, 0.32, 0.72, [cx, springingY - 0.34, 0.36], 'vaultRib', 0.44);

    // South gallery colonnade pier: upper shaft starts cleanly on top of gallery slab (y=4.21)!
    addBox(groupBoth, `col_S_${i}`, 0.48, colUpperSH, 0.52, [cx, colUpperSBot + colUpperSH * 0.5, widthZ - 0.96], 'columnConcrete', 0.54);
    // Rear tie-wall connecting South column back to z=20.0
    addBox(groupBoth, `colTie_S_${i}`, 0.34, colTieH, 0.80, [cx, deckY + colTieH * 0.5, widthZ - 0.40], 'columnConcrete', 0.44);
    // UV2-BAKED Turquoise-tiled lower pilaster cladding around South ground-floor arcade bays (fixes dark right-side pilasters!)
    addBox(groupBoth, `colTile_S_${i}`, 0.54, 3.55, 0.56, [cx, deckY + 1.775, widthZ - 0.96], 'pilasterTile', 0.62);
    // Flared upper capital tying South column cleanly to South springing beam & arch rib
    addBox(groupBoth, `colCap1_S_${i}`, 0.58, 0.34, 0.90, [cx, springingY - 0.66, widthZ - 0.68], 'vaultRib', 0.44);
    addBox(groupBoth, `colCap2_S_${i}`, 0.64, 0.32, 1.15, [cx, springingY - 0.34, widthZ - 0.56], 'vaultRib', 0.44);
  }

  // =========================================================================
  // 3. NORTH FACADE WALL (z = 0.0, deep wallThick = 0.68m!)
  //    Variant A: 6 Tall Soviet-Modernist Arched Windows (y = 1.20 .. 5.90m)
  //    Variant B: 6 Sculpted Ø3.6m Round Portholes (with deep 0.68m reveal, bevel, gasket & sill!)
  // =========================================================================
  const { centersX, centerY: phY, radius: phR } = SPEC.portholes;
  const dadoTopY = 2.00; // Creates an EXACT square 4.92m x 4.92m plaster bay around each porthole (INTERVENE.md #21!)
  const glazingZ = -0.42;

  if (isVariantA) {
    // --- VARIANT A: 6 TALL ARCHED WINDOWS REPLACING PORTHOLES ---
    const aw = SPEC.archedWindows;
    // Lower tiled dado wall: continuous apron [deckY=0.30 .. sillY=1.20] + vertical pier panels [1.20 .. 2.25] strictly between windows!
    const nDadoLow = new THREE.PlaneGeometry(lengthX, aw.sillY - deckY);
    nDadoLow.translate(lengthX * 0.5, 0.5 * (deckY + aw.sillY), 0.0);
    applyWorldBoxUV1(nDadoLow, 0.5);
    reqPlanar(nDadoLow, 'north_dado_low', 36.0, aw.sillY - deckY, 1.15, (x, y) => [x, y]);
    addStatic(groupBoth, nDadoLow, 'wallTile', { hasUV2: true });

    for (let i = 0; i < columnXs.length; i++) {
      const px0 = i === 0 ? 0.0 : aw.centersX[i - 1] + aw.halfW;
      const px1 = i === columnXs.length - 1 ? lengthX : aw.centersX[i] - aw.halfW;
      const pw = px1 - px0;
      if (pw > 0.05) {
        const pierGeo = new THREE.PlaneGeometry(pw, dadoTopY - aw.sillY);
        pierGeo.translate(0.5 * (px0 + px1), 0.5 * (aw.sillY + dadoTopY), 0.0);
        applyWorldBoxUV1(pierGeo, 0.5);
        reqPlanar(pierGeo, `north_dado_pier_${i}`, pw, dadoTopY - aw.sillY, 0.95, (x, y) => [x, y]);
        addStatic(groupBoth, pierGeo, 'wallTile', { hasUV2: true });
      }
    }

    // Upper plastered concrete North wall [2.25 .. 6.40] tracing cleanly up & over the 6 arched windows (ZERO horizontal sliver!)
    const nUpperGeo = makeNorthArchedWindowWallGeo(THREE, dadoTopY, springingY, 0.0, 1, 28);
    applyWorldBoxUV1(nUpperGeo, 0.35);
    reqPlanar(nUpperGeo, 'north_plaster', 36.0, springingY - dadoTopY, 1.40, (x, y) => [x, y]);
    addStatic(groupBoth, nUpperGeo, 'wallPlaster', { hasUV2: true });

    // Light-tight exterior North wall (z = -wallThick = -0.68) with exact matching 6 arched cutouts!
    const nExtGeo = makeNorthArchedWindowWallGeo(THREE, 0.0, springingY + 0.30, -wallThick, -1, 28);
    addStatic(groupBoth, nExtGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

    // Dado ledge strictly on solid wall piers between arched windows
    for (let i = 0; i < columnXs.length; i++) {
      const lx0 = i === 0 ? 0.0 : aw.centersX[i - 1] + aw.halfW + 0.16;
      const lx1 = i === columnXs.length - 1 ? lengthX : aw.centersX[i] - aw.halfW - 0.16;
      if (lx1 - lx0 > 0.15) {
        addBox(groupBoth, `n_dado_pier_${i}`, lx1 - lx0, 0.07, 0.09, [0.5 * (lx0 + lx1), dadoTopY, 0.035], 'columnConcrete', 0.25);
      }
    }

    for (let i = 0; i < aw.centersX.length; i++) {
      const cx = aw.centersX[i];
      const hw = aw.halfW;
      const sY = aw.sillY;
      const spY = aw.archSpringY;
      const clearR = hw - 0.07;

      // Deep 0.68m splayed architectural arch reveal + 45° bevel + sculpted surround trim
      const revGeo = makeArchedWindowReveal(THREE, cx, sY, spY, hw, wallThick, 0.14, 28);
      reqPlanar(revGeo, `arch_reveal_${i}`, 14.5, 1.35, 0.98, (x, y, z, idx) => [
        revGeo.attributes.uv.getX(idx),
        revGeo.attributes.uv.getY(idx),
      ]);
      addStatic(groupBoth, revGeo, 'portholeConcrete', { hasUV2: true });

      // Sloped interior terrazzo/concrete window sill projecting cleanly into room (drains condensation!)
      addBox(groupBoth, `arch_sill_${i}`, hw * 2.0 + 0.24, 0.09, 0.56, [cx, sY - 0.025, -0.14], 'portholeConcrete', 0.45, {
        rot: [0.055, 0, 0],
      });

      // Recessed dark rubber gasket seal + steel perimeter sash frame at z = -0.40 .. -0.44
      const gasketArch = new THREE.TorusGeometry(clearR + 0.015, 0.034, 8, 32, Math.PI);
      gasketArch.translate(cx, spY, glazingZ + 0.025);
      addStatic(groupBoth, gasketArch, 'rubberTread', { hasUV2: false });
      const steelArch = new THREE.TorusGeometry(clearR - 0.015, 0.042, 8, 32, Math.PI);
      steelArch.translate(cx, spY, glazingZ);
      addStatic(groupBoth, steelArch, 'steelFrame', { hasUV2: false });

      // Side jamb rubber gaskets + steel sash uprights
      const jambH = spY - sY;
      for (const sgn of [-1, 1]) {
        const gJ = makeBeveledBoxCore(THREE, 0.042, jambH, 0.055);
        gJ.translate(cx + sgn * (clearR + 0.012), sY + jambH * 0.5, glazingZ + 0.025);
        addStatic(groupBoth, gJ, 'rubberTread', { hasUV2: false });
        const sJ = makeBeveledBoxCore(THREE, 0.055, jambH, 0.085);
        sJ.translate(cx + sgn * (clearR - 0.018), sY + jambH * 0.5, glazingZ);
        addStatic(groupBoth, sJ, 'steelFrame', { hasUV2: false });
      }
      // Bottom sill gasket + steel sill bar
      const gSill = makeBeveledBoxCore(THREE, clearR * 2.04, 0.042, 0.055);
      gSill.translate(cx, sY + 0.022, glazingZ + 0.025);
      addStatic(groupBoth, gSill, 'rubberTread', { hasUV2: false });
      const sSill = makeBeveledBoxCore(THREE, clearR * 2.0, 0.055, 0.085);
      sSill.translate(cx, sY + 0.04, glazingZ);
      addStatic(groupBoth, sSill, 'steelFrame', { hasUV2: false });

      // Soviet-modernist steel mullions: horizontal arch springing transom + 2 lower horizontals + 2 vertical mullions + radial fanlight spokes!
      for (const my of [2.15, 3.12, spY]) {
        const th = Math.abs(my - spY) < 0.05 ? 0.068 : 0.045;
        const hBar = makeBeveledBoxCore(THREE, clearR * 2.0, th, 0.08);
        hBar.translate(cx, my, glazingZ);
        addStatic(groupBoth, hBar, 'steelFrame', { hasUV2: false });
      }
      for (const dx of [-0.62, 0.62]) {
        const topArchY = spY + Math.sqrt(Math.max(0.05, clearR * clearR - dx * dx));
        const mh = topArchY - sY;
        const vBar = makeBeveledBoxCore(THREE, 0.048, mh, 0.08);
        vBar.translate(cx + dx, sY + mh * 0.5, glazingZ);
        addStatic(groupBoth, vBar, 'steelFrame', { hasUV2: false });
      }
      // Subtle center vertical mullion in lower half + arch keystone mullion
      const cBar = makeBeveledBoxCore(THREE, 0.042, spY + clearR - sY, 0.075);
      cBar.translate(cx, 0.5 * (sY + spY + clearR), glazingZ);
      addStatic(groupBoth, cBar, 'steelFrame', { hasUV2: false });
      // Graceful inner semicircular fanlight arc at r = clearR * 0.52
      const fanArc = new THREE.TorusGeometry(clearR * 0.52, 0.024, 6, 24, Math.PI);
      fanArc.translate(cx, spY, glazingZ);
      addStatic(groupBoth, fanArc, 'steelFrame', { hasUV2: false });

      // 1986 Intact clean arched glass pane
      const glassArchInUse = makeArchedGlassGeo(THREE, cx, sY, spY, clearR, glazingZ, 28);
      addStatic(groupInUse, glassArchInUse, 'glassClean', {
        hasUV2: false, castShadow: false, receiveShadow: false, glass: true, stateMask: 1,
      });

      // Ruin: realistic fractured glass remnants clinging to arched steel bezel
      const brokenArch = makeBrokenArchedGlassGeo(THREE, cx, sY, spY, clearR, glazingZ, 800 + i * 37);
      addStatic(groupRuin, brokenArch, 'glassDirty', {
        hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 2,
      });
    }
  } else {
    // --- VARIANT B: Ø3.00m apertures with equal 0.81m wall margins and 0.68m reveals. ---
    // 4.92m square clear bay: y=2.03..6.95, x=center +/-2.46.
    // A 1.65m collar gives EXACT 0.81m clear wall on all four sides.
    // Keep the 1.50m aperture unchanged for the lighting lane's optical model.
    const ringOuterR = phR + 0.15;

    // Continuous solid lower tiled dado wainscot [deckY=0.30 .. dadoTopY=2.25] along full 36m North wall
    const nDadoGeo = new THREE.PlaneGeometry(lengthX, dadoTopY - deckY);
    nDadoGeo.translate(lengthX * 0.5, 0.5 * (deckY + dadoTopY), 0.0);
    applyWorldBoxUV1(nDadoGeo, 0.5);
    reqPlanar(nDadoGeo, 'north_dado', 36.0, dadoTopY - deckY, 1.25, (x, y) => [x, y]);
    addStatic(groupBoth, nDadoGeo, 'wallTile', { hasUV2: true });

    // Crisp concrete wainscot cap rail at y = 2.25 (z = 0.0 .. +0.07) matching East wall dado ledge
    addBox(groupBoth, 'north_dado_ledge', lengthX, 0.07, 0.09, [lengthX * 0.5, dadoTopY, 0.035], 'columnConcrete', 0.55, { geometryScale: [1, 0.06 / 0.07, 1] });

    // Solid upper plastered concrete North wall [dadoTopY=2.25 .. springingY=6.40] punched ONLY by 6 circular Ø3.6m holes!
    const nUpperGeo = makeNorthSolidPortholeWallGeo(THREE, dadoTopY, springingY, 0.0, 1, 48);
    applyWorldBoxUV1(nUpperGeo, 0.35);
    reqPlanar(nUpperGeo, 'north_plaster', 36.0, springingY - dadoTopY, 1.40, (x, y) => [x, y]);
    addStatic(groupBoth, nUpperGeo, 'wallPlaster', { hasUV2: true });

    // Solid light-tight exterior North wall (z = -wallThick = -0.68) with exact 6 circular cutouts ONLY!
    const nExtGeo = makeNorthSolidPortholeWallGeo(THREE, 0.0, springingY + 0.30, -wallThick, -1, 48);
    addStatic(groupBoth, nExtGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

    for (let i = 0; i < centersX.length; i++) {
      const cx = centersX[i];
      const clearR = phR - 0.075; // 1.725m recessed glazing aperture inside 0.68m masonry reveal!

      // Sculpted deep 0.68m circular concrete reveal + splayed interior wall + 45° light-catching bevel + collar
      const ringGeo = makePortholeRingAndReveal(THREE, cx, phY, phR, wallThick, 0.15, ringOuterR, 48);
      reqPlanar(ringGeo, `porthole_ring_${i}`, 12.5, 1.45, 0.98, (x, y, z, idx) => [
        ringGeo.attributes.uv.getX(idx),
        ringGeo.attributes.uv.getY(idx),
      ]);
      addStatic(groupBoth, ringGeo, 'portholeConcrete', { hasUV2: true });

      // Dark vulcanized rubber compression gasket ring seated deeply inside glazing rebate (z = -0.39)
      const gasketGeo = new THREE.TorusGeometry(clearR + 0.015, 0.038, 8, 48);
      gasketGeo.translate(cx, phY, glazingZ + 0.03);
      addStatic(groupBoth, gasketGeo, 'rubberTread', { hasUV2: false });

      // Recessed circular steel sash frame hoop inside the deep masonry reveal (z = -0.42)
      const frameGeo = new THREE.TorusGeometry(clearR - 0.02, 0.048, 8, 48);
      frameGeo.translate(cx, phY, glazingZ);
      addStatic(groupBoth, frameGeo, 'steelFrame', { hasUV2: false });

      // Sloped interior terrazzo/concrete sill nestled cleanly inside lower arc of the deep porthole reveal!
      addBox(groupBoth, `porthole_sill_${i}`, 1.18, 0.075, 0.44, [cx, phY - phR + 0.10, -0.20], 'portholeConcrete', 0.36, {
        rot: [0.05, 0, 0],
      });

      // Clean vertical & subtle horizontal steel mullions strictly INSIDE recessed circular porthole
      for (const dx of [-0.76, 0.0, 0.76]) {
        const h = 2.0 * Math.sqrt(Math.max(0.05, (clearR - 0.02) ** 2 - dx * dx));
        const mGeo = makeBeveledBoxCore(THREE, 0.048, h, 0.082, 0.008);
        mGeo.translate(cx + dx, phY, glazingZ);
        addStatic(groupBoth, mGeo, 'steelFrame', { hasUV2: false });
      }
      for (const dy of [-0.52, 0.52]) {
        const w = 2.0 * Math.sqrt(Math.max(0.05, (clearR - 0.02) ** 2 - dy * dy));
        const mGeo = makeBeveledBoxCore(THREE, w, 0.042, 0.074, 0.008);
        mGeo.translate(cx, phY + dy, glazingZ);
        addStatic(groupBoth, mGeo, 'steelFrame', { hasUV2: false });
      }

      // 1986 Intact double-glazing circular pane deeply recessed at z = -0.42
      const glassInUseGeo = new THREE.CircleGeometry(clearR - 0.02, 48);
      glassInUseGeo.translate(cx, phY, glazingZ);
      addStatic(groupInUse, glassInUseGeo, 'glassClean', {
        hasUV2: false, castShadow: false, receiveShadow: false, glass: true, stateMask: 1,
      });

      // Ruin: realistic fractured glass remnants clinging to deeply recessed circular porthole frame
      const brokenGeo = makeBrokenGlassGeo(THREE, cx, phY, clearR, glazingZ, 700 + i * 31);
      addStatic(groupRuin, brokenGeo, 'glassDirty', {
        hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 2,
      });
    }
  }

  // Cast-iron Soviet ribbed radiators & painted wooden deck benches below each of the 6 North bays (BOTH Variants!)
  for (let i = 0; i < centersX.length; i++) {
    const cx = centersX[i];
    const radW = 2.05;
    const finCount = 14;
    for (let f = 0; f < finCount; f++) {
      const fx = cx - radW * 0.5 + (f / (finCount - 1)) * radW;
      const finGeo = makeBeveledBoxCore(THREE, 0.055, 0.52, 0.13, 0.011);
      finGeo.translate(fx, 0.70, 0.12);
      addStatic(groupBoth, finGeo, 'radiatorMetal', { hasUV2: false });
    }
    for (const py of [0.48, 0.92]) {
      const pipeGeo = makeBeveledCylinder(THREE, 0.022, 0.022, radW + 0.16, 8);
      pipeGeo.rotateZ(Math.PI * 0.5);
      pipeGeo.translate(cx, py, 0.12);
      addStatic(groupBoth, pipeGeo, 'radiatorMetal', { hasUV2: false });
    }
    for (const bx of [cx - radW * 0.42, cx + radW * 0.42]) {
      const brk = makeBeveledBoxCore(THREE, 0.04, 0.05, 0.16, 0.006);
      brk.translate(bx, 0.86, 0.07);
      addStatic(groupBoth, brk, 'steelFrame', { hasUV2: false });
    }

    // Low Soviet white painted wooden deck bench in front of each north radiator (concept v4!)
    addBox(groupBoth, `n_bench_top_${i}`, 2.15, 0.06, 0.38, [cx, deckY + 0.36, 0.52], 'benchWood', 0.25);
    addBox(groupBoth, `n_bench_legL_${i}`, 0.10, 0.34, 0.32, [cx - 0.85, deckY + 0.17, 0.52], 'columnConcrete', 0.18);
    addBox(groupBoth, `n_bench_legR_${i}`, 0.10, 0.34, 0.32, [cx + 0.85, deckY + 0.17, 0.52], 'columnConcrete', 0.18);
  }

  // Two orange/white Soviet lifebuoys hung on north piers (concept v4!)
  for (const lbx of [12.6, 23.4]) {
    const buoy = new THREE.TorusGeometry(0.30, 0.075, 10, 22);
    buoy.translate(lbx, 1.82, 0.48);
    addStatic(groupBoth, buoy, 'lifeguardRed', { hasUV2: false });
  }

  // =========================================================================
  // 4. SOUTH WALL (z = 20.0) — TWO-STORY SPECTATOR GALLERY & DEEP CORRIDOR PORTALS (INTERVENE #46 & #47!)
  // =========================================================================
  // 3 real punched doorway bays at x = 4.5, 15.3, 26.1 (leading into real 6.5m-deep 3D perspective corridors!).
  // Alternate solid wall bays (x = 9.9, 20.7, 31.5) hold the South benches — ZERO bench blocking any door!
  const doorBays = [0, 2, 4];
  const doorHalfW = 1.02;
  const doorH = 2.50;
  const doorXs = doorBays.map((bi) => 0.5 * (columnXs[bi] + columnXs[bi + 1])); // [4.5, 15.3, 26.1]

  // Build punched South lower dado wall (z = 20.0) with real openings at the 3 corridor doors
  let cursorX = 0.0;
  let sSegIdx = 0;
  for (const dx of doorXs) {
    const xL = dx - doorHalfW, xR = dx + doorHalfW;
    if (xL > cursorX + 0.01) {
      const segW = xL - cursorX;
      const seg = new THREE.PlaneGeometry(segW, 4.05 - deckY);
      seg.rotateY(Math.PI);
      seg.translate(0.5 * (cursorX + xL), deckY + (4.05 - deckY) * 0.5, widthZ);
      applyWorldBoxUV1(seg, 0.5);
      reqPlanar(seg, `south_dado_s${sSegIdx++}`, segW, 3.75, 1.10, (x, y) => [x, y]);
      addStatic(groupBoth, seg, 'wallTile', { hasUV2: true });
    }
    // Lintel strip above doorway opening (y = deckY + doorH .. 4.05)
    const lintH = 4.05 - (deckY + doorH);
    const lint = new THREE.PlaneGeometry(doorHalfW * 2.0, lintH);
    lint.rotateY(Math.PI);
    lint.translate(dx, deckY + doorH + lintH * 0.5, widthZ);
    applyWorldBoxUV1(lint, 0.5);
    reqPlanar(lint, `south_dado_l${sSegIdx++}`, doorHalfW * 2.0, lintH, 1.05, (x, y) => [x, y]);
    addStatic(groupBoth, lint, 'wallTile', { hasUV2: true });
    cursorX = xR;
  }
  if (lengthX > cursorX + 0.01) {
    const segW = lengthX - cursorX;
    const seg = new THREE.PlaneGeometry(segW, 4.05 - deckY);
    seg.rotateY(Math.PI);
    seg.translate(0.5 * (cursorX + lengthX), deckY + (4.05 - deckY) * 0.5, widthZ);
    applyWorldBoxUV1(seg, 0.5);
    reqPlanar(seg, `south_dado_s${sSegIdx++}`, segW, 3.75, 1.10, (x, y) => [x, y]);
    addStatic(groupBoth, seg, 'wallTile', { hasUV2: true });
  }

  const sHighGeo = new THREE.PlaneGeometry(lengthX, springingY - 4.05);
  sHighGeo.rotateY(Math.PI);
  sHighGeo.translate(lengthX * 0.5, 4.05 + (springingY - 4.05) * 0.5, widthZ);
  applyWorldBoxUV1(sHighGeo, 0.35);
  reqPlanar(sHighGeo, 'south_plaster', 36.0, 2.35, 1.05, (x, y) => [x, y]);
  addStatic(groupBoth, sHighGeo, 'wallPlaster', { hasUV2: true });

  // South exterior light-tight backwall moved behind the 8.2m deep corridors (z = widthZ + 8.50) so corridors are unobstructed!
  const sExtGeo = new THREE.PlaneGeometry(lengthX + wallThick * 2, springingY + 0.5);
  sExtGeo.translate(lengthX * 0.5, (springingY + 0.5) * 0.5, widthZ + 8.50);
  addStatic(groupBoth, sExtGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

  // Continuous cantilevered South Gallery Slab (y = 3.88..4.22, z = 18.68..20.0 — matches concept v4!)
  addBox(groupBoth, 'south_gallery_slab', 33.0, 0.34, 1.34, [18.0, 4.05, widthZ - 0.67], 'columnConcrete', 0.85);
  // Upper gallery arched spandrel lintel beam along z = 18.88 (tied cleanly to raised springingY!)
  addBox(groupBoth, 'south_gallery_header', 33.0, 0.55, 0.38, [18.0, springingY - 0.45, widthZ - 1.05], 'vaultRib', 0.60);

  // Gallery tubular steel handrail (y = 5.18, z = 18.74) + vertical posts
  const galRailGeo = makeBeveledCylinder(THREE, 0.026, 0.026, 32.8, 8);
  galRailGeo.rotateZ(Math.PI * 0.5);
  galRailGeo.translate(18.0, 5.18, widthZ - 1.24);
  addStatic(groupBoth, galRailGeo, 'steelChrome', { hasUV2: false });
  const galMidGeo = galRailGeo.clone();
  galMidGeo.translate(0, -0.44, 0);
  addStatic(groupBoth, galMidGeo, 'steelChrome', { hasUV2: false });
  for (let gx = 2.0; gx <= 34.0; gx += 2.0) {
    const post = makeBeveledCylinder(THREE, 0.020, 0.020, 0.96, 6);
    post.translate(gx, 4.70, widthZ - 1.24);
    addStatic(groupBoth, post, 'steelChrome', { hasUV2: false });
  }

  // Lower South arcade trim & 3 REAL 6.5m-deep 3D perspective changing-room corridors behind broken/glass doors!
  for (let i = 0; i < columnXs.length - 1; i++) {
    const cx = 0.5 * (columnXs[i] + columnXs[i + 1]);
    addBox(groupBoth, `s_bay_trim_${i}`, 4.85, 0.18, 0.24, [cx, 3.80, widthZ - 0.98], 'pilasterTile', 0.34);

    if (!doorBays.includes(i)) continue;

    // 1. Real 8.2m-deep, 2.96m-wide 3D perspective changing-room corridor behind each portal (z = 20.0 .. 28.2)
    //    Wide enough that oblique sightlines from Cameras A, B, and C all see deep vanishing-point geometry!
    const corrDepth = 8.20;
    const corrHalfW = 1.48;
    const corrH = 2.86;
    const corrZ0 = widthZ;
    const corrZMid = corrZ0 + corrDepth * 0.5;

    // Corridor floor (deck tiles receding in perspective, catching far window backlight!)
    const cFlr = new THREE.PlaneGeometry(corrHalfW * 2.0, corrDepth);
    cFlr.rotateX(-Math.PI * 0.5);
    cFlr.translate(cx, deckY, corrZMid);
    applyWorldBoxUV1(cFlr, 0.5);
    addStatic(groupBoth, cFlr, 'deckTile', { hasUV2: false });

    // Corridor ceiling
    const cCeil = new THREE.PlaneGeometry(corrHalfW * 2.0, corrDepth);
    cCeil.rotateX(Math.PI * 0.5);
    cCeil.translate(cx, deckY + corrH, corrZMid);
    applyWorldBoxUV1(cCeil, 0.35);
    addStatic(groupBoth, cCeil, 'vaultConcrete', { hasUV2: false });

    // Corridor left & right tiled lower dado + upper plaster walls + 2 recessed dark changing-room side alcoves
    for (const sgn of [-1, 1]) {
      const wx = cx + sgn * corrHalfW;
      const rotY = sgn < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      const wLow = new THREE.PlaneGeometry(corrDepth, 1.85);
      wLow.rotateY(rotY);
      wLow.translate(wx, deckY + 0.925, corrZMid);
      applyWorldBoxUV1(wLow, 0.5);
      addStatic(groupBoth, wLow, 'wallTile', { hasUV2: false });

      const wUp = new THREE.PlaneGeometry(corrDepth, corrH - 1.85);
      wUp.rotateY(rotY);
      wUp.translate(wx, deckY + 1.85 + (corrH - 1.85) * 0.5, corrZMid);
      applyWorldBoxUV1(wUp, 0.35);
      addStatic(groupBoth, wUp, 'wallPlaster', { hasUV2: false });

      // Side changing-room doorway silhouettes along corridor walls (unmistakable 3D perspective cues!)
      for (const alcZ of [2.45, 5.75]) {
        const alc = makeBeveledBoxCore(THREE, 0.08, 2.08, 1.04, 0.010);
        alc.translate(wx - sgn * 0.04, deckY + 1.04, corrZ0 + alcZ);
        addStatic(groupBoth, alc, 'doorDark', { hasUV2: false });
        const trimT = makeBeveledBoxCore(THREE, 0.12, 0.09, 1.16, 0.008);
        trimT.translate(wx - sgn * 0.05, deckY + 2.11, corrZ0 + alcZ);
        addStatic(groupBoth, trimT, 'steelFrame', { hasUV2: false });
      }
    }

    // 4 bold receding structural concrete portal ribs & pilasters down the 8.2m corridor (strong vanishing-point rhythm!)
    for (const dz of [1.6, 3.3, 5.0, 6.7]) {
      const bm = makeBeveledBoxCore(THREE, corrHalfW * 2.0, 0.30, 0.24, 0.014);
      bm.translate(cx, deckY + corrH - 0.15, corrZ0 + dz);
      addStatic(groupBoth, bm, 'columnConcrete', { hasUV2: false });
      for (const sgn of [-1, 1]) {
        const pil = makeBeveledBoxCore(THREE, 0.22, corrH - 0.22, 0.22, 0.012);
        pil.translate(cx + sgn * (corrHalfW - 0.11), deckY + (corrH - 0.22) * 0.5, corrZ0 + dz);
        addStatic(groupBoth, pil, 'pilasterTile', { hasUV2: false });
      }
    }

    // 3 receding corridor ceiling bulkhead lamps (glowing softly in 1986, dark OFF in Ruin)
    for (const dz of [2.45, 4.15, 5.85]) {
      const fix = makeBeveledBoxCore(THREE, 0.42, 0.09, 0.22, 0.010);
      fix.translate(cx, deckY + corrH - 0.05, corrZ0 + dz);
      addStatic(groupBoth, fix, 'lampGlobe', { hasUV2: false, castShadow: false });
    }

    // Corridor far end wall + bright distant frosted South exterior window (strong luminous vanishing-point depth!)
    const cEnd = new THREE.PlaneGeometry(corrHalfW * 2.0, corrH);
    cEnd.rotateY(Math.PI);
    cEnd.translate(cx, deckY + corrH * 0.5, corrZ0 + corrDepth);
    applyWorldBoxUV1(cEnd, 0.35);
    addStatic(groupBoth, cEnd, 'wallPlaster', { hasUV2: false });

    const cFarWin = new THREE.PlaneGeometry(1.72, 1.62);
    cFarWin.rotateY(Math.PI);
    cFarWin.translate(cx, deckY + 1.56, corrZ0 + corrDepth - 0.03);
    addStatic(groupBoth, cFarWin, 'corridorFarWindow', { hasUV2: false, castShadow: false });
    // Mullion cross over far corridor window so perspective reads crisply
    const fwV = makeBeveledBoxCore(THREE, 0.05, 1.64, 0.06, 0.006);
    fwV.translate(cx, deckY + 1.56, corrZ0 + corrDepth - 0.05);
    addStatic(groupBoth, fwV, 'steelFrame', { hasUV2: false, castShadow: false });
    const fwH = makeBeveledBoxCore(THREE, 1.74, 0.05, 0.06, 0.006);
    fwH.translate(cx, deckY + 1.64, corrZ0 + corrDepth - 0.05);
    addStatic(groupBoth, fwH, 'steelFrame', { hasUV2: false, castShadow: false });

    // 2. Crisp beveled Soviet steel/timber double-door outer jambs & transom head (embedded cleanly into South wall!)
    for (const dx of [-1.04, 1.04]) {
      const fr = makeBeveledBoxCore(THREE, 0.08, doorH + 0.08, 0.28, 0.012);
      fr.translate(cx + dx, deckY + (doorH + 0.08) * 0.5, widthZ + 0.02);
      addStatic(groupBoth, fr, 'steelFrame', { hasUV2: false });
    }
    for (const dy of [1.98, doorH + 0.04]) {
      const tr = makeBeveledBoxCore(THREE, 2.16, 0.08, 0.28, 0.012);
      tr.translate(cx, deckY + dy, widthZ + 0.02);
      addStatic(groupBoth, tr, 'steelFrame', { hasUV2: false });
    }

    // 3. 1986 IN-USE: Closed clean double doors with lower 0.68m kickplates + clear architectural glass revealing 8.2m corridor!
    const midMullInUse = makeBeveledBoxCore(THREE, 0.07, 1.98, 0.14, 0.010);
    midMullInUse.translate(cx, deckY + 0.99, widthZ + 0.02);
    addStatic(groupInUse, midMullInUse, 'steelFrame', { hasUV2: false, stateMask: 1 });
    const midBarInUse = makeBeveledBoxCore(THREE, 2.02, 0.07, 0.12, 0.010);
    midBarInUse.translate(cx, deckY + 0.68, widthZ + 0.02);
    addStatic(groupInUse, midBarInUse, 'steelFrame', { hasUV2: false, stateMask: 1 });
    for (const side of [-0.51, 0.51]) {
      const kick = makeBeveledBoxCore(THREE, 0.94, 0.64, 0.05, 0.008);
      kick.translate(cx + side, deckY + 0.32, widthZ + 0.02);
      addStatic(groupInUse, kick, 'steelFrame', { hasUV2: false, stateMask: 1 });
    }
    const upperGlass = new THREE.PlaneGeometry(1.98, doorH - 0.70);
    upperGlass.rotateY(Math.PI);
    upperGlass.translate(cx, deckY + 0.70 + (doorH - 0.70) * 0.5, widthZ + 0.02);
    addStatic(groupInUse, upperGlass, 'vestibuleDoor', { hasUV2: false, castShadow: false, stateMask: 1 });

    // 4. RUIN: Left leaf closed with shattered glass corner shards; Right leaf swung AJAR inward (+42 deg) into corridor!
    //    Reveals the deep receding tiled corridor, portal ribs, and backlit far window directly! (INTERVENE #47!)
    const leftStileR = makeBeveledBoxCore(THREE, 0.06, 1.96, 0.10, 0.008);
    leftStileR.translate(cx - 0.03, deckY + 0.98, widthZ + 0.02);
    addStatic(groupRuin, leftStileR, 'steelFrame', { hasUV2: false, stateMask: 2 });
    const leftBarR = makeBeveledBoxCore(THREE, 0.98, 0.07, 0.10, 0.008);
    leftBarR.translate(cx - 0.51, deckY + 0.68, widthZ + 0.02);
    addStatic(groupRuin, leftBarR, 'steelFrame', { hasUV2: false, stateMask: 2 });
    const leftKickR = makeBeveledBoxCore(THREE, 0.94, 0.64, 0.05, 0.008);
    leftKickR.translate(cx - 0.51, deckY + 0.32, widthZ + 0.02);
    addStatic(groupRuin, leftKickR, 'steelFrame', { hasUV2: false, stateMask: 2 });

    // Right Ruin door leaf pivoted inward around hinge at (cx + 1.00, widthZ + 0.04) by +42 deg into corridor!
    const ajarAng = 0.74;
    const placeAjar = (g) => {
      g.translate(-0.49, 0, 0);
      g.rotateY(-ajarAng);
      g.translate(cx + 1.00, 0, widthZ + 0.04);
      return g;
    };
    const rKick = makeBeveledBoxCore(THREE, 0.94, 0.64, 0.05, 0.008);
    rKick.translate(0, deckY + 0.32, 0);
    addStatic(groupRuin, placeAjar(rKick), 'steelFrame', { hasUV2: false, stateMask: 2 });
    const rStileInner = makeBeveledBoxCore(THREE, 0.06, 1.94, 0.07, 0.008);
    rStileInner.translate(-0.46, deckY + 0.97, 0);
    addStatic(groupRuin, placeAjar(rStileInner), 'steelFrame', { hasUV2: false, stateMask: 2 });
    const rTopRail = makeBeveledBoxCore(THREE, 0.96, 0.07, 0.07, 0.008);
    rTopRail.translate(0, deckY + 1.91, 0);
    addStatic(groupRuin, placeAjar(rTopRail), 'steelFrame', { hasUV2: false, stateMask: 2 });
    const rMidRail = makeBeveledBoxCore(THREE, 0.96, 0.07, 0.07, 0.008);
    rMidRail.translate(0, deckY + 0.68, 0);
    addStatic(groupRuin, placeAjar(rMidRail), 'steelFrame', { hasUV2: false, stateMask: 2 });

    // Jagged broken door glass remnants in Ruin clinging to left leaf & transom corners (center & ajar leaf wide open!)
    const shardPos = [];
    const shardNorm = [];
    const pushShard = (ax, ay, bx, by, cxp, cyp) => {
      const zp = widthZ + 0.02;
      shardPos.push(ax, ay, zp, bx, by, zp, cxp, cyp, zp);
      shardNorm.push(0, 0, -1, 0, 0, -1, 0, 0, -1);
    };
    const yBot = deckY + 0.72, yMid = deckY + 1.94, yTop = deckY + doorH;
    pushShard(cx - 0.99, yMid, cx - 0.56, yMid, cx - 0.99, yMid - 0.44);
    pushShard(cx - 0.99, yBot, cx - 0.60, yBot, cx - 0.99, yBot + 0.36);
    pushShard(cx - 0.06, yBot, cx - 0.40, yBot, cx - 0.06, yBot + 0.28);
    pushShard(cx - 0.99, yTop, cx - 0.48, yTop, cx - 0.99, yMid + 0.14);
    pushShard(cx + 0.99, yTop, cx + 0.52, yTop, cx + 0.99, yMid + 0.18);
    const brokenDoorGeo = new THREE.BufferGeometry();
    brokenDoorGeo.setAttribute('position', new THREE.Float32BufferAttribute(shardPos, 3));
    brokenDoorGeo.setAttribute('normal', new THREE.Float32BufferAttribute(shardNorm, 3));
    addStatic(groupRuin, brokenDoorGeo, 'glassDirty', { hasUV2: false, castShadow: false, stateMask: 2, glass: true });
  }

  // =========================================================================
  // 5. EAST WALL (x = 36.0) + MONUMENTAL ARCHED SOVIET COSMIC MOSAIC
  // =========================================================================
  const eWallGeo = makeArchedWallGeo(THREE, lengthX, 0, widthZ, deckY, -1, 56, 0.08);
  applyWorldBoxUV1(eWallGeo, 0.35);
  reqPlanar(eWallGeo, 'east_wall', 20.0, 10.7, 1.25, (x, y, z) => [z, y]);
  addStatic(groupBoth, eWallGeo, 'wallPlaster', { hasUV2: true });

  // East lower tiled dado band + top concrete wainscot trim ledge
  const eDadoGeo = new THREE.PlaneGeometry(widthZ, 2.25 - deckY);
  eDadoGeo.rotateY(-Math.PI * 0.5);
  eDadoGeo.translate(lengthX - 0.02, deckY + (2.25 - deckY) * 0.5, widthZ * 0.5);
  applyWorldBoxUV1(eDadoGeo, 0.5);
  reqPlanar(eDadoGeo, 'east_dado', 20.0, 1.95, 0.95, (x, y, z) => [z, y]);
  addStatic(groupBoth, eDadoGeo, 'wallTile', { hasUV2: true });

  addBox(groupBoth, 'east_dado_ledge', 0.12, 0.10, widthZ, [lengthX - 0.06, 2.24, widthZ * 0.5], 'columnConcrete', 0.35);

  // Monumental Arched Cosmic Mosaic filling East lunette under barrel vault!
  const mosaicGeo = makeArchedMosaicGeo(THREE, SPEC.mosaic.x, SPEC.mosaic.zMin, SPEC.mosaic.zMax, SPEC.mosaic.yMin, 48);
  reqPlanar(mosaicGeo, 'east_mosaic', 15.4, 8.0, 1.50, (x, y, z) => [z, y]);
  addStatic(groupBoth, mosaicGeo, 'cosmicMosaic', { hasUV2: true });

  const mosaicFrameGeo = makeArchedMosaicFrameGeo(THREE, SPEC.mosaic.x, SPEC.mosaic.zMin, SPEC.mosaic.zMax, SPEC.mosaic.yMin, 48);
  addStatic(groupBoth, mosaicFrameGeo, 'steelFrame', { hasUV2: false, castShadow: false });

  // NE Wall Details from concept v4: recessed passage doorway + ventilation grille + wall clock
  addBox(groupBoth, 'east_ne_door', 0.14, 2.15, 1.35, [lengthX - 0.07, deckY + 1.075, 1.40], 'doorDark', 0.3);
  addBox(groupBoth, 'east_ne_vent', 0.08, 0.72, 0.72, [lengthX - 0.05, 3.65, 1.45], 'steelFrame', 0.2);

  // East wall exterior blocker (48 segs + 0.24m arch overhang into outer vault shell -> zero seam ticks!)
  const eExtGeo = makeArchedWallGeo(THREE, lengthX + wallThick, -wallThick, widthZ + wallThick, 0, 1, 48, 0.24);
  addStatic(groupBoth, eExtGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

  // =========================================================================
  // 6. WEST WALL (x = 0.0) + MAIN ENTRANCE PORTAL (from changing rooms)
  // =========================================================================
  const wWallGeo = makeArchedWallGeo(THREE, 0.0, 0, widthZ, deckY, 1, 56, 0.08);
  applyWorldBoxUV1(wWallGeo, 0.35);
  reqPlanar(wWallGeo, 'west_wall', 20.0, 10.7, 1.0, (x, y, z) => [z, y]);
  addStatic(groupBoth, wWallGeo, 'wallPlaster', { hasUV2: true });

  const wDadoGeo = new THREE.PlaneGeometry(widthZ, 3.00 - deckY);
  wDadoGeo.rotateY(Math.PI * 0.5);
  wDadoGeo.translate(0.02, deckY + (3.00 - deckY) * 0.5, widthZ * 0.5);
  applyWorldBoxUV1(wDadoGeo, 0.5);
  reqPlanar(wDadoGeo, 'west_dado', 20.0, 2.7, 0.85, (x, y, z) => [z, y]);
  addStatic(groupBoth, wDadoGeo, 'wallTile', { hasUV2: true });

  // Main West Entrance portal (width 2.8m centered z=10.0) with crisp Soviet double-door mullions & chrome handles
  addBox(groupBoth, 'west_portal_frame_L', 0.28, 2.70, 0.22, [0.12, deckY + 1.35, 8.5], 'columnConcrete', 0.35);
  addBox(groupBoth, 'west_portal_frame_R', 0.28, 2.70, 0.22, [0.12, deckY + 1.35, 11.5], 'columnConcrete', 0.35);
  addBox(groupBoth, 'west_portal_lintel', 0.28, 0.26, 3.22, [0.12, deckY + 2.83, 10.0], 'columnConcrete', 0.35);
  addBox(groupBoth, 'west_door', 0.08, 2.60, 2.76, [0.06, deckY + 1.30, 10.0], 'doorDark', 0.35);
  // Double-door vertical center stile, transom bar & twin stainless push bars
  for (const dz of [-1.32, 0.0, 1.32]) {
    const wf = makeBeveledBoxCore(THREE, 0.12, 2.64, 0.08, 0.010);
    wf.translate(0.11, deckY + 1.32, 10.0 + dz);
    addStatic(groupBoth, wf, 'steelFrame', { hasUV2: false });
  }
  for (const dy of [0.95, 2.02, 2.62]) {
    const wt = makeBeveledBoxCore(THREE, 0.12, 0.08, 2.72, 0.010);
    wt.translate(0.11, deckY + dy, 10.0);
    addStatic(groupBoth, wt, 'steelFrame', { hasUV2: false });
  }
  for (const side of [-0.18, 0.18]) {
    const hdl = makeBeveledCylinder(THREE, 0.014, 0.014, 0.38, 6);
    hdl.translate(0.18, deckY + 1.12, 10.0 + side);
    addStatic(groupBoth, hdl, 'steelChrome', { hasUV2: false });
  }
  // West tiled dado cap cornice (y = 3.00m) + classic Pripyat Lazurny round wall clock housing above entrance (Cam C anchor!)
  addBox(groupBoth, 'west_dado_cap', 0.14, 0.11, widthZ - 0.6, [0.06, 3.04, widthZ * 0.5], 'columnConcrete', 0.35);
  const wClockRim = makeBeveledCylinder(THREE, 0.54, 0.56, 0.12, 24);
  wClockRim.rotateZ(Math.PI * 0.5);
  wClockRim.translate(0.08, 5.55, 10.0);
  addStatic(groupBoth, wClockRim, 'steelFrame', { hasUV2: false });
  const wClockFace = makeBeveledCylinder(THREE, 0.48, 0.48, 0.04, 24);
  wClockFace.rotateZ(Math.PI * 0.5);
  wClockFace.translate(0.13, 5.55, 10.0);
  addStatic(groupInUse, wClockFace, 'vaultConcrete', { hasUV2: false, stateMask: 1 });
  const wClockFaceRuin = wClockFace.clone();
  addStatic(groupRuin, wClockFaceRuin, 'doorDark', { hasUV2: false, stateMask: 2 });
  // Clock hands (1986 morning 07:20; Ruin drooping/missing minute hand)
  const wHandH = makeBeveledBoxCore(THREE, 0.03, 0.24, 0.03, 0.005);
  wHandH.translate(0, 0.10, 0);
  wHandH.rotateX(2.4);
  wHandH.translate(0.16, 5.55, 10.0);
  addStatic(groupBoth, wHandH, 'steelFrame', { hasUV2: false });
  const wHandM = makeBeveledBoxCore(THREE, 0.03, 0.36, 0.025, 0.005);
  wHandM.translate(0, 0.16, 0);
  wHandM.rotateX(-1.05);
  wHandM.translate(0.165, 5.55, 10.0);
  addStatic(groupInUse, wHandM, 'steelFrame', { hasUV2: false, stateMask: 1 });

  const wExtGeo = makeArchedWallGeo(THREE, -wallThick, -wallThick, widthZ + wallThick, 0, -1, 48, 0.24);
  addStatic(groupBoth, wExtGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

  // =========================================================================
  // 7. DECK SLABS (4 clean non-overlapping quads framing the 25x12.5m pool)
  // =========================================================================
  const addDeckSlab = (name, x0, x1, z0, z1, prio) => {
    const w = x1 - x0, d = z1 - z0;
    const geo = new THREE.PlaneGeometry(w, d);
    geo.rotateX(-Math.PI * 0.5);
    geo.translate(x0 + w * 0.5, deckY, z0 + d * 0.5);
    applyWorldBoxUV1(geo, 0.5);
    reqPlanar(geo, name, w, d, prio, (x, y, z) => [x, z]);
    addStatic(groupBoth, geo, 'deckTile', { hasUV2: true });
  };
  addDeckSlab('deck_west',  0.0,   pxMin, 0.0,   widthZ, 1.30);
  addDeckSlab('deck_east',  pxMax, lengthX, 0.0, widthZ, 1.25);
  addDeckSlab('deck_north', pxMin, pxMax, 0.0,   pzMin,  1.35);
  addDeckSlab('deck_south', pxMin, pxMax, pzMax, widthZ, 1.35);

  // Flush perimeter overflow drain gutter & turquoise ceramic pool coping border (concept v4!)
  const gutterW = 0.22, inset = 0.16;
  const addCopingStrip = (cx, cz, w, d) => {
    const geo = new THREE.PlaneGeometry(w, d);
    geo.rotateX(-Math.PI * 0.5);
    geo.translate(cx, deckY + 0.004, cz);
    applyWorldBoxUV1(geo, 2.0);
    addStatic(groupBoth, geo, 'gutterGrate', { hasUV2: false, castShadow: false });
  };
  addCopingStrip((pxMin + pxMax) * 0.5, pzMin - inset - gutterW * 0.5, pxMax - pxMin + 0.8, gutterW);
  addCopingStrip((pxMin + pxMax) * 0.5, pzMax + inset + gutterW * 0.5, pxMax - pxMin + 0.8, gutterW);
  addCopingStrip(pxMin - inset - gutterW * 0.5, (pzMin + pzMax) * 0.5, gutterW, pzMax - pzMin);
  addCopingStrip(pxMax + inset + gutterW * 0.5, (pzMin + pzMax) * 0.5, gutterW, pzMax - pzMin);

  // Subtle bullnose beveled turquoise ceramic pool coping lip (INTERVENE.md #22: small-radius chamfer catches water glint!)
  const addCurb = (cx, cz, w, d) => {
    const g = makeBeveledBoxCore(THREE, w, 0.026, d, 0.010);
    g.translate(cx, deckY + 0.006, cz);
    applyWorldBoxUV1(g, 0.5);
    addStatic(groupBoth, g, 'poolCoping', { hasUV2: false, castShadow: false });
  };
  addCurb((pxMin + pxMax) * 0.5, pzMin - 0.08, pxMax - pxMin + 0.32, 0.16);
  addCurb((pxMin + pxMax) * 0.5, pzMax + 0.08, pxMax - pxMin + 0.32, 0.16);
  addCurb(pxMin - 0.08, (pzMin + pzMax) * 0.5, 0.16, pzMax - pzMin);
  addCurb(pxMax + 0.08, (pzMin + pzMax) * 0.5, 0.16, pzMax - pzMin);

  // =========================================================================
  // 8. 25x12.5m SIX-LANE SLOPED POOL BASIN
  // =========================================================================
  const poolFloorGeo = makePoolFloorGeo(THREE);
  reqPlanar(poolFloorGeo, 'pool_floor', 25.0, 12.5, 1.50, (x, y, z) => [x, z]);
  addStatic(groupBoth, poolFloorGeo, 'poolFloorTile', { hasUV2: true });

  const poolWallN = makePoolLongWallGeo(THREE, pzMin, 1);
  reqPlanar(poolWallN, 'pool_wall_N', 25.0, 4.8, 1.20, (x, y) => [x, y]);
  addStatic(groupBoth, poolWallN, 'poolWallTile', { hasUV2: true });

  const poolWallS = makePoolLongWallGeo(THREE, pzMax, -1);
  reqPlanar(poolWallS, 'pool_wall_S', 25.0, 4.8, 1.20, (x, y) => [x, y]);
  addStatic(groupBoth, poolWallS, 'poolWallTile', { hasUV2: true });

  const poolWallW = makePoolEndWallGeo(THREE, pxMin, -SPEC.pool.depthWest, 1);
  reqPlanar(poolWallW, 'pool_wall_W', 12.5, 1.7, 1.0, (x, y, z) => [z, y]);
  addStatic(groupBoth, poolWallW, 'poolWallTile', { hasUV2: true });

  const poolWallE = makePoolEndWallGeo(THREE, pxMax, -SPEC.pool.depthEast, -1);
  reqPlanar(poolWallE, 'pool_wall_E', 12.5, 4.8, 1.15, (x, y, z) => [z, y]);
  addStatic(groupBoth, poolWallE, 'poolWallTile', { hasUV2: true });

  // Main deep-end drain grate (x=28.0, z=10.0, y=-4.49) + shallow drain (x=8.5, z=10.0)
  for (const [dx, dy, dz] of [[28.0, -SPEC.pool.depthEast + 0.012, 10.0], [8.5, -SPEC.pool.depthWest + 0.012, 10.0]]) {
    const drainGeo = makeBeveledBoxCore(THREE, 0.62, 0.02, 0.62, 0.005);
    drainGeo.translate(dx, dy, dz);
    addStatic(groupBoth, drainGeo, 'steelFrame', { hasUV2: false, castShadow: false });
  }

  // Light-tight concrete foundation shell enclosing pool basin underside & perimeter (zero shadow leaks!)
  const fSkirtN = makeBeveledBoxCore(THREE, lengthX + 1.0, 5.2, 0.35);
  fSkirtN.translate(lengthX * 0.5, -2.35, -0.25);
  addStatic(groupBoth, fSkirtN, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fSkirtS = makeBeveledBoxCore(THREE, lengthX + 1.0, 5.2, 0.35);
  fSkirtS.translate(lengthX * 0.5, -2.35, widthZ + 0.25);
  addStatic(groupBoth, fSkirtS, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fSkirtW = makeBeveledBoxCore(THREE, 0.35, 5.2, widthZ + 1.0);
  fSkirtW.translate(-0.25, -2.35, widthZ * 0.5);
  addStatic(groupBoth, fSkirtW, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fSkirtE = makeBeveledBoxCore(THREE, 0.35, 5.2, widthZ + 1.0);
  fSkirtE.translate(lengthX + 0.25, -2.35, widthZ * 0.5);
  addStatic(groupBoth, fSkirtE, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fFloor = makeBeveledBoxCore(THREE, lengthX + 1.0, 0.35, widthZ + 1.0);
  fFloor.translate(lengthX * 0.5, -4.85, widthZ * 0.5);
  addStatic(groupBoth, fFloor, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

  // =========================================================================
  // 9. SOUTHEAST SCULPTURAL CONCRETE DIVING TOWER (Concept v4 right!)
  // =========================================================================
  const spineChart = packer.request('diving_spine', 6.8, 8.8, 1.15);
  const spineSpec = { chart: spineChart };

  // Heavy flared bolted foundation plinth on SE deck
  addBox(groupBoth, 'tower_plinth', 2.45, 0.34, 2.85, [33.85, deckY + 0.17, 18.55], 'towerConcrete', 0.72);
  for (const [bx, bz] of [[32.72, 17.28], [32.72, 19.82], [34.92, 17.28], [34.92, 19.82]]) {
    const plate = makeBeveledBoxCore(THREE, 0.18, 0.03, 0.18, 0.006);
    plate.translate(bx, deckY + 0.015, bz);
    addStatic(groupBoth, plate, 'steelFrame', { hasUV2: false });
    const bolt = makeBeveledCylinder(THREE, 0.022, 0.022, 0.06, 6);
    bolt.translate(bx, deckY + 0.04, bz);
    addStatic(groupBoth, bolt, 'steelFrame', { hasUV2: false });
  }

  // Three sleek cantilevered concrete diving platforms (3.0m, 5.0m, 7.5m)
  SPEC.divingTower.platforms.forEach((p, idx) => {
    const tH = (p.height - 0.30) / 8.45;
    const sp = divingSpineSample(tH);
    const platH = 0.21;
    const platX0 = p.xTip;
    const platX1 = sp.x + sp.halfX * 0.7;
    const platLen = platX1 - platX0;
    const platCx = 0.5 * (platX0 + platX1);
    const platW = p.width + 0.26;
    // Main cantilevered concrete slab
    addBox(groupBoth, `tower_plat_${idx}`, platLen, platH, platW, [platCx, p.height - platH * 0.5, p.zCenter], 'towerConcrete', 0.85);
    // Monolithic structural haunch brace tying platform directly into curved concrete spine
    const braceZ0 = p.zCenter + platW * 0.40;
    const braceZ1 = sp.z + sp.halfZ * 0.65;
    if (braceZ1 > braceZ0) {
      addBox(
        groupBoth, `tower_brace_${idx}`, 1.25, platH * 1.25, braceZ1 - braceZ0,
        [sp.x - 0.22, p.height - platH * 0.60, 0.5 * (braceZ0 + braceZ1)],
        'towerConcrete', 0.62
      );
    }
    // Dark chamfered underside fascia strip & beveled anti-slip tread mat
    const matGeo = makeBeveledBoxCore(THREE, platLen - 0.10, 0.022, p.width, 0.006);
    matGeo.translate(platCx, p.height + 0.011, p.zCenter);
    addStatic(groupBoth, matGeo, 'rubberTread', { hasUV2: false });

    // 1.0m Tubular Steel Safety Railings along rear & sides (front diving lip stays open)
    const rH = SPEC.divingTower.railingHeight;
    const railLen = platLen - 0.90;
    const railCx = platX1 - railLen * 0.5;
    for (const sgn of [-1, 1]) {
      const rz = p.zCenter + sgn * (platW * 0.5 - 0.05);
      for (const ry of [p.height + rH, p.height + rH * 0.52]) {
        const rail = makeBeveledCylinder(THREE, 0.020, 0.020, railLen, 8);
        rail.rotateZ(Math.PI * 0.5);
        rail.translate(railCx, ry, rz);
        addStatic(groupBoth, rail, 'steelChrome', { hasUV2: false });
      }
      for (let k = 0; k < 3; k++) {
        const sx = platX1 - 0.12 - k * (railLen * 0.45);
        const st = makeBeveledCylinder(THREE, 0.018, 0.018, rH, 6);
        st.translate(sx, p.height + rH * 0.5, rz);
        addStatic(groupBoth, st, 'steelChrome', { hasUV2: false });
      }
    }

    // Rear landing bridge tying access ladder cleanly onto platform at p.height!
    const ladX = 33.95, ladZ = 16.85;
    const bridgeW = Math.max(0.4, ladX - (sp.x - 0.1));
    const bridgeD = Math.max(0.5, Math.abs(ladZ - p.zCenter) + 0.5);
    addBox(
      groupBoth, `tower_landing_${idx}`, bridgeW, 0.09, bridgeD,
      [0.5 * (ladX + sp.x), p.height - 0.05, 0.5 * (ladZ + p.zCenter)],
      'steelFrame', 0.3
    );
  });

  // Vertical Rear Access Ladder anchored to deck, bolted to concrete spine every 1.1m via standoff struts!
  const ladX = 33.95, ladZ = 16.85;
  for (const dz of [-0.24, 0.24]) {
    const rail = makeBeveledCylinder(THREE, 0.024, 0.024, 8.2, 8);
    rail.translate(ladX, deckY + 4.1, ladZ + dz);
    addStatic(groupBoth, rail, 'steelChrome', { hasUV2: false });
    // Deck base flange
    const fl = makeBeveledCylinder(THREE, 0.06, 0.06, 0.03, 8);
    fl.translate(ladX, deckY + 0.015, ladZ + dz);
    addStatic(groupBoth, fl, 'steelFrame', { hasUV2: false });
  }
  for (let ry = deckY + 0.35; ry <= 8.2; ry += 0.32) {
    const rung = makeBeveledCylinder(THREE, 0.014, 0.014, 0.48, 6);
    rung.rotateX(Math.PI * 0.5);
    rung.translate(ladX, ry, ladZ);
    addStatic(groupBoth, rung, 'steelChrome', { hasUV2: false });
  }
  // Structural standoff brackets bolted horizontally from ladder rails straight into curved concrete spine!
  for (let sy = 1.4; sy <= 7.8; sy += 1.15) {
    const tS = Math.min(1, Math.max(0, (sy - 0.30) / 8.45));
    const sp = divingSpineSample(tS);
    const p0 = new THREE.Vector3(sp.x, sy, sp.z);
    const p1 = new THREE.Vector3(ladX, sy, ladZ);
    const dir = new THREE.Vector3().subVectors(p1, p0);
    const len = dir.length();
    if (len > 0.05) {
      const strut = makeBeveledCylinder(THREE, 0.022, 0.022, len, 6);
      strut.translate(0, len * 0.5, 0);
      strut.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
      strut.translate(p0.x, p0.y, p0.z);
      addStatic(groupBoth, strut, 'steelFrame', { hasUV2: false });
    }
  }
  // Safety cage hoops around upper ladder
  for (let hy = 2.6; hy <= 7.8; hy += 1.05) {
    const hoop = new THREE.TorusGeometry(0.38, 0.016, 6, 16, Math.PI * 1.25);
    hoop.rotateX(Math.PI * 0.5);
    hoop.rotateY(-Math.PI * 0.12);
    hoop.translate(ladX + 0.16, hy, ladZ);
    addStatic(groupBoth, hoop, 'steelFrame', { hasUV2: false });
  }

  // =========================================================================
  // 10. 12 SPUTNIK SPHERICAL CHANDELIERS — BOLTED DIRECTLY TO RIB x PURLIN!
  // =========================================================================
  const lampPositions = [];
  for (const lx of SPEC.lamps.xs) {
    for (const lz of SPEC.lamps.zs) {
      const ly = SPEC.lamps.hangY;
      const ceilY = vaultY(lz);
      // Drop canopy slightly below the rib+purlin soffit so stem cleanly enters solid concrete rib!
      const ribSoffitY = ceilY - 0.22;
      lampPositions.push([lx, ly, lz]);

      // Heavy flanged ceiling canopy bolted directly onto the transverse vault rib x purlin intersection
      const canopy = makeBeveledCylinder(THREE, 0.16, 0.20, 0.14, 14);
      canopy.translate(lx, ribSoffitY, lz);
      addStatic(groupBoth, canopy, 'brassMetal', { hasUV2: false });

      // Central suspension rod running cleanly from canopy down to chandelier crown
      const rodH = ribSoffitY - ly - 0.28;
      const rod = makeBeveledCylinder(THREE, 0.016, 0.016, rodH, 6);
      rod.translate(lx, ly + 0.28 + rodH * 0.5, lz);
      addStatic(groupBoth, rod, 'brassMetal', { hasUV2: false });

      // 3 fine converging guy-wires echoing concept v4 chandeliers
      for (let w = 0; w < 3; w++) {
        const a = (w / 3) * Math.PI * 2 + 0.3;
        const pTop = new THREE.Vector3(lx + 0.12 * Math.cos(a), ribSoffitY - 0.04, lz + 0.12 * Math.sin(a));
        const pBot = new THREE.Vector3(lx + 0.48 * Math.cos(a), ly + 0.14, lz + 0.48 * Math.sin(a));
        const dir = new THREE.Vector3().subVectors(pBot, pTop);
        const len = dir.length();
        const wire = makeBeveledCylinder(THREE, 0.0055, 0.0055, len, 4);
        wire.translate(0, len * 0.5, 0);
        wire.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
        wire.translate(pTop.x, pTop.y, pTop.z);
        addStatic(groupBoth, wire, 'brassMetal', { hasUV2: false, castShadow: false });
      }

      // Sculptural central opalescent Sputnik globe (Ø0.56m)
      const coreGeo = new THREE.SphereGeometry(0.28, 18, 14);
      coreGeo.translate(lx, ly, lz);
      addStatic(groupBoth, coreGeo, 'lampGlobe', { hasUV2: false, castShadow: false });

      // Equatorial brass ring + bottom finial spire
      const collar = new THREE.TorusGeometry(0.30, 0.020, 6, 20);
      collar.rotateX(Math.PI * 0.5);
      collar.translate(lx, ly, lz);
      addStatic(groupBoth, collar, 'brassMetal', { hasUV2: false });

      const finial = new THREE.ConeGeometry(0.032, 0.24, 8);
      finial.rotateX(Math.PI);
      finial.translate(lx, ly - 0.38, lz);
      addStatic(groupBoth, finial, 'brassMetal', { hasUV2: false, castShadow: false });

      // 8 radial Sputnik arms + smaller frosted orbital satellite globes
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const elev = (k % 2 === 0 ? 0.24 : -0.22);
        const dx = Math.cos(a) * Math.cos(elev);
        const dy = Math.sin(elev);
        const dz = Math.sin(a) * Math.cos(elev);
        const armLen = 0.62;
        const arm = makeBeveledCylinder(THREE, 0.010, 0.010, armLen, 5);
        arm.translate(0, armLen * 0.5, 0);
        arm.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx, dy, dz)));
        arm.translate(lx, ly, lz);
        addStatic(groupBoth, arm, 'brassMetal', { hasUV2: false, castShadow: false });

        const orb = new THREE.SphereGeometry(0.088, 10, 8);
        orb.translate(lx + dx * (armLen + 0.06), ly + dy * (armLen + 0.06), lz + dz * (armLen + 0.06));
        addStatic(groupBoth, orb, 'lampGlobe', { hasUV2: false, castShadow: false });
      }
    }
  }

  // =========================================================================
  // 11. POOL EQUIPMENT: 6 NUMBERED STARTING BLOCKS, 4 LADDERS, 5 LANE ROPES
  // =========================================================================
  for (let lane = 0; lane < SPEC.pool.lanes; lane++) {
    const bz = pzMin + (lane + 0.5) * SPEC.pool.laneWidth;
    const bx = SPEC.pool.startingBlockX;
    // Sculpted white pedestal base
    addBox(groupBoth, `sb_base_${lane}`, 0.48, 0.44, 0.46, [bx, deckY + 0.22, bz], 'startingBlockBase', 0.35);
    // Sloped turquoise/mint top platform
    addBox(groupBoth, `sb_top_${lane}`, 0.72, 0.13, 0.58, [bx + 0.08, deckY + 0.52, bz], 'startingBlockTop', 0.35, {
      rot: [0, 0, -0.14],
    });
    // 1986 IN-USE: Crisp beveled enameled steel lane number plate facing West + 4 corner mounting screws!
    const plateInUse = makeBeveledBoxCore(THREE, 0.014, 0.30, 0.32, 0.003);
    plateInUse.translate(bx - 0.245, deckY + 0.24, bz);
    addStatic(groupInUse, plateInUse, 'startingBlockBase', { hasUV2: false, castShadow: false, stateMask: 1 });
    const numGeoInUse = new THREE.PlaneGeometry(0.304, 0.284);
    numGeoInUse.rotateY(-Math.PI * 0.5);
    numGeoInUse.translate(bx - 0.253, deckY + 0.24, bz);
    const uvIn = numGeoInUse.attributes.uv;
    for (let k = 0; k < uvIn.count; k++) {
      uvIn.setX(k, (lane + uvIn.getX(k)) / 6.0);
    }
    addStatic(groupInUse, numGeoInUse, 'blockNumbers', { hasUV2: false, castShadow: false, stateMask: 1 });

    // Mounting screw heads (both states — in Ruin they stay behind even when plates fall off!)
    for (const [sy, sz] of [[0.125, -0.132], [0.125, 0.132], [-0.125, -0.132], [-0.125, 0.132]]) {
      const bolt = makeBeveledCylinder(THREE, 0.007, 0.007, 0.018, 6);
      bolt.rotateZ(Math.PI * 0.5);
      bolt.translate(bx - 0.249, deckY + 0.24 + sy, bz + sz);
      addStatic(groupBoth, bolt, 'steelFrame', { hasUV2: false, castShadow: false });
    }

    // Corrosion enlarges mounting holes before a plate releases. The hanging
    // plate rotates around its surviving upper screw, not its center of mass.
    // Zero-based lanes 1 and 5 have lost their plates; lane 4 has a broken corner.
    if ([0, 2, 3, 4].includes(lane)) {
      const tiltX = lane === 2 ? 0.38 : (lane === 4 ? -0.04 : (lane === 3 ? 0.025 : -0.025));
      const pW = 0.31, pH = 0.29;
      let plateRuin, numGeoRuin;
      if (lane === 4) {
        // Lower-right corner separates along a jagged fracture from a rusted hole.
        const outline = [[-.155,-.145],[.025,-.145],[.039,-.112],[.077,-.087],
          [.095,-.052],[.155,-.028],[.155,.145],[-.155,.145]];
        const shape = new THREE.Shape();
        outline.forEach(([u,v], i) => i ? shape.lineTo(u,v) : shape.moveTo(u,v));
        shape.closePath();
        plateRuin = new THREE.ExtrudeGeometry(shape, {
          depth:.009, bevelEnabled:true, bevelThickness:.002,
          bevelSize:.002, bevelSegments:1, steps:1, curveSegments:1,
        });
        plateRuin.rotateY(-Math.PI*.5);
        plateRuin.translate(.0045,0,0);
        numGeoRuin = new THREE.ShapeGeometry(shape);
        const pp = numGeoRuin.attributes.position, uu = numGeoRuin.attributes.uv;
        for(let k=0;k<pp.count;k++) uu.setXY(k,(pp.getX(k)+pW*.5)/pW,(pp.getY(k)+pH*.5)/pH);
        numGeoRuin.rotateY(-Math.PI*.5);
      } else {
        plateRuin = makeBeveledBoxCore(THREE,.013,pH,pW,.003);
        numGeoRuin = new THREE.PlaneGeometry(pW-.012,pH-.012);
        numGeoRuin.rotateY(-Math.PI*.5);
      }
      // Same rigid transform for enamel face and steel backing; upper screw is
      // stationary even while the loose lower edge swings away from its old holes.
      const pivotY=.125, pivotZ=-.132;
      const mountPlate = (geo, faceOffset) => {
        geo.translate(faceOffset,-pivotY,-pivotZ);
        geo.rotateX(tiltX);
        geo.translate(bx-.245,deckY+.24+pivotY,bz+pivotZ);
      };
      mountPlate(plateRuin,0);
      mountPlate(numGeoRuin,-.0075);
      addStatic(groupRuin,plateRuin,'steelFrame',{hasUV2:false,castShadow:false,stateMask:2});
      const uvR=numGeoRuin.attributes.uv;
      for(let k=0;k<uvR.count;k++) uvR.setX(k,(lane+uvR.getX(k))/6);
      addStatic(groupRuin,numGeoRuin,'blockNumbersRuin',{hasUV2:false,castShadow:false,stateMask:2});
    }
    // Fallen parts lie directly below their failed mountings. The lane-4 shard
    // matches the missing corner above; no decorative random rubble scatter.
    if (lane === 1 || lane === 4) {
      const outline = lane === 4
        ? [[.025,-.145],[.155,-.145],[.155,-.028],[.095,-.052],[.077,-.087],[.039,-.112]]
        : [[-.155,-.145],[.155,-.145],[.155,.145],[-.155,.145]];
      const shape=new THREE.Shape();
      outline.forEach(([u,v],i)=>i?shape.lineTo(u,v):shape.moveTo(u,v));
      shape.closePath();
      const backing=new THREE.ExtrudeGeometry(shape,{depth:.006,bevelEnabled:true,
        bevelThickness:.001,bevelSize:.001,bevelSegments:1,steps:1,curveSegments:1});
      const face=new THREE.ShapeGeometry(shape);
      const pp=face.attributes.position,uv=face.attributes.uv;
      for(let k=0;k<pp.count;k++)uv.setXY(k,(lane+(pp.getX(k)+.155)/.31)/6,(pp.getY(k)+.145)/.29);
      face.translate(0,0,.0072);
      for(const [geo,matKey] of [[backing,'steelFrame'],[face,'blockNumbersRuin']]) {
        geo.rotateX(-Math.PI*.5);
        geo.rotateY(lane===4?.62:-.45);
        geo.translate(bx-.44,deckY+.0015,bz+(lane===4?.14:-.10));
        addStatic(groupRuin,geo,matKey,{hasUV2:false,castShadow:false,stateMask:2});
      }
    }

    // Backstroke stainless grip bar
    const grip = makeBeveledCylinder(THREE, 0.015, 0.015, 0.48, 6);
    grip.rotateX(Math.PI * 0.5);
    grip.translate(bx + 0.34, deckY + 0.34, bz);
    addStatic(groupBoth, grip, 'steelChrome', { hasUV2: false });
  }

  // 4 Stainless Steel Pool Ladders (anchored cleanly in deck sockets)
  for (const [lx, lz, inZ] of SPEC.pool.ladders) {
    for (const dx of [-0.26, 0.26]) {
      const vRail = makeBeveledCylinder(THREE, 0.024, 0.024, 2.2, 8);
      vRail.translate(lx + dx, deckY - 0.45, lz + inZ * 0.12);
      addStatic(groupBoth, vRail, 'steelChrome', { hasUV2: false });
      const arch = new THREE.TorusGeometry(0.28, 0.024, 8, 16, Math.PI);
      arch.rotateY(Math.PI * 0.5);
      arch.translate(lx + dx, deckY + 0.65, lz - inZ * 0.16);
      addStatic(groupBoth, arch, 'steelChrome', { hasUV2: false });
      const backLeg = makeBeveledCylinder(THREE, 0.024, 0.024, 0.68, 8);
      backLeg.translate(lx + dx, deckY + 0.34, lz - inZ * 0.44);
      addStatic(groupBoth, backLeg, 'steelChrome', { hasUV2: false });
      const sock = makeBeveledCylinder(THREE, 0.055, 0.06, 0.025, 8);
      sock.translate(lx + dx, deckY + 0.012, lz - inZ * 0.44);
      addStatic(groupBoth, sock, 'steelFrame', { hasUV2: false, castShadow: false });
    }
    for (let step = 0; step < 4; step++) {
      const tread = makeBeveledBoxCore(THREE, 0.52, 0.025, 0.085, 0.007);
      tread.translate(lx, deckY - 0.30 - step * 0.32, lz + inZ * 0.14);
      addStatic(groupBoth, tread, 'steelChrome', { hasUV2: false });
    }
  }

  // 5 Floating Lane Ropes (1986 ONLY)
  for (let r = 1; r < SPEC.pool.lanes; r++) {
    const rz = pzMin + r * SPEC.pool.laneWidth;
    const rope = makeBeveledCylinder(THREE, 0.012, 0.012, SPEC.pool.length, 6);
    rope.rotateZ(Math.PI * 0.5);
    rope.translate((pxMin + pxMax) * 0.5, SPEC.hall.waterY + 0.012, rz);
    addStatic(groupInUse, rope, 'steelChrome', { hasUV2: false, castShadow: false, stateMask: 1 });

    const segLen = 0.24;
    const count = Math.floor((SPEC.pool.length - 0.6) / segLen);
    const matKeys = ['laneFloatRed', 'laneFloatWhite', 'laneFloatBlue'];
    const buckets = [[], [], []];
    for (let k = 0; k < count; k++) {
      const fx = pxMin + 0.3 + k * segLen;
      const distEnd = Math.min(fx - pxMin, pxMax - fx);
      const bucket = distEnd < 5.0 ? 0 : (Math.floor(k / 3) % 2 === 0 ? 1 : 2);
      buckets[bucket].push(fx);
    }
    buckets.forEach((fxs, bIdx) => {
      if (!fxs.length) return;
      const proto = makeBeveledCylinder(THREE, 0.054, 0.054, 0.15, 8);
      proto.rotateZ(Math.PI * 0.5);
      const inst = new THREE.InstancedMesh(proto, mats[matKeys[bIdx]], fxs.length);
      const m4 = new THREE.Matrix4();
      fxs.forEach((fx, idx) => {
        m4.makeTranslation(fx, SPEC.hall.waterY + 0.014, rz);
        inst.setMatrixAt(idx, m4);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.userData.bake = { matKey: matKeys[bIdx], hasUV2: false, stateMask: 1, noBake: true };
      groupInUse.add(inst);
    });
  }

  // =========================================================================
  // 12. SOUTH BENCH ROW (3 benches strictly in SOLID wall bays x=9.9, 20.7, 31.5 — NEVER blocking doors! INTERVENE #47)
  // =========================================================================
  const southBenchXs = [9.9, 20.7, 31.5];
  for (let b = 0; b < southBenchXs.length; b++) {
    const bx = southBenchXs[b];
    const bz = 19.25; // keeps >2.6m clear south deck walkway!
    addBox(groupBoth, `bench_seat_${b}`, 2.5, 0.07, 0.50, [bx, deckY + 0.45, bz], 'benchWood', 0.26);
    addBox(groupBoth, `bench_legL_${b}`, 0.14, 0.42, 0.42, [bx - 0.95, deckY + 0.21, bz], 'columnConcrete', 0.20);
    addBox(groupBoth, `bench_legR_${b}`, 0.14, 0.42, 0.42, [bx + 0.95, deckY + 0.21, bz], 'columnConcrete', 0.20);
  }

  // Elevated Lifeguard Chair (cleanly set at solid wall bay x=20.7, z=18.05 — NEVER visually obstructing doorways!)
  const lgX = 20.7, lgZ = 18.05;
  for (const [dx, dz] of [[-0.34, -0.34], [0.34, -0.34], [-0.34, 0.34], [0.34, 0.34]]) {
    const leg = makeBeveledCylinder(THREE, 0.020, 0.020, 1.82, 6);
    leg.translate(lgX + dx, deckY + 0.91, lgZ + dz);
    addStatic(groupBoth, leg, 'steelChrome', { hasUV2: false });
  }
  addBox(groupBoth, 'lg_seat', 0.68, 0.06, 0.62, [lgX, deckY + 1.85, lgZ], 'lifeguardRed', 0.22);
  addBox(groupBoth, 'lg_back', 0.68, 0.54, 0.06, [lgX, deckY + 2.15, lgZ + 0.30], 'lifeguardRed', 0.22);

  // 1986 IN-USE ONLY: Lived-in Soviet poolside storytelling props from Concept v4 (red equipment basket & folded towels on South walkway!)
  const basketBase = makeBeveledCylinder(THREE, 0.26, 0.21, 0.34, 12);
  basketBase.translate(21.4, deckY + 0.17, 18.10);
  addStatic(groupInUse, basketBase, 'lifeguardRed', { hasUV2: false, stateMask: 1 });
  // Stack of neatly folded beveled white & turquoise cotton pool towels on South solid-bay bench (x=20.7, z=19.25)
  for (let t = 0; t < 3; t++) {
    const tw = makeBeveledBoxCore(THREE, 0.42 - t * 0.02, 0.055, 0.32, 0.014);
    tw.rotateY(t * 0.08 - 0.05);
    tw.translate(20.95, deckY + 0.51 + t * 0.056, 19.24);
    addStatic(groupInUse, tw, t === 1 ? 'startingBlockTop' : 'laneFloatWhite', { hasUV2: false, stateMask: 1 });
  }

  // =========================================================================
  // 13. RUIN CAUSAL DEBRIS ONLY (Glass shard fans below broken windows +
  //     fallen paint/tile flakes directly below damp leak zones — ZERO VINES!)
  // =========================================================================
  const rndDebris = mulberry32(4171986);
  const shardProto = new THREE.ConeGeometry(0.068, 0.008, 3);
  shardProto.scale(1.45, 1.0, 0.72);
  const shardMats = [];
  for (let i = 0; i < centersX.length; i++) {
    const cx = centersX[i];
    const nShards = 42;
    for (let s = 0; s < nShards; s++) {
      const dist = 0.22 + Math.pow(rndDebris(), 1.32) * 3.15;
      // Diagonal spread matches afternoon WNW rain/wind ingress vector (+X, +Z)!
      const spread = (rndDebris() - 0.45) * 2.8 + dist * 0.34;
      const sx = Math.max(0.4, Math.min(35.6, cx + spread));
      const sz = Math.min(pzMin - 0.22, 0.22 + dist);
      const sc = 0.45 + rndDebris() * 1.45;
      const m = new THREE.Matrix4()
        .makeTranslation(sx, deckY + 0.006, sz)
        .multiply(new THREE.Matrix4().makeRotationY(rndDebris() * Math.PI * 2))
        .multiply(new THREE.Matrix4().makeScale(sc, 1.0, sc * (0.6 + rndDebris() * 0.7)));
      shardMats.push(m);
    }
  }
  const glassShardsInst = new THREE.InstancedMesh(shardProto, mats.glassShard, shardMats.length);
  shardMats.forEach((m, i) => glassShardsInst.setMatrixAt(i, m));
  glassShardsInst.instanceMatrix.needsUpdate = true;
  glassShardsInst.castShadow = false;
  glassShardsInst.receiveShadow = true;
  glassShardsInst.userData.bake = { matKey: 'glassShard', hasUV2: false, stateMask: 2, noBake: true };
  groupRuin.add(glassShardsInst);

  // Fallen paint/plaster/tile rubble chunks strictly beneath discrete leaky rib joints & wall bases (natural flat spalled slabs!)
  const flakeProto = new THREE.DodecahedronGeometry(0.036, 0);
  flakeProto.scale(1.45, 0.20, 0.95);
  const flakeMats = [];
  for (let i = 0; i < ribXs.length; i++) {
    const rx = ribXs[i];
    if (![7.2, 12.6, 18.0, 23.4, 28.8].some((lx) => Math.abs(lx - rx) < 0.1)) continue;
    for (const sideZ of [0.28, widthZ - 0.85]) {
      const cnt = 22;
      for (let k = 0; k < cnt; k++) {
        const fx = rx + (rndDebris() - 0.5) * 1.45;
        const fz = sideZ + (sideZ < 10 ? 1 : -1) * Math.pow(rndDebris(), 1.9) * 1.35;
        const sc = 0.38 + Math.pow(rndDebris(), 1.6) * 1.25;
        const m = new THREE.Matrix4()
          .makeTranslation(fx, deckY + 0.008 * sc, fz)
          .multiply(new THREE.Matrix4().makeRotationY(rndDebris() * Math.PI * 2))
          .multiply(new THREE.Matrix4().makeRotationZ((rndDebris() - 0.5) * 0.25))
          .multiply(new THREE.Matrix4().makeScale(sc, 0.65 + rndDebris() * 0.6, sc * (0.6 + rndDebris() * 0.6)));
        flakeMats.push(m);
      }
    }
  }
  // Detached mosaic tiles & spalled concrete chunks settled inside drained pool basin (walls, coves & deep low end!)
  for (let k = 0; k < 220; k++) {
    const nearEdge = rndDebris() < 0.60;
    const fx = nearEdge
      ? (pxMin + 0.4 + rndDebris() * (pxMax - pxMin - 0.8))
      : (22.5 + rndDebris() * 7.6); // washed toward deep end!
    const fz = nearEdge
      ? (rndDebris() < 0.5 ? pzMin + 0.12 + rndDebris() * 1.55 : pzMax - 0.12 - rndDebris() * 1.55)
      : (pzMin + 0.4 + rndDebris() * (pzMax - pzMin - 0.8));
    const fy = poolFloorY(fx) + 0.010;
    const sc = 0.42 + Math.pow(rndDebris(), 1.35) * 1.65;
    const m = new THREE.Matrix4()
      .makeTranslation(fx, fy, fz)
      .multiply(new THREE.Matrix4().makeRotationY(rndDebris() * Math.PI * 2))
      .multiply(new THREE.Matrix4().makeScale(sc, 0.65 + rndDebris() * 0.7, sc));
    flakeMats.push(m);
  }
  const flakesInst = new THREE.InstancedMesh(flakeProto, mats.plasterFlake, flakeMats.length);
  flakeMats.forEach((m, i) => flakesInst.setMatrixAt(i, m));
  flakesInst.instanceMatrix.needsUpdate = true;
  flakesInst.castShadow = false;
  flakesInst.receiveShadow = true;
  flakesInst.userData.bake = { matKey: 'plasterFlake', hasUV2: false, stateMask: 2, noBake: true };
  groupRuin.add(flakesInst);

  // 3D Windblown Fallen Silver Birch Leaf Clusters (blown diagonally from broken North windows onto deck & pool coves!)
  const fallenLeafProto = new THREE.PlaneGeometry(0.18, 0.18, 2, 2);
  {
    const lp = fallenLeafProto.attributes.position;
    for (let i = 0; i < lp.count; i++) {
      const lx = lp.getX(i), ly = lp.getY(i);
      lp.setZ(i, (lx * lx + ly * ly) * 1.8); // gentle 3D dry leaf curl!
    }
    fallenLeafProto.rotateX(-Math.PI * 0.5);
    fallenLeafProto.computeVertexNormals();
  }
  const fallenLeafMats = [];
  // North deck windblown drifts below the 6 broken North windows
  for (let i = 0; i < centersX.length; i++) {
    const cx = centersX[i];
    for (let k = 0; k < 44; k++) {
      const dist = 0.25 + Math.pow(rndDebris(), 1.25) * 3.35;
      const spread = (rndDebris() - 0.42) * 3.1 + dist * 0.34;
      const lx = Math.max(0.4, Math.min(35.6, cx + spread));
      const lz = Math.min(pzMin - 0.18, 0.25 + dist);
      const sc = 0.65 + rndDebris() * 1.25;
      const m = new THREE.Matrix4()
        .makeTranslation(lx, deckY + 0.012 + rndDebris() * 0.015, lz)
        .multiply(new THREE.Matrix4().makeRotationY(rndDebris() * Math.PI * 2))
        .multiply(new THREE.Matrix4().makeRotationX((rndDebris() - 0.5) * 0.45))
        .multiply(new THREE.Matrix4().makeScale(sc, sc, sc));
      fallenLeafMats.push(m);
    }
  }
  // Windblown birch leaves drifted into pool floor North/South coves & shallow/deep ends
  for (let k = 0; k < 240; k++) {
    const onNorthCove = rndDebris() < 0.58;
    const lx = pxMin + 0.3 + rndDebris() * (pxMax - pxMin - 0.6);
    const lz = onNorthCove
      ? (pzMin + 0.15 + Math.pow(rndDebris(), 1.45) * 3.2)
      : (pzMax - 0.15 - Math.pow(rndDebris(), 1.55) * 2.2);
    const ly = poolFloorY(lx) + 0.015 + rndDebris() * 0.012;
    const sc = 0.70 + rndDebris() * 1.35;
    const m = new THREE.Matrix4()
      .makeTranslation(lx, ly, lz)
      .multiply(new THREE.Matrix4().makeRotationY(rndDebris() * Math.PI * 2))
      .multiply(new THREE.Matrix4().makeRotationX((rndDebris() - 0.5) * 0.42))
      .multiply(new THREE.Matrix4().makeScale(sc, sc, sc));
    fallenLeafMats.push(m);
  }
  const fallenLeavesInst = new THREE.InstancedMesh(fallenLeafProto, mats.fallenLeaf, fallenLeafMats.length);
  fallenLeafMats.forEach((m, i) => fallenLeavesInst.setMatrixAt(i, m));
  fallenLeavesInst.instanceMatrix.needsUpdate = true;
  fallenLeavesInst.castShadow = false;
  fallenLeavesInst.receiveShadow = true;
  fallenLeavesInst.userData.bake = { matKey: 'fallenLeaf', hasUV2: false, stateMask: 2, noBake: true };
  groupRuin.add(fallenLeavesInst);

  // =========================================================================
  // 14. LAYERED 3D SILVER BIRCH WOODLAND (Betula pendula) + ROLLING TERRAIN
  //     Volumetric 3D canopy crown masses (NO hanging vine curtains!), multi-tier
  //     forest depth (near z=-3.2..-5.5m, mid z=-8.5..-14m, far z=-18..-32m),
  //     distinct white papery trunks, open sky gaps between crowns, and rolling
  //     grass/fern woodland floor (INTERVENE.md #14!).
  // =========================================================================
  const groundYAt = (x, z) => {
    const d = Math.max(0.0, -z - 1.2);
    const roll = Math.sin(x * 0.14 + z * 0.11) * 0.36 + Math.cos(x * 0.27 - z * 0.19) * 0.24;
    const hill = Math.min(3.6, Math.pow(d / 26.0, 1.25) * 2.45);
    return -0.05 + roll * Math.min(1.0, d / 4.2) + hill;
  };
  const extGround = new THREE.PlaneGeometry(185, 84, 52, 34);
  extGround.rotateX(-Math.PI * 0.5);
  extGround.translate(26.0, 0.0, -42.7);
  {
    const gp = extGround.attributes.position;
    for (let i = 0; i < gp.count; i++) {
      gp.setY(i, groundYAt(gp.getX(i), gp.getZ(i)));
    }
    extGround.computeVertexNormals();
  }
  addStatic(groupBoth, extGround, 'exteriorGround', { hasUV2: false, castShadow: false });

  const foliageMeshes = [];
  const buildBirchStand = (parent, stateMask, standCfg, seed) => {
    const rnd = mulberry32(seed);
    const trunkPos = [], trunkNorm = [], trunkUv = [], trunkCol = [], trunkIdx = [];
    const leafPos = [], leafNorm = [], leafUv = [], leafCol = [], leafIdx = [];

    const maxZ = standCfg.maxZ; // Strictly outside deep 0.68m wall with realistic exterior depth!
    const clampZ = (z) => Math.min(maxZ, z);

    const addCyl = (p0, p1, r0, r1, segs, col0, col1) => {
      const q0 = [p0[0], p0[1], clampZ(p0[2])];
      const q1 = [p1[0], p1[1], clampZ(p1[2])];
      const dir = [q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]];
      const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      const ux = dir[0] / len, uy = dir[1] / len, uz = dir[2] / len;
      const ax = Math.abs(uy) < 0.9 ? 0 : 1, ay = Math.abs(uy) < 0.9 ? 1 : 0, az = 0;
      let bx = uy * az - uz * ay, by = uz * ax - ux * az, bz = ux * ay - uy * ax;
      const bl = Math.hypot(bx, by, bz) || 1;
      bx /= bl; by /= bl; bz /= bl;
      const cx = uy * bz - uz * by, cy = uz * bx - ux * bz, cz = ux * by - uy * bx;
      const base = trunkPos.length / 3;
      const uvScale = Math.max(0.45, 0.55 / Math.max(0.05, r0 * 4.5));
      for (let s = 0; s <= segs; s++) {
        const a = (s / segs) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const nx = bx * ca + cx * sa, ny = by * ca + cy * sa, nz = bz * ca + cz * sa;
        trunkPos.push(q0[0] + nx * r0, q0[1] + ny * r0, q0[2] + nz * r0);
        trunkNorm.push(nx, ny, nz);
        trunkUv.push(s / segs, q0[1] * uvScale);
        trunkCol.push(col0[0], col0[1], col0[2]);
        trunkPos.push(q1[0] + nx * r1, q1[1] + ny * r1, q1[2] + nz * r1);
        trunkNorm.push(nx, ny, nz);
        trunkUv.push(s / segs, (q0[1] + len) * uvScale);
        trunkCol.push(col1[0], col1[1], col1[2]);
      }
      for (let s = 0; s < segs; s++) {
        const a = base + s * 2, b = a + 1, c = a + 2, d = a + 3;
        trunkIdx.push(a, c, b, b, c, d);
      }
    };

    // Volumetric 3D birch canopy leaf card with SPHERICAL OUTWARD NORMALS (rounds every crown into a true 3D volume, NEVER flat cutouts!)
    const addCanopyCard = (centerPt, puffCenter, puffRad, width, height, yaw, pitch, roll, rgb) => {
      const safeZ = Math.min(maxZ - width * 0.15, centerPt[2]);
      const e = new THREE.Euler(pitch, yaw, roll, 'YXZ');
      const q = new THREE.Quaternion().setFromEuler(e);
      const hw = width * 0.5;
      const hh = height * 0.5;
      const corners = [
        new THREE.Vector3(-hw, -hh, 0),
        new THREE.Vector3(hw, -hh, 0),
        new THREE.Vector3(hw, hh, 0),
        new THREE.Vector3(-hw, hh, 0),
      ];
      const base = leafPos.length / 3;
      const uvCorners = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (let k = 0; k < 4; k++) {
        const v = corners[k].applyQuaternion(q);
        const px = centerPt[0] + v.x;
        const py = Math.max(groundYAt(px, safeZ) + 0.08, centerPt[1] + v.y);
        const pz = Math.min(maxZ, safeZ + v.z);
        leafPos.push(px, py, pz);
        // Spherical outward normal from crown puff center -> soft 3D volumetric light/shadow wrap!
        let snx = px - puffCenter[0];
        let sny = (py - puffCenter[1]) + puffRad * 0.28;
        let snz = pz - puffCenter[2];
        const snl = Math.hypot(snx, sny, snz) || 1.0;
        snx /= snl; sny /= snl; snz /= snl;
        leafNorm.push(snx, sny, snz);
        leafUv.push(uvCorners[k][0], uvCorners[k][1]);
        // True 3D crown ambient occlusion: deeper shaded underside vs warm sunlit upper/outer edge!
        const upFactor = Math.max(0.0, Math.min(1.0, sny * 0.5 + 0.5));
        const radialAO = 0.62 + 0.56 * upFactor;
        leafCol.push(rgb[0] * radialAO, rgb[1] * radialAO, rgb[2] * radialAO);
      }
      leafIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    // Full 3D leafy crown puff (3 intersecting angled bough cards sharing spherical volumetric shading!)
    const addCrownPuff = (centerPt, size, rgb, isUnderstory = false) => {
      const y0 = rnd() * Math.PI * 2;
      const count = isUnderstory ? 2 : 3;
      for (let k = 0; k < count; k++) {
        const yaw = y0 + k * (Math.PI / count) + (rnd() - 0.5) * 0.35;
        const roll = (rnd() < 0.5 ? 1 : -1) * (1.25 + rnd() * 1.65);
        const pitch = (rnd() - 0.5) * 0.85;
        const w = size * (0.95 + rnd() * 0.35);
        const h = size * (0.82 + rnd() * 0.28);
        const shade = k === 0 ? 0.78 : (k === 1 ? 0.98 : 1.12);
        const off = [
          centerPt[0] + (rnd() - 0.5) * size * 0.26,
          centerPt[1] + (rnd() - 0.5) * size * 0.20,
          clampZ(centerPt[2] + (rnd() - 0.5) * size * 0.26),
        ];
        addCanopyCard(off, centerPt, size * 0.6, w, h, yaw, pitch, roll, [rgb[0] * shade, rgb[1] * shade, rgb[2] * shade]);
      }
    };

    const barkColorAt = (y, gndY, isTwigs, shadeVar) => {
      if (isTwigs) return [0.34 * shadeVar, 0.29 * shadeVar, 0.24 * shadeVar];
      const hAbove = y - gndY;
      // Authentic silver birch: dark fissured charcoal bark near roots, bright papery white trunk above!
      const baseT = Math.min(1.0, Math.max(0.0, (hAbove - 0.35) / 1.45));
      return [
        (0.30 + 0.68 * baseT) * shadeVar,
        (0.29 + 0.68 * baseT) * shadeVar,
        (0.27 + 0.67 * baseT) * shadeVar,
      ];
    };

    const leafToneAt = (y, z, crownH, isUnderstory) => {
      const hFrac = Math.min(1.0, Math.max(0.0, y / Math.max(4.0, crownH)));
      const depthT = Math.min(1.0, Math.max(0.0, (-z - 2.5) / 26.0));
      const v = 0.86 + rnd() * 0.26;
      if (stateMask === 1) {
        // 1986 summer morning: rich saturated Pripyat birch & alder emerald greens (sunlit chartreuse tips -> deep shaded viridian!)
        if (isUnderstory) return [0.20 * v, 0.52 * v, 0.16 * v];
        return [
          (0.32 + 0.26 * hFrac - 0.12 * depthT) * v,
          (0.62 + 0.28 * hFrac - 0.16 * depthT) * v,
          (0.18 + 0.10 * hFrac - 0.05 * depthT) * v,
        ];
      }
      // Present Ruin: deep saturated overgrown Pripyat birch forest (lush emerald canopy + dappled sunlit olive-green crowns!)
      if (isUnderstory) return [0.14 * v, 0.38 * v, 0.13 * v];
      return [
        (0.24 + 0.24 * hFrac - 0.10 * depthT) * v,
        (0.50 + 0.26 * hFrac - 0.15 * depthT) * v,
        (0.15 + 0.09 * hFrac - 0.04 * depthT) * v,
      ];
    };

    const addBirchStem = (basePt, gndY, height, baseR, leanX, leanZ, crownStart, density, segs, allowFork) => {
      const shadeVar = 0.90 + rnd() * 0.14;
      const curvePhase = rnd() * Math.PI * 2;
      const curveAmp = (0.14 + rnd() * 0.22) * Math.min(1.2, height / 10.0);
      const pts = [];
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const sx = basePt[0] + leanX * Math.pow(t, 1.35) + Math.sin(t * Math.PI * 1.4 + curvePhase) * curveAmp * t;
        const sy = basePt[1] + t * height;
        const sz = clampZ(basePt[2] + leanZ * Math.pow(t, 1.35) + Math.cos(t * Math.PI * 1.2 + curvePhase) * curveAmp * 0.50 * t);
        pts.push([sx, sy, sz]);
      }
      const trunkRadSegs = basePt[2] > -9.5 ? (baseR > 0.14 ? 6 : 5) : 4;
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs, t1 = (s + 1) / segs;
        const r0 = baseR * Math.pow(1.0 - t0 * 0.80, 1.05);
        const r1 = Math.max(0.018, baseR * Math.pow(1.0 - t1 * 0.80, 1.05));
        addCyl(pts[s], pts[s + 1], r0, r1, trunkRadSegs,
          barkColorAt(pts[s][1], gndY, false, shadeVar),
          barkColorAt(pts[s + 1][1], gndY, false, shadeVar));
      }

      const sampleStem = (t) => {
        const idx = Math.min(segs - 1, Math.floor(t * segs));
        const f = t * segs - idx;
        return [
          pts[idx][0] + (pts[idx + 1][0] - pts[idx][0]) * f,
          pts[idx][1] + (pts[idx + 1][1] - pts[idx][1]) * f,
          pts[idx][2] + (pts[idx + 1][2] - pts[idx][2]) * f,
        ];
      };

      // Co-dominant upper Y-fork on mature foreground/mid birches
      if (allowFork && height > 10.0 && basePt[2] > -16.0 && rnd() < 0.55) {
        const ft = 0.42 + rnd() * 0.16;
        const fp = sampleStem(ft);
        const fAng = rnd() * Math.PI * 2;
        const fSpread = 1.25 + rnd() * 1.35;
        const fH = height * (1.0 - ft) * (0.74 + rnd() * 0.18);
        const fR = baseR * (1.0 - ft * 0.62) * 0.65;
        addBirchStem(fp, gndY, fH, fR, Math.cos(fAng) * fSpread, Math.sin(fAng) * fSpread * 0.65, 0.20, density * 0.62, 3, false);
      }

      // Ascending birch limbs carrying lush overlapping 3D crown puffs filling the full porthole sightline!
      const isFar = basePt[2] < -16.0;
      const nLimbs = Math.max(4, Math.round((isFar ? 5.0 : 7.0 + height * 0.34) * density));
      for (let b = 0; b < nLimbs; b++) {
        const bt = crownStart + (b / nLimbs) * (0.96 - crownStart) + (rnd() - 0.5) * 0.04;
        const btClamped = Math.min(0.96, Math.max(crownStart, bt));
        const bp = sampleStem(btClamped);
        const bAng = b * 2.39996 + curvePhase + (rnd() - 0.5) * 0.50;
        const crownProfile = Math.sin(Math.pow((btClamped - crownStart) / Math.max(0.12, 1.0 - crownStart), 0.72) * Math.PI * 0.88 + 0.18);
        const bLen = (1.35 + height * 0.15) * (0.58 + 0.62 * crownProfile) * (0.85 + rnd() * 0.34);
        const rise = bLen * (0.30 + rnd() * 0.32) * (1.0 - btClamped * 0.20);

        const midPt = [
          bp[0] + Math.cos(bAng) * bLen * 0.55,
          bp[1] + rise * 0.60,
          clampZ(bp[2] + Math.sin(bAng) * bLen * 0.55),
        ];
        const tipPt = [
          bp[0] + Math.cos(bAng) * bLen,
          bp[1] + rise * 0.88,
          clampZ(bp[2] + Math.sin(bAng) * bLen),
        ];
        if (!isFar) {
          const rLimb = Math.max(0.013, baseR * 0.20 * (1.15 - btClamped * 0.55));
          addCyl(bp, midPt, rLimb, rLimb * 0.52, 3, barkColorAt(bp[1], gndY, bp[1] > gndY + 4.5, shadeVar), barkColorAt(midPt[1], gndY, true, shadeVar));
          addCyl(midPt, tipPt, rLimb * 0.52, 0.008, 3, barkColorAt(midPt[1], gndY, true, shadeVar), barkColorAt(tipPt[1], gndY, true, shadeVar));
        }

        // Generous volumetric crown puffs -> lush cohesive overlapping green canopy wall, ZERO bare white holes!
        const puffSize = (isFar ? 2.45 : (1.52 + height * 0.052)) * (0.82 + 0.36 * crownProfile);
        const colMid = leafToneAt(midPt[1], midPt[2], basePt[1] + height, false);
        const colTip = leafToneAt(tipPt[1], tipPt[2], basePt[1] + height, false);
        addCrownPuff(midPt, puffSize * 0.92, [colMid[0] * 0.88, colMid[1] * 0.88, colMid[2] * 0.88], isFar);
        addCrownPuff(tipPt, puffSize * 1.10, colTip, isFar);
      }

      // Rounded leafy crown apex
      const topP = pts[segs];
      const colTop = leafToneAt(topP[1], topP[2], basePt[1] + height, false);
      addCrownPuff([topP[0], topP[1] + 0.35, topP[2]], (isFar ? 2.6 : 1.70) + height * 0.04, colTop, false);
    };

    for (const td of standCfg.trees) {
      const [tx, tz, height, radius, density, stems = 1] = td;
      const gndY = groundYAt(tx, tz);
      for (let st = 0; st < stems; st++) {
        const sAng = (st / Math.max(1, stems)) * Math.PI * 2 + rnd() * 1.1;
        const off = stems > 1 ? 0.16 + rnd() * 0.22 : 0.0;
        const sH = height * (st === 0 ? 1.0 : 0.72 + rnd() * 0.22);
        const sR = radius * (st === 0 ? 1.0 : 0.68 + rnd() * 0.18);
        const leanX = (stems > 1 ? Math.cos(sAng) * (0.65 + rnd() * 0.80) : (rnd() - 0.5) * 1.10);
        const leanZ = (stems > 1 ? Math.sin(sAng) * 0.45 - 0.25 : -0.15 - rnd() * 0.45);
        // Lower crown start so lush green canopy + white trunks fill the ENTIRE y=2.9..7.5m porthole view!
        const crownStart = sH < 9.5
          ? 0.16 + rnd() * 0.06
          : Math.min(0.32, 0.20 + (sH > 15.0 ? 0.06 : 0.0) + (rnd() - 0.5) * 0.04);
        addBirchStem(
          [tx + Math.cos(sAng) * off, gndY - 0.15, tz + Math.sin(sAng) * off],
          gndY, sH, sR, leanX, leanZ, crownStart, density, tz < -16.0 ? 3 : (sH > 11 ? 5 : 4), true
        );
      }
    }

    // Dense layered woodland understory shrubs, alder mid-story & fern hedges filling lower-to-mid porthole sightlines!
    for (const sh of standCfg.shrubs) {
      const [sx, sz, sRad, sH, sCount] = sh;
      for (let k = 0; k < sCount; k++) {
        const ang = rnd() * Math.PI * 2;
        const r = Math.sqrt(rnd()) * sRad;
        const px = sx + Math.cos(ang) * r;
        const pz = clampZ(sz + Math.sin(ang) * r);
        const gY = groundYAt(px, pz);
        const py = gY + sH * (0.34 + rnd() * 0.62);
        const szPuff = (sz < -14.0 ? 2.4 : 1.55) + rnd() * 0.85;
        const col = leafToneAt(py, pz, 12.0, true);
        addCrownPuff([px, py, pz], szPuff, col, true);
      }
    }

    const trunkGeo = new THREE.BufferGeometry();
    trunkGeo.setAttribute('position', new THREE.Float32BufferAttribute(trunkPos, 3));
    trunkGeo.setAttribute('normal', new THREE.Float32BufferAttribute(trunkNorm, 3));
    trunkGeo.setAttribute('uv', new THREE.Float32BufferAttribute(trunkUv, 2));
    trunkGeo.setAttribute('color', new THREE.Float32BufferAttribute(trunkCol, 3));
    trunkGeo.setIndex(trunkIdx);
    addStatic(parent, trunkGeo, 'birchBark', { hasUV2: false, stateMask, castShadow: true, receiveShadow: true });

    const leafGeo = new THREE.BufferGeometry();
    leafGeo.setAttribute('position', new THREE.Float32BufferAttribute(leafPos, 3));
    leafGeo.setAttribute('normal', new THREE.Float32BufferAttribute(leafNorm, 3));
    leafGeo.setAttribute('uv', new THREE.Float32BufferAttribute(leafUv, 2));
    leafGeo.setAttribute('color', new THREE.Float32BufferAttribute(leafCol, 3));
    leafGeo.setIndex(leafIdx);
    const leafMesh = addStatic(parent, leafGeo, stateMask === 1 ? 'birchLeafInUse' : 'birchLeafRuin', {
      hasUV2: false, stateMask, alphaCutout: true, castShadow: true, receiveShadow: true,
    });
    foliageMeshes.push(leafMesh);
  };

  // Procedural multi-tier forest generator covering x = -8 .. +68m (ALL diagonal Camera A & Window sightlines!)
  // INTERVENE.md #23, #24, #26: Dense lush layered birch forest filling 100% of portholes in BOTH states!
  const makeForestStand = (isRuin) => {
    const rF = mulberry32(isRuin ? 20261217 : 19860426);
    const trees = [];
    const shrubs = [];
    // Tier 1: Foreground silver birches & mid-height leafy saplings right outside the 6 portholes (x=0..44m)
    const z1Base = isRuin ? -2.7 : -3.4;
    for (let x = 0.2; x <= 44.0; x += (isRuin ? 3.1 : 3.5)) {
      const tx = x + (rF() - 0.5) * 1.2;
      const tz = z1Base - rF() * 1.9;
      const isSapling = rF() < 0.35;
      const h = isSapling ? (6.8 + rF() * 2.6) : (11.5 + rF() * 3.4);
      const rad = isSapling ? (0.10 + rF() * 0.04) : (0.15 + rF() * 0.05);
      const dens = isRuin ? 0.86 : 0.80;
      trees.push([tx, tz, h, rad, dens, rF() < 0.45 ? 2 : 1]);
    }
    // Tier 2: Mid-near receding trunks & dense overlapping green crowns (z=-6.2..-9.2m, x=-4..54m)
    for (let x = -3.0; x <= 54.0; x += (isRuin ? 3.8 : 4.2)) {
      const tx = x + (rF() - 0.5) * 1.5;
      const tz = (isRuin ? -6.2 : -7.0) - rF() * 2.4;
      const h = 12.2 + rF() * 4.2;
      const rad = 0.16 + rF() * 0.05;
      trees.push([tx, tz, h, rad, isRuin ? 0.88 : 0.84, rF() < 0.42 ? 2 : 1]);
    }
    // Tier 3: Mid-forest lush silver birch grove (z=-11.5..-15.5m, x=-6..62m — covers Portholes #4-#6 diagonal rays!)
    for (let x = -5.0; x <= 62.0; x += (isRuin ? 4.6 : 5.0)) {
      const tx = x + (rF() - 0.5) * 1.8;
      const tz = -11.5 - rF() * 3.8;
      const h = 14.8 + rF() * 4.2;
      const rad = 0.20 + rF() * 0.05;
      trees.push([tx, tz, h, rad, 0.88, rF() < 0.30 ? 2 : 1]);
    }
    // Tier 4: Deep shaded green forest canopy wall (z=-19..-24m, x=-8..68m)
    for (let x = -7.0; x <= 68.0; x += 6.2) {
      const tx = x + (rF() - 0.5) * 2.2;
      const tz = -19.0 - rF() * 4.6;
      const h = 18.5 + rF() * 4.0;
      const rad = 0.25 + rF() * 0.05;
      trees.push([tx, tz, h, rad, 0.90, 1]);
    }
    // Tier 5: Distant forested woodland ridge (z=-29..-34m, x=-8..72m)
    for (let x = -6.0; x <= 72.0; x += 9.5) {
      const tx = x + (rF() - 0.5) * 3.0;
      const tz = -29.0 - rF() * 4.5;
      trees.push([tx, tz, 22.0 + rF() * 3.0, 0.30, 0.88, 1]);
    }

    // Continuous multi-height woodland understory hedges, alder thickets & mid-story foliage (y=1.8..8.5m!)
    // Eliminates ALL empty white sky gaps in lower & middle porthole views in BOTH states!
    for (let x = 1.0; x <= 44.0; x += 4.2) {
      shrubs.push([x, isRuin ? -3.4 : -4.2, 2.9, isRuin ? 4.2 : 3.6, isRuin ? 11 : 9]);
    }
    for (let x = -2.0; x <= 56.0; x += 6.0) {
      shrubs.push([x, isRuin ? -8.5 : -9.4, 4.4, isRuin ? 5.8 : 5.2, isRuin ? 12 : 10]);
    }
    for (let x = -5.0; x <= 66.0; x += 8.2) {
      shrubs.push([x, -16.2, 6.2, 7.6, 12]);
    }
    return { maxZ: isRuin ? -1.75 : -2.60, trees, shrubs };
  };

  buildBirchStand(groupInUse, 1, makeForestStand(false), 19860426);
  buildBirchStand(groupRuin, 2, makeForestStand(true), 20261217);

  // =========================================================================
  // 15. PACK ALL LIGHTMAP UV2 CHARTS & FINALIZE DEFERRED GEOMETRIES
  // =========================================================================
  const atlasInfo = packer.pack();

  for (const item of pendingUV2) {
    applyChartUV2(item.geo, item.chart, item.mapFn);
  }
  for (const bs of boxSpecs) {
    const geo = makeUnwrappedBoxGeo(THREE, bs.w, bs.h, bs.d, bs.chart);
    // Preserve atlas allocation while making millimetric joinery corrections.
    if (bs.opts.geometryScale) geo.scale(...bs.opts.geometryScale);
    applyWorldBoxUV1(geo, 0.5);
    addStatic(bs.holder, geo, bs.matKey, { ...bs.opts, hasUV2: true });
  }
  for (const rs of ribSpecs) {
    const geo = makeVaultRibGeo(THREE, rs.rx, rs.w, rs.d, rs.chart, 44);
    addStatic(groupBoth, geo, 'vaultRib', { hasUV2: true });
  }
  const spineGeo = makeDivingSpineGeo(THREE, spineSpec.chart);
  addStatic(groupBoth, spineGeo, 'towerConcrete', { hasUV2: true });

  // Count triangles & verify budget (<= 250,000 tris)
  let totalTris = 0, uv2Meshes = 0;
  root.traverse((obj) => {
    if (obj.isMesh) {
      const g = obj.geometry;
      const tris = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      const mult = obj.isInstancedMesh ? obj.count : 1;
      totalTris += tris * mult;
      if (obj.userData.bake?.hasUV2) uv2Meshes++;
    }
  });

  return {
    root,
    stateGroups: { both: groupBoth, inuse: groupInUse, ruin: groupRuin },
    foliageMeshes,
    atlasInfo,
    lampPositions,
    stats: { totalTris: Math.round(totalTris), uv2Meshes },
  };
}

// Merge static non-instanced meshes per state group & material to achieve <45 draw calls!
export function batchArchitecture(THREE, arch) {
  const mergeGroup = (group) => {
    group.updateMatrixWorld(true);
    const buckets = new Map();
    const toRemove = [];
    const preserve = new Set(arch.foliageMeshes);

    group.traverse((obj) => {
      if (!obj.isMesh || obj.isInstancedMesh || preserve.has(obj)) return;
      const b = obj.userData.bake || {};
      const key = `${b.matKey}|${b.hasUV2 ? 1 : 0}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${b.glass ? 1 : 0}`;
      if (!buckets.has(key)) buckets.set(key, { mat: obj.material, bake: { ...b }, castShadow: obj.castShadow, receiveShadow: obj.receiveShadow, items: [] });
      buckets.get(key).items.push(obj);
      toRemove.push(obj);
    });

    for (const obj of toRemove) {
      if (obj.parent) obj.parent.remove(obj);
    }
    // Remove empty holder groups left behind
    for (let i = group.children.length - 1; i >= 0; i--) {
      const ch = group.children[i];
      if (ch.isGroup && ch.children.length === 0) group.remove(ch);
    }

    const normalMat = new THREE.Matrix3();
    for (const [, bucket] of buckets) {
      let totalVerts = 0, totalIdx = 0;
      const hasUV2 = !!bucket.bake.hasUV2;
      const hasColor = bucket.items.some((o) => !!o.geometry.attributes.color);
      for (const obj of bucket.items) {
        const g = obj.geometry;
        totalVerts += g.attributes.position.count;
        totalIdx += g.index ? g.index.count : g.attributes.position.count;
      }
      const posArr = new Float32Array(totalVerts * 3);
      const normArr = new Float32Array(totalVerts * 3);
      const uvArr = new Float32Array(totalVerts * 2);
      const uv2Arr = hasUV2 ? new Float32Array(totalVerts * 2) : null;
      const colArr = hasColor ? new Float32Array(totalVerts * 3) : null;
      const idxArr = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);

      let vOff = 0, iOff = 0;
      const vTmp = new THREE.Vector3();
      const nTmp = new THREE.Vector3();

      for (const obj of bucket.items) {
        const g = obj.geometry;
        const m = obj.matrixWorld;
        normalMat.getNormalMatrix(m);
        const p = g.attributes.position;
        const n = g.attributes.normal;
        const u = g.attributes.uv;
        const u2 = g.attributes.uv2;
        const c = g.attributes.color;
        const cnt = p.count;

        for (let i = 0; i < cnt; i++) {
          vTmp.set(p.getX(i), p.getY(i), p.getZ(i)).applyMatrix4(m);
          posArr[(vOff + i) * 3] = vTmp.x;
          posArr[(vOff + i) * 3 + 1] = vTmp.y;
          posArr[(vOff + i) * 3 + 2] = vTmp.z;

          if (n) {
            nTmp.set(n.getX(i), n.getY(i), n.getZ(i)).applyMatrix3(normalMat).normalize();
            normArr[(vOff + i) * 3] = nTmp.x;
            normArr[(vOff + i) * 3 + 1] = nTmp.y;
            normArr[(vOff + i) * 3 + 2] = nTmp.z;
          }
          if (u) {
            uvArr[(vOff + i) * 2] = u.getX(i);
            uvArr[(vOff + i) * 2 + 1] = u.getY(i);
          }
          if (hasUV2 && u2) {
            uv2Arr[(vOff + i) * 2] = u2.getX(i);
            uv2Arr[(vOff + i) * 2 + 1] = u2.getY(i);
          }
          if (hasColor) {
            colArr[(vOff + i) * 3] = c ? c.getX(i) : 1.0;
            colArr[(vOff + i) * 3 + 1] = c ? c.getY(i) : 1.0;
            colArr[(vOff + i) * 3 + 2] = c ? c.getZ(i) : 1.0;
          }
        }
        if (g.index) {
          const gi = g.index;
          for (let i = 0; i < gi.count; i++) idxArr[iOff + i] = gi.getX(i) + vOff;
          iOff += gi.count;
        } else {
          for (let i = 0; i < cnt; i++) idxArr[iOff + i] = vOff + i;
          iOff += cnt;
        }
        vOff += cnt;
      }

      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
      merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
      if (hasUV2) merged.setAttribute('uv2', new THREE.BufferAttribute(uv2Arr, 2));
      if (hasColor) merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      merged.setIndex(new THREE.BufferAttribute(idxArr, 1));

      const mesh = new THREE.Mesh(merged, bucket.mat);
      mesh.castShadow = bucket.castShadow;
      mesh.receiveShadow = bucket.receiveShadow;
      mesh.userData.bake = bucket.bake;
      group.add(mesh);
    }
  };

  mergeGroup(arch.stateGroups.both);
  mergeGroup(arch.stateGroups.inuse);
  mergeGroup(arch.stateGroups.ruin);
}
