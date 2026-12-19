import {scans} from './scan_data.js';

// Repeat length in metres, relative albedo contrast, roughness spread, relief in m.
// The scan is relative to the finish. A painted surface keeps its own pigment.
const recipes=[
 ['cast',2.16,1.25,.64,.0038,'towerConcrete columnConcrete vaultRib portholeConcrete startingBlockBase'],
 ['lime',1,.74,.48,.0014,'vaultConcrete wallPlaster plasterFlake'],
 ['wood',1.5,1.44,.82,.0019,'benchWood'],
 ['steel',.72,.24,.85,.00022,'steelChrome brassMetal clockRim'],
 ['paint',1.1,.42,.76,.00048,'steelFrame radiatorMetal lockerEnamel doorDark'],
 ['grip',.28,.32,.38,.00021,'rubberTread startingBlockTop'],
 ['paint',.48,.22,.38,.00012,'lifeguardRed ringShell ringBand'],
 ['grip',.14,.08,.32,.000052,'laneFloatRed laneFloatWhite laneFloatBlue'],
 ['lime',.72,.86,.41,.0021,'drainSilt']
];
export function applySurfaces(T,mats,load){
 const textures={};
 for(const [source,span,contrast,spread,relief,names] of recipes){
  const tex=textures[source]??=load(T,scans[source],{repeat:true,linear:true,anisotropy:8});
  for(const name of names.split(' ')){
   const mat=mats[name];
   mat.map=tex;
   mat.userData.surface=source;
   const compile=mat.onBeforeCompile,key=mat.customProgramCacheKey;
   mat.customProgramCacheKey=()=>key()+'-scan-'+source+span;
   mat.onBeforeCompile=shader=>{
    compile(shader);
    shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
      vec3 posScan=${names.includes('laneFloat')?'vec3(vMapUv,0.)*.14':'vWorldPos'}/${Number(span).toFixed(3)};
      vec3 axesScan=pow(abs(normalize(vWorldNorm)),vec3(5.));
      axesScan/=max(.001,dot(axesScan,vec3(1.)));
      vec3 dataScan=texture2D(map,posScan.zy).rgb*axesScan.x+
                    texture2D(map,${source==='wood'?'posScan.zx':'posScan.xz'}).rgb*axesScan.y+
                    texture2D(map,${source==='wood'?'posScan.yx':'posScan.xy'}).rgb*axesScan.z;
      ${names.includes('laneFloat')?'dataScan=texture2D(map,vMapUv*vec2(2.,1.)).rgb;':''}
      ${source==='cast'||source==='lime'?`
      // A second, rotated sample breaks the repeating form marks over long walls.
      vec3 qScan=posScan*1.617+vec3(.16,.72,.48);
      vec3 detailScan=texture2D(map,qScan.yz).rgb*axesScan.x+
                      texture2D(map,qScan.zx).rgb*axesScan.y+
                      texture2D(map,qScan.yx).rgb*axesScan.z;
      dataScan=mix(dataScan,detailScan,.36);`:''}
      dataScan-=vec3(.502);
      diffuseColor.rgb*=max(.38,1.+dataScan.r*${contrast});
      ${source==='wood'?'diffuseColor.rgb*=mix(vec3(1.03,.91,.78),vec3(.75,.74,.69),uRuin);':''}
    `).replace('#include <normal_fragment_maps>',`
      #include <normal_fragment_maps>
      roughnessFactor=clamp(roughnessFactor+dataScan.g*${spread}*(1.-causalRust),.075,.98);
      ${source==='paint' && span===1.1?`
      // Intact enamel and iron oxide are dielectrics. Exposed metal is
      // restricted to the freshly chipped fringe of a corrosion patch.
      float chipScan=smoothstep(.012,.18,causalRust)*(1.-smoothstep(.22,.52,causalRust));
      metalnessFactor=.87*chipScan*(1.-scaleCrust);
      roughnessFactor=mix(roughnessFactor,.32,chipScan);
      `:''}
      vec3 dxScan=dFdx(-vViewPosition),dyScan=dFdy(-vViewPosition);
      vec3 sxScan=cross(dyScan,normal),syScan=cross(normal,dxScan);
      float areaScan=dot(dxScan,sxScan);
      vec3 gradScan=(dFdx(dataScan.b)*sxScan+dFdy(dataScan.b)*syScan)*sign(areaScan)/max(abs(areaScan),1e-10);
      normal=normalize(normal-gradScan*${relief});
    `);
   };
  }
 }
}
