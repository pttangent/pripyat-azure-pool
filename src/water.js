import {impactGLSL} from './weather.js';
import {poolSunField} from './solar.js';
import {basinLevel} from './lane_ropes.js';
import { leaks as sources } from './drainage.js';
// Azure Pool v3 — Physically Driven Rippled Pool Water, True Planar Reflections & Drainage-Derived Low-Point Puddles
// 1. Pool water surface uses a physically driven multi-source ripple field (wind gusts from the 6 North portholes,
//    submerged circulation return jets, floating lane-buoy interference, basin seiche swells) identical to materials.js
//    and the fixed-time CUDA bake. Runtime reflections, refraction and caustics share one animated field.
// 2. The two leak-fed basin films share their shoreline field with CUDA.

import { SPEC, vaultY } from './spec.js';
import { SHARED_UNIFORMS } from './materials.js';
import { POOL_WAVE_GLSL, DRAINAGE_TOPOGRAPHY_GLSL } from './water_fields.js';

export function createWaterSystem(THREE,lightRig) {
  // Missing panes in skylight bays 1 and 8 feed the two low points.
  const leaks = sources.map(({x,z,period,bay},i)=>{
    if (!SPEC.skylight.openBays.includes(bay)) throw new Error("Leak has no open bay");
    const bottom = i ? -SPEC.pool.depthEast+0.022 : -SPEC.pool.depthWest+0.020;
    const top = vaultY(z) + SPEC.skylight.curbHeight - 0.08;
    // One bead falling from a leaking bar and a short crown of secondary
    // droplets use the same impact time as the water normal field.
    const bead = new THREE.SphereGeometry(0.005,10,8);
    const dielectric = new THREE.MeshPhysicalMaterial({
      color:0xbad3d5,metalness:0,ior:1.333,roughness:0.045,
      transparent:true,opacity:0.58,depthWrite:false
    });
    const drop=new THREE.Mesh(bead,dielectric);
    drop.renderOrder=3;
    const spray=new THREE.InstancedMesh(bead,dielectric,9);
    spray.position.set(x,bottom,z);
    spray.frustumCulled=false;
    spray.renderOrder=3;
    return {x,z,period,bottom,top,drop,spray,flight:Math.sqrt(2*(top-bottom)/9.81),
            wave:new THREE.Vector3(x,z,0)};
  });
  const sprayTransform=new THREE.Object3D();
  const makeRT = (sz) => new THREE.WebGLRenderTarget(sz, sz, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
    depthBuffer: true,
  });
  const still=new URLSearchParams(location.search).has('still');
  const mirrorSize=still?1024:640;
  const reflMainRT = makeRT(mirrorSize); // 1986 waterY=0.0 OR Ruin shallow basin y=-1.376
  // A rippled reflected ray may cross many mirror texels per screen
  // pixel. Filter the footprint, keeping magnified details at level zero.
  reflMainRT.texture.generateMipmaps=true;
  reflMainRT.texture.minFilter=THREE.LinearMipmapLinearFilter;
  reflMainRT.depthTexture = new THREE.DepthTexture(mirrorSize,mirrorSize);
  reflMainRT.depthTexture.type = THREE.FloatType;
  const reflDeepRT = makeRT(mirrorSize); // Ruin deep basin y=-4.472 (crisp reflections of portholes & skylight!)
  const reflDeckRT = makeRT(mirrorSize); // BOTH states wet deck margins & drainage deck puddles y=0.30!

  // Opaque scene before water, sampled at the Snell-bent ray's basin intersection.
  const transmissionRT = makeRT(1024);
  transmissionRT.depthTexture = new THREE.DepthTexture(1024, 1024);
  transmissionRT.depthTexture.type = THREE.FloatType;
  const basinCamera = new THREE.PerspectiveCamera();
  const transmissionVP = new THREE.Matrix4();
  const bufferSize = new THREE.Vector2();

  const dummyBlack = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  dummyBlack.needsUpdate = true;

  const projectSun=poolSunField(THREE,lightRig,SPEC.pool,SHARED_UNIFORMS);
  const projectDeck=poolSunField(THREE,lightRig,SPEC.pool,SHARED_UNIFORMS,true);
  const frustum=new THREE.Frustum(),vp=new THREE.Matrix4(),box=new THREE.Box3();
  let fieldLevel, tick=0;
  // Each planar capture owns its original camera. Only reuse a recent
  // capture across small motions, with reprojection in the consumer.
  const history=new Map([reflMainRT,reflDeepRT,reflDeckRT].map(rt=>[rt,{
    time:-Infinity,eye:new THREE.Vector3(),rotation:new THREE.Quaternion(),
    projection:new THREE.Matrix4(),vp:new THREE.Matrix4()
  }]));
  SHARED_UNIFORMS.uDeckVP.value=history.get(reflDeckRT).vp;
  function needsMirror(rt,cam,phase,period,force){
    const h=history.get(rt),s=SHARED_UNIFORMS;
    const mode=[s.uRuin,s.uWet,s.uRain,s.uBounceOn,s.uCausticsOn].map(u=>u.value).join('/');
    const elapsed=s.uTime.value-h.time;
    if(!force && !still && !cam.isArrayCamera && tick%period!==phase &&
       h.mode===mode && elapsed>=0 && elapsed<.16 &&
       cam.position.distanceToSquared(h.eye)<.0121 &&
       Math.abs(cam.quaternion.dot(h.rotation))>.9997 &&
       h.projection.equals(cam.projectionMatrix))return false;
    h.mode=mode;h.time=s.uTime.value;
    h.eye.copy(cam.position);h.rotation.copy(cam.quaternion);
    h.projection.copy(cam.projectionMatrix);h.vp.copy(vp);
    return true;
  }
  function refreshSun(renderer,level){
    projectSun(renderer,level);
    fieldLevel=level;
  }
  const mirrorCam = new THREE.PerspectiveCamera();
  const clipPlane = new THREE.Plane();
  const qVec = new THREE.Vector4();
  const projMat = new THREE.Matrix4();
  const lookDir = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const targetPt = new THREE.Vector3();
  const planeNorm = new THREE.Vector3(0, 1, 0);

  function renderPlanarReflection(renderer, scene, mainCam, planeY, targetRT, hideMeshes, guard=1, refresh=false) {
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

    mirrorCam.projectionMatrix.elements[0] /= guard;
    mirrorCam.projectionMatrix.elements[5] /= guard;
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
    renderer.shadowMap.needsUpdate = refresh;
    renderer.setRenderTarget(targetRT);
    renderer.clear();
    renderer.render(scene, mirrorCam);
    renderer.setRenderTarget(prevRT);
    renderer.shadowMap.autoUpdate = prevAuto;
    renderer.shadowMap.needsUpdate = !refresh && prevNeeds;

    SHARED_UNIFORMS.uDeckReflMap.value = prevDeckMap;
    SHARED_UNIFORMS.uDeckReflOn.value = prevDeckOn;
    for (let i = 0; i < hideMeshes.length; i++) hideMeshes[i].visible = prevVis[i];
  }

  // 1. 1986 CRYSTAL-CLEAR RIPPLED TURQUOISE POOL WATER SURFACE (25.0 x 12.5m at Y = 0.0)
  const waterGeo = new THREE.PlaneGeometry(SPEC.pool.length, SPEC.pool.width, 208, 104);
  waterGeo.rotateX(-Math.PI * 0.5);
  waterGeo.translate(
    0.5 * (SPEC.pool.xMin + SPEC.pool.xMax),
    SPEC.hall.waterY,
    0.5 * (SPEC.pool.zMin + SPEC.pool.zMax)
  );

  const mirrorGuard = 1.35;
  const waterMat = new THREE.ShaderMaterial({
    transparent: false,
    depthWrite: true,
    uniforms: {
      tReflection: { value: reflMainRT.texture },
      tTransmission: { value: transmissionRT.texture },
      tMirrorDepth: {value:reflMainRT.depthTexture},
      uMirrorInv: {value:new THREE.Matrix4()},
      uMirrorVP: {value:new THREE.Matrix4()},
      tTransmissionDepth: { value: transmissionRT.depthTexture },
      uTransmissionVP: { value: transmissionVP },
      uCoverage: { value: 1 },
      uPoolBounds: { value: new THREE.Vector4(SPEC.pool.xMin, SPEC.pool.xMax, SPEC.pool.zMin, SPEC.pool.zMax) },
      uPoolProfile: { value: new THREE.Vector4(SPEC.pool.depthWest, SPEC.pool.depthEast, SPEC.pool.slopeStartX, SPEC.pool.slopeEndX) },
      sunBounds: SHARED_UNIFORMS.uSunBounds,
      tSunShadow: SHARED_UNIFORMS.uPoolSun,
      uRuin: SHARED_UNIFORMS.uRuin,
      uTime: SHARED_UNIFORMS.uTime,
      uSunTo: {value:lightRig.curSunTo},
      uIncidentSun: SHARED_UNIFORMS.uIncidentSun,
      uReflectOn: { value: 1.0 },
      uNear: { value: 0.12 },
      uFar: { value: 260.0 },
    },
    vertexShader: /* glsl */`
      uniform float uRuin;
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
      uniform sampler2D tMirrorDepth;
      uniform mat4 uMirrorInv;
      uniform mat4 uMirrorVP;
      uniform float uCoverage;
      uniform vec4 uPoolBounds;
      uniform vec4 uPoolProfile;
      #include <packing>
      uniform vec4 sunBounds;
      uniform sampler2D tSunShadow;
      uniform float uRuin;
      uniform float uTime;
      uniform vec3 uSunTo;
      uniform vec3 uIncidentSun;
      uniform float uReflectOn;
      uniform float uNear;
      uniform float uFar;
      varying vec3 vWorldPos;
      varying vec4 vClipPos;
      ${POOL_WAVE_GLSL}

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
        // A projected floor hit may sample a nearby float instead.
        // Compare depths on the same camera ray, then resolve near-surface
        // objects on the original ray where refraction has little leverage.
        vec2 straightUV = vec2(screenUV.x, 1.0-(1.0-screenUV.y)/uCoverage);
        float straightD = linDepth(texture2D(tTransmissionDepth, straightUV).r);
        float nearHit = 1.0-smoothstep(.06,.16,straightD-waterD);
        valid *= smoothstep(-.22,-.035,sceneD-clip.w)*(1.0-nearHit);
        pathLength = mix(pathLength, max(0.0,straightD-waterD), nearHit);
        vec3 original = texture2D(tTransmission,straightUV).rgb;
        vec3 bent = texture2D(tTransmission, pUV).rgb;
        return mix(original, bent, valid);
      }

      void main() {
        if (vWorldPos.y < floorHeight(vWorldPos.x)) discard;
        float waveCaustic = 0.0;
        vec3 N = poolWaveNormalAndCaustic(vWorldPos.xz, uTime, waveCaustic);

        vec3 V = normalize(cameraPosition - vWorldPos);
        float NdotV = max(dot(N, V), 0.02);
        // Unpolarized dielectric Fresnel at the air/water interface.
        const float ior = 1.333;
        float cosT = sqrt(1.0 - (1.0 - NdotV*NdotV)/(ior*ior));
        float rs = (NdotV - ior*cosT)/(NdotV + ior*cosT);
        float rp = (ior*NdotV - cosT)/(ior*NdotV + cosT);
        float fresnel = 0.5*(rs*rs + rp*rp);

        // Physically driven ripple reflection breakup (breaks reflections of portholes, forest, lamps & mosaic into vivid liquid bands!)
        vec2 ndc = (vClipPos.xy / vClipPos.w) * 0.5 + 0.5;
        // Project the reflected world ray onto the hall envelope. At
        // grazing incidence the nearest wall limits the ripple displacement.
        vec3 R = reflect(-V,N);
        vec3 bound = mix(vec3(0.),vec3(36.,11.,20.),step(vec3(0.),R));
        vec3 travel = abs(bound-vWorldPos)/max(abs(R),vec3(.0001));
        float distanceToHall = min(travel.x,min(travel.y,travel.z));
        vec4 mirrorClip = uMirrorVP*vec4(vWorldPos+R*distanceToHall,1.);
        vec2 reflectedUV = .5+.5*mirrorClip.xy/max(.001,mirrorClip.w);
        // The oblique clip plane changes depth encoding. Unproject the
        // sampled surface before shortening the ray for nearer reflectors.
        vec3 samplePt = vec3(reflectedUV,texture2D(tMirrorDepth,reflectedUV).r);
        vec4 world = uMirrorInv*vec4(2.*samplePt-1.,1.);
        float hitT = dot(world.xyz/max(world.w,.00001)-vWorldPos,R);
        vec4 closer = uMirrorVP*vec4(vWorldPos+R*clamp(hitT,0.,distanceToHall),1.);
        reflectedUV = .5+.5*closer.xy/max(.001,closer.w);
        vec2 edge = min(reflectedUV,1.-reflectedUV);
        float available = smoothstep(.0,.035,min(edge.x,edge.y));
        vec2 reflUV = mix(.5+(vec2(ndc.x,1.-ndc.y)-.5)/${mirrorGuard},reflectedUV,available);
        vec2 dx=dFdx(reflUV),dy=dFdy(reflUV);
        float footprint=max(dot(dx,dx),dot(dy,dy));
        float texels=float(textureSize(tReflection,0).x);
        // Cap discontinuities at depth silhouettes so one foreground
        // rail cannot spread over an entire patch of water.
        float lod=clamp(.5*log2(max(1.,footprint*texels*texels))-.45,0.,3.5);
        vec3 reflCol = textureLod(tReflection,reflUV,lod).rgb*uReflectOn;

        vec3 ray = refract(-V, N, 1.0 / 1.333);
        float opticalPath = 0.0;
        vec3 transmitted = transmittedBasin(ray, ndc, opticalPath);
        // Use the CUDA absorption coefficients with the refracted path
        // length to the first wall or the sloped floor.
        vec3 beer = exp(-vec3(0.26,0.045,0.040)*opticalPath);
        vec3 scatter = vec3(0.012,0.068,0.072)*(1.0-beer.r)*0.85;
        vec3 bodyCol = transmitted * beer + scatter;

        // Sun specular sparkles dancing strictly on sunlit wave crests beneath the North windows (+ Variant B skylight)!
        vec3 L = normalize(-uSunTo);
        float alignment = clamp(dot(reflect(-V,N),L),0.0,1.0);
        float lobe = alignment>0.92 ? pow(alignment,180.0)*8.0 : 0.0;
        float sunVisible=texture2D(tSunShadow,(vWorldPos.xz-sunBounds.xy)/sunBounds.zw).r;
        vec3 sunGlint = uIncidentSun * (fresnel * lobe * 0.14 * sunVisible);

        // Fresnel partitions reflected/transmitted energy once; clear jewel-turquoise water with crisp rippled reflections!
        vec3 col = mix(bodyCol, reflCol, fresnel * uReflectOn) + sunGlint;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  // Refraction already includes submerged geometry. Write the interface
  // depth before shading the basin to stop hidden fragments and air shafts.
  waterMesh.renderOrder = -1;

  // 2. DRAINAGE-DERIVED RUIN PUDDLE SURFACES (shallow and deep basin films)
  const makeDrainageSurface = (x0, x1, z0, z1, yLevel, rt, isBasin) => {
    const geo = new THREE.PlaneGeometry(x1 - x0, z1 - z0, 48, 48);
    geo.rotateX(-Math.PI * 0.5);
    geo.translate(0.5 * (x0 + x1), yLevel, 0.5 * (z0 + z1));
    geo.computeBoundingBox();
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        tReflection: { value: rt.texture },
        captureVP: {value:history.get(rt).vp},
        uTime: SHARED_UNIFORMS.uTime,
        uReflectOn: { value: 1.0 },
        uIsBasin: { value: isBasin ? 1.0 : 0.0 },
        uRain:SHARED_UNIFORMS.uRain,
        uImpact: {value:leaks[yLevel < -2 ? 1 : 0].wave},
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
        uniform mat4 captureVP;
        uniform float uTime;
        uniform float uReflectOn;
        uniform float uRain;
        uniform vec3 uImpact;
        uniform float uIsBasin;
        varying vec3 vWorldPos;
        varying vec4 vClipPos;
        ${impactGLSL(true)}
        ${DRAINAGE_TOPOGRAPHY_GLSL}

        void main() {
          float depth = ruinBasinWaterDepth(vWorldPos.xz);
          // Thin organic meniscus edge — discards dry deck/basin tiles cleanly!
          float edgeMask = smoothstep(0.0, 0.055, depth);
          if (edgeMask < 0.01) discard;

          // Glass-still stagnant indoor rainwater puddles (ultra-subtle organic micro-draft only, zero artificial sine zigzags!)
          float microA = (drNoise(vWorldPos.xz * 2.4 + vec2(uTime * 0.08, 1.3)) - 0.5);
          float microB = (drNoise(vWorldPos.xz * 2.6 + vec2(4.7, -uTime * 0.07)) - 0.5);
          vec2 ripple = vec2(microA, microB) * mix(0.00018, 0.00045, smoothstep(0.0, 0.16, depth));
          if(uIsBasin>0.5) {
            vec2 delta=vWorldPos.xz-uImpact.xy;
            if(uRain>0.)ripple+=.024*uRain*stormSlope(vWorldPos.xz);
            float r=length(delta);
            // Shallow-water front speed near sqrt(g * 0.02 m).
            float phase=r-0.44*uImpact.z;
            float ring=sin(phase*110.0)*exp(-phase*phase*128.0-1.95*uImpact.z) * smoothstep(0.0,0.09,uImpact.z);
            ripple += delta/max(r,0.002)*ring*0.039;
          }
          vec3 N = normalize(vec3(ripple.x * 1.8, 1.0, ripple.y * 1.8));
          vec3 V = normalize(cameraPosition - vWorldPos);
          float NdotV = max(dot(N, V), 0.02);
          // Physical water dielectric Fresnel (n=1.333: F0 = 0.02 -> crisp grazing mirror, clear view of wet tiles from above!)
          float fresnel = 0.02037 + 0.97963 * pow(1.0 - NdotV, 5.0);

          vec3 deltaEye=vWorldPos-cameraPosition;
          vec4 old=captureVP*vec4(vWorldPos+deltaEye/max(.3,abs(deltaEye.y)),1.);
          vec2 ndc=old.xy/max(.001,old.w)*.5+.5;
          vec2 reflUV = clamp(vec2(ndc.x, 1.0 - ndc.y) + ripple, vec2(0.003), vec2(0.997));

          // Tile shader computes the transmitted term. Straight-alpha
          // blending contributes only the reflected energy at the surface.
          float alpha=edgeMask*fresnel*uReflectOn;
          vec3 col=0.94*texture2D(tReflection,reflUV).rgb;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 2;
    return m;
  };

  // Both films use the same shoreline field as the path tracer.

  const puddleShallow  = makeDrainageSurface(SPEC.pool.xMin + 0.02, SPEC.pool.slopeStartX - 0.01, SPEC.pool.zMin + 0.03, SPEC.pool.zMax - 0.03, -SPEC.pool.depthWest + 0.020, reflMainRT, true);
  const puddleDeep     = makeDrainageSurface(SPEC.pool.slopeEndX + 0.01, SPEC.pool.xMax - 0.02, SPEC.pool.zMin + 0.03, SPEC.pool.zMax - 0.03, -SPEC.pool.depthEast + 0.022, reflDeepRT, true);

  const ruinPuddles = [puddleShallow, puddleDeep];

  SHARED_UNIFORMS.uDeckReflMap.value = reflDeckRT.texture;
  SHARED_UNIFORMS.uDeckReflOn.value = 1.0;

  return {
    waterMesh,
    refreshSun,
    ruinPuddles,
    allMeshes: [waterMesh, ...ruinPuddles, ...leaks.flatMap(l=>[l.drop,l.spray])],
    update(renderer, scene, mainCam, ruinBlend, reflectEnabled) {
      const reflFlag = reflectEnabled ? 1.0 : 0.0;
      waterMat.uniforms.uReflectOn.value = reflFlag;
      for (const p of ruinPuddles) p.material.uniforms.uReflectOn.value = reflFlag;

      const level = basinLevel(ruinBlend);
      const isInUse = ruinBlend < 0.9;
      waterMesh.position.y = level;
      for(const l of leaks) {
        const t=SHARED_UNIFORMS.uTime.value % l.period;
        const leaking=!isInUse && SPEC.variant==='B';
        l.drop.visible=leaking && t<l.flight;
        l.drop.scale.y=1.0+Math.min(1,t/l.flight)*0.75;
        l.drop.position.set(l.x,l.top-4.905*t*t,l.z);
        const age=(t-l.flight+l.period)%l.period;
        l.wave.z=age;
        l.spray.visible=leaking && age<0.22;
        if(l.spray.visible){
          for(let j=0;j<l.spray.count;j++){
            const angle=j*2.39996;
            const radius=age*(0.38+0.18*Math.sin(3*angle));
            const h=age*(0.78+0.29*Math.cos(2*angle)-4.905*age);
            sprayTransform.position.set(radius*Math.cos(angle),Math.max(0,h),radius*Math.sin(angle));
            sprayTransform.scale.setScalar(h>0?0.28+0.08*Math.cos(angle):0);
            sprayTransform.updateMatrix();
            l.spray.setMatrixAt(j,sprayTransform.matrix);
          }
          l.spray.instanceMatrix.needsUpdate=true;
        }
      }
      mainCam.updateMatrixWorld();
      frustum.setFromProjectionMatrix(vp.multiplyMatrices(mainCam.projectionMatrix,mainCam.matrixWorldInverse));
      box.min.set(SPEC.pool.xMin,level-.12,SPEC.pool.zMin);
      box.max.set(SPEC.pool.xMax,level+.12,SPEC.pool.zMax);
      const seeWater=mainCam.isArrayCamera || frustum.intersectsBox(box);
      waterMesh.visible = isInUse && seeWater;
      for (const p of ruinPuddles) p.visible = !isInUse && SPEC.variant==="B" &&
        (mainCam.isArrayCamera || frustum.intersectsBox(p.geometry.boundingBox));

      SHARED_UNIFORMS.uDeckReflMap.value = reflectEnabled ? reflDeckRT.texture : dummyBlack;
      SHARED_UNIFORMS.uDeckReflOn.value = reflFlag;

      const allHide = [waterMesh, ...ruinPuddles];
      tick++;
      const refreshDeck=renderer.shadowMap.needsUpdate;
      const period=isInUse?2:3;
      const drawDeck=(reflectEnabled || refreshDeck) && needsMirror(reflDeckRT,mainCam,0,period,refreshDeck);
      if (isInUse) {
        // Refresh shadows before sampling them, even on the first frame
        // after a change to the sun or aperture. Keep reflection optional.
        const refresh=renderer.shadowMap.needsUpdate || fieldLevel!==level;
        if(((seeWater && reflectEnabled) || refresh) && needsMirror(reflMainRT,mainCam,1,period,refresh)){
          renderPlanarReflection(renderer, scene, mainCam, level, reflMainRT, allHide,mirrorGuard,refresh);
          waterMat.uniforms.uMirrorVP.value.multiplyMatrices(mirrorCam.projectionMatrix,mirrorCam.matrixWorldInverse);
          waterMat.uniforms.uMirrorInv.value.copy(waterMat.uniforms.uMirrorVP.value).invert();
        }
        if(refresh){
          refreshSun(renderer,level);
          projectDeck(renderer,SPEC.hall.deckY);
        }
        if(seeWater){
        waterMat.uniforms.uNear.value = mainCam.near;
        waterMat.uniforms.uFar.value = mainCam.far;
        renderer.getDrawingBufferSize(bufferSize);
        if(!still) bufferSize.multiplyScalar(Math.min(1,Math.sqrt(760000/(bufferSize.x*bufferSize.y)))).ceil();
        // Refraction bends grazing rays below the lower edge of the view.
        // Extend only the bottom of the transmission frustum, keeping its
        // top edge and horizontal projection aligned with the eye camera.
        basinCamera.copy(mainCam, false);
        basinCamera.layers.set(5);
        const forward = -mainCam.matrixWorld.elements[6];
        const coverage = 1 + 1.45 * THREE.MathUtils.smoothstep(forward, -0.85, -0.15);
        if (transmissionRT.width !== bufferSize.x || transmissionRT.height !== bufferSize.y)
          transmissionRT.setSize(bufferSize.x, bufferSize.y);
        waterMat.uniforms.uCoverage.value = coverage;
        const matrix = basinCamera.projectionMatrix.elements;
        matrix[5] /= coverage;
        matrix[9] = (matrix[9]+1)/coverage-1;
        basinCamera.projectionMatrixInverse.copy(basinCamera.projectionMatrix).invert();
        transmissionVP.multiplyMatrices(basinCamera.projectionMatrix, mainCam.matrixWorldInverse);
        const previousRT = renderer.getRenderTarget();
        const visibility = allHide.map(m => m.visible);
        allHide.forEach(m => { m.visible = false; });
        renderer.setRenderTarget(transmissionRT);
        renderer.clear();
        renderer.render(scene, basinCamera);

        renderer.setRenderTarget(previousRT);
        allHide.forEach((m, i) => { m.visible = visibility[i]; });
        }
      }else if(refreshDeck){
        renderPlanarReflection(renderer,scene,mainCam,SPEC.hall.deckY,reflDeckRT,allHide,1,true);
        projectDeck(renderer,SPEC.hall.deckY);
      }
      if (!reflectEnabled) return;
      if(drawDeck && (isInUse || !refreshDeck))
        renderPlanarReflection(renderer, scene, mainCam, SPEC.hall.deckY, reflDeckRT, allHide);
      if(!isInUse){
        if(puddleShallow.visible && needsMirror(reflMainRT,mainCam,1,period,refreshDeck)) renderPlanarReflection(renderer, scene, mainCam, -SPEC.pool.depthWest + 0.020, reflMainRT, allHide);
        if(puddleDeep.visible && needsMirror(reflDeepRT,mainCam,2,period,refreshDeck)) renderPlanarReflection(renderer, scene, mainCam, -SPEC.pool.depthEast + 0.022, reflDeepRT, allHide);
      }
    },
  };
}
