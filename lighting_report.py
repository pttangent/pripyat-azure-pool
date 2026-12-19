"""Generate review images from the same capture folders as compare_views.py."""
import csv
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

current, previous = map(Path, sys.argv[1:3])
docs = Path('docs')
annex = '--annex' in sys.argv[3:]
metrics_path = docs/('annex.csv' if annex else 'lighting.csv')
metrics = {r['view']:r for r in csv.DictReader(metrics_path.open())}
fontfile = '/System/Library/Fonts/STHeiti Medium.ttc'
font = ImageFont.truetype(fontfile, 21)
titlefont = ImageFont.truetype(fontfile, 28)
titles = {
    'silhouette':'櫃門剪影', 'contrast':'淋浴間側光', 'rim':'扶梯逆光', 'rays':'光束與落點',
    'pool':'淺池倒影', 'rain':'漏水與排水口', 'caustic':'池壁駐波', 'sunpatch':'北窗水下焦散',
    'pier':'救生圈與混凝土', 'prism':'長虹玻璃', 'entrance':'南廊入口', 'frame':'更衣間望向淋浴間',
    'rear':'後窗天光', 'gallery':'看台下反彈光', 'dry':'乾燥池岸', 'socket':'扶梯接座',
    'litter':'窗下風積物','rescue':'救生圈與掛架','ribSide':'玻璃斜角','ribBack':'玻璃反面','ribNear':'玻璃近看'
}
main = []
for c in 'ABC':
    for era in ['inuse','ruin']:
        main.append(era+c)
        titles[era+c]=c+'   /   '+('1986' if era=='inuse' else '廢墟')
assert set(metrics)==set(titles)

def path(key):
    if key in main:
        suffix=key[:-1]+('' if key[-1]=='A' else '_'+key[-1])
    else:
        suffix=('inuse_' if key in ['sunpatch','caustic'] else 'ruin_')+key
    return Path('baker')/('gt_'+suffix+'.jpg')

def draw_sheet(filename,headers,rows):
    w,h,pad=640,360,52
    im=Image.new('RGB',(w*len(headers),68+len(rows)*(h+pad)),'#0d1619')
    draw=ImageDraw.Draw(im)
    for j,label in enumerate(headers):
        draw.text((j*w+18,16),label,font=titlefont,fill='#efece0')
    for i,row in enumerate(rows):
        for j,(source,label) in enumerate(row):
            x,y=j*w,68+i*(h+pad)
            with Image.open(source) as photo:
                im.paste(photo.convert('RGB').resize((w,h),Image.Resampling.LANCZOS),(x,y))
            draw.text((x+18,y+h+12),label,font=font,fill='#a5ddd2' if j==len(headers)-1 else '#e4e3d7')
    im.save(docs/filename,quality=95)

def compare(filename,keys):
    rows=[]
    for k in keys:
        row=[(path(k),titles[k])]
        for folder,field in [(previous,'old_mae'),(current,'new_mae')]:
            row.append((folder/(k+'.png'),'亮度平均絕對誤差   '+metrics[k][field]))
        rows.append(row)
    draw_sheet(filename,['RTX 5090   /   路徑追蹤','WebGL   /   修改前','WebGL   /   修改後'],rows)

if annex:
    compare('annex.jpg',['frame','silhouette','contrast'])
    compare('annex-checks.jpg',['pier','rescue','pool','sunpatch','litter'])
    sys.exit(0)

studies=[k for k in titles if k not in main]
compare('rainfall.jpg',['pool','rain','socket'])
compare('litter.jpg',['litter'])
compare('rescue.jpg',['pier','rescue'])
compare('glass.jpg',['prism','ribSide','ribBack','ribNear'])
compare('priority.jpg',studies[:4])
compare('materials.jpg',['socket','rain','litter','prism'])
compare('optics.jpg',['inuseA','inuseB','caustic','sunpatch','silhouette'])
compare('lighting-review.jpg',main)
draw_sheet('study-comparison.jpg',['RTX 5090','WebGL'],
           [[(path(k),titles[k]),(current/(k+'.png'),titles[k])] for k in studies])
gallery=[(current/(k+'.png'),f'{i+1:02d}   '+titles[k]) for i,k in enumerate(studies+main[:3])]
draw_sheet('studies.jpg',['AZURE POOL','21 個機位與全景',''],[gallery[i:i+3] for i in range(0,len(gallery),3)])

if len(sys.argv)>3:
    ages=Path(sys.argv[3])
    phases=[('-1986','1986'),('-1999','過渡 32.5%'),('-2012','過渡 65%'),('','廢墟')]
    draw_sheet('rescue-ages.jpg',[label for suffix,label in phases],
               [[(ages/(k+suffix+'.png'),titles[k]) for suffix,label in phases] for k in ['pier','rescue']])
