// Base glaze sRGB bytes before firing variation and joint weathering.
export const basinGlaze={floor:[162,212,219],wall:[154,207,214]};
// All lengths in metres. Pitch includes the bed joint. The shoulders
// on either side are rounded glaze, not extra mortar.
export const ceramics={
  large:{pitch:.40,joint:.006,lip:.003},
  small:{pitch:.25,joint:.004,lip:.002},
  slope:.38,
};
export function ceramicConstants(cuda=false){
  const f=x=>x.toFixed(6)+(cuda?'f':'');
  return ['large','small'].flatMap(k=>Object.entries(ceramics[k]).map(
    ([name,value])=>'#define '+(k+'_'+name).toUpperCase()+' '+f(value)
  )).concat('#define LIP_SLOPE '+f(ceramics.slope)).join('\n')+'\n';
}

// Integrate a periodic strip over the pixel footprint. At distance the
// fractional coverage tends to joint / pitch rather than a flashing line.
export const ceramicGLSL=ceramicConstants()+`
vec2 jointIntegral(vec2 p,float width){
  vec2 shifted=p+width*.5;
  return floor(shifted)*width+min(fract(shifted),vec2(width));
}
float jointCoverage(vec2 grid,vec2 footprint,float width){
  vec2 span=clamp(footprint,vec2(.0001),vec2(1.));
  vec2 coverage=(jointIntegral(grid+.5*span,width)-jointIntegral(grid-.5*span,width))/span;
  return clamp(1.-(1.-coverage.x)*(1.-coverage.y),0.,1.);
}
vec2 lipGradient(vec2 delta,float joint,float lip,vec2 footprint){
  vec2 d=abs(delta)-.5*joint;
  vec2 t=clamp(1.-d/lip,0.,1.);
  return -sign(delta)*LIP_SLOPE*t*t*step(vec2(0.),d)*
    (1.-smoothstep(vec2(lip*.5),vec2(lip*3.),footprint));
}
`;
