#!/usr/bin/env python3
"""Compose direct side-by-side Variant A (Arched Windows) vs Variant B (Portholes + Vault Skylight) comparison sheet."""
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.abspath(__file__))
DIR_A = os.path.join(ROOT, 'iterations', 'iter10_variantA')
DIR_B = os.path.join(ROOT, 'iterations', 'iter10_variantB')


def fit(im, w, h):
    return im.convert('RGB').resize((w, h), Image.LANCZOS)


def main():
    cw, ch = 960, 540
    rows = [
        ('inuse.png',  'VARIANT A (ARCHED WINDOWS) — 1986 IN USE',       'VARIANT B (PORTHOLES + SKYLIGHT) — 1986 IN USE'),
        ('ruin.png',   'VARIANT A (ARCHED WINDOWS) — PRESENT RUIN',      'VARIANT B (PORTHOLES + SKYLIGHT) — PRESENT RUIN'),
        ('window.png', 'VARIANT A — WINDOW REVEAL & BIRCH CLOSEUP',      'VARIANT B — PORTHOLE REVEAL & BIRCH CLOSEUP'),
    ]
    sheet = Image.new('RGB', (cw * 2, ch * len(rows)), (12, 18, 20))
    draw = ImageDraw.Draw(sheet)
    for r, (fn, lblA, lblB) in enumerate(rows):
        imA = fit(Image.open(os.path.join(DIR_A, fn)), cw, ch)
        imB = fit(Image.open(os.path.join(DIR_B, fn)), cw, ch)
        sheet.paste(imA, (0, r * ch))
        sheet.paste(imB, (cw, r * ch))
        for x0, lbl in [(12, lblA), (cw + 12, lblB)]:
            y0 = r * ch + 12
            draw.rectangle([x0 - 4, y0 - 2, x0 + len(lbl) * 7 + 8, y0 + 18], fill=(0, 0, 0))
            draw.text((x0, y0), lbl, fill=(245, 240, 210))
    out_p = os.path.join(ROOT, 'iterations', 'iter10_variantA_vs_variantB.jpg')
    sheet.save(out_p, quality=92)
    print(f'SAVED {out_p}', flush=True)


if __name__ == '__main__':
    main()
