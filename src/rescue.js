import {roundedBox, roundedCylinder} from './rounding.js';
// A closed shell shared by both renderers. The four bands are part of
// the shell topology, so there is no second surface fighting the paint.
export function buildRescueRing(THREE, x, add, packer, pending) {
  function line(geometry, turns) {
    const uv=geometry.attributes.uv;
    for(let j=0;j<uv.count;j++) uv.setX(j,uv.getX(j)*turns);
    add(geometry,'ringRope');
  }
  const y=1.82, z=0.525, R=0.30, r=0.075;
  const ring=new THREE.TorusGeometry(R,r,20,96);
  ring.translate(x,y,z);
  const chart=packer.request('rescue_'+x,2*Math.PI*R,2*Math.PI*r,2.4);
  const indices=[[],[]];
  for(let i=0;i<ring.index.count;i+=6){
    const sector=(i/6)%24;
    const subset=indices[sector<2 || sector>=22 ? 1:0];
    for(let j=0;j<6;j++) subset.push(ring.index.getX(i+j));
  }
  for(const [k,key] of ['ringShell','ringBand'].entries()){
    const g=ring.clone();
    g.setIndex(indices[k]);
    const uv=g.attributes.uv;
    pending.push({geo:g,chart,mapFn:(_,y,z,i)=>[uv.getX(i),uv.getY(i)]});
    add(g,key,true);
  }

  // Seat the inside of the ring on two open cradles. The retaining
  // lips are in front of the shell so the ring can lift straight up.
  for(const dx of [-0.085,0.085]){
    const seat=y+Math.sqrt((R-r)**2-dx*dx);
    const plate=roundedBox(THREE,0.062,0.15,0.008);
    plate.translate(x+dx,seat-0.048,0.444);
    add(plate,'steelFrame');
    for(const dy of [-0.100,0.008]){
      const bolt=roundedCylinder(THREE,0.009,0.009,0.008,6);
      bolt.rotateX(Math.PI/2); bolt.translate(x+dx,seat+dy,0.452);
      add(bolt,'steelChrome');
    }
    const path=new THREE.CatmullRomCurve3([[0.446,0],[0.525,0],[0.589,0],[0.607,0.012],[0.611,0.059]]
      .map(([depth,h])=>new THREE.Vector3(x+dx,seat-0.011+h,depth)));
    add(new THREE.TubeGeometry(path,16,0.011,10,false),'steelFrame');
    const cap=new THREE.SphereGeometry(0.011,10,6);
    cap.translate(x+dx,seat+0.048,0.611);
    add(cap,'steelFrame');
  }
  // A slack grab line held by four webbing loops. Keep it outside the
  // foam even at the top where the line's weight pulls it inward.
  const points=[];
  for(let i=0;i<96;i++){
    const a=i*Math.PI/48, sag=Math.sin(2*a)**2;
    const radius=R+r+0.008+0.072*sag;
    points.push(new THREE.Vector3(x+radius*Math.cos(a),y+radius*Math.sin(a)-0.031*sag,z+0.009*Math.sin(4*a)));
  }
  line(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points,true),144,0.0075,8,true),34);
  for(let i=0;i<4;i++){
    const keeper=new THREE.TorusGeometry(0.011,0.0045,6,14);
    keeper.rotateX(Math.PI/2); keeper.translate(R+r+0.007,0,0);
    keeper.rotateZ(i*Math.PI/2); keeper.translate(x,y,z);
    add(keeper,'ringRope');
  }

  // A removable coil on its own peg. A loose lead runs to the lower
  // grab-line keeper without pinning the ring to the wall.
  const peg=roundedCylinder(THREE,0.014,0.014,0.19,12);
  peg.rotateX(Math.PI/2); peg.translate(x,1.322,0.53);
  add(peg,'steelFrame');
  const coil=[new THREE.Vector3(x,1.437,0.538),
    new THREE.Vector3(x-0.029,1.406,0.54),new THREE.Vector3(x-0.061,1.36,0.48)];
  for(let i=0;i<=12*32;i++){
    const a=2*Math.PI*i/32-0.38;
    const loose=0.5-0.5*Math.cos(a);
    coil.push(new THREE.Vector3(x+0.132*Math.sin(a)+loose*0.01*Math.sin(a/3),
      1.342-loose*(0.684+0.029*Math.sin(a/5)),0.458+0.011*i/32));
  }
  coil.push(new THREE.Vector3(x+0.02,1.35,0.603),new THREE.Vector3(x+0.063,1.29,0.607),
    new THREE.Vector3(x+0.049,1.11,0.606));
  line(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(coil),440,0.005,6,false),352);
}
