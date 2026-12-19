// Visibility on the moving mean water plane. Wave-specific Snell crossings
// sample this field in world space. It contains neither albedo nor caustics.
export function poolSunField(T,lightRig,pool,shared,deck=false){
  const target=new T.WebGLRenderTarget(deck?1152:384,deck?640:192,{
    format:T.RedFormat,depthBuffer:false,minFilter:T.LinearFilter,magFilter:T.LinearFilter
  });
  const bounds=new T.Vector4(pool.xMin,pool.zMin,pool.xMax-pool.xMin,pool.zMax-pool.zMin);
  if(deck){
    bounds.set(0,0,36,20);
    shared.uDeckSun.value=target.texture;
  }else{
    shared.uPoolSun.value=target.texture;
    shared.uSunBounds.value=bounds;
  }
  const uniforms={
    shadowTex:{value:null},sunMatrix:shared.uSunMatrix,
    bounds:{value:bounds},level:{value:0},sunTo:{value:lightRig.curSunTo}
  };
  const mat=new T.ShaderMaterial({
    uniforms,depthTest:false,depthWrite:false,
    vertexShader:`
      varying vec2 coord;
      void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}
    `,
    fragmentShader:`
      #include <packing>
      varying vec2 coord;
      uniform sampler2D shadowTex;
      uniform mat4 sunMatrix;
      uniform vec4 bounds;
      uniform float level;
      uniform vec3 sunTo;
      void main(){
        vec2 xz=bounds.xy+coord*bounds.zw;
        vec3 p=vec3(xz.x,level+.02,xz.y);
        vec3 sc=(sunMatrix*vec4(p,1.)).xyz;
        // Intersect the north wall or parabolic vault along the sun ray.
        float a=.0466*sunTo.z*sunTo.z;
        float b=-sunTo.y-.0932*(p.z-10.)*sunTo.z;
        float c=p.y-12.+.0466*(p.z-10.)*(p.z-10.);
        float roof=(-b+sqrt(max(0.,b*b-4.*a*c)))/(2.*a);
        float travel=min(roof,p.z/max(.01,sunTo.z));
        vec2 radius=travel*.0245/vec2(50.,36.);
        vec2 rotor=vec2(1.,0.);
        float light=0.;
        const int taps=${deck?32:128};
        ${deck?`
        // Project the solar disc along the receiving plane. Keep the
        // depth comparison on that plane to prevent self-shadowing.
        if(xz.x>5.5 && xz.x<30.5 && xz.y>3.75 && xz.y<16.25){
          gl_FragColor=vec4(0.);return;
        }
        vec3 slope=sunMatrix[1].xyz*vec3(2500.,1296.,7396.);
        radius=clamp(travel*.009,.028,.13)/vec2(50.,36.);
        `:''}
        for(int i=0;i<taps;i++){
          vec2 offset=rotor*radius*sqrt((float(i)+.5)/float(taps));
          float d=unpackRGBAToDepth(texture2D(shadowTex,sc.xy+offset));
          light+=step(sc.z-.00016${deck?"-dot(slope.xy,offset)/slope.z":""},d);
          rotor=mat2(-.737369,.67549,-.67549,-.737369)*rotor;
        }
        gl_FragColor=vec4(light/float(taps),0.,0.,1.);
      }
    `
  });
  const quad=new T.Mesh(new T.PlaneGeometry(2,2),mat);
  quad.frustumCulled=false;
  const camera=new T.OrthographicCamera(-1,1,1,-1,0,1);
  const scene=new T.Scene();
  scene.add(quad);
  return (renderer,level)=>{
    uniforms.shadowTex.value=lightRig.sun.shadow.map.texture;
    uniforms.level.value=level;
    const prev=renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(scene,camera);
    renderer.setRenderTarget(prev);
  };
}
