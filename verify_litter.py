"""Fixed-angle reflection toggle and changing-angle debris review."""
from pathlib import Path
import sys
import numpy as np
from PIL import Image,ImageDraw,ImageFont

folder=Path(sys.argv[1])
def picture(name):
    return Image.open(folder/f'{name}.png').convert('RGB')

lit,flat,restored=[np.asarray(picture(k).convert('L'),float) for k in ['lit','no-reflection','restored']]
change=np.abs(lit-flat)
error=np.abs(lit-restored).mean()
print('Pixels changed over 5 levels',int((change>5).sum()),'restoration error',error)
if error>0.1 or (change>5).sum()<50:
    raise ValueError('Missing or irreversible reflection response')
out=Image.new('RGB',(1440,640),'#101b20')
draw=ImageDraw.Draw(out)
font=ImageFont.truetype('/System/Library/Fonts/STHeiti Medium.ttc',21)
for i,(key,label) in enumerate([('clean','1986'),('lit','廢墟'),('no-reflection','暫停平面反射'),
                                ('0000','向窗左側望入'),('0002','正面'),('0004','向窗右側望入')]):
    x,y=(i%3)*480,(i//3)*320
    draw.text((x+13,y+10),label,fill='#f5f2e9',font=font)
    out.paste(picture(key).resize((480,270),Image.Resampling.LANCZOS),(x,y+50))
out.save('docs/litter-walk.jpg',quality=95)
