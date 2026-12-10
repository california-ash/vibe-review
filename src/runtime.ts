/**
 * Script injected into every prototype page on the preview origin. It talks to the app
 * (the parent frame) by postMessage only, pinned to the app's origin:
 *  - reports which screen is showing (vrReady)
 *  - draws comment pins it is given (vrPins), and in comment mode reports clicks as new pins (vrPin)
 */
export function reviewRuntime(appOrigin: string): string {
  return `(function(){
var APP=${JSON.stringify(appOrigin)};
var me=document.currentScript;var screen=(me&&me.getAttribute('data-screen'))||location.pathname.split('/').slice(5).join('/');
if(window.parent===window)return;
var mode='browse',pins=[],focus=null,layer=null,css=null;
function send(m){parent.postMessage(m,APP)}
function W(){return Math.max(document.documentElement.scrollWidth,1)}
function draw(){
  if(!document.body)return;
  if(!layer||!layer.isConnected){layer=document.createElement('div');layer.setAttribute('data-vr','');layer.style.cssText='position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647';document.body.appendChild(layer)}
  layer.textContent='';var w=W();
  pins.forEach(function(p){var b=document.createElement('button');b.setAttribute('data-vr','');b.textContent=String(p.n);
    b.style.cssText='position:absolute;transform:translate(-50%,-50%);min-width:30px;height:30px;padding:0 7px;border-radius:15px;border:2px solid #fff;font:700 13px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35);color:#fff;background:'+(p.r?'#7b8899':'#e8703a')+(p.id&&p.id===focus?';outline:3px solid #10223a;outline-offset:2px':'');
    b.style.left=(Number(p.x)/100*w)+'px';b.style.top=Number(p.y)+'px';
    b.onclick=function(e){e.preventDefault();e.stopPropagation();if(p.id)send({vrOpen:String(p.id)})};layer.appendChild(b)})
}
document.addEventListener('click',function(e){
  if(e.target.closest&&e.target.closest('[data-vr]'))return;
  if(mode==='comment'){e.preventDefault();e.stopPropagation();send({vrPin:{x:Math.round(e.pageX/W()*1000)/10,y:Math.round(e.pageY),screen:screen}})}
},true);
window.addEventListener('message',function(e){if(e.origin!==APP||e.source!==parent)return;var d=e.data||{};
  if(d.vrMode){mode=d.vrMode==='comment'?'comment':'browse';if(!css){css=document.createElement('style');document.head.appendChild(css)}css.textContent=mode==='comment'?'*{cursor:crosshair!important}':''}
  if(Array.isArray(d.vrPins)){pins=d.vrPins;focus=d.focus||null;draw();if(focus){for(var i=0;i<pins.length;i++)if(pins[i].id===focus)window.scrollTo({top:Math.max(0,pins[i].y-140),behavior:'smooth'})}}
});
window.addEventListener('resize',draw);
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',function(){send({vrReady:screen})});else send({vrReady:screen});
})();`;
}
