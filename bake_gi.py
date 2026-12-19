#!/usr/bin/env python3
"""Run RTX 5090 CUDA Path Tracer + Separated GI Lightmap Baker on ai001.
Produces:
  - build-v3/baker/gt_inuse.png & gt_ruin.png (ACES-tonemapped 256-spp 6-bounce Ground Truth PT!)
  - build-v3/baker/lm_{inuse,ruin}_{sky,bounce}.png (visual previews of baked UV2 GI!)
  - build-v3/src/baked_gi.js (embedded HDR gamma-2.2 WebP lightmaps + exact peak scales!)
"""
import os, io, sys, zipfile, struct, base64, subprocess
import numpy as np
from PIL import Image
from gpu_runner import submit_and_wait

ROOT = os.path.dirname(os.path.abspath(__file__))
BAKER = os.path.join(ROOT, 'baker')
ASSETS = os.path.join(ROOT, 'assets')

def set_variant(variant):
    if variant not in ('A', 'B'):
        raise ValueError(f'Unknown variant: {variant}')
    cfg_path = os.path.join(ROOT, 'src', 'variant_config.js')
    with open(cfg_path, 'w') as f:
        f.write(f"// Auto-selected architectural variant ('A' = arched windows, 'B' = portholes + vault skylight strip)\n")
        f.write(f"export const ARCH_VARIANT = '{variant}';\n")
    print(f'[bake] Set ARCH_VARIANT = {variant}', flush=True)

def read_hdrbin(path):
    with open(path, 'rb') as f:
        w, h = struct.unpack('<II', f.read(8))
        arr = np.frombuffer(f.read(w * h * 3 * 4), dtype=np.float32).reshape((h, w, 3))
    return arr

