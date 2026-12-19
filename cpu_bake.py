"""Compile the shared path tracer's lightmap kernels for a local CPU-only host."""
import re,subprocess,sys
from pathlib import Path
folder=Path(sys.argv[1]).resolve()
code=(folder/'pathtracer.cu').read_text()
shim=r'''
#include <thread>
#include <atomic>
#include <chrono>
#include <algorithm>
using std::max;
using std::min;
#define __host__
#define __device__
#define __global__
#define __align__(n) alignas(n)
#define cudaMalloc(p,n) (*(p)=static_cast<decltype(*(p)+0)>(malloc(n)))
#define cudaMemcpy(d,s,n,kind) memcpy(d,s,n)
#define cudaFree free
#define cudaDeviceSynchronize()
#define cudaEventCreate(x)
#define cudaEventSynchronize(x)
using cudaEvent_t=std::chrono::steady_clock::time_point;
#define cudaEventRecord(x) x=std::chrono::steady_clock::now()
#define cudaEventElapsedTime(ms,a,b) *(ms)=std::chrono::duration<float,std::milli>(b-a).count()
struct dim3{int x=0,y=0;dim3(int x=0,int y=0):x(x),y(y){}};
thread_local dim3 blockIdx,blockDim(1,1),threadIdx;
template<typename F>void runRows(F f,bool progress=false){
    std::atomic<int> idx(0);
    std::vector<std::thread> pool;
    for(int i=0;i<8;i++)pool.emplace_back([&](){
      int y;
      while((y=idx++)<1024){
        if(progress && !(y%64)){printf("row %d\n",y);fflush(stdout);}
        threadIdx.y=y;
        for(threadIdx.x=0;threadIdx.x<1024;threadIdx.x++)f();
      }
    });
    for(auto& t:pool)t.join();
}
'''
code=code.replace('#include <cuda_runtime.h>','').replace('#define PI ',shim+'\n#define PI ')
code=code[:code.index('        for (int ci = 0; ci < sizeof(gtCams)')]+code[code.index('        // 2. Bake Separated'):]
code=re.sub(r'(\w+Kernel)<<<grdLM, blk>>>\((.*)\);',lambda m:'runRows([&]{'+m[1]+'('+m[2]+');},'+str(m[1]=='bakeLightmapKernel').lower()+');',code)
code=code.replace('LM_SPP = 768','LM_SPP = getenv("AZURE_SPP")?atoi(getenv("AZURE_SPP")):768').replace('768spp 5-bounce','CPU 5-bounce')
code=code[:code.index('    if (FILE* tf = fopen("out/timing.json"')]+'''    return 0;
}
'''
(folder/'cpu.cpp').write_text(code)
subprocess.run(['clang++','-O3','-std=c++17','-pthread','-ffp-contract=fast','cpu.cpp','-o','cpu'],cwd=folder,check=True)
