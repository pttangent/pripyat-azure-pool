// Reuse one WebGL context for all stills and optional time-lapse frames.
const { chromium } = require('playwright-core');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const fs = require('node:fs');

async function capture() {
  const { SPEC } = await import('./src/spec.js');
  const browser = await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']});
  const dir=process.argv[3] || 'iterations';
  fs.mkdirSync(dir,{recursive:true});
  const width=Number(process.env.WIDTH||960);
  try {
    const page=await browser.newPage({viewport:{width,height:width*9/16}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error') errors.push(m.text())});
    const url=pathToFileURL(process.argv[2]||'index.html');
    url.search='capture&still&time=12';
    if(process.env.REFERENCE_DISPLAY==='1')url.searchParams.set('referenceDisplay','1');
    await page.goto(url.href);
    await page.waitForFunction(()=>window.__AZURE_READY__||window.__AZURE_ERROR__,null,{timeout:90000});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
    const error=await page.evaluate(()=>window.__AZURE_ERROR__);
    if(error) throw new Error(error);
    async function frame(name,view,phase,time=12) {
      const data=await page.evaluate(({view,phase,time})=>{
        azure.setCameraPreset(view,false);
        azure.renderAt(phase,time);
        if(window.__AZURE_ERROR__) throw new Error(window.__AZURE_ERROR__);
        return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
      },{view,phase,time});
      fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(data,'base64'));
    }
    if(process.env.EDGES || process.env.WEATHER){
      const closeups=[
        ['seat',[19.86,2.58,17.42],[20.72,2.26,18.05],['rain']],
        ['rad',[14.55,1.12,1.24],[15.5,.82,.31],['rain']],
        ['lip',[27.83,3.27,12.25],[28.67,2.94,13.2],['use']],
        ['port',[14.28,3.62,1.65],[15.42,4.06,0],['rain']],
        ['stem',[31.45,2.24,16.13],[33.3,3.07,17.13],['use']],
        ['clock',[1.76,5.61,9.55],[0,5.55,10],['use','rain']],
        ['clockSide',[1.22,5.95,11.12],[.12,5.55,10],['use','rain']],
        ['clockLow',[1.64,4.54,10],[.12,5.55,10],['use','rain']],
        ['cast',[31.71,1.63,11.13],[32.8,1.54,11.59],['use','rain']],
        ['wood',[15.02,1.27,1.36],[15.38,.74,.55],['use','rain']]
      ];
      if(process.env.MOTION)for(let i=0;i<12;i++){
        const z=3.39-.055*i;
        closeups.push(['move'+i,[12,1.05,z],[15.7,.65,z-2.75],['after']]);
      }
      for(const [name,pos,target,modes] of process.env.EDGES?closeups:[
        ['exit',[35.06,4.53,16.78],[34.12,3.87,15.48],['use']],
        ['bridge',[34.01,9.02,15.85],[33.54,8.12,9.12],['use']],
        ['foot',[35.47,1.6,14.1],[34.64,1.23,16.73],['rain']],
        ['above',[28,10.32,11.04],[28.04,0,11.04],['use']],
        ['tower',[19,5.6,7],[30,3.8,12],['use','rain']],
        ['bench',[12,1.05,3.4],[15.7,.65,.65],['clear','rain','after']],
        ['chair',[17,1.22,17],[21,.65,18.5],['clear','rain']],
        ['deck',[19,1.35,3.56],[20.7,1.2,0],['rain']],
      ])for(const mode of modes){
        const data=await page.evaluate(({pos,target,mode})=>{
          const c=azure.camera;
          c.position.set(...pos);c.lookAt(...target);c.fov=pos[1]>10?76:60;
          c.updateProjectionMatrix();c.updateMatrixWorld(true);
          azure.setWeather(mode);
          azure.renderAt(mode==='use'?0:1,12);
          return document.querySelector('canvas').toDataURL().split(',')[1];
        },{pos,target,mode});
        if(errors.length)throw Error(errors.join('\n').slice(0,1600));
        fs.writeFileSync(path.join(dir,name+'-'+mode+'.png'),Buffer.from(data,'base64'));
      }
      const audit=await page.evaluate(()=>{
        const report=[];
        azure.scene.traverse(o=>{
          const b=o.userData.bake;
          if(!o.isMesh||!b)return;
          const m=o.material;
          if(m.name!==b.matKey)throw Error(b.matKey+' bound to '+m.name);
          const tex=m.map?.image;
          if(m.map&&(!tex||!tex.width))throw Error(b.matKey+' missing texture');
          report.push({key:b.matKey,room:m.userData.room||'',state:b.stateMask,
            type:m.type,r:m.roughness,metal:m.metalness,surface:m.userData.surface,
            map:tex?[tex.width,tex.height]:null,normal:!!m.normalMap,bump:!!m.bumpMap,
            roughnessMap:!!m.roughnessMap,probe:!!m.envMap,uv2:!!o.geometry.attributes.uv2,
            triangles:(o.geometry.index||o.geometry.attributes.position).count/3*(o.count||1)});
        });
        return report;
      });
      fs.writeFileSync(path.join(dir,'materials.json'),JSON.stringify(audit,null,2));
      return;
    }
    if(process.env.WINDCHECK){
      for(let i=0;i<32;i++) await frame(String(i).padStart(4,'0'),'sunpatch',0,12+i/24);
    } else if(process.env.SOLAR){
      for(const name of ["sunpatch","caustic","B"])await frame(name,name,0);
    } else if(process.env.FITTINGS) {
      for(const [name] of (await import('./src/inspection.js')).inspection.slice(7))
        for(const phase of [0,.5,1]) await frame(name+'-'+phase,name,phase);
      for(const name of ['contrast','silhouette']) await frame(name,name,1);
    } else if(process.env.FROST==='scrub') {
      for(const [i,t] of [0,.01,.25,.5,.75,.99,1,.99,.75,.5,.25,.01,0].entries())
        await frame('scrub'+i,'washWindow',t);
    } else if(process.env.FROST) {
      const count=process.env.FROST==='movie'?120:3;
      const windowView=(await import('./src/inspection.js')).inspection.find(([name])=>name==='washWindow');
      for(const era of [0,1]){
        for(let i=0;i<count;i++){
          const data=await page.evaluate(({view,era,t})=>{
            const camera=azure.camera;
            camera.position.set(view[1][0]+1.55*t,view[1][1],view[1][2]+t*.93);
            camera.lookAt(view[2][0]+.68*t,view[2][1],view[2][2]);
            camera.fov=view[3];
            camera.updateProjectionMatrix();
            camera.updateMatrixWorld(true);
            azure.renderAt(era,12);
            return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
          },{view:windowView,era,t:i/(count-1)});
          fs.writeFileSync(path.join(dir,(era?'ruin':'inuse')+String(i).padStart(3,'0')+'.png'),Buffer.from(data,'base64'));
        }
      }
    } else if(process.env.CERAMIC || process.env.WALKCHECK) {
      const views=process.env.WALKCHECK ? (await import('./src/inspection.js')).inspection : [
        ['wall',[11.38,1.32,.57],[11.08,1.22,.0]],
        ['splash',[12.08,1.07,27.38],[11.50,.85,27.70]],
        ['bed',[8.65,-.96,9.31],[8.9,-1.4,9.56]],
        ['lane',[7.28,-.87,6.55],[7.6,-1.4,6.92]],
        ['tide',[9.1,.08,4.43],[9.45,-.16,3.75]],
      ];
      for(const [name,pos,target,fov=47] of views){
        for(const phase of (name==='wall'||name==='splash'?[0,.5,1]:[1])){
          const data=await page.evaluate(({pos,target,phase,fov})=>{
            const c=azure.camera;
            c.position.set(...pos);
            c.fov=fov;
            c.updateProjectionMatrix();
            c.lookAt(...target);
            c.updateMatrixWorld(true);
            azure.renderAt(phase,12);
            return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
          },{pos,target,phase,fov});
          fs.writeFileSync(path.join(dir,name+'-'+phase+'.png'),Buffer.from(data,'base64'));
        }
      }
    } else if(process.env.LANES) {
      const n=Number(process.env.LANES);
      for(let i=0;i<n;i++){
        const data=await page.evaluate(t=>{
          const c=azure.camera;
          c.position.set(4.8,3.6,8.55);
          c.lookAt(11,-.86,9.45);
          c.updateMatrixWorld(true);
          azure.renderAt(t,t*12);
          return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
        },i/(n-1));
        fs.writeFileSync(path.join(dir,String(i).padStart(4,'0')+'.png'),Buffer.from(data,'base64'));
      }
    } else if(process.env.LITTER) {
      const count=process.env.LITTER==='movie'?144:5;
      for(let i=0;i<count;i++){
        const data=await page.evaluate(t=>{
          azure.setCameraPreset('litter',false);
          const c=azure.camera;
          const f=0.5-0.5*Math.cos(Math.PI*t);
          c.position.set(8.97+1.48*f,0.56+0.16*Math.sin(t*Math.PI),2.06);
          c.lookAt(9.88,0.37,1.21);
          c.updateMatrixWorld(true);
          azure.renderAt(1,12);
          return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
        },i/(count-1));
        fs.writeFileSync(path.join(dir,String(i).padStart(4,'0')+'.png'),Buffer.from(data,'base64'));
      }
      if(count===5){
        await frame('lit','litter',1);
        await page.evaluate(()=>azure.effects.reflection=false);
        await frame('no-reflection','litter',1);
        await page.evaluate(()=>azure.effects.reflection=true);
        await frame('restored','litter',1);
        await frame('clean','litter',0);
      }
    } else if(process.env.GLASS==='baseline' || process.env.RESCUE==='baseline') {
      // Replay the added studies on a build predating their menu entries.
      for(const name of process.env.RESCUE ? ['rescue'] : ['ribSide','ribBack','ribNear']){
        const data=await page.evaluate(({pos,lookAt,fov})=>{
          azure.setCameraPreset('prism',false);
          const c=azure.camera;
          c.position.set(...pos);
          c.lookAt(...lookAt);
          c.fov=fov;
          c.updateProjectionMatrix();
          c.updateMatrixWorld(true);
          azure.renderAt(1,12);
          return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
        },SPEC.cameras[name]);
        fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(data,'base64'));
      }
    } else if(process.env.RESCUE) {
      for(const view of ['pier','rescue']){
        await frame(view,view,1);
        await frame(view+'-1986',view,0);
        await frame(view+'-1999',view,0.325);
        await frame(view+'-2012',view,0.65);
      }
    } else if(process.env.GLASS==='check') {
      for (const name of ['prism','ribNear','ribSide','ribBack']) await frame(name,name,1);
    } else if(process.env.GLASS) {
      const count=process.env.GLASS==='movie'?144:5;
      for(const reverse of [false,true]){
        for(let i=0;i<count;i++){
          const data=await page.evaluate(({reverse,t})=>{
            azure.setCameraPreset('prism',false);
            const camera=azure.camera;
            camera.position.set(reverse?12.02:14.14,1.75,reverse?21.2+1.8*t:20.85+2.35*t);
            camera.lookAt(12.5,1.9,22.1);
            camera.updateMatrixWorld(true);
            azure.renderAt(1,12);
            return document.querySelector('canvas').toDataURL('image/png').split(',')[1];
          },{reverse,t:i/(count-1)});
          fs.writeFileSync(path.join(dir,(reverse?'back':'front')+String(i).padStart(3,'0')+'.png'),Buffer.from(data,'base64'));
        }
      }
    } else if(process.env.OCCLUSION) {
      // Clone a box from the scene using its existing mesh constructor.
      // Use a closed indexed box to occlude the six windows from outside.
      const vault=process.env.OCCLUSION==='vault';
      const roof=process.env.OCCLUSION==='roof';
      const box=new (await import('three')).BoxGeometry(...(vault?[30,.12,6]:roof?[5.9,0.10,1.0]:[35,4,0.10]));
      const coords=Array.from(box.toNonIndexed().attributes.position.array);
      await page.evaluate(coords=>{
        let seed;
        azure.scene.traverse(o=>{if(o.isMesh && !o.isInstancedMesh && o.material.isMeshStandardMaterial) seed=o});
        const blocker=seed.clone(false);
        blocker.geometry=seed.geometry.clone().toNonIndexed();
        for(const key of Object.keys(blocker.geometry.attributes)) blocker.geometry.deleteAttribute(key);
        const attr=seed.geometry.attributes.position.clone();
        attr.array=new Float32Array(coords);attr.count=coords.length/3;
        blocker.geometry.setAttribute('position',attr);
        blocker.geometry.setIndex(null);
        blocker.geometry.clearGroups();
        blocker.geometry.computeVertexNormals();
        blocker.geometry.computeBoundingSphere();
        blocker.material=seed.material.clone();
        blocker.material.side=2;
        blocker.material.map=null;
        blocker.material.color.setRGB(0.02,0.02,0.02);
        blocker.position.set(18,4.49,-0.8);
        blocker.quaternion.identity();
        blocker.scale.setScalar(1);
        blocker.matrixAutoUpdate=true;
        blocker.visible=false;
        blocker.castShadow=true;
        azure.scene.add(blocker);
        window.testBlock=blocker;
      },coords);
      if(vault){
        await page.evaluate(()=>window.testBlock.position.set(18,12.65,9.8));
        for(const phase of [0,1])for(const mode of ['open','blocked','restored']){
          await page.evaluate(m=>window.testBlock.visible=m==='blocked',mode);
          for(const view of ['B','rays','gallery'])await frame(view+'-'+phase+'-'+mode,view,phase);
        }
        return;
      }
      if(roof) {
        await frame('warm','contrast',1);
        await page.evaluate(()=>window.testBlock.position.set(14.3,3.59,26.48));
      }
      for(const [view,phase] of roof?[['contrast',1],['silhouette',1]]:[['rays',1],['pool',1],['caustic',0],['B',0],['sunpatch',0]]){
        for(const mode of ['open','blocked','restored']){
          await page.evaluate(m=>window.testBlock.visible=m==='blocked',mode);
          if(roof) await page.evaluate(()=>azure.refreshProbes());
          await frame(view+'-'+mode,view,phase);
          if(roof) continue;
          await page.evaluate(()=>azure.effects.shafts=false);
          await frame(view+'-'+mode+'-off',view,phase);
          if(view==='pool'||view==='sunpatch'){
            await page.evaluate(()=>azure.effects.reflection=false);
            await frame(view+'-'+mode+'-unreflected',view,phase);
            await page.evaluate(()=>azure.effects.reflection=true);
          }
          if(view==='sunpatch'){
            await page.evaluate(()=>azure.effects.caustics=false);
            await frame(view+'-'+mode+'-unfocused',view,phase);
            await page.evaluate(()=>azure.effects.caustics=true);
          }
          await page.evaluate(()=>azure.effects.shafts=true);
        }
      }
    } else if(process.env.WATERLINE) {
      // Preserve the camera and the speed of the actual wave field.
      for(let i=0;i<144;i++){
        await frame(String(i).padStart(4,'0'),process.env.WATERLINE==='sunpatch'?'sunpatch':'caustic',0,12+i/24);
      }
    } else if(process.env.IMPACT) {
      const {vaultY}=await import('./src/spec.js');
      const {leaks}=await import('./src/drainage.js');
      const drop=leaks[0];
      const height=vaultY(drop.z)+SPEC.skylight.curbHeight-0.08+SPEC.pool.depthWest-0.020;
      const impactTime=4*drop.period+Math.sqrt(2*height/9.81);
      // Three seconds of simulated time sampled at 60 Hz. Play at 30 fps.
      for(let i=0;i<180;i++){
        await frame(String(i).padStart(4,'0'),'rain',1,impactTime+(i-15)/60);
      }
    } else if(process.env.MOVIE) {
      const fps=Number(process.env.MOVIE);
      for(let i=0;i<fps*16;i++){
        const t=i/fps;
        await frame(String(i).padStart(4,'0'),t<13?'B':'rain',Math.min(1,Math.max(0,(t-0.5)/12)),12+t);
        if(i%fps===0)console.log(t);
      }
    } else {
      for(const [key,view] of Object.entries(SPEC.cameras)){
        if(view.label) await frame(key,key,view.era ?? 1);
        else if(['A','B','C'].includes(key)){
          await frame('inuse'+key,key,0);
          await frame('ruin'+key,key,1);
        } else continue;
        if(['rim','rays','pool'].includes(key)){
          await page.evaluate(()=>azure.effects.shafts=false);
          await frame('off-'+key,key,1);
          await page.evaluate(()=>azure.effects.shafts=true);
        }
        if(errors.length) throw Error(errors.join('\n'));
        console.log(key);
      }
    }
    if(errors.length) throw Error(errors.join('\n'));
  } catch (error) {
    process.exitCode = 1;
    throw error;
  } finally {
    // Some Chrome builds exit before the final Playwright close event.
    // All frame writes above are synchronous.
    const timeout = setTimeout(() => process.exit(process.exitCode || 0), 12000);
    timeout.unref();
    await browser.close();
    clearTimeout(timeout);
  }
}
capture().catch(error=>{console.error(error);process.exitCode=1;});
