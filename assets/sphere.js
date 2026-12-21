const canvas=document.querySelector('#sphere'), pen=canvas.getContext('2d');
const ink=pen.createLinearGradient(130,150,800,730);
['#2a94ff','#4048f2','#6222ed','#ac5bf5','#596cf9'].forEach((c,i)=>ink.addColorStop(i/4,c));
let last=-100;
function draw(ms){
 if(!matchMedia('(prefers-reduced-motion: reduce)').matches)requestAnimationFrame(draw);
 if(ms-last<75||canvas.getBoundingClientRect().bottom<0)return;
 last=ms;
 const t=ms/2400,active=document.body.matches('.speaking,.listening');
 pen.clearRect(0,0,940,860);
 pen.strokeStyle=ink;pen.lineWidth=2.3;
 for(let j=0;j<104;j++){
  const v=j/103;
  pen.globalAlpha=.55+.36*Math.sin(v*Math.PI);
  pen.beginPath();
  for(let i=0;i<=210;i++){
   const a=Math.PI*2*i/210;
   const r=304+54*Math.sin(3*a+v*5+t)+22*Math.cos(a*4-v*4-t)+(active?20*Math.sin(7*a+ms/160):0);
   const x=470+r*Math.cos(a)+47*Math.sin(6*v+2*a+t);
   const y=426+r*Math.sin(a)*(.56+.43*Math.cos(v*5.3)) + 70*Math.cos(a+v*6+t);
   pen.lineTo(x,y);
  }
  pen.stroke();
 }
}
draw(0);