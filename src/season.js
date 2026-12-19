import {frostProbe} from "./frosted.js";
import {splitRoom} from './splitRoom.js';
import {captureScreen} from './reeded.js';
import {SPEC} from './spec.js';

// Split metal batches at the south wall before merging geometry. The
// shower hardware must reflect the rear window rather than the pool.
export function assignMetalRooms(THREE,root,mats) {
  // A reflected ray meets a wall or ceiling before it reaches the sky.
  // Look up that intersection from the capture centre to preserve window
  // parallax along the ladder and the shower risers.
  const ibl = THREE.ShaderChunk.envmap_physical_pars_fragment;
  const marker = 'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );';
  if (!ibl.includes(marker)) throw new Error("Unsupported Three.js IBL shader");
  const projected = ibl.replace(marker, marker + `
    bool shower = vWorldPos.z > 24.0 && vWorldPos.x>11.35 && vWorldPos.x<17.25;
    bool changing = vWorldPos.z>20.05 && vWorldPos.z<24. && vWorldPos.x>11.35 && vWorldPos.x<17.25;
    bool hall = vWorldPos.z < 20.05;
    if (changing || shower || (hall && uMatClass==6)) {
      vec3 low = shower ? vec3(11.5,0.30,24.08) : vec3(0.0,0.30,0.0);
      vec3 high = shower ? vec3(17.1,3.30,28.2) : vec3(36.0,12.0,20.0);
      vec3 origin = shower ? vec3(${SPEC.metalProbes.annex}) : vec3(${SPEC.metalProbes.hall});
      if(changing){
        origin=vec3(${SPEC.metalProbes.changing});
        low=vec3(11.5,.3,20.10);
        high=vec3(17.1,3.3,23.92);
      }
      vec3 edge = mix(low,high,step(vec3(0.0),reflectVec));
      vec3 t = abs(edge-clamp(vWorldPos,low,high))/max(abs(reflectVec),vec3(0.00001));
      float d = min(t.x,min(t.y,t.z));
      if(hall) {
        // Intersect y = 12 - 0.0466*(z-10)^2 with the outgoing ray.
        float a=0.0466*reflectVec.z*reflectVec.z;
        float b=reflectVec.y+0.0932*(vWorldPos.z-10.)*reflectVec.z;
        float c=vWorldPos.y-12.+0.0466*(vWorldPos.z-10.)*(vWorldPos.z-10.);
        float den=b+sqrt(max(0.,b*b-4.*a*c));
        if(den>0.00001 && c<0.) d=min(d,-2.*c/den);
      }
      vec3 corrected = vWorldPos + d*reflectVec - origin;
      if (dot(corrected,corrected)>0.001 && d>0.001)
        reflectVec = normalize(mix(normalize(corrected),reflectVec,roughness*roughness));
    }
  `);
  mats.clockRim.userData.room='clock';
  mats.clockGlass.userData.room='clock';
  const ceramic=m=>m===mats.wallTile || m===mats.deckTile;
  for (const m of Object.values(mats)) {
    if(m.userData?.matClass !== 6 && !ceramic(m) && m!==mats.lifeguardRed) continue;
    const key = m.customProgramCacheKey;
    m.customProgramCacheKey = () => key() + '-projected';
    const compile = m.onBeforeCompile;
    m.onBeforeCompile = shader => {
      compile(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>',
        m===mats.clockRim ? projected.replace(String(SPEC.metalProbes.hall),String(SPEC.metalProbes.clock)) : projected);
    };
  }
  root.updateMatrixWorld(true);
  const spanning=[];
  root.traverse(o=>{
    if(!o.isMesh || !ceramic(o.material)) return;
    o.geometry.computeBoundingBox();
    const box=o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
    if(box.min.x>11.3 && box.max.x<17.3 && box.min.z>19.99 && box.max.z>24 && box.min.z<24)
      spanning.push(o);
  });
  spanning.forEach(o=>splitRoom(THREE,o));
  root.updateMatrixWorld(true);
  const center=new THREE.Vector3();
  root.traverse(obj=>{
    if(!obj.isMesh || (obj.material.userData.matClass!==6 && !ceramic(obj.material) && obj.material!==mats.lifeguardRed)) return;
    obj.geometry.computeBoundingBox();
    obj.geometry.boundingBox.getCenter(center).applyMatrix4(obj.matrixWorld);
    if(center.z<20.05 || (ceramic(obj.material) && (center.x<11.35 || center.x>17.25))) return;
    const room=center.z<24. && center.x>11.35 && center.x<17.25 ? 'changing' : 'annex';
    const key=obj.userData.bake.matKey+(room==='changing'?'Changing':'Annex');
    if(!mats[key]){
      const original=obj.material;
      const local=original.clone();
      local.onBeforeCompile=original.onBeforeCompile;
      local.customProgramCacheKey=original.customProgramCacheKey;
      local.userData.room=room;
      mats[key]=local;
    }
    obj.material=mats[key];
  });
}

