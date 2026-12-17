#!/usr/bin/env python3
"""Prepare flat, gloss-free base textures for both WebGL2 single-file bundle and RTX 5090 CUDA baker."""
import os, base64, io
import numpy as np
from PIL import Image

OUT_DIR = os.path.join(os.path.dirname(__file__), 'assets')
os.makedirs(OUT_DIR, exist_ok=True)

BRAIN = '/home/hatch/.gemini/antigravity-cli/brain/0a7bf430-b753-4128-861c-273de485f55a'
MOSAIC_SRC = os.path.join(BRAIN, 'soviet_cosmic_mosaic_albedo_1797447215499.jpg')
BARK_SRC   = os.path.join(BRAIN, 'silver_birch_bark_albedo_1797447218729.jpg')
LEAF_SRC   = os.path.join(BRAIN, 'silver_birch_foliage_card_1797447221728.jpg')

def to_data_uri(img, fmt='WEBP', quality=85):
    buf = io.BytesIO()
    if fmt == 'WEBP':
        img.save(buf, format='WEBP', quality=quality, method=6)
        mime = 'image/webp'
    elif fmt == 'PNG':
        img.save(buf, format='PNG', optimize=True)
        mime = 'image/png'
    else:
        img.save(buf, format='JPEG', quality=quality, optimize=True)
        mime = 'image/jpeg'
    raw = buf.getvalue()
    return f'data:{mime};base64,' + base64.b64encode(raw).decode('ascii'), len(raw)

# 1. Cosmic Mosaic: resize cleanly to 1024x576 (<=1024px budget), matte flat albedo
mosaic = Image.open(MOSAIC_SRC).convert('RGB').resize((1024, 576), Image.LANCZOS)
mosaic.save(os.path.join(OUT_DIR, 'cosmic_mosaic.png'))
# Raw 256x144 RGB for CUDA path tracer bounce (fast & tiny)
mosaic_bake = mosaic.resize((256, 144), Image.LANCZOS)
np.asarray(mosaic_bake, dtype=np.uint8).tofile(os.path.join(OUT_DIR, 'cosmic_mosaic_256x144.rgb'))
mosaic_uri, mosaic_bytes = to_data_uri(mosaic, 'WEBP', 86)

# 2. Birch Bark: 512x512 seamlessly wrapped vertically too via 12% cosine seam crossfade
bark_im = Image.open(BARK_SRC).convert('RGB').resize((512, 512), Image.LANCZOS)
arr = np.asarray(bark_im, dtype=np.float32)
# Make vertically tileable seamlessly by rolling half and blending center seam
rolled = np.roll(arr, 256, axis=0)
# Crossfade near the seam (top/bottom of rolled)
h = arr.shape[0]
w_blend = 48
mask = np.zeros((h, 1, 1), dtype=np.float32)
for i in range(w_blend):
    t = 0.5 * (1.0 - np.cos(np.pi * i / w_blend))
    mask[256 - w_blend + i] = t
    mask[256 + w_blend - 1 - i] = t
# Better: keep original bark, blend top 40px and bottom 40px with rolled version
blend = np.zeros((h, 1, 1), dtype=np.float32)
for i in range(44):
    t = 0.5 * (1.0 + np.cos(np.pi * i / 44.0)) # 1 at edge, 0 at 44px in
    blend[i] = t
    blend[h - 1 - i] = t
arr_seamless = arr * (1.0 - blend) + rolled * blend
bark_out = Image.fromarray(np.clip(arr_seamless, 0, 255).astype(np.uint8))
bark_out.save(os.path.join(OUT_DIR, 'birch_bark.png'))
bark_uri, bark_bytes = to_data_uri(bark_out, 'WEBP', 82)

# 3. Birch Leaf Cutout Card: remove pure white background cleanly + RGB dilation (zero white halo!)
leaf_im = Image.open(LEAF_SRC).convert('RGB')
la = np.asarray(leaf_im, dtype=np.float32) / 255.0
# White background detection: high min-channel AND low saturation
cmin = la.min(axis=2)
cmax = la.max(axis=2)
sat = cmax - cmin
# Background pixels have cmin > 0.90 and sat < 0.08
dist_white = np.sqrt((1.0 - la[..., 0])**2 + (1.0 - la[..., 1])**2 + (1.0 - la[..., 2])**2)
# Soft matte ramp
alpha = np.clip((dist_white - 0.08) / 0.22, 0.0, 1.0)
# Tighten near pure white
alpha = np.where((cmin > 0.93) & (sat < 0.06), 0.0, alpha)

