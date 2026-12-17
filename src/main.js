// Azure Pool v3 — Walkable Photorealistic Physics-First Browser Scene
// Two states, same geometry, separated RTX 5090 CUDA baked GI (G key toggles Bounce light),
// true planar water/puddle reflections, shadow-map volumetric sunlight raymarching,
// grounded WASD + Mouse Look + Dual-Zone Touch navigation & in-scene point-and-fix coordinates.

import * as THREE from 'three';
import { SPEC, poolFloorY } from './spec.js';
import { buildArchitecture, batchArchitecture } from './architecture.js';
import { createMaterials, attachSwayingLeafShadows, SHARED_UNIFORMS, getPendingTextures } from './materials.js';
import { createWaterSystem } from './water.js';
import { createSkyAndLights, createPostPipeline } from './effects.js';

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

  const camSpecA = SPEC.cameras.A;
  const camera = new THREE.PerspectiveCamera(camSpecA.fov, window.innerWidth / window.innerHeight, 0.12, 260);

  // Build materials, shared architecture & exterior silver birch forest
  const { mats, leafMap } = createMaterials(THREE);
  const arch = buildArchitecture(THREE, mats);
  batchArchitecture(THREE, arch);
  scene.add(arch.root);
  attachSwayingLeafShadows(THREE, arch.foliageMeshes, leafMap);

  // Physical sky, directional sun (4096 shadow map), Sputnik lights, planar water/puddles, post pipeline
  const lightRig = createSkyAndLights(THREE, scene, arch.lampPositions);
  const waterSys = createWaterSystem(THREE);
  scene.add(...waterSys.allMeshes);
  const pipeline = createPostPipeline(THREE, renderer, scene, camera, lightRig);

  // Interactive & capture state
  const isCaptureMode = params.has('capture');
  let targetState = params.get('state') === 'ruin' ? 1 : 0;
  let state = targetState;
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
    const c = SPEC.cameras[name] || SPEC.cameras.A;
    camera.fov = c.fov || 56;
    camera.position.set(c.pos[0], c.pos[1], c.pos[2]);
    camera.up.set(0, 1, 0);
    camera.lookAt(c.lookAt[0], c.lookAt[1], c.lookAt[2]);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    currentCamera = name;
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
    $('stateTitle').textContent = targetState ? '午後斜陽與乾涸池底' : '尚未消失的未來';
    $('stateDesc').textContent = targetState
      ? 'WASD 行走（可走入乾池與南側走廊）· 拖曳環視 · I 標記問題座標'
      : 'WASD 沿泳池甲板行走 · 滑鼠拖曳環視（雙擊鎖定準星）· G 切換反彈光';
    // If switching back to 1986 while walking inside the pool basin, pop visitor safely onto South deck!
    if (!targetState && navMode === 'walk' && isInsidePool(camera.position.x, camera.position.z, 0.25)) {
      camera.position.z = SPEC.pool.zMax + 0.85;
      camera.position.y = SPEC.hall.deckY + EYE_HEIGHT;
    }
  }

  function resize() {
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
    SHARED_UNIFORMS.uBounceOn.value = effects.bounce ? 1.0 : 0.0;
    SHARED_UNIFORMS.uCausticsOn.value = effects.caustics ? 1.0 : 0.0;

    arch.stateGroups.inuse.visible = state < 0.5;
    arch.stateGroups.ruin.visible = state >= 0.5;

    lightRig.update(state, mats.lampGlobe);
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
    if (targetState >= 0.5 && isInsidePool(x, z, -0.05)) {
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

    if (pos.z > 19.45) {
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
    if (targetState < 0.5) {
      pushOutAABB(pos, SPEC.pool.xMin, SPEC.pool.xMax, SPEC.pool.zMin, SPEC.pool.zMax, 0.38);
    }

    // 3. Simple furniture / diving-tower AABBs (only when near deck height)
    if (pos.y > -0.2 && pos.z < 19.8) {
      // Diving tower concrete base (SE corner)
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
    if (navMode === 'anchor') return;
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
    const q = `?state=${st}&pos=${px},${py},${pz}&yaw=${yw}&pitch=${pt}&bounce=${bnc}`;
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

  function renderFrame(now = performance.now()) {
    const realDt = Math.max(0, (now - lastNow) / 1000);
    const dt = Math.min(realDt, 0.07);
    lastNow = now;
    if (!paused) animationTime += dt;
    SHARED_UNIFORMS.uTime.value = animationTime;

    state = THREE.MathUtils.damp(state, targetState, 3.0, dt);
    if (Math.abs(state - targetState) < 0.001) state = targetState;

    moveNav(dt);
    const texReady = getPendingTextures() === 0;
    if (renderCount < 5 || (texReady && settledFrames < 3) || (!paused && renderCount % 6 === 0)) {
      renderer.shadowMap.needsUpdate = true;
    }

    applyState();
    pipeline.render(state, effects, waterSys);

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
      const giMode = SHARED_UNIFORMS.uHasBakedGI.value > 0.5 ? 'RTX5090 BAKED GI' : 'ANALYTICAL GI';
      $('metrics').textContent =
        `${giMode} · BOUNCE ${effects.bounce ? 'ON' : 'OFF'}\n` +
        `${fps.toFixed(1)} FPS · ${arch.stats.totalTris.toLocaleString()} tris · UV2 ${arch.atlasInfo.count} charts\n` +
        `CAM ${currentCamera} · ${window.innerWidth}×${window.innerHeight}`;
    }

    if (texReady && settledFrames >= 4 && !window.__AZURE_ERROR__) {
      $('loading').style.display = 'none';
      window.__AZURE_READY__ = true;
      if (isCaptureMode && paused && settledFrames >= 6) return;
    }
    requestAnimationFrame(renderFrame);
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
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    keys.add(e.code);
    if (e.repeat) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    if (e.code === 'Digit1') setState(0);
    if (e.code === 'Digit2') setState(1);
    if (e.code === 'Tab') { e.preventDefault(); setState(targetState ? 0 : 1); }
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
    setState,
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
