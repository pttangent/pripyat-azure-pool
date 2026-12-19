"""Compare foliage shadow sampling in paired fixed-wave browser captures."""
import sys
from pathlib import Path
from PIL import Image
import numpy as np

def change(folder):
    frames=[]
    for i in range(32):
        with Image.open(Path(folder)/f'{i:04d}.png') as im:
            assert im.size==(960,540)
            frames.append(np.array(im.convert('L').crop((152,36,628,269)),float))
    seq=np.stack(frames)
    # First difference includes wind drift. Second difference penalises
    # rapidly reversing changes. No motion compensation or spatial blur.
    return [np.abs(np.diff(seq,n=i,axis=0)).mean() for i in (1,2)]

for directory in sys.argv[1:]:
    a,b=change(directory)
    print(directory,round(a,4),round(b,4))
    assert a>0
