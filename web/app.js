import {experiments, looks, lookCategories, comparisonConfig} from "./experiments.js";
import { setupSettings } from "./settings.js";
import { makeSolver, qualityProfiles } from "./solver.js";
import { makeAudio, audioModulation, makeGestureTake, validTake, startCamera, recordingOptions, probeHardwareVideo } from "./studio.js";
import { makeCameraHud, hudLayers } from "./camera-hud.js";
import { paintRange } from "./settings.js";
import { maxElements, cyclingTint, hexToRgb } from "./strokes.js";
import { createBridge } from "./bridge.js";
import { obstaclePlacement, obstacleShapes, modelPreview } from "./obstacles.js";
import { makeAutoVj } from "./autovj.js";
import { exportSeamlessLoop } from "./loop-export.js";
import { exportSubstepPlan, generateVariations, createEmptyTimeline, evaluateTimeline, upsertKeyframe, removeKeyframe, buildLighthouseTimeline, computeCropRect, LAB_GUIDED_TRACKS, formatMeasurementsCsv } from "./contracts.js";
import { cloneElements, buildProjectPayload, validateProjectData, saveRecoverySnapshot, loadRecoverySnapshot } from "./project-io.js";

const el = id => document.getElementById(id);
// One id per page load: recovery tells this session's work from the previous one's.
const sessionId = Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const canvas = document.querySelector("canvas");

const config = {scene:0, drawing:false, brush:[0.5,0.5,0,0], brushStart:[0.5,0.5], wallStrokes:[], wallVersion:0, elements:[], pressure:1, tilt:[0,0]};
let paused=false, reset=true, dirty=true, failed=false, solver, activePointer=null, pulse=false;
let lastInput=0, lastPoint=[0.5,0.5], previous=0, frames=0, windowStart=0;
let stirring=null, stirCount=0, stepOnce=false, jets=[];
const touches=new Map();
// Move tool and element marks: selection, hover and the drag in progress.
let placing=null, selected=null, hovered=null, hoverKey="", dragging=null, marksQueued=false;
// Wind-tunnel loads: simulated time and the running coefficients.
let editHint=true, editWallVersion=-1;
let simClock=0, aeroTick=0, tunnelLag=0, tunnelBehind=0, tunnelBehindShown=false, waveClock=0, waveNext=.2, waves=[], waveCount=0;
// Undo history (see commitEdit): states before, current and undone.
const edits={past:[],future:[],current:null,pending:null};
const viewKeys=["tool","speed","vectors","overlayWalls","overlayCurl","overlayHeat","overlayPressure","overlayStreams","overlayEddies","overlayError","overlayInfluence","overlayProbe","quality","grid","iterations","hdr"];
let editTimer=0;
const outputChannel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("sillage-output-v1"):null;
let outputSubscribers=0, lastOutputSync=0;
let appearance=null, baseValues={};
const aeroState={cx:null,cz:null,st:null,last:0,samples:[]};
function queueMarks(){
  if(marksQueued)return;
  marksQueued=true;
  requestAnimationFrame(()=>{marksQueued=false;drawMarks();});
}
const secondary=el("secondary");
let secondaryOpenMs=0, pendingThumb=null;
let experiment=null, secondarySolver=null, pendingCapture=false, recording=null;
// The Lab's second view owns a whole GPU device (its fields, history, engines).
// It is released a while after leaving the Lab; a quick return reuses it.
const secondaryKeep=20000;
let secondaryRelease=0;
function scheduleSecondaryRelease(){
  clearTimeout(secondaryRelease);secondaryRelease=0;
  if(experiment||!secondarySolver)return;
  secondaryRelease=setTimeout(()=>{
    secondaryRelease=0;
    if(experiment||!secondarySolver)return;
    const old=secondarySolver;secondarySolver=null;
    // Waits for submitted work so the device is not destroyed mid-frame.
    old.ready().catch(()=>{}).then(()=>old.release());
  },secondaryKeep);
}
// Inputs that only view A receives: the comparison is not fair while they are on.
function syncLabWarn(){
  const box=el("labWarn");
  if(!experiment){box.hidden=true;return;}
  const only=[];
  if(camera)only.push("la caméra");
  if(!el("clearPhoto").disabled && [10,11,14].includes(config.mode))only.push("la photo");
  if(config.swarm && ["logo","obj"].includes(config.swarmShape))only.push(config.swarmShape==="obj"?"le modèle 3D de l’essaim":"le logo de l’essaim");
  box.hidden=!only.length;
  if(only.length)box.textContent="Seule la vue A reçoit "+only.join(", ").replace(/, ([^,]*)$/," et $1")+" : l’écart entre A et B ne vient alors plus seulement du réglage comparé.";
}
function setExperiment(next) {
  experiment=next;
  scheduleSecondaryRelease();
  document.body.classList.toggle("comparing",!!next);
  el("secondSurface").hidden=!next;el("caseA").hidden=!next;
  el("labInfo").hidden=!next;el("stabilityControls").hidden=next!==experiments.stability;
  syncLab();
  if(next){
    el("labInfo").textContent="Comparaison synchronisée · "+next.a+" / "+next.b+". Le phénomène fixe ses paramètres dans chaque vue.";
    el("caseA").textContent=next.a;el("caseB").textContent=next.b;
  }
  if(next===experiments.stability){
    el("labInfo").textContent="Avancez d’un pas pour répartir l’encre entre les cellules. Au-delà de 0,25, le schéma explicite peut produire des densités négatives, en rouge.";
    if(!paused)toggle();
  }
  resizeCanvas();
  syncLabWarn();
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
  el("play").setAttribute("aria-pressed",String(!paused));
  el("pause").setAttribute("aria-pressed",String(paused));
  document.body.classList.toggle("paused",paused);syncStepBack();
  syncHostState();
}
function toggle(){paused=!paused; showState(); previous=0; broadcastOutputState?.();}
function restart(){
  reset=true;dirty=true;stepOnce=false;jets=[];stirring=null;stirCount=0;pulse=false;
  simClock=0;lastSnapshot=-1;solver?.clearHistory?.();resetAero();waveClock=0;waveNext=.2;waves=[];waveCount=0;
  if(solver)syncStepBack();
  broadcastOutputState?.(true);
  // Looks that start on black open with a volley of splats, like the classic WebGL demo.
  const opening=!experiment && appearance && looks[appearance]?.burst;
  if(opening)burst(opening,190);
  if(experiment?.initial===2){
    stirring={angle:1.55,elapsed:0};
    lastPoint=stirPoint(0,stirring.angle);config.brushStart=lastPoint;
  }
}
el("pause").onclick=toggle;
el("play").onclick=()=>{if(paused)toggle();};

// Step forward: pauses if needed, then advances 1/60 s.
el("step").onclick=()=>{if(!paused)toggle();stepOnce=true;dirty=true;};
// Step back: puts back the state the solver kept before the last simulated
// step (see solver.snapshot), as far as its memory budget goes.
let lastSnapshot=-1;
// Step back restores the fluid fields only. Engines with their own GPU state (grains, jelly,
// rigid bodies, waves…) would come back half-rewound, so the button says why it is off instead.
const unrestorable=[["swarm","l’Essaim"],["particles","les grains"],["mpmEnabled","la matière MPM"],["rigidsEnabled","les corps rigides"],["ribbonsEnabled","les rubans"],["wavesEnabled","les ondes"],["lightningEnabled","les arcs"],["petalsEnabled","les pétales"],["physarum","le Physarum"],["rdEnabled","la réaction-diffusion"],["pourEnabled","la Coulée"]];
function historyBlocker(){
  if(experiment)return "indisponible dans le Laboratoire";
  const active=unrestorable.filter(([key])=>config[key]).map(([,label])=>label);
  return active.length?"indisponible avec "+active.join(", "):null;
}
function syncStepBack(){
  const button=el("stepBack"),blocker=historyBlocker();
  if(blocker && solver?.historySize?.())solver.clearHistory();
  const count=blocker||!solver?.historySize?0:solver.historySize();
  button.disabled=!count;
  const oldest=count?solver.historyOldest?.():null;
  const span=oldest!==null&&oldest!==undefined?Math.max(0,simClock-oldest):0;
  const memory=span?` · ${span.toLocaleString("fr-FR",{maximumFractionDigits:1,minimumFractionDigits:1})} s en mémoire`:count?` · ${count} en mémoire`:"";
  button.title=blocker?`Reculer d’une image (←) · ${blocker}`:count?`Reculer d’une image (←)${memory}`:"Reculer d’une image (←) · rien en mémoire";
  button.setAttribute("aria-label",button.title);
}
el("stepBack").onclick=()=>{
  if(!solver||historyBlocker()){syncStepBack();return;}
  if(!paused)toggle();
  const meta=solver.stepBack();
  if(meta){simClock=meta.simClock??simClock;waveClock=meta.waveClock??waveClock;lastSnapshot=simClock;dirty=true;}
  syncStepBack();
};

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
  el("shareImage").querySelector("span").textContent = caps.os === "macos" ? "Partager l’image (AirDrop…)" : "Partager l’image";
  delete el("shareImage").dataset.label;
  el("capVideo").textContent = caps.media?.hardwareVideo ? `${caps.media.hardwareVideo.codec} ${caps.media.hardwareVideo.profile} · matériel` : (caps.features.mediaRecorder ? "logiciel" : "—");
}

