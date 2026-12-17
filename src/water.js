// Azure Pool v3 — Physically Driven Rippled Pool Water, True Planar Reflections & Drainage-Derived Low-Point Puddles
// 1. Pool water surface uses a physically driven multi-source ripple field (wind gusts from the 6 North portholes,
//    submerged circulation return jets, floating lane-buoy interference, basin seiche swells) identical to materials.js
//    and the fixed-time CUDA bake. Runtime reflections, refraction and caustics share one animated field.
// 2. Ruin puddles are derived from physical floor micro-topography (deck slope toward overflow gutter, slab joints,
//    broken-porthole rainwater trickle lines, ladder/block drip points, foot-traffic wear paths, basin drain lows & coves)
//    with irregular thin edges and pure clear-water Fresnel planar reflections of the real scene (ZERO ovals/decals!).

import { SPEC, normalize3 } from './spec.js';
import { SHARED_UNIFORMS } from './materials.js';
import { POOL_WAVE_GLSL, DRAINAGE_TOPOGRAPHY_GLSL } from './water_fields.js';

export function createWaterSystem(THREE) {
  const makeRT = (sz) => new THREE.WebGLRenderTarget(sz, sz, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
    depthBuffer: true,
  });
  const reflMainRT = makeRT(1024); // 1986 waterY=0.0 OR Ruin shallow basin y=-1.376
  const reflDeepRT = makeRT(1024); // Ruin deep basin y=-4.472 (crisp reflections of portholes & skylight!)
  const reflDeckRT = makeRT(1024); // BOTH states wet deck margins & drainage deck puddles y=0.30!

  // Opaque scene before water, sampled at the Snell-bent ray's basin intersection.
  const transmissionRT = makeRT(1024);
  transmissionRT.depthTexture = new THREE.DepthTexture(1024, 1024);
  transmissionRT.depthTexture.type = THREE.FloatType;
  const transmissionVP = new THREE.Matrix4();
  const bufferSize = new THREE.Vector2();

  const dummyBlack = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  dummyBlack.needsUpdate = true;

  const mirrorCam = new THREE.PerspectiveCamera();
  const clipPlane = new THREE.Plane();
  const qVec = new THREE.Vector4();
  const projMat = new THREE.Matrix4();
  const lookDir = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const targetPt = new THREE.Vector3();
  const planeNorm = new THREE.Vector3(0, 1, 0);

  function renderPlanarReflection(renderer, scene, mainCam, planeY, targetRT, hideMeshes) {
    const prevVis = hideMeshes.map((m) => m.visible);
    for (const m of hideMeshes) m.visible = false;

    const prevDeckMap = SHARED_UNIFORMS.uDeckReflMap.value;
    const prevDeckOn = SHARED_UNIFORMS.uDeckReflOn.value;
    SHARED_UNIFORMS.uDeckReflMap.value = dummyBlack;
    SHARED_UNIFORMS.uDeckReflOn.value = 0.0;

    // Exact right-handed mirror camera across horizontal plane Y = planeY (preserves +X NDC, flips Y NDC)
    mirrorCam.copy(mainCam);
    mirrorCam.position.set(mainCam.position.x, 2.0 * planeY - mainCam.position.y, mainCam.position.z);
    mainCam.getWorldDirection(lookDir);
    lookDir.y = -lookDir.y;
    upVec.set(0, 1, 0).applyQuaternion(mainCam.quaternion);
    upVec.set(-upVec.x, upVec.y, -upVec.z);
    mirrorCam.up.copy(upVec);
    targetPt.copy(mirrorCam.position).add(lookDir);
    mirrorCam.lookAt(targetPt);
    mirrorCam.updateMatrixWorld(true);
    mirrorCam.projectionMatrix.copy(mainCam.projectionMatrix);

    // Oblique near-plane clipping (Lengyel)
    clipPlane.set(planeNorm, -planeY + 0.015);
    clipPlane.applyMatrix4(mirrorCam.matrixWorldInverse);
    projMat.copy(mirrorCam.projectionMatrix);
    const clipV = new THREE.Vector4(clipPlane.normal.x, clipPlane.normal.y, clipPlane.normal.z, clipPlane.constant);
    qVec.x = (Math.sign(clipV.x) + projMat.elements[8]) / projMat.elements[0];
    qVec.y = (Math.sign(clipV.y) + projMat.elements[9]) / projMat.elements[5];
    qVec.z = -1.0;
    qVec.w = (1.0 + projMat.elements[10]) / projMat.elements[14];
    clipV.multiplyScalar(2.0 / clipV.dot(qVec));
    projMat.elements[2] = clipV.x;
    projMat.elements[6] = clipV.y;
    projMat.elements[10] = clipV.z + 1.0;
    projMat.elements[14] = clipV.w;
    mirrorCam.projectionMatrix.copy(projMat);

    const prevRT = renderer.getRenderTarget();
    const prevAuto = renderer.shadowMap.autoUpdate;
    const prevNeeds = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    renderer.setRenderTarget(targetRT);
    renderer.clear();
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(prevRT);
    renderer.shadowMap.autoUpdate = prevAuto;
    renderer.shadowMap.needsUpdate = prevNeeds;

    SHARED_UNIFORMS.uDeckReflMap.value = prevDeckMap;
    SHARED_UNIFORMS.uDeckReflOn.value = prevDeckOn;
    for (let i = 0; i < hideMeshes.length; i++) hideMeshes[i].visible = prevVis[i];
  }

  // 1. 1986 CRYSTAL-CLEAR RIPPLED TURQUOISE POOL WATER SURFACE (25.0 x 12.5m at Y = 0.0)
  const waterGeo = new THREE.PlaneGeometry(SPEC.pool.length, SPEC.pool.width, 112, 56);
  waterGeo.rotateX(-Math.PI * 0.5);
  waterGeo.translate(
    0.5 * (SPEC.pool.xMin + SPEC.pool.xMax),
    SPEC.hall.waterY,
    0.5 * (SPEC.pool.zMin + SPEC.pool.zMax)
  );

  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      tReflection: { value: reflMainRT.texture },
      tTransmission: { value: transmissionRT.texture },
      tTransmissionDepth: { value: transmissionRT.depthTexture },
      uTransmissionVP: { value: transmissionVP },
      uPoolBounds: { value: new THREE.Vector4(SPEC.pool.xMin, SPEC.pool.xMax, SPEC.pool.zMin, SPEC.pool.zMax) },
      uPoolProfile: { value: new THREE.Vector4(SPEC.pool.depthWest, SPEC.pool.depthEast, SPEC.pool.slopeStartX, SPEC.pool.slopeEndX) },
      uPort: { value: new THREE.Vector2(SPEC.portholes.radius, SPEC.portholes.centerY) },
      uTime: SHARED_UNIFORMS.uTime,
      uVariant: SHARED_UNIFORMS.uVariant,
      uSunTo: { value: new THREE.Vector3(...normalize3(SPEC.lighting.inuse.sunTo)) },
      uSunColor: { value: new THREE.Vector3(...SPEC.lighting.inuse.sunColor) },
      uReflectOn: { value: 1.0 },
      uNear: { value: 0.12 },
      uFar: { value: 260.0 },
    },
    vertexShader: /* glsl */`
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec4 vClipPos;
      ${POOL_WAVE_GLSL}
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        wp.y += poolWaveH(wp.xz, uTime);
        vWorldPos = wp.xyz;
        vClipPos = projectionMatrix * viewMatrix * wp;
        gl_Position = vClipPos;
      }
    `,
    fragmentShader: /* glsl */`
      uniform sampler2D tReflection;
      uniform sampler2D tTransmission;
      uniform sampler2D tTransmissionDepth;
      uniform mat4 uTransmissionVP;
      uniform vec4 uPoolBounds;
      uniform vec4 uPoolProfile;
      uniform vec2 uPort;
      uniform float uTime;
      uniform float uVariant;
      uniform vec3 uSunTo;
      uniform vec3 uSunColor;
      uniform float uReflectOn;
      uniform float uNear;
      uniform float uFar;
      varying vec3 vWorldPos;
      varying vec4 vClipPos;
      ${POOL_WAVE_GLSL}

      float sstep(float a, float b, float x) {
        float t = clamp((x - a) / (b - a), 0.0, 1.0);
        return t * t * (3.0 - 2.0 * t);
      }

      float linDepth(float d) {
        float z = d * 2.0 - 1.0;
        return (2.0 * uNear * uFar) / max(0.0001, (uFar + uNear - z * (uFar - uNear)));
      }

      float floorHeight(float x) {
        return -mix(uPoolProfile.x, uPoolProfile.y,
          clamp((x-uPoolProfile.z)/(uPoolProfile.w-uPoolProfile.z), 0.0, 1.0));
      }

      // Exact Snell-bent view ray intersection with piecewise sloping basin/walls (meters),
      // using linearized view-space depth comparison so foreground coping/ladders never bleed
      // while refracted basin tiles & lane lines distort crisply across the entire pool!
      vec3 transmittedBasin(vec3 ray, vec2 screenUV, out float pathLength) {
        float wallT = 100.0;
        if (abs(ray.x) > 0.0001) wallT = min(wallT,
          ((ray.x > 0.0 ? uPoolBounds.y : uPoolBounds.x)-vWorldPos.x)/ray.x);
        if (abs(ray.z) > 0.0001) wallT = min(wallT,
          ((ray.z > 0.0 ? uPoolBounds.w : uPoolBounds.z)-vWorldPos.z)/ray.z);
        float lo = 0.0;
        float hi = min(max(wallT, 0.0), (uPoolProfile.y + vWorldPos.y)/max(0.1, -ray.y));
        for (int i = 0; i < 12; i++) {
          float mid = (lo+hi)*0.5;
          vec3 p = vWorldPos + ray*mid;
          if (p.y > floorHeight(p.x)) lo = mid; else hi = mid;
        }
        pathLength = hi;
        vec3 hit = vWorldPos + ray*hi;
        vec4 clip = uTransmissionVP * vec4(hit, 1.0);
        vec3 projected = clip.xyz / clip.w * 0.5 + 0.5;
        float valid = step(0.002, projected.x)*step(projected.x, 0.998)
                    * step(0.002, projected.y)*step(projected.y, 0.998)*step(0.0, clip.w);
        vec2 pUV = clamp(projected.xy, 0.002, 0.998);
        float sceneD = linDepth(texture2D(tTransmissionDepth, pUV).r);
        float waterD = linDepth(gl_FragCoord.z);
        // Reject ONLY genuine foreground occluders strictly IN FRONT of the water surface (coping, starting blocks, ladders)
        // while keeping every refracted underwater basin/wall sample valid!
        valid *= smoothstep(waterD - 0.12, waterD + 0.06, sceneD);
        vec3 original = texture2D(tTransmission, screenUV).rgb;
        vec3 bent = texture2D(tTransmission, pUV).rgb;
        return mix(original, bent, valid);
      }

      void main() {
        float waveCaustic = 0.0;
        vec3 N = poolWaveNormalAndCaustic(vWorldPos.xz, uTime, waveCaustic);

        vec3 V = normalize(cameraPosition - vWorldPos);
        float NdotV = max(dot(N, V), 0.02);
        float fresnel = 0.02037 + 0.97963 * pow(1.0 - NdotV, 5.0);

        // Physically driven ripple reflection breakup (breaks reflections of portholes, forest, lamps & mosaic into vivid liquid bands!)
        vec2 ndc = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
        vec2 reflUV = clamp(vec2(ndc.x, 1.0 - ndc.y) + N.xz * vec2(0.145, 0.215), vec2(0.004), vec2(0.996));
        vec3 reflCol = texture2D(tReflection, reflUV).rgb * uReflectOn;

        vec3 ray = refract(-V, N, 1.0 / 1.333);
        float opticalPath = 0.0;
        vec3 transmitted = transmittedBasin(ray, ndc, opticalPath);
        // Crystal-clear Soviet jewel-turquoise Beer-Lambert absorption (luminous clear water, never dark/oily!)
        vec3 beer = exp(-vec3(0.42, 0.056, 0.045) * opticalPath);
        vec3 scatter = vec3(0.012, 0.275, 0.270);
        vec3 bodyCol = transmitted * beer + scatter * (1.0 - beer);

        // Sun specular sparkles dancing strictly on sunlit wave crests beneath the North windows (+ Variant B skylight)!
        vec3 L = normalize(-uSunTo);
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 320.0) * 6.8 + pow(max(dot(N, H), 0.0), 48.0) * 0.42;
        float tHit = vWorldPos.z / max(0.05, uSunTo.z);
        vec3 W = vWorldPos - uSunTo * tHit;
        float portVis = 0.0;
        if (uVariant < 0.5) {
          for (int i = 0; i < 6; i++) {
            float cx = 4.5 + float(i) * 5.4;
            float inR = sstep(1.78, 1.62, abs(W.x - cx)) * sstep(1.18, 1.28, W.y) * sstep(4.18, 4.02, W.y);
            float inA = sstep(1.78, 1.62, length(vec2(W.x - cx, W.y - 4.10))) * sstep(4.02, 4.16, W.y);
            portVis = max(portVis, max(inR, inA));
          }
        } else {
          for (int i = 0; i < 6; i++) {
            float cx = 4.5 + float(i) * 5.4;
            portVis = max(portVis, sstep(uPort.x - 0.02, uPort.x - 0.18, length(vec2(W.x - cx, W.y - uPort.y))));
          }
          // Overhead vault skylight strip sun glints on water
          float tSky = (12.00 - vWorldPos.y) / max(0.08, -uSunTo.y);
          vec3 S = vWorldPos - uSunTo * tSky;
          float inSk = sstep(4.45, 4.75, S.x) * sstep(31.55, 31.25, S.x)
                     * sstep(8.10, 8.38, S.z) * sstep(12.20, 11.92, S.z);
          portVis = max(portVis, inSk * 0.90);
        }
        vec3 sunGlint = uSunColor * spec * portVis;

        // Fresnel partitions reflected/transmitted energy once; clear jewel-turquoise water with crisp rippled reflections!
        vec3 col = mix(bodyCol, reflCol, fresnel * 0.54 * uReflectOn) + sunGlint;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.renderOrder = 2;

  // 2. DRAINAGE-DERIVED RUIN PUDDLE SURFACES (Deck & Basin — thin ragged organic edges, ZERO ovals!)
  const makeDrainageSurface = (x0, x1, z0, z1, yLevel, rt, isBasin, siltAlpha = 0.22, reflBoost = 1.24) => {
    const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0, 48, 48);
    geo.rotateX(-Math.PI * 0.5);
    geo.translate(0.5 * (x0 + x1), yLevel, 0.5 * (z0 + z1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        tReflection: { value: rt.texture },
        uTime: SHARED_UNIFORMS.uTime,
        uReflectOn: { value: 1.0 },
        uIsBasin: { value: isBasin ? 1.0 : 0.0 },
        uSiltAlpha: { value: siltAlpha },
        uReflBoost: { value: reflBoost },
      },
      vertexShader: /* glsl */`
        varying vec3 vWorldPos;
        varying vec4 vClipPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vClipPos = projectionMatrix * viewMatrix * wp;
          gl_Position = vClipPos;
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D tReflection;
        uniform float uTime;
        uniform float uReflectOn;
        uniform float uIsBasin;
        uniform float uSiltAlpha;
        uniform float uReflBoost;
        varying vec3 vWorldPos;
        varying vec4 vClipPos;
        ${DRAINAGE_TOPOGRAPHY_GLSL}

        void main() {
          float depth = uIsBasin > 0.5
            ? ruinBasinWaterDepth(vWorldPos.xz)
            : ruinDeckWaterDepth(vWorldPos.xz);
          // Thin organic meniscus edge — discards dry deck/basin tiles cleanly!
          float edgeMask = smoothstep(0.0, 0.055, depth);
          if (edgeMask < 0.01) discard;

          // Glass-still stagnant indoor rainwater puddles (ultra-subtle organic micro-draft only, zero artificial sine zigzags!)
          float microA = (drNoise(vWorldPos.xz * 2.4 + vec2(uTime * 0.08, 1.3)) - 0.5);
          float microB = (drNoise(vWorldPos.xz * 2.6 + vec2(4.7, -uTime * 0.07)) - 0.5);
          vec2 ripple = vec2(microA, microB) * mix(0.00018, 0.00045, smoothstep(0.0, 0.16, depth));
          vec3 N = normalize(vec3(ripple.x * 1.8, 1.0, ripple.y * 1.8));
          vec3 V = normalize(cameraPosition - vWorldPos);
          float NdotV = max(dot(N, V), 0.02);
          // Physical water dielectric Fresnel (n=1.333: F0 = 0.02 -> crisp grazing mirror, clear view of wet tiles from above!)
          float fresnel = 0.035 + 0.965 * pow(1.0 - NdotV, 3.8);

          vec2 ndc = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
          vec2 reflUV = clamp(vec2(ndc.x, 1.0 - ndc.y) + ripple, vec2(0.003), vec2(0.997));
          vec3 reflCol = texture2D(tReflection, reflUV).rgb * uReflectOn * uReflBoost;

          float depthCore = smoothstep(0.0, 0.10, depth);
          // Clear rainwater puddle over wet ceramic tiles (INTERVENE #41: NEVER black oil!):
          // Transparent clear-water tint lets real wet tiles show through at steep angles while grazing Fresnel reflects architecture!
          float sediment = uSiltAlpha * depthCore;
          vec3 waterTint = vec3(0.10, 0.15, 0.15);
          float reflW = clamp(fresnel * 1.05, 0.05, 0.90);
          vec3 col = mix(waterTint, reflCol, clamp(reflW / max(0.001, reflW + sediment * 0.55), 0.0, 1.0));
          // Delicate crisp meniscus highlight right at organic puddle shoreline edge
          float meniscus = smoothstep(0.0, 0.016, depth) * smoothstep(0.042, 0.010, depth);
          col += (reflCol * 0.16 + vec3(0.018, 0.022, 0.022)) * meniscus;
          float alpha = edgeMask * clamp(reflW * 0.94 + sediment * (1.0 - reflW * 0.65), 0.0, 0.92);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 2;
    return m;
  };

  // Continuous topography-driven CLEAR rainwater puddle sheets (strictly where ruinDeckWaterDepth / ruinBasinWaterDepth > 0!)
  const puddleDeckFull = makeDrainageSurface(0.2, 35.8, 0.2, 19.8, SPEC.hall.deckY + 0.004, reflDeckRT, false, 0.14, 1.18);
  const puddleShallow  = makeDrainageSurface(SPEC.pool.xMin + 0.02, SPEC.pool.slopeStartX - 0.01, SPEC.pool.zMin + 0.03, SPEC.pool.zMax - 0.03, -SPEC.pool.depthWest + 0.020, reflMainRT, true, 0.16, 1.24);
  const puddleDeep     = makeDrainageSurface(SPEC.pool.slopeEndX + 0.01, SPEC.pool.xMax - 0.02, SPEC.pool.zMin + 0.03, SPEC.pool.zMax - 0.03, -SPEC.pool.depthEast + 0.022, reflDeepRT, true, 0.20, 1.32);

  const ruinPuddles = [puddleDeckFull, puddleShallow, puddleDeep];

  SHARED_UNIFORMS.uDeckReflMap.value = reflDeckRT.texture;
  SHARED_UNIFORMS.uDeckReflOn.value = 1.0;

  return {
    waterMesh,
    ruinPuddles,
    allMeshes: [waterMesh, ...ruinPuddles],
    update(renderer, scene, mainCam, ruinBlend, reflectEnabled) {
      const reflFlag = reflectEnabled ? 1.0 : 0.0;
      waterMat.uniforms.uReflectOn.value = reflFlag;
      for (const p of ruinPuddles) p.material.uniforms.uReflectOn.value = reflFlag;

      const isInUse = ruinBlend < 0.5;
      waterMesh.visible = isInUse;
      for (const p of ruinPuddles) p.visible = !isInUse;

      SHARED_UNIFORMS.uDeckReflMap.value = reflectEnabled ? reflDeckRT.texture : dummyBlack;
      SHARED_UNIFORMS.uDeckReflOn.value = reflFlag;

      const allHide = [waterMesh, ...ruinPuddles];
      if (isInUse) {
        waterMat.uniforms.uNear.value = mainCam.near;
        waterMat.uniforms.uFar.value = mainCam.far;
        renderer.getDrawingBufferSize(bufferSize);
        if (transmissionRT.width !== bufferSize.x || transmissionRT.height !== bufferSize.y)
          transmissionRT.setSize(bufferSize.x, bufferSize.y);
        transmissionVP.multiplyMatrices(mainCam.projectionMatrix, mainCam.matrixWorldInverse);
        const previousRT = renderer.getRenderTarget();
        const visibility = allHide.map(m => m.visible);
        allHide.forEach(m => { m.visible = false; });
        renderer.setRenderTarget(transmissionRT);
        renderer.clear();
        renderer.render(scene, mainCam);
        renderer.setRenderTarget(previousRT);
        allHide.forEach((m, i) => { m.visible = visibility[i]; });
      }
      if (!reflectEnabled) return;
      if (isInUse) {
        renderPlanarReflection(renderer, scene, mainCam, SPEC.hall.waterY, reflMainRT, allHide);
        renderPlanarReflection(renderer, scene, mainCam, SPEC.hall.deckY, reflDeckRT, allHide);
      } else {
        renderPlanarReflection(renderer, scene, mainCam, SPEC.hall.deckY, reflDeckRT, allHide);
        renderPlanarReflection(renderer, scene, mainCam, -SPEC.pool.depthWest + 0.020, reflMainRT, allHide);
        renderPlanarReflection(renderer, scene, mainCam, -SPEC.pool.depthEast + 0.022, reflDeepRT, allHide);
      }
    },
  };
}
