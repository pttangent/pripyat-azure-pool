"""Report color and contrast within fixed crops of the lighting studies."""
import csv
from pathlib import Path
import sys

import numpy as np
from PIL import Image

current, previous=map(Path,sys.argv[1:3])
# Rectangles defined in a 480 x 270 frame, including interpolated lane markings.
samples=[
    ('litter','ruin_litter','radiator',(0,15,283,96)),
    ('litter','ruin_litter','walkway',(28,126,459,263)),
    ('litter','ruin_litter','tin',(307,131,384,180)),
    ('pier','ruin_pier','ring_and_bands',(174,37,310,201)),
    ('pier','ruin_pier','column_above',(170,1,265,32)),
    ('rescue','ruin_rescue','grab_line',(188,36,296,146)),
    ('rescue','ruin_rescue','coil',(211,147,270,252)),
    ('contrast','ruin_contrast','sunlit_plaster',(0,20,307,160)),
    ('contrast','ruin_contrast','glazed_return',(339,70,477,215)),
    ('rim','ruin_rim','ladder_crown',(92,48,170,134)),
    ('silhouette','ruin_silhouette','tile_reflection',(0,46,145,170)),
    ('inuseA','inuse','pool',(160,176,320,260)),
    ('inuseB','inuse_B','pool',(255,196,379,267)),
    ('caustic','inuse_caustic','wall_waterline',(100,167,420,262)),
    ('sunpatch','inuse_sunpatch','focused_light',(72,25,336,224)),
    ('silhouette','ruin_silhouette','locker',(180,20,269,227)),
    ('silhouette','ruin_silhouette','back_window',(297,54,432,163)),
    ('inuseB','inuse_B','mural',(107,65,201,123)),
    ('ruinB','ruin_B','mural',(107,65,201,123)),
]

def crop(path,roi):
    with Image.open(path) as image:
        rgb=image.convert('RGB').resize((480,270),Image.Resampling.BOX)
        return np.asarray(rgb.crop(roi),float)

with open('docs/regions.csv','w',newline='') as stream:
    writer=csv.writer(stream,lineterminator='\n')
    writer.writerow(['view','region','x0','y0','x1','y1','version',
                     'red','green','blue','luma_sd','black_pct','rgb_mae'])
    for view,ref,region,roi in samples:
        gt=crop(Path('baker')/('gt_'+ref+'.jpg'),roi)
        for name,img in [('cuda',gt),('before',crop(previous/(view+'.png'),roi)),
                         ('after',crop(current/(view+'.png'),roi))]:
            y=img @ np.array([0.299,0.587,0.114])
            metrics=[*img.mean((0,1)),y.std(),(y<20).mean()*100,abs(img-gt).mean()]
            writer.writerow([view,region,*roi,name,*[round(m,3) for m in metrics]])
