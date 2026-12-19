"""Measure rib pitch and response in a fixed patch of the front view."""
from pathlib import Path
import csv
import sys
import numpy as np
from PIL import Image


def spectrum(path):
    with Image.open(path) as image:
        if image.size != (960,540):
            raise ValueError('Use the native 960x540 study')
        patch=np.asarray(image.convert('L'), float)[85:445,112:425]
    # Remove the broad skylight gradient before averaging across the rows.
    high=np.diff(patch,n=2,axis=1)
    freq=np.fft.rfftfreq(1024)
    amplitude=abs(np.fft.rfft(high*np.hanning(high.shape[1]),n=1024,axis=1)).mean(axis=0)
    band=np.flatnonzero((freq>0.04)&(freq<0.13))
    peak=band[np.argmax(amplitude[band])]
    return 1/freq[peak],amplitude[peak]


current,previous=map(Path,sys.argv[1:3])
rows=[('cuda',*spectrum('baker/gt_ruin_prism.jpg')),
      ('old',*spectrum(previous/'prism.png')),
      ('new',*spectrum(current/'prism.png'))]
with open('docs/glass-pitch.csv','w',newline='') as stream:
    writer=csv.writer(stream,lineterminator='\n')
    writer.writerow(['version','period_pixels','peak_amplitude'])
    writer.writerows(rows)
if abs(rows[2][1]-rows[0][1])>0.5 or abs(rows[2][2]/rows[0][2]-1)>0.25:
    raise SystemExit('Reeded glass response outside reference range')
