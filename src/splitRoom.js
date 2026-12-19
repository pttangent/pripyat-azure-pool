// Clip at the solid changing-room partition after the lightmap unwrap.
// No cap: these are two draw batches of one continuous surface. Interpolate
// all attributes, including the original bake coordinates, at the cut.
export function splitRoom(THREE,mesh,z=24){
  const g=mesh.geometry;
  const pos=g.attributes.position;
  const world=new THREE.Vector3();
  const dist=Array.from({length:pos.count},(_,i)=>
    world.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld).z-z);
  if(!dist.some(d=>d<0) || !dist.some(d=>d>0)) return;
  const index=g.index?.array ?? dist.map((_,i)=>i);
  function half(sign){
    const out=new THREE.BufferGeometry();
    const points=[];
    for(let i=0;i<index.length;i+=3){
      const poly=[];
      for(let j=0;j<3;j++){
        const a=index[i+j],b=index[i+(j+1)%3];
        if(sign*dist[a]>=0) poly.push([a,a,0]);
        if(dist[a]*dist[b]<0){
          const lo=Math.min(a,b),hi=Math.max(a,b);
          poly.push([lo,hi,dist[lo]/(dist[lo]-dist[hi])]);
        }
      }
      for(let j=2;j<poly.length;j++) points.push(poly[0],poly[j-1],poly[j]);
    }
    for(const [key,attr] of Object.entries(g.attributes)){
      const n=attr.itemSize,values=new Float32Array(points.length*n);
      points.forEach(([a,b,t],i)=>{
        for(let j=0;j<n;j++) values[i*n+j]=attr.array[a*n+j]*(1-t)+attr.array[b*n+j]*t;
      });
      out.setAttribute(key,new THREE.BufferAttribute(values,n));
    }
    return out;
  }
  const other=mesh.clone();
  mesh.geometry=half(-1);
  other.geometry=half(1);
  mesh.parent.add(other);
}