def aces_film(x):
    a, b, c, d, e = 2.51, 0.03, 2.43, 0.59, 0.14
    return np.clip((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0)

def save_gt_png(hdr, out_path, exposure=1.05):
    mapped = aces_film(np.maximum(hdr, 0.0) * exposure)
    srgb = np.clip(np.power(mapped, 1.0 / 2.2) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(srgb, 'RGB').save(out_path)

def encode_hdr_lightmap(hdr, out_preview_png, quality=88):
    # Compute robust HDR peak scale (99.85th percentile of active texels * 1.15, min 0.5)
    nz = hdr[hdr.max(axis=2) > 1e-4]
    peak = float(np.percentile(nz, 99.85) * 1.18) if nz.size > 0 else 1.0
    peak = max(0.35, min(peak, 24.0))
    norm = np.clip(np.maximum(hdr, 0.0) / peak, 0.0, 1.0)
    enc = np.clip(np.power(norm, 1.0 / 2.2) * 255.0, 0, 255).astype(np.uint8)
    im = Image.fromarray(enc, 'RGB')
    im.save(out_preview_png)
    buf = io.BytesIO()
    im.save(buf, format='WEBP', quality=quality, method=6)
    raw = buf.getvalue()
    uri = 'data:image/webp;base64,' + base64.b64encode(raw).decode('ascii')
    return uri, peak, len(raw)

def main():
    variant = None
    for arg in sys.argv[1:]:
        if arg.startswith('--variant='):
            variant = arg.split('=', 1)[1].upper()
    if variant:
        set_variant(variant)

    # Step 1: Export exact shared architecture.js geometry to scene.bin
    subprocess.run(['node', os.path.join(ROOT, 'export_scene.mjs')], check=True)

    # Step 2: Submit CUDA path tracer & baker job to ai001 RTX 5090
    job_py = r'''import subprocess, os
os.makedirs("out", exist_ok=True)
bat = """call "C:\\Program Files (x86)\\Microsoft Visual Studio\\18\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat"
nvcc -O3 -arch=sm_120 -allow-unsupported-compiler -use_fast_math pathtracer.cu -o pathtracer.exe
if errorlevel 1 exit /b %errorlevel%
pathtracer.exe
"""
open("run.bat", "w").write(bat)
r = subprocess.run(["cmd", "/c", "run.bat"], capture_output=True, text=True)
print("RC:", r.returncode, flush=True)
print(r.stdout[-3000:], flush=True)
if r.stderr:
    print("STDERR:", r.stderr[-1500:], flush=True)
if r.returncode != 0:
    raise SystemExit(r.returncode)
'''
    out_zip = os.path.join(BAKER, 'bake-out.zip')
    jid, _ = submit_and_wait({
        'job.py': job_py,
        'pathtracer.cu': ('path', os.path.join(BAKER, 'pathtracer.cu')),
        'ceramic.inc': ('path', os.path.join(BAKER, 'ceramic.inc')),
        'drainage.inc': ('path', os.path.join(BAKER, 'drainage.inc')),
        'scene.bin': ('path', os.path.join(BAKER, 'scene.bin')),
        'birch_leaf_alpha_256.bin': ('path', os.path.join(ASSETS, 'birch_leaf_alpha_256.bin')),
        'cosmic_mosaic_256x144.rgb': ('path', os.path.join(ASSETS, 'cosmic_mosaic_256x144.rgb')),
    }, out_zip_path=out_zip, timeout_s=480)

    with zipfile.ZipFile(out_zip) as z:
        assert z.testzip() is None, 'Corrupt bake output zip'
        z.extractall(BAKER)
    print(f'[bake] Extracted RTX 5090 outputs from job {jid}')

    # Step 3: Save Ground Truth PT PNGs (with shadow lift & highlight compression matching WebGL2!)
    gt_inuse = read_hdrbin(os.path.join(BAKER, 'gt_inuse.hdrbin'))
    gt_ruin  = read_hdrbin(os.path.join(BAKER, 'gt_ruin.hdrbin'))
    save_gt_png(gt_inuse, os.path.join(BAKER, 'gt_inuse.png'), exposure=1.34)
    save_gt_png(gt_ruin,  os.path.join(BAKER, 'gt_ruin.png'),  exposure=1.36)
    if variant:
        save_gt_png(gt_inuse, os.path.join(BAKER, f'gt_inuse_{variant}.png'), exposure=1.34)
        save_gt_png(gt_ruin,  os.path.join(BAKER, f'gt_ruin_{variant}.png'),  exposure=1.36)

    # Step 4: Encode all 4 separated GI lightmaps into compact HDR-scaled WebP data URIs!
    inuse_sky_uri, s_is, b_is = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'inuse_sky.hdrbin')),    os.path.join(BAKER, 'lm_inuse_sky.png'), 86)
    inuse_bnc_uri, s_ib, b_ib = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'inuse_bounce.hdrbin')), os.path.join(BAKER, 'lm_inuse_bounce.png'), 86)
    ruin_sky_uri,  s_rs, b_rs = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'ruin_sky.hdrbin')),     os.path.join(BAKER, 'lm_ruin_sky.png'), 86)
    ruin_bnc_uri,  s_rb, b_rb = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'ruin_bounce.hdrbin')),  os.path.join(BAKER, 'lm_ruin_bounce.png'), 86)

    js_path = os.path.join(ROOT, 'src', 'baked_gi.js')
    with open(js_path, 'w') as f:
        f.write(f'// Auto-generated RTX 5090 CUDA 5-bounce separated GI lightmaps (job {jid})\n')
        f.write('export const BAKED_GI = {\n')
        f.write('  available: true,\n')
        f.write(f'  inuseSkyUri: "{inuse_sky_uri}",\n')
        f.write(f'  inuseBounceUri: "{inuse_bnc_uri}",\n')
        f.write(f'  ruinSkyUri: "{ruin_sky_uri}",\n')
        f.write(f'  ruinBounceUri: "{ruin_bnc_uri}",\n')
        f.write(f'  scales: {{ inuseSky: {s_is:.4f}, inuseBounce: {s_ib:.4f}, ruinSky: {s_rs:.4f}, ruinBounce: {s_rb:.4f} }},\n')
        f.write('};\n')

    total_kb = (b_is + b_ib + b_rs + b_rb) / 1024.0
    print(f'[bake] Encoded 4x 1024x1024 GI maps ({total_kb:.1f} KB total WebP):')
    print(f'       inuseSky={s_is:.3f} ({b_is/1024:.1f}KB), inuseBounce={s_ib:.3f} ({b_ib/1024:.1f}KB)')
    print(f'       ruinSky={s_rs:.3f} ({b_rs/1024:.1f}KB),  ruinBounce={s_rb:.3f} ({b_rb/1024:.1f}KB)')

if __name__ == '__main__':
    main()