const bridge = createBridge({
  onAction(action) { runAction(action); },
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
const refreshColors=setupSettings(config,()=>{dirty=true;resizeCanvas();syncDock();syncBar();queueMarks();queueEdit();broadcastOutputState?.();syncEngineNotice();syncLabWarn();if(solver){renderAero();syncStepBack();}},scene=>scenes.querySelector('[data-scene="'+scene+'"]').click());

// Floating tool dock: tools, symmetry, brush size, ink colour, undo. Tool
// buttons share [data-tool] with the panel, so settings.js highlights both.
// On a short screen the tool rail scrolls: keep the current tool in view.
function revealCurrentTool(){
  const b=document.querySelector(`#toolDock [data-tool="${config.tool}"]`),dock=el("toolDock");
  if(b&&dock.scrollHeight>dock.clientHeight+1)b.scrollIntoView({block:"nearest",inline:"nearest"});
}
function syncDock(){
  queueMicrotask(revealCurrentTool);
  const symmetryBadges={none:"",mirror:"⇋",r3:"×3",r4:"×4",r6:"×6",r8:"×8",k6:"✳"};
  el("dockSymmetryBadge").textContent=symmetryBadges[config.symmetry]??"";
  el("dockSymmetry").setAttribute("aria-pressed",String(config.symmetry!=="none"));
  for(const b of document.querySelectorAll("[data-symmetry]"))b.setAttribute("aria-pressed",String(b.dataset.symmetry===config.symmetry));
  const radius=config.radius??4;
  el("dockSizeBadge").textContent=String(radius).replace(".",",");
  el("dockRadius").value=radius;paintRange(el("dockRadius"));el("dockRadiusValue").value=String(radius).replace(".",",")+" %";
  const cycling=config.inkCycle!==false;
  el("dockInkColor").value=config.inkColor??"#d24a2c";
  el("dockHue").setAttribute("aria-pressed",String(cycling));
  el("dockInk").classList.toggle("is-off",cycling);
  el("dockColor").classList.toggle("cycling",cycling);el("hueRanges").hidden=!cycling;
  // Brush colour only reaches the picture in the Couleur and Aquarelle views.
  const colourShown=config.mode===10||config.mode===11;
  el("dockColor").classList.toggle("no-effect",!colourShown);el("colorNoEffect").hidden=colourShown;el("dockColor").style.setProperty("--ink",config.inkColor??"#d24a2c");
  if(el("wallTexture"))el("wallTexture").value=String(config.obstacleShader??0);
  document.body.classList.toggle("mpm-grab",!experiment && !!config.mpmEnabled && (config.tool==="fluid"||config.tool==="comb"));
}
el("dockSymmetry").title="Symétrie (Y)";el("dockSize").title="Taille du pinceau ([ et ])";el("dockHue").title="Couleur auto (I)";el("dockColor").title=el("dockColor").ariaLabel="Couleur du pinceau : fixe ou auto (I)";
function dockPopoverLeft(){
  const dock=el("toolDock").getBoundingClientRect();
  return Math.round(dock.right+18)+"px";
}
for(const menu of [el("symmetryMenu"),el("sizeMenu"),el("colorMenu"),el("layersMenu")]){
  // Popovers open cleanly beside the dock outer edge without overlapping the toolbar.
  const placeDockMenu=()=>{
    const anchor=document.querySelector(`[popovertarget="${menu.id}"]`).getBoundingClientRect();
    const h=menu.offsetHeight||240;
    const top=Math.min(anchor.top,innerHeight-h-8);
    menu.style.left=dockPopoverLeft();menu.style.right="auto";menu.style.top=Math.max(8,top)+"px";menu.style.bottom="auto";
  };
  menu.addEventListener("beforetoggle",e=>{if(e.newState==="open")placeDockMenu();});
  menu.addEventListener("toggle",e=>{if(e.newState==="open")placeDockMenu();});
}
const toolMenu=el("toolMenu");
const toolMeta={
  move:{title:"Déplacer",icon:"move",group:"move"},
  fluid:{title:"Pinceau",icon:"brush",group:"fluid"},
  comb:{title:"Peigne d’ebru",icon:"comb",group:"comb"},
  vortex:{title:"Vortex",icon:"vortex",group:"element"},
  blackhole:{title:"Trou noir",icon:"blackhole",group:"element"},
  jet:{title:"Jet",icon:"jet",group:"element"},
  source:{title:"Source",icon:"source",group:"element"},
  wall:{title:"Peindre un mur",icon:"wall",group:"wall"},
  erase:{title:"Effacer les murs",icon:"eraser",group:"wall"}
};
let toolMenuTarget=null, toolMenuFor="", toolMenuPoint=null;
function placeToolMenu(){
  if(toolMenuPoint){
    // Opened from the canvas: beside the cursor, kept inside the window.
    const w=toolMenu.offsetWidth,h=toolMenu.offsetHeight;
    const left=toolMenuPoint.x+12+w>innerWidth-8?toolMenuPoint.x-12-w:toolMenuPoint.x+12;
    toolMenu.style.left=Math.max(8,left)+"px";toolMenu.style.top=Math.max(8,Math.min(innerHeight-h-8,toolMenuPoint.y-16))+"px";
    return;
  }
  if(!toolMenuTarget)return;
  const r=toolMenuTarget.getBoundingClientRect();
  const top=Math.min(r.top,innerHeight-toolMenu.offsetHeight-8);
  toolMenu.style.left=dockPopoverLeft();toolMenu.style.top=Math.max(8,top)+"px";
}
function openToolMenu(tool,button,point=null){
  const meta=toolMeta[tool];
  if(!meta)return;
  if(config.tool!==tool)refreshColors({tool});
  toolMenuTarget=button;toolMenuFor=tool;toolMenuPoint=point;
  el("toolMenuIcon").setAttribute("href","#i-"+meta.icon);
  el("toolMenuTitle").textContent={vortex:"Prochain vortex",blackhole:"Prochain trou noir",jet:"Prochain jet",source:"Prochaine source"}[tool]??meta.title;
  for(const g of toolMenu.querySelectorAll("[data-tool-group]"))g.hidden=g.dataset.toolGroup!==meta.group;
  if(!toolMenu.matches(":popover-open"))toolMenu.showPopover();
  placeToolMenu();
}
toolMenu.addEventListener("toggle",e=>{if(e.newState==="open")placeToolMenu();else toolMenuFor="";});
for(const b of document.querySelectorAll("#toolDock [data-tool]")){
  let wasActive=false, holdTimer=0, longPressed=false, onCorner=false;
  b.addEventListener("contextmenu",e=>{e.preventDefault();openToolMenu(b.dataset.tool,b);});
  b.addEventListener("pointerdown",e=>{
    if(e.button!==0)return;
    wasActive=config.tool===b.dataset.tool;
    // The small corner mark is a target of its own: it opens the settings at once.
    const r=b.getBoundingClientRect(),corner=e.pointerType==="mouse"?14:20;
    onCorner=e.clientX>r.right-corner&&e.clientY>r.bottom-corner;
    longPressed=false;
    clearTimeout(holdTimer);
    if(e.pointerType!=="mouse"){
      holdTimer=setTimeout(()=>{longPressed=true;openToolMenu(b.dataset.tool,b);},420);
    }
  });
  // Keyboard: Enter on the active tool, →, the menu key or Maj+F10 open its settings.
  b.setAttribute("aria-haspopup","dialog");
  b.addEventListener("keydown",e=>{
    if(e.key==="Enter"||e.key===" ")wasActive=config.tool===b.dataset.tool;
    if(e.key==="ArrowRight"||e.key==="ContextMenu"||(e.key==="F10"&&e.shiftKey)){e.preventDefault();e.stopPropagation();openToolMenu(b.dataset.tool,b);toolMenu.querySelector("input,select,button")?.focus();}
  });
  const cancelHold=()=>clearTimeout(holdTimer);
  b.addEventListener("pointerup",cancelHold);
  b.addEventListener("pointercancel",cancelHold);
  b.addEventListener("pointerleave",cancelHold);
  b.addEventListener("click",()=>{
    if(longPressed){longPressed=false;return;}
    if(onCorner&&!wasActive){onCorner=false;openToolMenu(b.dataset.tool,b);return;}
    if(wasActive){
      if(toolMenu.matches(":popover-open") && toolMenuFor===b.dataset.tool)toolMenu.hidePopover();
      else openToolMenu(b.dataset.tool,b);
    }
  });
}
el("dockClearWalls").onclick=()=>{el("clearWalls").click();if(toolMenu.matches(":popover-open"))toolMenu.hidePopover();};
el("wallTexture").onchange=e=>{refreshColors({obstacleShader:Number(e.target.value)});};
for(const button of document.querySelectorAll("[data-symmetry]"))button.onclick=()=>{refreshColors({symmetry:button.dataset.symmetry});el("symmetryMenu").hidePopover();};
let brushGizmoTimer=0, lastCanvasXY=null;
function showBrushGizmo(atCenter=false){
  const g=el("brushGizmo");
  if(!g)return;
  const box=canvas.getBoundingClientRect();
  const v=viewMap(box);
  const unit=Math.min(box.width/1.6/v.sx,box.height/v.sy);
  const isWall=config.tool==="wall"||config.tool==="erase";
  const rNorm=isWall?Math.max(0.012,((config.radius??4)/100)*0.55):((config.radius??4)/100);
  const diam=Math.max(12,Math.round(rNorm*unit*2));
  const x=!atCenter && lastCanvasXY ? lastCanvasXY[0] : box.width*0.5;
  const y=!atCenter && lastCanvasXY ? lastCanvasXY[1] : box.height*0.5;
  g.style.left=Math.round(x)+"px";g.style.top=Math.round(y)+"px";
  g.style.setProperty("--d",diam+"px");
  el("brushGizmoVal").textContent=String(config.radius??4).replace(".",",")+" %";
  g.hidden=false;
  clearTimeout(brushGizmoTimer);
  brushGizmoTimer=setTimeout(()=>{g.hidden=true;},760);
}
el("dockRadius").oninput=e=>{refreshColors({radius:e.target.valueAsNumber});showBrushGizmo(true);};
el("radius").addEventListener("input",()=>showBrushGizmo(true));
// Picking a fixed colour also leaves auto mode, so the choice shows at once.
el("colorShowView").onclick=()=>{refreshColors({mode:11});el("colorMenu").hidePopover();};
el("dockInkColor").oninput=e=>refreshColors({inkColor:e.target.value,inkCycle:false});
el("dockHue").onclick=()=>refreshColors({inkCycle:config.inkCycle===false});
syncDock();
const scenes=el("scenes");
const navigationKey="sillage.atelier.scene.v1";

function rememberView(){
  try{localStorage.setItem(navigationKey,JSON.stringify({scene:config.scene,look:appearance,experiment:el("experiment").value,baseValues,initial:config.initial,elements:cloneElements(config.elements)}));}catch{}
}
function leaveLook(again=false){
  if(!appearance)return;
  const previous=looks[appearance];
  for(const [key,value] of Object.entries(baseValues)){
    if(key!=="elements" && config[key]===previous[key])config[key]=value;
  }
  // Sources brought by the look leave with it; the ones the user added stay.
  if(Array.isArray(previous.elements)){
    config.elements=[...(baseValues.elements??[]),...(again?[]:config.elements.filter(item=>!item.recipe))].slice(-maxElements);
    selected=null;hovered=null;drawMarks();
  }
  appearance=null;baseValues={};
}
// Opens a popover next to the button that called it: below a button in the top
// half of the window, above one in the bottom half, kept inside the window.
const popoverAnchors=new Map();
function placePopover(menu,anchor=popoverAnchors.get(menu)){
  if(!anchor)return;
  const r=anchor.getBoundingClientRect(),w=menu.offsetWidth||320;
  const center=anchor.dataset.align==="start"?r.left+w/2:r.left+r.width/2;
  menu.style.left=Math.round(Math.max(8,Math.min(innerWidth-w-8,center-w/2)))+"px";menu.style.right="auto";
  // The visible height shrinks when a virtual keyboard opens; keep an 8 px margin on both edges.
  const vh=Math.min(innerHeight,(visualViewport?.height??innerHeight)+(visualViewport?.offsetTop??0));
  let room;
  if(r.top<innerHeight/2){menu.style.top=Math.round(r.bottom+8)+"px";menu.style.bottom="auto";room=vh-r.bottom-16;}
  else{menu.style.bottom=Math.round(innerHeight-r.top+8)+"px";menu.style.top="auto";room=r.top-16;}
  menu.style.maxHeight=Math.max(160,Math.floor(room))+"px";
  if(getComputedStyle(menu).overflowY==="visible")menu.style.overflowY="auto";
}
function placeOpenPopovers(){for(const menu of popoverAnchors.keys())if(menu.matches(":popover-open"))placePopover(menu);}
addEventListener("resize",placeOpenPopovers);addEventListener("orientationchange",placeOpenPopovers);
visualViewport?.addEventListener("resize",placeOpenPopovers);
for(const button of document.querySelectorAll("[popovertarget]")){
  const menu=el(button.getAttribute("popovertarget"));
  if(!menu || menu.classList.contains("dock-menu"))continue;
  button.addEventListener("click",()=>{popoverAnchors.set(menu,button);});
  menu.addEventListener("toggle",e=>{if(e.newState==="open")placePopover(menu);});
}
el("sceneButton").dataset.align="start";
// Keyboard shortcuts open them from their usual button.
popoverAnchors.set(scenes,el("presetButton"));popoverAnchors.set(el("labMenu"),el("labButton"));popoverAnchors.set(el("resetMenu"),el("resetAllButton"));popoverAnchors.set(el("exportMenu"),el("exportButton"));popoverAnchors.set(el("perfMenu"),el("perfButton"));popoverAnchors.set(el("viewMenu"),el("viewButton"));popoverAnchors.set(el("profileMenu"),el("perfProfile"));popoverAnchors.set(el("deviceMenu"),el("deviceButton"));popoverAnchors.set(el("mediaMenu"),el("mediaButton"));
// Physics each scene starts from; a variation applies its own values on top.
function sceneBase(scene){
  const coupledOff={initial:0,swarm:false,rdEnabled:false,physarum:false,mpmEnabled:false,petalsEnabled:false,pourEnabled:false,rigidsEnabled:false,ribbonsEnabled:false,wavesEnabled:false,lightningEnabled:false};
  return scene===3
    ?{tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.005,buoyancy:0,pressureSolver:"multigrid",advectionScheme:"maccormack",...coupledOff}
    :{tunnel:false,obstacle:"none",viscosity:0,curl:6,drag:0.15,decay:0.065,buoyancy:scene===2?37:0,pressureSolver:"jacobi",advectionScheme:"euler",...coupledOff};
}
function placeScenes(){placePopover(scenes);}
// The gallery is a manual popover (it stays open while scenes are tried), so
// Escape is handled here; focus goes back to the button that opened it.
function closeGallery(){
  if(!scenes.matches(":popover-open"))return false;
  const inside=scenes.contains(document.activeElement)||document.activeElement===el("presetButton");
  scenes.hidePopover();
  if(inside)el("presetButton").focus();
  return true;
}
el("closeScenes").onclick=()=>closeGallery();
for(const button of scenes.querySelectorAll("[data-scene]")){
  button.onclick=()=>{
    leaveLook();setExperiment(null);el("looks").value="";el("experiment").value="";
    config.scene=Number(button.dataset.scene);el("sceneTitle").textContent=button.dataset.name;
    for(const choice of scenes.querySelectorAll("[data-scene]"))choice.setAttribute("aria-pressed",String(choice===button));
    syncGallery();
    refreshColors(sceneBase(config.scene));
    rememberView();syncHostState();bridge.haptic("selection");restart();forgetEdits();
  };
}
const lookCards=[];
const lookCategoryByKey=new Map();
const assignedLooks=new Set();
const resolvedCategories=lookCategories.map(cat=>{
  const keys=cat.keys.filter(k=>Object.hasOwn(looks,k));
  for(const k of keys){assignedLooks.add(k);lookCategoryByKey.set(k,cat.id);}
  return {...cat,keys};
});
const extraLooks=Object.keys(looks).filter(k=>!assignedLooks.has(k));
if(extraLooks.length){
  const target=resolvedCategories[0];
  for(const k of extraLooks){target.keys.push(k);lookCategoryByKey.set(k,target.id);}
}
// The four base scenes sit in the same filtered grid, as their own category.
const sceneCount=scenes.querySelectorAll("[data-scene]").length;
const totalLooks=sceneCount+resolvedCategories.reduce((sum,cat)=>sum+cat.keys.length,0);
let activeLookCategory="all";
try{
  const savedCat=localStorage.getItem("sillage.presetCat.v1");
  if(["all","scenes","mine","favorites","recents"].includes(savedCat) || resolvedCategories.some(c=>c.id===savedCat))activeLookCategory=savedCat;
}catch{}
const lookTabsEl=el("lookTabs"), lookGridEl=el("lookGrid"), lookCountEl=el("lookCount");
// "Mes créations": the presets saved on this device, first in the gallery.
const mineSection=document.createElement("section");
mineSection.className="gallery-cat";mineSection.dataset.cat="mine";
mineSection.innerHTML=`<div class="gallery-cat-head"><h4>Mes créations</h4><small>0</small></div><div class="gallery-grid"></div>`;
lookGridEl.prepend(mineSection);
const catSections=[...lookGridEl.querySelectorAll(".gallery-cat")];
for(const cat of resolvedCategories){
  const sec=document.createElement("section");
  sec.className="gallery-cat";sec.dataset.cat=cat.id;
  sec.innerHTML=`<div class="gallery-cat-head"><h4>${cat.label}</h4><small>${cat.keys.length}</small></div>`;
  const grid=document.createElement("div");grid.className="gallery-grid";
  for(const key of cat.keys){
    const item=looks[key];
    const card=document.createElement("button");
    card.dataset.look=key;card.dataset.cat=cat.id;card.setAttribute("aria-pressed","false");
    card.innerHTML=`<img src="presets/${key}.webp" alt="" loading="lazy"><span>${item.name}<small>${item.blurb??""}</small></span>`;
    card.onclick=()=>{el("looks").value=key;el("looks").dispatchEvent(new Event("change"));};
    grid.append(card);lookCards.push(card);
  }
  sec.append(grid);lookGridEl.append(sec);catSections.push(sec);
}
// Favourites and recently opened presets, kept on this device.
const fold=text=>String(text??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const readList=key=>{try{const v=JSON.parse(localStorage.getItem(key));return Array.isArray(v)?v:[];}catch{return [];}};
const writeList=(key,list)=>{try{localStorage.setItem(key,JSON.stringify(list));}catch{}};
const favorites=new Set(readList("sillage.favorites.v1"));
let recents=readList("sillage.recents.v1");
const cardId=card=>card.dataset.look?"look:"+card.dataset.look:"scene:"+card.dataset.scene;
// Every card gets a wrapper holding a favourite star beside it (a button cannot nest a button).
const galleryCards=[...lookGridEl.querySelectorAll("[data-look],[data-scene]")];
for(const card of galleryCards){
  const wrap=document.createElement("div");wrap.className="gallery-card";
  card.replaceWith(wrap);wrap.append(card);
  card.dataset.search=fold(card.textContent);
  const star=document.createElement("button");
  star.type="button";star.className="fav";
  const name=card.querySelector("span")?.firstChild?.textContent?.trim()||card.dataset.name||"";
  const sync=()=>{const on=favorites.has(cardId(card));star.setAttribute("aria-pressed",String(on));star.title=on?"Retirer des favoris":"Ajouter aux favoris";star.setAttribute("aria-label",(on?"Retirer des favoris : ":"Ajouter aux favoris : ")+name);star.textContent=on?"★":"☆";};
  star.onclick=e=>{e.stopPropagation();const id=cardId(card);favorites.has(id)?favorites.delete(id):favorites.add(id);writeList("sillage.favorites.v1",[...favorites]);sync();applyLookCategory(activeLookCategory);};
  sync();wrap.append(star);
}
function renderMine(){
  const list=refreshColors.presets.list();
  const grid=mineSection.querySelector(".gallery-grid");
  grid.replaceChildren();
  list.forEach((preset,index)=>{
    const wrap=document.createElement("div");wrap.className="gallery-card";
    const card=document.createElement("button");card.type="button";card.dataset.preset=String(index);
    const when=preset.saved?new Date(preset.saved).toLocaleDateString("fr-FR",{day:"numeric",month:"short"}):"";
    card.innerHTML=`<img alt="" ${preset.thumb?"":"class=\"no-thumb\""}><span></span>`;
    if(preset.thumb)card.querySelector("img").src=preset.thumb;
    const label=card.querySelector("span");label.textContent=preset.name;
    const small=document.createElement("small");small.textContent=["Ma création",when].filter(Boolean).join(" · ");label.append(small);
    card.dataset.search=fold(preset.name+" ma creation mes creations");
    card.onclick=()=>refreshColors.presets.load(index);
    const del=document.createElement("button");del.type="button";del.className="fav del";del.textContent="×";
    del.title="Supprimer ce préréglage";del.setAttribute("aria-label","Supprimer le préréglage : "+preset.name);
    del.onclick=e=>{e.stopPropagation();if(refreshColors.presets.remove(index))(lookGridEl.querySelector("[data-preset]")??searchInput).focus();};
    wrap.append(card,del);grid.append(wrap);
  });
  mineSection.querySelector(".gallery-cat-head small").textContent=list.length;
}
const searchInput=el("lookSearch");
let searchText="";
try{searchText=sessionStorage.getItem("sillage.presetSearch.v1")??"";}catch{}
searchInput.value=searchText;
const tabDefs=[{id:"all",label:"Toutes",count:totalLooks},{id:"mine",label:"Mes créations"},{id:"favorites",label:"★ Favoris"},{id:"recents",label:"Récents"},{id:"scenes",label:"Scènes",count:sceneCount},...resolvedCategories.map(c=>({id:c.id,label:c.label,count:c.keys.length}))];
const catTabs=[];
function applyLookCategory(catId){
  activeLookCategory=catId;
  try{localStorage.setItem("sillage.presetCat.v1",catId);}catch{}
  for(const tab of catTabs)tab.setAttribute("aria-selected",String(tab.dataset.cat===catId));
  const query=fold(searchText).trim().split(/\s+/).filter(Boolean);
  const recentSet=new Set(recents);
  const mixed=catId==="all"||catId==="favorites"||catId==="recents"||query.length>0;
  let shown=0;
  for(const sec of catSections){
    let visibleInSection=0;
    for(const card of sec.querySelectorAll("[data-look],[data-scene],[data-preset]")){
      const id=cardId(card);
      const ok=(catId==="all"||catId==="favorites"||catId==="recents"||sec.dataset.cat===catId)
        &&(catId!=="favorites"||favorites.has(id))&&(catId!=="recents"||recentSet.has(id))
        &&query.every(word=>card.dataset.search.includes(word));
      card.parentElement.hidden=!ok;
      if(ok)visibleInSection++;
    }
    sec.hidden=!visibleInSection;
    const head=sec.querySelector(".gallery-cat-head");
    if(head)head.hidden=!mixed;
    shown+=visibleInSection;
  }
  const mineCount=refreshColors.presets.list().length;
  for(const tab of catTabs)if(["favorites","recents","mine"].includes(tab.dataset.cat)){
    const n=tab.dataset.cat==="favorites"?favorites.size:tab.dataset.cat==="recents"?recents.length:mineCount;tab.querySelector("small").textContent=n;
  }
  const total=totalLooks+mineCount;
  if(lookCountEl)lookCountEl.textContent=shown===total?`${total}`:`${shown} / ${total}`;
  const empty=el("lookEmpty");
  empty.hidden=shown>0;
  if(!shown)el("lookEmptyText").textContent=catId==="favorites"&&!query.length?"Aucun favori pour l’instant : touchez ☆ sur une vignette.":catId==="recents"&&!query.length?"Aucune scène ouverte récemment.":catId==="mine"&&!query.length?"Aucune création pour l’instant : enregistrez vos réglages sous « Mes préréglages », en bas de la galerie.":"Aucun préréglage ne correspond.";
}
for(const t of tabDefs){
  const tab=document.createElement("button");
  tab.type="button";tab.role="tab";tab.dataset.cat=t.id;tab.setAttribute("aria-selected",String(t.id===activeLookCategory));
  tab.innerHTML=`${t.label}<small>${t.count??0}</small>`;
  tab.onclick=()=>applyLookCategory(t.id);
  lookTabsEl.append(tab);catTabs.push(tab);
}
searchInput.oninput=()=>{searchText=searchInput.value;try{sessionStorage.setItem("sillage.presetSearch.v1",searchText);}catch{}applyLookCategory(activeLookCategory);};
searchInput.onkeydown=e=>{if(e.key!=="Escape")return;e.preventDefault();e.stopPropagation();if(searchInput.value){searchInput.value="";searchInput.oninput();}else closeGallery();};
el("lookClearFilter").onclick=()=>{searchInput.value="";searchText="";try{sessionStorage.removeItem("sillage.presetSearch.v1");}catch{}applyLookCategory("all");searchInput.focus();};
// The gallery reopens where it was left: same filter, same scroll position.
let galleryScroll=0;
scenes.addEventListener("scroll",()=>{galleryScroll=scenes.scrollTop;},{passive:true});
scenes.addEventListener("toggle",e=>{if(e.newState==="open")requestAnimationFrame(()=>{scenes.scrollTop=galleryScroll;});});
renderMine();
applyLookCategory(activeLookCategory);
document.addEventListener("sillage:presets",()=>{renderMine();applyLookCategory(activeLookCategory);});
let lastRecent=null;
function syncGallery(){
  if(!el("timelineDrawer").hidden)syncTimelineUi();
  const look=el("looks").value;
  const activeCat=look?lookCategoryByKey.get(look)||"":(scenes.querySelector('[data-scene][aria-pressed="true"]')?"scenes":"");
  for(const card of lookCards)card.setAttribute("aria-pressed",String(card.dataset.look===look));
  for(const tab of catTabs)tab.classList.toggle("has-active",tab.dataset.cat!=="all" && tab.dataset.cat===activeCat);
  const current=look?"look:"+look:scenes.querySelector('[data-scene][aria-pressed="true"]')?"scene:"+scenes.querySelector('[data-scene][aria-pressed="true"]').dataset.scene:null;
  if(current&&current!==lastRecent){
    lastRecent=current;recents=[current,...recents.filter(id=>id!==current)].slice(0,12);writeList("sillage.recents.v1",recents);
    if(activeLookCategory==="recents"||activeLookCategory==="all")applyLookCategory(activeLookCategory);
  }
}
// Laboratory: an explicit on/off switch, a list of phenomena and a banner on
// the canvas while it runs, with a button to leave.
const labGroups=[
  ["Bases du solveur",["grid","add","diffusion","stability","advection","self","projection","residual","pressure","resolution","curl","heat"]],
  ["Rendu",["palette","bloomStudy","raysStudy","neon"]],
  ["Soufflerie",["karman","airfoil","pressureSolvers","velAdvection","schlierenLic"]],
  ["Physiques couplées",["grayScott"]]
];
let lastLab="karman";
try{lastLab=localStorage.getItem("sillage.lab.v1")||lastLab;}catch{}
for(const [title,keys] of labGroups){
  const group=document.createElement("section");group.className="menu-group";
  group.innerHTML=`<h3>${title}</h3>`;
  for(const key of keys){
    const item=experiments[key];if(!item)continue;
    const button=document.createElement("button");
    button.className="menu-item lab-item";button.dataset.lab=key;button.setAttribute("aria-pressed","false");
    button.innerHTML=`<i class="lab-dot" aria-hidden="true"></i><span>${item.name}<small>${item.a} ↔ ${item.b}</small></span>`;
    button.onclick=()=>{labOn(key);el("labMenu").hidePopover();};
    group.append(button);
  }
  el("labList").append(group);
}
function labKey(){return Object.keys(experiments).find(key=>experiments[key]===experiment)??"";}
function labOn(key=lastLab){
  if(!Object.hasOwn(experiments,key)||experiments[key]?.own)key="karman";
  lastLab=key;try{localStorage.setItem("sillage.lab.v1",key);}catch{}
  el("experiment").value=key;el("experiment").dispatchEvent(new Event("change"));
}
function labOff(){
  if(!experiment)return;
  if(experiment.own && mineReturn){
    // Quitting without adopting keeps the original untouched.
    const back=mineReturn;mineReturn=null;
    setExperiment(null);el("experiment").value="";
    if(back.look){el("looks").value=back.look;el("looks").dispatchEvent(new Event("change"));}
    else scenes.querySelector('[data-scene="'+back.scene+'"]').click();
    refreshColors.restore(back.values);config.elements=back.elements;config.wallStrokes=back.walls;config.wallVersion++;
    drawMarks();forgetEdits();syncMineButtons();
    return;
  }
  scenes.querySelector('[data-scene="'+config.scene+'"]').click();
}
function syncLab(){
  const key=labKey(),on=!!key;
  el("labState").textContent=on?"ON":"OFF";
  el("labButton").classList.toggle("active",on);
  el("labButton").setAttribute("aria-label","Laboratoire comparatif, "+(on?"activé":"désactivé"));
  el("labToggle").checked=on;el("labToggleText").textContent=on?"Activé":"Désactivé";
  for(const item of el("labList").querySelectorAll("[data-lab]"))item.setAttribute("aria-pressed",String(item.dataset.lab===key));
  el("labBanner").hidden=!on;
  if(on)el("labBannerName").textContent=experiments[key].name;
}
// Compare my scene: a lab experiment built from the current composition. Only the chosen
// parameter differs between A and B; "Adopter B" keeps B's value and leaves the lab (Ctrl+Z undoes it).
const mineChoices={
  advectionScheme:{label:"Transport",values:[["euler","Euler"],["rk2","RK2"],["maccormack","MacCormack"]],format:v=>({euler:"Euler",rk2:"RK2",maccormack:"MacCormack"})[v]??v},
  pressureSolver:{label:"Pression",values:[["jacobi","Jacobi"],["sor","SOR"],["multigrid","Multigrille"]],format:v=>({jacobi:"Jacobi",sor:"SOR",multigrid:"Multigrille"})[v]??v},
  viscosity:{label:"Viscosité",values:[[0,"0 (fluide parfait)"],[.0002,"0,0002"],[.0008,"0,0008"],[.002,"0,002 (sirupeux)"]],format:v=>String(v).replace(".",",")},
  curl:{label:"Tourbillons",values:[[0,"0"],[6,"6"],[20,"20"],[45,"45"]],format:v=>String(v)},
  iterations:{label:"Itérations",values:[[8,"8"],[20,"20"],[40,"40"],[80,"80"]],format:v=>String(v)}
};
const currentValue=key=>key==="iterations"?(config.iterations||qualityProfiles[config.quality]?.pressure||20):config[key];
function fillMineValues(){
  const key=el("mineParam").value,choice=mineChoices[key],now=currentValue(key);
  el("mineValue").replaceChildren(...choice.values.map(([v,label])=>{const o=new Option("B : "+label,JSON.stringify(v));return o;}));
  const different=choice.values.find(([v])=>v!==now)??choice.values[0];
  el("mineValue").value=JSON.stringify(different[0]);
}
el("mineParam").onchange=fillMineValues;fillMineValues();
function startMine(key,a,b){
  const choice=mineChoices[key];
  // Swapping or restarting keeps the composition captured when the comparison began.
  const values=experiment?.own?experiments.mine.base:refreshColors.snapshot();
  const base=experiment?.own?experiments.mine.base:{...values,scene:config.scene,elements:config.elements,wallStrokes:config.wallStrokes,wallVersion:config.wallVersion};
  if(!experiment?.own)mineReturn={look:appearance,values,elements:config.elements,walls:config.wallStrokes,scene:config.scene};
  experiments.mine={own:true,name:"Ma scène · "+choice.label,a:"A · "+choice.format(a),b:"B · "+choice.format(b),param:key,valueA:a,valueB:b,base,left:{[key]:a},right:{[key]:b}};
  if(![...el("experiment").options].some(o=>o.value==="mine"))el("experiment").add(new Option("Ma scène","mine"));
  el("experiment").value="mine";el("experiment").dispatchEvent(new Event("change"));
  el("labInfo").textContent=`Seul « ${choice.label} » change : ${choice.format(a)} à gauche, ${choice.format(b)} à droite. Dessinez : le même geste part des deux côtés.`;
  syncMineButtons();
}
let mineReturn=null;
function syncMineButtons(){
  const on=experiment?.own===true;
  el("mineSwap").hidden=el("mineAdopt").hidden=!on;
  el("mineStart").textContent=on?"Relancer":"Comparer";
}
el("mineStart").onclick=()=>{
  const key=el("mineParam").value;
  const baseA=experiment?.own
    ?(experiment.param===key?experiment.valueA:(key==="iterations"?(experiments.mine.base.iterations||qualityProfiles[experiments.mine.base.quality]?.pressure||20):experiments.mine.base[key]))
    :currentValue(key);
  startMine(key,baseA,JSON.parse(el("mineValue").value));
};
el("mineSwap").onclick=()=>{if(experiment?.own)startMine(experiment.param,experiment.valueB,experiment.valueA);};
el("mineAdopt").onclick=()=>{
  if(!experiment?.own||!mineReturn)return;
  const {param,valueB}=experiment,back=mineReturn;mineReturn=null;
  // Leave the lab back onto the original composition, then apply B's value as one undoable edit.
  setExperiment(null);el("experiment").value="";
  if(back.look){el("looks").value=back.look;el("looks").dispatchEvent(new Event("change"));}
  else scenes.querySelector('[data-scene="'+back.scene+'"]').click();
  refreshColors.restore(back.values);config.elements=back.elements;config.wallStrokes=back.walls;config.wallVersion++;
  drawMarks();forgetEdits();
  refreshColors({[param]:valueB});commitEdit(true);
  el("labMenu").hidePopover?.();syncMineButtons();
};
el("labToggle").onchange=e=>{if(e.target.checked)labOn();else labOff();};
el("labQuit").onclick=()=>labOff();
// C5 · Guided pedagogical Lab tracks + CSV measurement export
{
  const list=el("labGuidedList"),note=el("labGuidedNote");
  if(list){
    list.replaceChildren(...LAB_GUIDED_TRACKS.map(track=>{
      const b=document.createElement("button");
      b.type="button";b.className="lab-guided-btn";b.dataset.guided=track.id;
      b.innerHTML=`<b>${track.title}</b><small>${track.variable}</small>`;
      b.onclick=()=>{
        if(track.targetType==="experiment"){
          el("experiment").value=track.targetKey;
          el("experiment").dispatchEvent(new Event("change"));
        }else{
          el("looks").value=track.targetKey;
          el("looks").dispatchEvent(new Event("change"));
        }
        if(note){note.hidden=false;note.textContent=`Prédiction : ${track.prediction} (${track.limit2d})`;}
        el("labInfo").textContent=`${track.title} — ${track.prediction} Limite 2D : ${track.limit2d}`;
        el("labMenu").hidePopover?.();
      };
      return b;
    }));
  }
}
// Both views are read together about five times a second for four seconds; when paused, once.
let measuring=false;
el("labExportCsv").onclick=async()=>{
  if(!solver||measuring||!experiment)return;
  const button=el("labExportCsv"),label=button.lastChild,measured=experiment;
  const rows=[],started=performance.now(),span=paused?0:4000;
  measuring=true;button.disabled=true;
  try{
    do{
      const t=simClock;
      const [a,b]=await Promise.all([solver.inspect({}),secondarySolver?.inspect({})]);
      rows.push({t,aEnergy:a?.meanKE,bEnergy:b?.meanKE,aDiv:a?.rmsDiv,bDiv:b?.rmsDiv});
      const elapsed=performance.now()-started;
      label.textContent=span?`Mesure ${Math.min(100,Math.round(elapsed/span*100))} %`:"Mesure…";
      if(elapsed<span)await new Promise(r=>setTimeout(r,200));
    }while(performance.now()-started<span && experiment===measured);
  }finally{measuring=false;button.disabled=false;label.textContent="CSV";}
  const csv=formatMeasurementsCsv({name:el("labBannerName").textContent||el("sceneTitle").textContent,param:experiment?.param||labKey()||"lab",date:new Date().toISOString()},rows);
  const blob=new Blob([csv],{type:"text/csv;charset=utf-8"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="sillage-mesures.csv";
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000);
};
for(const [id,items] of [["looks",looks],["experiment",experiments]]){
  const select=el(id);
  for(const [key,item] of Object.entries(items))select.add(new Option(item.name,key));
  select.onchange=()=>{
    if(!select.value)return;
    const item=items[select.value];
    el("sceneTitle").textContent=item.name;
    if(id==="looks"){
      el("experiment").value="";setExperiment(null);
      // Asking for the current look again means starting over from its recipe.
      leaveLook(appearance===select.value);
      const {name,scene,blurb,burst:splats,wander,waves:swell,...own}=item;
      const style={...sceneBase(scene),...own};
      if(Array.isArray(own.elements))style.elements=cloneElements(own.elements).map(item=>({...item,recipe:true}));
      baseValues=Object.fromEntries(Object.keys(style).map(key=>[key,config[key]]));
      appearance=select.value;
      // A million foam grains is too much for the economy profile.
      if(["foam","bathbomb"].includes(select.value) && config.quality==="eco")style.particles=262144;
      if(style.swarm && config.quality==="eco")style.swarmCount=131072;
      if(style.physarum && config.quality==="eco")style.physarumCount=131072;
      refreshColors({...style,scene});
      for(const choice of scenes.querySelectorAll("[data-scene]"))choice.setAttribute("aria-pressed","false");
    }else{
      if(!item.own)mineReturn=null;
      leaveLook();el("looks").value="";setExperiment(item);refreshColors({});
    }
    syncGallery();
    rememberView();restart();forgetEdits();
    if(!el("variationsPanel").hidden)renderVariations();
    if(id==="looks" && item.burst && paused)toggle();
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
    for(const choice of scenes.querySelectorAll("[data-scene]"))choice.setAttribute("aria-pressed",String(!look && !lab && choice===button));
    if(Array.isArray(saved.elements))config.elements=cloneElements(saved.elements);
    else if(look && Array.isArray(looks[look].elements))config.elements=cloneElements(looks[look].elements).map(item=>({...item,recipe:true}));
    if(Number.isInteger(saved.initial))config.initial=saved.initial;
    else if(look && Number.isInteger(looks[look].initial))config.initial=looks[look].initial;
    syncGallery();
    el("sceneTitle").textContent=lab?experiments[lab].name:look?looks[look].name:button.dataset.name;
    setExperiment(lab?experiments[lab]:null);refreshColors({});drawMarks();restart();
  }
}catch{}
el("capture").onclick=()=>{pendingCapture=true;dirty=true;};
function composite(target){
  const rect=el("surfaces").getBoundingClientRect();
  const scale=canvas.width/canvas.clientWidth;
  const fullW=Math.round(rect.width*scale),fullH=Math.round(rect.height*scale);
  // A recording keeps the framing and size it started with, even if the window changes.
  target.framing??=exportPrefs.aspect||"full";
  const crop=computeCropRect(fullW,fullH,target.framing);
  if(!target.width){target.width=crop.width;target.height=crop.height;}
  const kx=target.width/crop.width,ky=target.height/crop.height;
  const sx=fullW/rect.width*kx,sy=fullH/rect.height*ky;
  const ctx=target.getContext("2d");
  ctx.clearRect(0,0,target.width,target.height);
  for(const surface of experiment?[canvas,secondary]:[canvas]){
    const r=surface.getBoundingClientRect();
    ctx.drawImage(surface,(r.left-rect.left)*sx-crop.x*kx,(r.top-rect.top)*sy-crop.y*ky,r.width*sx,r.height*sy);
  }
  return target;
}
// A small JPEG of the current image, cropped to the gallery's 16:10 cards.
function thumbnailOf(source){
  const t=document.createElement("canvas");t.width=240;t.height=150;
  const ratio=t.width/t.height,sw=Math.min(source.width,source.height*ratio),sh=sw/ratio;
  t.getContext("2d").drawImage(source,(source.width-sw)/2,(source.height-sh)/2,sw,sh,0,0,t.width,t.height);
  try{return t.toDataURL("image/jpeg",.72);}catch{return null;}
}
refreshColors.thumbnail=()=>new Promise(resolve=>{
  pendingThumb=resolve;dirty=true;
  setTimeout(()=>{if(pendingThumb===resolve){pendingThumb=null;resolve(null);}},800);
});
function newComposite(){const target=document.createElement("canvas");target.width=0;return target;}
el("record").disabled=!window.MediaRecorder || !canvas.captureStream;
// Export preferences, kept per browser.
const exportPrefs={videoQuality:"high",videoFps:"60",loopDuration:"6",aspect:"full"};
try{Object.assign(exportPrefs,JSON.parse(localStorage.getItem("sillage.export.v1"))??{});}catch{}
function syncCropGuide(){
  const guide=el("cropGuide"),frame=el("cropFrame"),lbl=el("cropLabel");
  if(!guide||!frame)return;
  const aspect=exportPrefs.aspect||"full";
  if(aspect==="full"){guide.hidden=true;return;}
  const rect=el("surfaces").getBoundingClientRect();
  const c=computeCropRect(rect.width,rect.height,aspect);
  guide.hidden=false;
  frame.style.left=(rect.left+c.x)+"px";
  frame.style.top=(rect.top+c.y)+"px";
  frame.style.width=c.width+"px";
  frame.style.height=c.height+"px";
  if(lbl)lbl.textContent=`${aspect} · ${Math.round(c.width*(canvas.width/Math.max(1,canvas.clientWidth)))}×${Math.round(c.height*(canvas.width/Math.max(1,canvas.clientWidth)))}`;
}
new ResizeObserver(syncCropGuide).observe(el("surfaces"));
syncCropGuide();
let loopExportController=null;
// While an export steps the simulation itself, the display loop must not draw over its images.
let offline=false;
// Drawing waits for the engines of a freshly chosen scene; the previous one keeps moving meanwhile.
let holdSince=0,lastLive=null,warmed=false;
const sceneReady=()=>experiment?!!secondarySolver&&solver.isReady(comparisonConfig(config,experiment,false))&&secondarySolver.isReady(comparisonConfig(config,experiment,true)):solver.isReady(config);
// A hidden page draws nothing, so an export started there builds what it needs itself and does not wait for the display.
async function sceneSettled(){
  while(!failed&&(!sceneReady()||reset&&!document.hidden)){
    if(document.hidden){
      const compiling=experiment?[solver.prepare(comparisonConfig(config,experiment,false)),secondarySolver?.prepare(comparisonConfig(config,experiment,true))]:[solver.prepare(config)];
      await Promise.all(compiling).catch(error=>failure(error.message));
    }
    await new Promise(resolve=>{const timer=setTimeout(resolve,100);requestAnimationFrame(()=>{clearTimeout(timer);resolve();});});
  }
}
function offlineStep(cfg,dt,render){
  if(experiment){
    solver.frame(comparisonConfig(cfg,experiment,false),dt,false,{render});
    secondarySolver?.frame(comparisonConfig(cfg,experiment,true),dt,false,{render});
  }else solver.frame(cfg,dt,false,{render});
  simClock+=dt;
}
// A WebGPU canvas empties as soon as the browser takes its image: an export waits for the card before
// it draws, never between drawing and reading.
const offlineReady=()=>Promise.all([solver.ready(),experiment&&secondarySolver?.ready()]);
function showRecording(){
  const on=!!recording || !!loopExportController;
  el("recIndicator").hidden=!on;
  el("exportButton").classList.toggle("recording",on);
  el("recordLabel").textContent=recording?"Arrêter l’enregistrement":"Enregistrer une vidéo";
  el("record").querySelector("use").setAttribute("href",recording?"#i-stop":"#i-rec");
}
el("recIndicator").onclick=()=>{
  if(loopExportController){loopExportController.abort();return;}
  el("record").click();
};
el("record").onclick=()=>{
  if(el("exportMenu").matches(":popover-open"))el("exportMenu").hidePopover();
  if(recording){if(recording.recorder.state==="recording")recording.recorder.stop();return;}
  const fps=Number(exportPrefs.videoFps)||60,quality={standard:.55,high:1,max:2}[exportPrefs.videoQuality]??1;
  const target=newComposite();composite(target);
  const stream=target.captureStream(fps);
  try{
    const options=recordingOptions(target.width,target.height,fps,quality);
    const recorder=new MediaRecorder(stream,options.mimeType?{mimeType:options.mimeType,videoBitsPerSecond:options.videoBitsPerSecond}:{videoBitsPerSecond:options.videoBitsPerSecond});
    const chunks=[];
    recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    recorder.onstop=()=>{
      stream.getTracks().forEach(track=>track.stop());
      recording=null;showRecording();syncHostState();
      if(!chunks.length)return;
      const link=document.createElement("a");
      link.href=URL.createObjectURL(new Blob(chunks,{type:recorder.mimeType}));
      link.download="Sillage."+ (recorder.mimeType.includes("mp4")?"mp4":"webm");
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    };
    recorder.start(1000);recording={target,recorder,started:performance.now()};showRecording();syncHostState();dirty=true;
  }catch(error){stream.getTracks().forEach(track=>track.stop());window.alert(error.message);}
};
const exportMenu=el("exportMenu");
exportMenu.addEventListener("toggle",e=>{
  if(e.newState!=="open")return;
  el("exportTransparent").checked=!!config.transparent;
  el("exportCodec").textContent=el("capVideo").textContent&&el("capVideo").textContent!=="—"?"· "+el("capVideo").textContent:"";
  el("exportTakeMenu").disabled=el("takeExport").disabled;
  syncCropGuide();
  loadRecoverySnapshot(sessionId).then(snap=>{
    const btn=el("recoverProject"),lbl=el("recoverLabel");
    if(!btn||!lbl)return;
    btn.disabled=!snap;
    const at=snap&&new Date(snap.savedAt);
    lbl.textContent=snap?`Session précédente · ${snap.name||"sans nom"}`:"Aucune session à récupérer";
    btn.title=snap?`Rouvrir la composition de la session précédente${Number.isFinite(+at)?", enregistrée le "+at.toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):""}`:"La composition de la session précédente apparaîtra ici";
  });
  for(const seg of exportMenu.querySelectorAll("[data-pref]"))
    for(const b of seg.querySelectorAll("button"))b.setAttribute("aria-pressed",String(b.dataset.value===exportPrefs[seg.dataset.pref]));
});
for(const seg of exportMenu.querySelectorAll("[data-pref]")){
  for(const b of seg.querySelectorAll("button"))b.onclick=()=>{
    exportPrefs[seg.dataset.pref]=b.dataset.value;
    try{localStorage.setItem("sillage.export.v1",JSON.stringify(exportPrefs));}catch{}
    for(const other of seg.querySelectorAll("button"))other.setAttribute("aria-pressed",String(other===b));
    if(seg.dataset.pref==="aspect")syncCropGuide();
  };
}
el("exportTransparent").onchange=e=>refreshColors({transparent:e.target.checked});
el("exportTakeMenu").onclick=()=>{exportMenu.hidePopover();el("takeExport").click();};
for(const id of ["capture","copyImage","shareImage","share","openOutput"])el(id).addEventListener("click",()=>{if(exportMenu.matches(":popover-open"))exportMenu.hidePopover();});

// Phase 4.3: Seamless loop export (MP4/WebM & GIF89a)
async function runLoopExport(format){
  if(exportMenu.matches(":popover-open"))exportMenu.hidePopover();
  if(loopExportController || recording || !solver)return;
  const controller=new AbortController();
  loopExportController=controller;
  await sceneSettled();
  const wasPaused=paused;
  paused=true;offline=true;
  el("recTime").textContent="Boucle 0 %";
  el("exportLoopVideo").disabled=true;
  el("exportLoopGif").disabled=true;
  el("record").disabled=true;
  showRecording();
  try{
    const durationSec=Number(exportPrefs.loopDuration)||6;
    const fps=format==="gif"?24:(Number(exportPrefs.videoFps)||30);
    let exportTlClock=0;
    const exportHasTl=timelineApplies();
    // A cropped or side-by-side loop is composed first; otherwise the canvas is read directly.
    const framed=(exportPrefs.aspect||"full")!=="full"||!!experiment;
    const source=framed?composite(newComposite()):canvas;
    const result=await exportSeamlessLoop({
      canvas:source,
      durationSec,
      fps,
      format,
      signal:controller.signal,
      onProgress:(fraction)=>{el("recTime").textContent="Boucle "+Math.round(fraction*100)+" %";},
      stepFrame:async(dt)=>{
        await offlineReady();
        config.singleStep=false;
        config.drawing=!!stirring||wanderActive();
        config.contacts=[];
        // Subdivide offline export frames (24/30 fps) into <= 1/60 s physical steps so MPM integrates exact time.
        const {subN,stepDt}=exportSubstepPlan(dt,1/60);
        for(let s=0;s<subN;s++){
          advanceJets(stepDt);advanceStir(stepDt);advanceWander(stepDt);advanceWaves(stepDt);
          const frameCfg=exportHasTl?{...config,...evaluateTimeline(timeline,exportTlClock)}:config;
          offlineStep(frameCfg,stepDt,s===subN-1);
          exportTlClock+=stepDt;
        }
        if(framed)composite(source);
      }
    });
    const url=URL.createObjectURL(result.blob);
    const link=document.createElement("a");
    link.href=url;link.download="sillage-boucle."+result.ext;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }catch(err){
    if(err?.name!=="AbortError")window.alert("Export de boucle impossible : "+(err?.message||err));
  }finally{
    loopExportController=null;
    el("exportLoopVideo").disabled=false;
    el("exportLoopGif").disabled=false;
    el("record").disabled=!window.MediaRecorder || !canvas.captureStream;
    paused=wasPaused;offline=false;
    previous=0;dirty=true;
    showRecording();
  }
}
el("exportLoopVideo").onclick=()=>runLoopExport("video");
el("exportContactSheet").onclick=async()=>{
  if(exportMenu.matches(":popover-open"))exportMenu.hidePopover();
  if(!solver || loopExportController || recording)return;
  await sceneSettled();
  if(offline)return;
  const wasPaused=paused;
  paused=true;offline=true;
  try{
    // Tiles take the shape of the chosen framing, so nothing is letterboxed.
    const probe=composite(newComposite()),ratio=probe.width/probe.height;
    const area=640*400,tileH=Math.round(Math.sqrt(area/ratio)),tileW=Math.round(tileH*ratio),pad=12,foot=34;
    const sheet=document.createElement("canvas");
    sheet.width=tileW*2+pad*3;sheet.height=tileH*2+pad*3+foot;
    const ctx=sheet.getContext("2d");
    ctx.fillStyle="#0b0d12";ctx.fillRect(0,0,sheet.width,sheet.height);
    const stepCount=36; // 0.6 s at 60 Hz between tiles
    const from=timelineTime,animated=timelineApplies();
    const sheetConfig=t=>animated?{...config,...evaluateTimeline(timeline,from+t)}:config;
    for(let idx=0;idx<4;idx++){
      await offlineReady();
      if(idx>0){
        for(let s=0;s<stepCount;s++){
          advanceJets(1/60);advanceStir(1/60);advanceWander(1/60);advanceWaves(1/60);
          offlineStep(sheetConfig(idx*.6-.6+(s+1)/60),1/60,s===stepCount-1);
        }
      }else offlineStep(sheetConfig(0),0,true);
      const frame=composite(newComposite());
      const col=idx%2,row=Math.floor(idx/2);
      const x=pad+col*(tileW+pad),y=pad+row*(tileH+pad);
      const scale=Math.min(tileW/Math.max(1,frame.width),tileH/Math.max(1,frame.height));
      const dw=Math.round(frame.width*scale),dh=Math.round(frame.height*scale);
      ctx.fillStyle="#000";ctx.fillRect(x,y,tileW,tileH);
      ctx.drawImage(frame,x+Math.floor((tileW-dw)/2),y+Math.floor((tileH-dh)/2),dw,dh);
      ctx.fillStyle="rgba(0,0,0,.62)";ctx.fillRect(x+8,y+8,74,20);
      ctx.fillStyle="#fff";ctx.font="600 12px ui-monospace,monospace";
      ctx.fillText(`+${(idx*0.6).toFixed(1).replace(".",",")} s`,x+14,y+22);
    }
    ctx.fillStyle="rgba(255,255,255,.78)";ctx.font="600 13px system-ui,sans-serif";
    ctx.fillText(`Sillage · ${el("sceneTitle").textContent||"Composition"} · ${(exportPrefs.aspect||"full")==="full"?"Toile":exportPrefs.aspect}`,pad,sheet.height-12);
    const blob=await new Promise(r=>sheet.toBlob(r,"image/png"));
    if(blob){
      const url=URL.createObjectURL(blob);
      const a=document.createElement("a");a.href=url;a.download="sillage-planche.png";
      document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
    }
  }finally{
    paused=wasPaused;offline=false;previous=0;dirty=true;
  }
};
el("exportLoopGif").onclick=()=>runLoopExport("gif");

// Phase 4.2: Detached fullscreen output (Dual-Screen / Projector / OBS)
function broadcastOutputState(forceReset=false){
  if(!outputChannel || outputSubscribers<=0)return;
  try{
    const snap={...refreshColors.snapshot(),scene:config.scene,elements:config.elements,wallStrokes:config.wallStrokes,wallVersion:config.wallVersion};
    outputChannel.postMessage({type:"state",config:snap,scene:config.scene,paused,reset:!!forceReset});
  }catch{}
}
function broadcastOutputGesture(overrides){
  if(!outputChannel || outputSubscribers<=0)return;
  try{
    outputChannel.postMessage({
      type:"gesture",drawing:!!config.drawing,brush:[...config.brush],brushStart:[...(config.brushStart??config.brush.slice(0,2))],
      contacts:config.contacts??[],elements:config.elements,pressure:config.pressure??1,tilt:config.tilt??[0,0],
      eraser:!!config.eraser,barrel:!!config.barrel,tool:config.tool,symmetry:config.symmetry,
      modulation:overrides||null
    });
  }catch{}
}
if(outputChannel){
  outputChannel.addEventListener("message",event=>{
    const msg=event.data;
    if(!msg || typeof msg!=="object")return;
    if(msg.type==="ready"){
      if(msg.mode==="stream"){
        if(canvas.captureStream && !window.__sillageOutputStream)window.__sillageOutputStream=canvas.captureStream(60);
        outputChannel.postMessage({type:"stream-ready"});
      }else if(msg.mode==="sync"){
        outputSubscribers++;
        broadcastOutputState(true);
      }
    }else if(msg.type==="closed" && msg.mode==="sync"){
      outputSubscribers=Math.max(0,outputSubscribers-1);
    }
  });
}
el("openOutput").onclick=()=>{
  if(canvas.captureStream){
    try{window.__sillageOutputStream=canvas.captureStream(60);}catch{}
  }
  window.open("/output","sillage-output","popup,width=1280,height=800");
  try{outputChannel?.postMessage({type:"stream-ready"});}catch{}
};
el("copyObsUrl").onclick=async()=>{
  const obsUrl=new URL("/output?mode=sync",location.href).href;
  try{
    await navigator.clipboard.writeText(obsUrl);
    flashLabel(el("copyObsUrl"),"Lien OBS copié");
  }catch{
    window.prompt("Copier le lien OBS",obsUrl);
  }
};
// Shows a short confirmation in a menu item's label, then restores it.
function flashLabel(button,text){
  const label=button.querySelector("span");
  if(!label)return;
  clearTimeout(button.flashTimer);
  button.dataset.label??=label.textContent;
  label.textContent=text;
  button.flashTimer=setTimeout(()=>{label.textContent=button.dataset.label;},1800);
}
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
  const place={sunX:fraction((e.clientX-box.left)/box.width),sunY:fraction((e.clientY-box.top)/box.height)};
  const smokeLight=sunArmed==="smoke"||(!sunArmed&&config.mode===4&&!config.raysEnabled&&!config.swarm);
  refreshColors(smokeLight?place:{...place,raysEnabled:true});
}
function cancelSun(){sunArmed=false;sunPointer=null;document.body.classList.remove("placing-sun");}
function armSun(kind){sunArmed=kind;showSettings(false);document.body.classList.add("placing-sun");canvas.focus();}
el("placeSun").onclick=()=>armSun("rays");
el("placeSmokeLight").onclick=()=>armSun("smoke");
// The light handle shows wherever a light is in use: rays, the swarm, or the lit smoke view.
const lightInUse=()=>config.raysEnabled||config.swarm||(config.mode===4&&((config.smokeShadow??1)>0||(config.smokeBillows??.6)>0));
function position(e){
  const box=e.currentTarget.getBoundingClientRect(),v=viewMap(box);
  const clip=x=>Math.max(0,Math.min(1,x));
  return [((clip((e.clientX-box.left)/box.width)-.5)*v.sx)+.5,
          ((clip((e.clientY-box.top)/box.height)-.5)*v.sy)+.5+v.shift];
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
  showBrushGizmo(false);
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
let orbitPointer=null, orbitStart=null, camParTarget=[0,0], camParCurr=[0,0];
el("volumeResetTilt").onclick=()=>refreshColors({volumeTiltX:0,volumeTiltY:0});
window.addEventListener("pointermove",e=>{
  if(!config.volume25d || !config.volumeParallax){camParTarget=[0,0];return;}
  const nx=Math.max(-1,Math.min(1,(e.clientX/Math.max(1,innerWidth))*2-1));
  const ny=Math.max(-1,Math.min(1,(e.clientY/Math.max(1,innerHeight))*2-1));
  camParTarget=[nx*11,ny*9];
},{passive:true});
function stampWall(start,end,eraser=false){
  const mode=config.tool==="erase"||eraser?-1:1;
  const radius=Math.max(0.012,(config.radius/100)*0.55);
  config.wallStrokes.push({start,end,radius,mode});
  dirty=true;
}
el("clearWalls").onclick=()=>{config.wallStrokes=[];config.wallVersion++;dirty=true;};
function showGrabHand(clientX,clientY,active=true){
  const hand=el("grabHand");
  if(!hand)return;
  const box=canvas.getBoundingClientRect();
  hand.style.left=Math.round(clientX-box.left)+"px";
  hand.style.top=Math.round(clientY-box.top)+"px";
  hand.classList.toggle("active",active);
  hand.hidden=false;
}
function hideGrabHand(){
  const hand=el("grabHand");
  if(hand)hand.hidden=true;
  document.body.classList.remove("mpm-grabbing","grabbing-element");
}
canvas.onpointerdown=e=>{
  const box=canvas.getBoundingClientRect();
  lastCanvasXY=[e.clientX-box.left,e.clientY-box.top];
  if(e.altKey && config.volume25d && e.button===0){
    orbitPointer=e.pointerId;
    orbitStart={x:e.clientX,y:e.clientY,tx:config.volumeTiltX??0,ty:config.volumeTiltY??0};
    e.currentTarget.setPointerCapture(e.pointerId);
    return;
  }
  if(sunArmed && e.button===0 && sunPointer===null){sunPointer=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);moveSun(e);return;}
  const penEraser=e.pointerType==="pen"&&e.button===5;
  if(sunArmed||(e.button!==0&&!penEraser))return;
  if(config.tool==="move"){if(e.currentTarget===canvas){beginMove(e);if(dragging){document.body.classList.add("grabbing-element");showGrabHand(e.clientX,e.clientY,true);}}return;}
  if(e.currentTarget===canvas && !penEraser){
    const hit=hitTest(e.clientX,e.clientY,true);
    if(hit){beginMove(e,hit);if(dragging){document.body.classList.add("grabbing-element");showGrabHand(e.clientX,e.clientY,true);}return;}
    if(selected){selected=null;drawMarks();}
  }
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
  if(!experiment && config.mpmEnabled){
    document.body.classList.add("mpm-grabbing");
    showGrabHand(e.clientX,e.clientY,true);
  }
  lastPoint=position(e);config.brushStart=lastPoint;Object.assign(config,pen(e));input(lastPoint,performance.now());
};
canvas.onpointermove=e=>{
  const box=canvas.getBoundingClientRect();
  lastCanvasXY=[e.clientX-box.left,e.clientY-box.top];
  if(e.pointerId===orbitPointer && orbitStart){
    const tx=Math.round(Math.max(-25,Math.min(25,orbitStart.tx+(e.clientX-orbitStart.x)*0.12)));
    const ty=Math.round(Math.max(-25,Math.min(25,orbitStart.ty+(e.clientY-orbitStart.y)*0.12)));
    refreshColors({volumeTiltX:tx,volumeTiltY:ty});
    return;
  }
  if(e.pointerId===sunPointer){moveSun(e);return;}
  if(dragging && e.pointerId===dragging.id){updateMove(e);showGrabHand(e.clientX,e.clientY,true);return;}
  if(config.tool==="move"){if(e.currentTarget===canvas)hoverMove(e);return;}
  if(e.currentTarget===canvas && e.buttons===0 && activePointer===null && !placing && wallPointer===null)hoverMove(e,true);
  if(e.pointerId===wallPointer){const next=position(e);stampWall(wallLast,next,wallEraser);wallLast=next;return;}
  if(placing && e.pointerId===placing.id){placing.end=position(e);drawMarks();return;}
  if(paused)return;
  if(e.pointerId===activePointer){
    if(!experiment && config.mpmEnabled)showGrabHand(e.clientX,e.clientY,true);
    Object.assign(config,pen(e));input(position(e),performance.now());return;
  }
  const touch=touches.get(e.pointerId);if(!touch)return;
  const end=position(e),now=performance.now(),dt=Math.max(.008,(now-touch.at)/1000);
  touch.force=end.map((p,i)=>Math.max(-200,Math.min(200,(p-touch.end[i])*[320,200][i]/dt)));
  touch.end=end;touch.at=now;Object.assign(touch,pen(e));
};
canvas.onlostpointercapture=canvas.onpointercancel=canvas.onpointerup=e=>{
  if(e.pointerId===orbitPointer){orbitPointer=null;orbitStart=null;return;}
  if(e.pointerId===sunPointer){cancelSun();return;}
  if(dragging && e.pointerId===dragging.id){endMove();hideGrabHand();return;}
  if(e.pointerId===wallPointer){wallPointer=null;wallLast=null;return;}
  if(placing && e.pointerId===placing.id){if(e.type==="pointercancel")placing=null;else commitElement();drawMarks();return;}
  if(e.pointerId===activePointer){activePointer=null;hideGrabHand();}
  const touch=touches.get(e.pointerId);
  if(touch){touch.released=true;if(paused)touches.delete(e.pointerId);}
};
canvas.onkeydown=e=>{
  const dir={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key];
  if(dir && selected && (config.tool==="move"||selected.type==="element")){e.preventDefault();e.stopPropagation();nudge(dir,e.shiftKey?.02:.004);return;}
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
// direction (jet, source), their size and spin (vortex, black hole). Each one
// shows its tool icon on the canvas; the move tool (V) picks them up, as it
// picks up the wind-tunnel model and the sun.
const elementTools=["vortex","blackhole","jet","source"];
const elementLabels={vortex:"Vortex",blackhole:"Trou noir",jet:"Jet",source:"Source"};
const modelLabels={cylinder:"Cylindre",airfoil:"Aile NACA 2415",text:"Texte"};
const marks=el("elementMarks");
function modelName(){return obstacleShapes[config.obstacle]?.label??modelLabels[config.obstacle]??"Maquette";}
// Screen to domain: the canvas covers the window, and the wind tunnel anchors
// the floor at the bottom (the same mapping as viewUv in fluid.wgsl).
function viewMap(box){
  const aspect=box.width/Math.max(1,box.height);
  if(!experiment && config.swarm){
    return {sx:aspect>1.6?aspect/1.6:1,sy:aspect<1.6?1.6/aspect:1,shift:0};
  }
  const sx=Math.min(1,aspect/1.6),sy=Math.min(1,1.6/aspect);
  const tunnel=experiment?!!comparisonConfig(config,experiment,false).tunnel:!!config.tunnel;
  const anchorFloor=tunnel||(!experiment && !!config.mpmEnabled);
  return {sx,sy,shift:anchorFloor?(1-sy)/2:0};
}
function canvasBox(){
  const box=canvas.getBoundingClientRect();
  return {box,unit:box.height/Math.min(1,1.6/(box.width/box.height))};
}
function screenOf(p){
  const box=canvas.getBoundingClientRect(),v=viewMap(box);
  return [((p[0]-.5)/v.sx+.5)*box.width,((p[1]-.5-v.shift)/v.sy+.5)*box.height];
}
// Pointer to simulation coordinates, not clamped, so a drag can reach the edges.
function uvOf(x,y){
  const box=canvas.getBoundingClientRect(),v=viewMap(box);
  return [((x-box.left)/box.width-.5)*v.sx+.5,((y-box.top)/box.height-.5)*v.sy+.5+v.shift];
}
const brushUnit=()=>Math.max(.01,(config.radius??4)/100);
function ringOf(item){return item.radius*brushUnit()*canvasBox().unit;}
function handleOf(item){
  const [x,y]=screenOf(item.pos),r=Math.max(22,ringOf(item));
  return [x+item.axis[0]*r,y+item.axis[1]*r];
}
function modelActive(){return !!config.tunnel && (config.obstacle??"none")!=="none";}
function modelRect(){
  if(!modelActive())return null;
  const {box}=obstaclePlacement(config),a=screenOf([box.x0,box.y0]),b=screenOf([box.x1,box.y1]);
  return {left:a[0],top:a[1],right:b[0],bottom:b[1]};
}
// With the move tool, everything can be picked up; with the other tools
// (strict), only an element's icon or the handle of the selected one.
function hitTest(x,y,strict=false){
  const {box}=canvasBox(),lx=x-box.left,ly=y-box.top,near=(p,r)=>Math.hypot(lx-p[0],ly-p[1])<=r;
  if(selected?.type==="element"){
    const item=config.elements[selected.index];
    if(item && !item.locked && near(handleOf(item),12))return {type:"element",index:selected.index,part:"handle"};
  }
  if(strict){
    // With a drawing tool, an element can be grabbed anywhere in the inner part of
    // its ring, so a slightly off-centre grab moves it instead of painting.
    for(let i=config.elements.length-1;i>=0;i--){
      const item=config.elements[i];
      if(item.locked)continue;
      if(near(screenOf(item.pos),Math.max(20,Math.min(34,ringOf(item)*.6))))return {type:"element",index:i,part:"center"};
    }
    return null;
  }
  const rect=modelRect();
  if(rect && selected?.type==="model" && near([rect.right,rect.top],12))return {type:"model",part:"handle"};
  if(lightInUse() && near([(config.sunX??.5)*box.width,(config.sunY??.27)*box.height],18))return {type:"sun",part:"center"};
  for(let i=config.elements.length-1;i>=0;i--){
    const item=config.elements[i];
    if(item.locked)continue;
    if(near(screenOf(item.pos),Math.max(16,Math.min(40,ringOf(item)))))return {type:"element",index:i,part:"center"};
  }
  if(rect && lx>=rect.left-6 && lx<=rect.right+6 && ly>=rect.top-6 && ly<=rect.bottom+6)return {type:"model",part:"center"};
  return null;
}
function beginMove(e,hit=hitTest(e.clientX,e.clientY)){
  selected=hit?{type:hit.type,index:hit.index}:null;
  if(hit){
    const uv=uvOf(e.clientX,e.clientY);
    const origin=hit.type==="element"?config.elements[hit.index].pos:hit.type==="model"?(p=>[p.cx,p.cy])(obstaclePlacement(config)):uv;
    dragging={id:e.pointerId,...hit,offset:[origin[0]-uv[0],origin[1]-uv[1]],moved:false};
    canvas.setPointerCapture(e.pointerId);
    if(hit.type==="sun")moveSun(e);
  }
  drawMarks();
}
function updateMove(e){
  const uv=uvOf(e.clientX,e.clientY),clip=v=>Math.max(.01,Math.min(.99,v));
  dragging.moved=true;
  if(dragging.type==="sun"){moveSun(e);drawMarks();return;}
  if(dragging.type==="element"){
    const i=dragging.index,item=config.elements[i];
    if(!item)return;
    let next;
    if(dragging.part==="handle"){
      const {box,unit}=canvasBox(),[x,y]=screenOf(item.pos);
      const dx=e.clientX-box.left-x,dy=e.clientY-box.top-y,d=Math.hypot(dx,dy);
      next={...item,radius:Math.max(1.2,Math.min(7,d/(brushUnit()*unit))),axis:d>4?[dx/d,dy/d]:item.axis};
    }else next={...item,pos:[clip(uv[0]+dragging.offset[0]),clip(uv[1]+dragging.offset[1])]};
    config.elements=config.elements.map((x,k)=>k===i?next:x);
  }else if(dragging.type==="model"){
    const place=obstaclePlacement(config);
    if(dragging.part==="handle"){
      // The top-right corner: grounded models grow from the floor, the others from their centre.
      const grounded=!Number.isFinite(config.obstacleY) && place.shape?.ground;
      const size=grounded?place.box.y1-uv[1]:2*(place.cy-uv[1]);
      config.obstacleSize=Math.max(.06,Math.min(.45,Math.round(size*400)/400));
    }else{
      const y=clip(uv[1]+dragging.offset[1]);
      config.obstacleX=clip(uv[0]+dragging.offset[0]);
      // Ground models snap back onto the floor.
      config.obstacleY=place.shape?.ground && y+place.size/2>.965?null:y;
    }
  }
  dirty=true;drawMarks();
}
function endMove(){
  const done=dragging;dragging=null;
  if(done?.type==="model" && done.moved)refreshColors({obstacleX:config.obstacleX,obstacleY:config.obstacleY,obstacleSize:config.obstacleSize});
  drawMarks();
}
function hoverMove(e,strict=false){
  const hit=hitTest(e.clientX,e.clientY,strict);
  const key=hit?hit.type+":"+(hit.index??"")+":"+hit.part:"";
  if(key===hoverKey)return;
  hoverKey=key;hovered=hit;
  canvas.style.cursor=!hit?"":hit.part==="handle"?(hit.type==="model"?"nesw-resize":"crosshair"):"move";
  drawMarks();
}
function nudge(dir,step){
  if(selected.type==="element"){
    const i=selected.index,item=config.elements[i];
    if(!item||item.locked)return;
    const pos=item.pos.map((v,k)=>Math.max(.01,Math.min(.99,v+dir[k]*step*(k===0?1/1.6:1))));
    config.elements=config.elements.map((x,k)=>k===i?{...x,pos}:x);dirty=true;
  }else if(selected.type==="model"){
    const place=obstaclePlacement(config);
    refreshColors({obstacleX:Math.max(.01,Math.min(.99,place.cx+dir[0]*step/1.6)),obstacleY:Math.max(.01,Math.min(.99,place.cy+dir[1]*step))});
  }else if(selected.type==="sun"){
    refreshColors({sunX:Math.max(0,Math.min(1,(config.sunX??.5)+dir[0]*step)),sunY:Math.max(0,Math.min(1,(config.sunY??.27)+dir[1]*step))});
  }
  drawMarks();
}
function removeElement(){
  if(selected?.type==="element" && config.elements[selected.index]){
    config.elements=config.elements.filter((_,k)=>k!==selected.index);selected=null;
  }else config.elements=config.elements.slice(0,-1);
  dirty=true;drawMarks();
}
// Double-click with the move tool reverses a vortex or a black hole.
canvas.addEventListener("dblclick",e=>{
  const hit=hitTest(e.clientX,e.clientY,config.tool!=="move");
  if(hit?.type!=="element")return;
  const i=hit.index;
  config.elements=config.elements.map((x,k)=>k===i?{...x,spin:-(x.spin??1)}:x);dirty=true;drawMarks();
});
canvas.addEventListener("contextmenu",e=>{
  const hit=hitTest(e.clientX,e.clientY,config.tool!=="move");
  e.preventDefault();
  if(hit?.type==="element"){selected={type:"element",index:hit.index};drawMarks();return;}
  // Right click in empty space opens the current tool's settings at the cursor, as in Photoshop.
  if(e.pointerType==="touch"||e.pointerType==="pen")return;
  openToolMenu(config.tool,document.querySelector(`#toolDock [data-tool="${config.tool}"]`),{x:e.clientX,y:e.clientY});
});
function draftElement(){
  const {pos,end}=placing,kind=config.tool;
  const dx=(end[0]-pos[0])*1.6,dy=end[1]-pos[1],dist=Math.hypot(dx,dy);
  const brush=brushUnit();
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
  editHint=true;
  syncDock();
  const moving=config.tool==="move";
  if(!moving){
    if(hovered && hovered.type!=="element"){hovered=null;hoverKey="";canvas.style.cursor="";}
    if(selected && selected.type!=="element")selected=null;
  }
  const {box,unit}=canvasBox(),brush=brushUnit();
  // Marks are rebuilt on every hover change; a shared clock keeps the spin
  // animation where it was instead of restarting it from zero.
  const spinPhase=`-${(performance.now()/1000%6).toFixed(3)}s`;
  const items=config.elements.map((item,index)=>({...item,index}));
  if(placing)items.push({...draftElement(),draft:true,index:-1});
  const nodes=items.map(item=>{
    const mark=document.createElement("i"),[x,y]=screenOf(item.pos);
    const isSelected=selected?.type==="element"&&selected.index===item.index;
    const isHovered=hovered?.type==="element"&&hovered.index===item.index;
    mark.className="el-mark kind-"+item.kind+(item.draft?" draft":"")+(isSelected?" selected":"")+(isHovered?" hover":"")+((item.spin??1)<0?" reverse":"");
    mark.style.cssText=`left:${x}px;top:${y}px;--r:${item.radius*brush*unit}px;--angle:${Math.atan2(item.axis[1],item.axis[0])}rad;--tint:rgb(${item.tint.map(c=>Math.round(c*255)).join(",")});--spin-phase:${spinPhase}`;
    let html=(config.overlayInfluence?'<span class="el-influence"></span>':'')+'<span class="el-ring"></span>';
    if(item.kind==="vortex"||item.kind==="blackhole")html+='<svg class="el-spin" viewBox="-8 -8 116 116" aria-hidden="true"><path d="M54 3 A47 47 0 0 1 97 48 M91.5 41 L97 50 L102 41 M46 97 A47 47 0 0 1 3 52 M-2 59 L3 50 L8.5 59"/></svg>';
    // A jet is a narrow, fast beam; a source is a wide, gentle bloom that pulses outward.
    if(item.kind==="jet")html+='<span class="el-jet"></span>';
    if(item.kind==="source")html+='<span class="el-source"></span><span class="el-arrow"></span>';
    html+=`<span class="el-badge"><svg class="icon"><use href="#i-${item.kind}"/></svg></span>`;
    const spinGlyph=(item.kind==="vortex"||item.kind==="blackhole")?((item.spin??1)<0?" ↺":" ↻"):"";
    if(isSelected||isHovered||item.draft)html+=`<span class="el-label">${elementLabels[item.kind]}${spinGlyph}</span>`;
    if(isSelected)html+='<span class="el-handle"></span>';
    mark.innerHTML=html;
    return mark;
  });
  const rect=moving||selected?.type==="model"?modelRect():null;
  if(rect){
    const frame=document.createElement("div");
    frame.className="model-box"+(selected?.type==="model"?" selected":"")+(hovered?.type==="model"?" hover":"");
    frame.style.cssText=`left:${rect.left}px;top:${rect.top}px;width:${rect.right-rect.left}px;height:${rect.bottom-rect.top}px`;
    frame.innerHTML=`<span class="el-label"><img class="model-mini" src="${modelPreview(config.obstacle,48,24)}" alt="">${modelName()}</span><span class="model-handle"></span>`;
    nodes.push(frame);
  }
  if(moving && lightInUse()){
    const sun=document.createElement("div");
    sun.className="sun-mark"+(selected?.type==="sun"?" selected":"")+(hovered?.type==="sun"?" hover":"");
    sun.style.cssText=`left:${(config.sunX??.5)*box.width}px;top:${(config.sunY??.27)*box.height}px`;
    sun.innerHTML='<svg class="icon"><use href="#i-sun"/></svg>';
    nodes.push(sun);
  }
  marks.replaceChildren(...nodes);
  syncElementMenu();syncElementSummary();
}
// Context menu of the selected element: size, strength, direction, colour,
// reverse, duplicate, delete. It follows the element on the canvas.
const elementMenu=el("elementMenu");
let menuAnchor="";
const toHex=tint=>"#"+tint.map(c=>Math.round(Math.max(0,Math.min(1,c))*255).toString(16).padStart(2,"0")).join("");
function selectedElement(){return selected?.type==="element"?config.elements[selected.index]??null:null;}
function updateElement(patch){
  const i=selected.index;
  config.elements=config.elements.map((x,k)=>k===i?{...x,...patch}:x);dirty=true;drawMarks();
}
function syncElementMenu(){
  const item=selectedElement();
  if(!item||dragging?.moved||placing||document.body.classList.contains("zen")){elementMenu.hidden=true;menuAnchor="";return;}
  const kind=item.kind,angle=Math.round(Math.atan2(item.axis[1],item.axis[0])*180/Math.PI);
  // "Ce vortex" edits the one on the canvas; the dock's menu sets up the next one.
  el("emIcon").setAttribute("href","#i-"+kind);el("emTitle").textContent=item.name||{vortex:"Ce vortex",blackhole:"Ce trou noir",jet:"Ce jet",source:"Cette source"}[kind];
  elementMenu.style.setProperty("--tint",`rgb(${item.tint.map(c=>Math.round(c*255)).join(",")})`);
  el("emRadius").value=item.radius;el("emRadiusOut").textContent=item.radius.toFixed(1);
  el("emStrength").value=item.strength??1;el("emStrengthOut").textContent="×"+(item.strength??1).toFixed(2);
  el("emAngleRow").hidden=kind!=="jet"&&kind!=="source";
  el("emAngle").value=angle;el("emAngleOut").textContent=angle+"°";
  el("emColorRow").hidden=kind==="blackhole";el("emColor").value=toHex(item.tint);
  el("emAutoColor").setAttribute("aria-pressed",String(!!item.autoTint));el("emColorRow").classList.toggle("auto",!!item.autoTint);
  const hueSpeed=item.hueSpeed??config.hueSpeed??1;
  el("emHueRow").hidden=kind==="blackhole"||!item.autoTint;el("emHueSpeed").value=hueSpeed;el("emHueSpeedOut").textContent="×"+hueSpeed.toFixed(1).replace(".",",");
  el("emFlip").hidden=kind!=="vortex"&&kind!=="blackhole";
  for(const id of ["emRadius","emStrength","emAngle","emHueSpeed"])paintRange(el(id));
  // The menu is placed when it opens and when its element moves, never while
  // the size, strength or direction change: the ring may grow under it.
  const {box}=canvasBox(),[x,y]=screenOf(item.pos);
  const anchor=[selected.index,Math.round(x),Math.round(y),Math.round(box.width),Math.round(box.height)].join(":");
  const wasHidden=elementMenu.hidden;elementMenu.hidden=false;
  if(!wasHidden && anchor===menuAnchor)return;
  menuAnchor=anchor;
  const r=Math.max(22,ringOf(item));
  const w=elementMenu.offsetWidth,h=elementMenu.offsetHeight;
  let left=box.left+x+r+16;
  if(left+w>innerWidth-8)left=box.left+x-r-16-w;
  elementMenu.style.left=Math.round(Math.max(8,left))+"px";
  elementMenu.style.top=Math.round(Math.max(8,Math.min(innerHeight-h-8,box.top+y-h/2)))+"px";
}
el("emRadius").oninput=e=>updateElement({radius:Number(e.target.value)});
el("emStrength").oninput=e=>updateElement({strength:Number(e.target.value)});
el("emHueSpeed").oninput=e=>updateElement({hueSpeed:Number(e.target.value)});
el("emAngle").oninput=e=>{const a=Number(e.target.value)*Math.PI/180;updateElement({axis:[Math.cos(a),Math.sin(a)]});};
// Choosing a colour fixes it; the auto button lets the element walk the hue circle.
el("emColor").oninput=e=>updateElement({tint:hexToRgb(e.target.value),autoTint:false});
el("emAutoColor").onclick=()=>{updateElement({autoTint:!selectedElement()?.autoTint});syncElementMenu();};
el("emFlip").onclick=()=>updateElement({spin:-(selectedElement().spin??1)});
el("emDuplicate").onclick=()=>{
  const item=selectedElement();if(!item)return;
  const copy={...item,recipe:undefined,pos:[Math.min(.97,item.pos[0]+.05),Math.min(.97,item.pos[1]+.05)]};
  config.elements=[...config.elements,copy].slice(-maxElements);
  selected={type:"element",index:config.elements.length-1};dirty=true;drawMarks();
};
el("emDelete").onclick=()=>removeElement();
el("emClose").onclick=()=>{selected=null;drawMarks();};
for(const input of elementMenu.querySelectorAll("input"))input.addEventListener("change",()=>canvas.focus({preventScroll:true}));
el("undoElement").onclick=()=>{selected=null;removeElement();};
function syncElementSummary(){
  const list=el("layersList"),count=config.elements.length;
  el("dockLayersBadge").textContent=count?String(count):"";
  el("dockLayers").setAttribute("aria-pressed",String(count>0));
  el("layersCount").textContent=String(count);
  el("undoElement").disabled=el("clearElements").disabled=!count;
  if(!count){
    list.innerHTML='<p class="layers-empty">Aucun élément posé.<br>Utilisez Vortex, Trou noir, Jet ou Source.</p>';
    return;
  }
  const rows=config.elements.map((item,i)=>{
    const row=document.createElement("div");
    const isSel=selected?.type==="element"&&selected.index===i;
    const isHover=hovered?.type==="element"&&hovered.index===i;
    row.className="layer-row"+(isSel?" selected":"")+(isHover?" hover":"");
    // Pointing at a layer lights its mark on the canvas (and the canvas lights the row).
    // The mark's class is toggled directly: redrawing would rebuild the row under the pointer.
    const markOf=()=>el("elementMarks").querySelectorAll(".el-mark:not(.draft)")[i];
    row.onpointerenter=()=>markOf()?.classList.add("hover");
    row.onpointerleave=()=>{if(!(hovered?.type==="element"&&hovered.index===i))markOf()?.classList.remove("hover");};
    const tint=`rgb(${item.tint.map(c=>Math.round(c*255)).join(",")})`;
    const isSpin=item.kind==="vortex"||item.kind==="blackhole";
    const meta=isSpin
      ? ((item.spin??1)<0?"↺ antihoraire":"↻ horaire")
      : (Math.round(Math.atan2(item.axis[1],item.axis[0])*180/Math.PI)+"°");
    const main=document.createElement("button");
    main.type="button";main.className="layer-main";
    const label=item.name||`${elementLabels[item.kind]} #${i+1}`;
    main.innerHTML=`<i class="layer-dot${item.autoTint?" auto":""}" style="--tint:${tint}"></i><svg class="icon" aria-hidden="true"><use href="#i-${item.kind}"/></svg><span><b class="layer-name"></b><small>${meta} · ×${(item.strength??1).toFixed(1)}${item.locked?" · verrouillé":""}</small></span>`;
    main.querySelector(".layer-name").textContent=label;
    main.title="Sélectionner · double-clic pour renommer";
    main.onclick=()=>{selected={type:"element",index:i};drawMarks();};
    // Double-click (or F2) renames the layer in place.
    const rename=()=>{
      const field=document.createElement("input");
      field.className="layer-rename";field.value=item.name??"";field.placeholder=`${elementLabels[item.kind]} #${i+1}`;field.maxLength=32;field.setAttribute("aria-label","Nom du calque");
      const nameEl=main.querySelector(".layer-name");nameEl.replaceWith(field);field.focus();field.select();
      let done=false;
      const commit=save=>{
        if(done)return;done=true;
        if(save){const name=field.value.trim();config.elements=config.elements.map((x,k)=>k!==i?x:{...x,name:name||undefined});}
        drawMarks();
      };
      field.onkeydown=e=>{e.stopPropagation();if(e.key==="Enter")commit(true);if(e.key==="Escape"){e.preventDefault();commit(false);}};
      field.onclick=e=>e.stopPropagation();
      field.onblur=()=>commit(true);
    };
    main.ondblclick=e=>{e.preventDefault();rename();};
    main.onkeydown=e=>{if(e.key==="F2"){e.preventDefault();rename();}};
    const lock=document.createElement("button");
    lock.type="button";lock.className="layer-btn"+(item.locked?" on":"");
    lock.title=item.locked?"Déverrouiller : on peut de nouveau le déplacer sur la toile":"Verrouiller : impossible à déplacer par erreur sur la toile";
    lock.setAttribute("aria-label",item.locked?"Déverrouiller":"Verrouiller");lock.setAttribute("aria-pressed",String(!!item.locked));
    lock.innerHTML=`<svg class="icon" aria-hidden="true"><use href="#i-${item.locked?"lock":"unlock"}"/></svg>`;
    lock.onclick=e=>{
      e.stopPropagation();
      config.elements=config.elements.map((x,k)=>k!==i?x:{...x,locked:!x.locked||undefined});
      drawMarks();
    };
    const flip=document.createElement("button");
    flip.type="button";flip.className="layer-btn";flip.title="Inverser";flip.setAttribute("aria-label","Inverser");
    flip.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-flip"/></svg>';
    flip.onclick=e=>{
      e.stopPropagation();
      config.elements=config.elements.map((x,k)=>k!==i?x:(isSpin?{...x,spin:-(x.spin??1)}:{...x,axis:[-x.axis[0],-x.axis[1]]}));
      dirty=true;drawMarks();
    };
    const dup=document.createElement("button");
    dup.type="button";dup.className="layer-btn";dup.title="Dupliquer";dup.setAttribute("aria-label","Dupliquer");
    dup.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-copy"/></svg>';
    dup.onclick=e=>{
      e.stopPropagation();
      if(config.elements.length>=maxElements)return;
      const copy={...item,recipe:undefined,pos:[Math.min(.95,item.pos[0]+.04),Math.min(.95,item.pos[1]+.04)],axis:[...item.axis],tint:[...item.tint]};
      config.elements=[...config.elements,copy].slice(-maxElements);
      selected={type:"element",index:config.elements.length-1};dirty=true;drawMarks();
    };
    const del=document.createElement("button");
    del.type="button";del.className="layer-btn danger";del.title="Supprimer";del.setAttribute("aria-label","Supprimer");
    del.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-trash"/></svg>';
    del.onclick=e=>{
      e.stopPropagation();
      config.elements=config.elements.filter((_,k)=>k!==i);
      if(selected?.type==="element"){
        if(selected.index===i)selected=null;
        else if(selected.index>i)selected={type:"element",index:selected.index-1};
      }
      dirty=true;drawMarks();
    };
    row.append(main,lock,flip,dup,del);
    return row;
  });
  list.replaceChildren(...rows);
}
el("clearElements").onclick=()=>{config.elements=[];selected=null;drawMarks();rememberView();dirty=true;};
new ResizeObserver(drawMarks).observe(canvas);

// Wind tunnel: models, placement and aerodynamic coefficients.
function chooseModel(model){
  if(model!=="none" && !config.tunnel)scenes.querySelector('[data-scene="3"]').click();
  const shape=obstacleShapes[model];
  const size=shape?.size??{airfoil:.12,text:.16}[model]??.125;
  refreshColors({obstacle:model,obstacleX:null,obstacleY:null,obstacleSize:size,obstacleAngle:model==="airfoil"?12:0});
  selected=null;restart();drawMarks();
}
for(const button of document.querySelectorAll("[data-model]")){
  button.onclick=()=>chooseModel(button.dataset.model);
  // A rendered profile of the model replaces the line icon.
  const img=document.createElement("img");img.className="model-thumb";img.alt="";img.src=modelPreview(button.dataset.model);
  button.querySelector("svg")?.replaceWith(img);
}
el("moveModel").onclick=()=>{
  refreshColors({tool:"move"});
  if(modelActive())selected={type:"model"};
  showSettings(false);canvas.focus();drawMarks();
};
el("centerModel").onclick=()=>{refreshColors({obstacleX:null,obstacleY:null});drawMarks();};
function aeroWanted(){return !!config.tunnel && !experiment && (modelActive() || config.wallStrokes.length>0);}
function resetAero(){
  Object.assign(aeroState,{cx:null,cz:null,st:null,last:0,samples:[]});
}
// Pressure coefficients from the solver's loads. Wings, airliners and rockets
// are referred to their length, the other models to their frontal height.
function updateAero(result,t){
  if(!result || !(result.dynamic>0) || !aeroWanted())return;
  const lengthRef=["airfoil","airliner","rocket"].includes(config.obstacle);
  const ref=lengthRef?result.length:result.height;
  if(!(ref>0))return;
  const cx=result.fx/(result.dynamic*ref),cz=-result.fy/(result.dynamic*ref);
  if(!Number.isFinite(cx)||!Number.isFinite(cz))return;
  const s=aeroState;
  s.samples.push({t,cx,cz});
  while(s.samples.length && s.samples[0].t<t-12)s.samples.shift();
  // The impulsive start rings for a moment: wait before averaging.
  if(t>=1.5){
    const a=s.cx===null?1:1-Math.exp(-Math.max(0,t-s.last)/2);
    s.cx=s.cx===null?cx:s.cx+(cx-s.cx)*a;
    s.cz=s.cz===null?cz:s.cz+(cz-s.cz)*a;
    s.last=t;
    // Strouhal number from the lift's zero crossings over the last ten seconds.
    const recent=s.samples.filter(q=>q.t>=Math.max(1.5,t-10));
    s.st=null;
    if(recent.length>20){
      // A three-sample median drops isolated readback spikes; the swing is the
      // 10–90 % spread, so one outlier can neither make nor hide a wake.
      const lift=recent.map((q,i)=>{const a=recent[Math.max(0,i-1)].cz,b=q.cz,c=recent[Math.min(recent.length-1,i+1)].cz;return {t:q.t,v:Math.max(Math.min(a,b),Math.min(Math.max(a,b),c))};});
      const sorted=lift.map(q=>q.v).sort((a,b)=>a-b);
      const lo=sorted[Math.floor(sorted.length*.1)],hi=sorted[Math.floor(sorted.length*.9)];
      const mean=(lo+hi)/2,amp=(hi-lo)/2;
      if(amp>.015){
        let sign=0;const crossings=[];
        for(const q of lift){
          const v=q.v-mean,now=v>amp*.3?1:v<-amp*.3?-1:0;
          if(now && now!==sign){if(sign)crossings.push(q.t);sign=now;}
        }
        if(crossings.length>=4){
          const f=(crossings.length-1)/2/Math.max(1e-6,crossings.at(-1)-crossings[0]);
          s.st=f*result.height/result.inflow;
        }
      }
    }
  }
  renderAero();
}
const aeroGraph=el("aeroGraph"),aeroContext=aeroGraph.getContext("2d");
function drawAeroGraph(){
  const w=aeroGraph.width,h=aeroGraph.height,samples=aeroState.samples;
  aeroContext.clearRect(0,0,w,h);
  aeroContext.strokeStyle="#ffffff26";aeroContext.lineWidth=1;
  aeroContext.beginPath();aeroContext.moveTo(0,h/2);aeroContext.lineTo(w,h/2);aeroContext.stroke();
  if(samples.length<2)return;
  const end=samples.at(-1).t,span=10;
  const peak=Math.max(.05,...samples.map(q=>Math.max(Math.abs(q.cz),Math.abs(q.cx)/2)));
  const line=(key,scale,color,width)=>{
    aeroContext.strokeStyle=color;aeroContext.lineWidth=width;aeroContext.beginPath();
    samples.forEach((q,i)=>{const x=w-(end-q.t)/span*w,y=h/2-q[key]*scale/peak*(h/2-4);i?aeroContext.lineTo(x,y):aeroContext.moveTo(x,y);});
    aeroContext.stroke();
  };
  line("cx",.5,"#f0b46c88",1.5);
  line("cz",1,"#8fe3ff",2);
}
function renderAero(){
  const active=aeroWanted(),s=aeroState;
  const number=v=>v===null?(active?"…":"—"):v.toLocaleString("fr-FR",{minimumFractionDigits:2,maximumFractionDigits:2});
  const signed=v=>v===null||v<=0?number(v):"+"+number(v);
  el("cxValue").textContent=el("aeroCx").textContent=number(s.cx);
  // A model standing on the floor has no underside: its lift cannot be closed.
  const onFloor=modelActive() && obstaclePlacement(config).box.y1>.995;
  el("czValue").textContent=el("aeroCz").textContent=onFloor?"—":signed(s.cz);
  el("stValue").textContent=el("aeroSt").textContent=s.st?number(s.st):"—";
  el("aeroRe").textContent=el("reynoldsValue").textContent.replace("Re ≈ ","");
  el("aeroModel").textContent=modelActive()?modelName():"Murs dessinés";
  const thumb=modelActive()?modelPreview(config.obstacle,48,24):"";
  if(el("aeroThumb").dataset.model!==(thumb?config.obstacle:"")){el("aeroThumb").dataset.model=thumb?config.obstacle:"";el("aeroThumb").src=thumb;el("aeroThumb").hidden=!thumb;}
  el("aeroSpeed").textContent=(config.inflow??70)+" c/s";
  el("aeroPanel").hidden=!active || config.aeroHud===false;
  if(!el("aeroPanel").hidden)drawAeroGraph();
}

// Transported colour: a dropped or chosen photo becomes pigment.
// The last photo dropped in is kept (downscaled) so a saved project can carry it.
let projectPhoto=null;
async function keepProjectPhoto(bitmap){
  const scale=Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
  const c=document.createElement("canvas");c.width=Math.round(bitmap.width*scale);c.height=Math.round(bitmap.height*scale);
  c.getContext("2d").drawImage(bitmap,0,0,c.width,c.height);
  projectPhoto=c.toDataURL("image/jpeg",.86);
}
async function usePhoto(file){
  if(!file || !file.type.startsWith("image/") || !solver)return;
  try{
    const bitmap=await createImageBitmap(file);
    await keepProjectPhoto(bitmap);
    solver.setPhoto(bitmap);bitmap.close();
    el("clearPhoto").disabled=false;syncLabWarn();
    if(config.mode!==10 && config.mode!==11 && config.mode!==14)refreshColors({mode:11});
    dirty=true;
  }catch(error){window.alert("Image illisible : "+error.message);}
}
// Phase 2.4: Logo SVG/PNG for the 2.5D Universal Swarm.
function useSwarmLogo(file){
  if(!file || !solver)return;
  const isImage=file.type.startsWith("image/") || /\.(svg|png|webp|jpe?g)$/i.test(file.name||"");
  if(!isImage)return;
  const url=URL.createObjectURL(file);
  const img=new Image();
  img.onload=async()=>{
    try{
      await solver.setSwarmLogo?.(img,config.swarmLogoMask??"auto");
      dirty=true;
    }catch(error){window.alert("Logo illisible : "+error.message);}
    finally{URL.revokeObjectURL(url);}
  };
  img.onerror=()=>{URL.revokeObjectURL(url);window.alert("Impossible de charger ce logo.");};
  img.src=url;
}
el("swarmLogoBtn").onclick=()=>el("swarmLogoFile").click();
el("swarmLogoFile").onchange=e=>{useSwarmLogo(e.target.files[0]);e.target.value="";};
async function useSwarmObj(file){
  if(!file || !solver)return;
  try{
    const text=await file.text();
    const info=await solver.setSwarmObj?.(text);
    if(!info){window.alert("Fichier .obj invalide ou vide.");return;}
    el("swarmObjStatus").textContent=`${file.name} (${info.vCount.toLocaleString("fr-FR")} sommets, ${info.triCount.toLocaleString("fr-FR")} triangles)`;
    refreshColors({swarm:true,swarmShape:"obj",volume25d:true});
    dirty=true;
  }catch(error){window.alert("Modèle .obj illisible : "+error.message);}
}
el("swarmObjBtn").onclick=()=>el("swarmObjFile").click();
el("swarmObjFile").onchange=e=>{useSwarmObj(e.target.files[0]);e.target.value="";};
el("mpmDrop").onclick=()=>{
  if(!config.mpmEnabled)refreshColors({mpmEnabled:true});
  const aspect=canvas.width/Math.max(1,canvas.height);
  const visTop=Math.max(0,1-Math.min(1,1.6/Math.max(aspect,0.1)));
  solver?.dropMpmWave?.(0.5,visTop+(1-visTop)*0.28);
  dirty=true;
};
el("pourReset").onclick=()=>{
  if(!config.pourEnabled)refreshColors({pourEnabled:true});
  solver?.resetPour?.();
  dirty=true;
};
el("loadPhoto").onclick=()=>el("photoFile").click();
el("causticsPhoto").onclick=()=>el("photoFile").click();
el("photoFile").onchange=e=>{usePhoto(e.target.files[0]);e.target.value="";};
el("clearPhoto").onclick=()=>{solver?.setPhoto(null);projectPhoto=null;el("clearPhoto").disabled=true;syncLabWarn();restart();};
let dragDepth=0;
window.addEventListener("dragenter",e=>{
  if(e.dataTransfer?.types.includes("Files")){
    dragDepth++;
    el("dropHint").textContent=(config.swarm && config.swarmShape==="logo")
      ?"Déposez un logo SVG/PNG pour l’essaim 2,5D"
      :"Déposez une image pour la peindre dans le fluide";
    el("dropHint").hidden=false;
  }
});
window.addEventListener("dragleave",()=>{if(--dragDepth<=0){dragDepth=0;el("dropHint").hidden=true;}});
window.addEventListener("dragover",e=>{if(e.dataTransfer?.types.includes("Files"))e.preventDefault();});
window.addEventListener("drop",e=>{
  e.preventDefault();dragDepth=0;el("dropHint").hidden=true;
  // Images, .obj models and .sillage.json projects can all be dropped on the window.
  const file=[...(e.dataTransfer?.files??[])].find(f=>f.type.startsWith("image/") || /\.(svg|png|webp|jpe?g|obj|json)$/i.test(f.name||""));
  if(!file)return;
  if(/\.json$/i.test(file.name||""))openProjectFile(file);
  else if(/\.obj$/i.test(file.name||""))useSwarmObj(file);
  else if(config.swarm && config.swarmShape==="logo")useSwarmLogo(file);
  else usePhoto(file);
});

// Sound: an audio file or the microphone modulates the scene.
const audio=makeAudio();
const autoVj=makeAutoVj();
function syncAutoVjHud(st){
  const bpmEl=el("vjBpm"),dotEl=el("vjBeatDot");
  if(!bpmEl || !dotEl)return;
  const show=audio.state.active || st.lockedManual;
  bpmEl.textContent=show?(Math.round(st.bpm)+" BPM"):"— BPM";
  dotEl.classList.toggle("beat",!!(show && (st.isBeat || st.phase<0.18)));
  dotEl.classList.toggle("drop",!!st.isDrop);
}
el("vjTap").onclick=()=>{syncAutoVjHud(autoVj.tap(performance.now()));};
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
function syncSwarmCamBtn(){
  const btn=el("swarmCamBtn");
  if(btn)btn.textContent=camera?"Couper la caméra":"Activer la caméra";
}
// One place starts and stops the webcam so the checkbox, the Swarm button and the monitor agree.
// A late answer to a request the user already cancelled is dropped and its stream closed.
let cameraTicket=0;
function syncCameraUi(){el("cameraEnabled").checked=!!camera;syncSwarmCamBtn();syncLabWarn();}
async function setCameraEnabled(on){
  const ticket=++cameraTicket;
  if(on){
    if(camera){syncCameraUi();return;}
    el("cameraStatus").textContent="Autorisation de la caméra…";
    try{
      const started=await startCamera();
      if(ticket!==cameraTicket){started.stop();return;}
      camera=started;config.camera=true;el("cameraStatus").textContent="Caméra active. Bougez lentement devant l’objectif.";
      cameraHud.reset();el("cameraView").replaceChildren(camera.canvas,cameraHud.canvas);el("cameraMonitor").hidden=false;
    }catch(error){
      if(ticket!==cameraTicket)return;
      camera=null;config.camera=false;el("cameraStatus").textContent="Caméra indisponible : "+error.message;
    }
  }else{
    camera?.stop();camera=null;config.camera=false;solver?.setCamera(null);el("cameraMonitor").hidden=true;
    el("cameraStatus").textContent="Vos mouvements devant la caméra poussent le fluide. L’image reste sur cet appareil.";
  }
  syncCameraUi();
  dirty=true;
}
el("swarmCamBtn").onclick=()=>setCameraEnabled(!camera);
el("cameraEnabled").onchange=e=>setCameraEnabled(e.target.checked);

// Bubble bath (after haxiomic's GPU Fluid Experiments) is a full look: dark smoke, foam grains.
el("foamPreset").onclick=()=>{el("looks").value="foam";el("looks").dispatchEvent(new Event("change"));};
// Camera overlay: flow vectors, pressure (divergence), moving shapes, fluid, HUD.
const cameraHud=makeCameraHud();
const hudOn=new Set(["vectors","shapes","hud"]);
try{const saved=JSON.parse(localStorage.getItem("sillage.cameraHud.v1"));if(Array.isArray(saved)){hudOn.clear();saved.filter(k=>hudLayers.includes(k)).forEach(k=>hudOn.add(k));}}catch{}
function showHudChips(){for(const b of document.querySelectorAll("[data-hud]"))b.setAttribute("aria-pressed",String(hudOn.has(b.dataset.hud)));}
for(const b of document.querySelectorAll("[data-hud]"))b.onclick=()=>{
  hudOn.has(b.dataset.hud)?hudOn.delete(b.dataset.hud):hudOn.add(b.dataset.hud);
  try{localStorage.setItem("sillage.cameraHud.v1",JSON.stringify([...hudOn]));}catch{}
  showHudChips();
};
showHudChips();
el("cameraExpand").onclick=()=>{
  const big=el("cameraMonitor").classList.toggle("expanded");
  el("cameraExpand").querySelector("use").setAttribute("href",big?"#i-shrink":"#i-expand");
  el("cameraExpand").title=big?"Réduire":"Agrandir";
};
el("cameraClose").onclick=()=>setCameraEnabled(false);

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
// The ink drop look: when nobody draws, the brush wanders on a slow path and a
// glossy ball rides on it, as in the classic "ball in ink" demos. Pointer
// strokes take over and the ball follows them.
let wanderClock=0;
function wanderActive(){return !!(appearance && looks[appearance]?.wander) && !experiment && activePointer===null && !stirring && !take.playing && !paused;}
function advanceWander(dt){
  if(!wanderActive()||dt<=0)return;
  wanderClock+=dt;const t=wanderClock;
  const target=[.5+.31*Math.sin(.33*t)+.08*Math.sin(.92*t+1.7),.5+.27*Math.sin(.25*t+1.1)+.07*Math.cos(.75*t)];
  const k=1-Math.exp(-dt*3);
  const next=[lastPoint[0]+(target[0]-lastPoint[0])*k,lastPoint[1]+(target[1]-lastPoint[1])*k];
  config.brush=[...next,(next[0]-lastPoint[0])*320/dt,(next[1]-lastPoint[1])*200/dt];
  config.brushStart=lastPoint;lastPoint=next;
}
const orb=el("orb");
// "Choc des vagues": at a steady beat, two swells leave opposite sides and
// meet near the middle. Each swell is a front of short jets that set off
// together, like a row of splats; they merge into one sheet of ink whose tips
// roll up before the head-on collision. Small lags and offsets keep the
// collision from being symmetric. Each side has its own colour, chosen
// against the clock of the cycling ink: warm from one side, cool from the other.
const waveJets=5,waveColours=[[.02,.53],[.9,.42],[.11,.6],[.8,.33]];

function wavesActive(){return !!(appearance && looks[appearance]?.waves) && !experiment && !take.playing && !paused;}
function launchWaves(){
  const center=.5+(Math.random()-.5)*.12,band=.3+.1*Math.random(),speed=400+60*Math.random();
  const colours=waveColours[waveCount++%waveColours.length];
  waves=[];
  for(const side of [-1,1]){
    const tint=colours[side<0?0:1]+(Math.random()-.5)*.05,lag=side<0?0:.1*Math.random(),tilt=(Math.random()-.5)*.25;
    for(let k=0;k<waveJets;k++){
      const f=k/(waveJets-1)-.5,y=center+band*f+(Math.random()-.5)*.03;
      // The front bows a little: the middle leaves first.
      waves.push({at:[side<0?.04:.96,y],force:[-side*speed*(1-.25*f*f),speed*tilt*f],tint,age:-lag-.08*Math.abs(f)-.03*Math.random()});
    }
  }
}
function advanceWaves(dt){
  if(!wavesActive()||dt<=0)return;
  waveClock+=dt;
  if(waveClock>=waveNext){launchWaves();waveNext=waveClock+3.4+1.2*Math.random();}
  for(const wave of waves){
    wave.age+=dt;
    if(wave.age<0||wave.age>.3)continue;
    const end=wave.at.map((v,i)=>v+wave.force[i]*dt/[320,200][i]);
    config.contacts.push({start:wave.at,end,force:wave.force,hue:(wave.tint-.045*(config.hueSpeed??1)*simClock)/.16});wave.at=end;
  }
  waves=waves.filter(wave=>wave.age<=.3);
}
// Undo and redo: settings, placed elements and painted walls. The state is
// sampled a few times a second; a change that has held for one sample becomes
// a step, so a slider drag or a wall stroke counts once. Display and
// performance choices (tool, speed, arrows, quality) are not steps.
function editState(){
  const values=refreshColors.snapshot();for(const key of viewKeys)delete values[key];
  return JSON.stringify({values,elements:config.elements,walls:config.wallStrokes});
}
function syncEdits(){
  el("undo").disabled=!edits.past.length;el("redo").disabled=!edits.future.length;
}
// force: commit now (before an undo); settled: the caller knows the change is over.
function commitEdit(force=false,settled=false){
  if(!force && (activePointer!==null||wallPointer!==null||dragging||placing))return;
  const now=editState();
  if(edits.current===null){edits.current=now;return;}
  if(now===edits.current){edits.pending=null;return;}
  if(!force && !settled && now!==edits.pending){edits.pending=now;return;}
  edits.past.push(edits.current);if(edits.past.length>100)edits.past.shift();
  edits.future=[];edits.current=now;edits.pending=null;syncEdits();rememberView();
  if(solver)saveRecoverySnapshot({...projectData(),session:sessionId});
}
function applyEdit(state){
  const saved=JSON.parse(state),values={...saved.values};
  for(const key of viewKeys)values[key]=config[key];
  refreshColors.restore(values);
  config.elements=saved.elements;config.wallStrokes=saved.walls;config.wallVersion++;
  selected=null;hovered=null;dirty=true;drawMarks();rememberView();
  edits.current=editState();edits.pending=null;syncEdits();
}
function undoEdit(){
  commitEdit(true);if(!edits.past.length)return;
  edits.future.push(edits.current);applyEdit(edits.past.pop());
}
function redoEdit(){
  if(!edits.future.length)return;
  edits.past.push(edits.current);applyEdit(edits.future.pop());
}
function forgetEdits(){edits.past=[];edits.future=[];edits.current=editState();edits.pending=null;syncEdits();}
// Settings changes are committed once they have rested for a moment, even when
// the animation loop is idle (hidden window).
function queueEdit(){clearTimeout(editTimer);editTimer=setTimeout(()=>commitEdit(false,true),400);}
el("undo").onclick=()=>undoEdit();
el("redo").onclick=()=>redoEdit();
// Speed of time: a log slider from ×¼ to ×2 that clicks into ×½, ×1 and ×2.
const speedSteps=[.25,.5,1,2];
function setSpeed(value,commit=true){
  const input=el("speed");
  input.value=Math.max(.25,Math.min(2,value));input.dispatchEvent(new Event("input"));
  if(commit)input.dispatchEvent(new Event("change"));
}
// Dragging snaps to ×0.5, ×1 and ×2; the keyboard moves freely, or ×1 would swallow every arrow press.
let dialDragging=false;
el("speedDial").addEventListener("pointerdown",()=>dialDragging=true);
addEventListener("pointerup",()=>dialDragging=false);
el("speedDial").oninput=e=>{
  let v=e.target.valueAsNumber;
  if(dialDragging)for(const snap of [-1,0,1])if(Math.abs(v-snap)<.1){v=snap;e.target.value=snap;}
  setSpeed(2**v,false);
};
el("speedDial").onchange=()=>el("speed").dispatchEvent(new Event("change"));
el("speedOut").onclick=()=>setSpeed([.5,1,2].find(x=>x>config.speed+1e-3)??.5);
el("speedOut").ondblclick=e=>e.preventDefault();
// Left side: the counter opens the whole Calcul section, the profile is a
// dropdown and the device button opens Appareil. The inspector on the right
// keeps the creative settings and the effects.
const perfMenu=el("perfMenu");
for(const [key,profile] of Object.entries(qualityProfiles)){
  const item=document.createElement("button");
  item.className="menu-item two-line";item.dataset.quality=key;item.setAttribute("aria-pressed",String(config.quality===key));
  item.innerHTML=`<span>${profile.label}<small>Pigment ${profile.ink.join(" × ")} · pression ${profile.pressure} itérations</small></span>`;
  item.onclick=()=>{refreshColors({quality:key});el("profileMenu").hidePopover();};
  el("profileList").append(item);
}
function syncBar(){
  const speed=config.speed??1,dial=el("speedDial");
  if(document.activeElement!==dial)dial.value=Math.log2(speed);
  paintRange(dial);
  const label="×"+String(Math.round(speed*100)/100).replace(".",",");
  el("speedOut").textContent=label;dial.setAttribute("aria-valuetext",label);
  el("speedOut").classList.toggle("off",Math.abs(speed-1)>1e-3);
  el("vectorsButton").setAttribute("aria-pressed",String(["vectors","overlayWalls","overlayCurl","overlayHeat","overlayPressure","overlayStreams","overlayEddies","overlayError","overlayInfluence","overlayProbe"].some(k=>config[k])));
  el("perfProfileLabel").textContent=qualityProfiles[config.quality]?.label??"";
  const view=document.querySelector((config.tunnel?".view-modes ":"#viewList ")+`[data-mode="${config.mode}"]`)??document.querySelector(`#viewList [data-mode="${config.mode}"]`);
  el("viewLabel").textContent=view?.textContent.trim()||"Vue";
  syncToolBadge();
}
// View modes, always reachable from the top bar.
{
  const seen=new Set();
  for(const source of document.querySelectorAll("#settings [data-mode]:not(.view-modes [data-mode])")){
    const mode=source.dataset.mode;if(seen.has(mode))continue;seen.add(mode);
    const item=document.createElement("button");
    item.className="menu-item";item.dataset.mode=mode;item.setAttribute("aria-pressed",String(Number(mode)===config.mode));
    item.innerHTML=`<span>${source.textContent.trim()}</span>`;
    item.onclick=()=>{refreshColors({mode:Number(mode)});el("viewMenu").hidePopover();};
    el("viewList").append(item);
  }
}
// The current tool and symmetry, always shown beside the dock.
function syncToolBadge(){
  const badge=el("toolBadge"),button=document.querySelector(`#toolDock [data-tool="${config.tool}"]`);
  if(!button||!button.offsetParent){badge.hidden=true;return;}
  const symmetry=config.symmetry&&config.symmetry!=="none"?document.querySelector(`[data-symmetry="${config.symmetry}"]`)?.lastChild?.textContent:"";
  badge.textContent=(button.dataset.label??button.title).replace(/\s*\(.*\)$/,"")+(symmetry?" · "+symmetry:"");
  badge.hidden=false;
  const r=button.getBoundingClientRect(),dock=el("toolDock").getBoundingClientRect();
  badge.style.left=Math.round(dock.right+8)+"px";badge.style.top=Math.round(r.top+r.height/2)+"px";
}
addEventListener("resize",syncToolBadge);
// Probe overlay: values under the mouse, read back from the GPU ten times a second.
const probeLabel=el("probeLabel");let probeAt=null;
canvas.addEventListener("pointermove",e=>{if(e.pointerType==="mouse")probeAt={x:e.clientX,y:e.clientY};});
canvas.addEventListener("pointerleave",()=>{probeAt=null;probeLabel.hidden=true;});
setInterval(async()=>{
  if(!config.overlayProbe||!probeAt||!solver||document.body.classList.contains("zen")){probeLabel.hidden=true;return;}
  const uv=uvOf(probeAt.x,probeAt.y);
  if(uv[0]<0||uv[0]>1||uv[1]<0||uv[1]>1){probeLabel.hidden=true;return;}
  const r=await solver.probe(uv);
  if(!r||!probeAt||!config.overlayProbe)return;
  const f=(v,d=1)=>(Number.isFinite(v)?v:0).toLocaleString("fr-FR",{minimumFractionDigits:d,maximumFractionDigits:d});
  const angle=Math.round(Math.atan2(r.vy,r.vx)*180/Math.PI);
  probeLabel.innerHTML=`<span><i>Vitesse</i>${f(Math.hypot(r.vx,r.vy))} c/s<em style="rotate:${angle}deg">→</em></span>`
    +`<span><i>Pression</i>${r.pressure>=0?"+":""}${f(r.pressure,2)}</span><span><i>Chaleur</i>${f(r.heat,2)}</span><span><i>Encre</i>${f(r.ink,2)}</span>`;
  probeLabel.hidden=false;
  const w=probeLabel.offsetWidth,h=probeLabel.offsetHeight;
  probeLabel.style.left=Math.round(probeAt.x+18+w>innerWidth-8?probeAt.x-18-w:probeAt.x+18)+"px";
  probeLabel.style.top=Math.round(Math.max(8,Math.min(innerHeight-h-8,probeAt.y+18)))+"px";
},100);
syncBar();syncEdits();
// The scene title on the left yields to the centred bar.
new ResizeObserver(([entry])=>document.querySelector(".bottom").style.setProperty("--pb-half",Math.ceil(entry.contentRect.width/2)+"px")).observe(document.querySelector(".playback"));
function syncOrb(){
  const on=!!(appearance && looks[appearance]?.wander) && !experiment;
  if(orb.hidden===on)orb.hidden=!on;
  if(!on)return;
  const {unit}=canvasBox(),[x,y]=screenOf(lastPoint),d=Math.max(14,1.5*(config.radius??4)/100*unit);
  orb.style.cssText=`left:${x}px;top:${y}px;width:${d}px;height:${d}px`;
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
const panelTitles={create:"Réglages"};
const lastSection={create:"color"};
const panelButtons=[...document.querySelectorAll("[data-open-panel]")];
let openPanel=null;
// A tab of another panel (a shortcut, a script, the native menu) brings its panel along.
document.addEventListener("sillage:section",e=>{
  const {panel:which,section}=e.detail;if(!which)return;
  lastSection[which]=section;
  if(!panel.hidden && openPanel!==which)showSettings(true,which);
});
function showSettings(open,which=openPanel??"create"){
  panel.hidden=!open;openPanel=open?which:null;
  for(const button of panelButtons)button.setAttribute("aria-expanded",String(open && button.dataset.openPanel===which));
  if(!open)return;
  panel.dataset.panel=which;
  el("inspectorTitle").textContent=panelTitles[which];
  for(const tab of document.querySelectorAll(".sections [data-section]"))tab.hidden=tab.dataset.panel!==which;
  document.querySelector(`.sections [data-section="${lastSection[which]}"]`)?.click();
}
function togglePanel(which){showSettings(panel.hidden || openPanel!==which,which);}
// Effects are a tab of the creative panel: G opens it there, or closes the panel when already on it.
function toggleEffects(){
  if(!panel.hidden && !el("effects").hidden){showSettings(false);return;}
  lastSection.create="effects";showSettings(true,"create");
}
// Sound and camera are inputs, grouped on the left with the device menu.
const mediaTabs=[...document.querySelectorAll("[data-media-tab]")];
function showMediaTab(name){
  for(const tab of mediaTabs){const on=tab.dataset.mediaTab===name;tab.setAttribute("aria-pressed",String(on));el(tab.dataset.mediaTab).hidden=!on;}
}
for(const tab of mediaTabs)tab.onclick=()=>showMediaTab(tab.dataset.mediaTab);
for(const button of panelButtons)button.onclick=()=>togglePanel(button.dataset.openPanel);
{
  const foldKey="sillage.folders.v1";
  let closed={};try{closed=JSON.parse(localStorage.getItem(foldKey))??{};}catch{}
  for(const fieldset of panel.querySelectorAll("fieldset")){
    const legend=fieldset.querySelector(":scope > legend");
    if(!legend)continue;
    const id=(fieldset.closest("section")?.id??"panel")+":"+legend.textContent.trim();
    const head=document.createElement("button");head.type="button";head.className="folder-head";
    head.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-chevron"/></svg>';
    head.append(legend.textContent.trim());legend.replaceChildren(head);
    const body=document.createElement("div");body.className="folder-body";
    body.append(...[...fieldset.childNodes].filter(n=>n!==legend));fieldset.append(body);
    fieldset.classList.add("folder");
    const apply=()=>{fieldset.classList.toggle("closed",!!closed[id]);head.setAttribute("aria-expanded",String(!closed[id]));};
    head.onclick=()=>{closed[id]=!closed[id];apply();try{localStorage.setItem(foldKey,JSON.stringify(closed));}catch{}};
    apply();
  }
}
el("closeSettings").onclick=()=>{showSettings(false);el("settingsButton").focus();};
window.addEventListener("keydown",event=>{
  if(event.key==="Escape" && !credits.open && !panel.hidden && !document.querySelector(":popover-open") && !selected) el("closeSettings").click();
});
el("shortcutsButton").onclick=()=>{credits.showModal();el("shortcutsTitle").scrollIntoView({block:"start"});};
// Zen hides every panel; the transport button also goes full screen, and
// leaving full screen (Escape) brings the interface back.
let zenFullscreen=false;
function toggleZen(withFullscreen=false){
  const zen=document.body.classList.toggle("zen");
  el("exitZen").hidden=!zen;
  if(zen){
    showSettings(false);if(scenes.matches(":popover-open"))scenes.hidePopover();canvas.focus();
    if(withFullscreen && !document.fullscreenElement){zenFullscreen=true;bridge.setFullscreen(true).catch(()=>{zenFullscreen=false;});}
  }else{
    if(zenFullscreen)bridge.setFullscreen(false).catch(()=>{});
    zenFullscreen=false;el("settingsButton").focus();
  }
}
el("exitZen").onclick=el("zen").onclick=()=>toggleZen();
el("zenButton").onclick=()=>toggleZen(true);
document.addEventListener("fullscreenchange",()=>{
  if(!document.fullscreenElement && zenFullscreen){zenFullscreen=false;if(document.body.classList.contains("zen"))toggleZen();}
});
// Actions shared by keyboard shortcuts and the native menu. A native accelerator
// and the WebView may both see the same key: repeats within 250 ms are dropped.
const lastAction=new Map();
const toolOrder=["fluid","comb","vortex","blackhole","jet","source","wall","erase"];
document.querySelectorAll("#toolDock [data-tool]").forEach(b=>{const i=toolOrder.indexOf(b.dataset.tool);b.title+=i<0?" (V)":" ("+(i+1)+")";});
// Hover cards for the dock: what each tool does, in a sentence. They replace
// the native tooltip, whose label is kept for the tool badge.
{
  const tips={
    move:"Attrape un élément posé, la maquette de la soufflerie ou le soleil pour le déplacer. Les poignées règlent la taille et la direction.",
    fluid:"Glisse pour pousser le fluide et y déposer de l’encre. Un stylet règle la largeur par la pression.",
    comb:"Tire plusieurs dents parallèles à travers l’encre déjà posée, comme pour marbrer un papier.",
    dockSymmetry:"Répète chaque geste en miroir ou en rosace autour du centre.",
    dockSize:"Largeur du pinceau et du peigne. Aussi au pincement du trackpad ou Ctrl + molette.",
    dockColor:"Couleur de l’encre : fixe, ou auto pour parcourir le cercle des teintes. Visible en vue Couleur ou Aquarelle.",
    vortex:"Tourbillon permanent : fait tourner le fluide autour d’un point, sans ajouter d’encre. Glisse vers la gauche pour l’inverser.",
    blackhole:"Tourbillon plus lent qui avale l’encre qui s’approche. La distance du glissé règle sa taille.",
    jet:"Souffle étroit et puissant dans une direction, qui injecte de l’encre en continu, comme une buse.",
    source:"Fontaine douce et large : pousse un peu dans sa direction et répand beaucoup d’encre chaude qui monte.",
    dockLayers:"Liste des vortex, trous noirs, jets et sources posés : les choisir, les inverser, les dupliquer ou les supprimer.",
    wall:"Peins des murs solides que le fluide contourne.",
    erase:"Efface les murs peints."
  };
  const card=document.createElement("div");card.id="dockTip";card.className="dock-tip";card.hidden=true;card.setAttribute("role","tooltip");
  document.body.append(card);
  let showTimer=0;
  const hide=()=>{clearTimeout(showTimer);card.hidden=true;el("toolBadge").classList.remove("tip-open");};
  for(const button of el("toolDock").querySelectorAll("button")){
    const key=button.dataset.tool||button.id;
    if(!tips[key])continue;
    button.dataset.label=button.title;button.removeAttribute("title");
    button.addEventListener("pointerenter",e=>{
      if(e.pointerType!=="mouse")return;
      clearTimeout(showTimer);
      showTimer=setTimeout(()=>{
        const label=button.dataset.label,shortcut=label.match(/\(([^)]*)\)\s*$/)?.[1];
        card.innerHTML=`<b>${label.replace(/\s*\([^)]*\)\s*$/,"").replace(/ : .*/,"")}${shortcut?`<kbd>${shortcut}</kbd>`:""}</b><span>${tips[key]}</span>`;
        card.hidden=false;el("toolBadge").classList.add("tip-open");
        const r=button.getBoundingClientRect(),dock=el("toolDock").getBoundingClientRect();
        const top=Math.max(8,Math.min(innerHeight-card.offsetHeight-8,r.top+r.height/2-card.offsetHeight/2));
        card.style.left=Math.round(dock.right+10)+"px";card.style.top=Math.round(top)+"px";
      },250);
    });
    button.addEventListener("pointerleave",hide);
    button.addEventListener("pointerdown",hide);
  }
}
const symmetryOrder=["none","mirror","r3","r4","r6","r8","k6"];
async function toggleFullscreen(){
  const caps=bridge.getCapabilities();
  const full=caps.features.nativeFullscreen?caps.window.mode==="fullScreen":!!document.fullscreenElement;
  try{await bridge.setFullscreen(!full);}catch{}
}
const actions={
  toggle:()=>toggle(),
  step:()=>el("step").click(),
  stepBack:()=>{if(!el("stepBack").disabled)el("stepBack").click();},
  reset:()=>restart(),
  stir:()=>el("stir").click(),
  // H does exactly what the blue button does: no interface, full screen.
  zen:()=>toggleZen(true),
  fullscreen:()=>toggleFullscreen(),
  capture:()=>el("capture").click(),
  copyImage:()=>{if(!el("copyImage").hidden)el("copyImage").click();},
  shareImage:()=>{if(!el("shareImage").hidden)el("shareImage").click();},
  record:()=>{if(!el("record").disabled)el("record").click();},
  link:()=>el("share").click(),
  exportMenu:()=>exportMenu.togglePopover(),
  settings:()=>togglePanel("create"),
  renderPanel:toggleEffects,
  mediaPanel:()=>el("mediaMenu").togglePopover(),
  moveTool:()=>refreshColors({tool:"move"}),
  resetMenu:()=>el("resetMenu").togglePopover(),
  presets:()=>{popoverAnchors.set(scenes,el("presetButton"));scenes.togglePopover();},
  lab:()=>{popoverAnchors.set(el("labMenu"),el("labButton"));el("labMenu").togglePopover();},
  help:()=>credits.open?credits.close():credits.showModal(),
  undo:()=>undoEdit(),
  redo:()=>redoEdit(),
  removeElement:()=>{if(config.elements.length)removeElement();},
  vectors:()=>refreshColors({vectors:!config.vectors}),
  slower:()=>setSpeed(speedSteps[Math.max(0,speedSteps.findIndex(x=>x>=config.speed-1e-3)-1)]),
  faster:()=>setSpeed(speedSteps.find(x=>x>config.speed+1e-3)??2),
  perfMenu:()=>el("perfMenu").togglePopover(),
  deviceMenu:()=>el("deviceMenu").togglePopover(),
  smaller:()=>{refreshColors({radius:Math.max(1,(config.radius??4)-.5)});showBrushGizmo(false);},
  larger:()=>{refreshColors({radius:Math.min(12,(config.radius??4)+.5)});showBrushGizmo(false);},
  symmetry:()=>refreshColors({symmetry:symmetryOrder[(symmetryOrder.indexOf(config.symmetry)+1)%symmetryOrder.length]}),
  hue:()=>refreshColors({inkCycle:config.inkCycle===false}),
};
function runAction(name){
  const now=performance.now();
  if(now-(lastAction.get(name)??-1e9)<250)return;
  lastAction.set(name,now);
  actions[name]?.();
}
const isMac=/Mac|iPhone|iPad/.test(navigator.platform||navigator.userAgent);
// [keys, action, description]. "mod" is ⌘ on macOS and Ctrl elsewhere.
const shortcuts=[
  ["space","toggle","Pause / reprendre"],
  ["arrowright","step","Avancer d’une image (met en pause)"],
  ["arrowleft","stepBack","Reculer d’une image"],
  ["r","reset","Recommencer la scène"],
  ["b","stir","Brasser le fluide"],
  ["f11","fullscreen","Plein écran"],["f","fullscreen",null],
  ["h","zen","Plein écran sans interface (Échap pour sortir)"],
  ["mod+s","capture","Enregistrer l’image PNG"],
  ["mod+shift+c","copyImage","Copier l’image"],
  ["mod+shift+s","shareImage","Partager l’image (macOS)"],
  ["mod+shift+r","record","Démarrer ou arrêter la vidéo"],
  ["mod+shift+l","link","Copier le lien des réglages"],
  ["mod+e","exportMenu","Menu Exporter"],
  ["mod+,","settings","Réglages créatifs"],
  ["p","presets","Préréglages : scènes et variations"],
  ["l","lab","Laboratoire comparatif"],
  ["g","renderPanel","Effets"],
  ["m","mediaPanel","Son et caméra"],
  ["mod+shift+backspace","resetMenu","Réinitialiser…"],
  ["v","moveTool","Outil Déplacer : éléments, maquette, soleil"],
  ["mod+z","undo","Annuler la modification"],["mod+shift+z","redo","Rétablir la modification"],["mod+y","redo",null],
  ["delete","removeElement","Supprimer l’élément choisi, sinon le dernier posé"],["backspace","removeElement",null],
  ["a","vectors","Flèches de direction du courant"],
  ["-","slower","Ralentir le temps"],["+","faster","Accélérer le temps"],["=","faster",null],["shift++","faster",null],
  ["mod+shift+g","perfMenu","Calcul et performances (compteur IPS)"],
  ["[","smaller","Pinceau plus petit"],["]","larger","Pinceau plus grand"],
  ["y","symmetry","Symétrie suivante"],
  ["i","hue","Couleur auto du pinceau"],
  ["1-8","tool","Outils : pinceau, peigne, vortex, trou noir, jet, source, mur, gomme"],
  ["shift+?","help","Aide et raccourcis"],["f1","help",null],
  ["mod+p","toggle",null],["mod+b","stir",null],["mod+shift+h","zen",null],
];
function keyName(e){
  const parts=[];
  // AltGr (French and other layouts, for [ ] { }) reports Ctrl+Alt: not a shortcut modifier.
  const altGraph=e.getModifierState?.("AltGraph");
  if(!altGraph && (isMac?e.metaKey:e.ctrlKey))parts.push("mod");
  if(e.shiftKey && e.key.length>1 || e.shiftKey && /[a-z]/i.test(e.key) || e.key==="?")parts.push("shift");
  const key=e.key===" "?"space":e.key.toLowerCase();
  parts.push(key);
  return parts.join("+");
}
function formatKeys(keys){
  return keys.split("+").map(k=>({mod:isMac?"⌘":"Ctrl",shift:isMac?"⇧":"Maj",space:"Espace",arrowright:"→",backspace:"⌫",delete:"Suppr",f11:"F11",f1:"F1"}[k]??k.toUpperCase())).join(isMac?"":" + ");
}
for(const kbd of document.querySelectorAll("kbd[data-keys]"))kbd.textContent=formatKeys(kbd.dataset.keys);
el("shortcutList").replaceChildren(...shortcuts.filter(s=>s[2]).map(([keys,,text])=>{
  const row=document.createElement("div");const dt=document.createElement("dt");const dd=document.createElement("dd");
  for(const part of keys==="1-8"?["1 … 8"]:[formatKeys(keys)]){const k=document.createElement("kbd");k.textContent=part;dt.append(k);}
  dd.textContent=text;row.append(dt,dd);return row;
}));
window.addEventListener("keydown",e=>{
  // A key the canvas, a selection or a native control already used is not a shortcut too.
  if(e.defaultPrevented)return;
  if(e.repeat && !["[","]"].includes(e.key))return;
  if(e.target.matches?.("input:not([type=range]):not([type=checkbox]),textarea,select,[contenteditable]"))return;
  if(e.target.matches?.("input[type=range]") && /^(Arrow|Home$|End$|Page)/.test(e.key))return;
  if(e.target.matches?.("input[type=checkbox],input[type=radio]") && e.key===" ")return;
  if(e.key==="Escape"){
    // The topmost auto popover closes natively first; the gallery only after it.
    if(!document.querySelector(":popover-open:not(#scenes)") && closeGallery()){e.preventDefault();return;}
    cancelSun();
    if(selected){selected=null;drawMarks();}
    if(document.body.classList.contains("zen"))toggleZen();
    return;
  }
  if(credits.open && e.key!=="?" && e.key!=="F1")return;
  const name=keyName(e);
  // Digits by physical key, so AZERTY's unshifted & é " ' ( - è _ also work.
  const digit=/^(Digit|Numpad)([1-8])$/.exec(e.code??"");
  if(digit && !e.ctrlKey && !e.metaKey && !e.altKey){
    e.preventDefault();refreshColors({tool:toolOrder[Number(digit[2])-1]});return;
  }
  // In the native window, F11 (⌃⌘F on macOS) belongs to the system's full-screen menu item.
  if(bridge.isNative && (name==="f11" || name==="mod+shift+f"))return;
  // Ctrl/⌘+R reloads a browser page; only the native window treats it as "restart".
  if(name==="mod+r" && bridge.isNative){e.preventDefault();runAction("reset");return;}
  const match=shortcuts.find(([keys])=>keys===name);
  if(!match)return;
  // Buttons keep Space and Enter for themselves.
  if(name==="space" && e.target.matches?.("button,summary,a"))return;
  e.preventDefault();
  runAction(match[1]);
});
// Reset: everything back to a first launch, the settings only, or the simulation.
const resetMenu=el("resetMenu");

function sceneAgain(){
  if(experiment){el("experiment").dispatchEvent(new Event("change"));return;}
  scenes.querySelector('[data-scene="'+config.scene+'"]').click();
}
el("resetSettingsOnly").onclick=()=>{
  resetMenu.hidePopover();
  refreshColors.resetDefaults();appearance=null;baseValues={};el("looks").value="";
  sceneAgain();drawMarks();
};
el("resetSimulation").onclick=()=>{resetMenu.hidePopover();restart();};
el("resetToPreset").onclick=()=>{
  resetMenu.hidePopover();
  if(!appearance || !Object.hasOwn(looks,appearance))return;
  el("looks").value=appearance;
  el("looks").dispatchEvent(new Event("change"));
};
resetMenu.addEventListener("toggle",e=>{
  if(e.newState==="open")el("resetToPreset").disabled=!appearance||!Object.hasOwn(looks,appearance);
});
el("resetEverything").onclick=()=>{
  resetMenu.hidePopover();
  take.cancel();replayElements=null;
  loopExportController?.abort();
  if(recording?.recorder.state==="recording")recording.recorder.stop();
  audio.stop();autoVj.reset();syncAutoVjHud(autoVj.getState());showAudio();
  setCameraEnabled(false);
  solver?.setPhoto(null);projectPhoto=null;el("clearPhoto").disabled=true;syncLabWarn();
  config.elements=[];config.wallStrokes=[];config.wallVersion++;selected=null;hovered=null;
  cancelSun();
  if(document.body.classList.contains("zen"))toggleZen();
  try{for(const key of [navigationKey,"sillage.export.v1","sillage.cameraHud.v1",glassKey])localStorage.removeItem(key);}catch{}
  Object.assign(exportPrefs,{videoQuality:"high",videoFps:"60",loopDuration:"6",aspect:"full"});syncCropGuide();
  timeline=createEmptyTimeline(6);timelineTime=0;timelinePlaying=false;timelineOwner=null;solver?.clearBookmark?.();
  el("tlBookmarkLoad").textContent="↺ Retrouver";syncTimelineUi();
  hudOn.clear();for(const key of ["vectors","shapes","hud"])hudOn.add(key);showHudChips();
  applyGlass(glassDefault);
  refreshColors.resetDefaults();
  appearance=null;baseValues={};el("experiment").value="";setExperiment(null);
  // The look a new profile starts on.
  el("looks").value="silk";el("looks").dispatchEvent(new Event("change"));
  if(paused)toggle();
  showTake();drawMarks();forgetEdits();bridge.haptic("impact","medium");
};
// Liquid glass behind the menus, or opaque panels that spare the GPU the blur.
const glassKey="sillage.glass.v1";
const glassDefault=!matchMedia("(prefers-reduced-transparency: reduce)").matches;
function applyGlass(on){document.body.classList.toggle("solid-ui",!on);el("liquidGlass").checked=on;}
{
  let on=glassDefault;
  try{const saved=localStorage.getItem(glassKey);if(saved!==null)on=saved==="1";}catch{}
  applyGlass(on);
}
el("liquidGlass").onchange=e=>{applyGlass(e.target.checked);try{localStorage.setItem(glassKey,e.target.checked?"1":"0");}catch{}};
el("surprise").onclick=()=>{
  const keys=Object.keys(looks).filter(k=>k!==appearance);
  const look=keys[Math.floor(Math.random()*keys.length)];
  el("looks").value=look;el("looks").dispatchEvent(new Event("change"));
  refreshColors({phase:Math.floor(Math.random()*360),curl:look==="karman"?0:4+Math.floor(Math.random()*12),film:look==="silk"?.85:0});
};
// C2 · Directed Variations (A Color, B Light, C Motion) with lockable groups and 1-step Ctrl+Z undo.
// The three trials start from the same scene: choosing one replaces the previous one, and
// choosing it again returns to the scene as it was.
let variationSeed=1,variationBase={},variationActive=null;
function lockedVariationKeys(){
  const keys=[];
  if(el("lockVarColor")?.checked)keys.push("palette","phase","saturation","smokeTint","mpmBifluidTheme");
  if(el("lockVarLight")?.checked)keys.push("sunX","sunY","exposure","bloom","smokeShadow","smokeDensity");
  if(el("lockVarMotion")?.checked)keys.push("curl","drag","symmetry","mpmGravity","mpmStiffness");
  return keys;
}
function renderVariations(){
  const grid=el("variationsGrid");
  if(!grid)return;
  const list=generateVariations(config,variationSeed,lockedVariationKeys());
  variationActive=null;
  variationBase=Object.fromEntries(list.flatMap(item=>Object.keys(item.patch)).map(key=>[key,config[key]]));
  grid.replaceChildren(...list.map(item=>{
    const btn=document.createElement("button");
    btn.type="button";btn.className="var-card";btn.dataset.variation=item.id;
    btn.innerHTML=`<strong>${item.label}</strong><small>${item.summary}</small>`;
    btn.title=item.blurb;btn.setAttribute("aria-pressed","false");
    btn.disabled=!Object.keys(item.patch).length;
    btn.onclick=()=>{
      if(!Object.keys(item.patch).length)return;
      commitEdit(true);
      variationActive=variationActive===item.id?null:item.id;
      refreshColors({...variationBase,...(variationActive?item.patch:{})});commitEdit(true);dirty=true;
      for(const card of grid.children)card.setAttribute("aria-pressed",String(card.dataset.variation===variationActive));
    };
    return btn;
  }));
}
el("variationsToggle").onclick=()=>{
  const panel=el("variationsPanel");
  const open=panel.hidden;
  panel.hidden=!open;
  el("variationsToggle").setAttribute("aria-expanded",String(open));
  if(open)renderVariations();
};
el("variationsRoll").onclick=()=>{variationSeed=(variationSeed+1)&0x7fffffff;renderVariations();};
for(const id of ["lockVarColor","lockVarLight","lockVarMotion"])el(id).onchange=renderVariations;

// C3 · Partition temporelle (Timeline 4/6/8 s): keyframes for light, density, and phase, saved in projects.
let timeline=createEmptyTimeline(6);
let timelineTime=0;
let timelinePlaying=false;
// A partition belongs to the scene it was written on: elsewhere it sleeps, keys kept.
let timelineOwner=null;
const compositionKey=()=>config.scene+"/"+(appearance??"");
function timelineHasKeys(){return timeline.tracks.some(tr=>tr.keys.length>0);}
function timelineApplies(){return timelineHasKeys()&&timelineOwner===compositionKey();}
// Stopping, or leaving the keys, keeps the image exactly as it is shown.
function stopTimeline(){
  if(!timelinePlaying)return;
  timelinePlaying=false;
  if(timelineApplies())refreshColors(evaluateTimeline(timeline,timelineTime));
}
function syncBookmarkUi(){
  const saveBtn=el("tlBookmarkSave"),loadBtn=el("tlBookmarkLoad");
  if(!saveBtn||!loadBtn)return;
  const blocker=historyBlocker();
  saveBtn.disabled=!!blocker || !solver;
  saveBtn.title=blocker?`Garder l’instant · ${blocker}`:"Mémoriser l’état exact du fluide à cet instant";
  const has=!blocker && !!solver?.hasBookmark?.();
  loadBtn.disabled=!has;
}
function showTimelineTime(){
  const dur=timeline.duration,seconds=v=>v.toFixed(2).replace(".",",");
  el("tlScrub").value=timelineTime.toFixed(2);paintRange(el("tlScrub"));
  el("tlTime").textContent=`${seconds(timelineTime)} / ${seconds(dur)} s`;
  el("tlTracks").style.setProperty("--head",(timelineTime/dur*100).toFixed(2)+"%");
}
function seekTimeline(t){
  timelineTime=Math.max(0,Math.min(timeline.duration,t));
  if(timelineApplies()){refreshColors(evaluateTimeline(timeline,timelineTime));dirty=true;}
  showTimelineTime();
}
function syncTimelineUi(){
  const dur=timeline.duration;
  el("tlDuration").value=String(dur);
  el("tlScrub").max=String(dur);
  showTimelineTime();
  const has=timelineHasKeys(),asleep=has&&!timelineApplies();
  el("tlPlay").textContent=timelinePlaying?"■ Arrêter":"▶ Lire";
  el("tlPlay").disabled=!timelineApplies();el("tlClear").disabled=!has;
  el("tlHint").textContent=asleep?"Ces clés appartiennent à une autre scène : elles y restent en veille. « + Clé ici » commence une partition pour celle-ci."
    :has?"Une clé : cliquer pour y aller, Suppr ou double-clic pour l’effacer."
    :"Réglez la lumière, la densité ou la phase, puis « + Clé ici ». Avancez dans le temps et recommencez.";
  el("tlTracks").classList.toggle("asleep",asleep);
  el("tlPlay").setAttribute("aria-pressed",String(timelinePlaying));
  syncBookmarkUi();
  const box=el("tlTracks");
  const fr=v=>v.toFixed(2).replace(".",",");
  box.replaceChildren(...timeline.tracks.map(tr=>{
    const row=document.createElement("div");row.className="tl-track";
    const lbl=document.createElement("span");lbl.textContent=tr.label;
    const lane=document.createElement("div");lane.className="tl-lane";
    lane.onclick=e=>{const r=lane.getBoundingClientRect();seekTimeline((e.clientX-r.left)/r.width*dur);};
    for(const k of tr.keys){
      const dot=document.createElement("button");dot.type="button";dot.className="tl-key";
      dot.style.left=(k.t/dur*100).toFixed(2)+"%";
      dot.title=`${tr.label} à ${fr(k.t)} s : ${fr(k.v)}`;
      dot.setAttribute("aria-label",dot.title);
      const remove=()=>{timeline=removeKeyframe(timeline,tr.key,k.t);if(!timelineHasKeys())timelinePlaying=false;syncTimelineUi();};
      dot.onclick=e=>{e.stopPropagation();seekTimeline(k.t);};
      dot.ondblclick=e=>{e.stopPropagation();remove();};
      dot.onkeydown=e=>{if(e.key!=="Delete"&&e.key!=="Backspace")return;e.preventDefault();e.stopPropagation();remove();el("tlScrub").focus();};
      lane.append(dot);
    }
    row.append(lbl,lane);return row;
  }));
}
el("timelineButton").onclick=()=>{
  const drawer=el("timelineDrawer");
  const open=drawer.hidden;
  drawer.hidden=!open;
  el("timelineButton").setAttribute("aria-expanded",String(open));
  if(open)syncTimelineUi();
};
el("tlClose").onclick=()=>{el("timelineDrawer").hidden=true;el("timelineButton").setAttribute("aria-expanded","false");};
el("tlDuration").onchange=()=>{
  const d=Number(el("tlDuration").value)||6;
  timeline={duration:d,tracks:timeline.tracks.map(tr=>({...tr,keys:tr.keys.filter(k=>k.t<=d)}))};
  timelineTime=Math.min(timelineTime,d);
  if(!timelineHasKeys())timelinePlaying=false;
  syncTimelineUi();
};
el("tlScrub").oninput=()=>{
  seekTimeline(el("tlScrub").valueAsNumber);
};
el("tlPlay").onclick=()=>{
  if(timelinePlaying)stopTimeline();
  else if(timelineApplies()){timelinePlaying=true;if(paused)toggle();}
  syncTimelineUi();
};
el("tlAddKey").onclick=()=>{
  // Keys of another scene are replaced only when this one gets its own first key.
  if(!timelineApplies()){timeline=createEmptyTimeline(timeline.duration);timelineOwner=compositionKey();}
  // While it plays, a key holds what is on screen, not the settings underneath.
  const shown=timelinePlaying?{...config,...evaluateTimeline(timeline,timelineTime)}:config;
  for(const tr of timeline.tracks){
    const val=shown[tr.key];
    if(typeof val==="number" && Number.isFinite(val))timeline=upsertKeyframe(timeline,tr.key,timelineTime,val);
  }
  syncTimelineUi();
};
el("tlLighthouse").onclick=()=>{
  if(appearance!=="panache"){el("looks").value="panache";el("looks").dispatchEvent(new Event("change"));}
  timeline=buildLighthouseTimeline();timelineOwner=compositionKey();
  timelineTime=0;
  timelinePlaying=true;
  if(paused)toggle();
  syncTimelineUi();
};
el("tlClear").onclick=()=>{timeline=createEmptyTimeline(timeline.duration);timelinePlaying=false;timelineTime=0;syncTimelineUi();};
el("tlBookmarkSave").onclick=()=>{
  if(!solver||historyBlocker())return;
  if(solver.saveBookmark({simClock,waveClock,timelineTime})){
    el("tlBookmarkLoad").textContent=`↺ ${simClock.toFixed(1).replace(".",",")} s`;
  }
  syncBookmarkUi();
};
el("tlBookmarkLoad").onclick=()=>{
  if(!solver||historyBlocker())return;
  const meta=solver.restoreBookmark();
  if(meta){
    simClock=meta.simClock??simClock;waveClock=meta.waveClock??waveClock;
    if(Number.isFinite(meta.timelineTime))timelineTime=meta.timelineTime;
    dirty=true;syncTimelineUi();
  }else{
    el("tlBookmarkLoad").textContent="↺ Retrouver";
    syncBookmarkUi();
  }
};
// Projects: the whole composition in one file (scene, look or lab, settings, elements, walls and
// the imported photo), unlike the share link which only carries settings. The camera stream and
// permissions are never saved. A file is validated completely before anything on screen changes.
function projectData(){
  const mine=experiment?.own?{param:experiment.param,valueA:experiment.valueA,valueB:experiment.valueB}:null;
  const tl=timelineApplies()?timeline:null;
  return buildProjectPayload({
    name:el("sceneTitle").textContent,scene:config.scene,look:appearance||null,lab:el("experiment").value||null,
    mine,timeline:tl,values:refreshColors.snapshot(),elements:config.elements,walls:config.wallStrokes,photo:projectPhoto
  });
}
function validateProject(p){
  return validateProjectData(p,{looks,experiments,elementLabels,maxElements,mineChoices});
}
async function applyProject(p){
  // Decode the photo first: a broken image must not leave a half-applied project.
  let bitmap=null;
  if(p.photo){const blob=await (await fetch(p.photo)).blob();bitmap=await createImageBitmap(blob);}
  if(p.lab==="mine" && p.mine){
    setExperiment(null);el("experiment").value="";
    if(p.look){el("looks").value=p.look;el("looks").dispatchEvent(new Event("change"));}
    else scenes.querySelector('[data-scene="'+p.scene+'"]').click();
    refreshColors.restore(p.values);
    config.elements=cloneElements(p.elements);
    config.wallStrokes=p.walls;config.wallVersion++;
    el("mineParam").value=p.mine.param;fillMineValues();
    startMine(p.mine.param,p.mine.valueA,p.mine.valueB);
  }else{
    if(p.lab){el("experiment").value=p.lab;el("experiment").dispatchEvent(new Event("change"));}
    else if(p.look){el("looks").value=p.look;el("looks").dispatchEvent(new Event("change"));}
    else scenes.querySelector('[data-scene="'+p.scene+'"]').click();
    refreshColors.restore(p.values);
    config.elements=cloneElements(p.elements);
    config.wallStrokes=p.walls;config.wallVersion++;
  }
  selected=null;hovered=null;
  timeline=p.timeline?{duration:p.timeline.duration,tracks:p.timeline.tracks.map(tr=>({...tr,keys:tr.keys.map(k=>({...k}))}))}:createEmptyTimeline(6);
  timelineTime=0;timelinePlaying=false;timelineOwner=p.timeline?compositionKey():null;
  if(!el("timelineDrawer").hidden)syncTimelineUi();
  if(bitmap){await keepProjectPhoto(bitmap);solver?.setPhoto(bitmap);bitmap.close();el("clearPhoto").disabled=false;syncLabWarn();}
  else{solver?.setPhoto(null);projectPhoto=null;el("clearPhoto").disabled=true;syncLabWarn();}
  restart();drawMarks();rememberView();forgetEdits();
}
el("saveProject").onclick=async()=>{
  el("exportMenu").hidePopover?.();
  const data=JSON.stringify(projectData());
  const name=(el("sceneTitle").textContent||"projet").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^\w-]+/g,"-").toLowerCase();
  const blob=new Blob([data],{type:"application/json"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`${name}.sillage.json`;
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000);
};
el("openProject").onclick=()=>{el("exportMenu").hidePopover?.();el("projectFile").click();};
el("recoverProject").onclick=async()=>{
  el("exportMenu").hidePopover?.();
  const snap=await loadRecoverySnapshot(sessionId);
  if(!snap){window.alert("Aucune récupération locale disponible.");return;}
  const problem=validateProject(snap);
  if(problem){window.alert("Récupération impossible : "+problem);return;}
  try{await applyProject(snap);}catch(error){window.alert("Récupération impossible : "+error.message);}
};
async function openProjectFile(file){
  if(!file)return;
  let data;
  try{data=JSON.parse(await file.text());}catch{window.alert("Projet non ouvert : le fichier n’est pas lisible (JSON invalide). Votre travail en cours est intact.");return;}
  const problem=validateProject(data);
  if(problem){window.alert("Projet non ouvert : "+problem+" Votre travail en cours est intact.");return;}
  try{await applyProject(data);}
  catch(error){window.alert("Projet non ouvert : l’image jointe est illisible ("+error.message+"). Votre travail en cours est intact.");}
}
el("projectFile").onchange=e=>{openProjectFile(e.target.files[0]);e.target.value="";};
window.__sillageProject={data:projectData,open:p=>{const problem=validateProject(p);if(problem)throw Error(problem);return applyProject(p);}};
el("share").onclick=async()=>{
  const url=new URL(location.href);
  url.hash=new URLSearchParams({atelier:JSON.stringify({scene:config.scene,lab:el("experiment").value,values:refreshColors.snapshot()})});
  try{
    const res=await bridge.shareLink({title:"Sillage — "+el("sceneTitle").textContent,text:"Réglages Sillage",url:url.href});
    flashLabel(el("share"),res?.action==="shared"?"Lien partagé":"Lien copié");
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
// Optional engines that failed to build stay inert; say so instead of showing a silent scene.
const engineNames={swarm:["swarm","l’Essaim"],rd:["rdEnabled","la réaction-diffusion"],physarum:["physarum","le Physarum"],mpm:["mpmEnabled","la matière MPM"],petals:["petalsEnabled","les pétales"],pour:["pourEnabled","la Coulée"],rigids:["rigidsEnabled","les corps rigides"],ribbons:["ribbonsEnabled","les rubans"],waves:["wavesEnabled","les ondes"],lightning:["lightningEnabled","les arcs électriques"]};
// Shown when even three steps per image cannot keep the tunnel in real time.
function syncTunnelBehind(){
  const on=tunnelBehindShown?tunnelBehind>.3:tunnelBehind>.6;
  if(on===tunnelBehindShown)return;
  tunnelBehindShown=on;
  el("aeroBehind").hidden=!on;
}
function syncEngineNotice(){
  const notice=el("engineNotice");if(!notice||!solver?.unavailable)return;
  const missing=solver.unavailable();
  const names=Object.entries(engineNames).filter(([engine,[flag]])=>missing[engine]&&config[flag]).map(([,[,label]])=>label);
  if(names.length){
    notice.hidden=false;
    notice.textContent="Indisponible sur ce navigateur : "+names.join(", ")+". Le reste de la scène fonctionne.";
    return;
  }
  // A short wait needs no message.
  if(holdSince && performance.now()-holdSince>250){notice.hidden=false;notice.textContent="Préparation de la scène…";return;}
  const st=solver.getStrokeStats?.();
  if(st && st.droppedGroups>0){
    const msg=`Limite de ${st.capacity} traits atteinte (${st.emitted}/${st.requested}) : réduisez les dents du peigne ou la symétrie.`;
    notice.hidden=false;
    if(msg!==syncEngineNotice.lastWarn){notice.textContent=msg;syncEngineNotice.lastWarn=msg;}
    return;
  }
  syncEngineNotice.lastWarn="";
  notice.hidden=true;
}
function failure(message){
  if(failed)return;
  failed=true;
  const box=el("failure"),lost=/^Périphérique graphique perdu/.test(message),noGpu=/^(WebGPU est indisponible|Aucun adaptateur)/.test(message);
  box.replaceChildren();
  const title=document.createElement("b");
  title.textContent=lost?"La carte graphique a interrompu Sillage.":noGpu?"Ce navigateur ne peut pas lancer la simulation.":"Le moteur de simulation s’est arrêté.";
  const help=document.createElement("p");
  help.textContent=lost?"Cela arrive après une veille, un changement d’écran ou une surcharge du pilote. Recharger relance l’atelier ; vos réglages sont conservés."
    :noGpu?"Sillage a besoin de WebGPU : utilisez une version récente de Chrome, Edge ou Safari, et vérifiez que l’accélération matérielle est activée."
    :"Recharger relance l’atelier avec vos réglages. Si l’erreur revient, copiez le diagnostic pour le signaler.";
  const details=document.createElement("details");
  const summary=document.createElement("summary");summary.textContent="Détails techniques";
  const pre=document.createElement("pre");pre.textContent=message;
  details.append(summary,pre);
  const actions=document.createElement("div");actions.className="failure-actions";
  const retry=document.createElement("button");retry.className="glass";retry.textContent="Réessayer";retry.onclick=()=>location.reload();
  const copy=document.createElement("button");copy.className="glass";copy.textContent="Copier le diagnostic";
  copy.onclick=async()=>{
    const report=["Sillage · diagnostic",new Date().toISOString(),navigator.userAgent,"GPU : "+(solver?.adapter??"inconnu"),"Scène : "+el("sceneTitle").textContent,"",message].join("\n");
    try{await navigator.clipboard.writeText(report);copy.textContent="Copié";}catch{pre.textContent=report;details.open=true;copy.textContent="Sélectionnez le texte ci-dessus";}
  };
  actions.append(retry,copy);
  box.append(title,help,details,actions);box.hidden=false;
  document.body.classList.add("engine-failed");
  el("state").textContent="INDISPONIBLE";el("fps").textContent="Arrêt";
  document.querySelectorAll("button:not(#creditsButton, #credits button, #failure button),input,select").forEach(control=>control.disabled=true);
  window.nsh?.postMessage("Erreur WebGPU");
}
let lastEditCheck=0;
// One image while the chosen scene compiles: the previous one, still under the pointer.
async function holdScene(now){
  holdSince||=now;
  const wanted=experiment?comparisonConfig(config,experiment,false):config;
  const compiling=[solver.prepare(wanted)];
  if(experiment)compiling.push(secondarySolver.prepare(comparisonConfig(config,experiment,true)));
  for(const work of compiling)work.catch(error=>failure(error.message));
  syncEngineNotice();
  if(experiment||paused||!lastLive||!solver.isReady(lastLive))return;
  const dt=Math.min((now-(previous||now-16.67))/1000,1/30)*config.speed;
  if(now-lastInput>70){config.brush[2]=0;config.brush[3]=0;}
  solver.frame({...lastLive,brush:config.brush,brushStart:config.brushStart,drawing:activePointer!==null,contacts:[]},dt,false);
  config.brushStart=lastPoint;
  await solver.ready();
}
async function tick(now){
  if(failed)return;
  try{
    // Edits are serialised only after something may have changed (marks redrawn, walls painted,
    // a gesture in progress): an idle studio does no JSON work at all.
    if(config.wallVersion!==editWallVersion){editWallVersion=config.wallVersion;editHint=true;}
    if((editHint||edits.pending!==null) && now-lastEditCheck>280){
      lastEditCheck=now;
      editHint=activePointer!==null||wallPointer!==null||!!dragging||!!placing;
      commitEdit();
    }
    if(experiment&&!secondarySolver){
      const started=performance.now();
      secondarySolver=await makeSolver(secondary,failure,{config:comparisonConfig(config,experiment,true),onEngine:syncEngineNotice});
      secondaryOpenMs=performance.now()-started;
    }
    if(!offline&&!sceneReady()){
      await holdScene(now);
      previous=now;requestAnimationFrame(tick);return;
    }
    if(holdSince){holdSince=0;syncEngineNotice();}
    if(!offline&&(!paused||dirty||reset||take.playing)){
      const elapsed=(now-(previous||now-16.67))/1000;
      let dt=reset?0:stepOnce?1/60:paused?0:Math.min(elapsed,1/30)*config.speed;
      config.singleStep=stepOnce;
      config.drawing=pulse||activePointer!==null||!!stirring||wanderActive();
      if(now-lastInput>70){config.brush[2]=0;config.brush[3]=0;}
      config.contacts=[...touches.values()];
      for(const touch of config.contacts)if(now-touch.at>70)touch.force=[0,0];
      advanceJets(dt);advanceStir(dt);advanceWander(dt);advanceWaves(dt);
      const sound=audio.sample(dt);
      if(sound.active)autoVj.feedSpectrum(audio.spectrum(40));
      const vj=autoVj.update(sound,dt,now,{
        enabled:!!config.autoVj && !take.playing && !experiment,
        intensity:config.vjIntensity??1,
        autoScene:config.vjAutoScene!==false,
        autoPalette:config.vjAutoPalette!==false,
        autoSymmetry:config.vjAutoSymmetry!==false,
        autoBursts:config.vjAutoBursts!==false,
        config
      });
      syncAutoVjHud(vj.state);
      let overrides=audioModulation(config,sound);
      if(config.autoVj && !take.playing && !experiment){
        if(vj.overrides)overrides=overrides?{...overrides,...vj.overrides}:vj.overrides;
        if(vj.burst && dt>0)burst(vj.burst.count,vj.burst.strength);
        if(vj.switchPalette)refreshColors({palette:vj.switchPalette});
        if(vj.switchSymmetry)refreshColors({symmetry:vj.switchSymmetry});
        if(vj.switchLook && Object.hasOwn(looks,vj.switchLook)){
          el("looks").value=vj.switchLook;
          el("looks").dispatchEvent(new Event("change"));
        }
      }else if(sound.onset && config.audioBursts && dt>0 && !take.playing){
        burst(2+Math.round(3*sound.bass),120+160*sound.bass);
      }
      if(take.playing && !reset){
        const step=take.next();
        if(step){
          if(step.elements)replayElements=step.elements;
          dt=step.dt;
          overrides={drawing:step.drawing,brush:step.brush,brushStart:step.brushStart,contacts:step.contacts,
            pressure:step.pressure,tilt:step.tilt,eraser:!!step.eraser,barrel:!!step.barrel,tool:step.tool,symmetry:step.symmetry,elements:replayElements??[],...step.modulation};
        }else{replayElements=null;showTake();}
      }
      let timelinePatch=null;
      if(timelinePlaying && timelineHasKeys() && !timelineApplies()){timelinePlaying=false;syncTimelineUi();}
      if(timelinePlaying && timelineApplies() && !take.playing && !reset){
        timelineTime=(timelineTime+dt)%timeline.duration;
        timelinePatch=evaluateTimeline(timeline,timelineTime);
        overrides=overrides?{...overrides,...timelinePatch}:timelinePatch;
        if(!el("timelineDrawer").hidden)showTimelineTime();
      }
      const live=overrides?{...config,...overrides}:config;
      // A take also keeps what the partition was playing, or its replay would lose the light.
      const heard=take.playing?null:audioModulation(config,sound);
      take.capture(live,dt,timelinePatch?{...heard,...timelinePatch}:heard);
      if(camera){const frame=camera.grab();if(frame){solver.setCamera(frame);cameraHud.analyse(frame);}}
      if(sound.active){
        drawSpectrum(dt||1/60);
        el("meterBass").style.width=Math.round(sound.bass*100)+"%";el("meterMid").style.width=Math.round(sound.mid*100)+"%";el("meterHigh").style.width=Math.round(sound.high*100)+"%";
      }
      if(config.volume25d){
        // Smoothing follows wall-clock frame time, so the tilt eases the same when paused or slowed.
        const frameTime=Math.max(0,(now-(previous||now-16.67))/1000);
        const k=1-Math.exp(-Math.min(0.05,frameTime||1/60)*8);
        const tx=config.volumeParallax?camParTarget[0]:0, ty=config.volumeParallax?camParTarget[1]:0;
        camParCurr[0]+=(tx-camParCurr[0])*k; camParCurr[1]+=(ty-camParCurr[1])*k;
        live._camYaw=Math.max(-32,Math.min(32,(config.volumeTiltX??0)+camParCurr[0]));
        live._camPitch=Math.max(-32,Math.min(32,(config.volumeTiltY??0)+camParCurr[1]));
      }else{
        camParCurr[0]*=0.85; camParCurr[1]*=0.85;
        live._camYaw=0; live._camPitch=0;
      }
      lastLive=experiment?null:{...live};
      if(experiment){
        solver.frame(comparisonConfig(live,experiment,false),dt,reset);
        secondarySolver.frame(comparisonConfig(live,experiment,true),dt,reset);
        simClock+=dt;
      }else{
        // The wind tunnel steps at a fixed 1/60 s. Semi-Lagrangian transport
        // diffuses a little at every step, so at 165 Hz the effective Reynolds
        // number drops and the von Kármán street dies out; a fixed step keeps
        // the measured coefficients independent of the display rate.
        // On a slow display (30 Hz, 45 Hz…) the tunnel catches up with up to
        // three silent steps per image, so the flow keeps real time; past that
        // it slows down rather than piling up work.
        let steps=1;
        if(live.tunnel&&live.obstacle!=="none"&&!take.playing&&dt>0){
          // The tunnel owes the full elapsed time, not the 1/30 s cap of other scenes.
          const owed=tunnelLag+(stepOnce?1/60:Math.min(elapsed,.25)*config.speed);
          tunnelLag=Math.min(owed,4/60);
          steps=Math.min(3,Math.floor((tunnelLag+1e-4)*60));
          tunnelLag=Math.max(0,tunnelLag-steps/60);
          dt=steps?1/60:0;
          // Time dropped by the cap is time the tunnel could not simulate.
          tunnelBehind=tunnelBehind*.95+(owed>4/60+1e-4?.05:0);
          if(!steps)steps=1;
        }else{tunnelLag=0;tunnelBehind=0;}
        syncTunnelBehind();
        for(let i=0;i<steps;i++){
          const last=i===steps-1;
          // Keeps the state before simulated steps for the step-back button:
          // every step taken by hand, otherwise one every 1/30 s.
          if(dt>0 && !reset && !take.playing && !historyBlocker() && (stepOnce || simClock-lastSnapshot>=1/30-1e-6)){
            if(solver.snapshot({simClock,waveClock}))lastSnapshot=simClock;
          }
          // Brush strokes and touches belong to the image, not to each step.
          solver.frame(last?live:{...live,drawing:false,contacts:[]},dt,reset,{render:last});
          reset=false;
          simClock+=dt;
          // Loads at 15 Hz: enough for a wake that sheds about once a second.
          if(dt>0 && aeroWanted() && ++aeroTick%4===0){
            const t=simClock;
            solver.aero()?.then(result=>updateAero(result,t));
          }
        }
      }
      syncOrb();
      if(solver.getStrokeStats?.().droppedGroups>0 || syncEngineNotice.lastWarn)syncEngineNotice();
      if(!el("timelineDrawer").hidden)syncBookmarkUi();
      if(outputSubscribers>0){
        if(config.drawing || config.contacts.length || overrides)broadcastOutputGesture(overrides);
        if(now-lastOutputSync>1000){lastOutputSync=now;broadcastOutputState(false);}
      }
      if(recording)composite(recording.target);
      if(camera)cameraHud.draw(hudOn,hudOn.has("fluid")?canvas:null,config.cameraGain??1);
      if(pendingCapture){pendingCapture=false;exportFrame();}
      if(pendingThumb){const done=pendingThumb;pendingThumb=null;done(thumbnailOf(composite(newComposite())));}
      if(pendingCopyImage){
        pendingCopyImage=false;
        bridge.copyImage(composite(newComposite())).then(()=>flashLabel(el("copyImage"),"Image copiée")).catch(()=>flashLabel(el("copyImage"),"Copie refusée"));
      }
      if(pendingShareImage){
        pendingShareImage=false;
        bridge.shareImage(composite(newComposite()),"Sillage — "+el("sceneTitle").textContent)
          .then(result=>flashLabel(el("shareImage"),result?.action==="shared"?"Image partagée":"Partage annulé"))
          .catch(()=>flashLabel(el("shareImage"),"Partage impossible"));
      }
      reset=false;stepOnce=false;dirty=false;pulse=false;
      config.brushStart=lastPoint;
      for(const [id,touch] of touches){touch.start=touch.end;if(touch.released)touches.delete(id);}
      if(experiment)await Promise.all([solver.ready(),secondarySolver.ready()]);else await solver.ready();
      // The first image is out: the other scenes compile in the background.
      if(!warmed){warmed=true;solver.warmUp();}
    }
    previous=now;
    if(!paused)frames++;
    if(now-windowStart>=800){
      el("fps").innerHTML=(paused?"—":Math.round(frames*1000/(now-windowStart)))+'<span class="unit"> IPS</span>';
      el("perfFps").textContent=paused?"pause":String(Math.round(frames*1000/(now-windowStart)));
      const gpu=solver.getGpuTiming?.();
      if(gpu?.supported && gpu.samples>0){
        el("qualityGpu").textContent=`${gpu.simMs.toFixed(2)} · ${gpu.pressureMs.toFixed(2)} · ${gpu.renderMs.toFixed(2)} · ${gpu.postMs.toFixed(2)} ms`;
        el("perfGpu").textContent=`${gpu.frameMs.toFixed(2)} ms`;
      }else if(!gpu?.supported){el("perfGpu").textContent="non mesuré";el("qualityGpu").textContent="non mesuré";}
      // History copies are GPU work the timer does not see: report their memory beside it.
      const historyMiB=(solver.historyBytes?.()??0)/2**20;
      el("perfHistory").textContent=historyMiB?`${historyMiB.toLocaleString("fr-FR",{maximumFractionDigits:0})} Mio`:"aucune";
      if(take.playing||take.recording)showTake();
      syncStepBack();
      renderAero();
      if(recording){const t=Math.floor((now-recording.started)/1000);el("recTime").textContent=Math.floor(t/60)+":"+String(t%60).padStart(2,"0");}
      windowStart=now;frames=0;
    }
    requestAnimationFrame(tick);
  }catch(e){failure(e.message);}
}
try{
  solver=await makeSolver(canvas,failure,{config,onEngine:syncEngineNotice});
  window.__sillage={get solver(){return solver;},get config(){return config;},get simClock(){return simClock;},get secondary(){return {alive:!!secondarySolver,openMs:secondaryOpenMs,solver:secondarySolver};},get experiment(){return experiment;},restart};
  document.querySelector(".engine").title=solver.adapter;el("perfAdapter").textContent=solver.adapter;
  bridge.setGpuCapabilities(solver.gpuInfo);
  el("hdrNote").textContent=solver.hdrCapable()?"Écran HDR détecté : les hautes lumières dépassent le blanc SDR.":"Aucun écran HDR détecté : la sortie reste identique en SDR.";
  showTake();drawMarks();
  syncEngineNotice();
  showState();windowStart=performance.now();requestAnimationFrame(tick);
}catch(e){failure(e.message);}

