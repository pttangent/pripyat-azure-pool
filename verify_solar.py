"""Compare the same 12s start, 24fps fixed camera recording of the northern sun patch."""
import sys
from pathlib import Path
import csv
from PIL import Image, ImageFont, ImageDraw
import numpy as np

old,new=map(Path,sys.argv[1:])
def gray(root,i):
    with Image.open(root/f'{i:04d}.png') as im:
        assert im.size==(960,540)
        return np.asarray(im.convert('L'),float)
def temporal(root):
    # The fixed crop covers the lit tiles above the blue stripe.
    prev=None
    changes=[]
    for i in range(144):
        curr=gray(root,i)[36:269,152:628]
        if prev is not None:
            delta=np.abs(curr-prev)
            changes.append([delta.mean(),np.mean(delta>25)*100])
        prev=curr
    return np.array(changes)

a,b=map(temporal,(old,new))
print('Mean frame change, % above 25',a.mean(axis=0),b.mean(axis=0))
assert b[:,0].min()>0 and b[:,1].mean()<a[:,1].mean()
with open('docs/solar-motion.csv','w',newline='') as stream:
    w=csv.writer(stream,lineterminator='\n')
    w.writerow(['frame','old_delta','old_pct_over25','new_delta','new_pct_over25'])
    for i,row in enumerate(np.hstack((a,b)),1):w.writerow([i,*row.round(4)])
sheet=Image.new('RGB',(1968,765),'#101b20')
d=ImageDraw.Draw(sheet)
font=ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc',22)
for i,(k,title) in enumerate([(old/'0000.png','前版即時  ·  逐像素 16 次取樣'),(new/'0000.png','新版即時  ·  水面日照 128 次取樣'),(Path('baker/gt_inuse_sunpatch.jpg'),'RTX 5090  ·  路徑追蹤')]):
    x=16+648*i
    d.text((x,14),title,font=font,fill='#e8f2ed')
    with Image.open(k) as im:
        sheet.paste(im.resize((640,360),Image.Resampling.LANCZOS),(x,54))
        sheet.paste(im.resize((960,540),Image.Resampling.LANCZOS).crop((89,40,729,365)),(x,424))
sheet.save('docs/solar.jpg',quality=96,subsampling=0)
