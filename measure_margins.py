#!/usr/bin/env python3
"""Measure porthole 4-sided wall margins (top/bottom/left/right) and exterior forest green coverage
in dead-on window close-up screenshots (camera 'window': pos=[9.9, 4.49, 7.35], lookAt=[9.9, 4.49, 0.0], fov=50)."""
import sys, os
import numpy as np
from PIL import Image, ImageDraw

def analyze(path, save_overlay=False):
    im_pil = Image.open(path).convert('RGB')
    im = np.array(im_pil, dtype=np.float32)
    h, w, _ = im.shape
    cx, cy = w * 0.5, h * 0.5
    # Exact perspective projection scale at wall plane z=0 (dist=7.35m, vFOV=50 deg)
    px_per_m = (h * 0.5) / (7.35 * np.tan(np.deg2rad(25.0)))

    # 1. Exterior forest green & sky coverage inside circular glass opening (r < 1.38m)
    yy, xx = np.ogrid[:h, :w]
    dist_m = np.hypot(xx - cx, yy - cy) / px_per_m
    in_glass = dist_m < 1.38
    pix = im[in_glass]
    r, g, b = pix[:, 0], pix[:, 1], pix[:, 2]
    blown_white = float(np.mean((r > 238) & (g > 238) & (b > 238)) * 100.0)
    green_foliage = float(np.mean((g > r * 1.04) & (g > b * 1.08) & (g > 25)) * 100.0)
    mean_rgb = pix.mean(axis=0)

    # 2. Measure luminance gradient along cardinal rays from porthole center to detect exact architectural boundaries
    # Expected wall-plane positions relative to porthole center (x=9.9, y=4.49):
    #   Collar outer R = 1.69m, Opening R = 1.50m
    #   Springing beam soffit = +2.45m (top margin = 0.76m collar / 0.95m opening)
    #   Dado cap top          = -2.455m (bottom margin = 0.765m collar / 0.955m opening)
    #   Left/Right column     = +-2.46m (side margin = 0.77m collar / 0.96m opening)
    lum = 0.2126 * im[:, :, 0] + 0.7152 * im[:, :, 1] + 0.0722 * im[:, :, 2]

    def find_edge(dx, dy, r_start_m, r_end_m):
        steps = int((r_end_m - r_start_m) * px_per_m)
        vals = []
        rs = []
        for s in range(steps):
            rm = r_start_m + s / px_per_m
            px = int(round(cx + dx * rm * px_per_m))
            py = int(round(cy + dy * rm * px_per_m))
            if 2 <= px < w - 2 and 2 <= py < h - 2:
                # Average perpendicular strip of 7px for noise immunity
                if abs(dx) > 0:
                    v = lum[py - 3:py + 4, px].mean()
                else:
                    v = lum[py, px - 3:px + 4].mean()
                vals.append(v)
                rs.append(rm)
        vals = np.array(vals)
        if len(vals) < 6:
            return r_end_m
        # Strongest luminance gradient edge in search window
        grad = np.abs(np.diff(vals))
        idx = int(np.argmax(grad))
        return rs[idx]

    # Detect collar outer edge around [1.58 .. 1.82m] and architectural boundary around [2.15 .. 2.75m]
    collar_top = find_edge(0, -1, 1.56, 1.84)
    collar_bot = find_edge(0,  1, 1.56, 1.84)
    collar_lft = find_edge(-1, 0, 1.56, 1.84)
    collar_rgt = find_edge(1,  0, 1.56, 1.84)

    bound_top = find_edge(0, -1, 2.20, 2.70)
    bound_bot = find_edge(0,  1, 2.20, 2.70)
    bound_lft = find_edge(-1, 0, 2.20, 2.70)
    bound_rgt = find_edge(1,  0, 2.20, 2.70)

    m_top = bound_top - collar_top
    m_bot = bound_bot - collar_bot
    m_lft = bound_lft - collar_lft
    m_rgt = bound_rgt - collar_rgt

    print(
        f"{os.path.basename(path)}: px/m={px_per_m:.1f} | "
        f"blown_white={blown_white:.1f}% | green_foliage={green_foliage:.1f}% | "
        f"mean_RGB=({mean_rgb[0]:.0f},{mean_rgb[1]:.0f},{mean_rgb[2]:.0f})\n"
        f"  MARGINS (collar->boundary): TOP={m_top:.2f}m ({m_top*px_per_m:.0f}px) | "
        f"BOT={m_bot:.2f}m ({m_bot*px_per_m:.0f}px) | "
        f"LEFT={m_lft:.2f}m ({m_lft*px_per_m:.0f}px) | "
        f"RIGHT={m_rgt:.2f}m ({m_rgt*px_per_m:.0f}px)"
    )

    if save_overlay:
        ov = im_pil.copy()
        dr = ImageDraw.Draw(ov)
        # Draw measured margin bars in bright cyan/yellow
        for (dx, dy, r0, r1, lbl) in [
            (0, -1, collar_top, bound_top, f"TOP {m_top:.2f}m"),
            (0,  1, collar_bot, bound_bot, f"BOT {m_bot:.2f}m"),
            (-1, 0, collar_lft, bound_lft, f"L {m_lft:.2f}m"),
            (1,  0, collar_rgt, bound_rgt, f"R {m_rgt:.2f}m"),
        ]:
            x0, y0 = cx + dx * r0 * px_per_m, cy + dy * r0 * px_per_m
            x1, y1 = cx + dx * r1 * px_per_m, cy + dy * r1 * px_per_m
            dr.line([(x0, y0), (x1, y1)], fill=(255, 240, 60), width=4)
            mx, my = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
            dr.rectangle([mx - 42, my - 10, mx + 46, my + 10], fill=(0, 0, 0))
            dr.text((mx - 38, my - 6), lbl, fill=(255, 240, 80))
        out_p = os.path.splitext(path)[0] + '_margins.jpg'
        ov.save(out_p, quality=90)
        print(f"  Saved overlay -> {out_p}")

if __name__ == '__main__':
    save_ov = '--overlay' in sys.argv
    for p in sys.argv[1:]:
        if not p.startswith('--') and os.path.exists(p):
            analyze(p, save_overlay=save_ov)
