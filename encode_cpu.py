"""Pack separated CPU lightmaps into the staged web build."""
import sys,io,base64,json,struct,hashlib
from pathlib import Path
import numpy as np
from PIL import Image
root=Path(sys.argv[1])
folder=root/'baker'
maps={}
scales={}
for era in ('inuse','ruin'):
    for layer in ('sky','bounce'):
        key=era+layer.title()
        data=(folder/'out'/f'{era}_{layer}.hdrbin').read_bytes()
        w,h=struct.unpack_from('<II',data)
        assert (w,h)==(1024,1024)
        a=np.frombuffer(data,'<f4',offset=8).reshape(h,w,3)
        assert np.isfinite(a).all() and a.min()>=0 and np.count_nonzero(a)>50000
        peak=float(np.clip(np.percentile(a[a.max(axis=2)>1e-4],99.85)*1.18,.35,24))
        scales[key]=round(peak,5)
        maps[key]=Image.fromarray((np.clip(a/peak,0,1)**(1/2.2)*255).astype('uint8'))
        maps[key].save(folder/(key+'.png'))
for quality in range(88,39,-2):
    payload={'available':True,'scales':scales}
    for key,im in maps.items():
        buf=io.BytesIO()
        im.save(buf,'WEBP',quality=quality,method=6)
        payload[key+'Uri']='data:image/webp;base64,'+base64.b64encode(buf.getvalue()).decode()
    js='// CPU separated GI, 5 bounces\nexport const BAKED_GI = '+json.dumps(payload)+';\n'
    print(quality,len(js),scales,flush=True)
    if len(js)<301000: break
else: raise ValueError('lightmap budget exceeded')
(root/'src/baked_gi.js').write_text(js)
(folder/'cpu_meta.json').write_text(json.dumps(dict(quality=quality,scales=scales,scene=hashlib.sha256((folder/'scene.bin').read_bytes()).hexdigest()),indent=2))
