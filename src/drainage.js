// A drip starts at a transverse glazing bar in an open skylight bay.
// The two sagging floors hold a thin film until the lip drains downhill.
export const leaks = [
  {name:'shallow', bay:1, x:8.55, z:9.55, period:2.36, rx:2.16, rz:2.72},
  {name:'deep', bay:8, x:27.45, z:10.25, period:2.71, rx:2.28, rz:3.34},
];

// Emit the identical scalar field for both renderers. Distances are in
// metres, signed wetness is normalized by the water depth at the low point.
// Modulate the shoreline radially, so every wet point connects to its source.
export function drainageSource(cuda=false) {
  const f = x => Number(x).toFixed(4)+(cuda?'f':'');
  const type = cuda?'__device__ inline float':'float';
  const math = k => cuda ? k+'f' : k;
  return `
${type} basinFilm(float x,float z) {
${leaks.map(l=>`  {
    float dx=(x-${f(l.x)})/${f(l.rx)};
    float dz=(z-${f(l.z)})/${f(l.rz)};
    float r=${math('sqrt')}(dx*dx+dz*dz);
    if(r<${f(1.34)}) {
      if(r<${f(0.001)}) return ${f(1)};
      float a=${cuda?'atan2f':'atan'}(dz,dx);
      float lip=${f(1)}+${f(0.106)}*${math('cos')}(${f(5)}*a+x*${f(0.2)})
        +${f(0.079)}*${math('sin')}(${f(9)}*a+${f(l.z)})
        +${f(0.046)}*${math('sin')}(${f(22)}*a)
        +${f(0.017)}*${math('cos')}(${f(63)}*a);
      return lip-r;
    }
  }`).join('\n')}
  return ${f(-1)};
}
`;
}
