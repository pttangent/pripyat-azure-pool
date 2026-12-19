"""Check the rear ceiling joint at the fixed 960x540 frame pose."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image

def joint(directory):
    image = Image.open(Path(directory)/'frame.png').convert('L')
    assert image.size == (960,540)
    strip = np.asarray(image,dtype=float)[102:111,252:545]
    # Compare each row with its two neighbours. A sun leak covers a
    # substantial length of the seam even when it is just one pixel wide.
    peaks = strip[1:-1] - (strip[2:]+strip[:-2])/2
    return strip[4].mean(),peaks.mean(axis=1).max()

if len(sys.argv)>2:
    print('Baseline',joint(sys.argv[2]))
mean,peak=joint(sys.argv[1])
print('Rear wall seam luma',mean,'peak above neighbours',peak)
assert peak<20 and mean>20, 'Check roof occlusion and bounced light'
