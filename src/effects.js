// Azure Pool v3 — Physical Lights, Sky Dome & Half-Res IGN Volumetric Shafts + Bilateral Upsample + SSAO + ACES
// Iron rule ("create causes, observe effects"):
//   - Volumetric sunlight shafts & illuminated dust motes are raymarched through the REAL
//     4096x4096 directional sun shadow map (including circular portholes, mullions, broken glass,
//     and swaying 3D birch leaves!), smoothed with depth-aware bilateral upsampling. Zero fake cones!

import { SPEC, normalize3 } from './spec.js';
import { SHARED_UNIFORMS } from './materials.js';

export function createSkyAndLights(THREE, scene) {
  // 1. Physical Sky Dome with atmospheric woodland horizon mist + true solar disc at -sunTo
  const skyGeo = new THREE.SphereGeometry(140, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color(...SPEC.lighting.inuse.skyZenith) },
      uHorizon: { value: new THREE.Color(...SPEC.lighting.inuse.skyHorizon) },
      uSunDir: { value: new THREE.Vector3(...normalize3(SPEC.lighting.inuse.sunTo)).negate() },
      uSunColor: { value: new THREE.Color(...SPEC.lighting.inuse.sunColor) },
      uSkyPower: { value: SPEC.lighting.inuse.skyIntensity },
      uRain: SHARED_UNIFORMS.uRain,
      uRuin: SHARED_UNIFORMS.uRuin,
    },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSkyPower;
      uniform float uRain;
      uniform float uRuin;
      varying vec3 vDir;
      float sstep(float a, float b, float x) {
        float t = clamp((x - a) / (b - a), 0.0, 1.0);
        return t * t * (3.0 - 2.0 * t);
      }
      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      float vnoise2(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
                   mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float cloudFbm(vec2 p) {
        float v = 0.0, a = 0.50;
        mat2 r = mat2(0.80, 0.60, -0.60, 0.80);
        v += a * vnoise2(p); p = r * p * 2.06 + vec2(4.2, 8.7); a *= 0.5;
        v += a * vnoise2(p); p = r * p * 2.11 + vec2(11.4, 3.1); a *= 0.5;
        v += a * vnoise2(p); p = r * p * 2.04 + vec2(6.8, 15.3); a *= 0.5;
        v += a * vnoise2(p);
        return v;
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        // Balanced photographic sky dome luminance (NEVER clipped flat white — rich summer azure blue + layered woodland treeline!)
        float visScale = mix(0.84, 0.72, uRuin);
        vec3 deepZen = mix(vec3(0.14, 0.40, 0.84), vec3(0.18, 0.36, 0.64), uRuin);
        vec3 richHor = mix(vec3(0.48, 0.68, 0.84), vec3(0.42, 0.54, 0.64), uRuin);
        vec3 sky = mix(richHor, deepZen, pow(h, 0.42)) * visScale;

        // Soft layered summer cumulus clouds across upper sky dome
        if (d.y > 0.02) {
          vec2 cUV = d.xz / (d.y + 0.28) * 1.15 + vec2(2.4, -1.7);
          float c1 = cloudFbm(cUV);
          float c2 = cloudFbm(cUV * 2.2 + vec2(7.3, 3.9));
          float cloudMask = sstep(0.48, 0.78, c1 * 0.72 + c2 * 0.28) * sstep(0.04, 0.20, d.y) * sstep(0.95, 0.35, d.y);
          vec3 cloudLit = mix(vec3(1.02, 1.06, 1.04), vec3(0.82, 0.82, 0.80), uRuin);
          vec3 cloudShd = mix(vec3(0.46, 0.58, 0.72), vec3(0.36, 0.42, 0.48), uRuin);
          vec3 cloudCol = mix(cloudShd, cloudLit, sstep(0.38, 0.72, c2));
          sky = mix(sky, cloudCol, cloudMask * 0.62);
        }

        // Layered distant Pripyat forest canopy treeline silhouette (calm desaturated olive-sage woodland, INTERVENE #40!)
        float treeLine = 0.275 + 0.042 * sin(d.x * 15.0 + d.z * 7.0) + 0.026 * cos(d.x * 39.0 - d.z * 13.0) + 0.015 * sin(d.x * 71.0);
        float forestMask = sstep(treeLine + 0.036, treeLine - 0.026, d.y);
        float crownDepth = sstep(0.02, treeLine, d.y);
        vec3 forestDeep = mix(vec3(0.052, 0.062, 0.044), vec3(0.042, 0.050, 0.036), uRuin);
        vec3 forestCanopy = mix(vec3(0.112, 0.128, 0.094), vec3(0.092, 0.106, 0.078), uRuin);
        vec3 hazyForest = mix(forestDeep, forestCanopy, crownDepth);
        sky = mix(sky, hazyForest, forestMask);
        if (d.y < 0.0) sky = mix(forestDeep, vec3(0.038, 0.046, 0.034), clamp(-d.y * 5.0, 0.0, 1.0));

        // Gentle atmospheric solar aureole (kept soft so sky never blows out to flat white!)
        float sDot = max(dot(d, normalize(uSunDir)), 0.0);
        sky += uSunColor * (pow(sDot, 8.0) * 0.14 + pow(sDot, 96.0) * 0.55) * (1.0 - forestMask * 0.85);
        sky=mix(sky,vec3(.31,.39,.45)*(.9+.2*d.y),uRain*.76*smoothstep(.01,.16,d.y));
        gl_FragColor = vec4(sky, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.position.set(18, 4, 10);
  scene.add(skyDome);

  // 2. Primary Physical Sun Light with tight 4096x4096 shadow map!
  const sun = new THREE.DirectionalLight(0xfff2dc, 5.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.near = 2.0;
  sun.shadow.camera.far = 88.0;
  sun.shadow.camera.left = -25;
  sun.shadow.camera.right = 25;
  sun.shadow.camera.top = 19;
  sun.shadow.camera.bottom = -17;
  sun.shadow.bias = -0.00016;
  sun.shadow.normalBias = 0.006;
  sun.target.position.set(18.0, 2.0, 10.0);
  scene.add(sun, sun.target);

  const hemi = new THREE.HemisphereLight(0x88a8c0, 0x26383a, 0.01);
  scene.add(hemi);

  // The in-use sky atlas integrates direct irradiance from all twelve
  // suspended fixtures. Their visible globes are emissive in that era.
  const vInUse = new THREE.Vector3(...normalize3(SPEC.lighting.inuse.sunTo));
  const vRuin  = new THREE.Vector3(...normalize3(SPEC.lighting.ruin.sunTo));
  const curSunTo = new THREE.Vector3();

  function update(ruinBlend, lampMat) {
    const cfgA = SPEC.lighting.inuse;
    const cfgB = SPEC.lighting.ruin;
    curSunTo.copy(vInUse).lerp(vRuin, ruinBlend).normalize();

    sun.position.copy(sun.target.position).addScaledVector(curSunTo, -44.0);
    sun.target.position.set(18.0, 2.0, 10.0);
    sun.target.updateMatrixWorld();

    const sr = cfgA.sunColor[0] * (1 - ruinBlend) + cfgB.sunColor[0] * ruinBlend;
    const sg = cfgA.sunColor[1] * (1 - ruinBlend) + cfgB.sunColor[1] * ruinBlend;
    const sb = cfgA.sunColor[2] * (1 - ruinBlend) + cfgB.sunColor[2] * ruinBlend;
    sun.color.setRGB(sr, sg, sb);
    // One cloud envelope drives direct light, reflection, refraction and air.
    const t=ruinBlend;
    const cloud=1.0-.57*SHARED_UNIFORMS.uRain.value-Math.sin(Math.PI*t)*(0.29+0.18*Math.cos(49*t)+0.09*Math.sin(121*t));
    sun.intensity=cloud*THREE.MathUtils.lerp(cfgA.sunIntensity*0.24,cfgB.sunIntensity*0.56,t);
    SHARED_UNIFORMS.uIncidentSun.value.set(sr,sg,sb)
      .multiplyScalar(cloud*THREE.MathUtils.lerp(cfgA.sunIntensity,cfgB.sunIntensity,t));

    // Dynamically scale pool-hall reflection probe IBL (glazed ceramic tiles catch crisp warm porthole & skylight reflections!)
    scene.environmentIntensity = THREE.MathUtils.lerp(1.72, 1.12, ruinBlend);
    if (scene.userData.lightingEnvironments)
      scene.environment = scene.userData.lightingEnvironments[ruinBlend < 0.5 ? 0 : 1];

    skyMat.uniforms.uZenith.value.setRGB(
      cfgA.skyZenith[0] * (1 - ruinBlend) + cfgB.skyZenith[0] * ruinBlend,
      cfgA.skyZenith[1] * (1 - ruinBlend) + cfgB.skyZenith[1] * ruinBlend,
      cfgA.skyZenith[2] * (1 - ruinBlend) + cfgB.skyZenith[2] * ruinBlend
    );
    skyMat.uniforms.uHorizon.value.setRGB(
      cfgA.skyHorizon[0] * (1 - ruinBlend) + cfgB.skyHorizon[0] * ruinBlend,
      cfgA.skyHorizon[1] * (1 - ruinBlend) + cfgB.skyHorizon[1] * ruinBlend,
      cfgA.skyHorizon[2] * (1 - ruinBlend) + cfgB.skyHorizon[2] * ruinBlend
    );
    skyMat.uniforms.uSunDir.value.copy(curSunTo).negate();
    skyMat.uniforms.uSunColor.value.setRGB(sr, sg, sb);
    skyMat.uniforms.uSkyPower.value = cfgA.skyIntensity * (1 - ruinBlend) + cfgB.skyIntensity * ruinBlend;

    const lampOn = Math.max(0.0, 1.0 - ruinBlend * 1.4);

    if (lampMat) {
      lampMat.emissiveIntensity = lampOn * 1.65;
      lampMat.color.setRGB(
        THREE.MathUtils.lerp(0.92, 0.22, ruinBlend),
        THREE.MathUtils.lerp(0.95, 0.25, ruinBlend),
        THREE.MathUtils.lerp(0.93, 0.24, ruinBlend)
      );
    }
  }

  return { sun, skyDome, curSunTo, update };
}

export function createPostPipeline(THREE, renderer, scene, camera, lightRig) {
  const still=new URLSearchParams(location.search).has('still');
  const rtParams = {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.HalfFloatType,
  };
  const sceneRT = new THREE.WebGLRenderTarget(1920, 1080, rtParams);
  sceneRT.texture.generateMipmaps = true;
  sceneRT.texture.minFilter = THREE.LinearMipmapLinearFilter;
  sceneRT.depthTexture = new THREE.DepthTexture(1920, 1080);
  sceneRT.depthTexture.type = THREE.FloatType;

  // Half-res volumetric sunlight buffer (silky-smooth IGN raymarching + bilateral depth upsample!)
  const volRT = new THREE.WebGLRenderTarget(960, 540, rtParams);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  // True-proportion 36x11x20m Pool-Hall Reflection Probe matching active architectural variant (A=Arched Windows, B=Portholes+Skylight)!
  const isVarB = SPEC.variant === 'B';
  const envBox = new THREE.Mesh(
    new THREE.BoxGeometry(36, 11, 20),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uIsVarB: { value: isVarB ? 1.0 : 0.0 }, uProbeRuin: { value: 0.0 }, uProbePort: { value: new THREE.Vector2(SPEC.portholes.radius, SPEC.portholes.centerY) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform float uIsVarB; uniform float uProbeRuin; uniform vec2 uProbePort; varying vec3 vP; void main(){
        vec3 p = vP + vec3(18.0, 5.5, 10.0); // world-like coords: x in [0..36], y in [0..11], z in [0..20]
        vec3 n = normalize(vP);
        // Base hall walls, turquoise pool floor bounce, clean off-white barrel vault
        vec3 floorBounce = mix(vec3(0.10, 0.42, 0.46), vec3(0.16, 0.20, 0.18), uProbeRuin);
        vec3 col = mix(floorBounce, mix(vec3(0.50, 0.53, 0.50), vec3(0.30, 0.34, 0.32), uProbeRuin), smoothstep(-0.35, 0.55, n.y));
        // North wall daylight apertures (6 tall arched windows in Variant A; 6 circular portholes in Variant B)
        if (p.z < 1.2) {
          float port = 0.0;
          if (uIsVarB < 0.5) {
            for (int i = 0; i < 6; i++) {
              float cx = 4.5 + float(i) * 5.4;
              float inR = smoothstep(1.90, 1.55, abs(p.x - cx)) * smoothstep(1.10, 1.35, p.y) * smoothstep(4.25, 4.00, p.y);
              float inA = smoothstep(1.90, 1.55, length(vec2(p.x - cx, p.y - 4.10))) * smoothstep(4.00, 4.25, p.y);
              port = max(port, max(inR, inA));
            }
          } else {
            for (int i = 0; i < 6; i++) {
              float cx = 4.5 + float(i) * 5.4;
              float d = length(vec2(p.x - cx, p.y - uProbePort.y));
              port = max(port, smoothstep(uProbePort.x + 0.12, uProbePort.x - 0.20, d));
            }
          }
          // Warm daylight sky entering North portholes + natural lower foliage silhouette (NEVER neon green!)
          vec3 portDayCol = mix(
            mix(vec3(1.55, 2.05, 1.45), vec3(4.20, 4.15, 3.85), smoothstep(3.4, 5.6, p.y)),
            mix(vec3(1.25, 1.65, 1.10), vec3(3.60, 3.35, 2.85), smoothstep(3.4, 5.6, p.y)),
            uProbeRuin
          );
          col = mix(col * 0.45, portDayCol, port);
        }
        // Variant B: overhead vault crown skylight strip [x=4.5..31.5, z=8.15..12.15]
        if (uIsVarB >= 0.5 && p.y > 9.8) {
          float inSk = smoothstep(4.0, 5.0, p.x) * smoothstep(32.0, 31.0, p.x)
                     * smoothstep(7.8, 8.5, p.z) * smoothstep(12.5, 11.8, p.z);
          col = mix(col, mix(vec3(4.2, 4.5, 4.9), vec3(3.4, 3.5, 3.6), uProbeRuin), inSk * 0.95);
        }
        // Subtle warm overhead Sputnik chandelier highlights on vault
        if (p.y > 9.5) {
          float lamp = 0.0;
          for (int i = 0; i < 6; i++) {
            float lx = 4.5 + float(i) * 5.4;
            lamp = max(lamp, exp(-length(vec2(p.x - lx, p.z - 6.5)) * 1.1));
            lamp = max(lamp, exp(-length(vec2(p.x - lx, p.z - 13.5)) * 1.1));
          }
          col += vec3(1.6, 1.3, 0.9) * lamp * (1.0-uProbeRuin);
        }
        // Deep cobalt cosmic mosaic accent on East wall (x ~ 36)
        if (p.x > 34.5 && p.y > 2.2) {
          col = mix(col, vec3(0.14, 0.28, 0.52), 0.75);
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
    })
  );
  envScene.add(envBox);
  const maintainedEnvironment = pmrem.fromScene(envScene, 0.025).texture;
  envBox.material.uniforms.uProbeRuin.value = 1.0;
  const ruinEnvironment = pmrem.fromScene(envScene, 0.025).texture;
  scene.userData.lightingEnvironments = [maintainedEnvironment, ruinEnvironment];
  scene.environment = maintainedEnvironment;
  envBox.geometry.dispose();
  envBox.material.dispose();
  pmrem.dispose();

  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  // PASS 1: Half-res Shadow-Map-Driven Volumetric Raymarcher (64 steps + Interleaved Gradient Noise!)
  const volScene = new THREE.Scene();
  const volMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDepth: { value: sceneRT.depthTexture },
      tSunShadow: { value: null },
      uSunShadowMatrix: { value: new THREE.Matrix4() },
      uInvProj: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uSunTo: { value: new THREE.Vector3() },
      uSunColor: { value: new THREE.Vector3(1, 0.94, 0.84) },
      uIncidentSun: SHARED_UNIFORMS.uIncidentSun,
      uTime: SHARED_UNIFORMS.uTime,
      uRuin: SHARED_UNIFORMS.uRuin,
      uShaftsOn: { value: 1.0 },
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */`
      #include <packing>
      uniform sampler2D tDepth;
      uniform sampler2D tSunShadow;
      uniform mat4 uSunShadowMatrix;
      uniform mat4 uInvProj;
      uniform mat4 uCamWorld;
      uniform vec3 uCamPos;
      uniform vec3 uSunTo;
      uniform vec3 uSunColor;
      uniform vec3 uIncidentSun;
      uniform float uTime;
      uniform float uRuin;
      uniform float uShaftsOn;
      varying vec2 vUv;

      float sstep(float a, float b, float x) {
        float t = clamp((x - a) / (b - a), 0.0, 1.0);
        return t * t * (3.0 - 2.0 * t);
      }

      // Interleaved Gradient Noise (Jimenez 2014): ultra-clean blue-noise-like dither!
      float ign(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      float noise3D(vec3 p) {
        vec3 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i);
        float n100 = hash31(i + vec3(1, 0, 0));
        float n010 = hash31(i + vec3(0, 1, 0));
        float n110 = hash31(i + vec3(1, 1, 0));
        float n001 = hash31(i + vec3(0, 0, 1));
        float n101 = hash31(i + vec3(1, 0, 1));
        float n011 = hash31(i + vec3(0, 1, 1));
        float n111 = hash31(i + vec3(1, 1, 1));
        return mix(
          mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
          mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
          f.z
        );
      }

      vec3 reconstructWorldPos(vec2 uv, float depth) {
        vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
        vec4 viewPos = uInvProj * clip;
        viewPos /= viewPos.w;
        return (uCamWorld * viewPos).xyz;
      }

      float sampleSunShadow(vec3 wp) {
        vec4 sc = uSunShadowMatrix * vec4(wp, 1.0);
        sc.xyz /= sc.w;
        if (sc.x < 0.001 || sc.x > 0.999 || sc.y < 0.001 || sc.y > 0.999 || sc.z < 0.0 || sc.z > 1.0) return 0.0;
        float texel = 1.0 / 4096.0;
        float d0 = unpackRGBAToDepth(texture2D(tSunShadow, sc.xy));
        float d1 = unpackRGBAToDepth(texture2D(tSunShadow, sc.xy + vec2(texel * 1.5, texel * 0.7)));
        float d2 = unpackRGBAToDepth(texture2D(tSunShadow, sc.xy - vec2(texel * 1.2, texel * 1.4)));
        float zRef = sc.z - 0.00028;
        return (step(zRef, d0) + step(zRef, d1) + step(zRef, d2)) * 0.33333;
      }

      // Dual-lobe Mie aerosol/dust phase function synced 1:1 with pathtracer.cu:
      // Forward lobe (humid mist/large dust) + gentle back/side-scatter lobe (fine plaster dust)
      float dustPhase(float cosTheta, float g1) {
        float g2 = -0.22;
        float pFwd = (1.0 - g1 * g1) / (4.0 * 3.14159265 * pow(max(0.08, 1.0 + g1 * g1 - 2.0 * g1 * cosTheta), 1.5));
        float pBck = (1.0 - g2 * g2) / (4.0 * 3.14159265 * pow(max(0.12, 1.0 + g2 * g2 - 2.0 * g2 * cosTheta), 1.5));
        return clamp((pFwd * 0.72 + pBck * 0.28) * 4.5, 0.35, 3.2);
      }

      void main() {
        if (uShaftsOn < 0.5) { gl_FragColor = vec4(0.0); return; }
        float depth = texture2D(tDepth, vUv).r;
        bool isSky = depth >= 0.99985;
        vec3 worldEnd = isSky
          ? (uCamPos + normalize(reconstructWorldPos(vUv, 0.995) - uCamPos) * 40.0)
          : reconstructWorldPos(vUv, depth);

        vec3 rayVec = worldEnd - uCamPos;
        float rayLen = length(rayVec);
        float rayDist = min(rayLen, 38.0);
        vec3 rayDir = rayVec / max(0.001, rayLen);

        float cosTheta = dot(rayDir, -normalize(uSunTo));
        float pW = dustPhase(cosTheta, mix(0.62, 0.68, uRuin));

        // Short segments need fewer samples for the same spatial density.
        ${still?'const int STEPS=72;':'int STEPS=int(clamp(ceil(rayDist*3.2),12.,56.));'}
        float stepLen = rayDist / float(STEPS);
        float jitter = ign(gl_FragCoord.xy);
        float accumSun = 0.0;
        float accumDust = 0.0;

        for (int i = 0; i < STEPS; i++) {
          float t = (float(i) + jitter) * stepLen;
          vec3 sp = uCamPos + rayDir * t;
          if (sp.x > 0.15 && sp.x < 35.85 && sp.z > 0.20 && sp.z < 19.85 && sp.y > -4.4 && sp.y < 11.7) {
            float visDirect = sampleSunShadow(sp);
            if(visDirect<=0.) continue;

            // Physical indoor aerosol/dust distribution:
            //   - 1986: warm humid pool vapor catching crisp morning shafts near portholes & water
            //   - Ruin: delicate gossamer plaster dust wisps catching golden afternoon shafts (never thick milk!)
            float dustH = 0.78 + 0.40 * clamp(1.0 - (sp.y + 1.0) / 12.0, 0.0, 1.0);
            float airTurb = 0.76 + 0.48 * noise3D(sp * 0.44 + vec3(uTime * 0.02, -uTime * 0.015, 0.0));
            float litFrac = visDirect;

            accumSun += litFrac * stepLen * dustH * airTurb * exp(-t * mix(0.014, 0.046, uRuin));

            // Sparkling suspended dust motes strictly INSIDE lit volumetric shafts (Ruin!)
            if (uRuin > 0.15 && litFrac > 0.16 && t > 1.2 && t < 26.0) {
              vec3 dp = sp * 2.6 + vec3(uTime * 0.04, -uTime * 0.025, uTime * 0.02);
              vec3 cell = floor(dp);
              vec3 f = fract(dp) - 0.5;
              float rnd = hash31(cell);
              if (rnd > 0.85) {
                vec3 off = vec3(hash31(cell + 1.3), hash31(cell + 2.7), hash31(cell + 5.1)) - 0.5;
                float dMote = length(f - off * 0.65);
                accumDust += sstep(0.085, 0.014, dMote) * (1.0 - t / 27.0) * litFrac;
              }
            }
          }
        }

        // Physical single-scattering radiance: L_in = sunColor * sunIrr * sigma * phase * integral(T * density ds)
        // Strictly WARM WHITE sunlight (INTERVENE.md #36: NEVER tint direct sun shafts green!)
        float sigma = mix(0.014, 0.026, uRuin);
        vec3 sunBeamCol = uSunColor;
        vec3 outVol = uIncidentSun * (accumSun * sigma * pW * 0.16)
                    + sunBeamCol * (accumDust * 0.44 * uRuin);
        gl_FragColor = vec4(outVol, depth);
      }
    `,
  });
  volScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), volMat));

  // PASS 2: Full-res Composite (SSAO + Bilateral Depth-Aware Volumetric Upsample + Bloom + ACES)
  const postScene = new THREE.Scene();
  const postMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tColor: { value: sceneRT.texture },
      tDepth: { value: sceneRT.depthTexture },
      tVol: { value: volRT.texture },
      uResolution: { value: new THREE.Vector2(1920, 1080) },
      uInvProj: { value: new THREE.Matrix4() },
      uRuin: SHARED_UNIFORMS.uRuin,
      uAOOn: { value: 1.0 },
      uShaftsOn: { value: 1.0 },
      uExposure: { value: 1.12 },
      uReferenceDisplay: { value: false },
      uNear: { value: camera.near },
      uFar: { value: camera.far },
    },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */`
      #include <packing>
      uniform sampler2D tColor;
      uniform sampler2D tDepth;
      uniform sampler2D tVol;
      uniform vec2 uResolution;
      uniform mat4 uInvProj;
      uniform float uRuin;
      uniform float uAOOn;
      uniform float uShaftsOn;
      uniform float uExposure;
      uniform bool uReferenceDisplay;
      uniform float uNear;
      uniform float uFar;
      varying vec2 vUv;

      float linearDepth(float d) {
        return perspectiveDepthToViewZ(d, uNear, uFar);
      }

      vec3 reconstructViewPos(vec2 uv, float d) {
        vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        vec4 vp = uInvProj * clip;
        return vp.xyz / vp.w;
      }

      float ign(vec2 p) {
        return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
      }

      // True 3D Geometric Multi-Scale HBAO / GTAO (INTERVENE.md #38!):
      // Reconstructs exact view-space position & surface normal from hardware depth buffer and integrates
      // hemisphere occlusion at 3 physical world-space radii:
      //   1. Contact shadow radius (0.18m): benches, starting blocks, column plinths, railings, ladders
      //   2. Architectural crease radius (0.68m): dark occlusion beside columns, under capitals/beams, vault ribs
      //   3. Room cavity radius (1.70m): gallery alcoves, wall-floor & wall-vault corners!
      float computeGTAO(vec2 uv, float centerDepth) {
        vec3 P = reconstructViewPos(uv, centerDepth);
        float distZ = max(0.35, -P.z);

        // Edge-safe geometric normal from smallest-depth-jump screen neighbors (avoids silhouette haloing!)
        vec2 texel = 1.0 / uResolution;
        float dR = texture2D(tDepth, uv + vec2(texel.x, 0.0)).r;
        float dL = texture2D(tDepth, uv - vec2(texel.x, 0.0)).r;
        float dU = texture2D(tDepth, uv + vec2(0.0, texel.y)).r;
        float dD = texture2D(tDepth, uv - vec2(0.0, texel.y)).r;
        vec3 pR = reconstructViewPos(uv + vec2(texel.x, 0.0), dR);
        vec3 pL = reconstructViewPos(uv - vec2(texel.x, 0.0), dL);
        vec3 pU = reconstructViewPos(uv + vec2(0.0, texel.y), dU);
        vec3 pD = reconstructViewPos(uv - vec2(0.0, texel.y), dD);
        vec3 dPdx = (abs(pR.z - P.z) < abs(P.z - pL.z)) ? (pR - P) : (P - pL);
        vec3 dPdy = (abs(pU.z - P.z) < abs(P.z - pD.z)) ? (pU - P) : (P - pD);
        vec3 N = normalize(cross(dPdx, dPdy));
        if (dot(N, -P) < 0.0) N = -N;

        // Project world-space radius (meters) into UV radius via focal length (1 / uInvProj[1][1])
        float aspect = uResolution.x / uResolution.y;
        float projScaleY = 0.5 / max(0.1, abs(uInvProj[1][1]) * distZ);
        vec2 projScale = vec2(projScaleY / aspect, projScaleY);

        float ang0 = ign(gl_FragCoord.xy) * 6.2831853;
        float occContact = 0.0;
        float occArch = 0.0;
        float occCavity = 0.0;

        const int directions=${still?16:10};
        for (int i = 0; i < directions; i++) {
          float fi = float(i);
          float a = ang0 + fi * 2.3999632;
          vec2 dir = vec2(cos(a), sin(a));
          float frac = sqrt((fi + 0.5) / float(directions));

          // Scale 1: Tight 0.22m contact shadow (plinths, benches, blocks, frames, column edges)
          vec2 uv1 = uv + dir * clamp(projScale * (0.22 * frac), vec2(texel * 1.5), vec2(0.035));
          float sd1 = texture2D(tDepth, uv1).r;
          if (sd1 < 0.99985) {
            vec3 v1 = reconstructViewPos(uv1, sd1) - P;
            float l1 = length(v1);
            if (l1 > 0.008 && l1 < 0.34) {
              float ndv = max(0.0, dot(N, v1 / l1) - 0.07);
              float att = 1.0 - smoothstep(0.10, 0.34, l1);
              occContact += ndv * att;
            }
          }

          // Scale 2: Medium 0.72m architectural occlusion (column sides, capitals, beams, vault ribs — smooth quadratic falloff!)
          vec2 uv2 = uv + dir * clamp(projScale * (0.72 * frac), vec2(texel * 3.0), vec2(0.068));
          float sd2 = texture2D(tDepth, uv2).r;
          if (sd2 < 0.99985) {
            vec3 v2 = reconstructViewPos(uv2, sd2) - P;
            float l2 = length(v2);
            if (l2 > 0.025 && l2 < 1.05) {
              float ndv = max(0.0, dot(N, v2 / l2) - 0.08);
              float t2 = clamp(1.0 - l2 / 1.05, 0.0, 1.0);
              occArch += ndv * (t2 * t2);
            }
          }

          // Scale 3: Broad 1.75m room corner & gallery recess occlusion (soft smooth gradient, zero dark floor patches — INTERVENE #41!)
          vec2 uv3 = uv + dir * clamp(projScale * (1.75 * frac), vec2(texel * 5.0), vec2(0.095));
          float sd3 = texture2D(tDepth, uv3).r;
          if (sd3 < 0.99985) {
            vec3 v3 = reconstructViewPos(uv3, sd3) - P;
            float l3 = length(v3);
            if (l3 > 0.08 && l3 < 2.25) {
              float ndv = max(0.0, dot(N, v3 / l3) - 0.10);
              float t3 = clamp(1.0 - l3 / 2.25, 0.0, 1.0);
              occCavity += ndv * (t3 * t3);
            }
          }
        }

        float aoC = clamp(1.0 - (occContact / float(directions)) * 1.95, 0.42, 1.0);
        float aoA = clamp(1.0 - (occArch    / float(directions)) * 1.75, 0.48, 1.0);
        float aoB = clamp(1.0 - (occCavity  / float(directions)) * 0.95, 0.72, 1.0);
        // Broad enclosure is already integrated into both baked irradiance maps.
        float enclosure = mix(aoA * aoB, 1.0, 0.88);
        return clamp(aoC * enclosure, 0.36, 1.0);
      }

      // 5x5 depth-aware Gaussian bilateral upsample of half-res volumetric buffer (glass-smooth velvet shafts!)
      vec3 bilateralVol(vec2 uv, float centerLinZ) {
        vec2 stepUV = 2.2 / uResolution;
        vec3 sum = vec3(0.0);
        float wSum = 0.0;
        const int radius=${still?2:1};
        for (int dy = -radius; dy <= radius; dy++) {
          for (int dx = -radius; dx <= radius; dx++) {
            float r2 = float(dx * dx + dy * dy);
            if (r2 > 5.5) continue; // 13-tap Gaussian disc
            vec2 suv = uv + vec2(float(dx), float(dy)) * stepUV;
            // Do not interpolate foreground and distant fog before depth rejection.
            ivec2 size = textureSize(tVol, 0);
            vec4 vs = texelFetch(tVol, clamp(ivec2(suv*vec2(size)),ivec2(0),size-1),0);
            float sz = linearDepth(vs.a);
            float dz = abs(sz - centerLinZ);
            float w = exp(-dz / max(0.08,0.035*abs(centerLinZ)) - r2 * 0.28);
            sum += vs.rgb * w;
            wSum += w;
          }
        }
        return sum / max(0.001, wSum);
      }

      vec3 acesFilm(vec3 x) {
        float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
        return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
      }

      void main() {
        vec3 col = texture2D(tColor, vUv).rgb;
        float depth = texture2D(tDepth, vUv).r;
        bool isSky = depth >= 0.99985;
        float cz = isSky ? -120.0 : linearDepth(depth);

        if (!isSky && uAOOn > 0.5) {
          float gtao = computeGTAO(vUv, depth);
          // Physically preserve bright direct sunlit highlights while giving crevices/columns/contacts deep rich occlusion!
          float pixLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          float sunProtect = smoothstep(1.35, 3.20, pixLum) * 0.42;
          float effAO = mix(gtao, 1.0, sunProtect);
          // Multi-bounce colored AO approximation (Jimenez 2016) avoids muddy grey shadows!
          vec3 aoTint = mix(vec3(effAO), pow(vec3(effAO), vec3(0.85, 0.92, 0.96)), 0.35);
          col *= aoTint;
        }

        vec3 air = uShaftsOn > 0.5 ? bilateralVol(vUv,cz) : vec3(0.0);

        // Match gpu_step.save_gt_png before any creative display processing.
        if (uReferenceDisplay) {
          vec3 hdr = max(col+air,vec3(0.0))*mix(1.34,1.36,uRuin);
          gl_FragColor = vec4(pow(acesFilm(hdr),vec3(1.0/2.2)),1.0);
          return;
        }

        // Sample progressively wider footprints of the linear HDR image.
        // Luma gating keeps a bright reflection's hue intact across scales.
        float baseLod = max(0.0, log2(uResolution.y / 540.0));
        vec3 glare = vec3(0.0);
        for (int k = 0; k < 4; k++) {
          float level = float(k);
          vec3 light = textureLod(tColor, vUv, baseLod + 1.25 + level * 1.2).rgb;
          if(any(isnan(light))||any(isinf(light))) continue;
          float energy = dot(light, vec3(0.2126, 0.7152, 0.0722));
          float threshold = mix(1.05, 0.34, level / 3.0);
          glare += light * smoothstep(threshold, threshold * 2.0, energy)
                   / (1.0 + 0.24 * energy);
        }
        col += glare * mix(0.023, 0.043, uRuin);

        // Architectural HDR Exposure Compression (preserves deep rich shadows & architectural occlusion without washing crevices!)
        col *= uExposure;
        // Daylight adaptation tapers off in direct highlights.
        float sceneY = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col *= mix(mix(vec3(0.84,0.96,1.06), vec3(0.96,1.0,1.0), uRuin),
                   vec3(1.0), smoothstep(0.11, 0.85, sceneY));
        // Surface probe calibration and cool ambient grading do not
        // apply to direct sunlight scattered by suspended particles.
        col += air * mix(uExposure,1.36,uRuin);
        // Luminance-preserving highlight shoulder compression before ACES so bright sky & sunlit ribs retain detail!
        float lumPost = dot(col, vec3(0.2126, 0.7152, 0.0722));
        if (lumPost > 0.80) {
          float compLum = 0.80 + log(1.0 + (lumPost - 0.80) * 1.48) / 1.48;
          col *= mix(compLum / lumPost,1.0,uRuin);
        }
        col = acesFilm(col);
        vec2 vig = (vUv - 0.5) * vec2(1.12, 1.0);
        col *= 1.0 - dot(vig, vig) * mix(0.08, 0.025, uRuin);
        col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat));

  // Separate targets keep the full-resolution depth/mip chain resident
  // when the camera starts and stops. Resolve in display space after ACES.
  const movingScene=sceneRT.clone(), movingVol=volRT.clone();
  movingScene.depthTexture=new THREE.DepthTexture(1,1,THREE.FloatType);
  const resolved=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false});
  const resolveScene=new THREE.Scene();
  resolveScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2,2),new THREE.ShaderMaterial({
    depthTest:false,depthWrite:false,
    uniforms:{image:{value:resolved.texture}},
    vertexShader:postMat.vertexShader,
    fragmentShader:`
      uniform sampler2D image;
      varying vec2 vUv;
      void main(){
        vec2 stepUV=1./vec2(textureSize(image,0));
        vec3 c=texture2D(image,vUv).rgb;
        vec3 a=texture2D(image,vUv+vec2(stepUV.x,0.)).rgb;
        vec3 b=texture2D(image,vUv-vec2(stepUV.x,0.)).rgb;
        vec3 d=texture2D(image,vUv+vec2(0.,stepUV.y)).rgb;
        vec3 e=texture2D(image,vUv-vec2(0.,stepUV.y)).rgb;
        vec3 low=min(min(a,b),min(d,e)),high=max(max(a,b),max(d,e));
        vec3 sharpen=(c-(a+b+d+e)*.25)*.48;
        gl_FragColor=vec4(clamp(c+sharpen,min(c,low),max(c,high)),1.);
      }`
  })));
  return {
    postMat,
    resize(w, h) {
      sceneRT.setSize(w, h);
      volRT.setSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
      postMat.uniforms.uResolution.value.set(w, h);
      const scale=Math.min(1,Math.max(.68,Math.sqrt(500000/(w*h))));
      const mw=Math.max(1,Math.round(w*scale)),mh=Math.max(1,Math.round(h*scale));
      movingScene.setSize(mw,mh);
      movingVol.setSize(Math.max(1,mw>>1),Math.max(1,mh>>1));
      resolved.setSize(mw,mh);
    },
    // VR / ?xrpreview path: one pass straight to the output framebuffer (the XR eye
    // buffers when presenting). Offscreen water passes run with XR disabled so they
    // keep their own cameras; the eye pass is tone-mapped inside each material.
    renderDirect(ruinBlend, effects, waterSys) {
      const xr = renderer.xr;
      const presenting = xr.enabled && xr.isPresenting;
      const prevRT = renderer.getRenderTarget();
      let viewCam = camera;
      if (presenting) {
        xr.updateCamera(camera);
        viewCam = xr.getCamera();
        xr.enabled = false;
      }
      waterSys.update(renderer, scene, viewCam, ruinBlend, effects.reflection);
      if (presenting) xr.enabled = true;
      renderer.setRenderTarget(prevRT);
      renderer.toneMappingExposure =
        SPEC.lighting.inuse.exposure * (1 - ruinBlend) + SPEC.lighting.ruin.exposure * ruinBlend;
      renderer.render(scene, camera);
    },
    render(ruinBlend, effects, waterSys, moving=false) {
      const reduced=moving && !still && movingScene.width<sceneRT.width;
      const hdr=reduced?movingScene:sceneRT,vol=reduced?movingVol:volRT;
      volMat.uniforms.tDepth.value=hdr.depthTexture;
      postMat.uniforms.tColor.value=hdr.texture;
      postMat.uniforms.tDepth.value=hdr.depthTexture;
      postMat.uniforms.tVol.value=vol.texture;
      postMat.uniforms.uResolution.value.set(hdr.width,hdr.height);
      // 1. Update planar reflections (saves/restores exact visible flags!)
      waterSys.update(renderer, scene, camera, ruinBlend, effects.reflection);

      // 2. Render full HDR scene + hardware depth + fresh 4096 sun shadow map
      renderer.setRenderTarget(hdr);
      renderer.clear();
      renderer.render(scene, camera);

      // 3. Render half-res IGN shadow-map volumetric sunlight shafts
      if (lightRig.sun.shadow.map) {
        volMat.uniforms.tSunShadow.value = lightRig.sun.shadow.map.texture;
        volMat.uniforms.uSunShadowMatrix.value.copy(lightRig.sun.shadow.matrix);
      }
      volMat.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      volMat.uniforms.uCamWorld.value.copy(camera.matrixWorld);
      volMat.uniforms.uCamPos.value.copy(camera.position);
      volMat.uniforms.uSunTo.value.copy(lightRig.curSunTo);
      volMat.uniforms.uSunColor.value.set(lightRig.sun.color.r, lightRig.sun.color.g, lightRig.sun.color.b);
      volMat.uniforms.uShaftsOn.value = effects.shafts ? 1.0 : 0.0;

      renderer.setRenderTarget(vol);
      renderer.render(volScene, postCam);

      // 4. Final full-res composite: 3D Geometric GTAO + Bilateral Volumetric Upsample + Bloom + ACES
      postMat.uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
      postMat.uniforms.uAOOn.value = effects.ao ? 1.0 : 0.0;
      postMat.uniforms.uShaftsOn.value = effects.shafts ? 1.0 : 0.0;
      postMat.uniforms.uReferenceDisplay.value = !!effects.referenceDisplay;
      postMat.uniforms.uExposure.value =
        SPEC.lighting.inuse.exposure * (1 - ruinBlend) + SPEC.lighting.ruin.exposure * ruinBlend;
      postMat.uniforms.uNear.value = camera.near;
      postMat.uniforms.uFar.value = camera.far;

      renderer.setRenderTarget(reduced?resolved:null);
      renderer.render(postScene, postCam);
      if(reduced){
        renderer.setRenderTarget(null);
        renderer.render(resolveScene,postCam);
      }
    },
  };
}
