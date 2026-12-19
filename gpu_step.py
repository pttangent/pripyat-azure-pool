#!/usr/bin/env python3
"""Non-blocking (<8s per call) ai001 RTX 5090 submit/poll driver for Azure Pool v3.
Prevents CLI background-task stalls while driving CUDA baking, volumetric texture baking,
and RTX 5090 Chrome headless screenshot captures."""
import os, io, sys, time, json, zipfile, struct, base64, subprocess, argparse
import numpy as np
from PIL import Image, ImageDraw
from gpu_runner import curl, BASE

ROOT = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(ROOT)
BAKER = os.path.join(ROOT, 'baker')
ASSETS = os.path.join(ROOT, 'assets')
CONCEPT_V4 = os.path.join(PROJ, 'concept', 'media-generation-photorealistic-architectural-c-0-70252fdb-0728-4849-b999-370b1debb78c.webp')


def submit_zip(files_dict):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        for arcname, data in files_dict.items():
            if isinstance(data, tuple) and data[0] == 'path':
                z.write(data[1], arcname)
            else:
                z.writestr(arcname, data)
    zip_path = '/tmp/v3_ai001_step.zip'
    with open(zip_path, 'wb') as f:
        f.write(buf.getvalue())
    jid = json.loads(curl('-F', f'file=@{zip_path}', BASE + '/jobs'))['job_id']
    print(f'JOB_ID={jid} SIZE_KB={len(buf.getvalue())/1024:.1f}', flush=True)
    return jid


def poll_once(jid, wait_s=7.0, out_zip_path=None):
    t0 = time.time()
    last_state = 'unknown'
    while True:
        s = json.loads(curl(f'{BASE}/jobs/{jid}', max_time=10))
        st = s.get('state', 'unknown')
        last_state = st
        if st == 'done':
            if s.get('log_tail'):
                print(s['log_tail'][-1500:], flush=True)
            if out_zip_path:
                os.makedirs(os.path.dirname(os.path.abspath(out_zip_path)), exist_ok=True)
                curl('-o', out_zip_path, f'{BASE}/jobs/{jid}/out')
            return 'done', s
        if st.startswith(('failed', 'error')):
            if s.get('log_tail'):
                print(s['log_tail'][-2000:], flush=True)
            raise RuntimeError(f'ai001 job {jid} failed: {st}')
        if time.time() - t0 >= wait_s:
            return last_state, s
        time.sleep(2.0)


def get_shots(mode):
    shots = [
        ('inuse', 'state=inuse&camera=A&bounce=1'),
        ('ruin',  'state=ruin&camera=A&bounce=1'),
        ('inuse_nogi', 'state=inuse&camera=A&bounce=0'),
        ('ruin_nogi',  'state=ruin&camera=A&bounce=0'),
    ]
    if mode == 'compare':
        shots += [('window', 'state=ruin&camera=window&bounce=1')]
    if mode in ('details', 'all'):
        shots += [
            ('window_inuse', 'state=inuse&camera=window&bounce=1'),
            ('window',       'state=ruin&camera=window&bounce=1'),
            ('blocks_ruin',  'state=ruin&camera=blocks&bounce=1'),
            ('joint',        'state=inuse&camera=joint&bounce=1'),
            ('tower',        'state=inuse&camera=tower&bounce=1'),
            ('pendant',      'state=inuse&camera=pendant&bounce=1'),
        ]
    if mode == 'all':
        shots += [
            ('B_inuse', 'state=inuse&camera=B&bounce=1'),
            ('C_ruin',  'state=ruin&camera=C&bounce=1'),
        ]
    return shots


