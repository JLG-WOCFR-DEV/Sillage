import {experiments, looks, comparisonConfig} from "./experiments.js";
import { setupSettings } from "./settings.js";
import { makeSolver, qualityProfiles } from "./solver.js";
import { makeAudio, audioModulation, makeGestureTake, validTake, startCamera, recordingOptions, probeHardwareVideo } from "./studio.js";
import { maxElements, cyclingTint, hexToRgb } from "./strokes.js";
import { createBridge } from "./bridge.js";

const el = id => document.getElementById(id);
const canvas = document.querySelector("canvas");

const config = {scene:0, drawing:false, brush:[0.5,0.5,0,0], brushStart:[0.5,0.5], wallStrokes:[], wallVersion:0, elements:[], pressure:1, tilt:[0,0]};
let paused=false, reset=true, dirty=true, failed=false, solver, activePointer=null, pulse=false;
let lastInput=0, lastPoint=[0.5,0.5], previous=0, frames=0, windowStart=0;
let stirring=null, stirCount=0, stepOnce=false, jets=[];
const touches=new Map();
const secondary=el("secondary");
let experiment=null, secondarySolver=null, pendingCapture=false, recording=null;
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

function syncHostState(){
  bridge.sendState({
    paused,
    sceneName: el("sceneTitle")?.textContent || "Sillage",
    recording: !!recording
  });
}
// Swaps a button's icon (and optional visible text) from the SVG sprite.
function setIcon(button,icon,text=""){
  button.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-'+icon+'"/></svg>'+(text?"<span>"+text+"</span>":"");
}
function showState(){
  el("state").textContent=paused?"EN PAUSE":"EN DIRECT";
  setIcon(el("pause"),paused?"play":"pause");
  el("pause").setAttribute("aria-label",paused?"Reprendre":"Mettre en pause");
  el("pause").title=paused?"Reprendre (Espace)":"Pause (Espace)";
  document.body.classList.toggle("paused",paused);el("step").hidden=!paused;
  syncHostState();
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

function renderCapabilities(caps){
  el("capRuntime").textContent = caps.runtimeLabel;
  const tierLabels = { discrete:"discret", "apple-silicon":"Apple Silicon", integrated:"intégré", mobile:"mobile", software:"logiciel" };
  const tier = tierLabels[caps.gpu.tier] ? ` · ${tierLabels[caps.gpu.tier]}` : "";
  el("capGpu").textContent = (caps.gpu.label || "WebGPU") + tier;
  const dispParts = [`${Number(caps.display.dpr).toLocaleString("fr-FR", { maximumFractionDigits: 2 })}×`];
  if (caps.display.refreshRate) dispParts.push(`${Math.round(caps.display.refreshRate)} Hz`);
  if (caps.display.hdr) dispParts.push("HDR");
  else if (caps.display.p3Gamut) dispParts.push("P3");
  else dispParts.push("SDR");
  el("capDisplay").textContent = dispParts.join(" · ");
  el("capRecommended").textContent = qualityProfiles[caps.recommendedQuality]?.label || caps.recommendedQuality;

  const badgeSpecs = [
    [caps.features.nativeShell, "Pont natif", true],
    [caps.features.timestampQuery, "Timestamps GPU", false],
    [caps.features.shaderF16, "Shader F16", false],
    [caps.features.hdr, "HDR", false],
    [caps.features.p3Gamut, "P3", false],
    [caps.features.taskbarProgress, "Barre tâches", true],
    [caps.features.haptics, "Haptique", true],
    [caps.features.nativeShare, "Partage natif", true],
    [caps.features.clipboardImage, "Copie PNG", caps.features.nativeShell],
    [caps.features.mediaRecorder, "REC", false],
    [caps.features.touch, `Tactile ×${caps.maxTouchPoints}`, false],
    [!!caps.media?.hardwareVideo, "Vidéo matérielle", false],
    [!!caps.media?.systemAudio, "Son du système", false],
    [caps.features.backdrop, caps.os === "macos" ? "Vibrance" : "Mica", true],
    [caps.features.shareImage, caps.os === "macos" ? "AirDrop" : "Partage d’image", true]
  ];
  const badges = el("capBadges");
  badges.replaceChildren();
  for (const [enabled, label, isNativeBadge] of badgeSpecs) {
    if (!enabled) continue;
    const tag = document.createElement("span");
    tag.textContent = label;
    if (isNativeBadge) tag.className = "native";
    badges.append(tag);
  }

  const showFull = caps.features.fullscreen;
  const showTop = caps.features.alwaysOnTop;
  el("nativeWindowControls").hidden = !showFull && !showTop;
  el("fullscreenRow").hidden = !showFull;
  el("alwaysOnTopRow").hidden = !showTop;
  el("nativeFullscreen").checked = caps.window.mode === "fullScreen";
  el("nativeAlwaysOnTop").checked = !!caps.window.alwaysOnTop;
  el("copyImage").hidden = !caps.features.clipboardImage;
  el("backdropRow").hidden = !caps.features.backdrop;
  el("nativeWindowControls").hidden = !showFull && !showTop && !caps.features.backdrop;
  el("nativeBackdrop").checked = caps.window.backdrop && caps.window.backdrop !== "none";
  el("backdropLabel").textContent = caps.os === "macos" ? "Vibrance de la barre de titre" : "Matériau Mica de la barre de titre";
  el("shareImage").hidden = !caps.features.shareImage;
  el("shareImage").textContent = caps.os === "macos" ? "Partager l’image (AirDrop…)" : "Partager l’image";
  el("capVideo").textContent = caps.media?.hardwareVideo ? `${caps.media.hardwareVideo.codec} ${caps.media.hardwareVideo.profile} · matériel` : (caps.features.mediaRecorder ? "logiciel" : "—");
}

const bridge = createBridge({
  onAction(action) {
    if (action === "toggle") toggle();
    else if (action === "reset") restart();
    else if (action === "stir") el("stir").click();
    else if (action === "zen") toggleZen();
    else if (action === "capture") el("capture").click();
    else if (action === "copyImage") el("copyImage").click();
    else if (action === "shareImage") el("shareImage").click();
    else if (action === "record") el("record").click();
  },
  onCapabilities: renderCapabilities
});
window.__sillageCapabilities = () => bridge.getCapabilities();
renderCapabilities(bridge.getCapabilities());

el("nativeFullscreen").onchange = async e => {
  const wanted = e.target.checked;
  try { await bridge.setFullscreen(wanted); }
  catch { e.target.checked = !wanted; }
};
el("nativeAlwaysOnTop").onchange = async e => {
  const wanted = e.target.checked;
  try { await bridge.setAlwaysOnTop(wanted); }
  catch { e.target.checked = !wanted; }
};
el("nativeBackdrop").onchange = async e => {
  const wanted = e.target.checked;
  try { await bridge.setBackdrop(wanted ? "window" : "none"); }
  catch { e.target.checked = !wanted; }
};
el("shareImage").onclick = () => { pendingShareImage = true; dirty = true; };
let pendingShareImage = false;
probeHardwareVideo().then(info => bridge.setMediaCapabilities({ hardwareVideo: info, systemAudio: audio.systemAudioAvailable() }));
let pendingCopyImage = false;
el("copyImage").onclick = () => { pendingCopyImage = true; dirty = true; };
const refreshColors=setupSettings(config,()=>{dirty=true;resizeCanvas();syncDock();},scene=>scenes.querySelector('[data-scene="'+scene+'"]').click());

// Floating tool dock: tools, symmetry, brush size, ink colour, undo. Tool
// buttons share [data-tool] with the panel, so settings.js highlights both.
function syncDock(){
  const symmetryBadges={none:"",mirror:"⇋",r3:"×3",r4:"×4",r6:"×6",r8:"×8",k6:"✳"};
  el("dockSymmetryBadge").textContent=symmetryBadges[config.symmetry]??"";
  el("dockSymmetry").setAttribute("aria-pressed",String(config.symmetry!=="none"));
  for(const b of document.querySelectorAll("[data-symmetry]"))b.setAttribute("aria-pressed",String(b.dataset.symmetry===config.symmetry));
  const radius=config.radius??4;
  el("dockSizeBadge").textContent=String(radius).replace(".",",");
  el("dockRadius").value=radius;el("dockRadiusValue").value=String(radius).replace(".",",")+" %";
  el("dockInkColor").value=config.inkColor??"#d24a2c";el("dockInkColor").disabled=config.inkCycle!==false;
  el("dockHue").setAttribute("aria-pressed",String(config.inkCycle!==false));
  el("dockUndo").hidden=!config.elements?.length;
}
for(const menu of [el("symmetryMenu"),el("sizeMenu")]){
  // Popovers open beside the dock button that toggles them.
  menu.addEventListener("toggle",e=>{
    if(e.newState!=="open")return;
    const anchor=document.querySelector(`[popovertarget="${menu.id}"]`).getBoundingClientRect();
    const top=Math.min(anchor.top,innerHeight-menu.offsetHeight-8);
    menu.style.left=anchor.right+8+"px";menu.style.top=Math.max(8,top)+"px";
  });
}
for(const button of document.querySelectorAll("[data-symmetry]"))button.onclick=()=>{refreshColors({symmetry:button.dataset.symmetry});el("symmetryMenu").hidePopover();};
el("dockRadius").oninput=e=>refreshColors({radius:e.target.valueAsNumber});
el("dockInkColor").oninput=e=>refreshColors({inkColor:e.target.value});
el("dockHue").onclick=()=>refreshColors({inkCycle:config.inkCycle===false});
el("dockUndo").onclick=()=>el("undoElement").click();
syncDock();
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
    scenes.hidePopover();
    if(config.scene===3){
      refreshColors({tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.005,buoyancy:0,pressureSolver:"multigrid",advectionScheme:"maccormack"});
    }else{
      refreshColors({tunnel:false,obstacle:"none",viscosity:0,curl:6,drag:0.15,decay:0.065,buoyancy:config.scene===2?37:0,pressureSolver:"jacobi",advectionScheme:"euler"});
    }
    rememberView();syncHostState();bridge.haptic("selection");restart();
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
      // A million foam grains is too much for the economy profile.
      if(select.value==="foam" && config.quality==="eco")style.particles=262144;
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
  }else if(saved && [0,1,2,3].includes(saved.scene)){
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
function composite(target){
  const rect=el("surfaces").getBoundingClientRect();
  const scale=canvas.width/canvas.clientWidth;
  if(!target.width){target.width=Math.round(rect.width*scale);target.height=Math.round(rect.height*scale);}
  const sx=target.width/rect.width,sy=target.height/rect.height;
  const ctx=target.getContext("2d");
  ctx.clearRect(0,0,target.width,target.height);
  for(const surface of experiment?[canvas,secondary]:[canvas]){
    const r=surface.getBoundingClientRect();
    ctx.drawImage(surface,(r.left-rect.left)*sx,(r.top-rect.top)*sy,r.width*sx,r.height*sy);
  }
  return target;
}
function newComposite(){const target=document.createElement("canvas");target.width=0;return target;}
el("record").disabled=!window.MediaRecorder || !canvas.captureStream;
el("record").onclick=()=>{
  if(recording){if(recording.recorder.state==="recording")recording.recorder.stop();return;}
  const target=newComposite();composite(target);
  const stream=target.captureStream(60);
  try{
    const options=recordingOptions(target.width,target.height);
    const recorder=new MediaRecorder(stream,options.mimeType?{mimeType:options.mimeType,videoBitsPerSecond:options.videoBitsPerSecond}:{videoBitsPerSecond:options.videoBitsPerSecond});
    const chunks=[];
    recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    recorder.onstop=()=>{
      stream.getTracks().forEach(track=>track.stop());
      recording=null;setIcon(el("record"),"rec");el("record").classList.remove("recording");el("record").title="Enregistrer une vidéo";syncHostState();
      if(!chunks.length)return;
      const link=document.createElement("a");
      link.href=URL.createObjectURL(new Blob(chunks,{type:recorder.mimeType}));
      link.download="Sillage."+ (recorder.mimeType.includes("mp4")?"mp4":"webm");
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    };
    recorder.start(1000);recording={target,recorder};setIcon(el("record"),"stop","REC");el("record").classList.add("recording");el("record").title="Arrêter l’enregistrement";syncHostState();dirty=true;
  }catch(error){stream.getTracks().forEach(track=>track.stop());window.alert(error.message);}
};
function exportFrame(){
  composite(newComposite()).toBlob(blob=>{
    if(!blob)return;
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="Sillage-"+el("sceneTitle").textContent+".png";link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  },"image/png");
}
let sunArmed=false,sunPointer=null;
function moveSun(e){
  const box=e.currentTarget.getBoundingClientRect();
  const fraction=n=>Math.max(0,Math.min(1,Math.round(n*100)/100));
  refreshColors({sunX:fraction((e.clientX-box.left)/box.width),sunY:fraction((e.clientY-box.top)/box.height),raysEnabled:true});
}
function cancelSun(){sunArmed=false;sunPointer=null;document.body.classList.remove("placing-sun");}
el("placeSun").onclick=()=>{sunArmed=true;showSettings(false);document.body.classList.add("placing-sun");canvas.focus();};
function position(e){
  const box=e.currentTarget.getBoundingClientRect();
  const aspect=box.width/box.height;
  const clip=x=>Math.max(0,Math.min(1,x));
  return [((clip((e.clientX-box.left)/box.width)-.5)*Math.min(1,aspect/1.6))+.5,
          ((clip((e.clientY-box.top)/box.height)-.5)*Math.min(1,1.6/aspect))+.5];
}
// Only pens report a meaningful pressure; mice and most touch screens send 0.5 or 0.
// Windows Ink reports the eraser end as button 5 / buttons 32 and the barrel
// button as buttons 2. macOS Force Touch trackpads report a click's force.
let forceTouch=null;
function pen(e){
  const stylus=e.pointerType==="pen";
  const pressure=stylus?Math.max(.05,e.pressure||0):forceTouch!==null&&e.pointerType==="mouse"?.45+forceTouch:1;
  return {pressure,tilt:[e.tiltX||0,e.tiltY||0],eraser:stylus&&(e.button===5||(e.buttons&32)!==0),barrel:stylus&&(e.buttons&2)!==0};
}
canvas.addEventListener("webkitmouseforcechanged",e=>{forceTouch=Math.max(0,Math.min(1,(e.webkitForce-1)/2));});
canvas.addEventListener("webkitmouseforcedown",()=>{bridge.haptic("impact","light");});
canvas.addEventListener("pointerup",()=>{forceTouch=null;});
// Pinch on a trackpad (Ctrl+wheel in Chromium and WebView2, gesture events in
// WebKit) resizes the brush, as it would zoom a canvas in a drawing app.
function scaleBrush(factor){
  const radius=Math.round(Math.max(1,Math.min(12,(config.radius??4)*factor))*2)/2;
  if(radius!==config.radius){refreshColors({radius});drawMarks();}
}
canvas.addEventListener("wheel",e=>{if(!e.ctrlKey)return;e.preventDefault();scaleBrush(Math.exp(-e.deltaY*.012));},{passive:false});
let gestureRadius=null;
canvas.addEventListener("gesturestart",e=>{e.preventDefault();gestureRadius=config.radius;});
canvas.addEventListener("gesturechange",e=>{e.preventDefault();if(gestureRadius){const target=gestureRadius*e.scale;scaleBrush(target/config.radius);}});
canvas.addEventListener("gestureend",e=>{e.preventDefault();gestureRadius=null;});
function input(point,now){
  const dt=Math.max(0.008,(now-lastInput)/1000);
  const component=(i,cells)=>Math.max(-200,Math.min(200,(point[i]-lastPoint[i])*cells/dt));
  config.brush=[...point,component(0,320),component(1,200)];
  lastInput=now;lastPoint=point;pulse=true;
}
let wallPointer=null, wallLast=null, wallEraser=false;
function stampWall(start,end,eraser=false){
  const mode=config.tool==="erase"||eraser?-1:1;
  const radius=Math.max(0.012,(config.radius/100)*0.55);
  config.wallStrokes.push({start,end,radius,mode});
  dirty=true;
}
el("clearWalls").onclick=()=>{config.wallStrokes=[];config.wallVersion++;dirty=true;};
canvas.onpointerdown=e=>{
  if(sunArmed && e.button===0 && sunPointer===null){sunPointer=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);moveSun(e);return;}
  const penEraser=e.pointerType==="pen"&&e.button===5;
  if(sunArmed||(e.button!==0&&!penEraser))return;
  if(config.tool==="wall"||config.tool==="erase"){
    wallPointer=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);
    wallLast=position(e);wallEraser=pen(e).eraser;stampWall(wallLast,wallLast,wallEraser);return;
  }
  if(elementTools.includes(config.tool)){
    const point=position(e);
    placing={id:e.pointerId,pos:point,end:point};e.currentTarget.setPointerCapture(e.pointerId);drawMarks();return;
  }
  if(paused)return;
  if(activePointer!==null){
    if(touches.size>=4)return;
    const point=position(e);
    touches.set(e.pointerId,{start:point,end:point,force:[0,0],at:performance.now(),released:false,...pen(e)});
    e.currentTarget.setPointerCapture(e.pointerId);
    return;
  }
  stirring=null;
  activePointer=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);
  lastPoint=position(e);config.brushStart=lastPoint;Object.assign(config,pen(e));input(lastPoint,performance.now());
};
canvas.onpointermove=e=>{
  if(e.pointerId===sunPointer){moveSun(e);return;}
  if(e.pointerId===wallPointer){const next=position(e);stampWall(wallLast,next,wallEraser);wallLast=next;return;}
  if(placing && e.pointerId===placing.id){placing.end=position(e);drawMarks();return;}
  if(paused)return;
  if(e.pointerId===activePointer){Object.assign(config,pen(e));input(position(e),performance.now());return;}
  const touch=touches.get(e.pointerId);if(!touch)return;
  const end=position(e),now=performance.now(),dt=Math.max(.008,(now-touch.at)/1000);
  touch.force=end.map((p,i)=>Math.max(-200,Math.min(200,(p-touch.end[i])*[320,200][i]/dt)));
  touch.end=end;touch.at=now;Object.assign(touch,pen(e));
};
canvas.onlostpointercapture=canvas.onpointercancel=canvas.onpointerup=e=>{
  if(e.pointerId===sunPointer){cancelSun();return;}
  if(e.pointerId===wallPointer){wallPointer=null;wallLast=null;return;}
  if(placing && e.pointerId===placing.id){if(e.type==="pointercancel")placing=null;else commitElement();drawMarks();return;}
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
function burst(count=4,speed=160){
  jets=Array.from({length:count},(_,i)=>{
    const angle=Math.random()*2*Math.PI;
    return {start:[.27+.46*Math.random(),.28+.44*Math.random()],force:[speed*Math.cos(angle),speed*Math.sin(angle)],age:-.075*i};
  });
}
el("burst").onclick=()=>{if(paused)toggle();burst();};

// Persistent elements: vortex, black hole, jet and source. A drag sets their
// direction (jet, source), their size and spin (vortex, black hole).
const elementTools=["vortex","blackhole","jet","source"];
let placing=null;
const marks=el("elementMarks");
function screenOf(p){
  const box=canvas.getBoundingClientRect(),aspect=box.width/box.height;
  return [((p[0]-.5)/Math.min(1,aspect/1.6)+.5)*box.width,((p[1]-.5)/Math.min(1,1.6/aspect)+.5)*box.height];
}
function draftElement(){
  const {pos,end}=placing,kind=config.tool;
  const dx=(end[0]-pos[0])*1.6,dy=end[1]-pos[1],dist=Math.hypot(dx,dy);
  const brush=Math.max(.01,(config.radius??4)/100);
  const sized=(kind==="vortex"||kind==="blackhole")&&dist>.02;
  return {kind,pos,axis:dist>.01?[dx/dist,dy/dist]:[1,0],spin:kind==="vortex"&&dx<-.01?-1:1,
    radius:sized?Math.max(1.2,Math.min(7,dist/brush)):{vortex:2.2,blackhole:2.6,jet:1.6,source:1.9}[kind],
    hue:Math.random()*6.283,load:kind==="blackhole"?0:1,strength:1,
    tint:config.inkCycle===false?hexToRgb(config.inkColor):cyclingTint(Math.random())};
}
function commitElement(){
  const element=draftElement();placing=null;
  config.elements=[...config.elements,element].slice(-maxElements);dirty=true;
}
function drawMarks(){
  syncDock();
  const brush=Math.max(.01,(config.radius??4)/100),box=canvas.getBoundingClientRect();
  const scale=box.height/Math.min(1,1.6/(box.width/box.height));
  const items=[...config.elements,...(placing?[{...draftElement(),draft:true}]:[])];
  marks.replaceChildren(...items.map(item=>{
    const mark=document.createElement("i"),[x,y]=screenOf(item.pos),size=2*item.radius*brush*scale;
    mark.className="mark-"+item.kind+(item.draft?" draft":"");
    mark.style.cssText=`left:${x}px;top:${y}px;width:${size}px;height:${size}px;--angle:${Math.atan2(item.axis[1],item.axis[0])}rad;--tint:rgb(${item.tint.map(c=>Math.round(c*255)).join(",")})`;
    if(item.spin<0)mark.classList.add("reverse");
    return mark;
  }));
}
el("undoElement").onclick=()=>{config.elements=config.elements.slice(0,-1);drawMarks();dirty=true;};
el("clearElements").onclick=()=>{config.elements=[];drawMarks();dirty=true;};
new ResizeObserver(drawMarks).observe(canvas);

// Transported colour: a dropped or chosen photo becomes pigment.
async function usePhoto(file){
  if(!file || !file.type.startsWith("image/") || !solver)return;
  try{
    const bitmap=await createImageBitmap(file);
    solver.setPhoto(bitmap);bitmap.close();
    el("clearPhoto").disabled=false;
    if(config.mode!==10 && config.mode!==11)refreshColors({mode:11});
    dirty=true;
  }catch(error){window.alert("Image illisible : "+error.message);}
}
el("loadPhoto").onclick=()=>el("photoFile").click();
el("photoFile").onchange=e=>{usePhoto(e.target.files[0]);e.target.value="";};
el("clearPhoto").onclick=()=>{solver?.setPhoto(null);el("clearPhoto").disabled=true;restart();};
let dragDepth=0;
window.addEventListener("dragenter",e=>{if(e.dataTransfer?.types.includes("Files")){dragDepth++;el("dropHint").hidden=false;}});
window.addEventListener("dragleave",()=>{if(--dragDepth<=0){dragDepth=0;el("dropHint").hidden=true;}});
window.addEventListener("dragover",e=>{if(e.dataTransfer?.types.includes("Files"))e.preventDefault();});
window.addEventListener("drop",e=>{
  e.preventDefault();dragDepth=0;el("dropHint").hidden=true;
  usePhoto([...(e.dataTransfer?.files??[])].find(file=>file.type.startsWith("image/")));
});

// Sound: an audio file or the microphone modulates the scene.
const audio=makeAudio();
function showAudio(message){
  el("audioStop").hidden=!audio.state.active;
  el("audioMonitor").hidden=!audio.state.active;
  el("audioMonitorLabel").textContent=audio.state.label||"Son";
  el("audioStatus").textContent=message ?? (audio.state.active?"À l’écoute · "+audio.state.label:"Les basses gonflent les tourbillons, les médiums le débit des jets, les aigus font tourner la palette.");
}
el("audioFileButton").onclick=()=>el("audioFile").click();
el("audioFile").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";if(!file)return;
  try{await audio.useFile(file);showAudio();}catch(error){audio.stop();showAudio("Lecture impossible : "+error.message);}
};
el("microphone").onclick=async()=>{
  try{await audio.useMicrophone();showAudio();}catch(error){audio.stop();showAudio("Micro indisponible : "+error.message);}
};
el("audioStop").onclick=el("audioClose").onclick=()=>{audio.stop();showAudio();};
// Spectrum: 40 log-spaced bars, bass warm, mids cyan, highs pink, with falling peaks.
const spectrumCanvas=el("spectrum"),spectrumContext=spectrumCanvas.getContext("2d");
const spectrumPeaks=new Float32Array(40);
function drawSpectrum(dt){
  const bars=audio.spectrum(40),w=spectrumCanvas.width,h=spectrumCanvas.height,gap=3,bw=(w-gap*39)/40;
  spectrumContext.clearRect(0,0,w,h);
  for(let k=0;k<40;k++){
    const v=Math.pow(bars[k],1.4);
    spectrumPeaks[k]=Math.max(v,spectrumPeaks[k]-dt*.9);
    const t=k/39,hue=t<.3?18+60*t:t<.7?190:320+20*(t-.7)/.3;
    const x=k*(bw+gap),bh=Math.max(2,v*(h-6));
    spectrumContext.fillStyle=`hsl(${hue} 85% ${52+20*v}%)`;
    spectrumContext.fillRect(x,h-bh,bw,bh);
    spectrumContext.fillStyle="#f2f0e6cc";
    spectrumContext.fillRect(x,h-4-spectrumPeaks[k]*(h-6),bw,2);
  }
}
el("systemAudio").hidden=!audio.systemAudioAvailable();
el("systemAudio").onclick=async()=>{
  try{await audio.useSystemAudio();showAudio();}catch(error){audio.stop();showAudio("Son du système indisponible : "+error.message);}
};
audio.onEnded=()=>showAudio();

