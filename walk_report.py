"""Compare the seven walking views with the new geometry's path-traced frames."""
import csv
import numpy as np
from PIL import Image, ImageDraw, ImageFont

views = 'galleryEdge washWindow returnHall coatRail locker tower pierJoint'.split()
names = '看台下緣 淋浴窗 回望泳池 掛衣廊 更衣櫃 跳台護梯 北柱接縫'.split()
font = ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc', 20)
rows = []
for start, end in [(0,4),(4,7)]:
    sheet = Image.new('RGB',(1488,54+316*(end-start)), '#10191c')
    draw = ImageDraw.Draw(sheet)
    for k, title in enumerate(['原版即時','新版即時','RTX 5090  路徑追蹤']):
        draw.text((16+488*k,15),title,font=font,fill='#e0ece7')
    for i in range(start,end):
        view=views[i]
        y=54+316*(i-start)
        samples=[]
        for k,path in enumerate([f'iterations/walkOld/{view}-1.png',f'iterations/walkNew/{view}-1.png',f'baker/gt_ruin_{view}.jpg']):
            with Image.open(path) as photo:
                sheet.paste(photo.resize((480,270),Image.Resampling.LANCZOS),(16+488*k,y))
                samples.append(np.asarray(photo.convert('L').resize((160,90),Image.Resampling.BOX),float))
        old,new,ref=samples
        a,b=[abs(x-ref).mean() for x in (old,new)]
        rows.append([view,a,b,*[x.mean() for x in samples],*[x.std() for x in samples],*[(x<20).mean()*100 for x in samples]])
        draw.text((16,y+280),f'0{i+1}    {names[i]}      亮度平均絕對誤差   {a:.1f} → {b:.1f}   / 255',font=font,fill='#a6c8c3')
    sheet.save(f'docs/walk-{start+1}-{end}.jpg',quality=95,subsampling=0)
with open('docs/walk.csv','w') as f:
    w=csv.writer(f)
    w.writerow(['view','old_mae','new_mae']+[v+'_'+m for m in ['mean','std','dark_pct'] for v in ['old','new','cuda']])
    for name,*stats in rows:
        w.writerow([name,*[round(x,3) for x in stats]])
print('MAE',np.mean([r[1:3] for r in rows],axis=0))
