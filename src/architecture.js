import {addClock} from './clock.js';
import {roundedBox, roundedCylinder, filletProfile, wornChip} from './rounding.js';
import {addShowers} from './shower.js';
import {addAccess,ladderX,ladderZ,turnZ,exitZ} from './access.js';
import {buildLanes} from './lane_ropes.js';
import {birchLamina,paneShard,settle} from './windfall.js';
import {buildRescueRing} from './rescue.js';
// Azure Pool v3 — Shared Architectural & Exterior Birch Forest Geometry Builder
// Runs identically in Node.js (for RTX 5090 CUDA path-tracer export) and Browser WebGL2.
// Every static architectural mesh receives non-overlapping UV2 atlas coordinates.
// Phase 1: no structural ruin breaches, interior vines or giant; selected B includes the designed skylight.

import { SPEC, vaultY, vaultInwardNormal, poolFloorY, AtlasPacker, applyChartUV2 } from './spec.js';

import { leaks } from './drainage.js';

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
function makeUnwrappedBoxGeo(THREE, w, h, d, chart, key, scale=[1,1,1]) {
  const radii={lifeguardRed:.014,benchWood:.008,steelFrame:.004,steelChrome:.003,
    towerConcrete:.026,columnConcrete:.018,poolCoping:.012,doorDark:.005};
  w*=scale[0];h*=scale[1];d*=scale[2];
  const geo = roundedBox(THREE,w,h,d,radii[key]??.012);
  const uv = geo.attributes.uv;
  const uv2 = new Float32Array(uv.count * 2);
  // Spread the arc samples across the reserved edge texels.
  const spans = [[d,h],[d,h],[w,d],[w,d],[w,h],[w,h]];
  const {edgeRadius:bevel,arcSteps}=geo.userData;
  const axisUV = (v, size, extent) => {
    const edge = Math.min(.23, Math.max(bevel/size, .66/(extent*1024)));
    const arc=Math.min(v,1-v)*(2*arcSteps+1)/arcSteps;
    return v<.5 ? edge*arc : 1-edge*arc;
  };
  const vertsPerFace = uv.count / 6;
  for (let face = 0; face < 6; face++) {
    const col = face % 3, row = Math.floor(face/3);
    // Integer cell boundaries keep the neighbour's texels out of bilinear sampling.
    const cell = (i, n, pixels) => {
      const start = Math.round(i*pixels/n);
      const width = Math.round((i+1)*pixels/n)-start;
      const pad = Math.min(width*.25,1.45);
      return [(start+pad)/1024,(width-2*pad)/1024];
    };
    const [u0,du]=cell(col,3,chart.pw), [v0,dv]=cell(row,2,chart.ph);
    for (let k=0;k<vertsPerFace;k++) {
      const idx=face*vertsPerFace+k;
      uv2[idx*2]=chart.u0+u0+axisUV(uv.getX(idx),spans[face][0],du)*du;
      uv2[idx*2+1]=chart.v0+v0+axisUV(uv.getY(idx),spans[face][1],dv)*dv;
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
  const addStrip = (stripIdx, getPts, getNorm, lo=0, hi=1) => {
    const base = positions.length / 3;
    const sv0 = chart.v0 + (stripIdx / 5.0) * chart.vh + chart.vh * 0.008;
    const sv1 = chart.v0 + ((stripIdx + 1) / 5.0) * chart.vh - chart.vh * 0.008;
    for (let iz = 0; iz <= zSegs; iz++) {
      const z = (iz / zSegs) * 20.0;
      const [p0, p1] = getPts(z);
      const n = getNorm(z,lo), m=getNorm(z,hi);
      const u = chart.u0 + (arcLen[iz] / totalArc) * chart.uw;
      positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
      normals.push(n[0], n[1], n[2], m[0], m[1], m[2]);
      uvs.push(arcLen[iz] * 0.5, lo*.4, arcLen[iz] * 0.5, hi*.4);
      uv2s.push(u, sv0+(sv1-sv0)*lo, u, sv0+(sv1-sv0)*hi);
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
  function quarter(side){
    const angle=u=>Math.PI*.5*(side<0?u:1-u);
    const sample=(z,u)=>depthP(xCenter+side*(hw-bev+bev*Math.cos(angle(u))),z,
                               depth-bev+bev*Math.sin(angle(u)));
    const normal=(z,u)=>{
      const n=vaultInwardNormal(z),a=angle(u);
      return [side*Math.cos(a),n[1]*Math.sin(a),n[2]*Math.sin(a)];
    };
    for(let j=0;j<5;j++)addStrip(2+side,z=>[sample(z,j/5),sample(z,(j+1)/5)],normal,j/5,(j+1)/5);
  }
  addStrip(0, (z) => [outerP(xCenter - hw, z), depthP(xCenter - hw, z, depth - bev)], () => [-1, 0, 0]);
  addStrip(2, (z) => [depthP(xCenter - hw + bev, z, depth), depthP(xCenter + hw - bev, z, depth)], (z) => vaultInwardNormal(z));
  addStrip(4, (z) => [depthP(xCenter + hw, z, depth - bev), outerP(xCenter + hw, z)], () => [1, 0, 0]);
  quarter(-1); quarter(1);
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
  const profile = filletProfile([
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
  ],.012);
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
    const normalAt=i=>{
      const a=profile[Math.max(0,i-1)],b=profile[Math.min(profile.length-1,i+1)];
      const angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
      return [-Math.sin(angle),Math.cos(angle)];
    };
    const [nx0,ny0]=normalAt(p),[nx1,ny1]=normalAt(p+1);
    const base = positions.length / 3;
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      positions.push(cx + r0 * ca, cy + r0 * sa, z0);
      normals.push(nx0 * ca, nx0 * sa, ny0);
      uvs.push(s / segs, pLen[p] / totalP);
      positions.push(cx + r1 * ca, cy + r1 * sa, z1);
      normals.push(nx1 * ca, nx1 * sa, ny1);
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
  const profile = filletProfile([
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
  ],.012);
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
  // Four flats and four tangent quarter arcs, retaining the eight GI strips.
  function section(t,face,u){
    const c=divingSpineSample(t);
    const r=Math.min(.048,c.halfX*.22,c.halfZ*.22);
    const x=c.halfX-r,z=c.halfZ-r;
    const corners=[[-x,-z],[-x,z],[x,z],[x,-z]];
    const i=face>>1, a=corners[i],b=corners[(i+1)%4];
    const f=face%2?1:u,theta=Math.PI-(i+(face%2?u:0))*Math.PI/2;
    return new THREE.Vector3(c.x+a[0]*(1-f)+b[0]*f+r*Math.cos(theta),
      c.y,c.z+a[1]*(1-f)+b[1]*f+r*Math.sin(theta));
  }
  for(let face=0;face<8;face++){
    const count=face%2?6:1;
    for(let i=0;i<=segs;i++){
      const t=i/segs;
      for(let j=0;j<=count;j++){
        const u=j/count,pt=section(t,face,u);
        const dy=section(Math.min(1,t+.001),face,u).sub(section(Math.max(0,t-.001),face,u));
        const theta=Math.PI-((face>>1)+(face%2?u:0))*Math.PI/2;
        const nx=Math.cos(theta),nz=Math.sin(theta);
        const n=new THREE.Vector3(nx,-(dy.x*nx+dy.z*nz)/dy.y,nz).normalize();
        const k=positions.length/3;
        positions.push(...pt.toArray());normals.push(...n.toArray());
        uvs.push(u,t*4.5);
        uv2s.push(chart.u0+(face/8+.006+u*(1/8-.012))*chart.uw,chart.v0+t*chart.vh);
        if(i&&j)indices.push(k-count-2,k-count-1,k-1,k-count-1,k,k-1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('uv2', new THREE.Float32BufferAttribute(uv2s, 2));
  geo.setIndex(indices);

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
    // Upright shafts need enough samples across the narrow side to
    // separate the embedded edge from the exposed concrete.
    const shaft = h>2 && w<0.65 && d>0.3 && matKey==='columnConcrete';
    const chart = packer.request(name, Math.max((w+d)*1.35,shaft?3.6/priority:0),
                                 (h+d)*1.05, priority);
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
      const cap = roundedBox(THREE, skLen + 0.50, 0.10, 0.34);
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
    for (const lz of [sk.zMin + 0.06, sk.northRemnantZ, 10.0, 10.82, sk.zMax - 0.06]) {
      const ly = vaultY(lz) + curbH - 0.04;
      const bar = roundedBox(THREE, skLen, 0.07, 0.065, 0.008);
      bar.translate(skMidX, ly, lz);
      addStatic(groupBoth, bar, 'steelFrame', { hasUV2: false, castShadow: true });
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
        const bar = roundedBox(THREE, 0.052, 0.06, len + 0.02, 0.007);
        bar.rotateX(-ang);
        bar.translate(mx, 0.5 * (y0 + y1), 0.5 * (z0 + z1));
        addStatic(groupBoth, bar, 'steelFrame', { hasUV2: false, castShadow: true });
      }
    }

    // 1986 In-Use: clean full-length translucent architectural skylight glazing
    const skyGlassInUse = makeSkylightStripGeo(THREE, sk.xMin, sk.xMax, sk.zMin, sk.zMax, curbH - 0.04, 12, 10);
    addStatic(groupInUse, skyGlassInUse, 'glassClean', {
      hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 1,
    });

    // Present Ruin: alternating weathered dirty skylight panes & open shattered bays (real overhead shafts + sky fill!)
    const bayCount = Math.round(skLen/sk.bayWidth);
    for (let b = 0; b < bayCount; b++) {
      const bx0 = sk.xMin + b * sk.bayWidth;
      const bx1 = bx0 + sk.bayWidth;
      const isOpen = SPEC.skylight.openBays.includes(b);
      if (!isOpen) {
        const gRuin = makeSkylightStripGeo(THREE, bx0, bx1, sk.zMin, sk.zMax, curbH - 0.04, 8, 2);
        addStatic(groupRuin, gRuin, 'glassDirty', {
          hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 2,
        });
      } else {
        // Leave partial side panes on open bays (center shattered out cleanly between glazing bars)
        const gSideN = makeSkylightStripGeo(THREE, bx0, bx1, sk.zMin, sk.northRemnantZ, curbH - 0.04, 3, 1);
        addStatic(groupRuin, gSideN, 'glassDirty', {
          hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 2,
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
    const extPier = roundedBox(THREE, 0.58, springingY + 0.15, wallThick + 0.04);
    extPier.translate(cx, (springingY + 0.15) * 0.5, -wallThick * 0.5 - 0.04);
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
    addBox(groupBoth, `colTile_S_${i}`, 0.54, 3.59, 0.56, [cx, deckY + 1.795, widthZ - 0.96], 'pilasterTile', 0.62);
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
      const gasketArch = new THREE.TorusGeometry(clearR + 0.015, 0.034, 12, 64, Math.PI);
      gasketArch.translate(cx, spY, glazingZ + 0.025);
      addStatic(groupBoth, gasketArch, 'rubberTread', { hasUV2: false });
      const steelArch = new THREE.TorusGeometry(clearR - 0.015, 0.042, 12, 64, Math.PI);
      steelArch.translate(cx, spY, glazingZ);
      addStatic(groupBoth, steelArch, 'steelFrame', { hasUV2: false });

      // Side jamb rubber gaskets + steel sash uprights
      const jambH = spY - sY;
      for (const sgn of [-1, 1]) {
        const gJ = roundedBox(THREE, 0.042, jambH, 0.055);
        gJ.translate(cx + sgn * (clearR + 0.012), sY + jambH * 0.5, glazingZ + 0.025);
        addStatic(groupBoth, gJ, 'rubberTread', { hasUV2: false });
        const sJ = roundedBox(THREE, 0.055, jambH, 0.085);
        sJ.translate(cx + sgn * (clearR - 0.018), sY + jambH * 0.5, glazingZ);
        addStatic(groupBoth, sJ, 'steelFrame', { hasUV2: false });
      }
      // Bottom sill gasket + steel sill bar
      const gSill = roundedBox(THREE, clearR * 2.04, 0.042, 0.055);
      gSill.translate(cx, sY + 0.022, glazingZ + 0.025);
      addStatic(groupBoth, gSill, 'rubberTread', { hasUV2: false });
      const sSill = roundedBox(THREE, clearR * 2.0, 0.055, 0.085);
      sSill.translate(cx, sY + 0.04, glazingZ);
      addStatic(groupBoth, sSill, 'steelFrame', { hasUV2: false });

      // Soviet-modernist steel mullions: horizontal arch springing transom + 2 lower horizontals + 2 vertical mullions + radial fanlight spokes!
      for (const my of [2.15, 3.12, spY]) {
        const th = Math.abs(my - spY) < 0.05 ? 0.068 : 0.045;
        const hBar = roundedBox(THREE, clearR * 2.0, th, 0.08);
        hBar.translate(cx, my, glazingZ);
        addStatic(groupBoth, hBar, 'steelFrame', { hasUV2: false });
      }
      for (const dx of [-0.62, 0.62]) {
        const topArchY = spY + Math.sqrt(Math.max(0.05, clearR * clearR - dx * dx));
        const mh = topArchY - sY;
        const vBar = roundedBox(THREE, 0.048, mh, 0.08);
        vBar.translate(cx + dx, sY + mh * 0.5, glazingZ);
        addStatic(groupBoth, vBar, 'steelFrame', { hasUV2: false });
      }
      // Subtle center vertical mullion in lower half + arch keystone mullion
      const cBar = roundedBox(THREE, 0.042, spY + clearR - sY, 0.075);
      cBar.translate(cx, 0.5 * (sY + spY + clearR), glazingZ);
      addStatic(groupBoth, cBar, 'steelFrame', { hasUV2: false });
      // Graceful inner semicircular fanlight arc at r = clearR * 0.52
      const fanArc = new THREE.TorusGeometry(clearR * 0.52, 0.024, 12, 48, Math.PI);
      fanArc.translate(cx, spY, glazingZ);
      addStatic(groupBoth, fanArc, 'steelFrame', { hasUV2: false });

      // 1986 Intact clean arched glass pane
      const glassArchInUse = makeArchedGlassGeo(THREE, cx, sY, spY, clearR, glazingZ, 28);
      addStatic(groupInUse, glassArchInUse, 'glassClean', {
        hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 1,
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
    const nUpperGeo = makeNorthSolidPortholeWallGeo(THREE, dadoTopY, springingY, 0.0, 1, 128);
    applyWorldBoxUV1(nUpperGeo, 0.35);
    reqPlanar(nUpperGeo, 'north_plaster', 36.0, springingY - dadoTopY, 1.40, (x, y) => [x, y]);
    addStatic(groupBoth, nUpperGeo, 'wallPlaster', { hasUV2: true });

    // Solid light-tight exterior North wall (z = -wallThick = -0.68) with exact 6 circular cutouts ONLY!
    const nExtGeo = makeNorthSolidPortholeWallGeo(THREE, 0.0, springingY + 0.30, -wallThick, -1, 128);
    addStatic(groupBoth, nExtGeo, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });

    for (let i = 0; i < centersX.length; i++) {
      const cx = centersX[i];
      const clearR = phR - 0.075; // 1.725m recessed glazing aperture inside 0.68m masonry reveal!

      // Sculpted deep 0.68m circular concrete reveal + splayed interior wall + 45° light-catching bevel + collar
      const ringGeo = makePortholeRingAndReveal(THREE, cx, phY, phR, wallThick, 0.15, ringOuterR, 128);
      reqPlanar(ringGeo, `porthole_ring_${i}`, 12.5, 1.45, 0.98, (x, y, z, idx) => [
        ringGeo.attributes.uv.getX(idx),
        ringGeo.attributes.uv.getY(idx),
      ]);
      addStatic(groupBoth, ringGeo, 'portholeConcrete', { hasUV2: true });

      // Dark vulcanized rubber compression gasket ring seated deeply inside glazing rebate (z = -0.39)
      const gasketGeo = new THREE.TorusGeometry(clearR + 0.015, 0.038, 14, 128);
      gasketGeo.translate(cx, phY, glazingZ + 0.03);
      addStatic(groupBoth, gasketGeo, 'rubberTread', { hasUV2: false });

      // Recessed circular steel sash frame hoop inside the deep masonry reveal (z = -0.42)
      const frameGeo = new THREE.TorusGeometry(clearR - 0.02, 0.048, 14, 128);
      frameGeo.translate(cx, phY, glazingZ);
      addStatic(groupBoth, frameGeo, 'steelFrame', { hasUV2: false });

      // Sloped interior terrazzo/concrete sill nestled cleanly inside lower arc of the deep porthole reveal!
      addBox(groupBoth, `porthole_sill_${i}`, 1.18, 0.075, 0.44, [cx, phY - phR + 0.10, -0.20], 'portholeConcrete', 0.36, {
        rot: [0.05, 0, 0],
      });

      // Clean vertical & subtle horizontal steel mullions strictly INSIDE recessed circular porthole
      for (const dx of [-0.76, 0.0, 0.76]) {
        const h = 2.0 * Math.sqrt(Math.max(0.05, (clearR - 0.02) ** 2 - dx * dx));
        const mGeo = roundedBox(THREE, 0.048, h, 0.082, 0.008);
        mGeo.translate(cx + dx, phY, glazingZ);
        addStatic(groupBoth, mGeo, 'steelFrame', { hasUV2: false });
      }
      for (const dy of [-0.52, 0.52]) {
        const w = 2.0 * Math.sqrt(Math.max(0.05, (clearR - 0.02) ** 2 - dy * dy));
        const mGeo = roundedBox(THREE, w, 0.042, 0.074, 0.008);
        mGeo.translate(cx, phY + dy, glazingZ);
        addStatic(groupBoth, mGeo, 'steelFrame', { hasUV2: false });
      }

      // 1986 Intact double-glazing circular pane deeply recessed at z = -0.42
      const glassInUseGeo = new THREE.CircleGeometry(clearR - 0.02, 48);
      glassInUseGeo.translate(cx, phY, glazingZ);
      addStatic(groupInUse, glassInUseGeo, 'glassClean', {
        hasUV2: false, castShadow: true, receiveShadow: false, glass: true, stateMask: 1,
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
      const finGeo = roundedBox(THREE, 0.055, 0.52, 0.13, 0.011);
      finGeo.translate(fx, 0.70, 0.12);
      addStatic(groupBoth, finGeo, 'radiatorMetal', { hasUV2: false });
    }
    for (const py of [0.48, 0.92]) {
      const pipeGeo = roundedCylinder(THREE, 0.022, 0.022, radW + 0.16, 8);
      pipeGeo.rotateZ(Math.PI * 0.5);
      pipeGeo.translate(cx, py, 0.12);
      addStatic(groupBoth, pipeGeo, 'radiatorMetal', { hasUV2: false });
    }
    for (const bx of [cx - radW * 0.42, cx + radW * 0.42]) {
      const brk = roundedBox(THREE, 0.04, 0.05, 0.16, 0.006);
      brk.translate(bx, 0.86, 0.07);
      addStatic(groupBoth, brk, 'steelFrame', { hasUV2: false });
    }

    // Low Soviet white painted wooden deck bench in front of each north radiator (concept v4!)
    addBox(groupBoth, `n_bench_top_${i}`, 2.15, 0.06, 0.38, [cx, deckY + 0.36, 0.52], 'benchWood', 0.25);
    addBox(groupBoth, `n_bench_legL_${i}`, 0.10, 0.34, 0.32, [cx - 0.85, deckY + 0.17, 0.52], 'columnConcrete', 0.18);
    addBox(groupBoth, `n_bench_legR_${i}`, 0.10, 0.34, 0.32, [cx + 0.85, deckY + 0.17, 0.52], 'columnConcrete', 0.18);
  }

  // Two orange/white Soviet lifebuoys hung on north piers (concept v4!)
  for (const lbx of [12.6,23.4]) {
    buildRescueRing(THREE,lbx,(geo,key,hasUV2=false)=>addStatic(groupBoth,geo,key,{hasUV2}),packer,pendingUV2);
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
  // Keep the annex window open to the exterior sky.
  for (const [lo,hi] of [[-wallThick,3.02],[5.98,11.5],[17.1,24.62],[27.58,lengthX+wallThick]]) {
    const back = new THREE.PlaneGeometry(hi-lo,springingY+0.5);
    back.translate((lo+hi)/2,(springingY+0.5)/2,widthZ+8.50);
    addStatic(groupBoth,back,'exteriorConcrete',{hasUV2:false,receiveShadow:false});
  }

  // Continuous cantilevered South Gallery Slab (y = 3.88..4.22, z = 18.68..20.0 — matches concept v4!)
  addBox(groupBoth, 'south_gallery_slab', 33.0, 0.34, 1.34, [18.0, 4.05, widthZ - 0.67], 'columnConcrete', 0.85);
  // Upper gallery arched spandrel lintel beam along z = 18.88 (tied cleanly to raised springingY!)
  addBox(groupBoth, 'south_gallery_header', 33.0, 0.55, 0.38, [18.0, springingY - 0.45, widthZ - 1.05], 'vaultRib', 0.60);

  // Gallery tubular steel handrail (y = 5.18, z = 18.74) + vertical posts
  const galRailGeo = roundedCylinder(THREE, 0.026, 0.026, 32.8, 8);
  galRailGeo.rotateZ(Math.PI * 0.5);
  galRailGeo.translate(18.0, 5.18, widthZ - 1.24);
  addStatic(groupBoth, galRailGeo, 'steelChrome', { hasUV2: false });
  const galMidGeo = galRailGeo.clone();
  galMidGeo.translate(0, -0.44, 0);
  addStatic(groupBoth, galMidGeo, 'steelChrome', { hasUV2: false });
  for (let gx = 2.0; gx <= 34.0; gx += 2.0) {
    const post = roundedCylinder(THREE, 0.020, 0.020, 0.96, 6);
    post.translate(gx, 4.70, widthZ - 1.24);
    addStatic(groupBoth, post, 'steelChrome', { hasUV2: false });
  }

  // Lower South arcade trim & 3 REAL 6.5m-deep 3D perspective changing-room corridors behind broken/glass doors!
  for (let i = 0; i < columnXs.length - 1; i++) {
    const cx = 0.5 * (columnXs[i] + columnXs[i + 1]);
    addBox(groupBoth, `s_bay_trim_${i}`, 4.85, 0.18, 0.24, [cx, 3.80, widthZ - 0.98], 'pilasterTile', 0.34);

    if (!doorBays.includes(i)) continue;

    // Set a solid sill into the threshold and return masonry around
    // both jambs. They overlap the bevels without a coplanar face.
    const seal=(x,y,z,w,h,d,key='columnConcrete')=>{
      const g=roundedBox(THREE,w,h,d);g.translate(x,y,z);
      addStatic(groupBoth,g,key,{hasUV2:false});
    };
    const left=i===2?11.48:cx-1.50, right=i===2?17.12:cx+1.50;
    for(const [a,b] of [[left,cx-doorHalfW],[cx+doorHalfW,right]])
      seal((a+b)/2,1.8,20.055,b-a,3.02,.09);
    seal(cx,deckY+doorH+.26,20.055,doorHalfW*2,.52,.09);
    seal(cx,deckY-.033,20,2.14,.07,.14,'steelFrame');
    if (i === 2) {
      // Keep concrete 30 mm behind the glaze, including at the bevels.
      for(const x of [11.43,17.17])seal(x,1.80,24.16,.08,3.08,8.24);
      for(const x of [11.51,17.09])seal(x,1.80,24,.10,3.04,.12,'wallTile');
      // Offset doorway between the changing room and the wash room.
      // Solid roof strips leave a narrow slot above the rear wash bench.
      let n = 0;
      const block = (x,y,z,w,h,d,m='wallPlaster') =>
        addBox(groupBoth, 'annex_'+n++, w,h,d,[x,y,z],m,
          Math.max(w*h,w*d,h*d)>2 ? 1.38 : 0.88);
      block(14.3,0.22,24.1,5.6,0.16,8.2,'deckTile');
      for (const x of [11.43,17.17]) block(x,1.8,24.12,0.14,3,8.16,'wallTile');
      block(13,1.8,28.25,3,3,0.10);
      block(16.9,1.8,28.25,0.4,3,0.10);
      block(15.6,0.75,28.25,2.2,0.9,0.10);
      block(15.6,3.08,28.25,2.2,0.44,0.10);
      for(const x of [15.05,15.6,16.15]) block(x,2.03,28.25,0.045,1.66,0.10,'steelFrame');
      block(15.6,2.33,28.25,2.2,0.04,0.1,'steelFrame');
      const rear = new THREE.PlaneGeometry(2.2,1.66);
      rear.rotateY(Math.PI); rear.translate(15.6,2.03,28.27);
      addStatic(groupBoth,rear,'frostedGlass',{glass:true,castShadow:false});
      // A bent locker door in front of the daylight opening.
      block(15.22,1.36,26.05,0.09,2.12,0.68,'steelFrame');
      block(15.22,1.33,25.66,0.045,0.35,0.10,'steelChrome');
      block(12.2,1.8,24,1.4,3,0.16,'wallTile');
      block(15.65,1.8,24,2.9,3,0.16,'wallTile');
      block(13.55,2.91,24,1.30,0.78,0.16);
      // A high band of daylight behind the privacy screen.
      for(const [i,[x,z,w,d]] of SPEC.annexRoof.slabs.entries())
        block(x,3.4,z,w,.2,d,i>=5?'wallPlaster':'vaultConcrete');
      for (const x of [13.2,14.3,15.4]) block(x,3.36,26.48,0.055,0.12,0.76,'steelFrame');
      // The privacy screen shields a changing bench and coat pegs.
      block(12.5,0.76,22.1,0.1,0.92,2.4,'pilasterTile');
      for (const z of [20.92,22.1,23.28]) block(12.5,1.94,z,0.065,1.52,0.065,'steelFrame');
      block(12.5,2.7,22.1,0.08,0.06,2.42,'steelFrame');
      const pane = new THREE.PlaneGeometry(2.36,1.48);
      pane.rotateY(Math.PI/2); pane.translate(12.5,1.95,22.1);
      addStatic(groupBoth,pane,'reededGlass',{hasUV2:false,glass:true,castShadow:false});
      block(11.76,0.76,22.12,0.49,0.09,1.66,'pilasterTile');
      for(const z of [21.5,22.74]) block(11.76,0.51,z,0.34,0.42,0.13,'columnConcrete');
      for(const z of [21.45,21.90,22.35,22.8]){
        block(11.59,1.92,z,0.18,0.035,0.035,'steelChrome');
        block(11.68,1.96,z,0.03,0.09,0.03,'steelChrome');
      }
      for (let j=0;j<4;j++) {
        const x=14.6+j*0.57;
        block(x,1.31,23.64,.55,2.02,.54,'lockerEnamel');
        for(const y of [.56,1.31,2.06]) block(x+.25,y,23.356,.034,.10,.032,'steelFrame');
        block(x-.17,1.25,23.357,.083,.29,.024,'steelFrame');
        for (let k=0;k<3;k++){
          block(x,2.02+k*.065,23.367,.33,.021,.012,'doorDark');
          const hood=roundedBox(THREE,.35,.012,.046,.003);
          hood.rotateX(-.31); hood.translate(x,2.034+k*.065,23.352);
          addStatic(groupBoth,hood,'lockerEnamel',{hasUV2:false});
        }
        block(x-0.17,1.25,23.33,0.035,0.22,0.07,'steelChrome');
      }
      block(15.8,0.79,27.78,2.45,0.12,0.62,'wallTile');
      for(const x of [14.81,16.77]) block(x,0.52,27.78,0.14,0.44,0.46,'columnConcrete');
      const hardware=(geometry,x,y,z,key='steelChrome')=>{
        geometry.translate(x,y,z);
        addStatic(groupBoth,geometry,key,{hasUV2:false});
      };
      addShowers(THREE,hardware);
    } else {
    // 1. Real 8.2m-deep, 2.96m-wide 3D perspective changing-room corridor behind each portal (z = 20.0 .. 28.2)
    //    Wide enough that oblique sightlines from Cameras A, B, and C all see deep vanishing-point geometry!
    const corrDepth = 8.20;
    const corrHalfW = 1.48;
    const corrH = 2.86;
    const corrZ0 = widthZ;
    const corrZMid = corrZ0 + corrDepth * 0.5;

    // Thin interior finishes sit on continuous masonry. Return it
    // around the rear jambs without covering the window.
    seal(cx,deckY-.069,24.09,3.18,.13,8.36);
    seal(cx,deckY+corrH+.068,24.09,3.18,.13,8.36);
    for(const sign of [-1,1]){
      seal(cx+sign*1.548,1.74,24.155,.13,3.1,8.23);
      seal(cx+sign*1.188,1.74,28.27,.65,3.1,.13);
    }
    // Corridor floor (deck tiles receding in perspective, catching far window backlight!)
    const cFlr = new THREE.PlaneGeometry(corrHalfW * 2.0, corrDepth);
    cFlr.rotateX(-Math.PI * 0.5);
    cFlr.translate(cx, deckY, corrZMid);
    applyWorldBoxUV1(cFlr, 0.5);
    reqPlanar(cFlr, `corr_${i}_cFlr`, corrHalfW*2, corrDepth, 0.85, (x,y,z)=>[x,z]);
    addStatic(groupBoth, cFlr, 'deckTile', { hasUV2: true });

    // Corridor ceiling
    const cCeil = new THREE.PlaneGeometry(corrHalfW * 2.0, corrDepth);
    cCeil.rotateX(Math.PI * 0.5);
    cCeil.translate(cx, deckY + corrH, corrZMid);
    applyWorldBoxUV1(cCeil, 0.35);
    reqPlanar(cCeil, `corr_${i}_cCeil`, corrHalfW*2, corrDepth, 0.85, (x,y,z)=>[x,z]);
    addStatic(groupBoth, cCeil, 'vaultConcrete', { hasUV2: true });

    // Corridor left & right tiled lower dado + upper plaster walls + 2 recessed dark changing-room side alcoves
    for (const sgn of [-1, 1]) {
      const wx = cx + sgn * corrHalfW;
      const rotY = sgn < 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
      const wLow = new THREE.PlaneGeometry(corrDepth, 1.85);
      wLow.rotateY(rotY);
      wLow.translate(wx, deckY + 0.925, corrZMid);
      applyWorldBoxUV1(wLow, 0.5);
      reqPlanar(wLow, `corr_${i}_wLow_${sgn}`, corrDepth, 1.85, 0.85, (x,y,z)=>[z,y]);
    addStatic(groupBoth, wLow, 'wallTile', { hasUV2: true });

      const wUp = new THREE.PlaneGeometry(corrDepth, corrH - 1.85);
      wUp.rotateY(rotY);
      wUp.translate(wx, deckY + 1.85 + (corrH - 1.85) * 0.5, corrZMid);
      applyWorldBoxUV1(wUp, 0.35);
      reqPlanar(wUp, `corr_${i}_wUp_${sgn}`, corrDepth, corrH-1.85, 0.85, (x,y,z)=>[z,y]);
    addStatic(groupBoth, wUp, 'wallPlaster', { hasUV2: true });

      // A wall-mounted coat rail has no implied room behind the tiles.
      for (const dz of [2.45,5.75]) {
        const rail=roundedBox(THREE,0.055,0.13,1.16);
        rail.translate(wx-sgn*0.028,1.93,corrZ0+dz);
        addStatic(groupBoth,rail,'steelFrame',{hasUV2:false});
        for(const offset of [-0.38,0,0.38]) {
          const hook=roundedBox(THREE,0.15,0.026,0.026);
          hook.rotateZ(-sgn*0.38);
          hook.translate(wx-sgn*0.115,1.96,corrZ0+dz+offset);
          addStatic(groupBoth,hook,'steelChrome',{hasUV2:false});
        }
      }
    }

    // 4 bold receding structural concrete portal ribs & pilasters down the 8.2m corridor (strong vanishing-point rhythm!)
    for (const dz of [1.6, 3.3, 5.0, 6.7]) {
      const bm = roundedBox(THREE, corrHalfW * 2.0, 0.30, 0.24, 0.014);
      bm.translate(cx, deckY + corrH - 0.15, corrZ0 + dz);
      addStatic(groupBoth, bm, 'columnConcrete', { hasUV2: false });
      for (const sgn of [-1, 1]) {
        const pil = roundedBox(THREE, 0.22, corrH - 0.22, 0.22, 0.012);
        pil.translate(cx + sgn * (corrHalfW - 0.11), deckY + (corrH - 0.22) * 0.5, corrZ0 + dz);
        addStatic(groupBoth, pil, 'pilasterTile', { hasUV2: false });
      }
    }

    // 3 receding corridor ceiling bulkhead lamps (glowing softly in 1986, dark OFF in Ruin)
    for (const dz of [2.45, 4.15, 5.85]) {
      const fix = roundedBox(THREE, 0.42, 0.09, 0.22, 0.010);
      fix.translate(cx, deckY + corrH - 0.05, corrZ0 + dz);
      addStatic(groupBoth, fix, 'lampGlobe', { hasUV2: false, castShadow: false });
    }

    // Open the rear wall between the jambs instead of painting a lit pane.
    const rearZ = corrZ0+corrDepth;
    let rearIndex=0;
    for (const [off,base,w,h] of [[-1.17,0,0.62,corrH],[1.17,0,0.62,corrH],
      [0,0,1.72,0.75],[0,2.37,1.72,corrH-2.37]]) {
      const wall = new THREE.PlaneGeometry(w,h);
      wall.rotateY(Math.PI);
      wall.translate(cx+off,deckY+base+h/2,rearZ);
      applyWorldBoxUV1(wall,0.35);
      reqPlanar(wall,`rear_${i}_${rearIndex++}`,w,h,0.8,(x,y)=>[x,y]);
      addStatic(groupBoth,wall,'wallPlaster',{hasUV2:true});
    }
    const pane = new THREE.PlaneGeometry(1.72,1.62);
    pane.rotateY(Math.PI);
    pane.translate(cx,deckY+1.56,rearZ);
    addStatic(groupBoth,pane,'glassClean',{hasUV2:false,glass:true,castShadow:false});
    // Mullion cross over far corridor window so perspective reads crisply
    const fwV = roundedBox(THREE, 0.05, 1.64, 0.06, 0.006);
    fwV.translate(cx, deckY + 1.56, corrZ0 + corrDepth - 0.05);
    addStatic(groupBoth, fwV, 'steelFrame', { hasUV2: false, castShadow: false });
    const fwH = roundedBox(THREE, 1.74, 0.05, 0.06, 0.006);
    fwH.translate(cx, deckY + 1.64, corrZ0 + corrDepth - 0.05);
    addStatic(groupBoth, fwH, 'steelFrame', { hasUV2: false, castShadow: false });

    }
    // 2. Crisp beveled Soviet steel/timber double-door outer jambs & transom head (embedded cleanly into South wall!)
    for (const dx of [-1.04, 1.04]) {
      const fr = roundedBox(THREE, 0.08, doorH + 0.08, 0.28, 0.012);
      fr.translate(cx + dx, deckY + (doorH + 0.08) * 0.5, widthZ + 0.02);
      addStatic(groupBoth, fr, 'steelFrame', { hasUV2: false });
    }
    for (const dy of [1.98, doorH + 0.04]) {
      const tr = roundedBox(THREE, 2.16, 0.08, 0.28, 0.012);
      tr.translate(cx, deckY + dy, widthZ + 0.02);
      addStatic(groupBoth, tr, 'steelFrame', { hasUV2: false });
    }

    // 3. 1986 IN-USE: Closed clean double doors with lower 0.68m kickplates + clear architectural glass revealing 8.2m corridor!
    if (i !== 2) {
    const midMullInUse = roundedBox(THREE, 0.07, 1.98, 0.14, 0.010);
    midMullInUse.translate(cx, deckY + 0.99, widthZ + 0.02);
    addStatic(groupInUse, midMullInUse, 'steelFrame', { hasUV2: false, stateMask: 1 });
    const midBarInUse = roundedBox(THREE, 2.02, 0.07, 0.12, 0.010);
    midBarInUse.translate(cx, deckY + 0.68, widthZ + 0.02);
    addStatic(groupInUse, midBarInUse, 'steelFrame', { hasUV2: false, stateMask: 1 });
    for (const side of [-0.51, 0.51]) {
      const kick = roundedBox(THREE, 0.94, 0.64, 0.05, 0.008);
      kick.translate(cx + side, deckY + 0.32, widthZ + 0.02);
      addStatic(groupInUse, kick, 'steelFrame', { hasUV2: false, stateMask: 1 });
    }
    const upperGlass = new THREE.PlaneGeometry(1.98, doorH - 0.70);
    upperGlass.rotateY(Math.PI);
    upperGlass.translate(cx, deckY + 0.70 + (doorH - 0.70) * 0.5, widthZ + 0.02);
    addStatic(groupInUse, upperGlass, 'vestibuleDoor', { hasUV2: false, castShadow: false, stateMask: 1 });

    }
    // 4. RUIN: Left leaf closed with shattered glass corner shards; Right leaf swung AJAR inward (+42 deg) into corridor!
    //    Reveals the deep receding tiled corridor, portal ribs, and backlit far window directly! (INTERVENE #47!)
    if (i !== 2) {
    const leftStileR = roundedBox(THREE, 0.06, 1.96, 0.10, 0.008);
    leftStileR.translate(cx - 0.03, deckY + 0.98, widthZ + 0.02);
    addStatic(groupRuin, leftStileR, 'steelFrame', { hasUV2: false, stateMask: 2 });
    const leftBarR = roundedBox(THREE, 0.98, 0.07, 0.10, 0.008);
    leftBarR.translate(cx - 0.51, deckY + 0.68, widthZ + 0.02);
    addStatic(groupRuin, leftBarR, 'steelFrame', { hasUV2: false, stateMask: 2 });
    const leftKickR = roundedBox(THREE, 0.94, 0.64, 0.05, 0.008);
    leftKickR.translate(cx - 0.51, deckY + 0.32, widthZ + 0.02);
    addStatic(groupRuin, leftKickR, 'steelFrame', { hasUV2: false, stateMask: 2 });

    // Right Ruin door leaf pivoted inward around hinge at (cx + 1.00, widthZ + 0.04) by +42 deg into corridor!
    }
    const ajarAng = i === 0 ? 0.31 : i === 2 ? 1.53 : 0.93;
    const placeAjar = (g) => {
      g.translate(-0.49, 0, 0);
      g.rotateY(ajarAng);
      g.translate(cx + 1.00, 0, widthZ + 0.04);
      return g;
    };
    const rKick = roundedBox(THREE, 0.94, 0.64, 0.05, 0.008);
    rKick.translate(0, deckY + 0.32, 0);
    addStatic(groupRuin, placeAjar(rKick), 'steelFrame', { hasUV2: false, stateMask: 2 });
    const rStileInner = roundedBox(THREE, 0.06, 1.94, 0.07, 0.008);
    rStileInner.translate(-0.46, deckY + 0.97, 0);
    addStatic(groupRuin, placeAjar(rStileInner), 'steelFrame', { hasUV2: false, stateMask: 2 });
    const rTopRail = roundedBox(THREE, 0.96, 0.07, 0.07, 0.008);
    rTopRail.translate(0, deckY + 1.91, 0);
    addStatic(groupRuin, placeAjar(rTopRail), 'steelFrame', { hasUV2: false, stateMask: 2 });
    const rMidRail = roundedBox(THREE, 0.96, 0.07, 0.07, 0.008);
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
    if (i !== 2) {
    pushShard(cx - 0.99, yMid, cx - 0.56, yMid, cx - 0.99, yMid - 0.44);
    pushShard(cx - 0.99, yBot, cx - 0.60, yBot, cx - 0.99, yBot + 0.36);
    pushShard(cx - 0.06, yBot, cx - 0.40, yBot, cx - 0.06, yBot + 0.28);
    pushShard(cx - 0.99, yTop, cx - 0.48, yTop, cx - 0.99, yMid + 0.14);
    pushShard(cx + 0.99, yTop, cx + 0.52, yTop, cx + 0.99, yMid + 0.18);
    } else {
      pushShard(cx-0.98,yTop,cx-0.63,yTop,cx-0.95,yTop-0.36);
    }
    if (i===0) pushShard(cx-0.96,yBot,cx-0.06,yBot,cx-0.92,yMid);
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
  // Service entrance, hardware and the exhaust louvre.
  function servicePart(x,y,z,w,h,d,key='steelFrame',angle=0){
    const g=roundedBox(THREE,w,h,d,Math.min(.005,w*.2,h*.2,d*.2));
    g.rotateZ(angle);g.translate(lengthX-x,y,z);
    applyWorldBoxUV1(g,.5);
    addStatic(groupBoth,g,key,{hasUV2:false});
  }
  for(const side of [-1,1]){
    servicePart(.155,1.39,1.4+side*.65,.062,2.18,.062);
    servicePart(.112,3.65,1.45+side*.344,.065,.72,.035);
    servicePart(.112,3.65+side*.34,1.45,.065,.04,.67);
  }
  servicePart(.155,2.46,1.4,.062,.065,1.36);
  servicePart(.152,1.33,1.9,.035,.21,.064,'steelChrome');
  servicePart(.196,1.37,1.9,.08,.027,.027,'steelChrome');
  servicePart(.23,1.37,1.83,.03,.03,.16,'steelChrome');
  servicePart(.151,.425,1.4,.024,.19,1.19,'steelChrome');
  for(const y of [.58,1.4,2.21])servicePart(.19,y,.79,.024,.12,.025,'steelChrome');
  servicePart(.10,3.65,1.45,.016,.64,.65,'doorDark');
  for(let j=0;j<10;j++)servicePart(.146,3.36+j*.064,1.45,.084,.014,.65,'steelFrame',.55);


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
    const wf = roundedBox(THREE, 0.12, 2.64, 0.08, 0.010);
    wf.translate(0.11, deckY + 1.32, 10.0 + dz);
    addStatic(groupBoth, wf, 'steelFrame', { hasUV2: false });
  }
  for (const dy of [0.95, 2.02, 2.62]) {
    const wt = roundedBox(THREE, 0.12, 0.08, 2.72, 0.010);
    wt.translate(0.11, deckY + dy, 10.0);
    addStatic(groupBoth, wt, 'steelFrame', { hasUV2: false });
  }
  for (const side of [-0.18, 0.18]) {
    const hdl = roundedCylinder(THREE, 0.014, 0.014, 0.38, 6);
    hdl.translate(0.18, deckY + 1.12, 10.0 + side);
    addStatic(groupBoth, hdl, 'steelChrome', { hasUV2: false });
  }
  // West tiled dado cap cornice (y = 3.00m) + classic Pripyat Lazurny round wall clock housing above entrance (Cam C anchor!)
  addBox(groupBoth, 'west_dado_cap', 0.14, 0.11, widthZ - 0.6, [0.06, 3.04, widthZ * 0.5], 'columnConcrete', 0.35);
  addClock(THREE,(g,key,stateMask)=>addStatic(stateMask===3?groupBoth:stateMask===1?groupInUse:groupRuin,
    g,key,{stateMask,glass:key==='clockGlass',castShadow:key!=='clockGlass'}));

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
    const uv=geo.attributes.uv;
    const repeats=Math.round(Math.max(w,d)/.48);
    for(let i=0;i<uv.count;i++){
      const u=uv.getX(i),v=uv.getY(i);
      uv.setXY(i,(w>d?u:v)*repeats,w>d?v:u);
    }
    addStatic(groupBoth, geo, 'gutterGrate', { hasUV2: false, castShadow: false });
  };
  addCopingStrip((pxMin + pxMax) * 0.5, pzMin - inset - gutterW * 0.5, pxMax - pxMin + 2*(inset+gutterW), gutterW);
  addCopingStrip((pxMin + pxMax) * 0.5, pzMax + inset + gutterW * 0.5, pxMax - pxMin + 2*(inset+gutterW), gutterW);
  addCopingStrip(pxMin - inset - gutterW * 0.5, (pzMin + pzMax) * 0.5, gutterW, pzMax - pzMin + 2*inset);
  addCopingStrip(pxMax + inset + gutterW * 0.5, (pzMin + pzMax) * 0.5, gutterW, pzMax - pzMin + 2*inset);

  // Subtle bullnose beveled turquoise ceramic pool coping lip (INTERVENE.md #22: small-radius chamfer catches water glint!)
  const addCurb = (cx, cz, w, d) => {
    const g = roundedBox(THREE, w, 0.026, d, 0.010);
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

  // Stainless slotted covers. Deposits fill the lower throat first,
  // then bridge adjacent slots as plaster washes off the skylight ribs.
  for (const [x,z] of [[28,10],[8.5,10]]) {
    const y=poolFloorY(x);
    const rand=mulberry32(Math.round(400*x));
    const part=(g,dx,h,dz,key='steelChrome',ruin=false)=>{
      g.translate(x+dx,y+h,z+dz);
      addStatic(ruin?groupRuin:groupBoth,g,key,{stateMask:ruin?2:3});
    };
    part(roundedBox(THREE,0.61,0.004,0.61),0,0.002,0,'rubberTread');
    for(const sign of [-1,1]){
      part(roundedBox(THREE,0.62,0.023,0.038,0.002),0,0.0115,sign*0.291);
      part(roundedBox(THREE,0.038,0.023,0.544,0.002),sign*0.291,0.0115,0);
      part(roundedBox(THREE,0.544,0.008,0.016),0,0.009,sign*0.106,'steelFrame');
      for(const end of [-1,1]){
        part(roundedCylinder(THREE,0.009,0.011,0.003,12),sign*0.29,0.024,end*0.29);
        part(roundedCylinder(THREE,0.004,0.004,0.001,6),sign*0.29,0.0256,end*0.29,'steelFrame');
      }
    }
    for(let i=-8;i<=8;i++){
      part(roundedBox(THREE,0.015,0.012,0.544,0.0015),i*0.032,0.017,0);
    }
    if(SPEC.variant==='B'){
      part(roundedBox(THREE,0.544,0.009,0.544),0,0.009,0,'drainSilt',true);
      for(let k=0;k<94;k++){
        const dx=rand()*0.48-0.24,dz=rand()*0.48-0.24;
        const lump=wornChip(THREE,1,k);
        lump.scale(0.018+rand()*0.041,0.005+rand()*0.018,0.012+rand()*0.034);
        lump.rotateY(rand()*Math.PI);
        part(lump,dx,0.013,dz,k%6?'drainSilt':'plasterFlake',true);
      }
    }
  }

  // Light-tight concrete foundation shell enclosing pool basin underside & perimeter (zero shadow leaks!)
  const fSkirtN = roundedBox(THREE, lengthX + 1.0, 5.2, 0.35);
  fSkirtN.translate(lengthX * 0.5, -2.35, -0.25);
  addStatic(groupBoth, fSkirtN, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fSkirtS = roundedBox(THREE, lengthX + 1.0, 5.2, 0.35);
  fSkirtS.translate(lengthX * 0.5, -2.35, widthZ + 0.25);
  addStatic(groupBoth, fSkirtS, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fSkirtW = roundedBox(THREE, 0.35, 5.2, widthZ + 1.0);
  fSkirtW.translate(-0.25, -2.35, widthZ * 0.5);
  addStatic(groupBoth, fSkirtW, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fSkirtE = roundedBox(THREE, 0.35, 5.2, widthZ + 1.0);
  fSkirtE.translate(lengthX + 0.25, -2.35, widthZ * 0.5);
  addStatic(groupBoth, fSkirtE, 'exteriorConcrete', { hasUV2: false, receiveShadow: false });
  const fFloor = roundedBox(THREE, lengthX + 1.0, 0.35, widthZ + 1.0);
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
    const plate = roundedBox(THREE, 0.18, 0.03, 0.18, 0.006);
    plate.translate(bx, deckY + .355, bz);
    addStatic(groupBoth, plate, 'steelFrame', { hasUV2: false });
    const bolt = roundedCylinder(THREE, 0.022, 0.022, 0.06, 6);
    bolt.translate(bx, deckY + .38, bz);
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
    // Bearing beneath each new crossbeam at the east end of the pool.
    const pierH=p.height-deckY-platH;
    addBox(groupBoth,`tower_pier_${idx}`,.48,pierH,.48,
      [32.74,deckY+pierH/2,p.zCenter+.59],'towerConcrete',.88);
    addBox(groupBoth,`tower_cap_${idx}`,1.32,.24,.88,
      [32.74,p.height-platH-.12,p.zCenter+.46],'towerConcrete',.65);
    // Dark chamfered underside fascia strip & beveled anti-slip tread mat
    const matGeo = roundedBox(THREE, platLen - 0.10, 0.022, p.width, 0.006);
    matGeo.translate(platCx, p.height + 0.011, p.zCenter);
    addStatic(groupBoth, matGeo, 'rubberTread', { hasUV2: false });

    // 1.0m Tubular Steel Safety Railings along rear & sides (front diving lip stays open)
    const rH = SPEC.divingTower.railingHeight;
    const railLen = platLen - 0.90;
    const railCx = platX1 - railLen * 0.5;
    for (const sgn of [-1, 1]) {
      const rz = p.zCenter + sgn * (platW * 0.5 - 0.05);
      for (const ry of [p.height + rH, p.height + rH * 0.52]) {
        const rail = roundedCylinder(THREE, 0.020, 0.020, railLen, 8);
        rail.rotateZ(Math.PI * 0.5);
        rail.translate(railCx, ry, rz);
        addStatic(groupBoth, rail, 'steelChrome', { hasUV2: false });
      }
      for (let k = 0; k < 3; k++) {
        const sx = platX1 - 0.12 - k * (railLen-.12)/2;
        const st = roundedCylinder(THREE, 0.018, 0.018, rH, 6);
        st.translate(sx, p.height + rH * 0.5, rz);
        addStatic(groupBoth, st, 'steelChrome', { hasUV2: false });
      }
    }

    // Rear landing bridge tying access ladder cleanly onto platform at p.height!
    const ladX = ladderX-.036;
    const bridgeW = ladX - sp.x;
    const bridgeD = exitZ - p.zCenter + platW*.5;
    addBox(
      groupBoth, `tower_landing_${idx}`, bridgeW, 0.09, bridgeD,
      [0.5 * (ladX + sp.x), p.height - 0.045, exitZ - bridgeD*.5],
      'steelFrame', 0.3
    );
    // Close the two exposed ends of the bridge and the inside edge.
    const edges=[
      [platX1-.12,p.zCenter-platW*.5+.05,ladX-.08,p.zCenter-platW*.5+.05],
      [sp.x+.06,exitZ-.05,ladX-.08,exitZ-.05],
      [sp.x+.06,p.zCenter+platW*.5-.05,sp.x+.06,exitZ-.05],
      [ladX-.08,p.zCenter-platW*.5+.05,ladX-.08,p.zCenter-.2]
    ];
    for(const [x,z,xx,zz] of edges){
      const len=Math.hypot(xx-x,zz-z);
      for(const h of [.52,1]){
        const tube=roundedCylinder(THREE,.02,.02,len,8);
        if(xx===x)tube.rotateX(Math.PI/2);else tube.rotateZ(Math.PI/2);
        tube.translate((x+xx)/2,p.height+h,(z+zz)/2);
        addStatic(groupBoth,tube,'steelChrome',{hasUV2:false});
      }
      const spans=Math.ceil(len/1.45);
      for(let i=0;i<=spans;i++){
        const post=roundedCylinder(THREE,.02,.02,1,8);
        post.translate(x+(xx-x)*i/spans,p.height+.5,z+(zz-z)*i/spans);
        addStatic(groupBoth,post,'steelChrome',{hasUV2:false});
      }
    }
    // Guard the exposed outside edge and close off the drained tower.
    const postX=ladX-.08;
    for(let i=0;i<=6;i++){
      const post=roundedCylinder(THREE,.02,.02,rH,8);
      post.translate(postX,p.height+.5,p.zCenter-.2+(turnZ+.25-p.zCenter)*i/6);
      addStatic(groupBoth,post,'steelChrome',{hasUV2:false});
    }
    for(const h of [.52,1]){
      const guard=roundedCylinder(THREE,.02,.02,turnZ+.25-p.zCenter,8);
      guard.rotateX(Math.PI/2);
      guard.translate(postX,p.height+h,(turnZ-.15+p.zCenter)/2);
      addStatic(groupBoth,guard,'steelChrome',{hasUV2:false});
      const gate=roundedCylinder(THREE,.027,.027,platW-.08,8);
      gate.rotateX(Math.PI/2);
      gate.translate(platX0+.9,p.height+h,p.zCenter);
      addStatic(groupRuin,gate,'lifeguardRed',{hasUV2:false,stateMask:2});
    }
  });

  addAccess(THREE,(g,key)=>addStatic(groupBoth,g,key,{hasUV2:false}),divingSpineSample);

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
      const canopy = roundedCylinder(THREE, 0.16, 0.20, 0.14, 14);
      canopy.translate(lx, ribSoffitY, lz);
      addStatic(groupBoth, canopy, 'brassMetal', { hasUV2: false });

      // Central suspension rod running cleanly from canopy down to chandelier crown
      const rodH = ribSoffitY - ly - 0.28;
      const rod = roundedCylinder(THREE, 0.016, 0.016, rodH, 6);
      rod.translate(lx, ly + 0.28 + rodH * 0.5, lz);
      addStatic(groupBoth, rod, 'brassMetal', { hasUV2: false });

      // 3 fine converging guy-wires echoing concept v4 chandeliers
      for (let w = 0; w < 3; w++) {
        const a = (w / 3) * Math.PI * 2 + 0.3;
        const pTop = new THREE.Vector3(lx + 0.12 * Math.cos(a), ribSoffitY - 0.04, lz + 0.12 * Math.sin(a));
        const pBot = new THREE.Vector3(lx + 0.48 * Math.cos(a), ly + 0.14, lz + 0.48 * Math.sin(a));
        const dir = new THREE.Vector3().subVectors(pBot, pTop);
        const len = dir.length();
        const wire = roundedCylinder(THREE, 0.0055, 0.0055, len, 4);
        wire.translate(0, len * 0.5, 0);
        wire.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
        wire.translate(pTop.x, pTop.y, pTop.z);
        addStatic(groupBoth, wire, 'brassMetal', { hasUV2: false, castShadow: false });
      }

      // Sculptural central opalescent Sputnik globe (Ø0.56m)
      const coreGeo = new THREE.SphereGeometry(0.28, 32, 20);
      coreGeo.translate(lx, ly, lz);
      addStatic(groupBoth, coreGeo, 'lampGlobe', { hasUV2: false, castShadow: false });

      // Equatorial brass ring + bottom finial spire
      const collar = new THREE.TorusGeometry(0.30, 0.020, 12, 48);
      collar.rotateX(Math.PI * 0.5);
      collar.translate(lx, ly, lz);
      addStatic(groupBoth, collar, 'brassMetal', { hasUV2: false });

      const finial = roundedCylinder(THREE,.002,.032,.24,20);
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
        const arm = roundedCylinder(THREE, 0.010, 0.010, armLen, 5);
        arm.translate(0, armLen * 0.5, 0);
        arm.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx, dy, dz)));
        arm.translate(lx, ly, lz);
        addStatic(groupBoth, arm, 'brassMetal', { hasUV2: false, castShadow: false });

        const orb = new THREE.SphereGeometry(0.088, 20, 12);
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
    const plateInUse = roundedBox(THREE, 0.014, 0.30, 0.32, 0.003);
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
      const bolt = roundedCylinder(THREE, 0.007, 0.007, 0.018, 6);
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
          bevelSize:.002, bevelSegments:3, steps:1, curveSegments:1,
        });
        plateRuin.rotateY(-Math.PI*.5);
        plateRuin.translate(.0045,0,0);
        numGeoRuin = new THREE.ShapeGeometry(shape);
        const pp = numGeoRuin.attributes.position, uu = numGeoRuin.attributes.uv;
        for(let k=0;k<pp.count;k++) uu.setXY(k,(pp.getX(k)+pW*.5)/pW,(pp.getY(k)+pH*.5)/pH);
        numGeoRuin.rotateY(-Math.PI*.5);
      } else {
        plateRuin = roundedBox(THREE,.013,pH,pW,.003);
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
        bevelThickness:.001,bevelSize:.001,bevelSegments:3,steps:1,curveSegments:1});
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
    const grip = roundedCylinder(THREE, 0.015, 0.015, 0.48, 6);
    grip.rotateX(Math.PI * 0.5);
    grip.translate(bx + 0.34, deckY + 0.34, bz);
    addStatic(groupBoth, grip, 'steelChrome', { hasUV2: false });
  }

  // 4 Stainless Steel Pool Ladders (anchored cleanly in deck sockets)
  for (const [lx, lz, inZ] of SPEC.pool.ladders) {
    for (const dx of [-0.26, 0.26]) {
      // Single bent stainless tube. Each station shares its vertex ring
      // with the next span, including both tangent points of each bend.
      const stations = [[0,-0.44,0]];
      for(let k=0;k<=32;k++){
        const t=k*Math.PI/32;
        stations.push([0.65+0.28*Math.sin(t),-0.16-0.28*Math.cos(t),t]);
      }
      for(let k=0;k<=10;k++){
        const t=k*Math.PI/20;
        stations.push([-1.48-0.095*Math.sin(t),0.025+0.095*Math.cos(t),Math.PI+t]);
      }
      stations.push([-1.575,-0.002,1.5*Math.PI]);
      const rail = new THREE.CylinderGeometry(1,1,1,16,stations.length-1,true);
      const {position,normal}=rail.attributes;
      stations.forEach(([y,z,t],j)=>{
        for(let k=0;k<=16;k++){
          const id=(stations.length-1-j)*17+k;
          const nx=normal.getX(id), nz=normal.getZ(id);
          const ny=-inZ*nz*Math.sin(t), wz=nz*Math.cos(t);
          normal.setXYZ(id,nx,ny,wz);
          position.setXYZ(id,lx+dx+0.024*nx,deckY+y+0.024*ny,lz+inZ*z+0.024*wz);
        }
      });
      addStatic(groupBoth,rail,'steelChrome');
      const bumper = roundedCylinder(THREE,0.042,0.042,0.027,16);
      bumper.rotateX(Math.PI/2);
      bumper.translate(lx+dx,deckY-1.575,lz+inZ*0.0135);
      addStatic(groupBoth,bumper,'rubberTread');
      const sock = roundedCylinder(THREE, 0.055, 0.06, 0.025, 16);
      sock.translate(lx + dx, deckY + 0.012, lz - inZ * 0.44);
      addStatic(groupBoth, sock, 'steelFrame', { hasUV2: false, castShadow: false });
    }
    for (let step = 0; step < 4; step++) {
      const tread = roundedBox(THREE, 0.52, 0.025, 0.085, 0.007);
      tread.translate(lx, deckY - 0.30 - step * 0.32, lz + inZ * 0.14);
      addStatic(groupBoth, tread, 'steelChrome', { hasUV2: false });
    }
  }

  const buoy=roundedCylinder(THREE,.054,.054,.15,8);
  buoy.rotateZ(Math.PI*.5);
  const updateLanes=buildLanes(THREE,groupBoth,mats,buoy);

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
  for(const dx of [-.272,.272])for(const dz of [-.245,.245]){
    for(const y of [.007,1.813]){
      const pad=roundedCylinder(THREE,.044,.046,.014);
      pad.translate(lgX+dx,deckY+y,lgZ+dz);
      addStatic(groupBoth,pad,'steelFrame',{hasUV2:false});
    }
    const leg = roundedCylinder(THREE, 0.020, 0.020, 1.82, 6);
    leg.translate(lgX + dx, deckY + 0.91, lgZ + dz);
    addStatic(groupBoth, leg, 'steelChrome', { hasUV2: false });
  }
  for(let k=1;k<=5;k++){
    const rung=roundedCylinder(THREE,.016,.016,.544);
    rung.rotateZ(Math.PI/2);
    rung.translate(lgX,deckY+.3*k,lgZ-.245);
    addStatic(groupBoth,rung,'steelChrome',{hasUV2:false});
  }
  for(const dx of [-.272,.272]){
    const bracket=roundedBox(THREE,.049,.49,.023,.005);
    bracket.translate(lgX+dx,deckY+2.095,lgZ+.335);
    addStatic(groupBoth,bracket,'steelFrame',{hasUV2:false});
  }
  addBox(groupBoth, 'lg_seat', 0.68, 0.06, 0.62, [lgX, deckY + 1.85, lgZ], 'lifeguardRed', 0.22);
  addBox(groupBoth, 'lg_back', 0.68, 0.54, 0.06, [lgX, deckY + 2.15, lgZ + 0.30], 'lifeguardRed', 0.22);

  // 1986 IN-USE ONLY: Lived-in Soviet poolside storytelling props from Concept v4 (red equipment basket & folded towels on South walkway!)
  const basketBase = roundedCylinder(THREE, 0.26, 0.21, 0.34, 12);
  basketBase.translate(21.4, deckY + 0.17, 18.10);
  addStatic(groupInUse, basketBase, 'lifeguardRed', { hasUV2: false, stateMask: 1 });
  // Stack of neatly folded beveled white & turquoise cotton pool towels on South solid-bay bench (x=20.7, z=19.25)
  for (let t = 0; t < 3; t++) {
    const tw = roundedBox(THREE, 0.42 - t * 0.02, 0.055, 0.32, 0.014);
    tw.rotateY(t * 0.08 - 0.05);
    tw.translate(20.95, deckY + 0.51 + t * 0.056, 19.24);
    addStatic(groupInUse, tw, t === 1 ? 'startingBlockTop' : 'laneFloatWhite', { hasUV2: false, stateMask: 1 });
  }

  // =========================================================================
  // 13. RUIN CAUSAL DEBRIS ONLY (Glass shard fans below broken windows +
  //     fallen paint/tile flakes directly below damp leak zones — ZERO VINES!)
  // =========================================================================
  // Litter caught against obstacles. A print sheet curls along a fold,
  // thin aluminium buckles between rolled rims and tile breaks across
  // a brittle edge. Sample the actual slab elevation after placement.
  const deckObstacles=[];
  const trashRand = mulberry32(41109);
  const scatter = (cx,cz,count,kind,rx,rz) => {
    for(let j=0;j<count;j++){
      const rot=trashRand()*Math.PI*2;
      const x=cx+(trashRand()-0.5)*rx,z=cz+(trashRand()-0.5)*rz;
      const {xMin,xMax,zMin,zMax}=SPEC.pool;
      const y=z>zMin && z<zMax && x>xMin && x<xMax ? poolFloorY(x):deckY;
      const place=(g,key)=>{
        g.rotateY(rot); g.translate(x,y+0.001,z);
        addStatic(groupRuin,g,key,{hasUV2:false,stateMask:2});
      };
      if(kind==='paper'){
        const w=0.11+trashRand()*0.18;
        const sheet=new THREE.PlaneGeometry(w,w*0.71,9,6);
        sheet.rotateX(-Math.PI/2);
        const a=sheet.attributes.position,fold=trashRand()*0.66+0.16;
        for(let k=0;k<a.count;k++){
          const u=k%10/9,v=Math.floor(k/10)/6;
          const edge=u===0||u===1||v===0||v===1;
          const lift=Math.pow(Math.max(0,u+v-1.48),2)*0.14;
          a.setY(k,lift+0.012*Math.max(0,1-6*Math.abs(u-fold+v*0.15))+trashRand()*0.003);
          if(edge)a.setX(k,a.getX(k)+(trashRand()-0.5)*0.018);
        }
        const page=(j+Math.floor(cx))%4;
        const uv=sheet.attributes.uv;
        for(let k=0;k<uv.count;k++){
          uv.setXY(k,(page%2+0.02+0.96*uv.getX(k))*0.5,
            (1-Math.floor(page/2)+0.02+0.96*uv.getY(k))*0.5);
        }
        sheet.computeVertexNormals();
        deckObstacles.push([x,z,w*0.61]);
        place(sheet,'oldPaper');
      } else if(kind==='can'){
        const body=roundedCylinder(THREE,0.032,0.032,0.122,20,6);
        const a=body.attributes.position;
        const dent=0.3+0.45*trashRand();
        for(let k=0;k<a.count;k++){
          const squeeze=Math.max(0,1-Math.abs(a.getY(k)+0.008)*21);
          a.setX(k,a.getX(k)*(1-dent*squeeze));
        }
        body.computeVertexNormals();
        body.rotateZ(Math.PI/2);body.translate(0,0.034,0);
        deckObstacles.push([x,z,0.075]);
        place(body,'steelChrome');
        for(const side of [-1,1]){
          const lip=new THREE.TorusGeometry(0.032,0.0018,8,24);
          lip.rotateY(Math.PI/2);lip.translate(side*0.061,0.034,0);
          place(lip,'steelChrome');
        }
      } else {
        const r=0.012+0.086*Math.pow(trashRand(),2);
        const sides=3+Math.floor(trashRand()*4);
        const outline=new THREE.Shape();
        for(let k=0;k<sides;k++){
          const a=k*2*Math.PI/sides;
          const x=r*Math.cos(a),y=r*Math.sin(a);
          if(k)outline.lineTo(x,y);else outline.moveTo(x,y);
        }
        outline.closePath();
        const chunk=new THREE.ExtrudeGeometry(outline,{depth:.01,bevelThickness:.001,
          bevelSize:.0009,bevelSegments:3,steps:1});
        chunk.translate(0,0,-.005);chunk.rotateX(-Math.PI/2);
        chunk.scale(1,1,0.34+trashRand()*0.45);
        chunk.translate(0,0.006,0);
        place(chunk,'plasterFlake');
      }
    }
  };
  // Window litter, abandoned changing-room papers and discarded drinks.
  for(const [x,z,n] of [[9.7,1.15,6],[15,19.1,3],[15,22.7,9],[12.3,26.5,2],[8,5.1,4]]){
    scatter(x,z,n,'paper',1.52,1.11);
    scatter(x+0.35,z+0.21,1,'can',0.46,0.32);
  }
  // Brittle chips near damp plaster and the two skylight drip zones.
  for(const [x,z,n] of [[13,0.72,19],[15,19.44,13],[12.2,26.5,6]]){
    scatter(x,z,n,'tile',1.26,0.74);
  }
  if(SPEC.variant==='B') for(const leak of leaks){
    scatter(leak.x-leak.rx*0.56,leak.z+leak.rz*0.67,16,'tile',1.26,0.74);
    scatter(leak.x+0.22,leak.z-0.1,5,'tile',0.72,0.48);
  }
  const rndDebris = mulberry32(4171986);
  const shardProto = paneShard(THREE);
  const deckHeight=()=>deckY;
  const blocked=(x,z,r)=>deckObstacles.some(([ox,oz,or])=>Math.hypot(ox-x,oz-z)<or+r);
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
      if(!blocked(sx,sz,0.055*sc)) shardMats.push(settle(THREE,shardProto,m,deckHeight));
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
  const flakeProto = wornChip(THREE,.036);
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
        flakeMats.push(settle(THREE,flakeProto,m,deckHeight));
      }
    }
  }
  // Detached mosaic tiles & spalled concrete chunks settled inside drained pool basin (walls, coves & deep low end!)
  for (let k = 0; k < 146; k++) {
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
    flakeMats.push(settle(THREE,flakeProto,m,poolFloorY));
  }
  const flakesInst = new THREE.InstancedMesh(flakeProto, mats.plasterFlake, flakeMats.length);
  flakeMats.forEach((m, i) => flakesInst.setMatrixAt(i, m));
  flakesInst.instanceMatrix.needsUpdate = true;
  flakesInst.castShadow = false;
  flakesInst.receiveShadow = true;
  flakesInst.userData.bake = { matKey: 'plasterFlake', hasUV2: false, stateMask: 2, noBake: true };
  groupRuin.add(flakesInst);

  const fallenLeafProto = birchLamina(THREE);
  const fallenLeafMats = [];
  // North deck windblown drifts below the 6 broken North windows
  for (let i = 0; i < centersX.length; i++) {
    const cx = centersX[i];
    for (let k = 0; k < 17; k++) {
      const dist = 0.25 + Math.pow(rndDebris(), 1.25) * 3.35;
      const spread = (rndDebris()-0.5)*(0.48+dist*0.41) + dist*0.34;
      const lx = Math.max(0.4, Math.min(35.6, cx + spread));
      const lz = Math.min(pzMin - 0.18, 0.25 + dist);
      const sc = 0.67 + rndDebris() * 0.60;
      const m = new THREE.Matrix4()
        .makeTranslation(lx, deckY + 0.012 + rndDebris() * 0.015, lz)
        .multiply(new THREE.Matrix4().makeRotationY(rndDebris() * Math.PI * 2))
        .multiply(new THREE.Matrix4().makeRotationX((rndDebris() - 0.5) * 0.45))
        .multiply(new THREE.Matrix4().makeScale(sc, sc, sc));
      if(!blocked(lx,lz,0.066*sc)) fallenLeafMats.push(settle(THREE,fallenLeafProto,m,deckHeight));
    }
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
      // Art-directed canopy breaks along the hero composition. They remain
      // fixed in world space under time-lapse lighting and in CUDA.
      if (stateMask===2 && SPEC.variant==='B') {
        const along=centerPt[0]+safeZ*0.27673;
        const above=centerPt[1]+safeZ*0.71069-4.55;
        const edge=Math.min(Math.abs(along-9.65),Math.abs(along-15.55),
          Math.abs(along-20.95),Math.abs(along-31.35));
        if(Math.hypot(edge,above)<1.46+width*0.40) return;
      }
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
    if(standCfg.south) trunkGeo.rotateY(Math.PI).translate(36,0,28.3);
    trunkGeo.setIndex(trunkIdx);
    addStatic(parent, trunkGeo, 'birchBark', { hasUV2: false, stateMask, castShadow: true, receiveShadow: true });

    const leafGeo = new THREE.BufferGeometry();
    leafGeo.setAttribute('position', new THREE.Float32BufferAttribute(leafPos, 3));
    leafGeo.setAttribute('normal', new THREE.Float32BufferAttribute(leafNorm, 3));
    leafGeo.setAttribute('uv', new THREE.Float32BufferAttribute(leafUv, 2));
    leafGeo.setAttribute('color', new THREE.Float32BufferAttribute(leafCol, 3));
    if(standCfg.south) leafGeo.rotateY(Math.PI).translate(36,0,28.3);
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
  // Rear yard beyond the three changing-room windows. Rotate the
  // terrain with the stand so trunk bases still meet the soil.
  const yard=extGround.clone().rotateY(Math.PI).translate(36,0,28.3);
  addStatic(groupBoth,yard,'exteriorGround',{hasUV2:false,castShadow:false});
  for(const [parent,mask] of [[groupInUse,1],[groupRuin,2]]){
    const trees=[], shrubs=[];
    const rand=mulberry32(62311);
    for(let i=0;i<13;i++){
      const x=1+3.1*i+rand(), z=-4-rand()*5;
      trees.push([x,z,(5+rand()*5)*(mask===1?.58:1),.13,.63,1]);
      shrubs.push([x,z+1.4,2.5,mask===1?1.5:3.4,6]);
      trees.push([x+1.4,z-9,13+rand()*4,.18,.78,1]);
    }
    buildBirchStand(parent,mask,{south:true,maxZ:-1.9,trees,shrubs},91852);
  }

  // =========================================================================
  // 15. PACK ALL LIGHTMAP UV2 CHARTS & FINALIZE DEFERRED GEOMETRIES
  // =========================================================================
  const atlasInfo = packer.pack();

  for (const item of pendingUV2) {
    applyChartUV2(item.geo, item.chart, item.mapFn);
  }
  for (const bs of boxSpecs) {
    const geo = makeUnwrappedBoxGeo(THREE, bs.w, bs.h, bs.d, bs.chart,bs.matKey,bs.opts.geometryScale);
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
    updateLanes,
    stateGroups: { both: groupBoth, inuse: groupInUse, ruin: groupRuin },
    foliageMeshes,
    atlasInfo,
    deckCharts: ['west','east','north','south'].map(side=>{
      const c=packer.charts.find(chart=>chart.name==='deck_'+side);
      return new THREE.Vector4(c.u0,c.v0,c.uw,c.vh);
    }),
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
      const key = `${obj.material.userData.room || "hall"}|${b.matKey}|${b.hasUV2 ? 1 : 0}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${b.glass ? 1 : 0}`;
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
