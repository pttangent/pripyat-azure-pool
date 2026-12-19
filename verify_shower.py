"""Compare a temporary cover over the shower slot, refreshing the local probes."""
from pathlib import Path
import sys
import csv
import numpy as np
from PIL import Image, ImageFont, ImageDraw

root = Path(sys.argv[1])
out = Image.new("RGB",(1440,586),"#101b20")
draw = ImageDraw.Draw(out)
font = ImageFont.truetype("/System/Library/Fonts/STHeiti Medium.ttc",21)
modes = ("open","blocked","restored")
for i,title in enumerate(("天窗開放","蓋住天窗","移開遮板")):
    draw.text((480*i+12,10),title,font=font)
rows = []
for j,(view,roi) in enumerate([("contrast",(0,45,275,113)),("silhouette",(12,120,110,167))]):
    values = []
    for i,mode in enumerate(modes):
        with Image.open(root/f"{view}-{mode}.png") as src:
            frame = src.resize((480,270),Image.Resampling.BOX)
        out.paste(frame,(480*i,46+270*j))
        values.append(np.asarray(frame.crop(roi).convert("L"),float))
    rows.append([view,*[round(a.mean(),3) for a in values],round(abs(values[0]-values[2]).mean(),3)])
out.save('docs/shower-cover.jpg',quality=95)
with open('docs/shower-cover.csv','w',newline='') as stream:
    writer = csv.writer(stream,lineterminator='\n')
    writer.writerow(['view',*modes,'restoration_mae'])
    writer.writerows(rows)
print(rows)
for view,opened,blocked,restored,error in rows:
    if error > 1 or opened-blocked < (50 if view=='contrast' else 3):
        raise SystemExit(f'Unexpected roof response for {view}')
