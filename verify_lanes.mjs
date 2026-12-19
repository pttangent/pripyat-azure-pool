import {strand,basinLevel} from './src/lane_ropes.js';
import {SPEC,poolFloorY} from './src/spec.js';
import assert from 'node:assert/strict';
let lengthError=0,wall=Infinity,gap=Infinity,step=0,previous;
for(let f=0;f<=600;f++){
  const t=f/600, lanes=[];
  for(let r=0;r<5;r++){
    const floats=[];
    for(let side=0;side<2;side++){
      const line=strand(r,side,t);
      for(let j=1;j<line.length;j++){
        const b=line[j],a=line[j-1];
        lengthError=Math.max(lengthError,Math.abs(Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z)-Math.abs(b.s-a.s)));
        wall=Math.min(wall,b.z-SPEC.pool.zMin,SPEC.pool.zMax-b.z);
        assert.ok(b.y>=poolFloorY(b.x)+.054-1e-6 && b.y>=basinLevel(t));
        if(f===600)assert.ok(b.y-poolFloorY(b.x)<.056);
        if(j<line.length-1)floats.push(b);
      }
    }
    assert.equal(floats.length,101);
    if(previous)floats.forEach((b,i)=>{
      const a=previous[r][i];
      step=Math.max(step,Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z));
    });
    if(r)for(const a of lanes[r-1])for(const b of floats){
      if(Math.abs(a.x-b.x)<.5)gap=Math.min(gap,Math.hypot(a.x-b.x,a.z-b.z));
    }
    lanes.push(floats);
  }
  previous=lanes;
}
console.log({wall,gap,lengthError,step});
assert.ok(wall>.1 && gap>.19 && lengthError<.001 && step<.1);

// Exact transforms and dye must survive all near/far partitions.
import * as T from 'three';
import {buildLanes,laneDetail} from './src/lane_ropes.js';
import {roundedCylinder} from './src/rounding.js';
const scene=new T.Group(),cam=new T.PerspectiveCamera(56,16/9,.03,100);
const material=new T.MeshStandardMaterial();
const update=buildLanes(T,scene,new Proxy({},{get:()=>material}),
  roundedCylinder(T,.054,.054,.15,8).rotateZ(Math.PI/2));
const originals=[...scene.children];
const detail=laneDetail(T,scene);
function records(list){
  const result=[];
  for(const obj of list){
    for(let i=0;i<obj.count;i++){
      result.push([obj.userData.bake.matKey,...obj.instanceMatrix.array.subarray(i*16,i*16+16),
        ...(obj.instanceColor?.array.subarray(i*3,i*3+3)||[])].join('/'));
    }
  }
  return result.sort();
}
const tris=objects=>objects.reduce((n,m)=>n+m.count*m.geometry.index.count/3,0);
for(const era of [0,.11,.42,.78,1]){
  update(era);
  const expected=records(originals);
  for(const xyz of [[4.8,1.95,3.3],[15,1.1,8],[27,7,12]]){
    cam.position.set(...xyz);
    detail(cam,720,era);
    assert.deepEqual(records(scene.children),expected);
    assert.ok(tris(scene.children)<=tris(originals));
    if(!era)console.log(xyz,tris(originals),tris(scene.children));
  }
}
