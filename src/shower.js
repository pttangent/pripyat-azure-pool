import {roundedCylinder,filletProfile} from './rounding.js';
// Dimensions in metres. Plane-local +Z faces down after the final rotation.
export const risers=[12.15,13.20,14.25];
export const faceY=2.621, faceZ=27.76;
export function jets(){
  const ports=[];
  for(let ring=1;ring<=5;ring++){
    const count=6*ring;
    for(let k=0;k<count;k++){
      const a=2*Math.PI*(k+.5*(ring%2))/count;
      ports.push([ring*.018*Math.cos(a),ring*.018*Math.sin(a)]);
    }
  }
  return ports;
}

export function sprayPlate(T){
  const shape=new T.Shape();
  shape.absarc(0,0,.108,0,Math.PI*2,false);
  const lining=[];
  for(const [x,y] of jets()){
    const edge=(i,r,z)=>[x+r*Math.cos(i*Math.PI/4),y+r*Math.sin(i*Math.PI/4),z];
    const hole=new T.Path();
    for(let i=0;i<8;i++){
      const a=edge(i,.0019,0), b=edge(i+1,.0019,0);
      if(!i)hole.moveTo(a[0],a[1]);
      else hole.lineTo(a[0],a[1]);
      const c=edge(i,.00085,-.0011), d=edge(i+1,.00085,-.0011);
      const e=edge(i,.00085,-.004), f=edge(i+1,.00085,-.004);
      lining.push(...a,...b,...c,...b,...d,...c,...c,...d,...e,...d,...f,...e);
    }
    hole.closePath();
    shape.holes.push(hole);
  }
  const sheet=new T.ShapeGeometry(shape,32);
  const bore=new T.BufferGeometry();
  bore.setAttribute('position',new T.Float32BufferAttribute(lining,3));
  bore.setAttribute('uv',new T.BufferAttribute(new Float32Array(lining.length/3*2),2));
  bore.computeVertexNormals();
  return [sheet,bore].map(g=>g.rotateX(Math.PI/2));
}

export function addShowers(T,put){
  const P=(y,z)=>new T.Vector3(0,y,z);
  for(const [i,x] of risers.entries()){
    const pipe=(r,h,y,z,alongZ=false,n=24,key='steelChrome')=>{
      const g=roundedCylinder(T,r,r,h,n);
      if(alongZ) g.rotateX(Math.PI/2);
      put(g,x,y,z,key);
    };
    const roll=(r,t,y,z,vertical=true,key='steelChrome')=>{
      const g=new T.TorusGeometry(r,t,12,64);
      if(vertical)g.rotateX(Math.PI/2);
      put(g,x,y,z,key);
    };
    for(const y of [.63,2.24]){
      pipe(.018,.12,y,28.15,true);
      pipe(.046,.012,y,28.195,true);
      pipe(.026,.032,y,28.09);
    }
    const path=new T.CurvePath();
    path.add(new T.LineCurve3(P(.30,28.09),P(2.68,28.09)));
    path.add(new T.QuadraticBezierCurve3(P(2.68,28.09),P(2.76,28.09),P(2.76,28.01)));
    path.add(new T.LineCurve3(P(2.76,28.01),P(2.76,27.82)));
    path.add(new T.QuadraticBezierCurve3(P(2.76,27.82),P(2.76,faceZ),P(2.70,faceZ)));
    // Parametrise the bends separately so the long riser gets no extra rings.
    for(const curve of path.curves)put(new T.TubeGeometry(curve,curve.isLineCurve3?1:10,.021,20,false),x,0,0);
    pipe(.048,.013,.306,28.09);
    roll(.042,.005,.313,28.09);
    pipe(.031,.031,2.714,faceZ,false,6);
    // Pressed bell, rolled edge and dark cavity above the perforated sheet.
    const profile=[[.023,.088],[.033,.083],[.042,.071],[.081,.043],[.109,.027],[.114,.02],[.114,.005],[.111,.001],[.106,.001],[.104,.005],[.104,.019],[.079,.036],[.038,.064],[.023,.079]];
    put(new T.LatheGeometry(filletProfile(profile,.002).reverse().map(([r,y])=>new T.Vector2(r,y)),48),x,faceY,faceZ);
    roll(.110,.005,faceY+.002,faceZ);
    pipe(.101,.002,faceY+.019,faceZ,false,48,'doorDark');
    for(const g of sprayPlate(T))put(g,x,faceY,faceZ);
    roll(.098,.0015,faceY,faceZ);
    pipe(.012,.004,faceY-.001,faceZ);
    pipe(.007,.005,faceY-.004,faceZ,false,6);
    // Valve body, gland nut, spindle and three-spoke enamel handwheel.
    pipe(.033,.109,1.35,28.09);
    pipe(.034,.083,1.35,28.035,true);
    pipe(.035,.025,1.35,27.986,true,6);
    pipe(.012,.095,1.35,27.937,true);
    roll(.082,.011,1.35,27.90,false,'lifeguardRed');
    for(let k=0;k<3;k++){
      const spoke=roundedCylinder(T,.0055,.009,.078,10);
      spoke.translate(0,.044,0);spoke.rotateZ(k*2*Math.PI/3+i*.63);
      put(spoke,x,1.35,27.90,'lifeguardRed');
    }
    pipe(.022,.027,1.35,27.90,true,24,'lifeguardRed');
    pipe(.015,.003,1.35,27.885,true);
    pipe(.011,.009,1.35,27.88,true,6);
  }
}
