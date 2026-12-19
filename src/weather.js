import {SPEC,poolFloorY} from './spec.js';

// Large drops and their capillary waves share a trajectory and clock.
// Smaller spray contributes to the film but has no resolved wave.
export function impacts(basin){
  const list=[];
  function add(group,x,z,top,bottom,wind,speed){
    const k=list.length+1;
    list.push({group,x,z,top,bottom,wind,phase:(k*.618033989)%1,
      rate:speed*(.86+.28*((k*.41421356)%1))/(top-bottom)});
  }
  if(basin){
    for(const bay of [1,8]){
      const cx=SPEC.skylight.xMin+(bay+.5)*SPEC.skylight.bayWidth;
      for(let j=0;j<16;j++){
        const x=cx+1.94*((j*.618034)%1-.5), z=9.48+2.2*((j*.414214+.14)%1);
        if(SPEC.divingTower.platforms.some(p=>x>=p.xTip && Math.abs(z-p.zCenter)<p.width/2+.13))continue;
        add(bay,x,z,11.5,poolFloorY(x)+(bay===1?.020:.022),0,9);
      }
    }
  }else{
    for(let j=0;j<10;j++){
      const y=4.07+.82*((j*.41)%1);
      add(0,-.68+j*.151,.04+(y-.3)*.4,y,.3,.4,7);
    }
    for(let j=0;j<4;j++)add(1,-.47+.04*j,18.65,3.88,.3,0,3.8);
  }
  return list;
}

export function impactGLSL(basin){
  const events=impacts(basin);
  const emit=group=>events.filter(e=>e.group===group).map(e=>
    '  slope+=impactSlope(p,vec4('+[e.x,e.z,e.phase,e.rate].map(n=>n.toFixed(8)).join(',')+'),delay);').join('\n');
  return `
  vec2 impactSlope(vec2 p,vec4 hit,float delay){
    vec2 d=p-hit.xy;
    float r=length(d);
    if(r>.32)return vec2(0.);
    float age=fract(hit.z+delay+uTime*hit.w)/hit.w;
    float wave=r-.48*age;
    float amp=sin(wave*111.)*exp(-abs(wave)*24.-age*2.4)
              *smoothstep(0.,.055,age)*(1.-smoothstep(.21,.32,r));
    return amp*d/max(.001,r);
  }
  vec2 stormSlope(vec2 p){
    vec2 slope=vec2(0.);
    float delay=0.;
    ${basin?'':'float bay=clamp(floor((p.x-4.5)/5.4+.5),0.,5.); p.x-=4.5+bay*5.4; delay=bay*.371;'}
    if(${basin?'p.x<18.':'p.y<10.'}){
      ${emit(basin?1:0)}
    }else{
      ${emit(basin?8:1)}
    }
    return slope;
  }`;
}

// Drips from the gallery lip and wind-driven spray below the north windows.
export function rainLines(T,u){
  const pos=[], motion=[],wind=[];
  let seed=714;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  function drop(x,z,top,bottom,speed,drift=0,hit=null){
    const start=hit?.phase??rand(),v=hit?.rate??speed*(.8+.4*rand())/(top-bottom);
    for(const end of [0,1]){
      pos.push(x,top,z);
      motion.push(bottom,start,v,end);
      wind.push(drift);
    }
  }
  for(const basin of [false,true])for(const e of impacts(basin)){
    for(let i=0;i<(basin?1:6);i++){
      drop(e.x+(basin?0:4.5+i*5.4),e.z-(e.top-e.bottom)*e.wind,e.top,e.bottom,0,e.wind,
           {...e,phase:e.phase+i*.371});
    }
  }
  for(let i=0;i<5500;i++)drop(rand()*40-2,-.9-rand()*8,14,0,9);
  const s=SPEC.skylight;
  for(const b of s.openBays)for(let i=0;i<140;i++){
    const x=s.xMin+(b+.09+.82*rand())*s.bayWidth;
    const z=s.northRemnantZ+.15+rand()*2.5;
    let stop=poolFloorY(x);
    for(const p of SPEC.divingTower.platforms)
      if(x>=p.xTip && Math.abs(z-p.zCenter)<p.width/2+.13)stop=p.height+.022;
    drop(x,z,11.5,stop,9);
  }
  for(let i=0;i<6;i++){
    const x=4.5+i*5.4;
    for(let j=0;j<55;j++)drop(x+rand()*1.6-.8,.04,3.9+rand()*1.1,.3,8,.4);
    for(let j=0;j<2;j++)drop(x-.47+rand()*.12,18.65,3.88,.3,4);
  }
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  g.setAttribute('wind',new T.Float32BufferAttribute(wind,1));
  g.setAttribute('motion',new T.Float32BufferAttribute(motion,4));
  const lines=new T.LineSegments(g,new T.ShaderMaterial({
    transparent:true,depthWrite:false,uniforms:{uTime:u.uTime,uRain:u.uRain},
    vertexShader:`attribute vec4 motion; attribute float wind;
      uniform float uTime; varying float fade;
      void main(){
        float end=motion.w;
        float t=fract(motion.y+uTime*motion.z);
        vec3 p=position;
        p.y=mix(p.y,motion.x,max(0.,t-end*motion.z*.019));
        p.z+=(position.y-p.y)*wind;
        fade=(1.-.85*end)*smoothstep(0.,.06,t);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`varying float fade; uniform float uRain;
      void main(){
        gl_FragColor=vec4(.52,.65,.71,.32*fade*uRain);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }));
  lines.frustumCulled=false;
  return lines;
}
