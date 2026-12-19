// Longitudinal coordinate runs from the petiole to the leaf tip.
// Five samples across each row form a fold at the midrib and lifted margins.
export function birchLamina(THREE) {
  const p=[],uv=[],faces=[];
  for(let i=0;i<=14;i++){
    const t=i/14;
    const width=0.023*Math.pow(Math.sin(Math.PI*t),0.76)*(1.36-0.82*t)*(i%2?0.92:1);
    for(let k=0;k<=4;k++){
      const s=(k-2)/2;
      const x=s*width+0.002*Math.sin(t*5);
      const y=0.004*s*s*Math.sin(Math.PI*t)*(1+0.5*s*Math.sin(t*9))+
        0.009*Math.pow(Math.max(0,t-0.60)/0.4,2);
      p.push(x,y,-0.072*t);
      uv.push(0.5+s*0.5,t);
      if(i<14 && k<4){
        const a=i*5+k;
        if(i>0) faces.push(a,a+1,a+5);
        if(i<13) faces.push(a+1,a+6,a+5);
      }
    }
  }
  // A short flattened petiole.
  const a=p.length/3;
  p.push(-0.0007,0,0.016,0.0007,0,0.016,0,0,-0.003);
  uv.push(0.49,0,0.51,0,0.5,0.04);
  faces.push(a,a+1,a+2);
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(p,3));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geo.setIndex(faces);
  geo.computeVertexNormals();
  return geo;
}

// A broken pane has two flat faces and a cut edge, not a pointed cone.
export function paneShard(THREE){
  const outline=new THREE.Shape();
  outline.moveTo(-0.059,-0.018);
  outline.lineTo(-0.024,0.026);
  outline.lineTo(0.015,0.012);
  outline.lineTo(0.071,-0.025);
  outline.closePath();
  const geo=new THREE.ExtrudeGeometry(outline,{depth:.0027,bevelEnabled:true,bevelThickness:.00015,bevelSize:.00012,bevelSegments:2});
  geo.rotateX(-Math.PI/2);
  return geo;
}

// Lower each transformed object until the first vertex touches the support.
export function settle(THREE,geometry,matrix,height) {
  const p=geometry.attributes.position, q=new THREE.Vector3();
  let gap=Infinity;
  for(let i=0;i<p.count;i++){
    q.fromBufferAttribute(p,i).applyMatrix4(matrix);
    gap=Math.min(gap,q.y-height(q.x,q.z));
  }
  matrix.elements[13]+=0.00025-gap;
  return matrix;
}

// The UV midline follows the central fold. Small lateral veins angle
// towards the tip and break up as they approach the dry margin.
export function dryLeafMaps(THREE) {
  const size=256;
  const pigment=new Uint8Array(size*size*4), relief=new Uint8Array(pigment.length);
  let seed=93;
  for(let y=0;y<size;y++) for(let x=0;x<size;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const t=y/size, u=x/size-0.5, w=Math.abs(u)*2;
    const rib=Math.exp(-Math.pow(u*54,2))*(1-t*0.7);
    const vein=(1-w*w)*Math.pow(0.5+0.5*Math.cos((t*8.5-w*0.85-0.24*w*w+(u>0?0:0.18))*Math.PI*2),15);
    const grain=seed/4294967296-0.5;
    const speck=grain>0.48?0.36:0;
    const k=(y*size+x)*4;
    const light=0.95+0.38*rib+0.19*vein-0.26*w*w+0.10*grain-speck;
    pigment.set([Math.min(255,150*light),114*light,55*light,255],k);
    const h=100+95*rib+41*vein+21*grain;
    relief.set([h,h,h,255],k);
  }
  const texture=data=>{
    const m=new THREE.DataTexture(data,size,size);
    m.magFilter=THREE.LinearFilter;
    m.minFilter=THREE.LinearMipmapLinearFilter;
    m.generateMipmaps=true;
    m.needsUpdate=true;
    return m;
  };
  const map=texture(pigment);
  map.colorSpace=THREE.SRGBColorSpace;
  return {map,bumpMap:texture(relief),bumpScale:0.00032};
}