def submit_capture(html_path, mode='details'):
    shots = get_shots(mode)
    shots_json = json.dumps(shots)
    job_py = f'''import subprocess, os, json
from concurrent.futures import ThreadPoolExecutor
exe = r"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
os.makedirs("out", exist_ok=True)
shots = json.loads({shots_json!r})
base_url = "file:///" + os.path.join(os.getcwd(), "index.html").replace("\\\\", "/")
def run_shot(item):
    name, qs = item
    url = f"{{base_url}}?{{qs}}&capture&still&time=12"
    out = os.path.abspath(f"out/{{name}}.png")
    r = subprocess.run([
        exe, "--headless=new", "--no-sandbox", "--disable-dev-shm-usage",
        "--use-angle=d3d11", "--window-size=1920,1080", "--hide-scrollbars",
        "--virtual-time-budget=12000",
        "--user-data-dir=" + os.path.abspath("prof-" + name),
        "--screenshot=" + out, url
    ], capture_output=True, text=True, timeout=120)
    sz = os.path.getsize(out) if os.path.exists(out) else 0
    print(f"SHOT {{name}}: rc={{r.returncode}} size={{sz}}", flush=True)
with ThreadPoolExecutor(max_workers=3) as ex:
    list(ex.map(run_shot, shots))
# Optional fast remote WebP q95 re-encoding to cut download 6x (~2.5MB vs 18MB!)
try:
    from PIL import Image
    for name, _ in shots:
        p = os.path.abspath(f"out/{{name}}.png")
        if os.path.exists(p) and os.path.getsize(p) > 40000:
            im = Image.open(p).convert("RGB")
            im.save(os.path.abspath(f"out/{{name}}.webp"), format="WEBP", quality=94, method=4)
            os.remove(p)
    print("REMOTE_WEBP_OK", flush=True)
except Exception as e:
    print("REMOTE_WEBP_FALLBACK:", e, flush=True)
'''
    return submit_zip({
        'job.py': job_py,
        'index.html': ('path', html_path),
    })


