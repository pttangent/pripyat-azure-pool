import {roundedCylinder} from './rounding.js';
import {SPEC,poolFloorY} from './spec.js';

export const floatColors={laneFloatRed:0xba3626,laneFloatWhite:0xe2e8e4,laneFloatBlue:0x1a5e8c};
const pool=SPEC.pool;
const ease=(x,a,b)=>{
  const u=Math.max(0,Math.min(1,(x-a)/(b-a)));
  return u*u*(3-2*u);
};
export const basinLevel=t=>-pool.depthEast*ease(t,.15,.9);
const pitch=.24, count=Math.floor((pool.length-.6)/pitch);
const stations=[0,...Array.from({length:count},(_,i)=>.3+i*pitch),pool.length];
const breaks=[16,78,25,85,12];
const release=[.106,.15,.07,.127,.088];

// March in from each wall. Bending spends cable length, so the two free
// ends pull apart without dropping a single buoy. Reversible for scrubbing.
export function strand(r,side,t) {
  const sign=side?-1:1, start=side?pool.length:0;
  const cut=(stations[breaks[r]]+stations[breaks[r]+1])/2;
  const onset=release[r];
  const fail=ease(t,onset,onset+.052);
  const slip=ease(t,onset+.016*side,onset+.073+.016*side);
  const level=basinLevel(t);
  const z0=pool.zMin+(r+1)*pool.laneWidth;
  let x=pool.xMin+start+sign*.17*slip;
  let z=z0+Math.sin(4*r+side+1)*.13*slip;
  const height=x=>Math.max(level+.014,poolFloorY(x)+.054*(x>12&&x<25?1.0281:1));
  const points=[{x,y:height(x),z,s:start}];
  for(let i=side?count:1;;i+=sign){
    const end=side?i<=breaks[r]:i>breaks[r];
    const s=end?cut:stations[i];
    const prev=points.at(-1), len=Math.abs(s-prev.s);
    const d=Math.abs(s-cut), phase=r*1.8+side*Math.PI;
    // Shallow floats ground first. Freeze their drift as the water recedes.
    const drop=Math.min(-level,-poolFloorY(pool.xMin+s)-.04);
    const bend=fail*(.25+.75*ease(drop,0,1.34));
    const yaw=bend*(.29*Math.sin(s*1.13+phase)+.17*Math.sin(s*2.9+r)
      +(.86+.27*Math.sin(r*3+side+1))*Math.exp(-d*1.25)*(side?-1:1));
    const dz=len*Math.sin(yaw);
    const h=len*Math.abs(Math.cos(yaw));
    x=prev.x+sign*h;
    for(let j=0;j<4;j++){
      const dy=height(x)-prev.y;
      x=prev.x+sign*Math.sqrt(Math.max(0,h*h-dy*dy));
    }
    z+=dz;
    points.push({x,y:height(x),z,s});
    if(end) break;
  }
  return points;
}

