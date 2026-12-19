// Azure Pool — WebXR (Quest 3) mode.
// VR renders the scene straight into the headset framebuffer: the screen-space
// post pipeline (GTAO, volumetric shafts, bloom) is skipped and its ACES curve
// moves into every material via renderer.toneMapping = CustomToneMapping.
// Left stick walks (with the same collision as desktop WALK), right stick snap-turns,
// A toggles 1986 / ruin, B toggles bounce GI.

import { ShaderChunk } from 'three';
import { VRButton } from 'three/examples/jsm/webxr/VRButton.js';

// Same Narkowicz ACES fit as the desktop composite pass (effects.js acesFilm).
ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(
  'vec3 CustomToneMapping( vec3 color ) { return color; }',
  `vec3 CustomToneMapping( vec3 color ) {
    vec3 x = toneMappingExposure * color;
    return saturate( ( x * ( 2.51 * x + 0.03 ) ) / ( x * ( 2.43 * x + 0.59 ) + 0.14 ) );
  }`
);

// Hand-written ShaderMaterials (sky, water, puddles, reeded glass) end in raw HDR.
// Wrap their main() so they pick up the renderer's tone mapping + output colour space.
// Both chunks are no-ops on the desktop path (NoToneMapping, linear output, render targets).
export function patchShaderMaterials(root) {
  root.traverse((obj) => {
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || !m.isShaderMaterial || m.isRawShaderMaterial || m.userData.xrPatched) continue;
      const re = /void\s+main\s*\(\s*(void)?\s*\)/;
      if (!re.test(m.fragmentShader)) continue;
      m.fragmentShader = m.fragmentShader.replace(re, 'void azureMain()') +
        '\nvoid main() {\n  azureMain();\n  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n}\n';
      m.userData.xrPatched = true;
      m.needsUpdate = true;
    }
  });
}

export function setDirectDisplay(THREE, renderer, on) {
  renderer.toneMapping = on ? THREE.CustomToneMapping : THREE.NoToneMapping;
  renderer.outputColorSpace = on ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
}

export function createXR(THREE, renderer, scene, camera, hooks) {
  const rig = new THREE.Group();
  rig.name = 'xrRig';
  scene.add(rig);

  const UP = new THREE.Vector3(0, 1, 0);
  const head = new THREE.Vector3();
  const next = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const right = new THREE.Vector3();
  const vel = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const prevButtons = {};
  let snapReady = true;

  const sys = { active: false, rig, update };

  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');
  renderer.xr.setFoveation(1);

  if (navigator.xr?.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
      if (!ok) return;
      const btn = VRButton.createButton(renderer);
      btn.style.zIndex = '50';
      document.body.appendChild(btn);
    }).catch(() => {});
  }

  renderer.xr.addEventListener('sessionstart', () => {
    camera.updateMatrixWorld(true);
    const p = camera.position;
    rig.position.set(p.x, hooks.floorAt(p.x, p.z), p.z);
    rig.rotation.set(0, hooks.getYaw(), 0);
    rig.add(camera);
    camera.position.set(0, 0, 0);
    camera.quaternion.identity();
    vel.set(0, 0, 0);
    sys.active = true;
    setDirectDisplay(THREE, renderer, true);
    hooks.onStart();
  });

  renderer.xr.addEventListener('sessionend', () => {
    camera.getWorldPosition(head);
    camera.getWorldQuaternion(quat);
    scene.add(camera);
    camera.position.copy(head);
    camera.quaternion.copy(quat);
    camera.updateMatrixWorld(true);
    sys.active = false;
    setDirectDisplay(THREE, renderer, hooks.preview);
    hooks.onEnd();
  });

  function edge(key, pressed) {
    const was = prevButtons[key];
    prevButtons[key] = pressed;
    return pressed && !was;
  }

  function update(dt) {
    const session = renderer.xr.getSession();
    if (!session) return;
    let mx = 0, my = 0, turn = 0;
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      const ax = gp.axes;
      const x = ax.length >= 4 ? ax[2] : (ax[0] || 0);
      const y = ax.length >= 4 ? ax[3] : (ax[1] || 0);
      if (src.handedness === 'left') {
        mx = x; my = y;
      } else if (src.handedness === 'right') {
        turn = x;
        if (edge('A', !!gp.buttons[4]?.pressed)) hooks.toggleState();
        if (edge('B', !!gp.buttons[5]?.pressed)) hooks.toggleBounce();
      }
    }
    const dz = (v) => (Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85);
    mx = dz(mx); my = dz(my);

    // Head-relative smooth locomotion, ground-plane only.
    camera.getWorldPosition(head);
    camera.getWorldQuaternion(quat);
    fwd.set(0, 0, -1).applyQuaternion(quat);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    right.crossVectors(fwd, UP).normalize();
    const target = new THREE.Vector3().addScaledVector(fwd, -my).addScaledVector(right, mx);
    if (target.lengthSq() > 1) target.normalize();
    target.multiplyScalar(2.2);
    vel.x = THREE.MathUtils.damp(vel.x, target.x, 10, dt);
    vel.z = THREE.MathUtils.damp(vel.z, target.z, 10, dt);

    next.copy(head);
    next.x += vel.x * dt;
    next.z += vel.z * dt;
    // Collision also corrects physical room-scale steps through walls / into the 1986 pool.
    hooks.collide(next, head.x, head.z);
    rig.position.x += next.x - head.x;
    rig.position.z += next.z - head.z;
    rig.position.y = THREE.MathUtils.damp(rig.position.y, hooks.floorAt(next.x, next.z), 6, dt);

    // 30° snap turn about the head.
    if (Math.abs(turn) > 0.7 && snapReady) {
      snapReady = false;
      const ang = -Math.sign(turn) * Math.PI / 6;
      rig.position.sub(next).applyAxisAngle(UP, ang).add(next);
      rig.rotation.y += ang;
    } else if (Math.abs(turn) < 0.3) {
      snapReady = true;
    }
  }

  return sys;
}