// Webcam optical flow.
let camera=null;
el("camera").onchange=async e=>{
  if(e.target.checked){
    try{
      camera=await startCamera();config.camera=true;el("cameraStatus").textContent="Caméra active. Bougez lentement devant l’objectif.";
      el("cameraView").replaceChildren(camera.canvas);el("cameraMonitor").hidden=false;
    }
    catch(error){e.target.checked=false;el("cameraStatus").textContent="Caméra indisponible : "+error.message;}
  }else{
    camera?.stop();camera=null;config.camera=false;solver?.setCamera(null);el("cameraMonitor").hidden=true;
    el("cameraStatus").textContent="Vos mouvements devant la caméra poussent le fluide. L’image reste sur cet appareil.";
  }
  dirty=true;
};

// Bubble bath (after haxiomic's GPU Fluid Experiments) is a full look: dark smoke, foam grains.
el("foamPreset").onclick=()=>{el("looks").value="foam";el("looks").dispatchEvent(new Event("change"));};
el("cameraClose").onclick=()=>{el("camera").checked=false;el("camera").dispatchEvent(new Event("change"));};

// Gesture takes: timestamped inputs, replayed step by step from a reset.
const take=makeGestureTake();
let lastTake=null, replayElements=null;
function showTake(){
  setIcon(el("takeRecord"),take.recording?"stop":"rec",take.recording?"Arrêter":"Enregistrer");
  setIcon(el("takePlay"),take.playing?"stop":"play",take.playing?"Arrêter":"Rejouer");
  el("takePlay").disabled=!lastTake && !take.playing;el("takeExport").disabled=!lastTake;
  document.body.classList.toggle("taking",take.recording);
  const frames=lastTake?.frames??[];
  const seconds=frames.reduce((sum,f)=>sum+f.dt,0);
  el("takeStatus").textContent=take.recording?"Enregistrement en cours…":
    take.playing?"Lecture · "+Math.round(take.progress*100)+" %":
    lastTake?"Prise de "+seconds.toFixed(1).replace(".",",")+" s · "+frames.length+" pas":"Une prise repart d’une scène réinitialisée et rejoue chaque pas de temps à l’identique.";
}
el("takeRecord").onclick=()=>{
  if(take.recording){lastTake=take.stop()??lastTake;showTake();return;}
  take.cancel();restart();if(paused)toggle();
  take.start({scene:config.scene,values:refreshColors.snapshot(),elements:config.elements});
  showTake();
};
function playTake(recorded){
  take.cancel();
  if([0,1,2,3].includes(recorded.scene) && recorded.scene!==config.scene)scenes.querySelector('[data-scene="'+recorded.scene+'"]').click();
  if(recorded.values)refreshColors.restore(recorded.values);
  replayElements=Array.isArray(recorded.elements)?recorded.elements:[];
  restart();if(paused)toggle();take.play(recorded);showTake();
}
el("takePlay").onclick=()=>{if(take.playing){take.cancel();replayElements=null;showTake();}else if(lastTake)playTake(lastTake);};
el("takeExport").onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(lastTake)],{type:"application/json"}));
  const link=document.createElement("a");link.href=url;link.download="Sillage-geste.json";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
};
el("takeImport").onclick=()=>el("takeFile").click();
el("takeFile").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";if(!file)return;
  try{
    const recorded=JSON.parse(await file.text());
    if(!validTake(recorded))throw Error("format inconnu");
    lastTake=recorded;playTake(recorded);
  }catch(error){el("takeStatus").textContent="Prise illisible : "+error.message;}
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
function toggleZen(){
  const zen=document.body.classList.toggle("zen");
  el("exitZen").hidden=!zen;
  if(zen){showSettings(false);if(scenes.matches(":popover-open"))scenes.hidePopover();canvas.focus();}
  else el("settingsButton").focus();
}
el("exitZen").onclick=el("zen").onclick=toggleZen;
window.addEventListener("keydown",e=>{
  if(credits.open || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.matches("input,textarea,select"))return;
  if(e.key.toLowerCase()==="h" || (e.key==="Escape" && document.body.classList.contains("zen")))toggleZen();
  if(e.key==="Escape")cancelSun();
  if(e.key==="Backspace" && config.elements.length){e.preventDefault();el("undoElement").click();}
});
el("surprise").onclick=()=>{
  const keys=Object.keys(looks).filter(k=>k!==appearance);
  const look=keys[Math.floor(Math.random()*keys.length)];
  el("looks").value=look;el("looks").dispatchEvent(new Event("change"));
  refreshColors({phase:Math.floor(Math.random()*360),curl:look==="karman"?0:4+Math.floor(Math.random()*12),film:look==="silk"?.85:0});
};
el("share").onclick=async()=>{
  const url=new URL(location.href);
  url.hash=new URLSearchParams({atelier:JSON.stringify({scene:config.scene,lab:el("experiment").value,values:refreshColors.snapshot()})});
  try{
    const res=await bridge.shareLink({title:"Sillage — "+el("sceneTitle").textContent,text:"Réglages Sillage",url:url.href});
    const label=el("share").querySelector("span");
    label.textContent=res?.action==="shared"?"Partagé":"Lien copié";
    setTimeout(()=>label.textContent="Lien",1800);
  }
  catch{window.prompt("Copier le lien vers ces réglages",url.href);}
};
try{
  const shared=JSON.parse(new URLSearchParams(location.hash.slice(1)).get("atelier"));
  if(shared && [0,1,2,3].includes(shared.scene) && shared.values && typeof shared.values==="object"){
    scenes.querySelector('[data-scene="'+shared.scene+'"]').click();refreshColors.restore(shared.values);
    if(Object.hasOwn(experiments,shared.lab)){el("experiment").value=shared.lab;el("experiment").dispatchEvent(new Event("change"));}
  }
}catch{}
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
    if(!paused||dirty||reset||take.playing){
      let dt=reset?0:stepOnce?1/60:paused?0:Math.min((now-(previous||now-16.67))/1000,1/30)*config.speed;
      config.singleStep=stepOnce;
      config.drawing=pulse||activePointer!==null||!!stirring;
      if(now-lastInput>70){config.brush[2]=0;config.brush[3]=0;}
      config.contacts=[...touches.values()];
      for(const touch of config.contacts)if(now-touch.at>70)touch.force=[0,0];
      advanceJets(dt);advanceStir(dt);
      const sound=audio.sample(dt);
      if(sound.onset && config.audioBursts && dt>0 && !take.playing)burst(2+Math.round(3*sound.bass),120+160*sound.bass);
      let overrides=audioModulation(config,sound);
      if(take.playing && !reset){
        const step=take.next();
        if(step){
          if(step.elements)replayElements=step.elements;
          dt=step.dt;
          overrides={drawing:step.drawing,brush:step.brush,brushStart:step.brushStart,contacts:step.contacts,
            pressure:step.pressure,tilt:step.tilt,eraser:!!step.eraser,barrel:!!step.barrel,tool:step.tool,symmetry:step.symmetry,elements:replayElements??[],...step.modulation};
        }else{replayElements=null;showTake();}
      }
      const live=overrides?{...config,...overrides}:config;
      take.capture(live,dt,take.playing?null:audioModulation(config,sound));
      if(camera){const frame=camera.grab();if(frame)solver.setCamera(frame);}
      if(sound.active){
        drawSpectrum(dt||1/60);
        el("meterBass").style.width=Math.round(sound.bass*100)+"%";el("meterMid").style.width=Math.round(sound.mid*100)+"%";el("meterHigh").style.width=Math.round(sound.high*100)+"%";
      }
      if(experiment){
        solver.frame(comparisonConfig(live,experiment,false),dt,reset);
        secondarySolver.frame(comparisonConfig(live,experiment,true),dt,reset);
      }else solver.frame(live,dt,reset);
      if(recording)composite(recording.target);
      if(pendingCapture){pendingCapture=false;exportFrame();}
      if(pendingCopyImage){
        pendingCopyImage=false;
        bridge.copyImage(composite(newComposite())).then(()=>{
          el("copyImage").textContent="Image copiée";
          setTimeout(()=>el("copyImage").textContent="Copier l’image (PNG)",1800);
        }).catch(()=>{
          el("copyImage").textContent="Copie refusée";
          setTimeout(()=>el("copyImage").textContent="Copier l’image (PNG)",1800);
        });
      }
      if(pendingShareImage){
        pendingShareImage=false;
        const label=el("shareImage").textContent;
        bridge.shareImage(composite(newComposite()),"Sillage — "+el("sceneTitle").textContent).then(result=>{
          el("shareImage").textContent=result?.action==="shared"?"Image partagée":"Partage annulé";
        }).catch(()=>{el("shareImage").textContent="Partage impossible";})
          .finally(()=>setTimeout(()=>el("shareImage").textContent=label,1800));
      }
      reset=false;stepOnce=false;dirty=false;pulse=false;
      config.brushStart=lastPoint;
      for(const [id,touch] of touches){touch.start=touch.end;if(touch.released)touches.delete(id);}
      if(experiment)await Promise.all([solver.ready(),secondarySolver.ready()]);else await solver.ready();
    }
    previous=now;
    if(!paused)frames++;
    if(now-windowStart>=800){
      el("fps").textContent=paused?"— IPS":Math.round(frames*1000/(now-windowStart))+" IPS";
      const gpu=solver.getGpuTiming?.();
      if(gpu?.supported && gpu.samples>0){
        el("qualityGpu").textContent=`${gpu.totalMs.toFixed(2)} ms / ${gpu.pressureMs.toFixed(2)} ms`;
      }
      if(take.playing||take.recording)showTake();
      windowStart=now;frames=0;
    }
    requestAnimationFrame(tick);
  }catch(e){failure(e.message);}
}
try{
  solver=await makeSolver(canvas,failure);
  document.querySelector(".engine").title=solver.adapter;
  bridge.setGpuCapabilities(solver.gpuInfo);
  el("hdrNote").textContent=solver.hdrCapable()?"Écran HDR détecté : les hautes lumières dépassent le blanc SDR.":"Aucun écran HDR détecté : la sortie reste identique en SDR.";
  showTake();drawMarks();
  showState();windowStart=performance.now();requestAnimationFrame(tick);
}catch(e){failure(e.message);}