export function buildLanes(T,group,mats,proto){
  const keys=['laneFloatRed','laneFloatWhite','laneFloatBlue','steelChrome'];
  const bucket=s=>Math.min(s,pool.length-s)<5?0:1+Math.floor(Math.round((s-.3)/pitch)/3)%2;
  const wire=roundedCylinder(T,.011,.011,1,6).rotateZ(-Math.PI/2);
  const meshes=keys.map((key,k)=>{
    const n=k===3?count+2:stations.slice(1,-1).filter(s=>bucket(s)===k).length;
    const obj=new T.InstancedMesh(k===3?wire:proto,mats[key],5*n);
    obj.castShadow=true;
    obj.receiveShadow=true;
    obj.frustumCulled=false;
    obj.userData.bake={matKey:key,hasUV2:false,stateMask:1,lane:true};
    group.add(obj);
    return obj;
  });
  const m=new T.Matrix4(), q=new T.Quaternion(), axis=new T.Vector3(1,0,0);
  const dir=new T.Vector3(), pos=new T.Vector3(), scale=new T.Vector3(), color=new T.Color();
  let last;
  function update(t){
    if(t===last)return;
    last=t;
    const cursor=[0,0,0,0];
    for(let r=0;r<5;r++) for(let side=0;side<2;side++){
      const line=strand(r,side,t);
      for(let j=1;j<line.length;j++){
        const a=line[j-1], b=line[j];
        dir.subVectors(b,a);
        scale.set(dir.length(),1,1);
        q.setFromUnitVectors(axis,dir.normalize());
        pos.addVectors(a,b).multiplyScalar(.5);
        meshes[3].setMatrixAt(cursor[3]++,m.compose(pos,q,scale));
        if(j===line.length-1)continue;
        const k=bucket(b.s), id=cursor[k]++;
        q.setFromUnitVectors(axis,dir.subVectors(line[j+1],a).normalize());
        meshes[k].setMatrixAt(id,m.compose(pos.copy(b),q,scale.setScalar(1)));
        const age=ease(t,.19,.96)*(.72+.28*Math.sin(b.s*37+r));
        color.setRGB(1-.37*age,1-.42*age,1-.49*age);
        meshes[k].setColorAt(id,color);
      }
    }
    for(const mesh of meshes){
      mesh.instanceMatrix.needsUpdate=true;
      if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
    }
  }
  update(0);
  return update;
}

// Split only the runtime draw lists. The strand simulation and offline
// exporter keep a single authoritative transform for each barrel and link.
export function laneDetail(T,root){
  const originals=[];
  root.traverse(o=>{if(o.isInstancedMesh && o.userData.bake?.lane)originals.push(o)});
  const float=roundedCylinder(T,.054,.054,.15,10,1,true).rotateZ(Math.PI/2);
  const wire=roundedCylinder(T,.011,.011,1,6,1,true).rotateZ(-Math.PI/2);
  const matrix=new T.Matrix4(),point=new T.Vector3(),color=new T.Color();
  const batches=originals.map(src=>{
    const cable=!src.instanceColor;
    const pair=[src.geometry,cable?wire:float].map(g=>{
      const m=new T.InstancedMesh(g,src.material,src.count);
      m.frustumCulled=false;
      m.castShadow=m.receiveShadow=true;
      m.layers.mask=src.layers.mask;
      m.userData.bake=src.userData.bake;
      if(!cable)m.setColorAt(0,color);
      src.parent.add(m);
      return m;
    });
    src.removeFromParent();
    return {src,pair,cable,near:new Uint8Array(src.count)};
  });
  const prev=new T.Vector3(Infinity,0,0);
  let lastScale,lastState;
  return (camera,height,state)=>{
    const scale=height*camera.projectionMatrix.elements[5]*.5;
    if(lastScale===scale && state===lastState && prev.distanceToSquared(camera.position)<.0025)return;
    prev.copy(camera.position);lastScale=scale;lastState=state;
    for(const {src,pair,cable,near} of batches){
      for(const m of pair)m.count=0;
      for(let i=0;i<src.count;i++){
        src.getMatrixAt(i,matrix);
        point.setFromMatrixPosition(matrix);
        // The chord error of the reduced cylinder must stay under half a pixel.
        const limit=scale*(cable ? .011*(1-Math.cos(Math.PI/6)):.054*(1-Math.cos(Math.PI/10)));
        near[i]=point.distanceToSquared(prev)<(limit/(near[i] ? .4 : .48))**2;
        const m=pair[near[i]?0:1];
        m.setMatrixAt(m.count,matrix);
        if(!cable){src.getColorAt(i,color);m.setColorAt(m.count,color)}
        m.count++;
      }
      for(const m of pair){
        m.visible=m.count>0;
        m.instanceMatrix.needsUpdate=true;
        if(m.instanceColor)m.instanceColor.needsUpdate=true;
      }
    }
  };
}