def finish_capture(out_dir, zip_out, mode='details', gt_variant='auto', label_prefix='BUILD-v3'):
    shots = get_shots(mode)
    with zipfile.ZipFile(zip_out) as z:
        assert z.testzip() is None, 'Corrupt capture zip'
        names = set(z.namelist())
        z.extractall(out_dir)
        for name, _ in shots:
            png_p = os.path.join(out_dir, f'{name}.png')
            webp_p = os.path.join(out_dir, f'{name}.webp')
            if f'{name}.webp' in names:
                assert z.getinfo(f'{name}.webp').file_size > 15000, f'Suspiciously small {name}.webp'
                Image.open(webp_p).convert('RGB').save(png_p)
            else:
                assert f'{name}.png' in names, f'Missing {name}.png'
                assert z.getinfo(f'{name}.png').file_size > 40000, f'Suspiciously small {name}.png'

    def fit(im, w, h):
        return im.convert('RGB').resize((w, h), Image.LANCZOS)

    cw, ch = 960, 540
    inuse_im = fit(Image.open(os.path.join(out_dir, 'inuse.png')), cw, ch)
    ruin_im  = fit(Image.open(os.path.join(out_dir, 'ruin.png')), cw, ch)
    inuse_ng = fit(Image.open(os.path.join(out_dir, 'inuse_nogi.png')), cw, ch)
    ruin_ng  = fit(Image.open(os.path.join(out_dir, 'ruin_nogi.png')), cw, ch)

    concept = Image.open(CONCEPT_V4).convert('RGB')
    c_half = concept.width // 2
    c_left  = fit(concept.crop((0, 0, c_half, concept.height)), cw, ch)
    c_right = fit(concept.crop((c_half, 0, concept.width, concept.height)), cw, ch)

    if gt_variant in ('A', 'B'):
        gt_inuse_p = os.path.join(BAKER, f'gt_inuse_{gt_variant}.png')
        gt_ruin_p  = os.path.join(BAKER, f'gt_ruin_{gt_variant}.png')
    elif gt_variant == 'none':
        gt_inuse_p = gt_ruin_p = ''
    else:
        gt_inuse_p = os.path.join(BAKER, 'gt_inuse.png')
        gt_ruin_p  = os.path.join(BAKER, 'gt_ruin.png')
    has_gt = bool(gt_inuse_p) and os.path.exists(gt_inuse_p) and os.path.exists(gt_ruin_p)

    rows = 4 if has_gt else 3
    sheet = Image.new('RGB', (cw * 2, ch * rows), (12, 18, 20))
    sheet.paste(c_left,  (0, 0))
    sheet.paste(c_right, (cw, 0))
    row_rt = 1
    labels = [
        (12, 12, 'CONCEPT v4 — 1986 IN USE'),
        (cw + 12, 12, 'CONCEPT v4 — PRESENT RUIN (Phase 1: NO giant/vines)'),
    ]
    if has_gt:
        sheet.paste(fit(Image.open(gt_inuse_p), cw, ch), (0, ch))
        sheet.paste(fit(Image.open(gt_ruin_p), cw, ch),  (cw, ch))
        labels += [
            (12, ch + 12, f'{label_prefix} CUDA GT PT (256 spp) — 1986'),
            (cw + 12, ch + 12, f'{label_prefix} CUDA GT PT (256 spp) — RUIN'),
        ]
        row_rt = 2

    sheet.paste(inuse_im, (0, ch * row_rt))
    sheet.paste(ruin_im,  (cw, ch * row_rt))
    sheet.paste(inuse_ng, (0, ch * (row_rt + 1)))
    sheet.paste(ruin_ng,  (cw, ch * (row_rt + 1)))

    draw = ImageDraw.Draw(sheet)
    labels += [
        (12, ch * row_rt + 12, f'{label_prefix} REALTIME + BAKED GI — 1986 (G-KEY ON)'),
        (cw + 12, ch * row_rt + 12, f'{label_prefix} REALTIME + BAKED GI — RUIN (G-KEY ON)'),
        (12, ch * (row_rt + 1) + 12, f'{label_prefix} REALTIME — 1986 (G-KEY OFF)'),
        (cw + 12, ch * (row_rt + 1) + 12, f'{label_prefix} REALTIME — RUIN (G-KEY OFF)'),
    ]
    for x, y, txt in labels:
        draw.rectangle([x - 4, y - 2, x + len(txt) * 7 + 8, y + 18], fill=(0, 0, 0))
        draw.text((x, y), txt, fill=(245, 240, 210))

    comp_path = os.path.join(out_dir, 'comparison.jpg')
    sheet.save(comp_path, quality=92)
    print(f'SAVED comparison -> {comp_path}', flush=True)

    if mode == 'compare':
        shots += [('window', 'state=ruin&camera=window&bounce=1')]
    if mode in ('details', 'all'):
        grid_items = [
            ('window_inuse', 'WINDOW 1986: Equal 4-Side Margins & Dense Green Forest'),
            ('window',       'WINDOW RUIN: Equal 4-Side Margins & Green Canopy Light'),
            ('blocks_ruin',  'BLOCKS RUIN: Peeling/Missing Illegible Plates & Rust'),
            ('joint',        'JOINT: Beveled Col -> Capital -> Chamfered Rib'),
            ('tower',        'TOWER: Chamfered Spine & Beveled Platforms'),
            ('pendant',      'PENDANT: Sputnik x Chamfered Vault Rib'),
        ]
        jgrid = Image.new('RGB', (cw * 2, ch * 3), (12, 18, 20))
        for idx, (nm, _) in enumerate(grid_items):
            im = fit(Image.open(os.path.join(out_dir, f'{nm}.png')), cw, ch)
            jgrid.paste(im, ((idx % 2) * cw, (idx // 2) * ch))
        jd = ImageDraw.Draw(jgrid)
        for idx, (_, lbl) in enumerate(grid_items):
            x, y = (idx % 2) * cw + 12, (idx // 2) * ch + 12
            jd.rectangle([x - 4, y - 2, x + len(lbl) * 7 + 8, y + 18], fill=(0, 0, 0))
            jd.text((x, y), lbl, fill=(245, 240, 210))
        jgrid.save(os.path.join(out_dir, 'joinery_grid.jpg'), quality=92)
        print(f'SAVED joinery_grid -> {os.path.join(out_dir, "joinery_grid.jpg")}', flush=True)


def set_variant(variant):
    if variant not in ('A', 'B'):
        raise ValueError(f'Unknown variant: {variant}')
    cfg_path = os.path.join(ROOT, 'src', 'variant_config.js')
    with open(cfg_path, 'w') as f:
        f.write("// Auto-selected architectural variant ('A' = arched windows, 'B' = portholes + vault skylight strip)\n")
        f.write(f"export const ARCH_VARIANT = '{variant}';\n")


def read_hdrbin(path):
    with open(path, 'rb') as f:
        w, h = struct.unpack('<II', f.read(8))
        arr = np.frombuffer(f.read(w * h * 3 * 4), dtype=np.float32).reshape((h, w, 3))
    return arr


def aces_film(x):
    a, b, c, d, e = 2.51, 0.03, 2.43, 0.59, 0.14
    return np.clip((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0)


def save_gt_png(hdr, out_path, exposure=1.34):
    mapped = aces_film(np.maximum(hdr, 0.0) * exposure)
    srgb = np.clip(np.power(mapped, 1.0 / 2.2) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(srgb).save(out_path, quality=95, subsampling=0)


def encode_hdr_lightmap(hdr, out_preview_png, quality=86):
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
    with open(os.path.splitext(out_preview_png)[0]+".webp", "wb") as f:
        f.write(raw)
    uri = 'data:image/webp;base64,' + base64.b64encode(raw).decode('ascii')
    return uri, peak, len(raw)


def submit_bake(variant=None, study=None):
    if variant:
        set_variant(variant)
    subprocess.run(['node', os.path.join(ROOT, 'export_scene.mjs')], check=True)
    job_py = r'''import subprocess, os, struct, json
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

# Fast remote encoding on ai001: shrinks bake-out.zip from 47MB -> ~2.5MB!
try:
    import numpy as np
    from PIL import Image
    def read_hdr(p):
        with open(p, "rb") as f:
            w, h = struct.unpack("<II", f.read(8))
            return np.frombuffer(f.read(w * h * 12), dtype=np.float32).reshape((h, w, 3))
    def aces(x):
        return np.clip((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0)
    def save_gt(hdr, outp, exp):
        m = aces(np.maximum(hdr, 0.0) * exp)
        s = np.clip(np.power(m, 1.0 / 2.2) * 255.0, 0, 255).astype(np.uint8)
        Image.fromarray(s, "RGB").save(outp, quality=95)
    for state, exposure in [('inuse', 1.34), ('ruin', 1.36)]:
        for suffix in ['', '_B', '_C']:
            stem = f'out/gt_{state}{suffix}'
            save_gt(read_hdr(stem + '.hdrbin'), stem + '.jpg', exposure)
            if not suffix:
                save_gt(read_hdr(stem + '.hdrbin'), stem + '.png', exposure)
    scales = {}
    for key, fn in [("inuseSky","inuse_sky"),("inuseBounce","inuse_bounce"),("ruinSky","ruin_sky"),("ruinBounce","ruin_bounce")]:
        hdr = read_hdr(f"out/{fn}.hdrbin")
        nz = hdr[hdr.max(axis=2) > 1e-4]
        peak = float(np.percentile(nz, 99.85) * 1.18) if nz.size > 0 else 1.0
        peak = max(0.35, min(peak, 24.0))
        norm = np.clip(np.maximum(hdr, 0.0) / peak, 0.0, 1.0)
        enc = np.clip(np.power(norm, 1.0 / 2.2) * 255.0, 0, 255).astype(np.uint8)
        im = Image.fromarray(enc, "RGB")
        im.save(f"out/lm_{fn}.webp", format="WEBP", quality=86, method=6)
        scales[key] = round(peak, 4)
    with open("out/baked_meta.json", "w") as f:
        json.dump({"scales": scales}, f)
    # Remove giant 72MB raw float32 hdrbins so zip download takes ~3s instead of 100s!
    for fn in ["gt_inuse.hdrbin","gt_ruin.hdrbin","gt_inuse_B.hdrbin","gt_inuse_C.hdrbin","gt_ruin_B.hdrbin","gt_ruin_C.hdrbin","inuse_sky.hdrbin","inuse_bounce.hdrbin","ruin_sky.hdrbin","ruin_bounce.hdrbin"]:
        p = os.path.join("out", fn)
        if os.path.exists(p): os.remove(p)
    print("REMOTE_ENCODE_OK", scales, flush=True)
except Exception as e:
    print("REMOTE_ENCODE_FALLBACK:", e, flush=True)
'''
    if study:
        with open(os.path.join(BAKER,'views.inc')) as stream:
            if not study.isidentifier() or not study.isascii() or ('"_' + study + '"') not in stream.read():
                raise ValueError('Unknown study')
        job_py = job_py.split('# Fast remote encoding')[0].replace('pathtracer.exe\n"""','pathtracer.exe _'+study+'\n"""')
    return submit_zip({
        'job.py': job_py,
        'pathtracer.cu': ('path', os.path.join(BAKER, 'pathtracer.cu')),
        'views.inc': ('path', os.path.join(BAKER, 'views.inc')),
        'ceramic.inc': ('path', os.path.join(BAKER, 'ceramic.inc')),
        'drainage.inc': ('path', os.path.join(BAKER, 'drainage.inc')),
        'scene.bin': ('path', os.path.join(BAKER, 'scene.bin')),
        'birch_leaf_alpha_256.bin': ('path', os.path.join(ASSETS, 'birch_leaf_alpha_256.bin')),
        'cosmic_mosaic_256x144.rgb': ('path', os.path.join(ASSETS, 'cosmic_mosaic_256x144.rgb')),
    })


def finish_study(path,study):
    with zipfile.ZipFile(path) as archive:
        allowed = [f'gt_{era}_{study}.hdrbin' for era in ('inuse','ruin')]
        if len(archive.namelist())!=1 or archive.namelist()[0] not in allowed:
            raise ValueError('Expected exactly one HDR study')
        name=archive.namelist()[0]
        hdr=read_hdrbin(archive.extract(name,BAKER))
        if not np.isfinite(hdr).all() or hdr.max()<=0:
            raise ValueError('Invalid HDR study')
        save_gt_png(hdr,os.path.join(BAKER,name[:-7]+'.jpg'),
                    1.34 if name.startswith('gt_inuse') else 1.36)


def finish_bake(jid, zip_out, variant=None):
    with zipfile.ZipFile(zip_out) as z:
        if z.testzip() is not None:
            raise ValueError('Corrupt bake output zip')
        names = set(z.namelist())
        z.extractall(BAKER)
    if 'baked_meta.json' in names:
        meta = json.load(open(os.path.join(BAKER, 'baked_meta.json')))
        sc = meta['scales']
        s_is, s_ib, s_rs, s_rb = sc['inuseSky'], sc['inuseBounce'], sc['ruinSky'], sc['ruinBounce']
        def read_uri(fn):
            raw = open(os.path.join(BAKER, fn), 'rb').read()
            return 'data:image/webp;base64,' + base64.b64encode(raw).decode('ascii'), len(raw)
        inuse_sky_uri, b_is = read_uri('lm_inuse_sky.webp')
        inuse_bnc_uri, b_ib = read_uri('lm_inuse_bounce.webp')
        ruin_sky_uri,  b_rs = read_uri('lm_ruin_sky.webp')
        ruin_bnc_uri,  b_rb = read_uri('lm_ruin_bounce.webp')
        if variant:
            import shutil
            shutil.copyfile(os.path.join(BAKER, 'gt_inuse.png'), os.path.join(BAKER, f'gt_inuse_{variant}.png'))
            shutil.copyfile(os.path.join(BAKER, 'gt_ruin.png'),  os.path.join(BAKER, f'gt_ruin_{variant}.png'))
    else:
        gt_inuse = read_hdrbin(os.path.join(BAKER, 'gt_inuse.hdrbin'))
        gt_ruin  = read_hdrbin(os.path.join(BAKER, 'gt_ruin.hdrbin'))
        save_gt_png(gt_inuse, os.path.join(BAKER, 'gt_inuse.png'), exposure=1.34)
        save_gt_png(gt_ruin,  os.path.join(BAKER, 'gt_ruin.png'),  exposure=1.36)
        if variant:
            save_gt_png(gt_inuse, os.path.join(BAKER, f'gt_inuse_{variant}.png'), exposure=1.34)
            save_gt_png(gt_ruin,  os.path.join(BAKER, f'gt_ruin_{variant}.png'),  exposure=1.36)

        inuse_sky_uri, s_is, b_is = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'inuse_sky.hdrbin')),    os.path.join(BAKER, 'lm_inuse_sky.png'), 86)
        inuse_bnc_uri, s_ib, b_ib = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'inuse_bounce.hdrbin')), os.path.join(BAKER, 'lm_inuse_bounce.png'), 86)
        ruin_sky_uri,  s_rs, b_rs = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'ruin_sky.hdrbin')),     os.path.join(BAKER, 'lm_ruin_sky.png'), 86)
        ruin_bnc_uri,  s_rb, b_rb = encode_hdr_lightmap(read_hdrbin(os.path.join(BAKER, 'ruin_bounce.hdrbin')),  os.path.join(BAKER, 'lm_ruin_bounce.png'), 86)

        for state in ('inuse', 'ruin'):
            for suffix in ('', '_B', '_C'):
                if f'gt_{state}{suffix}.hdrbin' not in names:
                    raise ValueError(f'Missing {state} capture {suffix}')
    for name in names:
        if name.startswith('gt_') and name.endswith('.hdrbin') and os.path.basename(name) == name:
            hdr = read_hdrbin(os.path.join(BAKER, name))
            if not np.isfinite(hdr).all() or hdr.max() <= 0:
                raise ValueError('Invalid capture: ' + name)
            save_gt_png(hdr, os.path.join(BAKER, os.path.splitext(name)[0]+'.jpg'),
                        1.34 if name.startswith('gt_inuse') else 1.36)
    meta = dict(job_id=jid, scales=dict(inuseSky=s_is, inuseBounce=s_ib, ruinSky=s_rs, ruinBounce=s_rb),
                timing=json.load(open(os.path.join(BAKER, 'timing.json'))))
    with open(os.path.join(BAKER, 'baked_meta.json'), 'w') as f:
        json.dump(meta, f, indent=2)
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
    print(f'BAKE_DONE job={jid} total_kb={total_kb:.1f} scales=({s_is:.3f},{s_ib:.3f},{s_rs:.3f},{s_rb:.3f})', flush=True)


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)

    sc = sub.add_parser('submit-capture')
    sc.add_argument('--html', default=os.path.join(ROOT, 'index.html'))
    sc.add_argument('--mode', default='details', choices=['basic', 'compare', 'details', 'all'])

    pc = sub.add_parser('poll-capture')
    pc.add_argument('--job', required=True)
    pc.add_argument('--out', required=True)
    pc.add_argument('--mode', default='details', choices=['basic', 'compare', 'details', 'all'])
    pc.add_argument('--gt-variant', default='auto')
    pc.add_argument('--label', default='BUILD-v3')
    pc.add_argument('--wait', type=float, default=6.5)

    sb = sub.add_parser('submit-bake')
    sb.add_argument('--variant', default=None)
    sb.add_argument('--study',default=None)

    pb = sub.add_parser('poll-bake')
    pb.add_argument('--job', required=True)
    pb.add_argument('--study',default=None)
    pb.add_argument('--variant', default=None)
    pb.add_argument('--wait', type=float, default=6.5)

    args = p.parse_args()
    if args.cmd == 'submit-capture':
        submit_capture(os.path.abspath(args.html), args.mode)
    elif args.cmd == 'poll-capture':
        out_dir = os.path.abspath(args.out)
        os.makedirs(out_dir, exist_ok=True)
        zip_out = os.path.join(out_dir, 'capture-out.zip')
        st, _ = poll_once(args.job, wait_s=args.wait, out_zip_path=zip_out)
        if st == 'done':
            finish_capture(out_dir, zip_out, args.mode, args.gt_variant, args.label)
            print('STATUS=DONE', flush=True)
        else:
            print(f'STATUS={st}', flush=True)
    elif args.cmd == 'submit-bake':
        submit_bake(args.variant,args.study)
    elif args.cmd == 'poll-bake':
        if args.study and not (args.study.isidentifier() and args.study.isascii()):
            raise ValueError('Invalid study name')
        zip_out = os.path.join(BAKER,'study-out.zip' if args.study else 'bake-out.zip')
        st, _ = poll_once(args.job, wait_s=args.wait, out_zip_path=zip_out)
        if st == 'done':
            if args.study:
                finish_study(zip_out,args.study)
            else:
                finish_bake(args.job, zip_out, args.variant)
            print('STATUS=DONE', flush=True)
        else:
            print(f'STATUS={st}', flush=True)


if __name__ == '__main__':
    main()
