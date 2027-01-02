import {experiments, looks, comparisonConfig} from "./experiments.js";
import { bindEffects } from "./effects.js";
import { setupSettings } from "./settings.js";
import { makeSolver, qualityProfiles, showsBrushColour, canShowBrushColour, combsPour } from "./solver.js";
import { makeAudio, audioModulation, makeGestureTake, validTake, startCamera, probeHardwareVideo } from "./studio.js";
import { makeCameraHud, hudLayers } from "./camera-hud.js";
import { paintRange } from "./settings.js";
import { maxElements, cyclingTint, hexToRgb } from "./strokes.js";
import { createBridge } from "./bridge.js";
import { obstaclePlacement, obstacleShapes, modelPreview } from "./obstacles.js";
import { makeAutoVj } from "./autovj.js";
import { makeExports } from "./export-menu.js";
import { makeOutputLink } from "./output-link.js";
import { domainView, paletteFromPixels, LAB_GUIDED_TRACKS, formatMeasurementsCsv } from "./contracts.js";
import { makeGallery } from "./gallery.js";
import { makeTrials } from "./trials.js";
import { makeLabCurve } from "./lab-curve.js";
import { makeTimeline } from "./timeline.js";
import { makeSceneMenu } from "./scene-menu.js";
import { makeObjectMenu } from "./object-menu.js";
import { cloneElements, elementsInView, buildProjectPayload, validateProjectData, saveRecoverySnapshot, loadRecoverySnapshot } from "./project-io.js";

const el = id => document.getElementById(id);
// One id per page load: recovery tells this session's work from the previous one's.
const sessionId = Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const canvas = document.querySelector("canvas");

const config = {scene:0, viewSpan:1, drawing:false, brush:[0.5,0.5,0,0], brushStart:[0.5,0.5], wallStrokes:[], wallVersion:0, elements:[], pressure:1, tilt:[0,0]};
let paused=false, offline=false, reset=true, dirty=true, failed=false, solver, activePointer=null, pulse=false;
let lastInput=0, lastPoint=[0.5,0.5], previous=0, frames=0, windowStart=0;
let stirring=null, stirCount=0, stepOnce=false, jets=[];
const touches=new Map();
const audio=makeAudio();
const effects=bindEffects("sillage.effects",()=>!paused&&!offline&&!failed&&!audio.state.active&&!experiment);
// Move tool and element marks: selection, hover and the drag in progress.
let placing=null, selected=null, hovered=null, hoverKey="", dragging=null, marksQueued=false;
// Wind-tunnel loads: simulated time and the running coefficients.
let editHint=true, editWallVersion=-1;
let simClock=0, aeroTick=0, tunnelLag=0, tunnelBehind=0, tunnelBehindShown=false, waveClock=0, waveNext=0, waves=[], waveCount=0, drops=[];
let wanderClock=0, dropCount=0, lastDrops=[], dropHue=0, groundTicket=0, wantGround=false;
let orbitPointer=null, orbitStart=null, camParTarget=[0,0], camParCurr=[0,0];
const orb=el("orb");
// Undo history (see commitEdit): states before, current and undone.
const edits={past:[],future:[],current:null,pending:null};
const overlayKeys=["vectors","overlayWalls","overlayCurl","overlayHeat","overlayPressure","overlayStreams","overlayEddies","overlayError","overlayInfluence","overlayProbe"];
const viewKeys=["tool","speed",...overlayKeys,"quality","grid","iterations","hdr"];
let editTimer=0;
// The second screen: see output-link.js.
const output=makeOutputLink({
  canvas,flashLabel,
  state:()=>({config:{...refreshColors.snapshot(),scene:config.scene,elements:config.elements,wallStrokes:config.wallStrokes,wallVersion:config.wallVersion,colors:config.colors,initial:config.initial??0},scene:config.scene,paused}),
  photo:()=>projectPhoto,
  gesture:()=>({drawing:!!config.drawing,brush:[...config.brush],brushStart:[...(config.brushStart??config.brush.slice(0,2))],
    contacts:config.contacts??[],elements:config.elements,pressure:config.pressure??1,tilt:config.tilt??[0,0],
    eraser:!!config.eraser,barrel:!!config.barrel,tool:config.tool,symmetry:config.symmetry}),
  // Its place in the domain for a page with its own fluid, and on this canvas for one that shows the stream.
  ball(){
    const ball=ballPlace();if(!ball)return null;
    const {box,unit}=canvasBox();
    return {at:[...lastPoint],size:ball.d/unit,seen:[ball.x/box.width,ball.y/box.height,ball.d/box.height],pixels:ball.d};
  }
});
let appearance=null, baseValues={}, appliedValues={};
// The partition (timeline.js), made once the page is wired.
let timeline=null,sceneMenu=null;
const aeroState={cx:null,cz:null,st:null,last:0,samples:[]};
function queueMarks(){
  if(marksQueued)return;
  marksQueued=true;
  requestAnimationFrame(()=>{marksQueued=false;drawMarks();});
}
const secondary=el("secondary");
let secondaryOpenMs=0, pendingThumb=null;
let experiment=null, secondarySolver=null, secondaryGen=0, secondaryLostCount=0, pendingCapture=false, exporter=null;
// Releases a solver after its submitted GPU work finishes so the device is not destroyed mid-frame.
function disposeSolver(target){
  if(!target)return;
  target.ready().catch(()=>{}).then(()=>target.release());
}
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
    disposeSolver(old);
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
function showSplit(on){
  const was=document.body.classList.contains("comparing");
  document.body.classList.toggle("comparing",on);
  el("secondSurface").hidden=!on;
  el("caseA").hidden=!on;
  if(was!==on)resizeCanvas();
}
function setExperiment(next) {
  experiment=next;
  secondaryGen++;
  scheduleSecondaryRelease();
  if(!next){showSplit(false);if(solver)syncOrb();}
  else if(solver && sceneReady())showSplit(true);
  el("labInfo").hidden=!next;el("stabilityControls").hidden=next!==experiments.stability;
  syncLab();
  if(next){
    el("labInfo").textContent="Comparaison synchronisée · "+next.a+" / "+next.b+". Le phénomène fixe ses paramètres dans chaque vue.";
    el("caseA").textContent=next.a;el("caseB").textContent=next.b;
  }
  if(next===experiments.stability){
    el("labInfo").textContent="L’encre se répartit entre les cellules, environ cinq pas par seconde. En pause, la flèche → avance d’un seul pas. Au-delà de 0,25, le schéma explicite peut produire des densités négatives, en rouge.";
  }
  resizeCanvas();
  syncLabWarn();
  labCurve.follow(next);
  gallery.refreshVariations();
}

