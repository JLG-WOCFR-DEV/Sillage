import {experiments, looks, comparisonConfig} from "./experiments.js";
import { setupSettings } from "./settings.js";
import { makeSolver, qualityProfiles } from "./solver.js";

const el = id => document.getElementById(id);
const canvas = document.querySelector("canvas");

const config = {scene:0, drawing:false, brush:[0.5,0.5,0,0], brushStart:[0.5,0.5]};
let paused=false, reset=true, dirty=true, failed=false, solver, activePointer=null, pulse=false;
let lastInput=0, lastPoint=[0.5,0.5], previous=0, frames=0, windowStart=0;
let stirring=null, stirCount=0, stepOnce=false, jets=[];
const touches=new Map();
const secondary=el("secondary");
let experiment=null, secondarySolver=null, pendingCapture=false;
function setExperiment(next) {
  experiment=next;
  document.body.classList.toggle("comparing",!!next);
  el("secondSurface").hidden=!next;el("caseA").hidden=!next;
  el("labInfo").hidden=!next;el("stabilityControls").hidden=next!==experiments.stability;
  el("labShortcut").value=Object.keys(experiments).find(key=>experiments[key]===next)??"";
  if(next){
    el("labInfo").textContent="Comparaison synchronisée · "+next.a+" / "+next.b+". Le phénomène fixe ses paramètres dans chaque vue.";
    el("caseA").textContent=next.a;el("caseB").textContent=next.b;
  }
  if(next===experiments.stability){
    el("labInfo").textContent="Avancez d’un pas pour répartir l’encre entre les cellules. Au-delà de 0,25, le schéma explicite peut produire des densités négatives, en rouge.";
    if(!paused)toggle();
  }
  resizeCanvas();
}

