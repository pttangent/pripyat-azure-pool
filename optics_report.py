"""Show the local reflection study and the held-out walking views."""
import csv
from pathlib import Path
import sys
import numpy as np
from PIL import Image, ImageFont, ImageDraw

old,new,walk_old,walk_new=map(Path,sys.argv[1:])
def y(path):
    with Image.open(path) as image:
        return np.asarray(image.convert('L').resize((160,90), Image.Resampling.BOX),float)

def measure(key, paths):
    a,b,ref=map(y, paths)
    return [key, *[round(abs(c-ref).mean(),3) for c in (a,b)], *[round(c.mean(),3) for c in (a,b,ref)]]

def reference(k):
    return Path('baker')/f'gt_ruin_{k}.jpg'

rows=[]
for f in sorted(walk_old.glob('*-1.png')):
    k=f.stem[:-2]
    rows.append(measure(k,[f,walk_new/f.name,reference(k)]))
assert len(rows) in (7,9)
prefix='fixture' if len(rows)==9 else 'optics'
with open(f'docs/{prefix}-walk.csv','w',newline='') as stream:
    w=csv.writer(stream,lineterminator='\n')
    w.writerow(['view','old_mae','new_mae','old_mean','new_mean','cuda_mean'])
    w.writerows(rows)
print('Walking', np.mean([r[1:3] for r in rows],axis=0))

font=ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc',21)
studies=[('glass',[('prism','更衣間正面'),('ribNear','近看凸紋'),('ribBack','玻璃背面'),('ribSide','斜角穿透')]),
                   ('wash',[('contrast','天井側光'),('silhouette','淋浴間剪影')])]
if prefix=='fixture':
    studies=[('shower',[('washWindow','磨砂玻璃'),('sprayPlate','出水孔板'),('handwheel','閥輪'),('contrast','天井側光')])]
for name,views in studies:
    sheet=Image.new('RGB',(1488,54+318*len(views)),'#10191c')
    pen=ImageDraw.Draw(sheet)
    for i,title in enumerate(['前版即時','新版即時','RTX 5090  路徑追蹤']):
        pen.text((16+i*488,15),title,font=font,fill='#edf1ec')
    results=[]
    for j,(k,title) in enumerate(views):
        paths=[old/f'{k}.png',new/f'{k}.png',reference(k)]
        if k in ('washWindow','sprayPlate','handwheel'):
            paths=[walk_old/f'{k}-1.png',walk_new/f'{k}-1.png',reference(k)]
        row=measure(k,paths)
        results.append(row[1:3])
        top=54+318*j
        for i,p in enumerate(paths):
            with Image.open(p) as image:
                sheet.paste(image.resize((480,270),Image.Resampling.LANCZOS),(16+i*488,top))
        pen.text((16,top+280),f'{title}     亮度平均絕對誤差   {row[1]:.2f} → {row[2]:.2f}    / 255',font=font,fill='#a6c8c3')
    print(name,np.mean(results,axis=0))
    sheet.save(f'docs/{prefix}-{name}.jpg',quality=95,subsampling=0)
