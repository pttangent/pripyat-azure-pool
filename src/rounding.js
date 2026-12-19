// Distances in metres. Preserve the six atlas faces and exact outer dimensions.
// Sample equal angles along each half of an edge, with one quad across the flat.
export function roundedBox(T,w,h,d,radius=.012){
  const r=Math.min(radius,.22*Math.min(w,h,d));
  const steps=r>=.009?3:2, n=2*steps+1;
  const g=new T.BoxGeometry(w,h,d,n,n,n);
  const {position:p,normal:m}=g.attributes;
  const core=[w/2-r,h/2-r,d/2-r];
  function offset(x,size){
    const j=Math.round((.5-Math.abs(x)/size)*n);
    return Math.sign(x)*Math.tan((steps-j)*Math.PI/(4*steps));
  }
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const a=offset(x,w),b=offset(y,h),c=offset(z,d);
    const len=Math.hypot(a,b,c);
    m.setXYZ(i,a/len,b/len,c/len);
    p.setXYZ(i,Math.sign(x)*core[0]+a*r/len,Math.sign(y)*core[1]+b*r/len,Math.sign(z)*core[2]+c*r/len);
  }
  g.userData.edgeRadius=r;
  g.userData.arcSteps=steps;
  return g;
}

// A circular fillet tangent to both the cap and the tapered barrel.
export function roundedCylinder(T,top,bottom,h,count=12,barrel=1,far=false){
  const size=Math.max(top,bottom);
  const sides=far?count:Math.max(count,size>.3?72:size>.08?32:size>=.018?20:12);
  const r=Math.min(.009,h*.18,Math.min(top,bottom)*.18);
  const steps=far?2:size>=.04?4:3;
  const rows=2*steps+barrel;
  const g=new T.CylinderGeometry(top,bottom,h,sides,rows);
  const {position:p,normal:m,uv}=g.attributes;
  const angle=Math.atan2(bottom-top,h);
  for(let i=0;i<p.count;i++){
    const row=Math.floor(i/(sides+1));
    const cap=row>rows;
    if(!cap && row>steps && row<steps+barrel){
      const y=(h/2-r)*(1-2*(row-steps)/barrel)+r*Math.sin(angle);
      const x=m.getX(i)/Math.cos(angle),z=m.getZ(i)/Math.cos(angle);
      const rho=(top+bottom)/2-y*Math.tan(angle);
      p.setXYZ(i,x*rho,y,z*rho);
      uv.setY(i,.5+y/h);
      continue;
    }
    const sign=(cap?p.getY(i)>0:row<=steps)?1:-1;
    const t=cap?1:1-(sign>0?row:rows-row)/steps;
    const theta=angle+(sign*Math.PI/2-angle)*t;
    const cy=sign*(h/2-r);
    const cr=(top+bottom)/2-cy*Math.tan(angle)-r/Math.cos(angle);
    const rad=Math.hypot(p.getX(i),p.getZ(i));
    if(rad<1e-8)continue;
    const x=p.getX(i)/rad,z=p.getZ(i)/rad;
    const y=cy+r*Math.sin(theta), rho=cr+r*Math.cos(theta);
    p.setXYZ(i,x*rho,y,z*rho);
    m.setXYZ(i,x*Math.cos(theta),Math.sin(theta),z*Math.cos(theta));
    if(!cap)uv.setY(i,.5+y/h);
  }
  g.userData.edgeRadius=r;
  return g;
}

// Round a lathed or swept moulding without moving either end of the section.
export function filletProfile(points,radius,density=3){
  const out=[];
  for(let i=0;i<points.length;i++){
    const p=points[i];
    if(!i||i===points.length-1){out.push(p);continue;}
    const unit=q=>{
      const dx=q[0]-p[0],dy=q[1]-p[1],len=Math.hypot(dx,dy);
      return [dx/len,dy/len,len];
    };
    const a=unit(points[i-1]),b=unit(points[i+1]);
    const half=Math.acos(Math.min(1,Math.max(-1,a[0]*b[0]+a[1]*b[1])))/2;
    if(half<.001||half>1.565){out.push(p);continue;}
    const inset=Math.min(.44*a[2],.44*b[2],radius/Math.tan(half));
    const r=inset*Math.tan(half),k=inset/(2*Math.cos(half)**2);
    const x=k*(a[0]+b[0]),y=k*(a[1]+b[1]);
    const angle=Math.atan2(inset*a[1]-y,inset*a[0]-x);
    const turn=Math.sign(a[1]*b[0]-a[0]*b[1])*(Math.PI-2*half);
    const n=Math.max(1,Math.ceil(Math.abs(turn)*density));
    for(let j=0;j<=n;j++){
      const t=angle+turn*j/n;
      out.push([p[0]+x+r*Math.cos(t),p[1]+y+r*Math.sin(t)]);
    }
  }
  return out;
}

// A chipped perimeter, rolled at the rim. No repeated regular polyhedron faces.
export function wornChip(T,size,seed=0){
  const loop=[];
  for(let i=0;i<8;i++){
    const a=i*Math.PI/4;
    const r=.83+.14*Math.sin(i*2.73+seed*4.54)+.07*Math.cos(i*4.91-seed);
    loop.push([r*Math.cos(a),r*Math.sin(a)]);
  }
  const points=filletProfile([loop.at(-1),...loop,loop[0]],.085,1.2).slice(1,-1);
  const shape=new T.Shape(points.map(([x,y])=>new T.Vector2(x,y)));
  const g=new T.ExtrudeGeometry(shape,{depth:1.18,bevelSize:.06,bevelThickness:.29,bevelSegments:2});
  g.translate(0,0,-.59);
  g.rotateX(-Math.PI/2);
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++){
    p.setY(i,p.getY(i)*(1+.16*p.getX(i)-.11*p.getZ(i)));
  }
  g.scale(size,size,size);
  g.computeVertexNormals();
  return g;
}
