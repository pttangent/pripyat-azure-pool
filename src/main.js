import {rainLines} from './weather.js';
import { inspection } from './inspection.js';
const labels=['看台下緣','淋浴窗','回望泳池','掛衣廊','更衣櫃','跳台護梯','北柱接縫','蓮蓬頭孔板','淋浴閥輪'];
const cameraViews={...SPEC.cameras,
  clockStudy:{label:'材質近景 · 西牆時鐘',era:0,pos:[1.76,5.61,9.55],lookAt:[0,5.55,10],fov:51},
  concreteStudy:{label:'材質近景 · 跳台混凝土',era:1,pos:[31.45,2.24,16.13],lookAt:[33.3,3.07,17.13],fov:57},
  rainBench:{label:'雨天 · 北窗積水',era:1,pos:[12,1.05,3.4],lookAt:[15.7,.65,.65],fov:60},
  rainChair:{label:'雨天 · 救生椅',era:1,pos:[17,1.22,17],lookAt:[21,.65,18.5],fov:60},
  deepEnd:{label:'1986 · 跳台與深水區',era:0,pos:[28,10.32,11.04],lookAt:[28.04,0,11.04],fov:76},...Object.fromEntries(inspection.map(([name,pos,lookAt,fov],i)=>
  [name,{pos,lookAt,fov,label:'巡查 0'+(i+1)+' · '+labels[i],era:1}]))};
import { assignMetalRooms, metalProbe, autumn } from './season.js';
// Azure Pool v3 — Walkable Photorealistic Physics-First Browser Scene
// Two states, same geometry, separated baked GI (G key toggles Bounce light),
// true planar water/puddle reflections, shadow-map volumetric sunlight raymarching,
// grounded WASD + Mouse Look + Dual-Zone Touch navigation & in-scene point-and-fix coordinates.

import * as THREE from 'three';
import {laneDetail} from './lane_ropes.js';
import { SPEC, poolFloorY } from './spec.js';
import { buildArchitecture, batchArchitecture } from './architecture.js';
import { createMaterials, attachPaneShadows, attachSwayingLeafShadows, SHARED_UNIFORMS, getPendingTextures } from './materials.js';
import { createWaterSystem } from './water.js';
import { createSkyAndLights, createPostPipeline } from './effects.js';
import { createXR, patchShaderMaterials, setDirectDisplay } from './xr.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

