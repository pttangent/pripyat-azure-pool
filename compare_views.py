"""Compare fixed WebGL captures against the current CUDA JPEGs in display space."""
import csv
from pathlib import Path
import sys
import numpy as np
from PIL import Image

def luminance(path):
    with Image.open(path) as img:
        return np.asarray(img.convert("L").resize((160,90),Image.Resampling.BOX),float)

def stats(y):
    return [y.mean(),y.std(),100*(y<20).mean()]

def reference(view):
    for state in ('inuse','ruin'):
        if view in [state+k for k in 'ABC']:
            return state+('' if view.endswith('A') else '_'+view[-1])
    return ('inuse_' if view in ('caustic','sunpatch') else 'ruin_')+view

current, previous=map(Path,sys.argv[1:3])
rows=[]
for file in sorted(current.glob('*.png')):
    name=file.stem
    if name.startswith('off-'):
        continue
    gt=luminance(Path('baker')/('gt_'+reference(name)+'.jpg'))
    new=luminance(file)
    old=luminance(previous/file.name)
    off=current/('off-'+file.name)
    delta=np.abs(new-luminance(off)).mean() if off.exists() else None
    rows.append([name,abs(old-gt).mean(),abs(new-gt).mean(),*stats(gt),*stats(old),*stats(new),delta])
expected={p.stem for p in previous.glob('*.png') if not p.stem.startswith('off-')}
if len(rows)!=27 or expected!={row[0] for row in rows}:
    raise ValueError('Expected two matched sets of 27 cameras')
with open(sys.argv[3] if len(sys.argv)>3 else 'docs/lighting.csv','w',newline='') as output:
    writer=csv.writer(output,lineterminator="\n")
    writer.writerow(['view','old_mae','new_mae']+[s+'_'+k for s in ('cuda','old','new') for k in ('mean','sd','black_pct')]+['volume_pass_mae'])
    for name,*values in rows:
        writer.writerow([name]+['' if x is None else round(x,3) for x in values])
print(np.mean([row[1:3] for row in rows],axis=0))
