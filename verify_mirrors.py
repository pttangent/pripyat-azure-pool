"""Compare motion reprojection with forced recapture at identical poses and times."""
from pathlib import Path
import shutil, subprocess
import numpy as np
from PIL import Image
root=Path(__file__).resolve().parent
out=root/'iterations'/'mirror-audit'
out.mkdir(parents=True,exist_ok=True)
shutil.copytree(root/'src',out/'src',dirs_exist_ok=True)
shutil.copy2(root/'build.cjs',out)

def patch(module,a,b):
    p=out/'src'/module
    src=p.read_text()
    assert src.count(a)==1,a
    p.write_text(src.replace(a,b))

for module in ['effects.js','water.js']:
    patch(module,"const still=new URLSearchParams(location.search).has('still');","const still=false;")
patch("main.js","params.has('still')?null:laneDetail","laneDetail")
patch('main.js','SHARED_UNIFORMS.uTime.value=seconds;\n      renderer.shadowMap.needsUpdate=true;', 'SHARED_UNIFORMS.uTime.value=seconds;\n      renderer.shadowMap.needsUpdate=window.forceRefresh;')
patch('water.js','h.mode===mode','!window.forceMirror && h.mode===mode')
subprocess.run(['node','build.cjs'],cwd=out,check=True)
(out/'compare.cjs').write_text(r'''const {chromium}=require('playwright-core'),fs=require('fs'),{pathToFileURL}=require('url');
(async()=>{
const b=await chromium.launch({channel:'chrome'});try{
 const p=await b.newPage({viewport:{width:960,height:540}});
 p.on('pageerror',e=>console.error(e));p.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,300))});
 await p.goto(pathToFileURL(__dirname+'/index.html').href+'?capture&still&time=12');
 await p.waitForFunction(()=>window.__AZURE_READY__,null,{timeout:120000});
 const data=await p.evaluate(()=>{
 const result={},c=azure.camera;
 for(const [key,era,a,t] of [['pool',0,[4.8,1.95,3.3],[12,.1,7.9]],['deep',1,[31.4,1.95,12],[25,-3,11]],['rain',1,[19,1.35,3.56],[20.7,1.2,0]]]){
 azure.setState(era,true);azure.setWeather(era?'rain':'clear');c.position.set(...a);c.lookAt(...t);c.updateMatrixWorld(true);
 window.forceRefresh=true;azure.renderAt(era,12);window.forceRefresh=false;
 for(let i=0;i<7;i++){
  if(i<4){c.position.z+=.035;c.rotateY(.008)}
  if(i===4)c.rotateY(.25);
  if(i===5)c.position.z+=.5;
  if(i===6)azure.setWeather('clear');
  c.updateMatrixWorld(true);
  for(const force of [false,true]){
   window.forceMirror=force;azure.renderAt(era,12);
   result[key+i+force]=document.querySelector('canvas').toDataURL().split(',')[1];
  }
 }
 }
 return result
 });
 for(const [k,v] of Object.entries(data))fs.writeFileSync(__dirname+'/'+k+'.png',Buffer.from(v,'base64'));
}finally{await b.close()}
})();
''')
subprocess.run(['node','compare.cjs'],cwd=out,check=True)
for scene in ['pool','deep','rain']:
    means=[]
    for i in range(7):
        a,b=[np.asarray(Image.open(out/f'{scene}{i}{flag}.png').convert('RGB'),float) for flag in ['true','false']]
        d=abs(a-b)
        if i>=4:
            assert d.max()==0,(scene,i,d.max())
        else:
            assert (d.max(axis=-1)>16).mean()<.002,(scene,i)
            means.append(d.mean())
    print(scene,'mean absolute RGB error',round(np.mean(means),4),'large changes identical')