// The same sun, windows and lightmaps that illuminate the hall supply
// the steel's reflections. Cache each room for each endpoint.
export function metalProbe(THREE, scene, renderer, mats, water) {
  const maps = [];
  const metals = Object.values(mats).filter(m=>m.userData?.matClass===6 || m.userData?.room==='clock' || m.userData?.room==="annex" || m.userData?.room==="changing");
  let active = -1;
  function bindRooms(era){
    for(const m of metals){
      m.envMap=maps[era][m.userData.room || 'hall'].texture;
      m.envMapIntensity=1;
      m.needsUpdate=true;
    }
  }
  return function update(era, refresh=false) {
    if (refresh && maps[era]) {
      for (const target of Object.values(maps[era])) target.dispose();
      maps[era]=null;
      active=-1;
    }
    if (active === era) return;
    if (!maps[era]) {
      const rt = new THREE.WebGLCubeRenderTarget(128,{type:THREE.HalfFloatType});
      const eye = new THREE.CubeCamera(0.15,200,rt);
      const hidden = [...water.allMeshes, mats.reededGlass];
      const flags = hidden.map(m=>m.visible);
      hidden.forEach(m=>m.visible=false);
      // Keep a previously captured era out of the next probe.
      for(const m of metals){m.envMap=null;m.needsUpdate=true;}
      const pmrem=new THREE.PMREMGenerator(renderer);
      maps[era]={};
      try {
        maps[era].frost=frostProbe(THREE,renderer,scene,mats.frostedGlass);
        // The first cube draw updates the directional shadow map. Build
        // the matching pool field before capturing steel reflections.
        if(era===0) water.refreshSun(renderer,SPEC.hall.waterY);
        const fields=mats.frostedGlass.uniforms;
        fields.inUseField.value=(maps[0] || maps[era]).frost.texture;
        fields.ruinField.value=(maps[1] || maps[era]).frost.texture;
        for(const [key,[x,y,z]] of Object.entries(SPEC.metalProbes)){
          eye.position.set(x,y,z);
          eye.update(renderer,scene);
          maps[era][key]=pmrem.fromCubemap(rt.texture);
        }
        // The refracted background needs the same reflective tiles and
        // fittings as the direct view, after the room captures are ready.
        bindRooms(era);
        maps[era].door=captureScreen(THREE,renderer,scene,true);
        maps[era].screen=captureScreen(THREE,renderer,scene);
      } finally {
        hidden.forEach((m,i)=>m.visible=flags[i]);
      }
      pmrem.dispose();
      rt.dispose();
    } else bindRooms(era);
    mats.reededGlass.uniforms.shower.value=maps[era].door.texture;
    mats.reededGlass.uniforms.room.value=maps[era].screen.texture;
    active=era;
  };
}

// Wind moves a few detached leaves through the window reveals during
// the time lapse. Use the transition phase so the scrub is reversible.
export function autumn(THREE,scene,map) {
  const count=120;
  const mesh=new THREE.InstancedMesh(new THREE.PlaneGeometry(0.13,0.09),
    new THREE.MeshStandardMaterial({map,alphaTest:0.32,side:THREE.DoubleSide,
      color:0x98632e,roughness:0.88}),count);
  mesh.frustumCulled=false;
  scene.add(mesh);
  const leaf=new THREE.Object3D();
  const rand=i=>Math.abs(Math.sin(88.1*i+76.7)*143.1)%1;
  return function update(t) {
    mesh.visible=t>0.46 && t<0.99;
    if (!mesh.visible) return;
    for(let i=0;i<count;i++){
      const age=(t-0.46-rand(i)*0.29)/0.24;
      const a=THREE.MathUtils.clamp(age,0,1);
      leaf.scale.setScalar(Math.min(1,12*a,10*(1-a)));
      leaf.position.set(4.5+(i%6)*5.4+1.22*a+0.65*Math.sin(i+a*14),
        4.49-4.14*a+0.18*Math.sin(a*17+i)*(1-a),-0.38+3.6*a);
      leaf.rotation.set(a*19+i,a*15+i,a*23);
      leaf.updateMatrix();
      mesh.setMatrixAt(i,leaf.matrix);
    }
    mesh.instanceMatrix.needsUpdate=true;
  };
}