function showState(){
  el("state").textContent=paused?"EN PAUSE":"EN DIRECT";
  el("pause").textContent=paused?"▶  Reprendre":"Ⅱ   Pause";
  el("pause").setAttribute("aria-label",paused?"Reprendre":"Mettre en pause");
  document.body.classList.toggle("paused",paused);el("step").hidden=!paused;
  window.nsh?.postMessage(paused?"En pause":"En direct");
}
function toggle(){paused=!paused; showState(); previous=0;}
function restart(){
  reset=true;dirty=true;stepOnce=false;jets=[];stirring=null;stirCount=0;pulse=false;
  if(experiment?.initial===2){
    stirring={angle:1.55,elapsed:0};
    lastPoint=stirPoint(0,stirring.angle);config.brushStart=lastPoint;
  }
}
el("pause").onclick=toggle;
el("reset").onclick=restart;
el("step").onclick=()=>{if(paused){stepOnce=true;dirty=true;}};
window.addEventListener("message",e=>{
  if (!window.nsh) return;
  if(e.data==="toggle") toggle();
  if(e.data==="reset") restart();
  if(e.data==="stir") el("stir").click();
});
const refreshColors=setupSettings(config,()=>{dirty=true;resizeCanvas();},scene=>scenes.querySelector('[data-scene="'+scene+'"]').click());
const scenes=el("scenes");
const navigationKey="sillage.atelier.scene.v1";
let appearance=null, baseValues={};
function rememberView(){
  try{localStorage.setItem(navigationKey,JSON.stringify({scene:config.scene,look:appearance,experiment:el("experiment").value,baseValues}));}catch{}
}
function leaveLook(){
  if(!appearance)return;
  const previous=looks[appearance];
  for(const [key,value] of Object.entries(baseValues)){
    if(config[key]===previous[key])config[key]=value;
  }
  appearance=null;baseValues={};
}
function placeScenes(){
  const anchor=el("sceneButton").getBoundingClientRect();
  scenes.style.left=anchor.left+"px";
  scenes.style.bottom=(innerHeight-anchor.top+6)+"px";
}
el("sceneButton").addEventListener("click",()=>{showSettings(false);placeScenes();});
for(const button of scenes.querySelectorAll("[data-scene]")){
  button.onclick=()=>{
    leaveLook();setExperiment(null);el("looks").value="";el("experiment").value="";
    config.scene=Number(button.dataset.scene);el("sceneTitle").textContent=button.dataset.name;
    for(const choice of scenes.querySelectorAll("button"))choice.setAttribute("aria-pressed",String(choice===button));
    scenes.hidePopover();refreshColors({buoyancy:config.scene===2?37:0});rememberView();restart();
  };
}
for(const [key,item] of Object.entries(experiments))el("labShortcut").add(new Option(item.name,key));
el("labShortcut").onchange=e=>{
  if(!e.target.value){scenes.querySelector('[data-scene="'+config.scene+'"]').click();return;}
  el("experiment").value=e.target.value;el("experiment").dispatchEvent(new Event("change"));
};
for(const [id,items] of [["looks",looks],["experiment",experiments]]){
  const select=el(id);
  for(const [key,item] of Object.entries(items))select.add(new Option(item.name,key));
  select.onchange=()=>{
    if(!select.value)return;
    const item=items[select.value];
    for(const choice of scenes.querySelectorAll("button"))choice.setAttribute("aria-pressed","false");
    el("sceneTitle").textContent=item.name;
    if(id==="looks"){
      el("experiment").value="";setExperiment(null);
      leaveLook();
      const {name,scene,...style}=item;
      baseValues=Object.fromEntries(Object.keys(style).map(key=>[key,config[key]]));
      appearance=select.value;
      refreshColors({...style,scene,buoyancy:scene===2?37:0});
    }else{
      leaveLook();el("looks").value="";setExperiment(item);refreshColors({});
    }
    scenes.hidePopover();rememberView();restart();
  };
}
try{
  const saved=JSON.parse(localStorage.getItem(navigationKey));
  if(!saved && !localStorage.getItem("sillage.atelier.settings.v1")){
    el("looks").value="silk";el("looks").dispatchEvent(new Event("change"));
  }else if(saved && [0,1,2].includes(saved.scene)){
    config.scene=saved.scene;
    const look=Object.hasOwn(looks,saved.look)?saved.look:null;
    const lab=Object.hasOwn(experiments,saved.experiment)?saved.experiment:null;
    appearance=look;baseValues=saved.baseValues??{};
    el("looks").value=look??"";el("experiment").value=lab??"";
    const button=scenes.querySelector('[data-scene="'+config.scene+'"]');
    for(const choice of scenes.querySelectorAll("button"))choice.setAttribute("aria-pressed",String(!look && !lab && choice===button));
    el("sceneTitle").textContent=lab?experiments[lab].name:look?looks[look].name:button.dataset.name;
    setExperiment(lab?experiments[lab]:null);refreshColors({});restart();
  }
}catch{}
el("capture").onclick=()=>{pendingCapture=true;dirty=true;};
function exportFrame(){
  const target=document.createElement("canvas");
  const rect=el("surfaces").getBoundingClientRect();
  const scale=canvas.width/canvas.clientWidth;
  target.width=Math.round(rect.width*scale);target.height=Math.round(rect.height*scale);
  const ctx=target.getContext("2d");
  for(const surface of experiment?[canvas,secondary]:[canvas]){
    const r=surface.getBoundingClientRect();
    ctx.drawImage(surface,(r.left-rect.left)*scale,(r.top-rect.top)*scale,r.width*scale,r.height*scale);
  }
  target.toBlob(blob=>{
    if(!blob)return;
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="Sillage-"+el("sceneTitle").textContent+".png";link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  },"image/png");
}
function position(e){
  const box=e.currentTarget.getBoundingClientRect();
  const aspect=box.width/box.height;
  const clip=x=>Math.max(0,Math.min(1,x));
  return [((clip((e.clientX-box.left)/box.width)-.5)*Math.min(1,aspect/1.6))+.5,
          ((clip((e.clientY-box.top)/box.height)-.5)*Math.min(1,1.6/aspect))+.5];
}
function input(point,now){
  const dt=Math.max(0.008,(now-lastInput)/1000);
  const component=(i,cells)=>Math.max(-200,Math.min(200,(point[i]-lastPoint[i])*cells/dt));
  config.brush=[...point,component(0,320),component(1,200)];
  lastInput=now;lastPoint=point;pulse=true;
}
canvas.onpointerdown=e=>{
  if(paused||e.button!==0)return;
  if(activePointer!==null){
    if(touches.size>=4)return;
    const point=position(e);
    touches.set(e.pointerId,{start:point,end:point,force:[0,0],at:performance.now(),released:false});
    e.currentTarget.setPointerCapture(e.pointerId);
    return;
  }
  stirring=null;
  activePointer=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);
  lastPoint=position(e);config.brushStart=lastPoint;input(lastPoint,performance.now());
};
canvas.onpointermove=e=>{
  if(paused)return;
  if(e.pointerId===activePointer){input(position(e),performance.now());return;}
  const touch=touches.get(e.pointerId);if(!touch)return;
  const end=position(e),now=performance.now(),dt=Math.max(.008,(now-touch.at)/1000);
  touch.force=end.map((p,i)=>Math.max(-200,Math.min(200,(p-touch.end[i])*[320,200][i]/dt)));
  touch.end=end;touch.at=now;
};
canvas.onlostpointercapture=canvas.onpointercancel=canvas.onpointerup=e=>{
  if(e.pointerId===activePointer)activePointer=null;
  const touch=touches.get(e.pointerId);
  if(touch){touch.released=true;if(paused)touches.delete(e.pointerId);}
};
canvas.onkeydown=e=>{
  if(e.key===" "){e.preventDefault();toggle();return;}
  const dir={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key];
  if(!dir||paused)return;
  e.preventDefault();
  stirring=null;
  config.brushStart=lastPoint;
  const point=lastPoint.map((p,i)=>Math.max(0.02,Math.min(0.98,p+dir[i]*0.035)));
  input(point,performance.now());config.brush[2]=dir[0]*110;config.brush[3]=dir[1]*110;
};
for(const event of ["pointerdown","pointermove","lostpointercapture","pointercancel","pointerup","keydown"]){
  secondary["on"+event]=canvas["on"+event];
}
function stirPoint(t,angle) {
  const a=angle+t*3.75;
  return [.5+.30*Math.cos(a)+.045*Math.sin(2.4*a),.50+.245*Math.sin(a)+.055*Math.cos(2.0*a)];
}
el("stir").onclick=()=>{
  if(paused) toggle();
  const angle=config.scene*1.7+(stirCount++)*2.39996;
  stirring={angle,elapsed:0};
  lastPoint=stirPoint(0,angle);
  config.brushStart=lastPoint;
};
el("burst").onclick=()=>{
  if(paused)toggle();
  jets=Array.from({length:4},(_,i)=>{
    const angle=Math.random()*2*Math.PI;
    return {start:[.27+.46*Math.random(),.28+.44*Math.random()],force:[160*Math.cos(angle),160*Math.sin(angle)],age:-.075*i};
  });
};
function advanceJets(dt){
  for(const jet of jets){
    jet.age+=dt;
    if(jet.age<0 || jet.age>.19 || config.contacts.length>=4)continue;
    const end=jet.start.map((v,i)=>v+jet.force[i]*dt/[320,200][i]);
    config.contacts.push({start:jet.start,end,force:jet.force});jet.start=end;
  }
  jets=jets.filter(jet=>jet.age<=.19);
}
function advanceStir(dt) {
  if(!stirring||dt<=0)return;
  stirring.elapsed+=dt;
  const next=stirPoint(stirring.elapsed,stirring.angle);
  config.brush=[...next,(next[0]-lastPoint[0])*320/dt,(next[1]-lastPoint[1])*200/dt];
  config.brushStart=lastPoint;
  lastPoint=next;
  if(stirring.elapsed>=1.65)stirring=null;
}
const panel=el("settings");
const credits=el("credits");
el("creditsButton").onclick=()=>credits.showModal();
function showSettings(open){
  panel.hidden=!open;
  el("settingsButton").setAttribute("aria-expanded",String(open));
  if(open && scenes.matches(":popover-open")) scenes.hidePopover();
}
el("settingsButton").onclick=()=>showSettings(panel.hidden);
el("closeSettings").onclick=()=>{showSettings(false);el("settingsButton").focus();};
window.addEventListener("keydown",event=>{
  if(event.key==="Escape" && !credits.open && !panel.hidden) el("closeSettings").click();
});
function resizeCanvas(){
  const profile=qualityProfiles[config.quality];
  for(const surface of experiment?[canvas,secondary]:[canvas]){
    const rect=surface.getBoundingClientRect();
    const scale=Math.min(devicePixelRatio,profile.dpr,profile.maxPixels/Math.max(rect.width,rect.height,1));
    const width=Math.max(1,Math.round(rect.width*scale)),height=Math.max(1,Math.round(rect.height*scale));
    if(surface.width!==width||surface.height!==height){surface.width=width;surface.height=height;dirty=true;}
  }
  el("qualityCanvas").textContent=canvas.width+" × "+canvas.height;
  if(scenes.matches(":popover-open"))placeScenes();
}
new ResizeObserver(resizeCanvas).observe(canvas);
function failure(message){
  failed=true;el("failure").hidden=false;el("failure").textContent=message;
  el("state").textContent="INDISPONIBLE";el("fps").textContent="— IPS";
  document.querySelectorAll("button:not(#creditsButton, #credits button),input,select").forEach(control=>control.disabled=true);
  window.nsh?.postMessage("Erreur WebGPU");
}
async function tick(now){
  if(failed)return;
  try{
    if(experiment&&!secondarySolver)secondarySolver=await makeSolver(secondary,failure);
    if(!paused||dirty||reset){
      const dt=reset?0:stepOnce?1/60:paused?0:Math.min((now-(previous||now-16.67))/1000,1/30)*config.speed;
      config.singleStep=stepOnce;
      config.drawing=pulse||activePointer!==null||!!stirring;
      if(now-lastInput>70){config.brush[2]=0;config.brush[3]=0;}
      config.contacts=[...touches.values()];
      for(const touch of config.contacts)if(now-touch.at>70)touch.force=[0,0];
      advanceJets(dt);advanceStir(dt);
      if(experiment){
        solver.frame(comparisonConfig(config,experiment,false),dt,reset);
        secondarySolver.frame(comparisonConfig(config,experiment,true),dt,reset);
      }else solver.frame(config,dt,reset);
      if(pendingCapture){pendingCapture=false;exportFrame();}
      reset=false;stepOnce=false;dirty=false;pulse=false;
      config.brushStart=lastPoint;
      for(const [id,touch] of touches){touch.start=touch.end;if(touch.released)touches.delete(id);}
      if(experiment)await Promise.all([solver.ready(),secondarySolver.ready()]);else await solver.ready();
    }
    previous=now;
    if(!paused)frames++;
    if(now-windowStart>=800){
      el("fps").textContent=paused?"— IPS":Math.round(frames*1000/(now-windowStart))+" IPS";
      windowStart=now;frames=0;
    }
    requestAnimationFrame(tick);
  }catch(e){failure(e.message);}
}
try{
  solver=await makeSolver(canvas,failure);
  document.querySelector(".engine").title=solver.adapter;
  showState();windowStart=performance.now();requestAnimationFrame(tick);
}catch(e){failure(e.message);}

