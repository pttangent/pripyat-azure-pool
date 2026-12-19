const {chromium}=require('playwright-core'),{pathToFileURL}=require('node:url'),assert=require('node:assert');
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage();
  await page.goto(pathToFileURL('docs/material-study.html').href);
  const result=await page.evaluate(async()=>{
   let pairs=0,old=0;
   const select=document.querySelector('#pose'),mode=document.querySelector('#mode');
   for(let i=0;i<select.length;i++){
    mode.value='1';select.value=i;select.onchange();
    for(const im of document.querySelectorAll('article img')){
      await im.decode();if(im.naturalWidth!==960)throw Error('width');
    }
    pairs++;
    if(!mode.options[1].disabled){mode.value='3';mode.onchange();await document.querySelector('#left').decode();old++}
   }
   return [pairs,old,document.querySelectorAll('tr').length-1];
  });
  assert.deepStrictEqual(result,[15,6,54]);console.log(result);
 }finally{await browser.close()}
})()
