"""Check the causal response to an exterior screen in the temporary Chrome scene."""
import csv
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont

root=Path(sys.argv[1])
modes=['open','blocked','restored']
targets={'rays':(420,435,596,456),'pool':(130,239,390,265)}
out=Image.new('RGB',(1680,4*365+60),'#0e1618')
draw=ImageDraw.Draw(out)
font=ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc',22)
for i,title in enumerate(['北側圓窗開放','窗外暫時遮擋','移開遮擋']):
    draw.text((560*i+14,14),title,font=font,fill='#fff9eb')
with open('docs/aperture.csv','w',newline='') as stream:
    report=csv.writer(stream,lineterminator='\n')
    report.writerow(['view','mode','volume_delta','floor_luma','delta_from_open'])
    for row,(key,rect) in enumerate(targets.items()):
        stats=[]
        for i,mode in enumerate(modes):
            base=root/(key+'-'+mode)
            photo=Image.open(str(base)+'.png').convert('RGB')
            bare=Image.open(str(base)+'-off.png').convert('RGB')
            assert photo.size==bare.size==(960,540)
            full=np.asarray(photo.convert('L'),float)
            if i==0:
                initial=full
            volume=(full-np.asarray(bare.convert('L'),float)).mean()
            pool=np.asarray(bare.crop(rect).convert('L'),float).mean()
            delta=abs(full-initial).mean()
            stats.append((volume,pool,delta))
            report.writerow([key,mode,*[round(x,3) for x in stats[-1]]])
            ImageDraw.Draw(bare).rectangle(rect,outline='#ffb641',width=2)
            for k,(img,label) in enumerate([(photo,f'體積光開關的平均亮度差   {volume:.2f}'),(bare,f'關閉體積光後框內亮度   {pool:.2f}')]):
                x,y=i*560,60+(row*2+k)*365
                out.paste(img.resize((560,315),Image.Resampling.LANCZOS),(x,y))
                draw.text((x+14,y+10+315),label,font=font,fill='#dddcd3')
        assert stats[1][0]<stats[0][0]*0.2 and stats[0][1]-stats[1][1]>20
        assert stats[2][2]<0.1 and abs(stats[2][1]-stats[0][1])<0.1
out.save('docs/aperture.jpg',quality=96)

# Compare a focused wave surface with a flat focusing factor. Refraction
# remains active in both runs, and both runs have the volume pass disabled.
counts=[]
with open('docs/focus.csv','w',newline='') as stream:
    report=csv.writer(stream,lineterminator='\n')
    report.writerow(['mode','focus_delta','changed_pixels_over_10'])
    for mode in modes:
        base=root/('sunpatch-'+mode)
        def read(suffix):
            return np.asarray(Image.open(str(base)+suffix+'.png').convert('L'),float)
        diff=abs(read('-off')-read('-unfocused'))
        counts.append(int((diff>10).sum()))
        report.writerow([mode,round(diff.mean(),3),counts[-1]])
assert counts[0]>0 and counts[1]<0.05*counts[0] and counts[2]==counts[0]

# Isolate highlights in the reflected north windows. Turn volumetrics
# off in both frames and change only planar reflection.
with open('docs/film-reflection.csv','w',newline='') as stream:
    writer=csv.writer(stream,lineterminator='\n')
    writer.writerow(['rect','mode','mean_delta','positive_delta_over_25'])
    for rect in [(405,448,495,535),(628,423,735,511),(825,390,917,475)]:
        counts=[]
        for mode in modes:
            reflected,base=(np.asarray(Image.open(root/f'pool-{mode}-{suffix}.png').convert('L').crop(rect),float)
                            for suffix in ('off','unreflected'))
            delta=reflected-base
            counts.append(int((delta>25).sum()))
            writer.writerow([rect,mode,round(delta.mean(),3),counts[-1]])
        assert counts[0]>counts[1] and counts[0]==counts[2], (rect,counts)
