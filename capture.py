#!/usr/bin/env python3
"""Submit build-v3/index.html to ai001 RTX 5090 Chrome headless for multi-view GPU screenshots
and generate side-by-side comparison strips with concept v4 (+ Ground Truth PT if present)."""
import os, sys, zipfile, json
from PIL import Image, ImageDraw
from gpu_runner import submit_and_wait

ROOT = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.dirname(ROOT)
CONCEPT_V4 = os.path.join(PROJ, 'concept', 'media-generation-photorealistic-architectural-c-0-70252fdb-0728-4849-b999-370b1debb78c.webp')

def main():
    mode = 'basic'
    if '--all' in sys.argv:
        mode = 'all'
    elif '--details' in sys.argv:
        mode = 'details'

    shots = [
        ('inuse', 'state=inuse&camera=A&bounce=1'),
        ('ruin',  'state=ruin&camera=A&bounce=1'),
        ('inuse_nogi', 'state=inuse&camera=A&bounce=0'),
        ('ruin_nogi',  'state=ruin&camera=A&bounce=0'),
    ]
    if mode in ('details', 'all'):
        shots += [
            ('joint',   'state=inuse&camera=joint&bounce=1'),
            ('window',  'state=ruin&camera=window&bounce=1'),
            ('tower',   'state=inuse&camera=tower&bounce=1'),
            ('pendant', 'state=inuse&camera=pendant&bounce=1'),
        ]
    if mode == 'all':
        shots += [
            ('B_inuse', 'state=inuse&camera=B&bounce=1'),
            ('C_ruin',  'state=ruin&camera=C&bounce=1'),
        ]

    out_dir = os.path.join(ROOT, 'screenshots')
    html_path = os.path.join(ROOT, 'index.html')
    for arg in sys.argv[1:]:
        if arg.startswith('--out='):
            out_dir = os.path.abspath(arg.split('=', 1)[1])
        elif arg.startswith('--html='):
            html_path = os.path.abspath(arg.split('=', 1)[1])
    os.makedirs(out_dir, exist_ok=True)

    shots_json = json.dumps(shots)
    job_py = f'''import subprocess, os, json
exe = r"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
os.makedirs("out", exist_ok=True)
shots = json.loads({shots_json!r})
base_url = "file:///" + os.path.join(os.getcwd(), "index.html").replace("\\\\", "/")
for name, qs in shots:
    url = f"{{base_url}}?{{qs}}&capture&still&time=12"
    out = os.path.abspath(f"out/{{name}}.png")
    r = subprocess.run([
        exe, "--headless=new", "--no-sandbox", "--disable-dev-shm-usage",
        "--use-angle=d3d11", "--window-size=1920,1080", "--hide-scrollbars",
        "--virtual-time-budget=22000",
        "--user-data-dir=" + os.path.abspath("prof-" + name),
        "--screenshot=" + out, url
    ], capture_output=True, text=True, timeout=120)
    sz = os.path.getsize(out) if os.path.exists(out) else 0
    print(f"SHOT {{name}}: rc={{r.returncode}} size={{sz}}", flush=True)
'''

    zip_out = os.path.join(out_dir, 'capture-out.zip')
    jid, _ = submit_and_wait({
        'job.py': job_py,
        'index.html': ('path', html_path),
    }, out_zip_path=zip_out, timeout_s=540)

    with zipfile.ZipFile(zip_out) as z:
        assert z.testzip() is None, 'Corrupt capture zip'
        for name, _ in shots:
            fn = f'{name}.png'
            assert fn in z.namelist(), f'Missing {fn}'
            assert z.getinfo(fn).file_size > 40000, f'Suspiciously small {fn}'
        z.extractall(out_dir)

    # Compose side-by-side comparison sheet: Top = Concept v4 diptych, Middle = Real-time (GI ON), Bottom = G-key GI OFF!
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

    gt_inuse_p = os.path.join(ROOT, 'baker', 'gt_inuse.png')
    gt_ruin_p  = os.path.join(ROOT, 'baker', 'gt_ruin.png')
    has_gt = os.path.exists(gt_inuse_p) and os.path.exists(gt_ruin_p)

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
            (12, ch + 12, 'RTX 5090 CUDA GROUND TRUTH PT (256 spp, 6 bounces) — 1986'),
            (cw + 12, ch + 12, 'RTX 5090 CUDA GROUND TRUTH PT (256 spp, 6 bounces) — RUIN'),
        ]
        row_rt = 2

    sheet.paste(inuse_im, (0, ch * row_rt))
    sheet.paste(ruin_im,  (cw, ch * row_rt))
    sheet.paste(inuse_ng, (0, ch * (row_rt + 1)))
    sheet.paste(ruin_ng,  (cw, ch * (row_rt + 1)))

    draw = ImageDraw.Draw(sheet)
    labels += [
        (12, ch * row_rt + 12, 'BUILD-v3 REALTIME + BAKED GI — 1986 (G-KEY BOUNCE ON)'),
        (cw + 12, ch * row_rt + 12, 'BUILD-v3 REALTIME + BAKED GI — RUIN (G-KEY BOUNCE ON)'),
        (12, ch * (row_rt + 1) + 12, 'BUILD-v3 REALTIME — 1986 (G-KEY BOUNCE OFF)'),
        (cw + 12, ch * (row_rt + 1) + 12, 'BUILD-v3 REALTIME — RUIN (G-KEY BOUNCE OFF)'),
    ]
    for x, y, txt in labels:
        draw.rectangle([x - 4, y - 2, x + len(txt) * 7 + 8, y + 18], fill=(0, 0, 0))
        draw.text((x, y), txt, fill=(245, 240, 210))

    comp_path = os.path.join(out_dir, 'comparison.jpg')
    sheet.save(comp_path, quality=92)
    print(f'[capture] job={jid} saved comparison -> {comp_path}')

    # If structural joinery closeups were captured, compose a 2x2 joinery grid too!
    if mode in ('details', 'all'):
        jgrid = Image.new('RGB', (cw * 2, ch * 2), (12, 18, 20))
        for idx, nm in enumerate(['joint', 'window', 'tower', 'pendant']):
            im = fit(Image.open(os.path.join(out_dir, f'{nm}.png')), cw, ch)
            jgrid.paste(im, ((idx % 2) * cw, (idx // 2) * ch))
        jd = ImageDraw.Draw(jgrid)
        for idx, nm in enumerate(['JOINT: Col->Capital->Rib', 'WINDOW: Solid Wall, Recessed Ring & Birch Stand', 'TOWER: Spine, Platforms & Connected Ladder', 'PENDANT: Sputnik Bolted to Rib x Purlin']):
            x, y = (idx % 2) * cw + 12, (idx // 2) * ch + 12
            jd.rectangle([x - 4, y - 2, x + len(nm) * 7 + 8, y + 18], fill=(0, 0, 0))
            jd.text((x, y), nm, fill=(245, 240, 210))
        jgrid.save(os.path.join(out_dir, 'joinery_grid.jpg'), quality=92)
        print(f'[capture] saved joinery grid -> {os.path.join(out_dir, "joinery_grid.jpg")}')

if __name__ == '__main__':
    main()
