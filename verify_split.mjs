import assert from 'node:assert/strict';
import * as THREE from 'three';
import {buildArchitecture} from './src/architecture.js';
import {assignMetalRooms} from './src/season.js';

const mats={};
const root=buildArchitecture(THREE,new Proxy(mats,{get:(m,k)=>m[k]??=new THREE.MeshStandardMaterial()})).root;
const triangle=new THREE.Triangle();
function measure(after){
  const sums=[0,0,0], cut=[new Set(),new Set()];
  root.updateMatrixWorld(true);
  root.traverse(o=>{
    if(!o.isMesh || !['deckTile','wallTile'].includes(o.userData.bake?.matKey))return;
    const g=o.geometry,{position,uv2}=g.attributes;
    g.computeBoundingBox();
    const b=g.boundingBox.clone().applyMatrix4(o.matrixWorld);
    if(b.min.x<11.3||b.max.x>17.3||b.min.z<19.99||!uv2)return;
    for(let i=0;i<(g.index?.count??position.count);i+=3){
      let u=0,v=0;
      for(const [j,p] of [triangle.a,triangle.b,triangle.c].entries()){
        const id=g.index?.getX(i+j)??i+j;
        p.fromBufferAttribute(position,id).applyMatrix4(o.matrixWorld);
        u+=uv2.getX(id);v+=uv2.getY(id);
        if(after && Math.abs(p.z-24)<1e-6 && (b.min.z<21||b.max.z>27)){
          const side=o.material.userData.room==='changing'?0:1;
          cut[side].add([p.x,p.y,uv2.getX(id),uv2.getY(id)].map(x=>x.toFixed(6)).join(','));
        }
      }
      const area=triangle.getArea();
      sums[0]+=area;sums[1]+=area*u/3;sums[2]+=area*v/3;
    }
  });
  if(after){assert(cut[0].size>10);assert.deepEqual(cut[0],cut[1]);console.log('shared seam points',cut[0].size);}
  return sums;
}
const before=measure(false);
assignMetalRooms(THREE,root,mats);
const after=measure(true);
console.log({before,after});
before.forEach((v,i)=>assert(Math.abs(v-after[i])<1e-5));
