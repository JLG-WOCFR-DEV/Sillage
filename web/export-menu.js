// Everything that leaves the studio as a file: the image, the video, the loop, the contact sheet,
// with their framing and preferences. app.js owns the simulation; this module asks it to step.
import { exportSeamlessLoop } from "./loop-export.js";
import { exportSubstepPlan, computeCropRect } from "./contracts.js";
import { recordingOptions } from "./studio.js";
import { loadRecoverySnapshot } from "./project-io.js";
import { drawOrb } from "./orb.js";
import { withDuration } from "./webm.js";

const el=id=>document.getElementById(id);
const storageKey="sillage.export.v1";
const defaults={videoQuality:"high",videoFps:"60",loopDuration:"6",aspect:"full"};

function save(blob,name){
  const url=URL.createObjectURL(blob),link=document.createElement("a");
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}

// surfaces() lists the canvases on screen; ball() is where the ball lies on the first one, or null. partition() is the timeline. onChange() follows a recording
// that starts or ends. sim steps the simulation outside the display loop:
//   settle() waits for the engines of the scene, ready() for the graphics card (before drawing, never
//   between drawing and reading: a WebGPU canvas empties as soon as the browser takes its image);
//   hold() stops the display loop and returns what lets it go again, or null if something holds it already;
//   step(values,dt,render) plays the gestures of the scene and advances it.
export function makeExports({canvas,surfaces,ball,config,refreshColors,sessionId,partition,onChange,sim}){
  const menu=el("exportMenu"),canRecord=!!(window.MediaRecorder&&canvas.captureStream);
  const prefs={...defaults};
  let recording=null,loop=null;
  try{Object.assign(prefs,JSON.parse(localStorage.getItem(storageKey))??{});}catch{}
  el("record").disabled=!canRecord;

  const newTarget=()=>{const target=document.createElement("canvas");target.width=0;return target;};
  // The canvases side by side, cropped to the chosen framing.
  function composite(target=newTarget(),labels=true){
    const rect=el("surfaces").getBoundingClientRect();
    const scale=canvas.width/canvas.clientWidth;
    const fullW=Math.round(rect.width*scale),fullH=Math.round(rect.height*scale);
    // A recording keeps the framing and size it started with, even if the window changes.
    target.framing??=prefs.aspect||"full";
    const crop=computeCropRect(fullW,fullH,target.framing);
    if(!target.width){target.width=crop.width;target.height=crop.height;}
    const kx=target.width/crop.width,ky=target.height/crop.height;
    const sx=fullW/rect.width*kx,sy=fullH/rect.height*ky;
    const ctx=target.getContext("2d");
    ctx.clearRect(0,0,target.width,target.height);
    for(const surface of surfaces()){
      const r=surface.getBoundingClientRect();
      ctx.drawImage(surface,(r.left-rect.left)*sx-crop.x*kx,(r.top-rect.top)*sy-crop.y*ky,r.width*sx,r.height*sy);
    }
    // The laboratory: each half carries the name it has on screen.
    if(labels&&surfaces().length>1)surfaces().forEach((surface,i)=>{
      const r=surface.getBoundingClientRect(),text=el(i?"caseB":"caseA").textContent;
      const left=Math.max(0,(r.left-rect.left)*sx-crop.x*kx),right=Math.min(target.width,(r.right-rect.left)*sx-crop.x*kx);
      const top=Math.max(0,(r.top-rect.top)*sy-crop.y*ky);
      if(right-left<40*sx)return;
      ctx.save();ctx.font=`600 ${13*sx}px "Inter","Segoe UI",sans-serif`;ctx.textAlign="center";ctx.textBaseline="middle";
      const w=Math.min(right-left-12*sx,ctx.measureText(text).width+24*sx),x=(left+right)/2,y=top+28*sx;
      ctx.fillStyle="#14151bdb";ctx.beginPath();ctx.roundRect(x-w/2,y-14*sx,w,28*sx,14*sx);ctx.fill();
      ctx.fillStyle="#fff";ctx.fillText(text,x,y,w-16*sx);ctx.restore();
    });
    const orb=ball();
    if(orb){
      const r=canvas.getBoundingClientRect();
      drawOrb(ctx,(r.left-rect.left+orb.x)*sx-crop.x*kx,(r.top-rect.top+orb.y)*sy-crop.y*ky,orb.d*sx,sx);
    }
    return target;
  }
  // A small JPEG of the current image, cropped to the gallery's 16:10 cards.
  function thumbnail(){
    const source=composite(undefined,false),t=document.createElement("canvas");t.width=240;t.height=150;
    const ratio=t.width/t.height,sw=Math.min(source.width,source.height*ratio),sh=sw/ratio;
    t.getContext("2d").drawImage(source,(source.width-sw)/2,(source.height-sh)/2,sw,sh,0,0,t.width,t.height);
    try{return t.toDataURL("image/jpeg",.72);}catch{return null;}
  }
  const saveImage=()=>composite().toBlob(blob=>{if(blob)save(blob,"Sillage-"+el("sceneTitle").textContent+".png");},"image/png");

  function syncCropGuide(){
    const guide=el("cropGuide"),aspect=prefs.aspect||"full";
    if(aspect==="full"){guide.hidden=true;return;}
    const rect=el("surfaces").getBoundingClientRect();
    const c=computeCropRect(rect.width,rect.height,aspect),scale=canvas.width/Math.max(1,canvas.clientWidth);
    guide.hidden=false;
    Object.assign(el("cropFrame").style,{left:(rect.left+c.x)+"px",top:(rect.top+c.y)+"px",width:c.width+"px",height:c.height+"px"});
    el("cropLabel").textContent=`${aspect} · ${Math.round(c.width*scale)}×${Math.round(c.height*scale)}`;
  }
  new ResizeObserver(syncCropGuide).observe(el("surfaces"));
  syncCropGuide();

  function showRecording(){
    const on=!!recording||!!loop;
    el("recIndicator").hidden=!on;
    el("exportButton").classList.toggle("recording",on);
    el("recordLabel").textContent=recording?"Arrêter l’enregistrement":"Enregistrer une vidéo";
    el("record").querySelector("use").setAttribute("href",recording?"#i-stop":"#i-rec");
  }
  const closeMenu=()=>{if(menu.matches(":popover-open"))menu.hidePopover();};
  const stopRecording=()=>{if(recording?.recorder.state==="recording")recording.recorder.stop();};
  el("recIndicator").onclick=()=>{
    if(loop){loop.abort();return;}
    el("record").click();
  };
  el("record").onclick=()=>{
    closeMenu();
    if(recording){stopRecording();return;}
    const fps=Number(prefs.videoFps)||60,quality={standard:.55,high:1,max:2}[prefs.videoQuality]??1;
    const target=composite();
    const stream=target.captureStream(fps);
    try{
      const options=recordingOptions(target.width,target.height,fps,quality);
      const recorder=new MediaRecorder(stream,options.mimeType?{mimeType:options.mimeType,videoBitsPerSecond:options.videoBitsPerSecond}:{videoBitsPerSecond:options.videoBitsPerSecond});
      const chunks=[];
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder.onstop=async()=>{
        const seconds=(performance.now()-recording.started)/1000;
        stream.getTracks().forEach(track=>track.stop());
        recording=null;showRecording();onChange();
        if(chunks.length)save(await withDuration(new Blob(chunks,{type:recorder.mimeType}),seconds),"Sillage."+(recorder.mimeType.includes("mp4")?"mp4":"webm"));
      };
      recorder.start(1000);recording={target,recorder,started:performance.now()};showRecording();onChange();
    }catch(error){stream.getTracks().forEach(track=>track.stop());window.alert(error.message);}
  };

  menu.addEventListener("toggle",e=>{
    if(e.newState!=="open")return;
    const codec=el("capVideo").textContent;
    el("exportTransparent").checked=!!config.transparent;
    el("exportCodec").textContent=codec&&codec!=="—"?"· "+codec:"";
    syncCropGuide();showPrefs();
    loadRecoverySnapshot(sessionId).then(snap=>{
      const button=el("recoverProject"),at=snap&&new Date(snap.savedAt);
      button.disabled=!snap;
      el("recoverLabel").textContent=snap?`Session précédente · ${snap.name||"sans nom"}`:"Aucune session à récupérer";
      button.title=snap?`Rouvrir la composition de la session précédente${Number.isFinite(+at)?", enregistrée le "+at.toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):""}`:"La composition de la session précédente apparaîtra ici";
    });
  });
  const tabs=[...menu.querySelectorAll("[data-export-tab]")];
  function showTab(id){
    for(const tab of tabs){const on=tab.dataset.exportTab===id;tab.setAttribute("aria-pressed",String(on));el(tab.dataset.exportTab).hidden=!on;}
    el("exportFraming").hidden=id==="exportProject";
  }
  for(const tab of tabs)tab.onclick=()=>showTab(tab.dataset.exportTab);
  // What is running must be there to be stopped.
  menu.addEventListener("beforetoggle",e=>{if(e.newState==="open"&&(recording||loop))showTab("exportVideo");});
  const choices=[...menu.querySelectorAll("[data-pref] button")],prefOf=button=>button.closest("[data-pref]").dataset.pref;
  function showPrefs(){for(const b of choices)b.setAttribute("aria-pressed",String(b.dataset.value===prefs[prefOf(b)]));}
  for(const b of choices)b.onclick=()=>{
    prefs[prefOf(b)]=b.dataset.value;
    try{localStorage.setItem(storageKey,JSON.stringify(prefs));}catch{}
    showPrefs();syncCropGuide();
  };
  el("exportTransparent").onchange=e=>refreshColors({transparent:e.target.checked});
  for(const id of ["capture","copyImage","shareImage","share","openOutput"])el(id).addEventListener("click",closeMenu);

  async function exportLoop(format){
    closeMenu();
    if(loop||recording||!sim.exists())return;
    const controller=loop=new AbortController();
    await sim.settle();
    const release=sim.hold();
    if(!release){loop=null;return;}
    const buttons=[el("exportLoopVideo"),el("exportLoopGif"),el("record")];
    el("recTime").textContent="Boucle 0 %";
    for(const button of buttons)button.disabled=true;
    showRecording();
    try{
      const score=partition().applies()?partition():null;
      // A cropped or side-by-side loop, or one with the ball, is composed first; otherwise the canvas is read directly.
      const framed=(prefs.aspect||"full")!=="full"||surfaces().length>1||!!ball();
      const source=framed?composite():canvas;
      let clock=0;
      const {blob,ext}=await exportSeamlessLoop({
        canvas:source,format,signal:controller.signal,
        durationSec:Number(prefs.loopDuration)||6,
        fps:format==="gif"?24:(Number(prefs.videoFps)||30),
        onProgress:fraction=>{el("recTime").textContent="Boucle "+Math.round(fraction*100)+" %";},
        stepFrame:async dt=>{
          await sim.ready();
          // 24 and 30 fps images take several physical steps of 1/60 s at most, so MPM integrates exact time.
          const {subN,stepDt}=exportSubstepPlan(dt,1/60);
          for(let s=0;s<subN;s++){
            sim.step(score?.valuesAt(clock),stepDt,s===subN-1);
            clock+=stepDt;
          }
          if(framed)composite(source);
        }
      });
      save(blob,"sillage-boucle."+ext);
    }catch(err){
      if(err?.name!=="AbortError")window.alert("Export de boucle impossible : "+(err?.message||err));
    }finally{
      loop=null;
      for(const button of buttons)button.disabled=false;
      el("record").disabled=!canRecord;
      release();showRecording();
    }
  }
  el("exportLoopVideo").onclick=()=>exportLoop("video");
  el("exportLoopGif").onclick=()=>exportLoop("gif");

  // Four moments, 0.6 s apart, on one sheet.
  el("exportContactSheet").onclick=async()=>{
    closeMenu();
    if(loop||recording||!sim.exists())return;
    await sim.settle();
    const release=sim.hold();
    if(!release)return;
    try{
      // Tiles take the shape of the chosen framing, so nothing is letterboxed.
      const probe=composite(),ratio=probe.width/probe.height;
      const area=640*400,tileH=Math.round(Math.sqrt(area/ratio)),tileW=Math.round(tileH*ratio),pad=12,foot=34;
      const sheet=document.createElement("canvas");
      sheet.width=tileW*2+pad*3;sheet.height=tileH*2+pad*3+foot;
      const ctx=sheet.getContext("2d");
      ctx.fillStyle="#0b0d12";ctx.fillRect(0,0,sheet.width,sheet.height);
      const stepCount=36; // 0.6 s at 60 Hz between tiles
      const score=partition().applies()?partition():null,from=partition().time;
      for(let idx=0;idx<4;idx++){
        await sim.ready();
        if(idx===0)sim.step(score?.valuesAt(from),0,true);
        else for(let s=0;s<stepCount;s++)sim.step(score?.valuesAt(from+idx*.6-.6+(s+1)/60),1/60,s===stepCount-1);
        const frame=composite();
        const x=pad+idx%2*(tileW+pad),y=pad+Math.floor(idx/2)*(tileH+pad);
        const scale=Math.min(tileW/Math.max(1,frame.width),tileH/Math.max(1,frame.height));
        const dw=Math.round(frame.width*scale),dh=Math.round(frame.height*scale);
        ctx.fillStyle="#000";ctx.fillRect(x,y,tileW,tileH);
        ctx.drawImage(frame,x+Math.floor((tileW-dw)/2),y+Math.floor((tileH-dh)/2),dw,dh);
        ctx.fillStyle="rgba(0,0,0,.62)";ctx.fillRect(x+8,y+8,74,20);
        ctx.fillStyle="#fff";ctx.font="600 12px ui-monospace,monospace";
        ctx.fillText(`+${(idx*.6).toFixed(1).replace(".",",")} s`,x+14,y+22);
      }
      ctx.fillStyle="rgba(255,255,255,.78)";ctx.font="600 13px system-ui,sans-serif";
      ctx.fillText(`Sillage · ${el("sceneTitle").textContent||"Composition"} · ${(prefs.aspect||"full")==="full"?"Toile":prefs.aspect}`,pad,sheet.height-12);
      const blob=await new Promise(r=>sheet.toBlob(r,"image/png"));
      if(blob)save(blob,"sillage-planche.png");
    }finally{release();}
  };

  return {
    composite,thumbnail,saveImage,
    get recording(){return !!recording;},
    // After each image: the video takes it.
    afterImage(){if(recording)composite(recording.target);},
    showClock(now){
      if(!recording)return;
      const t=Math.floor((now-recording.started)/1000);
      el("recTime").textContent=Math.floor(t/60)+":"+String(t%60).padStart(2,"0");
    },
    // Back to a first launch: nothing under way, preferences forgotten.
    reset(){
      loop?.abort();stopRecording();
      try{localStorage.removeItem(storageKey);}catch{}
      Object.assign(prefs,defaults);syncCropGuide();
    }
  };
}
