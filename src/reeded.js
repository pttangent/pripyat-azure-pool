// The screen is an X-normal plane. Local U runs towards -Z.
// Capture both sides so an oblique ray can leave the camera frustum.
export function captureScreen(THREE,renderer,scene,portal=false) {
  const target=new THREE.WebGLCubeRenderTarget(portal?192:384,{type:THREE.HalfFloatType});
  const eye=new THREE.CubeCamera(0.12,200,target);
  if(portal) eye.position.set(13.55,1.41,24.10);
  else eye.position.set(12.5,1.95,22.1);
  eye.update(renderer,scene);
  return target;
}

export function reededGlass(THREE) {
  return new THREE.ShaderMaterial({
    side:THREE.DoubleSide,
    uniforms:{shower:{value:null},room:{value:null}},
    vertexShader:`
      varying vec3 point;
      varying float phase;
      void main(){
        point=(modelMatrix*vec4(position,1.)).xyz;
        phase=uv.x*66.;
        gl_Position=projectionMatrix*viewMatrix*vec4(point,1.);
      }`,
    fragmentShader:`
      varying vec3 point;
      varying float phase;
      uniform samplerCube room, shower;
      vec3 lookupRoom(vec3 p, vec3 ray) {
        vec3 bound=mix(vec3(11.5,0.3,20.),vec3(17.1,3.3,23.92),step(vec3(0.),ray));
        vec3 t=abs(bound-p)/max(abs(ray),vec3(0.00001));
        vec3 hit=p+ray*min(t.x,min(t.y,t.z));
        // Only rays clearing both reveals can reach the wash room.
        // A single box projection would freeze its window on the doorway.
        if(ray.z>0.001 && hit.z>23.9199 && hit.x>12.9 && hit.x<14.2 && hit.y<2.52){
          vec3 farSide=hit+ray*(.16/ray.z);
          if(farSide.x>12.9 && farSide.x<14.2 && farSide.y>.3 && farSide.y<2.52){
            bound.z=28.20;
            t=abs(bound-farSide)/max(abs(ray),vec3(.00001));
            vec3 second=farSide+ray*min(t.x,min(t.y,t.z));
            return textureCube(shower,second-vec3(13.55,1.41,24.10)).rgb;
          }
        }
        return textureCube(room,hit-vec3(12.5,1.95,22.1)).rgb;
      }
      vec3 traceRib(vec3 I,float u) {
        float slope=(2.*fract(u)-1.)*0.76;
        vec3 rib=normalize(vec3(sqrt(1.-slope*slope),0.,-0.82*slope));
        vec3 face=vec3(gl_FrontFacing?1.:-1.,0.,0.);
        vec3 entry=gl_FrontFacing?rib:face;
        vec3 exitN=gl_FrontFacing?face:-rib;
        vec3 R=reflect(I,entry);
        if(dot(R,face)<=0.) R=reflect(I,face);
        vec3 reflected=lookupRoom(point,R)*vec3(0.70,0.83,0.79);
        if(dot(I,entry)>=0.) return reflected;
        vec3 inside=refract(I,entry,1./1.51);
        vec3 T=refract(inside,exitN,1.51);
        if(dot(inside,exitN)>=0. || dot(T,face)>=0.) return reflected;
        return mix(reflected,lookupRoom(point+inside*0.008,T),0.68);
      }
      void main(){
        vec3 I=normalize(point-cameraPosition);
        float width=fwidth(phase);
        vec3 sum=vec3(0.);
        for(int i=0;i<6;++i)
          sum+=traceRib(I,phase+width*((float(i)+0.5)/6.-0.5));
        gl_FragColor=vec4(sum/6.,1.);
      }`
  });
}
