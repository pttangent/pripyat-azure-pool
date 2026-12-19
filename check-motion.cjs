const {chromium}=require('playwright-core'),fs=require('fs'),{pathToFileURL}=require('url');
(async()=>{
const browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']});
try{
const p=await browser.newPage({viewport:{width:1280,height:720}});
const err=[];p.on('pageerror',e=>err.push(e.message));p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,500)),err.push(m.text())});
await p.goto(pathToFileURL(process.argv[2]).href+'?capture&still&time=12');
await p.waitForFunction(()=>window.__AZURE_READY__||window.__AZURE_ERROR__,null,{timeout:90000});
const result=await p.evaluate(async()=>{
 const c=azure.camera,canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2');
 const shots=[];
 for(const [pos,target] of [[[1.8,1.95,4.7],[1.8,.3,7.8]],[[32,1.9,1.4],[36,2.21,1.4]],[[5.5,1.95,1.7],[4.5,3.7,0]],[[5,1.55,2],[7.2,1,.25]],[[4.8,1.95,3.3],[6,.1,4.9]],[[17,1.95,15],[19,3,19]]]){
  c.position.set(...pos);c.lookAt(...target);c.updateMatrixWorld(true);azure.renderAt(0,12);
  shots.push(canvas.toDataURL().split(',')[1])
 }
 return shots
});
result.forEach((s,i)=>fs.writeFileSync('iterations/smooth/'+process.argv[3]+i+'.png',Buffer.from(s,'base64')));
if(err.length)throw Error(err.join().slice(0,800));
await p.goto(pathToFileURL(process.argv[2]).href+'?capture&time=12');
await p.waitForFunction(()=>window.__AZURE_READY__||window.__AZURE_ERROR__,null,{timeout:90000});
console.log(await p.evaluate(async()=>{
const c=azure.camera,times=[],raf=()=>new Promise(r=>requestAnimationFrame(r));
c.position.set(1.8,1.95,4.7);c.lookAt(1.8,.3,7.8);
let t=await raf();for(let i=0;i<70;i++){c.position.z+=.007;let next=await raf();if(i>=10)times.push(next-t);t=next}
times.sort((a,b)=>a-b);return {median:times[30],p95:times[56],max:times[59],fps:60000/times.reduce((x,y)=>x+y)}
}));
}finally{await browser.close()}
})()
