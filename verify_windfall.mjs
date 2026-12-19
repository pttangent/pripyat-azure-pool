import assert from 'node:assert/strict';
import * as THREE from 'three';
import {buildArchitecture} from './src/architecture.js';
import {SPEC,poolFloorY} from './src/spec.js';
const dummy=new THREE.MeshStandardMaterial();
const arch=buildArchitecture(THREE,new Proxy({},{get:()=>dummy}));
const mat=new THREE.Matrix4(),v=new THREE.Vector3();
const names=new Set(['glassShard','plasterFlake','fallenLeaf']);
arch.root.updateMatrixWorld(true);
arch.root.traverse(o=>{
  const k=o.userData.bake?.matKey;
  if(!o.isInstancedMesh || !names.has(k))return;
  names.delete(k);
  const p=o.geometry.attributes.position;
  let low=Infinity,high=-Infinity;
  for(let i=0;i<o.count;i++){
    o.getMatrixAt(i,mat);
    let min=Infinity;
    for(let j=0;j<p.count;j++){
      v.fromBufferAttribute(p,j).applyMatrix4(mat).applyMatrix4(o.matrixWorld);
      const y=v.y<0 ? poolFloorY(v.x) : SPEC.hall.deckY;
      min=Math.min(min,v.y-y);
    }
    assert(min>0 && min<0.0004,k+' '+i+' gap '+min);
    low=Math.min(low,min);
    high=Math.max(high,min);
  }
  console.log(k,o.count,low,high);
});
assert.equal(names.size,0);
console.log(arch.stats);