# Crop tightly around non-empty foliage (with 4% pad) so card area is richly filled!
ys, xs = np.where(alpha > 0.15)
y0, y1 = max(0, ys.min() - 24), min(la.shape[0], ys.max() + 24)
x0, x1 = max(0, xs.min() - 24), min(la.shape[1], xs.max() + 24)
# Make square crop centered on bounding box
cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
half = max(x1 - x0, y1 - y0) // 2 + 12
sx0, sy0 = max(0, cx - half), max(0, cy - half)
sx1, sy1 = min(la.shape[1], cx + half), min(la.shape[0], cy + half)

# Pad to exact square if clamped
crop_rgb = la[sy0:sy1, sx0:sx1]
crop_a = alpha[sy0:sy1, sx0:sx1]

# Un-premultiply edge fringe against white background: C_fg = (C - (1 - a)*1) / a
fg = crop_rgb.copy()
semi = (crop_a > 0.05) & (crop_a < 0.98)
for ch in range(3):
    fg[..., ch] = np.where(semi, np.clip((crop_rgb[..., ch] - (1.0 - crop_a)) / np.maximum(crop_a, 0.15), 0.0, 1.0), crop_rgb[..., ch])

# Dilate foreground RGB outward into transparent pixels so mipmapping NEVER bleeds white!
solid = crop_a > 0.35
rgb_u8 = np.clip(fg * 255.0, 0, 255).astype(np.uint8)
# Initialize transparent pixels to median leaf green
med_col = np.median(rgb_u8[solid], axis=0).astype(np.uint8)
filled = np.where(solid[..., None], rgb_u8, med_col[None, None, :])
# 8 passes of 3x3 neighbor dilation from valid mask
valid = solid.copy()
for _ in range(10):
    acc = np.zeros((filled.shape[0], filled.shape[1], 3), dtype=np.float32)
    cnt = np.zeros((filled.shape[0], filled.shape[1], 1), dtype=np.float32)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dx == 0 and dy == 0: continue
            v_shift = np.roll(np.roll(valid, dy, axis=0), dx, axis=1)
            f_shift = np.roll(np.roll(filled, dy, axis=0), dx, axis=1)
            acc += np.where(v_shift[..., None], f_shift, 0.0)
            cnt += v_shift[..., None].astype(np.float32)
    newly = (~valid) & (cnt[..., 0] > 0)
    filled = np.where(newly[..., None], np.clip(acc / np.maximum(cnt, 1.0), 0, 255).astype(np.uint8), filled)
    valid = valid | newly

rgba = np.dstack([filled, np.clip(crop_a * 255.0, 0, 255).astype(np.uint8)])
leaf_out = Image.fromarray(rgba, mode='RGBA').resize((512, 512), Image.LANCZOS)
leaf_out.save(os.path.join(OUT_DIR, 'birch_leaf.png'))
# Save 256x256 alpha mask for CUDA path tracer
leaf_alpha_256 = np.asarray(leaf_out.split()[3].resize((256, 256), Image.LANCZOS), dtype=np.uint8)
leaf_alpha_256.tofile(os.path.join(OUT_DIR, 'birch_leaf_alpha_256.bin'))
# Also compute leaf coverage fraction for logging
cov = (leaf_alpha_256 > 128).mean()
leaf_uri, leaf_bytes = to_data_uri(leaf_out, 'WEBP', 84)

# Write JS module with embedded base64 data URIs
js_path = os.path.join(os.path.dirname(__file__), 'src', 'embedded_assets.js')
with open(js_path, 'w') as f:
    f.write('// Auto-generated gloss-free flat albedo assets (<=1024px)\n')
    f.write(f'export const MOSAIC_URI = "{mosaic_uri}";\n')
    f.write(f'export const BIRCH_BARK_URI = "{bark_uri}";\n')
    f.write(f'export const BIRCH_LEAF_URI = "{leaf_uri}";\n')

print(f'Assets prepared! mosaic={mosaic_bytes/1024:.1f}KB, bark={bark_bytes/1024:.1f}KB, leaf={leaf_bytes/1024:.1f}KB, leaf_opacity_coverage={cov*100:.1f}%')
