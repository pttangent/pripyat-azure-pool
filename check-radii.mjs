import * as T from 'three';
import assert from 'node:assert/strict';
import {roundedBox,roundedCylinder} from './src/rounding.js';
import {buildArchitecture} from './src/architecture.js';
const v=new T.Vector3(),n=new T.Vector3(),q=new T.Vector3();
for(const dims of [[.68,.06,.62],[.012,.012,32.8],[6,.21,1.08],[.544,.008,.016]]){
  const box=roundedBox(T,...dims,.014);
  box.computeBoundingBox();
  assert(box.boundingBox.getSize(v).distanceTo(q.fromArray(dims))<.00001);
  const r=box.userData.edgeRadius;
  const core=new T.Vector3(...dims).multiplyScalar(.5).addScalar(-r);
  const lower=core.clone().negate();
  const {position,normal}=box.attributes;
  for(let i=0;i<position.count;i++){
    v.fromBufferAttribute(position,i);
    q.copy(v).clamp(lower,core);
    n.fromBufferAttribute(normal,i);
    assert(v.sub(q).distanceTo(n.multiplyScalar(r))<.000003);
  }
}
for(const [a,b,h] of [[.54,.56,.12],[.02,.02,1.82],[.032,.032,.122]]){
  const g=roundedCylinder(T,a,b,h);
  g.computeBoundingBox();
  assert(Math.abs(g.boundingBox.max.y-h/2)<.000001);
  assert(Math.abs(g.boundingBox.min.y+h/2)<.000001);
  const {normal,position}=g.attributes;
  for(let i=0;i<position.count;i++){
    n.fromBufferAttribute(normal,i);
    assert(Math.abs(n.length()-1)<.00001);
    assert(n.dot(v.fromBufferAttribute(position,i))>0);
  }
}
const mat=new T.MeshStandardMaterial();
const arch=buildArchitecture(T,new Proxy({},{get:()=>mat}));
let meshes=0,rounded=0;
arch.root.traverse(obj=>{
  if(!obj.isMesh)return;
  meshes++;
  const g=obj.geometry;
  if(g.userData.edgeRadius>0)rounded++;
  if(g.type==='BoxGeometry')assert(g.userData.edgeRadius>0,obj.parent.name);
  for(const attr of Object.values(g.attributes))assert(attr.array.every(Number.isFinite),obj.parent.name);
  if(g.attributes.uv2)assert(g.attributes.uv2.count===g.attributes.position.count);
});
console.log({meshes,rounded,...arch.stats});
