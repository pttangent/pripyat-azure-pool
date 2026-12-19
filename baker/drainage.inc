
__device__ inline float basinFilm(float x,float z) {
  {
    float dx=(x-8.5500f)/2.1600f;
    float dz=(z-9.5500f)/2.7200f;
    float r=sqrtf(dx*dx+dz*dz);
    if(r<1.3400f) {
      if(r<0.0010f) return 1.0000f;
      float a=atan2f(dz,dx);
      float lip=1.0000f+0.1060f*cosf(5.0000f*a+x*0.2000f)
        +0.0790f*sinf(9.0000f*a+9.5500f)
        +0.0460f*sinf(22.0000f*a)
        +0.0170f*cosf(63.0000f*a);
      return lip-r;
    }
  }
  {
    float dx=(x-27.4500f)/2.2800f;
    float dz=(z-10.2500f)/3.3400f;
    float r=sqrtf(dx*dx+dz*dz);
    if(r<1.3400f) {
      if(r<0.0010f) return 1.0000f;
      float a=atan2f(dz,dx);
      float lip=1.0000f+0.1060f*cosf(5.0000f*a+x*0.2000f)
        +0.0790f*sinf(9.0000f*a+10.2500f)
        +0.0460f*sinf(22.0000f*a)
        +0.0170f*cosf(63.0000f*a);
      return lip-r;
    }
  }
  return -1.0000f;
}
