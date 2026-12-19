const {chromium}=require('playwright-core'),fs=require('fs'),{pathToFileURL}=require('url');
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
 const page=await browser.newPage({viewport:{width:1280,height:720}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.goto(pathToFileURL(process.argv[2]).href+'?capture&time=12');
 await page.waitForFunction(()=>window.__AZURE_READY__||window.__AZURE_ERROR__,null,{timeout:90000});
 for(const [key,era,start,end] of [
 ['deck',0,[1.8,1.95,4.7],[1.8,.3,7.8]],
 ['pool',0,[4.8,1.95,3.3],[12,.1,7.9]],
 ['rain',1,[19,1.35,3.56],[20.7,1.2,0]],
 ['deep',1,[31.4,1.95,12],[25,-3,11]]
 ]){
 const stats=await page.evaluate(async({era,start,end})=>{
 const {camera:c}=azure,frame=()=>new Promise(r=>requestAnimationFrame(r));
 azure.setState(era,true);azure.setWeather(era?'rain':'clear');
 c.position.set(...start);c.lookAt(...end);
 const times=[];let last=await frame();
 for(let i=0;i<84;i++){
  c.position.z+=.007;c.updateMatrixWorld(true);
  const now=await frame();if(i>=24)times.push(now-last);last=now;
 }
 times.sort((a,b)=>a-b);
 return {fps:+(60000/times.reduce((a,b)=>a+b)).toFixed(1),p95:+times[56].toFixed(1),max:+times[59].toFixed(1)};
 },{era,start,end});
 console.log(key,stats);
 if(errors.length)throw Error(errors.join().slice(0,500));
 }
 }finally{await browser.close()}
})();
