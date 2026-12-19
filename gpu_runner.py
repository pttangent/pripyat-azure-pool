#!/usr/bin/env python3
"""Reusable remote RTX 5090 job submitter for Azure Pool v3 (baking + Chrome capture)."""
import zipfile, io, os, time, subprocess, json, sys

TOKEN = os.environ['GPU_NODE_TOKEN']  # set in your environment; never commit it
# Preserve the hosted runner's proxy convention. Local installs can use
# a direct connection or specify GPU_NODE_PROXY explicitly.
_host_proxy = os.environ.get('HTTPS_PROXY')
PROXY = os.environ.get('GPU_NODE_PROXY',
                       _host_proxy.rsplit(':', 1)[0] + ':3130' if _host_proxy else '')
BASE = os.environ.get('GPU_NODE_BASE', 'http://localhost:8765')

def curl(*args, max_time=300):
    r = subprocess.run(
        ['curl', '--fail', '--retry', '0' if '-F' in args else '2', '--retry-all-errors', '--max-time', str(max_time),
         '-sS', '--proxy', PROXY, '-H', '@-', *args],
        input=f'Authorization: Bearer {TOKEN}\n',
        capture_output=True, text=True
    )
    if r.returncode != 0:
        raise RuntimeError(f"curl failed ({r.returncode}): {r.stderr[:400]}")
    return r.stdout

def submit_and_wait(files_dict, out_zip_path=None, timeout_s=600):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        for arcname, data in files_dict.items():
            if isinstance(data, tuple) and data[0] == 'path':
                z.write(data[1], arcname)
            else:
                z.writestr(arcname, data)
    zip_path = '/tmp/v3_ai001_job.zip'
    with open(zip_path, 'wb') as f:
        f.write(buf.getvalue())
    jid = json.loads(curl('-F', f'file=@{zip_path}', BASE + '/jobs'))['job_id']
    print(f'[ai001] submitted job {jid} ({len(buf.getvalue())/1024:.1f} KB)', flush=True)
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        time.sleep(3)
        s = json.loads(curl(f'{BASE}/jobs/{jid}'))
        st = s.get('state', '')
        if st == 'done' or st.startswith(('failed', 'error', 'unknown')):
            print(f'[ai001] job {jid} -> {st} ({time.time()-t0:.1f}s)', flush=True)
            if s.get('log_tail'):
                print(s['log_tail'][-2000:], flush=True)
            if st != 'done':
                raise RuntimeError(f'ai001 job {jid} ended with {st}')
            if out_zip_path:
                os.makedirs(os.path.dirname(os.path.abspath(out_zip_path)), exist_ok=True)
                curl('-o', out_zip_path, f'{BASE}/jobs/{jid}/out')
            return jid, s
    raise TimeoutError(f'ai001 job {jid} timed out after {timeout_s}s')

if __name__ == '__main__':
    if '--test-cuda' in sys.argv:
        cu_code = r'''
#include <stdio.h>
__global__ void k(int *a){ a[threadIdx.x] = threadIdx.x * 7; }
int main(){
    int *d, h[4]; cudaMalloc(&d, 16); k<<<1,4>>>(d);
    cudaMemcpy(h, d, 16, cudaMemcpyDeviceToHost);
    printf("CUDA_OK %d %d %d %d\n", h[0], h[1], h[2], h[3]);
    return 0;
}
'''
        job_py = r'''import subprocess, os
bat = """call "C:\\Program Files (x86)\\Microsoft Visual Studio\\18\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat"
nvcc -O3 -arch=sm_120 -allow-unsupported-compiler test.cu -o test.exe
if errorlevel 1 exit /b %errorlevel%
test.exe
"""
open("run.bat", "w").write(bat)
r = subprocess.run(["cmd", "/c", "run.bat"], capture_output=True, text=True)
print("RC:", r.returncode)
print(r.stdout[-1500:])
print(r.stderr[-1500:])
if r.returncode != 0:
    raise SystemExit(r.returncode)
'''
        submit_and_wait({'job.py': job_py, 'test.cu': cu_code})
