#!/usr/bin/env python3
"""Non-blocking RTX 5090 CUDA Volumetric 3D PBR Texture Baker driver (INTERVENE.md #17 & #17b).
Bakes 3 stackable volumetric 3D cause sets (wall_peel, floor_grime, debris) into compact seamless WebP
embedded maps in src/baked_textures.js + visual preview sheet in baker/vol_textures_preview.jpg."""
import os, io, sys, zipfile, base64, argparse
import numpy as np
from PIL import Image, ImageDraw
from gpu_step import submit_zip, poll_once, ROOT, BAKER

TEX_SZ = 512
SETS = ['wall_peel', 'floor_grime', 'debris']
MAPS = ['alb', 'nrm', 'rma']


def submit_voltex():
    job_py = r'''import subprocess, os
os.makedirs("out", exist_ok=True)
bat = """call "C:\\Program Files (x86)\\Microsoft Visual Studio\\18\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat"
nvcc -O3 -arch=sm_120 -allow-unsupported-compiler -use_fast_math vol_tex_baker.cu -o vol_tex_baker.exe
if errorlevel 1 exit /b %errorlevel%
vol_tex_baker.exe
"""
open("run.bat", "w").write(bat)
r = subprocess.run(["cmd", "/c", "run.bat"], capture_output=True, text=True)
print("RC:", r.returncode, flush=True)
print(r.stdout[-2000:], flush=True)
if r.stderr:
    print("STDERR:", r.stderr[-1000:], flush=True)
if r.returncode != 0:
    raise SystemExit(r.returncode)
'''
    return submit_zip({
        'job.py': job_py,
        'vol_tex_baker.cu': ('path', os.path.join(BAKER, 'vol_tex_baker.cu')),
    })


def encode_rgb_webp(raw_path, quality=80, resize_to=None):
    arr = np.fromfile(raw_path, dtype=np.uint8).reshape((TEX_SZ, TEX_SZ, 3))
    im = Image.fromarray(arr, 'RGB')
    if resize_to and resize_to != TEX_SZ:
        im = im.resize((resize_to, resize_to), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='WEBP', quality=quality, method=6)
    raw = buf.getvalue()
    uri = 'data:image/webp;base64,' + base64.b64encode(raw).decode('ascii')
    return im, uri, len(raw)


def finish_voltex(jid, zip_out):
    tex_dir = os.path.join(BAKER, 'voltex')
    os.makedirs(tex_dir, exist_ok=True)
    with zipfile.ZipFile(zip_out) as z:
        assert z.testzip() is None, 'Corrupt voltex zip'
        z.extractall(tex_dir)

    uris = {}
    total_bytes = 0
    sheet = Image.new('RGB', (384 * 3, 384 * 3), (18, 20, 22))
    draw = ImageDraw.Draw(sheet)

    # Keep total embedded footprint sleek (~220-320 KB) so HTML stays far below 3,000,000 base64 Gallery limit!
    qual_map = {'alb': 78, 'nrm': 82, 'rma': 80}
    for row, sname in enumerate(SETS):
        for col, mname in enumerate(MAPS):
            key = f'{sname}_{mname}'
            raw_p = os.path.join(tex_dir, f'{key}.rgb')
            im, uri, nb = encode_rgb_webp(raw_p, quality=qual_map[mname], resize_to=512)
            uris[key] = uri
            total_bytes += nb
            im.save(os.path.join(tex_dir, f'{key}.png'))
            thumb = im.resize((384, 384), Image.LANCZOS)
            sheet.paste(thumb, (col * 384, row * 384))
            lbl = f'{sname.upper()} · {mname.upper()} ({nb/1024:.1f}KB)'
            x0, y0 = col * 384 + 8, row * 384 + 8
            draw.rectangle([x0 - 3, y0 - 2, x0 + len(lbl) * 7 + 6, y0 + 16], fill=(0, 0, 0))
            draw.text((x0, y0), lbl, fill=(245, 240, 200))

    prev_path = os.path.join(BAKER, 'vol_textures_preview.jpg')
    sheet.save(prev_path, quality=92)

    js_path = os.path.join(ROOT, 'src', 'baked_textures.js')
    with open(js_path, 'w') as f:
        f.write(f'// Auto-generated RTX 5090 CUDA Stackable Volumetric 3D PBR Textures (job {jid})\n')
        f.write('// INTERVENE.md #17 & #17b: peeling/spalling shells, floor grime/crusts, 3D birch leaf & rubble scatter\n')
        f.write('export const VOL_TEXTURES = {\n')
        for k, u in uris.items():
            f.write(f'  {k}: "{u}",\n')
        f.write('};\n')

    print(f'VOLTEX_DONE job={jid} total_kb={total_bytes/1024:.1f} preview={prev_path}', flush=True)


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('submit')
    pl = sub.add_parser('poll')
    pl.add_argument('--job', required=True)
    pl.add_argument('--wait', type=float, default=6.5)
    args = p.parse_args()
    if args.cmd == 'submit':
        submit_voltex()
    elif args.cmd == 'poll':
        zip_out = os.path.join(BAKER, 'voltex-out.zip')
        st, _ = poll_once(args.job, wait_s=args.wait, out_zip_path=zip_out)
        if st == 'done':
            finish_voltex(args.job, zip_out)
            print('STATUS=DONE', flush=True)
        else:
            print(f'STATUS={st}', flush=True)


if __name__ == '__main__':
    main()
