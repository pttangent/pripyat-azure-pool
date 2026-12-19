import {roundedBox,roundedCylinder} from './rounding.js';
export function dialTexture(T,old){
 const c=document.createElement('canvas');c.width=c.height=768;
 const g=c.getContext('2d');g.translate(384,384);
 const ivory=g.createRadialGradient(0,0,90,0,0,384);
 ivory.addColorStop(0,old?'#c0bba4':'#fff8e7');
 ivory.addColorStop(.91,old?'#a09e88':'#f1eedf');
 ivory.addColorStop(1,old?'#686550':'#c7c6b8');
 g.fillStyle=ivory;g.fillRect(-384,-384,768,768);
 g.fillStyle=old?'#35382e':'#182221';g.textAlign='center';g.textBaseline='middle';
 g.font='600 54px Arial';
 for(let i=0;i<60;i++){
  g.save();g.rotate(i*Math.PI/30);
  const big=i%5===0;
  g.fillRect(big?-6:-1.6,-358,big?12:3.2,big?39:17);
  if(big){
   g.translate(0,-275);g.rotate(-i*Math.PI/30);g.fillText(i/5||12,0,0);
  }
  g.restore();
 }
 if(old){
  for(let i=0;i<900;i++){
   const a=i*2.39996,r=372-122*((i*73%251)/251)**4;
   g.fillStyle='rgba(103,62,26,.19)';
   g.beginPath();g.arc(Math.sin(a)*r,Math.cos(a)*r,1+i%4,0,Math.PI*2);g.fill();
  }
 }
 const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.anisotropy=8;return t;
}
export function addClock(T,put){
 const add=(g,key,state=3)=>{g.translate(0,5.55,10);put(g,key,state);};
 const shell=roundedCylinder(T,.54,.56,.122,96);
 shell.rotateZ(Math.PI/2);shell.translate(.061,0,0);add(shell,'steelFrame');
 // The stepped rolled lip gives the reflected window a continuous range of angles.
 const profile=[[.551,.105],[.557,.119],[.556,.13],[.549,.145],[.532,.164],[.52,.174],
   [.511,.177],[.49,.177],[.48,.174],[.474,.168],[.473,.156],[.478,.124],[.488,.105]];
 const bezel=new T.LatheGeometry(profile.map(([r,x])=>new T.Vector2(r,x)),128);
 bezel.rotateZ(-Math.PI/2);add(bezel,'clockRim');
 for(const state of [1,2]){
  const dial=new T.CircleGeometry(.487,128);
  dial.rotateY(Math.PI/2);dial.translate(.124,0,0);
  add(dial,state===1?'clockDial':'clockAged',state);
 }
 const glass=new T.CircleGeometry(.476,128);
 glass.rotateY(Math.PI/2);glass.translate(.16,0,0);add(glass,'clockGlass',1);
 for(const [len,width,hours,x,state] of [[.252,.032,7+20/60,.134,3],[.393,.018,4,.145,1]]){
  const hand=roundedBox(T,.008,len,width,.002);
  hand.translate(x,len/2-.038,0);hand.rotateX(-hours*Math.PI/6);
  add(hand,'clockHand',state);
 }
 for(let i=0;i<9;i++){
  const a=i*Math.PI/4;
  const pin=roundedCylinder(T,i?.008:.023,i?.009:.024,i?.004:.032,16);
  pin.rotateZ(-Math.PI/2);
  pin.translate(i?.178:.141,i?.501*Math.sin(a):0,i?.501*Math.cos(a):0);
  add(pin,'brassMetal');
 }
}
