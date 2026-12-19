"""Synthesize seamless, finish-relative PBR detail from Poly Haven CC0 measurements."""
import argparse, base64, io, json, subprocess
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.fft import rfft2,irfft2
root=Path(__file__).resolve().parent
src=root/'iterations'/'surfaces'
src.mkdir(parents=True,exist_ok=True)
sets={'cast':('concrete_wall_007',512,55),'lime':('grey_plaster',256,48),
      'wood':('wood_table_001',320,54),'steel':('metal_plate_02',192,49),
      'paint':('blue_metal_plate',192,49),'grip':('rubberized_track',160,46)}
def fetch(url,path):
    if not path.exists():
        subprocess.run(['curl','-fsSL','--retry','2',url,'-o',str(path)],check=True)
def measure(name,size):
    manifest=src/(name+'.json')
    fetch('https://api.polyhaven.com/files/'+name,manifest)
    maps=json.loads(manifest.read_text())
    channels=[]
    for key in ['Diffuse','Rough','Displacement']:
        path=src/(name+'_'+key+'.jpg')
        fetch(maps[key]['1k']['jpg']['url'],path)
        image=Image.open(path).convert('L')
        # Sample an unbroken panel between seams, avoiding fasteners and embossing.
        if name=='blue_metal_plate':image=image.crop((348,148,726,526))
        if name=='metal_plate_02':image=image.crop((8,194,311,497))
        a=np.array(image.resize((size,size),Image.Resampling.LANCZOS),float)
        # Remove the original object's paint colour, seams and tabletop stain.
        if name in ('metal_plate_02','blue_metal_plate','wood_table_001'):
            a-=gaussian_filter(a,22 if name=='wood_table_001' else 4,mode='wrap')
        a=(a-a.mean())/max(a.std(),.1)
        channels.append(np.clip(a,-4.9,4.9))
    return np.stack(channels)
def cast_seed(ref,rng):
    # Estimate board spacing by the peak of horizontal edge autocorrelation.
    n=ref.shape[-1]
    row=np.abs(np.diff(ref[0],axis=0)).mean(axis=1)
    ac=np.correlate(row-row.mean(),row-row.mean(),'full')[len(row)-1:]
    pitch=48+np.argmax(ac[48:96])
    x,y=np.meshgrid(np.arange(n),np.arange(n))
    def field(radius):
        g=gaussian_filter(rng.normal(size=(n,n)),radius,mode='wrap')
        return g/g.std()
    pores=gaussian_filter((rng.random((n,n))<.004)*rng.random((n,n)),1.05,mode='wrap')
    grit=field(.6)*np.clip(1+.56*field(11),.2,2.6)
    joints=np.zeros_like(grit)
    count=round(n/pitch)
    for j in range(count):
        v=(y-n*(j+.27)/count+rng.uniform(-2,2)+.27*field(15)+n/2)%n-n/2
        joints+=np.exp(-v*v/1.32)*np.clip(1+field(18)*.65,0,1.6)
    return grit-.55*pores/pores.std()-5*joints
def synthesize(ref,rng,key):
    # Start with independent white noise. Iteratively impose the measured
    # spectral energy, cross-channel phase differences and tone distributions.
    spectrum=rfft2(ref)
    if key=='cast':
        initial=rfft2(cast_seed(ref,rng))
        phase=initial*spectrum[0].conj()
    else:
        phase=rfft2(rng.normal(size=ref.shape[1:]))
    target=np.sort(ref.reshape(3,-1),axis=1)
    for iteration in range(3 if key=="cast" else 12):
        y=irfft2(spectrum*phase/np.maximum(np.abs(phase),1e-14))
        for i,plane in enumerate(y):
            plane.flat[np.argsort(plane,axis=None)]=target[i]
        phase=np.sum(rfft2(y)*spectrum.conj(),axis=0)
    if key=='grip':
        # Correct cross-channel covariance lost to rank remapping.
        z=y.reshape(3,-1)
        C=np.linalg.cholesky
        z[:]=C(np.cov(ref.reshape(3,-1)))@np.linalg.solve(C(np.cov(z)),z)
    return y
def encode(data,q):
    img=Image.fromarray(np.clip(128+data.transpose(1,2,0)*21,0,255).astype('uint8'))
    buf=io.BytesIO()
    img.save(buf,format='WEBP',quality=q,method=6)
    blob=buf.getvalue()
    decoded=(np.asarray(Image.open(io.BytesIO(blob)).convert('RGB'),float).transpose(2,0,1)-128)/21
    return 'data:image/webp;base64,'+base64.b64encode(blob).decode(),decoded
def metrics(ref,out):
    def stats(x):
        return [float(np.std(x)),*[float(np.std(x-np.roll(x,s,axis=a))) for a in [0,1] for s in [1,4,16]]]
    return {'rms_relative_error':[round(float(np.mean(np.abs(np.array(stats(a))/stats(b)-1))),4)
                                    for a,b in zip(out,ref)],
            'pixel_correlation':round(float(np.corrcoef(ref[0].flatten(),out[0].flatten())[0,1]),4),
            'joint_error':round(float(np.max(np.abs(np.corrcoef(ref.reshape(3,-1))-np.corrcoef(out.reshape(3,-1))))),4)}
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--reference',action='store_true')
    p.add_argument('--seed',type=int,default=1986)
    p.add_argument('--out',type=Path,default=root/'src'/'scan_data.js')
    args=p.parse_args()
    blobs={};audit={}
    for i,(key,(name,size,q)) in enumerate(sets.items()):
        ref=measure(name,size)
        blob,raw=encode(ref,q)
        if not args.reference:
            y=synthesize(ref,np.random.default_rng(args.seed+i),key)
            blob,output=encode(y,q)
            audit[key]={'source':name,'seed':args.seed+i,'generated':metrics(ref,y),'decoded':metrics(raw,output)}
            print(key,len(blob),audit[key]['decoded'],flush=True)
            for label,data in [('ref',raw),('generated',output)]:
                Image.fromarray(np.clip(128+data[0]*39,0,255).astype('uint8')).save(src/(key+'-'+label+'.png'))
        blobs[key]=blob
    if audit:(src/'metrics.json').write_text(json.dumps(audit,indent=2))
    args.out.write_text('// Poly Haven CC0. Rebuild using pack_surfaces.py\nexport const scans='+json.dumps(blobs)+';\n')
