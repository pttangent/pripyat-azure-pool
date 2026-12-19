"""Track the refracted lane's dark stem through a fixed waterline recording."""
from pathlib import Path
import sys
import numpy as np
from PIL import Image

def contrast(frame):
    with Image.open(frame) as image:
        # Median over several rows rejects individual horizontal grout lines.
        patch = image.convert("L").resize((960, 540)).crop((0, 432, 384, 524))
        profile = np.median(np.asarray(patch), axis=0)
    # Search a moving strip 40 pixels wide, comparing with both adjacent tiles.
    mean = np.convolve(profile, np.ones(40)/40, mode="valid")
    local = np.minimum(mean[:-160], mean[160:]) - mean[80:-80]
    return float(local.max())

if __name__ == "__main__":
    root = Path(sys.argv[1])
    scores = np.array([contrast(root / f"{i:04d}.png") for i in range(144)])
    print("Lane contrast (minimum, median, maximum)", np.percentile(scores,[0,50,100]))
    print("Lowest contrast frame", scores.argmin())
    if scores.min() <= 0:
        raise SystemExit("Lane stem lost contrast against one or both adjacent tiles")