function syncHostState(){
  bridge.sendState({
    paused,
    sceneName: el("sceneTitle")?.textContent || "Sillage",
    recording: !!exporter?.recording
  });
}
// Swaps a button's icon (and optional visible text) from the SVG sprite.
function setIcon(button,icon,text=""){
  button.innerHTML='<svg class="icon" aria-hidden="true"><use href="#i-'+icon+'"/></svg>'+(text?"<span>"+text+"</span>":"");
}
function showState(){
  if(paused)effects.clear();
  el("state").textContent=paused?"EN PAUSE":"EN DIRECT";
  el("play").setAttribute("aria-pressed",String(!paused));
  el("pause").setAttribute("aria-pressed",String(paused));
  document.body.classList.toggle("paused",paused);syncStepBack();
  syncHostState();
}
function toggle(){paused=!paused; showState(); previous=0; output.sendState();}
function restart(){
  effects.clear();
  reset=true;dirty=true;stepOnce=false;jets=[];stirring=null;stirCount=0;pulse=false;
  simClock=0;lastSnapshot=-1;solver?.clearHistory?.();resetAero();
  aeroTick=0;tunnelLag=0;tunnelBehind=0;syncTunnelBehind();
  waveClock=0;waveNext=0;waves=[];waveCount=0;drops=[];
  wanderClock=0;dropCount=0;lastDrops=[];
  camParCurr[0]=0;camParCurr[1]=0;
  if(appearance && looks[appearance]?.wander){lastPoint=[.5,.5];config.brushStart=lastPoint;}
  groundTicket++;wantGround=true;
  if(solver){syncStepBack();syncOrb();}
  output.sendState(true);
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
// The Lab runs two solvers side by side: neither keeps its past.
const historyBlocker=()=>experiment?"indisponible dans le Laboratoire":null;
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

let refreshColors = null, readyForAutoQuality = false;
function applyAutoQuality(caps) {
  if (!readyForAutoQuality || !refreshColors || refreshColors.isQualityManual()) return;
  if (caps?.recommendedQuality && config.quality !== caps.recommendedQuality) {
    refreshColors.applyRecommendedQuality(caps.recommendedQuality);
  }
}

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
  applyAutoQuality(caps);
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
refreshColors=setupSettings(config,()=>{dirty=true;resizeCanvas();syncDock();syncBar();queueMarks();queueEdit();output.sendState();syncEngineNotice();syncLabWarn();sceneMenu?.refresh();if(solver){renderAero();syncStepBack();}},{composition:()=>structuredClone({look:appearance||null,elements:config.elements,walls:config.wallStrokes}),open:openCreation});

// Floating tool dock: tools, symmetry, brush size, ink colour, undo. Tool
// buttons share [data-tool] with the panel, so settings.js highlights both.
// On a short screen the tool rail scrolls: keep the current tool in view.
function revealCurrentTool(){
  const b=document.querySelector(`#toolDock [data-tool="${config.tool}"]`),dock=el("toolDock");
  if(b&&dock.scrollHeight>dock.clientHeight+1)b.scrollIntoView({block:"nearest",inline:"nearest"});
}
// The rail scrolls on small screens: an arrow says that tools are hidden, and goes to them.
function syncDockMore(){
  const dock=el("toolDock"),more=el("dockMore"),hidden=dock.scrollHeight-dock.clientHeight;
  more.hidden=hidden<8;more.classList.toggle("up",dock.scrollTop>hidden/2);
  more.title=more.ariaLabel=more.classList.contains("up")?"Voir les premiers outils":"Voir les autres outils";
}
el("dockMore").onclick=()=>{const dock=el("toolDock");dock.scrollTo({top:el("dockMore").classList.contains("up")?0:dock.scrollHeight,behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"auto":"smooth"});};
el("toolDock").addEventListener("scroll",()=>{syncDockMore();syncToolBadge();},{passive:true});
new ResizeObserver(syncDockMore).observe(el("toolDock"));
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
  const colourShown=showsBrushColour(config),combing=combsPour(config),offer=combing||canShowBrushColour(config);
  el("colorNoEffectText").textContent=combing?"Le peigne remue la peinture sans en poser. Le pinceau pose la couleur choisie.":offer?"Sans effet dans cette vue : l’encre y prend les couleurs de la palette.":"Sans effet ici : cette scène prend ses couleurs dans la palette ou les choisit elle-même.";
  el("colorShowView").hidden=!offer;el("colorShowView").textContent=combing?"Prendre le pinceau":"Passer en Couleur";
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
  leaveObject();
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
el("colorShowView").onclick=()=>{if(combsPour(config))refreshColors({tool:"fluid"});else refreshColors({mode:11});el("colorMenu").hidePopover();};
el("dockInkColor").oninput=e=>refreshColors({inkColor:e.target.value,inkCycle:false});
el("dockHue").onclick=()=>refreshColors({inkCycle:config.inkCycle===false});
syncDock();
const scenes=el("scenes");
const navigationKey="sillage.atelier.scene.v1";
// The user's own preset on screen: its name is the title, until another scene is opened.
let creation=null,openingCreation=null;

function rememberView(){
  try{localStorage.setItem(navigationKey,JSON.stringify({scene:config.scene,look:appearance,creation,experiment:el("experiment").value,baseValues,appliedValues,initial:config.initial,elements:cloneElements(config.elements)}));}catch{}
}
function clearSelection(){
  selected=null;hovered=null;hoverKey="";placing=null;dragging=null;cancelSun();
}
function leaveLook(again=false){
  if(!appearance)return;
  const previous=looks[appearance];
  for(const [key,value] of Object.entries(baseValues)){
    const set=Object.hasOwn(appliedValues,key)?appliedValues[key]:previous[key];
    if(key!=="elements" && config[key]===set)config[key]=value;
  }
  // Sources brought by the look leave with it; the ones the user added stay.
  if(Array.isArray(previous.elements)){
    config.elements=[...(baseValues.elements??[]),...(again?[]:config.elements.filter(item=>!item.recipe))].slice(-maxElements);
    selected=null;hovered=null;drawMarks();
  }
  appearance=null;baseValues={};appliedValues={};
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
  const coupledOff={
    initial:0,swarm:false,rdEnabled:false,physarum:false,mpmEnabled:false,watermillEnabled:false,watermillMode:0,watermillWheelGlow:0,
    giEnabled:false,giLamps:1,giBackdrop:0,petalsEnabled:false,
    pourEnabled:false,rigidsEnabled:false,ribbonsEnabled:false,wavesEnabled:false,lightningEnabled:false,
    paperInk:0,paperPrint:0,neonCurtain:0,filmFoam:0,combLava:0,causticsSource:0,licTint:0,ferroPreset:0,
    smokeVolumetric:true,volume25d:false,mpmTank:0,obstacleX:null,obstacleY:null,rigidsX:null,rigidsY:null,ribbonsX:null,ribbonsY:null,obstacleAngle:0,impasto:0,seedAngle:0
  };
  return scene===3
    ?{tunnel:true,obstacle:"cylinder",obstacleSize:0.125,inflow:70,viscosity:0.000292,curl:0,drag:0,decay:0.005,buoyancy:0,pressureSolver:"multigrid",advectionScheme:"maccormack",...coupledOff}
    :{tunnel:false,obstacle:"none",viscosity:0,curl:6,drag:0.15,decay:0.065,buoyancy:scene===2?37:0,pressureSolver:"jacobi",advectionScheme:"euler",...coupledOff};
}
function placeScenes(){placePopover(scenes);}
// The scene title sits on the bare image: dark ink over a light scene, light ink over a dark one.
// Two thresholds, so that a scene close to the limit does not blink.
// In Zen mode, only the button that leaves it is there to be read.
async function syncGround(){
  const box=canvas.getBoundingClientRect(),r=el(document.body.classList.contains("zen")?"exitZen":"sceneButton").getBoundingClientRect();
  if(!box.width || !r.width)return false;
  const ticket=++groundTicket;
  const lightShare=await solver.readGround({x:(r.left-box.left)/box.width,y:(r.top-box.top)/box.height,w:r.width/box.width,h:r.height/box.height});
  if(ticket!==groundTicket)return true;
  if(lightShare===null)return false;
  const light=document.body.classList.contains("light-scene");
  document.body.classList.toggle("light-scene",lightShare>(light?.5:.7));
  return true;
}
for(const button of scenes.querySelectorAll("[data-scene]")){
  button.onclick=()=>{
    leaveLook();if(solver)clearSelection();setExperiment(null);el("looks").value="";el("experiment").value="";creation=openingCreation;
    config.scene=Number(button.dataset.scene);el("sceneTitle").textContent=button.dataset.name;
    for(const choice of scenes.querySelectorAll("[data-scene]"))choice.setAttribute("aria-pressed",String(choice===button));
    syncGallery();
    refreshColors(sceneBase(config.scene));
    rememberView();syncHostState();bridge.haptic("selection");restart();if(solver)drawMarks();forgetEdits();
  };
}
// The panel itself (grid, search, favourites, variations) lives in gallery.js.
const trials=makeTrials({picture:()=>exporter.thumbnail(),blocker:historyBlocker});
const labCurve=makeLabCurve({measure:measureBoth,ready:()=>!!secondarySolver});
const gallery=makeGallery({config,refreshColors,commitEdit,trials,creation:()=>creation,onChange:()=>{dirty=true;}});
function syncGallery(){
  timeline?.refresh();
  gallery.sync();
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
// One measurement of both views, at the same instant.
async function measureBoth(){
  const t=simClock,[a,b]=await Promise.all([solver.inspect({}),secondarySolver?.inspect({})]);
  return {t,aEnergy:a?.meanKE,bEnergy:b?.meanKE,aDiv:a?.rmsDiv,bDiv:b?.rmsDiv};
}
// The file holds the curve on screen. Without one, both views are read about five times a second for four
// seconds; when paused, once.
let measuring=false;
el("labExportCsv").onclick=async()=>{
  if(!solver||measuring||!experiment)return;
  const button=el("labExportCsv"),label=button.lastChild,measured=experiment;
  const rows=[...labCurve.rows],started=performance.now(),span=paused?0:4000;
  measuring=true;button.disabled=true;
  try{
    if(rows.length<8)rows.length=0;
    if(!rows.length)do{
      rows.push(await measureBoth());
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
    el("sceneTitle").textContent=item.name;creation=openingCreation;
    if(id==="looks"){
      el("experiment").value="";if(solver)clearSelection();setExperiment(null);
      // Asking for the current look again means starting over from its recipe.
      leaveLook(appearance===select.value);
      const {name,scene,blurb,drops:falling,wander,waves:swell,...own}=item;
      const style={...sceneBase(scene),...own};
      if(Array.isArray(own.elements))style.elements=elementsInView(cloneElements(own.elements),viewSpan()).map(item=>({...item,recipe:true}));
      baseValues=Object.fromEntries(Object.keys(style).map(key=>[key,config[key]]));
      appearance=select.value;
      // A million foam grains is too much for the economy profile.
      if(["foam","bathbomb"].includes(select.value) && config.quality==="eco")style.particles=262144;
      if(style.swarm && config.quality==="eco")style.swarmCount=131072;
      if(style.physarum && config.quality==="eco")style.physarumCount=131072;
      appliedValues=Object.fromEntries(Object.keys(style).filter(key=>key!=="elements").map(key=>[key,style[key]]));
      refreshColors({...style,scene});
      for(const choice of scenes.querySelectorAll("[data-scene]"))choice.setAttribute("aria-pressed","false");
    }else{
      if(!item.own)mineReturn=null;
      leaveLook();if(solver)clearSelection();el("looks").value="";setExperiment(item);refreshColors({});
    }
    syncGallery();
    rememberView();restart();if(solver)drawMarks();forgetEdits();
    gallery.refreshVariations();
    if(id==="looks" && item.drops && paused)toggle();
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
    appearance=look;baseValues=saved.baseValues??{};appliedValues=saved.appliedValues??{};
    el("looks").value=look??"";el("experiment").value=lab??"";
    const button=scenes.querySelector('[data-scene="'+config.scene+'"]');
    for(const choice of scenes.querySelectorAll("[data-scene]"))choice.setAttribute("aria-pressed",String(!look && !lab && choice===button));
    if(Array.isArray(saved.elements))config.elements=cloneElements(saved.elements);
    else if(look && Array.isArray(looks[look].elements))config.elements=elementsInView(cloneElements(looks[look].elements),viewSpan()).map(item=>({...item,recipe:true}));
    if(Number.isInteger(saved.initial))config.initial=saved.initial;
    else if(look && Number.isInteger(looks[look].initial))config.initial=looks[look].initial;
    creation=!lab && typeof saved.creation==="string"?saved.creation:null;
    syncGallery();
    el("sceneTitle").textContent=lab?experiments[lab].name:creation??(look?looks[look].name:button.dataset.name);
    setExperiment(lab?experiments[lab]:null);refreshColors({});drawMarks();restart();
  }
}catch{}
readyForAutoQuality=true;
applyAutoQuality(bridge.getCapabilities());
el("capture").onclick=()=>{pendingCapture=true;dirty=true;};
refreshColors.thumbnail=()=>new Promise(resolve=>{
  pendingThumb=resolve;dirty=true;
  setTimeout(()=>{if(pendingThumb===resolve){pendingThumb=null;resolve(null);}},800);
});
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
// Files that leave the studio: see export-menu.js. While it steps the simulation, the display loop must not draw over its images.
exporter=makeExports({
  canvas,config,refreshColors,sessionId,
  surfaces:()=>experiment?[canvas,secondary]:[canvas],
  ball:ballPlace,partition:()=>timeline,
  onChange:()=>{syncHostState();dirty=true;},
  sim:{
    exists:()=>!!solver,
    settle:sceneSettled,
    ready:()=>Promise.all([solver.ready(),experiment&&secondarySolver?.ready()]),
    hold(){
      if(offline)return null;
      const wasPaused=paused;
      paused=true;offline=true;effects.clear();
      return ()=>{paused=wasPaused;offline=false;previous=0;dirty=true;};
    },
    step(values,dt,render){
      config.singleStep=false;config.contacts=[];
      config.drawing=!!stirring||wanderActive();
      advanceJets(dt);advanceStir(dt);advanceWander(dt);advanceWaves(dt);advanceDrops(dt);
      const live=values?{...config,...values}:config;
      if(experiment){
        solver.frame(comparisonConfig(live,experiment,false),dt,false,{render});
        secondarySolver?.frame(comparisonConfig(live,experiment,true),dt,false,{render});
      }else solver.frame(live,dt,false,{render});
      if(render)syncOrb();
      simClock+=dt;
    }
  }
});
// Shows a short confirmation in a menu item's label, then restores it.
function flashLabel(button,text){
  const label=button.querySelector("span");
  if(!label)return;
  clearTimeout(button.flashTimer);
  button.dataset.label??=label.textContent;
  label.textContent=text;
  button.flashTimer=setTimeout(()=>{label.textContent=button.dataset.label;},1800);
}
let sunArmed=false,sunPointer=null;
function moveSun(e){
  const box=e.currentTarget.getBoundingClientRect();
  const fraction=n=>Math.max(0,Math.min(1,Math.round(n*100)/100));
  const place={sunX:fraction((e.clientX-box.left)/box.width),sunY:fraction((e.clientY-box.top)/box.height)};
  const smokeLight=sunArmed==="smoke"||(!sunArmed&&((config.mode===4&&!config.raysEnabled&&!config.swarm)||(config.giEnabled&&Number(config.giLamps)===3)));
  refreshColors(smokeLight?place:{...place,raysEnabled:true});
}
function cancelSun(){sunArmed=false;sunPointer=null;document.body.classList.remove("placing-sun");}
function armSun(kind){sunArmed=kind;showSettings(false);document.body.classList.add("placing-sun");canvas.focus();}
el("placeSun").onclick=()=>armSun("rays");
el("placeSmokeLight").onclick=()=>armSun("smoke");
// The light handle shows wherever a light is in use: rays, the swarm, movable GI lamp, or the lit smoke view.
const lightInUse=()=>config.raysEnabled||(config.mode===14&&!(config.causticsSource>=4))||config.swarm||(config.giEnabled&&Number(config.giLamps)===3)||(config.mode===4&&((config.smokeShadow??1)>0||(config.smokeBillows??.6)>0));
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
function input(point,now,first=false){
  const dt=Math.max(0.008,(now-lastInput)/1000);
  const component=(i,cells)=>Math.max(-200,Math.min(200,(point[i]-lastPoint[i])*cells/dt));
  config.brush=[...point,component(0,320),component(1,200)];
  if(effects.active() && appearance!=="fireworks"){
    const speed=Math.hypot(config.brush[2],config.brush[3]);
    const grain=config.mpmEnabled && config.mpmMaterial===2;
    const wet=config.mpmEnabled && [0,4,5].includes(config.mpmMaterial) || config.watermillEnabled && !config.watermillMode || config.mode===5 || config.wavesEnabled;
    if(speed>4)effects.play(grain?"grain":wet?"water":"air",.07+.17*Math.min(1,speed/200),point[0],.72+.002*speed,.085);
    else if(wet && first)effects.play("drop",.38,point[0]);
  }
  lastInput=now;lastPoint=point;pulse=true;
}
let wallPointer=null, wallLast=null, wallEraser=false;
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
  lastPoint=position(e);config.brushStart=lastPoint;Object.assign(config,pen(e));input(lastPoint,performance.now(),true);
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
  if(e.pointerId===reaching?.id){reaching.x=e.clientX;reaching.y=e.clientY;return;}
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
  if(e.pointerId===reaching?.id)reaching=null;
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
  const tunnel=experiment?!!comparisonConfig(config,experiment,false).tunnel:!!config.tunnel;
  return domainView(aspect,{swarm:!experiment && !!config.swarm,floor:tunnel||(!experiment && !!config.mpmEnabled)});
}
// Share of the domain's width that the canvas shows: under 1 on a screen narrower than 16:10.
function viewSpan(){const {width,height}=canvas.getBoundingClientRect();return width&&height?Math.min(1,width/height/1.6):1;}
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
function lightSpot(box){return [(config.sunX??.5)*box.width,(config.sunY??.27)*box.height];}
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
// The left button of a mouse takes hold of a thing, the right one opens its settings.
// A finger or a pen has no right button: its touch does both.
const quiet=e=>e.pointerType==="mouse"&&e.button===0;
function beginMove(e,hit=hitTest(e.clientX,e.clientY)){
  pickCount++;
  selected=hit?{type:hit.type,index:hit.index,quiet:quiet(e)}:null;
  if(hit){
    const uv=uvOf(e.clientX,e.clientY);
    const origin=hit.type==="element"?config.elements[hit.index].pos:hit.type==="model"?(p=>[p.cx,p.cy])(obstaclePlacement(config)):uv;
    dragging={id:e.pointerId,...hit,offset:[origin[0]-uv[0],origin[1]-uv[1]],moved:false};
    canvas.setPointerCapture(e.pointerId);
    if(hit.type==="sun")moveSun(e);
  }else reachObject(e);
  drawMarks();
}
// The press waits for the answer of pickObject, then the thing follows the pointer from where it was pressed.
let reaching=null;
async function reachObject(e){
  const uv=uvOf(e.clientX,e.clientY),hold={id:e.pointerId,x:e.clientX,y:e.clientY};
  reaching=hold;canvas.setPointerCapture(e.pointerId);
  const found=await pickObject(e);
  if(reaching!==hold)return;
  reaching=null;
  if(!selected||!found||found.key==="petalsEnabled")return;
  const origin=found.place??found.at??uv;
  dragging={id:hold.id,type:found.key??"wall",part:"center",offset:[origin[0]-uv[0],origin[1]-uv[1]],moved:false,
    place:found.place,index:found.index,walls:found.key?null:config.wallStrokes,from:uv};
  document.body.classList.add("grabbing-element");showGrabHand(hold.x,hold.y,true);
  if(Math.hypot(hold.x-e.clientX,hold.y-e.clientY)>2)updateMove({clientX:hold.x,clientY:hold.y});
}
// Walls and bodies are not handles: they are looked for only when nothing else is under the pointer.
// The bodies live on the graphics card, so their answer comes a moment later: the body, true for a wall, or null.
function wallAt([x,y]){
  for(let i=config.wallStrokes.length-1;i>=0;i--){
    const {start:[ax,ay],end:[bx,by],radius,mode}=config.wallStrokes[i],dx=(bx-ax)*1.6,dy=by-ay,px=(x-ax)*1.6,py=y-ay;
    const t=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy||1)));
    if(Math.hypot(px-t*dx,py-t*dy)<=radius+.006)return mode>0;
  }
  return false;
}
let pickCount=0;
async function pickObject(e){
  const uv=uvOf(e.clientX,e.clientY),at=[e.clientX,e.clientY],turn=++pickCount;
  if(wallAt(uv)){selected={type:"wall",at,quiet:quiet(e)};drawMarks();return true;}
  if(experiment||!solver)return null;
  const body=await solver.pickBody(uv).catch(()=>null);
  if(!body||turn!==pickCount||selected||dragging)return body;
  const {box,unit}=canvasBox(),[x,y]=screenOf(body.at);
  selected={type:body.key,at:[x+box.left,y+box.top],radius:body.radius*unit,place:body.place,quiet:quiet(e)};drawMarks();return body;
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
  }else{
    const at=[0,1].map(i=>clip(uv[i])+dragging.offset[i]);
    selected.at=[e.clientX,e.clientY];if(dragging.place)selected.place=at;
    if(dragging.walls){
      const by=[0,1].map(i=>clip(uv[i])-dragging.from[i]),moved=p=>[p[0]+by[0],p[1]+by[1]];
      config.wallStrokes=dragging.walls.map(s=>({...s,start:moved(s.start),end:moved(s.end)}));config.wallVersion++;
    }else if(dragging.place)Object.assign(config,movedBody(dragging.type,at));
    else config.held={key:dragging.type,index:dragging.index,at:at.map(clip)};
  }
  dirty=true;drawMarks();
}
// A flag keeps its cloth above the foot of its pole.
function movedBody(type,[x,y]){
  const within=(v,low,high)=>Math.max(low,Math.min(high,v));
  return type==="rigidsEnabled"?{rigidsX:within(x,.01,.99),rigidsY:within(y,.01,.99)}:{ribbonsX:within(x,.01,.99),ribbonsY:within(y,.05,.57)};
}
function endMove(){
  const done=dragging;dragging=null;config.held=null;
  if(done?.place && done.moved){const {rigidsX,rigidsY,ribbonsX,ribbonsY}=config;refreshColors({rigidsX,rigidsY,ribbonsX,ribbonsY});}
  if(done?.type==="model" && done.moved)refreshColors({obstacleX:config.obstacleX,obstacleY:config.obstacleY,obstacleSize:config.obstacleSize});
  drawMarks();
}
// The hand over a body that can be moved: one question at a time to the graphics card.
let asking=false;
async function hoverBody(e){
  if(asking||experiment||!solver||!(config.rigidsEnabled||config.ribbonsEnabled||config.wallStrokes.length))return;
  asking=true;
  const uv=uvOf(e.clientX,e.clientY),body=wallAt(uv)||await solver.pickBody(uv).catch(()=>null);
  asking=false;
  if(config.tool==="move"&&!hovered&&!dragging)canvas.style.cursor=body&&body.key!=="petalsEnabled"?"move":"";
}
function hoverMove(e,strict=false){
  const hit=hitTest(e.clientX,e.clientY,strict);
  if(!hit&&!strict)hoverBody(e);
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
  }else if(selected.place){
    selected.place=[selected.place[0]+dir[0]*step/1.6,selected.place[1]+dir[1]*step];
    refreshColors(movedBody(selected.type,selected.place));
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
canvas.addEventListener("contextmenu",async e=>{
  // Whatever the tool, a right click (or a long press) opens the settings of the thing under it.
  const hit=hitTest(e.clientX,e.clientY,config.tool!=="move")??hitTest(e.clientX,e.clientY);
  e.preventDefault();
  if(hit){selected={type:hit.type,index:hit.index};drawMarks();return;}
  selected=null;drawMarks();
  if(await pickObject(e))return;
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
// A selected element hidden by a group of controls makes that group step aside until it is deselected.
function clearWayForSelection(){
  const item=selected?.type==="element"?config.elements[selected.index]:null;
  const {box}=canvasBox(),spots=item?[screenOf(item.pos),handleOf(item)]:selected?.type==="sun"?[lightSpot(box)]:[];
  const points=spots.map(([x,y])=>[x+box.left,y+box.top]);
  for(const group of document.querySelectorAll(".pb-stack,.scene-menu,.dock,.brand,.top-actions")){
    const r=points.length?group.getBoundingClientRect():null,pad=16;
    group.classList.toggle("aside",points.some(([x,y])=>x>r.left-pad&&x<r.right+pad&&y>r.top-pad&&y<r.bottom+pad));
  }
}
// Lets go of anything that is not a placed element: its controls go back to the settings panel.
let marksTool="";
function leaveObject(redraw=true){
  if(!selected||selected.type==="element")return;
  selected=null;if(redraw)drawMarks();
}
let marksCount=0;
function drawMarks(){
  if(marksCount!==config.elements.length){marksCount=config.elements.length;refreshColors.rows();} // a source brings ink: its settings matter again
  clearWayForSelection();
  editHint=true;
  syncDock();
  const moving=config.tool==="move";
  if(!moving){
    if(hovered && hovered.type!=="element"){hovered=null;hoverKey="";canvas.style.cursor="";}
    if(marksTool!==config.tool)leaveObject(false);
  }
  marksTool=config.tool;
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
  if((moving||selected?.type==="sun") && lightInUse()){
    const sun=document.createElement("div");
    sun.className="sun-mark"+(selected?.type==="sun"?" selected":"")+(hovered?.type==="sun"?" hover":"");
    sun.style.cssText=`left:${(config.sunX??.5)*box.width}px;top:${(config.sunY??.27)*box.height}px`;
    sun.innerHTML='<svg class="icon"><use href="#i-sun"/></svg>';
    nodes.push(sun);
  }
  marks.replaceChildren(...nodes);
  syncElementMenu();syncObjectMenu();syncElementSummary();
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
  if(!item||selected.quiet||dragging?.moved||placing||document.body.classList.contains("zen")){elementMenu.hidden=true;menuAnchor="";return;}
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
  placeBeside(elementMenu,box.left+x,box.top+y,r);
}
// To the right of a point of the window, else to its left, else (narrow screens) below or above it.
function placeBeside(menu,x,y,r){
  const w=menu.offsetWidth,h=menu.offsetHeight,gap=r+16,right=innerWidth-w-8,bottom=innerHeight-h-8;
  let left=x+gap,top=y-h/2;
  if(left>right)left=x-gap-w;
  if(left<8){left=x-w/2;top=y+gap<=bottom||y-gap-h<8?y+gap:y-gap-h;}
  menu.style.left=Math.round(Math.max(8,Math.min(right,left)))+"px";
  menu.style.top=Math.round(Math.max(8,Math.min(bottom,top)))+"px";
}
let objectAnchor="";
const objectMenu=makeObjectMenu({
  config,modelName,
  // Like the element's menu, it stays put while a size or an angle changes under it.
  place(menu,type){
    const {box}=canvasBox();
    let x,y,r=14;
    if(type==="sun"){[x,y]=lightSpot(box);r=20;}
    else if(type==="model"){const m=modelRect();x=(m.left+m.right)/2;y=(m.top+m.bottom)/2;r=(m.right-m.left)/2;}
    else{x=selected.at[0]-box.left;y=selected.at[1]-box.top;r=selected.radius??r;}
    const p=type==="model"?obstaclePlacement(config):null;
    const anchor=[type,...(p?[p.cx.toFixed(3),config.obstacleY??"sol"]:[Math.round(x),Math.round(y)]),menu.offsetHeight,innerWidth,innerHeight].join(":");
    if(anchor===objectAnchor)return;
    objectAnchor=anchor;placeBeside(menu,box.left+x,box.top+y,r);
  },
  actions:{
    centerLight:()=>{refreshColors({sunX:.5,sunY:.27});drawMarks();},
    centerModel:()=>el("centerModel").click(),
    center:(x,y)=>{refreshColors({[x]:null,[y]:null});drawMarks();},
    moreModels:()=>{leaveObject();lastSection.create="aero";showSettings(true,"create");panel.focus({preventScroll:true});},
    removeModel:()=>chooseModel("none"),
    clearWalls:()=>{el("clearWalls").click();leaveObject();},
    close:()=>leaveObject(),
    leave:()=>canvas.focus({preventScroll:true})
  }
});
function syncObjectMenu(){
  const type=selected?.type;
  const there=type==="sun"?lightInUse():type==="model"?modelActive():type==="wall"?config.wallStrokes.length>0:type&&type!=="element"?!!config[type]:false;
  if(there&&!selected.quiet&&!dragging?.moved&&!document.body.classList.contains("zen")){objectMenu.show(type);return;}
  objectMenu.hide();objectAnchor="";
  if(type&&type!=="element"&&!there)selected=null;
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
new ResizeObserver(()=>{config.viewSpan=viewSpan();drawMarks();}).observe(canvas);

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
    el("clearPhoto").disabled=el("photoPalette").disabled=false;syncLabWarn();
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
el("clearPhoto").onclick=()=>{solver?.setPhoto(null);projectPhoto=null;el("clearPhoto").disabled=el("photoPalette").disabled=true;syncLabWarn();restart();};
el("photoPalette").onclick=async()=>{
  const image=new Image();image.src=projectPhoto;
  try{await image.decode();}catch{return;}
  const c=document.createElement("canvas"),k=96/Math.max(image.width,image.height);
  c.width=Math.max(1,Math.round(image.width*k));c.height=Math.max(1,Math.round(image.height*k));
  const context=c.getContext("2d",{willReadFrequently:true});context.drawImage(image,0,0,c.width,c.height);
  const colors=paletteFromPixels(context.getImageData(0,0,c.width,c.height).data);
  if(colors){refreshColors.palette(colors);commitEdit(true);}
};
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
  if(audio.state.active)effects.clear();
  el("effectsNote").textContent=audio.state.active?"Bruitages en pause pendant l’écoute de la source audio.":"Les bruitages suivent le geste, les gouttes et les feux d’artifice.";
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

// "Million de grains" (after haxiomic's GPU Fluid Experiments) is a full look: dark smoke, violet and cyan grains.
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
function wanderActive(){return !!(appearance && looks[appearance]?.wander) && !experiment && activePointer===null && !stirring && !take.playing && (!paused||offline);}
function advanceWander(dt){
  if(!wanderActive()||dt<=0)return;
  wanderClock+=dt;const t=wanderClock;
  const target=[.5+.31*Math.sin(.33*t)+.08*Math.sin(.92*t+1.7),.5+.27*Math.sin(.25*t+1.1)+.07*Math.cos(.75*t)];
  const k=1-Math.exp(-dt*3);
  const next=[lastPoint[0]+(target[0]-lastPoint[0])*k,lastPoint[1]+(target[1]-lastPoint[1])*k];
  config.brush=[...next,(next[0]-lastPoint[0])*320/dt,(next[1]-lastPoint[1])*200/dt];
  config.brushStart=lastPoint;lastPoint=next;
}
// "Choc des vagues": at a steady beat, two swells leave opposite sides and
// meet near the middle. Each swell is a front of short jets that set off
// together, like a row of splats; they merge into one sheet of ink whose tips
// roll up before the head-on collision. Small lags and offsets keep the
// collision from being symmetric. Each side has its own colour, chosen
// against the clock of the cycling ink: warm from one side, cool from the other.
const waveJets=5,waveColours=[[.02,.53],[.9,.42],[.11,.6],[.8,.33]];

function wavesActive(){return !!(appearance && looks[appearance]?.waves) && !experiment && !take.playing && (!paused||offline);}
function launchWaves(){
  effects.play("water",.43,.5,.61);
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
// "Éclaboussures": drops of paint hit the canvas one after the other, each with its own colour. A drop is a
// round blot and a crown of thin fingers that shoot out of it, longer on one side, for it falls at an angle.
function dropsActive(){return !!(appearance && looks[appearance]?.drops) && !experiment && !take.playing && (!paused||offline);}
function launchDrop(delay=0){
  // The freest of a few places, so that the drops spread over the canvas.
  const room=p=>Math.min(1,...lastDrops.map(q=>Math.hypot((p[0]-q[0])*1.6,p[1]-q[1])));
  const at=Array.from({length:6},()=>[.14+.72*Math.random(),.2+.6*Math.random()]).sort((a,b)=>room(b)-room(a))[0];
  lastDrops=[at,...lastDrops].slice(0,3);
  if(!dropCount++)dropHue=Math.random();
  dropHue=(dropHue+.382)%1;
  const size=.7+.6*Math.random(),lean=2*Math.PI*Math.random(),turn=2*Math.PI*Math.random(),fingers=7+Math.floor(5*Math.random());
  drops.push({at,main:true,force:[0,0],tint:dropHue,age:-delay,life:.13,pressure:.7+.6*size});
  for(let k=0;k<fingers;k++){
    const angle=turn+2*Math.PI*(k+.5*Math.random())/fingers;
    const speed=size*(110+190*Math.random())*(1+.55*Math.cos(angle-lean)),way=[Math.cos(angle),Math.sin(angle)];
    drops.push({at:[at[0]+.022*size*way[0]/1.6,at[1]+.022*size*way[1]],force:[speed*way[0],speed*way[1]],
      tint:dropHue+.05*(Math.random()-.5),age:-delay-.03*Math.random(),life:.1+.08*Math.random(),pressure:.1+.35*Math.random(),barrel:k%2>0});
  }
  // A few droplets land farther away.
  for(let k=0;k<4;k++){
    const angle=lean+1.6*(Math.random()-.5)+(k>2?Math.PI:0),far=size*(.13+.13*Math.random());
    const spot=[at[0]+far*Math.cos(angle)/1.6,at[1]+far*Math.sin(angle)];
    drops.push({at:spot,force:[60*Math.cos(angle),60*Math.sin(angle)],tint:dropHue,age:-delay-.05-.08*Math.random(),life:.03+.05*Math.random(),pressure:.05,barrel:k%2>0});
  }
}
function advanceDrops(dt){
  if(!dropsActive()||dt<=0)return;
  waveClock+=dt;
  if(waveClock>=waveNext){
    if(waveNext<=.2)for(const delay of [0,.3,.55])launchDrop(delay);else launchDrop();
    waveNext=waveClock+1.2+1.1*Math.random();
  }
  for(const drop of drops){
    if(drop.main && drop.age<=0 && drop.age+dt>0)effects.play("drop",.36,drop.at[0],1.45/drop.pressure);
    drop.age+=dt;
    if(drop.age<0||drop.age>drop.life)continue;
    const end=drop.at.map((v,i)=>v+drop.force[i]*dt/[320,200][i]);
    config.contacts.push({start:drop.at,end,force:drop.force,pressure:drop.pressure,barrel:drop.barrel,hue:(drop.tint-.045*(config.hueSpeed??1)*simClock)/.16});drop.at=end;
  }
  drops=drops.filter(drop=>drop.age<=drop.life);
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
  gallery.syncVariations();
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
  item.innerHTML=`<span>${profile.label}<small>Pigment ${profile.ink.join(" × ")} · grille ${profile.grid} × ${profile.grid*5/8} · pression ${profile.pressure} itérations</small></span>`;
  item.onclick=()=>{refreshColors({quality:key});el("profileMenu").hidePopover();};
  el("profileList").append(item);
}
el("overlaysOff").onclick=()=>refreshColors(Object.fromEntries(overlayKeys.map(key=>[key,false])));
function syncBar(){
  const speed=config.speed??1,dial=el("speedDial");
  if(document.activeElement!==dial)dial.value=Math.log2(speed);
  paintRange(dial);
  const label="×"+String(Math.round(speed*100)/100).replace(".",",");
  el("speedOut").textContent=label;dial.setAttribute("aria-valuetext",label);
  el("speedOut").classList.toggle("off",Math.abs(speed-1)>1e-3);
  const overlaid=overlayKeys.some(k=>config[k]);
  el("vectorsButton").setAttribute("aria-pressed",String(overlaid));el("overlaysOff").disabled=!overlaid;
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
  // The rail scrolls on small screens: no label beside a tool that is out of view.
  const middle=r.top+r.height/2;
  if(middle<dock.top||middle>dock.bottom){badge.hidden=true;return;}
  badge.style.left=Math.round(dock.right+8)+"px";badge.style.top=Math.round(r.top+r.height/2)+"px";
}
addEventListener("resize",syncToolBadge);
// Probe overlay: values under the mouse, read back from the GPU ten times a second.
const probeLabel=el("probeLabel");let probeAt=null;
canvas.addEventListener("pointermove",e=>{if(e.pointerType==="mouse")probeAt={x:e.clientX,y:e.clientY};});
canvas.addEventListener("pointerleave",()=>{probeAt=null;probeLabel.hidden=true;});
setInterval(async()=>{
  if(document.hidden||!config.overlayProbe||!probeAt||!solver||document.body.classList.contains("zen")){probeLabel.hidden=true;return;}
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
// Where the ball lies on the canvas, in pixels of the page, or null when the look has none.
function ballPlace(){
  if(!appearance || !looks[appearance]?.wander || experiment)return null;
  const {unit}=canvasBox(),[x,y]=screenOf(lastPoint);
  return {x,y,d:Math.max(14,1.5*(config.radius??4)/100*unit)};
}
function syncOrb(){
  const ball=ballPlace();
  if(orb.hidden===!!ball)orb.hidden=!ball;
  if(ball)orb.style.cssText=`left:${ball.x}px;top:${ball.y}px;width:${ball.d}px;height:${ball.d}px`;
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
  if(open)leaveObject();
  panel.hidden=!open;openPanel=open?which:null;
  for(const button of panelButtons)button.setAttribute("aria-expanded",String(open && button.dataset.openPanel===which));
  if(!open)return;
  panel.dataset.panel=which;
  el("inspectorTitle").textContent=panelTitles[which];
  for(const tab of document.querySelectorAll(".sections [data-section]"))tab.hidden=tab.dataset.panel!==which;
  document.querySelector(`.sections [data-section="${lastSection[which]}"]`)?.click();
}
sceneMenu=makeSceneMenu({config,refreshColors,historyBlocker,onOpen:()=>leaveObject(),openSection:section=>{lastSection.create=section;showSettings(true,"create");panel.focus({preventScroll:true});}});
function togglePanel(which){
  showSettings(panel.hidden || openPanel!==which,which);
  // The panel itself takes the focus: Tab enters it, and Space still pauses.
  if(!panel.hidden)panel.focus({preventScroll:true});
}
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
  if(event.key!=="Escape" || credits.open || document.querySelector(":popover-open") || selected)return;
  if(!el("timelineDrawer").hidden && !panel.contains(document.activeElement))el("tlClose").click();
  else if(!panel.hidden)el("closeSettings").click();
});
el("shortcutsButton").onclick=()=>{credits.showModal();el("shortcutsTitle").scrollIntoView({block:"start"});};
// Zen hides every panel; the transport button also goes full screen, and
// leaving full screen (Escape) brings the interface back.
let zenFullscreen=false;
function toggleZen(withFullscreen=false){
  const zen=document.body.classList.toggle("zen");
  el("exitZen").hidden=!zen;
  wantGround=true;dirty=true;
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
  palette:()=>{
    const list=[...el("palette").options].map(o=>o.value).filter(v=>v!=="custom");
    refreshColors({palette:list[(list.indexOf(config.palette)+1)%list.length]});commitEdit(true);
  },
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
  ["v","moveTool","Outil Déplacer : glisser un objet, clic droit pour ses réglages"],
  ["mod+z","undo","Annuler la modification"],["mod+shift+z","redo","Rétablir la modification"],["mod+y","redo",null],
  ["delete","removeElement","Supprimer l’élément choisi, sinon le dernier posé"],["backspace","removeElement",null],
  ["a","vectors","Flèches de direction du courant"],
  ["-","slower","Ralentir le temps"],["+","faster","Accélérer le temps"],["=","faster",null],["shift++","faster",null],
  ["mod+shift+g","perfMenu","Calcul et performances (compteur IPS)"],
  ["[","smaller","Pinceau plus petit"],["]","larger","Pinceau plus grand"],
  ["y","symmetry","Symétrie suivante"],
  ["i","hue","Couleur auto du pinceau"],
  ["c","palette","Palette de couleurs suivante"],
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
    if(!document.querySelector(":popover-open:not(#scenes)") && gallery.close()){e.preventDefault();return;}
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
  refreshColors.resetDefaults();appearance=null;baseValues={};appliedValues={};el("looks").value="";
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
  exporter.reset();
  audio.stop();autoVj.reset();syncAutoVjHud(autoVj.getState());showAudio();
  setCameraEnabled(false);
  solver?.setPhoto(null);projectPhoto=null;el("clearPhoto").disabled=el("photoPalette").disabled=true;syncLabWarn();
  config.elements=[];config.wallStrokes=[];config.wallVersion++;selected=null;hovered=null;
  cancelSun();
  if(document.body.classList.contains("zen"))toggleZen();
  try{for(const key of [navigationKey,"sillage.cameraHud.v1",glassKey])localStorage.removeItem(key);}catch{}
  timeline.reset();
  hudOn.clear();for(const key of ["vectors","shapes","hud"])hudOn.add(key);showHudChips();
  applyGlass(glassDefault);
  refreshColors.resetDefaults();
  appearance=null;baseValues={};appliedValues={};el("experiment").value="";setExperiment(null);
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
// C3 · Partition temporelle: see timeline.js. The bookmark keeps the clocks of this file with the fluid.
timeline=makeTimeline({
  config,refreshColors,
  composition:()=>config.scene+"/"+(appearance??""),
  openLook:key=>{if(appearance!==key){el("looks").value=key;el("looks").dispatchEvent(new Event("change"));}},
  play:()=>{if(paused)toggle();},
  onChange:()=>{dirty=true;},
  bookmark:{
    blocker:()=>historyBlocker(),
    ready:()=>!!solver,
    saved:()=>!!solver?.bookmarkSaved?.(),
    has:()=>!!solver?.hasBookmark?.(),
    save:timelineTime=>solver.saveBookmark({simClock,waveClock,timelineTime})?simClock:null,
    restore:()=>{
      const meta=solver.restoreBookmark();
      if(meta){simClock=meta.simClock??simClock;waveClock=meta.waveClock??waveClock;}
      return meta;
    },
    clear:()=>solver?.clearBookmark?.()
  }
});
// Projects: the whole composition in one file (scene, look or lab, settings, elements, walls and
// the imported photo), unlike the share link which only carries settings. The camera stream and
// permissions are never saved. A file is validated completely before anything on screen changes.
function projectData(){
  const mine=experiment?.own?{param:experiment.param,valueA:experiment.valueA,valueB:experiment.valueB}:null;
  return buildProjectPayload({
    name:el("sceneTitle").textContent,scene:config.scene,look:appearance||null,lab:el("experiment").value||null,
    mine,timeline:timeline.data(),values:refreshColors.snapshot(),elements:config.elements,walls:config.wallStrokes,photo:projectPhoto
  });
}
function validateProject(p){
  return validateProjectData(p,{looks,experiments,elementLabels,maxElements,mineChoices});
}
// Opens a look or a base scene, then puts back what was made of it. Presets saved before elements and
// walls were kept with them have neither: those on screen stay.
function openComposition(p){
  if(p.look && Object.hasOwn(looks,p.look)){el("looks").value=p.look;el("looks").dispatchEvent(new Event("change"));}
  else scenes.querySelector('[data-scene="'+p.scene+'"]').click();
  refreshColors.restore(p.values);
  if(p.elements)config.elements=cloneElements(p.elements);
  if(p.walls){config.wallStrokes=structuredClone(p.walls);config.wallVersion++;}
}
function openCreation(preset){
  openingCreation=preset.name;
  try{openComposition(preset);}finally{openingCreation=null;}
  el("sceneTitle").textContent=preset.name;
  clearSelection();
  restart();drawMarks();rememberView();forgetEdits();
}
async function applyProject(p){
  // Decode the photo first: a broken image must not leave a half-applied project.
  let bitmap=null;
  if(p.photo){const blob=await (await fetch(p.photo)).blob();bitmap=await createImageBitmap(blob);}
  if(p.lab==="mine" && p.mine){
    setExperiment(null);el("experiment").value="";
    openComposition(p);
    el("mineParam").value=p.mine.param;fillMineValues();
    startMine(p.mine.param,p.mine.valueA,p.mine.valueB);
  }else if(p.lab){
    el("experiment").value=p.lab;el("experiment").dispatchEvent(new Event("change"));
    refreshColors.restore(p.values);
    config.elements=cloneElements(p.elements);
    config.wallStrokes=p.walls;config.wallVersion++;
  }else openComposition(p);
  selected=null;hovered=null;
  timeline.load(p.timeline);
  if(bitmap){await keepProjectPhoto(bitmap);solver?.setPhoto(bitmap);bitmap.close();el("clearPhoto").disabled=el("photoPalette").disabled=false;syncLabWarn();}
  else{solver?.setPhoto(null);projectPhoto=null;el("clearPhoto").disabled=el("photoPalette").disabled=true;syncLabWarn();}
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
  for(const surface of document.body.classList.contains("comparing")?[canvas,secondary]:[canvas]){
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
const engineNames={swarm:["swarm","l’Essaim"],rd:["rdEnabled","la réaction-diffusion"],physarum:["physarum","le Physarum"],mpm:["mpmEnabled","la matière MPM"],petals:["petalsEnabled","les pétales"],pour:["pourEnabled","la Coulée"],rigids:["rigidsEnabled","les corps rigides"],ribbons:["ribbonsEnabled","les rubans"],waves:["wavesEnabled","les ondes"],lightning:["lightningEnabled","les arcs électriques"],aurora:["neonCurtain","les rideaux d’aurore"],satin:["licTint","la soie"],nematic:["licTint","le cristal liquide"],foam:["filmFoam","la mousse"],bomb:["filmFoam","la bombe de bain"],inkdrop:["filmFoam","la goutte d’encre"],lava:["combLava","la lave"],sumi:["paperInk","l’encre et l’aquarelle"],caustics:["causticsSource","le verre liquide"],glass:["causticsSource","le vitrail"],frost:["causticsSource","le givre"],fireworks:["combLava","le feu d’artifice"],jellies:["causticsSource","les méduses"],icefield:["neonCurtain","la banquise"],lanterns:["combLava","les lanternes"]};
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
const MAX_GPU_RECOVERIES=2;
const MAX_IN_FLIGHT=2;
const inFlightQueue=[];
let gpuRecoveryAttempts=0, gpuRecoveryStableTimer=0, recoveringGpu=false, disabledByFailure=[];
function trackSubmittedWork(){
  const done=(experiment&&secondarySolver
    ?Promise.all([solver.ready(),secondarySolver.ready()])
    :solver.ready()
  ).catch(()=>{});
  inFlightQueue.push(done);
  done.finally(()=>{
    const idx=inFlightQueue.indexOf(done);
    if(idx>=0)inFlightQueue.splice(idx,1);
  });
  return done;
}
function shouldLazyWarmUp(){
  if(config.quality==="eco")return true;
  return bridge.getCapabilities().recommendedQuality==="eco";
}
function startWarmUp(){
  gallery.warmUp();
  solver.warmUp({engines:!shouldLazyWarmUp()});
}
function clearFailure(){
  failed=false;
  const box=el("failure");
  box.hidden=true;
  box.replaceChildren();
  document.body.classList.remove("engine-failed");
  for(const control of disabledByFailure)control.disabled=false;
  disabledByFailure=[];
}
function failure(message,{recoverable=false}={}){
  if(failed)return;
  failed=true;
  clearTimeout(gpuRecoveryStableTimer);gpuRecoveryStableTimer=0;
  inFlightQueue.length=0;
  const box=el("failure"),lost=/^Périphérique graphique perdu/.test(message),noGpu=/^(WebGPU est indisponible|Aucun adaptateur)/.test(message);
  box.replaceChildren();
  const title=document.createElement("b");
  title.textContent=lost?"La carte graphique a interrompu Sillage.":noGpu?"Ce navigateur ne peut pas lancer la simulation.":"Le moteur de simulation s’est arrêté.";
  const help=document.createElement("p");
  help.textContent=lost?"Cela arrive après une veille, un changement d’écran ou une surcharge du pilote. Relancer le GPU reprend l’atelier sans perdre vos réglages."
    :noGpu?"Sillage a besoin de WebGPU : utilisez une version récente de Chrome, Edge ou Safari, et vérifiez que l’accélération matérielle est activée."
    :"Recharger relance l’atelier avec vos réglages. Si l’erreur revient, copiez le diagnostic pour le signaler.";
  const details=document.createElement("details");
  const summary=document.createElement("summary");summary.textContent="Détails techniques";
  const pre=document.createElement("pre");pre.textContent=message;
  details.append(summary,pre);
  const actions=document.createElement("div");actions.className="failure-actions";
  const retry=document.createElement("button");retry.className="glass";
  if(lost||recoverable){
    retry.textContent="Relancer le GPU";
    retry.onclick=()=>{recoverGpu({manual:true});};
  }else{
    retry.textContent="Réessayer";
    retry.onclick=()=>location.reload();
  }
  const copy=document.createElement("button");copy.className="glass";copy.textContent="Copier le diagnostic";
  copy.onclick=async()=>{
    const report=["Sillage · diagnostic",new Date().toISOString(),navigator.userAgent,"GPU : "+(solver?.adapter??"inconnu"),"Scène : "+el("sceneTitle").textContent,"",message].join("\n");
    try{await navigator.clipboard.writeText(report);copy.textContent="Copié";}catch{pre.textContent=report;details.open=true;copy.textContent="Sélectionnez le texte ci-dessus";}
  };
  actions.append(retry,copy);
  box.append(title,help,details,actions);box.hidden=false;
  document.body.classList.add("engine-failed");
  el("state").textContent="INDISPONIBLE";el("fps").textContent="Arrêt";
  disabledByFailure=[];
  document.querySelectorAll("button:not(#creditsButton, #credits button, #failure button),input,select").forEach(control=>{
    if(!control.disabled){
      control.disabled=true;
      disabledByFailure.push(control);
    }
  });
  window.nsh?.postMessage("Erreur WebGPU");
}
async function recoverGpu({manual=false}={}){
  if(recoveringGpu)return;
  recoveringGpu=true;
  clearTimeout(gpuRecoveryStableTimer);gpuRecoveryStableTimer=0;
  if(manual){gpuRecoveryAttempts=0;secondaryLostCount=0;}
  const notice=el("engineNotice");
  clearFailure();
  if(notice){notice.hidden=false;notice.textContent="Reconnexion de la carte graphique…";}
  clearTimeout(secondaryRelease);secondaryRelease=0;
  secondaryGen++;
  const oldSecondary=secondarySolver;secondarySolver=null;
  const oldSolver=solver;solver=null;
  inFlightQueue.length=0;
  try{oldSecondary?.release();}catch{}
  try{oldSolver?.release();}catch{}
  try{
    solver=await makeSolver(canvas,failure,{config,onEngine:syncEngineNotice,onLost:onPrimaryLost});
    if(projectPhoto){
      try{
        const blob=await (await fetch(projectPhoto)).blob();
        const bitmap=await createImageBitmap(blob);
        solver.setPhoto(bitmap);
        bitmap.close();
      }catch{}
    }
    document.querySelector(".engine").title=solver.adapter;
    el("perfAdapter").textContent=solver.adapter;
    bridge.setGpuCapabilities(solver.gpuInfo);
    el("hdrNote").textContent=solver.hdrCapable()?"Écran HDR détecté : les hautes lumières dépassent le blanc SDR.":"Aucun écran HDR détecté : la sortie reste identique en SDR.";
    warmed=false;reset=true;dirty=true;previous=0;lastSnapshot=-1;holdSince=0;
    windowStart=performance.now();frames=0;
    recoveringGpu=false;
    showState();
    refreshColors({});
    syncEngineNotice();
    syncStepBack();
    gpuRecoveryStableTimer=setTimeout(()=>{gpuRecoveryAttempts=0;secondaryLostCount=0;},15000);
    requestAnimationFrame(tick);
  }catch(err){
    recoveringGpu=false;
    failure(err?.message||"Périphérique graphique perdu.",{recoverable:true});
  }
}
function onPrimaryLost(info){
  if(recoveringGpu||failed)return;
  if(info?.reason!=="destroyed" && gpuRecoveryAttempts<MAX_GPU_RECOVERIES){
    gpuRecoveryAttempts++;
    const delay=400*gpuRecoveryAttempts;
    const notice=el("engineNotice");
    if(notice){notice.hidden=false;notice.textContent="Reconnexion de la carte graphique…";}
    setTimeout(()=>{if(!failed)recoverGpu({manual:false});},delay);
    return;
  }
  failure(info?.fullMessage||"Périphérique graphique perdu.",{recoverable:true});
}
function onSecondaryLost(info){
  if(!secondarySolver)return;
  const old=secondarySolver;secondarySolver=null;
  try{old.release();}catch{}
  if(experiment && info?.reason!=="destroyed" && secondaryLostCount<MAX_GPU_RECOVERIES){
    secondaryLostCount++;
    dirty=true;
    return;
  }
  failure("Périphérique graphique perdu (vue B). "+(info?.message||""),{recoverable:true});
}
document.addEventListener("visibilitychange",()=>{
  if(document.hidden){
    previous=0;
  }else{
    previous=0;
    windowStart=performance.now();
    frames=0;
    if(!failed&&!recoveringGpu&&solver)dirty=true;
  }
});
let lastEditCheck=0;
// One image while the chosen scene compiles: the previous one, still under the pointer.
async function holdScene(now){
  holdSince||=now;
  const wanted=experiment?comparisonConfig(config,experiment,false):config;
  const compiling=[solver.prepare(wanted)];
  if(experiment&&secondarySolver)compiling.push(secondarySolver.prepare(comparisonConfig(config,experiment,true)));
  for(const work of compiling)work.catch(error=>failure(error.message));
  syncEngineNotice();
  if(document.body.classList.contains("comparing")||paused||!lastLive||!solver.isReady(lastLive))return;
  if(inFlightQueue.length>=MAX_IN_FLIGHT)return;
  const dt=Math.min((now-(previous||now-16.67))/1000,1/30)*config.speed;
  if(now-lastInput>70){config.brush[2]=0;config.brush[3]=0;}
  solver.frame({...lastLive,brush:config.brush,brushStart:config.brushStart,drawing:activePointer!==null,contacts:[]},dt,false);
  config.brushStart=lastPoint;
  trackSubmittedWork();
}
async function tick(now){
  if(failed||recoveringGpu)return;
  if(document.hidden){
    previous=0;
    requestAnimationFrame(tick);
    return;
  }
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
      const gen=secondaryGen, started=performance.now();
      const created=await makeSolver(secondary,failure,{config:comparisonConfig(config,experiment,true),onEngine:syncEngineNotice,onLost:onSecondaryLost});
      if(failed||recoveringGpu||!experiment||gen!==secondaryGen||secondarySolver){
        disposeSolver(created);
        if(failed||recoveringGpu)return;
      }else{
        secondarySolver=created;
        secondaryOpenMs=performance.now()-started;
      }
    }
    if(!offline&&!sceneReady()){
      await holdScene(now);
      previous=now;requestAnimationFrame(tick);return;
    }
    if(holdSince){holdSince=0;syncEngineNotice();}
    if(!offline&&(!paused||dirty||reset||take.playing||trials.waiting)){
      const urgent=reset||dirty||stepOnce||pendingCapture||!!pendingThumb||pendingCopyImage||pendingShareImage;
      if(inFlightQueue.length>=MAX_IN_FLIGHT&&!urgent){
        requestAnimationFrame(tick);
        return;
      }
      const elapsed=(now-(previous||now-16.67))/1000;
      let dt=reset?0:stepOnce?1/60:paused?0:Math.min(elapsed,1/30)*config.speed;
      config.singleStep=stepOnce;
      config.drawing=pulse||activePointer!==null||!!stirring||wanderActive();
      if(now-lastInput>70){config.brush[2]=0;config.brush[3]=0;}
      config.contacts=[...touches.values()];
      for(const touch of config.contacts)if(now-touch.at>70)touch.force=[0,0];
      advanceJets(dt);advanceStir(dt);advanceWander(dt);advanceWaves(dt);advanceDrops(dt);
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
      const timelinePatch=timeline.advance(dt,!take.playing && !reset);
      if(timelinePatch)overrides=overrides?{...overrides,...timelinePatch}:timelinePatch;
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
      live._finger=(config.lightningEnabled||config.filmFoam)&&probeAt?uvOf(probeAt.x,probeAt.y):null; // the plasma ball follows the mouse, bubbles make way
      lastLive=experiment?null:{...live};
      if(experiment)trials.refuse(historyBlocker());
      else if(!reset&&activePointer===null&&!touches.size)trials.run(solver,live,paused?null:simClock);
      if(wantGround){
        wantGround=false;
        syncGround().then(ok=>{if(!ok&&!failed){wantGround=true;if(paused)dirty=true;}});
      }
      if(experiment){
        if(!document.body.classList.contains("comparing"))showSplit(true);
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
        const snapshotInterval=config.quality==="eco"?0.125:1/30;
        for(let i=0;i<steps;i++){
          const last=i===steps-1;
          // Keeps the state before simulated steps for the step-back button:
          // every step taken by hand, otherwise one every 1/30 s (125 ms in eco).
          if(dt>0 && (!paused || stepOnce) && !reset && !take.playing && !historyBlocker() && (stepOnce || simClock-lastSnapshot>=snapshotInterval-1e-6)){
            if(solver.snapshot({simClock,waveClock},{force:stepOnce}))lastSnapshot=simClock;
          }
          // Brush strokes and touches belong to the image, not to each step.
          solver.frame(last?live:{...live,drawing:false,contacts:[]},dt,reset,{render:last,playEffect:effects.play});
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
      timeline.refreshBookmark();
      labCurve.tick(now,simClock);
      output.afterImage(now,config.drawing||config.contacts.length>0,overrides);
      exporter.afterImage();
      if(camera)cameraHud.draw(hudOn,hudOn.has("fluid")?canvas:null,config.cameraGain??1);
      if(pendingCapture){pendingCapture=false;exporter.saveImage();}
      if(pendingThumb){const done=pendingThumb;pendingThumb=null;done(exporter.thumbnail());}
      if(pendingCopyImage){
        pendingCopyImage=false;
        bridge.copyImage(exporter.composite()).then(()=>flashLabel(el("copyImage"),"Image copiée")).catch(()=>flashLabel(el("copyImage"),"Copie refusée"));
      }
      if(pendingShareImage){
        pendingShareImage=false;
        bridge.shareImage(exporter.composite(),"Sillage — "+el("sceneTitle").textContent)
          .then(result=>flashLabel(el("shareImage"),result?.action==="shared"?"Image partagée":"Partage annulé"))
          .catch(()=>flashLabel(el("shareImage"),"Partage impossible"));
      }
      reset=false;stepOnce=false;dirty=false;pulse=false;
      config.brushStart=lastPoint;
      for(const [id,touch] of touches){touch.start=touch.end;if(touch.released)touches.delete(id);}
      const submitted=trackSubmittedWork();
      // The first image is out: the other scenes compile in the background, and the gallery gets ready.
      if(!warmed){warmed=true;submitted.then(()=>{if(!failed&&!recoveringGpu)startWarmUp();});}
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
      syncGround();
      renderAero();
      exporter.showClock(now);
      windowStart=now;frames=0;
    }
    requestAnimationFrame(tick);
  }catch(e){failure(e.message);}
}
try{
  solver=await makeSolver(canvas,failure,{config,onEngine:syncEngineNotice,onLost:onPrimaryLost});
  window.__sillage={get solver(){return solver;},get config(){return config;},get simClock(){return simClock;},get secondary(){return {alive:!!secondarySolver,openMs:secondaryOpenMs,solver:secondarySolver};},get experiment(){return experiment;},restart};
  document.querySelector(".engine").title=solver.adapter;el("perfAdapter").textContent=solver.adapter;
  bridge.setGpuCapabilities(solver.gpuInfo);
  el("hdrNote").textContent=solver.hdrCapable()?"Écran HDR détecté : les hautes lumières dépassent le blanc SDR.":"Aucun écran HDR détecté : la sortie reste identique en SDR.";
  showTake();drawMarks();
  syncEngineNotice();
  showState();windowStart=performance.now();requestAnimationFrame(tick);
}catch(e){failure(e.message);}

