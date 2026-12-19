"""Measure scene detail inside the panes, keeping the steel mullions out."""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFont, ImageDraw, ImageFilter

old,new=map(Path,sys.argv[1:])
def photo(p):
    with Image.open(p) as im:
        assert im.size==(960,540)
        return im.convert('RGB')

def details(img):
    g=img.convert('L')
    residual=np.asarray(g,dtype=float)-np.asarray(g.filter(ImageFilter.GaussianBlur(4)),dtype=float)
    return np.mean([np.abs(residual[208:391,x:y]).mean() for x,y in
                    [(141,196),(249,314),(364,452),(517,624)]])

frames=[photo(p) for p in (old/'washWindow-1.png',new/'washWindow-1.png',Path('baker/gt_ruin_washWindow.jpg'))]
scores=list(map(details,frames))
print('Interior high-frequency contrast',scores)
assert 0.4<scores[1]<.6*scores[0]
# Vertical jambs should remain in focus.
def edge(g):
    strip=np.asarray(g.convert('L'),float)[221:390,460:502]
    return np.max(abs(np.diff(strip,axis=1)),axis=1).mean()
print('Mullion edge',list(map(edge,frames)))
assert edge(frames[1])>.65*edge(frames[0])
sheet=Image.new('RGB',(1920,420),'#10191c')
pen=ImageDraw.Draw(sheet)
font=ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc',23)
for i,(f,label) in enumerate(zip(frames,['原版透明玻璃','新版磨砂玻璃','RTX 5090  磨砂玻璃'])):
    pen.text((i*640+18,16),label,font=font,fill='#e2edeb')
    sheet.paste(f.resize((640,360),Image.Resampling.LANCZOS),(i*640,60))
sheet.save('docs/frost.jpg',quality=96,subsampling=0)
frames[1].save('docs/frost-window.png')
