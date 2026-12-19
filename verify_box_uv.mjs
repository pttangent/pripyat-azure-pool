import assert from 'node:assert/strict';
import * as THREE from 'three';
import {buildArchitecture} from './src/architecture.js';
const dummy=new THREE.MeshStandardMaterial();
const arch=buildArchitecture(THREE,new Proxy({},{get:()=>dummy}));
const owners=new Map();
let shafts=0,boxes=0,large=0,coreArea=0,faceArea=0;
arch.root.traverse(o=>{
  if(!o.isMesh || o.geometry.type!=='BoxGeometry' || !o.userData.bake?.hasUV2)return;
  const {uv2,position}=o.geometry.attributes;
  if(position.count!==96)return;
  const name=o.parent.name;
  boxes++;
  for(let i=0;i<96;i+=16){
    const u=j=>1024*uv2.getX(i+j), v=j=>1024*uv2.getY(i+j);
    assert(0<=u(0)&&u(3)<=1024 && 0<=v(12)&&v(0)<=1024);
    for(let k=0;k<3;k++)assert(u(k)<u(k+1)&&v(k*4)>v(k*4+4));
    if(name.startsWith('col_N_') && i===16){
      assert(u(6)-u(5)>=6,name+' narrow side has fewer than six planar texels');
      shafts++;
    }
    const inner=(u(6)-u(5))*(v(5)-v(9)),outer=(u(3)-u(0))*(v(0)-v(12));
    const a=j=>new THREE.Vector3().fromBufferAttribute(position,i+j);
    if(name.startsWith('annex_') && a(5).distanceTo(a(6))*a(5).distanceTo(a(9))>2){
      coreArea+=inner;
      faceArea+=outer;
      large++;
      assert(inner/outer>.45,name+' poor texel use');
    }
    for(let x=Math.ceil(u(0)-.5);x<u(3)-.5;x++)for(let y=Math.ceil(v(12)-.5);y<v(0)-.5;y++){
      const pixel=1024*y+x;
      assert(!owners.has(pixel),name+' overlaps '+owners.get(pixel));
      owners.set(pixel,name);
    }
  }
});
console.log({boxes,shafts,large,coreArea,faceArea,coverage:coreArea/faceArea,...arch.atlasInfo});
assert(large>=20 && boxes>=216 && shafts===7);
