// A single probe just beyond the sash captures the actual trees and
// the opposite room. Near clipping excludes the central metal mullion.
export function frostProbe(T,renderer,scene,pane){
  const target=new T.WebGLCubeRenderTarget(128,{
    type:T.HalfFloatType,generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter
  });
  const eye=new T.CubeCamera(.23,200,target);
  eye.position.set(15.6,2.03,28.34);
  const visible=pane.visible;
  pane.visible=false;
  try { eye.update(renderer,scene); }
  finally { pane.visible=visible; }
  return target;
}

export function frostedGlass(T,age){
  return new T.ShaderMaterial({
    side:T.DoubleSide,
    uniforms:{ inUseField:{value:null},ruinField:{value:null},age },
    vertexShader:`
      varying vec3 p;
      void main(){
        p=(modelMatrix*vec4(position,1.)).xyz;
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`
      varying vec3 p;
      uniform samplerCube inUseField,ruinField;
      uniform float age;
      vec3 field(vec3 dir,float lod){
        if(age<=0.) return textureLod(inUseField,dir,lod).rgb;
        if(age>=1.) return textureLod(ruinField,dir,lod).rgb;
        return mix(textureLod(inUseField,dir,lod).rgb,textureLod(ruinField,dir,lod).rgb,age);
      }
      float hash(vec2 v){
        vec3 q=fract(v.xyx*vec3(.1031,.1030,.0973));
        q+=dot(q,q.yzx+33.33);
        return fract((q.x+q.y)*q.z);
      }
      float noiseAt(vec2 p0){
        vec2 i=floor(p0), f=fract(p0);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
                   mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
      }
      void main(){
        vec3 incident=normalize(p-cameraPosition);
        vec2 xy=p.xy-vec2(14.5,1.2);
        vec2 distanceToFrame=min(mod(xy,vec2(.55,1.13)),vec2(.55,1.13)-mod(xy,vec2(.55,1.13)));
        float rim=min(distanceToFrame.x,min(distanceToFrame.y,1.66-xy.y));
        // Sandblast grain remains attached to the pane as the eye moves.
        float grain=(noiseAt(xy*640.)-.5)*(1.-smoothstep(.004,.012,length(fwidth(xy))));
        float etch=noiseAt(xy*160.)-.5;
        float streak=noiseAt(xy*vec2(65.,3.8));
        // Condensation carries dust down from the two horizontal seals.
        float fall=xy.y<1.13?1.13-xy.y:1.66-xy.y;
        vec2 flow=xy+vec2(.003*noiseAt(xy*14.),0.);
        float trail=smoothstep(.58,.83,noiseAt(flow*vec2(96.,2.4)))*
                    exp(-fall*3.4)*(.3+.7*noiseAt(flow*vec2(250.,9.)));
        float residue=age*(exp(-max(0.,rim)*29.)*(.25+.75*streak)+trail);
        float cloud=noiseAt(xy*8.)-.5;
        float width=.42*(1.+.16*etch+.08*cloud-.23*trail);
        vec3 ray=normalize(incident+vec3((xy-vec2(1.1,.83))*.13*abs(incident.z),0.));
        vec3 right=normalize(cross(vec3(0,1,0),ray));
        vec3 up=cross(ray,right);
        vec3 through=vec3(0.);
        // Fibonacci quadrature over the two angular lobes sampled by CUDA.
        vec2 rotor=vec2(1,0);
        for(int i=0;i<20;i++){
          float r=i<16 ? (float(i)+.5)/16. : (float(i)-15.5)/4.;
          float a=i<16 ? width : width*2.1;
          float c=mix(1.,cos(a),r*r);
          vec3 d=ray*c+(right*rotor.x+up*rotor.y)*sqrt(1.-c*c);
          if(d.z*ray.z<=0.) d=ray;
          through+=field(d,i<16?2.35:4.5);
          rotor=mat2(-.737369,.67549,-.67549,-.737369)*rotor;
        }
        vec3 back=field(incident*vec3(1.,1.,-1.),4.55);
        float F=.09+.91*pow(1.-abs(incident.z),5.);
        // Convert the display-sky probe to incident radiance. Fit to
        // linearised 5090 sky and ground samples, before pane absorption.
        // The correction follows the world ray, even off the study camera.
        vec3 response=mix(vec3(1.42,1.60,1.80),vec3(2.38,2.56,2.74),
                          smoothstep(-.12,.36,ray.y));
        through*=mix(vec3(1.),response,step(0.,ray.z));
        vec3 radiance=mix(through*.05*vec3(.96,.99,.98),back,F);
        radiance*=1.+grain*.27+etch*.075+cloud*.045-residue*.32;
        gl_FragColor=vec4(radiance,1.);
      }`
  });
}
