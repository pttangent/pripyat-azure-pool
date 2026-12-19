const {chromium}=require('playwright-core'),fs=require('fs'),{pathToFileURL}=require('url'),assert=require('node:assert/strict');
(async()=>{
const browser=await chromium.launch({channel:'chrome'});
try{
 const page=await browser.newPage({viewport:{width:1280,height:720}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.goto(pathToFileURL('index.html').href+'?capture&time=12');
 await page.waitForFunction(()=>window.__AZURE_READY__||window.__AZURE_ERROR__,null,{timeout:90000});
 const results=await page.evaluate(async()=>{
  const c=azure.camera,frame=()=>new Promise(r=>requestAnimationFrame(r));
  const snapshots={};
  const snap=name=>snapshots[name]=[azure.metrics().renderSize,document.querySelector('canvas').toDataURL().split(',')[1]];
  azure.setState(0,true);
  c.position.set(4.8,1.95,3.3);c.lookAt(12,.1,7.9);
  for(let i=0;i<20;i++){
   c.position.z+=.007;c.updateMatrixWorld(true);
   await frame();
   // Occupy the frame callback to reproduce low display cadence.
   if(i<10){const until=performance.now()+34;while(performance.now()<until){}}
  }
  snap('motion');
  await new Promise(r=>setTimeout(r,400));await frame();await frame();
  snap('rest');
  return snapshots;
 });
 for(const [key,[size,png]] of Object.entries(results)){
   console.log(key,size);
   fs.mkdirSync('iterations/scale',{recursive:true});
   fs.writeFileSync('iterations/scale/'+key+'.png',Buffer.from(png,'base64'));
 }
 assert.deepEqual(results.rest[0],[1280,720]);
 assert(results.motion[0][0]<1280);
 assert.deepEqual(errors,[]);
}finally{await browser.close()}
})();
