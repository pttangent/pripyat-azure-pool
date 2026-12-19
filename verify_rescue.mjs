import assert from 'node:assert/strict';
import * as THREE from 'three';
import {buildRescueRing} from './src/rescue.js';
import {AtlasPacker, applyChartUV2} from './src/spec.js';

for (const x of [12.6,23.4]) {
  const meshes=[], pending=[], atlas=new AtlasPacker(1024,3);
  buildRescueRing(THREE,x,(geo,key,lightmapped)=>meshes.push({geo,key,lightmapped}),atlas,pending);
  atlas.pack();
  for(const {geo,chart,mapFn} of pending) applyChartUV2(geo,chart,mapFn);
  const shell=meshes.filter(m=>m.lightmapped);
  assert.deepEqual(shell.map(m=>m.key),['ringShell','ringBand']);
  const edges=new Map();
  for(const {geo} of shell) {
    const {position:p,uv2}=geo.attributes;
    const point=i=>[p.getX(i),p.getY(i),p.getZ(i)].map(v=>Math.round(v*1e5)).join(',');
    const idx=geo.index.array;
    for(let t=0;t<idx.length;t+=3) {
      for(let k=0;k<3;k++) {
        const a=idx[t+k], b=idx[t+(k+1)%3];
        const edge=[point(a),point(b)].sort().join(':');
        edges.set(edge,(edges.get(edge)||0)+1);
        assert(p.getZ(a)>0.44,'Ring penetrates column');
        assert(uv2.getX(a)>0 && uv2.getX(a)<1 && uv2.getY(a)>0 && uv2.getY(a)<1);
      }
    }
  }
  for(const count of edges.values()) assert.equal(count,2,'Gap or duplicate face');
  // Lift 100 mm, then pull forward 200 mm. Check actual steel vertices
  // against the analytic torus, including the retaining lips.
  let clearance=Infinity;
  for(const {geo,key} of meshes) {
    if(!key.startsWith('steel')) continue;
    const p=geo.attributes.position;
    for(let i=0;i<p.count;i++) for(let step=0;step<=300;step++){
      const dy=p.getY(i)-1.82-Math.min(100,step)/1000;
      const dz=p.getZ(i)-0.525-Math.max(0,step-100)/1000;
      const d=Math.hypot(Math.hypot(p.getX(i)-x,dy)-0.30,dz)-0.075;
      clearance=Math.min(clearance,d);
    }
  }
  console.log({x,edges:edges.size,minClearanceMillimetres:clearance*1000});
  assert(clearance>=-0.001,'Bracket penetrates foam by over 1 mm');
}
