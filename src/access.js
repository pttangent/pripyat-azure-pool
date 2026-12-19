import {roundedBox, roundedCylinder} from './rounding.js';
// Tower access, viewed from the deck. The climbing side faces east.
import {SPEC} from './spec.js';
export const ladderX=34.67, ladderZ=16.85, railHalf=.26;
export const hoopLevels=[2.95,3.88,4.96,5.88,6.97,7.45,8.5];
export const exitZ=ladderZ-.4, turnZ=exitZ-1.06, outerX=ladderX+.76;
export function addAccess(T,put,spine){
  const X=ladderX,Z=ladderZ,Y=SPEC.hall.deckY;
  const steel='steelChrome', frame='steelFrame';
  const v=(x,y,z)=>new T.Vector3(x,y,z);
  const up=v(0,1,0);
  function bar(a,b,r,key=steel){
    const g=roundedCylinder(T,r,r,a.distanceTo(b),10);
    g.applyQuaternion(new T.Quaternion().setFromUnitVectors(up,b.clone().sub(a).normalize()));
    g.translate(...a.clone().lerp(b,.5).toArray());
    put(g,key);
  }
  const plinth=Y+.34;
  // Independent concrete footing under both base plates, tied into the plinth.
  const foot=roundedBox(T,.72,.34,.95);
  foot.translate(X,Y+.17,Z);
  put(foot,'towerConcrete');
  for(const side of [-1,1]){
    const z=Z+railHalf*side;
    bar(v(X,plinth,z),v(X,8.51,z),.026);
    bar(v(X,plinth,z),v(X,plinth+.035,z),.084,frame);
    for(const dx of [-.056,.056])bar(v(X+dx,plinth+.033,z),v(X+dx,plinth+.05,z),.012);
    for(const y of [1.29,2.41,3.63,4.71,5.92,7.08,8.18]){
      if(side<0 && y>2.41) continue;
      const p=spine((y-Y)/8.45);
      // Two independent ties terminate in the concrete core and a collar.
      bar(v(p.x,y,p.z+side*p.halfZ*.46),v(X,y,z),.022,frame);
      bar(v(X,y-.045,z),v(X,y+.045,z),.034,frame);
    }
  }
  for(let i=0;i<22;i++){
    const y=.97+i*.31;
    bar(v(X,y,Z-railHalf),v(X,y,Z+railHalf),.017);
  }
  // Open north side for lateral transfer. The east and south cage stays
  // continuous behind the climber. Front upright is tied at each landing.
  for(const {height:y} of SPEC.divingTower.platforms){
    bar(v(X,y-.05,Z-railHalf),v(X-.14,y-.05,exitZ-.04),.04,frame);
  }
  const R=.38,D=.28;
  const point=(a,y)=>v(X+D+R*Math.cos(a),y,Z+R*Math.sin(a));
  for(const y of hoopLevels){
    const arc=new T.TorusGeometry(R,.016,8,20,Math.PI/2);
    arc.rotateX(Math.PI/2);
    arc.translate(X+D,y,Z); put(arc,frame);
    for(const s of [1]){
      bar(v(X,y,Z+s*railHalf),point(s*Math.PI/2,y),.016,frame);
      bar(v(X,y-.03,Z+s*railHalf),v(X,y+.03,Z+s*railHalf),.032,frame);
    }
  }
  for(const p of SPEC.divingTower.platforms){
    const y=p.height;
    // Anti-slip steel side step, flush with the bridge.
    const step=roundedBox(T,outerX-X+.036,.09,exitZ-turnZ);
    step.translate((outerX+X-.036)/2,y-.045,(exitZ+turnZ)/2);
    put(step,frame);
    const stops=[[X-.116,turnZ+.05],[outerX-.05,turnZ+.05],[outerX-.05,exitZ-.05]];
    for(const [x,z] of stops)bar(v(x,y,z),v(x,y+1,z),.021);
    for(const h of [.52,1]){
      for(let i=1;i<stops.length;i++){
        const [x,z]=stops[i-1], [xx,zz]=stops[i];
        bar(v(x,y+h,z),v(xx,y+h,zz),.02);
      }
      bar(v(outerX-.05,y+h,exitZ-.05),point(0,y+h),.02);
    }
  }
  for(const y of [2.95,4.96,7.45]){
    bar(point(0,y),v(outerX-.05,y,exitZ-.05),.023,frame);
    bar(v(X,y,Z-railHalf),point(-Math.PI/2,y),.018,frame);
    const arc=new T.TorusGeometry(R,.016,8,20,Math.PI/2);
    arc.rotateZ(-Math.PI/2);arc.rotateX(Math.PI/2);arc.translate(X+D,y,Z);
    put(arc,frame);
  }
  for(const a of [0,.75,1.45])bar(point(a,hoopLevels[0]),point(a,hoopLevels.at(-1)),.012,frame);
}
