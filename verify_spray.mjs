import * as T from 'three';
import assert from 'node:assert/strict';
import {addShowers,risers,faceY,faceZ,jets} from './src/shower.js';
const meshes=[];
addShowers(T,(g,x,y,z,key)=>{
  const m=new T.Mesh(g,new T.MeshBasicMaterial());
  m.position.set(x,y,z);
  m.updateMatrixWorld();
  m.name=key;
  meshes.push(m);
});
const first=(x,y,z,d)=>new T.Raycaster(new T.Vector3(x,y,z),d,0,.15).intersectObjects(meshes,false)[0];
const up=new T.Vector3(0,1,0);
assert.equal(jets().length,90);
for(const x of risers){
  for(const [u,v] of jets()){
    const hit=first(x+u,faceY-.02,faceZ+v,up);
    assert.equal(hit.object.name,'doorDark');
    assert.ok(Math.abs(hit.distance-.038)<1e-6);
    assert.ok(Math.abs(first(x+u+.0035,faceY-.02,faceZ+v,up).distance-.02)<1e-6);
  }
  const shell=first(x,faceY+.035,faceZ-.15,new T.Vector3(0,0,1));
  assert.ok(shell.distance<.06,shell.distance);
}
console.log('Verified all 270 bores, adjacent face and outer shells');