try {
  const renderer = new THREE.WebGLRenderer({
    antialias: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // ACES handled in HDR post-process
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;

  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    const msg = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)]
      .filter(Boolean).join('\n');
    window.__AZURE_ERROR__ = msg;
    console.error('Azure v3 shader error:', msg);
    $('loading').style.display = 'grid';
    $('loading').innerHTML = `<div class="error">Shader error:<br>${msg.replace(/[<>]/g, '')}</div>`;
  };

  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute('aria-label', 'Azure Pool v3 — WASD walk, drag/pointer-lock look, 1/2 state, G bounce GI, I pin view');
  document.body.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0c1718);

  const camSpecA = cameraViews.A;
  const camera = new THREE.PerspectiveCamera(camSpecA.fov, window.innerWidth / window.innerHeight, 0.12, 260);

  // Build materials, shared architecture & exterior silver birch forest
  const { mats, leafMap } = createMaterials(THREE);
  const arch = buildArchitecture(THREE, mats);
  SHARED_UNIFORMS.uDeckCharts.value=arch.deckCharts;
  // Keep the exporter charts intact. The lower shaft texels are inside
  // the plinth. Sample the exposed strip, leaving contact to screen AO.
  arch.root.traverse(o=>{
    if(!o.isMesh)return;
    const name=o.parent.name,g=o.geometry,uv=g.attributes.uv2;
    if(!uv)return;
    if(name.startsWith('porthole_sill_'))uv.array.fill(0);
    if(name.startsWith('colPlinth_N_')){
      // The narrow collar shares the nearest exposed shaft irradiance.
      const src=arch.root.getObjectByName(name.replace('colPlinth','col')).children[0].geometry.attributes.uv2;
      const n=src.count/6,m=uv.count/6;
      for(let i=0;i<uv.count;i++){
        const face=Math.floor(i/m),start=(face===2||face===3?4:face)*n;
        let v=Infinity;
        for(let j=0;j<n;j++)v=Math.min(v,src.getY(start+j));
        uv.setXY(i,src.getX(start+Math.floor((i%m)*n/m)),v+.001);
      }
    }
    if(!name.startsWith('col_N_'))return;
    const count=uv.count/6;
    for(const face of [0,1,4,5]){
      let lo=Infinity,hi=-Infinity;
      for(let i=face*count;i<(face+1)*count;i++){
        lo=Math.min(lo,uv.getY(i));hi=Math.max(hi,uv.getY(i));
      }
      for(let i=face*count;i<(face+1)*count;i++)
        uv.setY(i,uv.getY(i)+.078*(hi-uv.getY(i)));
    }
  });
  assignMetalRooms(THREE,arch.root,mats);
  batchArchitecture(THREE, arch);
  scene.add(arch.root);
  attachSwayingLeafShadows(THREE, arch.foliageMeshes, leafMap);
  attachPaneShadows(THREE, arch.root);

  // Physical sky, directional sun (4096 shadow map), Sputnik lights, planar water/puddles, post pipeline
  const lightRig = createSkyAndLights(THREE, scene);
  SHARED_UNIFORMS.uSunMatrix.value = lightRig.sun.shadow.matrix;
  SHARED_UNIFORMS.uIncidentSun.value = new THREE.Vector3();
  // Refraction only traces hits inside the basin. Keep coping and
  // dynamically moving ropes, plus the same lights as the main pass.
  const basinBounds=new THREE.Box3(
    new THREE.Vector3(SPEC.pool.xMin-.24,-SPEC.pool.depthEast-.1,SPEC.pool.zMin-.24),
    new THREE.Vector3(SPEC.pool.xMax+.24,SPEC.hall.deckY+.1,SPEC.pool.zMax+.24));
  const worldBounds=new THREE.Box3();
  scene.updateMatrixWorld(true);
  scene.traverse(o=>{
    if(o.isLight)o.layers.enable(5);
    if(!o.isMesh)return;
    if(o.isInstancedMesh){o.layers.enable(5);return;}
    if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();
    worldBounds.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    if(basinBounds.intersectsBox(worldBounds))o.layers.enable(5);
  });
  const updateDetail=params.has('still')?null:laneDetail(THREE,arch.root);
  const waterSys = createWaterSystem(THREE,lightRig);
  scene.add(...waterSys.allMeshes);
  const pipeline = createPostPipeline(THREE, renderer, scene, camera, lightRig);
  const xrPreview = params.has('xrpreview'); // desktop check of the VR render path
  let xrSys = null;

  const updateSteel=metalProbe(THREE,scene,renderer,mats,waterSys);
  const updateLeaves=autumn(THREE,scene,leafMap);
  const changes=[];
  for (const [era,group] of Object.entries(arch.stateGroups)) {
    if (!['inuse','ruin'].includes(era)) continue;
    group.traverse(obj=>{
      if(!obj.isMesh) return;
      const id=obj.userData.bake?.matKey || '';
      let threshold=0.5;
      if (/birch/.test(id)) threshold=0.38;
      else if (/glassClean|glassDirty|vestibule/.test(id)) threshold=0.46;
      else if (/glassShard/.test(id)) threshold=0.49;
      else if (/fallenLeaf/.test(id)) threshold=0.59;
      else if (/oldPaper/.test(id)) threshold=0.68;
      else if (/plasterFlake/.test(id)) threshold=0.74;
      changes.push({obj,threshold,ruin:era==='ruin'});
    });
  }
  // Interactive & capture state
  const isCaptureMode = params.has('capture');
  const study = $('study');
  for (const [key,view] of Object.entries(cameraViews))
    if (view.label) study.add(new Option(view.label,key));
  study.onchange = () => {
    const key=study.value;
    if (!key) return;
    if(key.startsWith("rain"))setWeather("rain");
    setState(cameraViews[key].era ?? 1,true);
    setCameraPreset(key,false);
    study.blur();
    showToast(cameraViews[key].label+' · WASD 開始探索');
  };
  const initialView = params.get('camera');
  let targetState = params.has('state') ? +(params.get('state')==='ruin') :
    (cameraViews[initialView]?.era ?? +!!cameraViews[initialView]?.label);
  let state = targetState;
  const rain=rainLines(THREE,SHARED_UNIFORMS);
  scene.add(rain);
  const modes=['clear','rain','after'];
  let weather=params.get('weather') || (isCaptureMode?'clear':'rain');
  function setWeather(mode){
    weather=modes.includes(mode)?mode:'clear';
    $('weatherBtn').textContent='R · '+({clear:'晴天',rain:'陣雨',after:'雨後'})[weather];
    $('weatherBtn').classList.toggle('active',weather!=='clear');
    $('stateTitle').textContent=targetState ? ({clear:'午後斜陽',rain:'天窗下的陣雨',after:'雨後餘光'})[weather]+' · 空池禁止跳水' : '尚未消失的未來';
  }
  $('weatherBtn').onclick=()=>{setState(1);setWeather(modes[(modes.indexOf(weather)+1)%3]);};
  let lastShadowState = -1;
  // Walk mode is ON by default for interactive exploration (INTERVENE #48), OFF only during deterministic ?capture
  let navMode = isCaptureMode ? 'anchor' : 'walk'; // 'walk' | 'fly' | 'anchor'
  let currentCamera = params.get('camera') || 'A';
  let yaw = 0, pitch = 0;
  let lookPointerId = null, lastLookX = 0, lastLookY = 0;
  let joyPointerId = null, joyX = 0, joyY = 0;
  let animationTime = Number(params.get('time') || 12);
  let paused = params.has('still');
  let frames = 0, frameSum = 0, fps = 0, renderCount = 0, settledFrames = 0;
  let lastNow = performance.now();
  let toastTimer = null;

  const EYE_HEIGHT = 1.65;
  const DOOR_XS = [4.5, 15.3, 26.1];
  const keys = new Set();
  const dirVec = new THREE.Vector3();
  const rightVec = new THREE.Vector3();
  const velVec = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();

  const effects = {
    bounce: params.get('bounce') !== '0',
    ao: true,
    reflection: true,
    caustics: true,
    shafts: true,
    referenceDisplay: params.has('referenceDisplay'),
  };

  function showToast(msg, ms = 2200) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  function alignAngles() {
    camera.getWorldDirection(dirVec);
    pitch = Math.asin(THREE.MathUtils.clamp(dirVec.y, -0.999, 0.999));
    yaw = Math.atan2(-dirVec.x, -dirVec.z);
  }

  function updateNavUI() {
    const isFly = navMode === 'fly';
    $('modeBtn').textContent = isFly ? 'F · 飛行' : 'F · 行走';
    $('modeBtn').classList.toggle('active', isFly);
    $('anchorBtn').classList.toggle('active', currentCamera === 'A' && navMode !== 'fly');
    $('crosshair').style.display = (isCaptureMode || navMode === 'anchor') ? 'none' : 'block';
    const locked = document.pointerLockElement === renderer.domElement;
    $('lockBtn').classList.toggle('active', locked);
    $('lockBtn').textContent = locked ? 'Esc · 釋放' : 'L · 鎖定視角';
  }

  function setNavMode(next) {
    navMode = next;
    if (navMode === 'walk') {
      // Gently snap near deck eye height if coming from extreme fly height
      const floorY = getFloorYAt(camera.position.x, camera.position.z);
      camera.position.y = Math.max(floorY + EYE_HEIGHT, Math.min(camera.position.y, 10.2));
    }
    updateNavUI();
  }

  function setFree(on) {
    setNavMode(on ? 'fly' : 'walk');
    if (!on && document.pointerLockElement) document.exitPointerLock();
  }

  function setCameraPreset(name = 'A', keepWalk = !isCaptureMode) {
    const c = cameraViews[name] || cameraViews.A;
    camera.fov = c.fov || 56;
    camera.position.set(c.pos[0], c.pos[1], c.pos[2]);
    camera.up.set(0, 1, 0);
    camera.lookAt(c.lookAt[0], c.lookAt[1], c.lookAt[2]);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    currentCamera = name;
    study.value = c.label ? name : '';
    if (c.label) keepWalk=false;
    alignAngles();
    velVec.set(0, 0, 0);
    navMode = keepWalk ? 'walk' : 'anchor';
    updateNavUI();
  }

  function applyPoseFromURL() {
    const posStr = params.get('pos');
    if (!posStr) return false;
    const parts = posStr.split(',').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return false;
    camera.position.set(parts[0], parts[1], parts[2]);
    const yParam = params.get('yaw');
    const pParam = params.get('pitch');
    const lookStr = params.get('look');
    if (yParam !== null && pParam !== null && Number.isFinite(Number(yParam)) && Number.isFinite(Number(pParam))) {
      yaw = Number(yParam);
      pitch = THREE.MathUtils.clamp(Number(pParam), -1.48, 1.48);
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
    } else if (lookStr) {
      const lp = lookStr.split(',').map(Number);
      if (lp.length === 3 && lp.every(Number.isFinite)) {
        camera.lookAt(lp[0], lp[1], lp[2]);
        alignAngles();
      }
    }
    camera.updateMatrixWorld(true);
    currentCamera = 'PIN';
    navMode = isCaptureMode ? 'anchor' : 'walk';
    updateNavUI();
    return true;
  }

  function updateBounceUI() {
    $('bounce').checked = effects.bounce;
    $('giBtn').classList.toggle('active', effects.bounce);
    $('giBtn').textContent = effects.bounce ? 'G · 反彈 ON' : 'G · 反彈 OFF';
  }

  function setState(next, instant = false) {
    targetState = (next === 'ruin' || next === 1) ? 1 : 0;
    if (instant) state = targetState;
    $('useBtn').classList.toggle('active', !targetState);
    $('ruinBtn').classList.toggle('active', !!targetState);
    $('stateYear').textContent = targetState ? '02 — PRESENT RUIN' : '01 — 1986 IN USE';
    setWeather(weather);
    $('weatherBtn').hidden=!targetState;
    $('stateDesc').textContent = targetState
      ? 'WASD 行走（可走入乾池與南側走廊）· 拖曳環視 · I 標記問題座標'
      : 'WASD 沿泳池甲板行走 · 滑鼠拖曳環視（雙擊鎖定準星）· G 切換反彈光';
    // If switching back to 1986 while walking inside the pool basin, pop visitor safely onto South deck!
    if (!xrSys?.active && !targetState && (navMode === 'walk' || camera.position.y<0.1) && isInsidePool(camera.position.x, camera.position.z, 0.25)) {
      setCameraPreset('B',!isCaptureMode);
      camera.position.z = SPEC.pool.zMin - 0.85;
      camera.position.y = SPEC.hall.deckY + EYE_HEIGHT;
    }
  }

  function resize() {
    if (renderer.xr.isPresenting) return;
    if(!isCaptureMode) renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5,
      Math.sqrt(1800000/Math.max(1,innerWidth*innerHeight))));
    renderer.setSize(window.innerWidth, window.innerHeight);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
    pipeline.resize(sz.x, sz.y);
  }

  function applyState() {
    const shadowKey = state < 0.5 ? 0 : 1;
    if (shadowKey !== lastShadowState) {
      renderer.shadowMap.needsUpdate = true;
      lastShadowState = shadowKey;
    }
    SHARED_UNIFORMS.uRuin.value = state;
    SHARED_UNIFORMS.uWet.value=weather==='clear'?0:state;
    SHARED_UNIFORMS.uRain.value=weather==='rain'?state:0;
    rain.visible=SHARED_UNIFORMS.uRain.value>0;
    SHARED_UNIFORMS.uBounceOn.value = effects.bounce ? 1.0 : 0.0;
    SHARED_UNIFORMS.uCausticsOn.value = effects.caustics ? 1.0 : 0.0;

    arch.stateGroups.inuse.visible = state < 1;
    arch.stateGroups.ruin.visible = state > 0;
    for (const {obj,threshold,ruin} of changes) obj.visible = (state>=threshold)===ruin;

    lightRig.update(state,mats.lampGlobe);
    for(const tree of arch.foliageMeshes) {
      const scale=tree.userData.bake.stateMask===1 ? 1+0.20*state : 0.8+0.2*state;
      tree.scale.y=scale;
    }
  }

  // Simple physical collision helpers (INTERVENE #48)
  function isInsidePool(x, z, pad = 0.0) {
    return x > SPEC.pool.xMin - pad && x < SPEC.pool.xMax + pad &&
           z > SPEC.pool.zMin - pad && z < SPEC.pool.zMax + pad;
  }

  function findDoorCorridor(x) {
    for (const dx of DOOR_XS) {
      if (Math.abs(x - dx) < 1.18) return dx;
    }
    return null;
  }

  function getFloorYAt(x, z) {
    if (state >= 0.90 && isInsidePool(x, z, -0.05)) {
      return poolFloorY(THREE.MathUtils.clamp(x, SPEC.pool.xMin, SPEC.pool.xMax));
    }
    return SPEC.hall.deckY;
  }

  function pushOutAABB(pos, minX, maxX, minZ, maxZ, r) {
    const cx = THREE.MathUtils.clamp(pos.x, minX, maxX);
    const cz = THREE.MathUtils.clamp(pos.z, minZ, maxZ);
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r * r) return;
    if (d2 > 1e-6) {
      const d = Math.sqrt(d2);
      pos.x = cx + (dx / d) * r;
      pos.z = cz + (dz / d) * r;
    } else {
      // Inside box: push out along nearest edge
      const penL = Math.abs(pos.x - minX);
      const penR = Math.abs(maxX - pos.x);
      const penN = Math.abs(pos.z - minZ);
      const penS = Math.abs(maxZ - pos.z);
      const m = Math.min(penL, penR, penN, penS);
      if (m === penL) pos.x = minX - r;
      else if (m === penR) pos.x = maxX + r;
      else if (m === penN) pos.z = minZ - r;
      else pos.z = maxZ + r;
    }
  }

  function resolveWalkCollision(pos, prevX, prevZ) {
    const r = 0.34;
    // 1. Hall walls & 8.2m South corridors (visitors can walk through the 3 South doorways into the corridors!)
    const inDoorX = findDoorCorridor(pos.x);
    const prevDoorX = findDoorCorridor(prevX);
    const doorAllowed = (inDoorX !== null) && (Math.abs(pos.x - inDoorX) < 0.78 || prevZ > 19.65);

    if (prevZ>20.34 && prevX>11.4 && prevX<17.2) {
      pos.x=THREE.MathUtils.clamp(pos.x,11.5+r,17.1-r);
      pos.z=Math.min(28.2-r,pos.z);
      if (Math.abs(pos.x-15.3)>0.67) pos.z=Math.max(20.35,pos.z);
      pushOutAABB(pos,11.5,12.9,23.92,24.08,r);
      pushOutAABB(pos,14.2,17.1,23.92,24.08,r);
      pushOutAABB(pos,12.45,12.55,20.9,23.3,r);
      pushOutAABB(pos,14.3,16.6,23.29,23.92,r);
      pushOutAABB(pos,15.17,15.27,25.7,26.4,r);
      pushOutAABB(pos,14.56,17.1,27.47,28.2,r);
    } else if (pos.z > 19.45) {
      const activeDoor = prevZ > 19.65 ? (prevDoorX ?? inDoorX) : (doorAllowed ? inDoorX : null);
      if (activeDoor !== null) {
        // Inside 8.2m South corridor: clamp within corridor walls & doorway jambs
        const halfW = pos.z < 20.35 ? 0.76 : 1.12;
        pos.x = THREE.MathUtils.clamp(pos.x, activeDoor - halfW, activeDoor + halfW);
        pos.z = THREE.MathUtils.clamp(pos.z, 19.45, 27.65);
      } else {
        pos.z = 19.45;
      }
    } else {
      pos.x = THREE.MathUtils.clamp(pos.x, 0.50, 35.45);
      pos.z = THREE.MathUtils.clamp(pos.z, 0.58, 19.45);
    }

    // 2. Pool basin collision:
    //    - 1986 In-Use: solid pool coping keeps visitor dry on the tiled deck!
    //    - Present Ruin: visitor can freely walk into the empty drained basin!
    if (state < 0.90 || targetState < 0.5) {
      pushOutAABB(pos, SPEC.pool.xMin, SPEC.pool.xMax, SPEC.pool.zMin, SPEC.pool.zMax, 0.38);
    }

    // 3. Simple furniture / diving-tower AABBs (only when near deck height)
    if (pos.y > -0.2 && pos.z < 19.8) {
      // Diving tower concrete base (SE corner)
      for(const p of SPEC.divingTower.platforms) pushOutAABB(pos,32.5,32.98,p.zCenter+.35,p.zCenter+.83,r);
      pushOutAABB(pos,34.31,35.04,16.375,17.325,r);
      pushOutAABB(pos, 32.8, 35.6, 16.5, 19.5, r);
      // South benches (solid bays x = 9.9, 20.7, 31.5)
      for (const bx of [9.9, 20.7, 31.5]) {
        pushOutAABB(pos, bx - 1.28, bx + 1.28, 18.92, 19.58, 0.24);
      }
      // Lifeguard chair (x = 20.7, z = 18.05)
      pushOutAABB(pos, 20.30, 21.10, 17.65, 18.45, 0.24);
    }
  }

  function moveNav(dt) {
    if (navMode === 'anchor') {
      if (![...keys].some(k=>['KeyW','KeyA','KeyS','KeyD'].includes(k)) && !joyX && !joyY) return;
      setNavMode('walk');
      study.value='';
    }
    camera.rotation.set(pitch, yaw, 0, 'YXZ');

    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    if (navMode === 'walk') {
      fwd.y = 0;
      if (fwd.lengthSq() > 1e-6) fwd.normalize();
      else fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    }
    rightVec.crossVectors(fwd, THREE.Object3D.DEFAULT_UP).normalize();

    let moveF = 0, moveR = 0, moveU = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) moveF += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) moveF -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) moveR += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) moveR -= 1;
    if (navMode === 'fly') {
      if (keys.has('KeyE') || keys.has('Space')) moveU += 1;
      if (keys.has('KeyQ')) moveU -= 1;
    }
    // Add analog left touch joystick input
    moveF += -joyY;
    moveR += joyX;

    const input = new THREE.Vector3();
    input.addScaledVector(fwd, moveF);
    input.addScaledVector(rightVec, moveR);
    if (navMode === 'fly') input.y += moveU;
    if (input.length() > 1.0) input.normalize();

    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const maxSpeed = navMode === 'fly' ? (sprint ? 8.5 : 4.2) : (sprint ? 6.2 : 3.4);
    const targetVel = input.multiplyScalar(maxSpeed);
    const dampK = input.lengthSq() > 1e-4 ? 12.0 : 14.0;
    velVec.x = THREE.MathUtils.damp(velVec.x, targetVel.x, dampK, dt);
    velVec.y = THREE.MathUtils.damp(velVec.y, targetVel.y, dampK, dt);
    velVec.z = THREE.MathUtils.damp(velVec.z, targetVel.z, dampK, dt);

    const prevX = camera.position.x, prevZ = camera.position.z;
    if (velVec.lengthSq() > 1e-6) {
      camera.position.addScaledVector(velVec, dt);
      currentCamera = navMode === 'fly' ? 'FLY' : 'WALK';
    }

    if (navMode === 'walk') {
      resolveWalkCollision(camera.position, prevX, prevZ);
      const targetY = getFloorYAt(camera.position.x, camera.position.z) + EYE_HEIGHT;
      // Space key lets visitor hop back out of drained pool if desired
      if (keys.has('Space') && targetState >= 0.5 && isInsidePool(camera.position.x, camera.position.z, 0.0)) {
        camera.position.y = THREE.MathUtils.damp(camera.position.y, SPEC.hall.deckY + EYE_HEIGHT, 6.0, dt);
      } else {
        camera.position.y = THREE.MathUtils.damp(camera.position.y, targetY, 10.0, dt);
      }
      camera.position.y = THREE.MathUtils.clamp(camera.position.y, -4.15, 10.65);
    } else {
      // Fly bounds (includes South corridors!)
      camera.position.x = THREE.MathUtils.clamp(camera.position.x, 0.35, 35.65);
      camera.position.z = THREE.MathUtils.clamp(camera.position.z, 0.35, 27.85);
      camera.position.y = THREE.MathUtils.clamp(camera.position.y, -4.15, 10.85);
    }
  }

  function buildPinReport() {
    camera.updateMatrixWorld(true);
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
    const hits = raycaster.intersectObjects(arch.root.children, true).filter((h) => h.object.visible);
    const hit = hits[0] || null;
    const px = camera.position.x.toFixed(2);
    const py = camera.position.y.toFixed(2);
    const pz = camera.position.z.toFixed(2);
    const yw = yaw.toFixed(3);
    const pt = pitch.toFixed(3);
    const st = targetState ? 'ruin' : '1986';
    const bnc = effects.bounce ? '1' : '0';
    const q = `?state=${st}&pos=${px},${py},${pz}&yaw=${yw}&pitch=${pt}&weather=${weather}&bounce=${bnc}`;
    const base = `${location.origin === 'null' ? location.href.split('?')[0] : location.origin + location.pathname}`;
    const hitLine = hit
      ? `Target hit: (${hit.point.x.toFixed(2)}, ${hit.point.y.toFixed(2)}, ${hit.point.z.toFixed(2)}) dist=${hit.distance.toFixed(2)}m mat=${hit.object.userData?.bake?.matKey || hit.object.name || 'mesh'}`
      : 'Target hit: sky/none';
    const text = `[Azure Pool v3 Issue Pin]\nState: ${st} | Bounce GI: ${effects.bounce ? 'ON' : 'OFF'}\nCamera: pos=(${px}, ${py}, ${pz}) yaw=${yw} pitch=${pt}\n${hitLine}\nReproduce URL: ${base}${q}`;
    return { text, query: q, url: `${base}${q}`, hit: hit ? { x: +hit.point.x.toFixed(2), y: +hit.point.y.toFixed(2), z: +hit.point.z.toFixed(2), mat: hit.object.userData?.bake?.matKey || null } : null };
  }

  function openPinIssue() {
    if (document.pointerLockElement) document.exitPointerLock();
    const rep = buildPinReport();
    $('pinText').value = rep.text;
    $('pinBox').classList.add('open');
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(rep.text).then(
        () => showToast('已複製現場視角與重現連結'),
        () => showToast('已產生現場視角座標，請點「複製內容」')
      );
    }
    return rep;
  }

  function saveScreenshot() {
    const prev = document.body.classList.contains('capture');
    document.body.classList.add('capture');
    applyState();
    renderer.shadowMap.needsUpdate = true;
    pipeline.render(state, effects, waterSys);
    const a = document.createElement('a');
    const px = camera.position.x.toFixed(1), pz = camera.position.z.toFixed(1);
    a.download = `azure-v3-${targetState ? 'ruin' : '1986'}-x${px}-z${pz}-gi${effects.bounce ? '1' : '0'}.png`;
    a.href = renderer.domElement.toDataURL('image/png');
    a.click();
    if (!prev) document.body.classList.remove('capture');
    showToast('已下載乾淨截圖');
  }

  // Keep the endpoint probes independent of playback direction. Only
  // prepare a missing endpoint on the first scrub between the two eras.
  const cachedEras=new Set();
  function drawScene(texReady,moving=false) {
    if(texReady && state>0 && state<1 && cachedEras.size<2){
      const progress=state;
      const previous=cachedEras.values().next().value ?? 0;
      try {
        for(const era of [0,1]){
          if(cachedEras.has(era)) continue;
          state=era;
          applyState();
          updateLeaves(era);
          arch.updateLanes(era);
          updateDetail?.(camera,renderer.domElement.height,era);
          renderer.shadowMap.needsUpdate=true;
          updateSteel(era);
          cachedEras.add(era);
        }
        updateSteel(previous);
      } finally {
        state=progress;
        renderer.shadowMap.needsUpdate=true;
      }
    }
    applyState();
    updateLeaves(state);
    arch.updateLanes(state);
    updateDetail?.(camera,xrSys?.active?2160:renderer.domElement.height,state);
    if(texReady && (state===0 || state===1)){updateSteel(state);cachedEras.add(state);}
    if (xrSys?.active || xrPreview) pipeline.renderDirect(state, effects, waterSys);
    else pipeline.render(state, effects, waterSys,moving);
  }

  const lastEye=new THREE.Vector3(),lastOrientation=new THREE.Quaternion();
  let lastMotion=-Infinity,slowFrames=0,reduceMotion=false;
  function renderFrame(now = performance.now()) {
    const realDt = Math.max(0, (now - lastNow) / 1000);
    const dt = Math.min(realDt, 0.07);
    lastNow = now;
    if (!paused) animationTime += dt;
    SHARED_UNIFORMS.uTime.value = animationTime;

    const aging = state !== targetState;
    if (aging) {
      const step = Math.min(realDt,0.35) / 12;
      state += THREE.MathUtils.clamp(targetState-state,-step,step);
      $('stateYear').textContent = String(Math.round(1986+state*40))+'  ·  '+Math.round(state*100)+'%';
      renderer.shadowMap.needsUpdate = true;
    }
    if (Math.abs(state-targetState)<0.001) {
      state=targetState;
      if (aging) $('stateYear').textContent = targetState ? '02 — PRESENT RUIN' : '01 — 1986 IN USE';
    }

    if (xrSys?.active) xrSys.update(dt); else moveNav(dt);
    const texReady = getPendingTextures() === 0;
    // Camera movement does not change the orthographic sun projection.
    // Keep the foliage shadow stable until lighting or geometry changes.
    if (renderCount < 5 || (texReady && settledFrames < 3)) {
      renderer.shadowMap.needsUpdate = true;
    }

    const moved=camera.position.distanceToSquared(lastEye)>1e-7 ||
      Math.abs(camera.quaternion.dot(lastOrientation))<.99999998;
    lastEye.copy(camera.position);
    lastOrientation.copy(camera.quaternion);
    if(moved)lastMotion=now;
    // Ignore shader warmup and one-off long frames. Latch until still
    // so the quality cannot oscillate when a cheaper frame arrives.
    if(paused || xrSys?.active || xrPreview || now-lastMotion>220){
      slowFrames=0;
      reduceMotion=false;
    }else if(settledFrames>6 && realDt<.25){
      slowFrames=Math.max(0,slowFrames+(realDt>.029?1:-1));
      if(slowFrames>=4)reduceMotion=true;
    }
    drawScene(texReady,reduceMotion);

    frames++;
    frameSum += realDt;
    renderCount++;
    if (texReady) settledFrames++;
    if (renderCount % 6 === 0 && !isCaptureMode) {
      $('coordPill').textContent =
        `X ${camera.position.x.toFixed(1)} · Y ${camera.position.y.toFixed(2)} · Z ${camera.position.z.toFixed(1)} · ${navMode.toUpperCase()}`;
    }
    if (frameSum > 0.8) {
      fps = frames / frameSum;
      frames = 0;
      frameSum = 0;
      const giMode = SHARED_UNIFORMS.uHasBakedGI.value > 0.5 ? '5-BOUNCE BAKED GI' : 'ANALYTICAL GI';
      $('metrics').textContent =
        `${giMode} · BOUNCE ${effects.bounce ? 'ON' : 'OFF'}\n` +
        `${fps.toFixed(1)} FPS · ${arch.stats.totalTris.toLocaleString()} tris · UV2 ${arch.atlasInfo.count} charts\n` +
        `CAM ${currentCamera} · ${pipeline.postMat.uniforms.uResolution.value.toArray().join("×")}`;
    }

    if (texReady && settledFrames >= 4 && !window.__AZURE_ERROR__) {
      $('loading').style.display = 'none';
      window.__AZURE_READY__ = true;
      if (isCaptureMode && paused && settledFrames >= 6) return;
    }
    if (!xrSys?.active) requestAnimationFrame(renderFrame);
  }

  // UI controls & keyboard bindings
  $('useBtn').onclick = () => setState(0);
  $('ruinBtn').onclick = () => setState(1);
  $('giBtn').onclick = () => { effects.bounce = !effects.bounce; updateBounceUI(); };
  $('modeBtn').onclick = () => {
    setNavMode(navMode === 'fly' ? 'walk' : 'fly');
    showToast(navMode === 'fly' ? '自由飛行模式（Q/E 升降）' : '地面行走模式（啟用碰撞）');
  };
  $('lockBtn').onclick = () => {
    if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
    else renderer.domElement.requestPointerLock?.();
  };
  $('anchorBtn').onclick = () => setCameraPreset('A', !isCaptureMode);
  $('pinBtn').onclick = () => openPinIssue();
  $('shotBtn').onclick = () => saveScreenshot();
  $('helpBtn').onclick = () => $('help').classList.toggle('open');
  $('pinCopyBtn').onclick = () => {
    $('pinText').select();
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText($('pinText').value);
    else document.execCommand('copy');
    showToast('已複製到剪貼簿');
  };
  $('pinShotBtn').onclick = () => saveScreenshot();
  $('pinCloseBtn').onclick = () => $('pinBox').classList.remove('open');

  for (const id of Object.keys(effects)) {
    const el = $(id);
    if (el) {
      el.checked = effects[id];
      el.onchange = (e) => {
        effects[id] = e.target.checked;
        if (id === 'bounce') updateBounceUI();
      };
    }
  }
  updateBounceUI();

  document.addEventListener('pointerlockchange', updateNavUI);
  window.addEventListener('resize', resize);
  window.addEventListener('blur', () => { keys.clear(); lookPointerId = null; joyPointerId = null; joyX = 0; joyY = 0; });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    keys.add(e.code);
    if (e.repeat) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    if (e.code === 'Digit1') setState(0);
    if (e.code === 'Digit2') setState(1);
    if (e.code === 'Tab') { e.preventDefault(); setState(targetState ? 0 : 1); }
    if(e.code==='KeyR'&&!e.repeat){if(!targetState){setWeather('rain');setState(1);}else $('weatherBtn').click();}
    if (e.code === 'KeyG') { effects.bounce = !effects.bounce; updateBounceUI(); }
    if (e.code === 'KeyF') {
      setNavMode(navMode === 'fly' ? 'walk' : 'fly');
      showToast(navMode === 'fly' ? '自由飛行模式（Q/E 升降）' : '地面行走模式（啟用碰撞）');
    }
    if (e.code === 'KeyL') {
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock();
      else renderer.domElement.requestPointerLock?.();
    }
    if (e.code === 'Home') setCameraPreset('A', !isCaptureMode);
    if (e.code === 'KeyB') setCameraPreset('B', !isCaptureMode);
    if (e.code === 'KeyC') setCameraPreset('C', !isCaptureMode);
    if (e.code === 'KeyH') $('hud').classList.toggle('hidden');
    if (e.code === 'KeyI') openPinIssue();
    if (e.code === 'KeyP') saveScreenshot();
    if (e.code === 'Escape') {
      keys.clear();
      lookPointerId = null;
      $('pinBox').classList.remove('open');
      $('help').classList.remove('open');
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));

  // Mouse drag-to-look + Pointer Lock FPS look + Touch look (independent pointerId)
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') document.body.classList.add('touch-ui');
    if (navMode === 'anchor') setNavMode('walk');
    if (lookPointerId !== null) return;
    lookPointerId = e.pointerId;
    lastLookX = e.clientX;
    lastLookY = e.clientY;
    renderer.domElement.setPointerCapture(e.pointerId);
    renderer.domElement.focus();
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (e.pointerId === lookPointerId) lookPointerId = null;
  });
  renderer.domElement.addEventListener('pointercancel', (e) => {
    if (e.pointerId === lookPointerId) lookPointerId = null;
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    const locked = document.pointerLockElement === renderer.domElement;
    if (locked) {
      if (navMode === 'anchor') setNavMode('walk');
      yaw -= e.movementX * 0.0022;
      pitch = THREE.MathUtils.clamp(pitch - e.movementY * 0.0022, -1.46, 1.46);
      return;
    }
    if (e.pointerId === lookPointerId) {
      const dx = e.clientX - lastLookX;
      const dy = e.clientY - lastLookY;
      lastLookX = e.clientX;
      lastLookY = e.clientY;
      const sens = e.pointerType === 'touch' ? 0.0042 : 0.0026;
      yaw -= dx * sens;
      pitch = THREE.MathUtils.clamp(pitch - dy * sens, -1.46, 1.46);
    }
  });
  renderer.domElement.addEventListener('dblclick', () => {
    renderer.domElement.requestPointerLock?.();
  });

  // Left virtual touch joystick for mobile/tablet walking (independent pointerId!)
  const touchPad = $('touchPad');
  const touchKnob = $('touchKnob');
  function updateJoy(clientX, clientY) {
    const r = touchPad.getBoundingClientRect();
    const cx = r.left + r.width * 0.5;
    const cy = r.top + r.height * 0.5;
    const maxR = r.width * 0.38;
    let dx = clientX - cx, dy = clientY - cy;
    const d = Math.hypot(dx, dy);
    if (d > maxR) { dx = (dx / d) * maxR; dy = (dy / d) * maxR; }
    joyX = dx / maxR;
    joyY = dy / maxR;
    touchKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  }
  touchPad.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    document.body.classList.add('touch-ui');
    if (navMode === 'anchor') setNavMode('walk');
    joyPointerId = e.pointerId;
    touchPad.setPointerCapture(e.pointerId);
    updateJoy(e.clientX, e.clientY);
  });
  touchPad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== joyPointerId) return;
    e.stopPropagation();
    updateJoy(e.clientX, e.clientY);
  });
  const resetJoy = (e) => {
    if (e.pointerId !== joyPointerId) return;
    joyPointerId = null;
    joyX = 0;
    joyY = 0;
    touchKnob.style.transform = 'translate(0px, 0px)';
  };
  touchPad.addEventListener('pointerup', resetJoy);
  touchPad.addEventListener('pointercancel', resetJoy);

  function estimateTextureMemoryMB() {
    const seen = new Set();
    let texBytes = 0;
    const addTex = (t) => {
      if (!t || seen.has(t)) return;
      seen.add(t);
      const img = t.image;
      let w = img?.width || img?.naturalWidth || 0;
      let h = img?.height || img?.naturalHeight || 0;
      if (!w || !h) return;
      const bpp = (t.type === THREE.HalfFloatType) ? 8 : (t.type === THREE.FloatType ? 16 : 4);
      const mip = (t.generateMipmaps !== false) ? 1.333 : 1.0;
      texBytes += w * h * bpp * mip;
    };
    scene.traverse((o) => {
      const mList = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mList) {
        for (const k of ['map', 'normalMap', 'roughnessMap', 'bumpMap', 'emissiveMap', 'alphaMap', 'metalnessMap']) addTex(m[k]);
      }
    });
    for (const u of Object.values(SHARED_UNIFORMS)) {
      if (u?.value?.isTexture) addTex(u.value);
    }
    const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rtBytes =
      (sz.x * sz.y * (8 + 4)) * 2 +
      (Math.floor(sz.x / 2) * Math.floor(sz.y / 2) * 8) +
      (1024 * 1024 * (8 + 4)) * 3 +
      (4096 * 4096 * (4 + 4)) +
      (256 * 256 * 6 * 8 * 1.333) * 2;
    return {
      sceneTexturesCount: seen.size,
      sceneTexturesMB: +(texBytes / (1024 * 1024)).toFixed(2),
      renderTargetsMB: +(rtBytes / (1024 * 1024)).toFixed(2),
      totalTextureVramMB: +((texBytes + rtBytes) / (1024 * 1024)).toFixed(2),
    };
  }

  function benchmark(nFrames = 12) {
    applyState();
    for (let i = 0; i < 2; i++) pipeline.render(state, effects, waterSys);
    const times = [];
    let lastCalls = 0, lastTris = 0;
    const prevAutoReset = renderer.info.autoReset;
    renderer.info.autoReset = false;
    for (let i = 0; i < nFrames; i++) {
      renderer.info.reset();
      const t0 = performance.now();
      pipeline.render(state, effects, waterSys);
      times.push(performance.now() - t0);
      lastCalls = renderer.info.render.calls;
      lastTris = renderer.info.render.triangles;
    }
    renderer.info.autoReset = prevAutoReset;
    times.sort((a, b) => a - b);
    const meanMs = times.reduce((a, b) => a + b, 0) / times.length;
    const p50Ms = times[Math.floor(times.length * 0.5)];
    const p95Ms = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
    const mem = estimateTextureMemoryMB();
    return {
      frames: nFrames,
      fps: +(1000 / Math.max(0.01, meanMs)).toFixed(1),
      meanMs: +meanMs.toFixed(2),
      p50Ms: +p50Ms.toFixed(2),
      p95Ms: +p95Ms.toFixed(2),
      drawCalls: lastCalls,
      renderedTris: lastTris,
      totalSceneTris: arch.stats.totalTris,
      geometries: renderer.info.memory.geometries,
      rendererTextures: renderer.info.memory.textures,
      ...mem,
      resolution: `${window.innerWidth}x${window.innerHeight}`,
    };
  }

  // Diagnostic API for automated verification & walkthrough tests
  window.azure = {
    refreshProbes() {
      if (!isCaptureMode || !paused || (state!==0 && state!==1)) throw new Error('Use a still endpoint');
      renderer.shadowMap.needsUpdate=true;
      updateSteel(state,true);
    },
    // Offline capture can sample the same transition without frame timing jitter.
    renderAt(progress,seconds) {
      if (!isCaptureMode || !paused) throw new Error('Use ?capture&still');
      state=THREE.MathUtils.clamp(progress,0,1);
      SHARED_UNIFORMS.uTime.value=seconds;
      renderer.shadowMap.needsUpdate=true;
      drawScene(true);
    },
    setState,setWeather,
    setCameraPreset,
    setFree,
    setNavMode,
    effects,
    toggleBounce: () => { effects.bounce = !effects.bounce; updateBounceUI(); },
    saveScreenshot,
    pinIssue: buildPinReport,
    lookAt: (x, y, z) => {
      camera.lookAt(x, y, z);
      camera.updateMatrixWorld(true);
      alignAngles();
    },
    stepWalk: (fwd = 0, right = 0, dt = 0.25) => {
      navMode = 'walk';
      joyY = -fwd; joyX = right;
      for (let i = 0; i < 6; i++) moveNav(dt / 6);
      joyX = 0; joyY = 0;
      return { x: +camera.position.x.toFixed(2), y: +camera.position.y.toFixed(2), z: +camera.position.z.toFixed(2) };
    },
    benchmark,
    metrics: () => ({
      renderSize:pipeline.postMat.uniforms.uResolution.value.toArray(),
      totalTris: arch.stats.totalTris,
      uv2Charts: arch.atlasInfo.count,
      drawCalls: renderer.info.render.calls,
      renderedTris: renderer.info.render.triangles,
      bakedGI: SHARED_UNIFORMS.uHasBakedGI.value > 0.5,
      bounceOn: effects.bounce,
      state: targetState ? 'ruin' : '1986',
      camera: currentCamera,
      navMode,
      pos: [+camera.position.x.toFixed(2), +camera.position.y.toFixed(2), +camera.position.z.toFixed(2)],
    }),
    scene,
    camera,
  };

  patchShaderMaterials(scene);
  if (xrPreview) { setDirectDisplay(THREE, renderer, true); effects.reflection = false; }
  let desktopReflection = effects.reflection;
  xrSys = createXR(THREE, renderer, scene, camera, {
    preview: xrPreview,
    getYaw: () => yaw,
    floorAt: (x, z) => getFloorYAt(x, z),
    collide: (pos, px, pz) => resolveWalkCollision(pos, px, pz),
    toggleState: () => setState(targetState ? 0 : 1),
    toggleBounce: () => { effects.bounce = !effects.bounce; updateBounceUI(); },
    onStart: () => {
      // Screen-space planar reflections assume one projection; off until made stereo-correct.
      desktopReflection = effects.reflection;
      effects.reflection = false;
      navMode = 'walk';
      renderer.shadowMap.needsUpdate = true;
      renderer.setAnimationLoop(renderFrame);
    },
    onEnd: () => {
      renderer.setAnimationLoop(null);
      effects.reflection = xrPreview ? false : desktopReflection;
      alignAngles();
      pitch = 0;
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
      lastNow = performance.now();
      resize();
      requestAnimationFrame(renderFrame);
    },
  });

  setCameraPreset(currentCamera, !isCaptureMode);
  applyPoseFromURL();
  setState(targetState, true);
  if (isCaptureMode) document.body.classList.add('capture');
  resize();
  applyState();
  requestAnimationFrame(renderFrame);
} catch (err) {
  console.error(err);
  window.__AZURE_ERROR__ = String(err.stack || err);
  $('loading').innerHTML = `<div class="error">WebGL2 Init Error:<br>${String(err.message || err).replace(/[<>]/g, '')}</div>`;
}
