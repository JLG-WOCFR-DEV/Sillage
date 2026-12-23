// C3 · The partition: keyframes for light, density and phase over 4, 6 or 8 s,
// plus the bookmark that brings the scene back to a chosen instant.
// app.js owns the simulation; this module owns the keys, the play head and the drawer.
import { createEmptyTimeline, evaluateTimeline, upsertKeyframe, removeKeyframe, buildLighthouseTimeline } from "./contracts.js";
import { paintRange } from "./settings.js";

const el=id=>document.getElementById(id);
const fr=v=>v.toFixed(2).replace(".",",");

// composition() names what is on screen (scene and look); openLook(key) shows a
// look; play() ends a pause; onChange() asks for a new frame; bookmark holds the
// solver side of "garder l'instant".
export function makeTimeline({config,refreshColors,composition,openLook,play,onChange,bookmark}){
  const button=el("timelineButton"),drawer=el("timelineDrawer");
  let score=createEmptyTimeline(6);
  let time=0;
  let playing=false;
  // A partition belongs to the scene it was written on: elsewhere it sleeps, keys kept.
  let owner=null;

  const hasKeys=()=>score.tracks.some(tr=>tr.keys.length>0);
  const applies=()=>hasKeys()&&owner===composition();
  const valuesAt=t=>evaluateTimeline(score,t);

  // Stopping, or leaving the keys, keeps the image exactly as it is shown.
  function stop(){
    if(!playing)return;
    playing=false;
    if(applies())refreshColors(valuesAt(time));
  }
  function syncBookmark(){
    const saveBtn=el("tlBookmarkSave"),blocker=bookmark.blocker();
    saveBtn.disabled=!!blocker || !bookmark.ready();
    saveBtn.title=blocker?`Garder l’instant · ${blocker}`:"Mémoriser l’état exact de la scène à cet instant";
    const loadBtn=el("tlBookmarkLoad"),other=bookmark.saved()&&!bookmark.has();
    loadBtn.disabled=!!blocker || !bookmark.has();
    loadBtn.title=blocker?`Retrouver l’instant · ${blocker}`:other?"Retrouver l’instant · gardé avec d’autres réglages (moteur, quantité ou qualité)":"Retrouver l’instant mémorisé";
  }
  function showTime(){
    el("tlScrub").value=time.toFixed(2);paintRange(el("tlScrub"));
    el("tlTime").textContent=`${fr(time)} / ${fr(score.duration)} s`;
    el("tlTracks").style.setProperty("--head",(time/score.duration*100).toFixed(2)+"%");
  }
  function seek(t){
    time=Math.max(0,Math.min(score.duration,t));
    if(applies()){refreshColors(valuesAt(time));onChange();}
    showTime();
  }
  function trackRow(tr){
    const dur=score.duration;
    const row=document.createElement("div");row.className="tl-track";
    const lbl=document.createElement("span");lbl.textContent=tr.label;
    const lane=document.createElement("div");lane.className="tl-lane";
    lane.onclick=e=>{const r=lane.getBoundingClientRect();seek((e.clientX-r.left)/r.width*dur);};
    for(const k of tr.keys){
      const dot=document.createElement("button");dot.type="button";dot.className="tl-key";
      dot.style.left=(k.t/dur*100).toFixed(2)+"%";
      dot.title=`${tr.label} à ${fr(k.t)} s : ${fr(k.v)}`;
      dot.setAttribute("aria-label",dot.title);
      const remove=()=>{score=removeKeyframe(score,tr.key,k.t);if(!hasKeys())playing=false;sync();};
      dot.onclick=e=>{e.stopPropagation();seek(k.t);};
      dot.ondblclick=e=>{e.stopPropagation();remove();};
      dot.onkeydown=e=>{if(e.key!=="Delete"&&e.key!=="Backspace")return;e.preventDefault();e.stopPropagation();remove();el("tlScrub").focus();};
      lane.append(dot);
    }
    row.append(lbl,lane);return row;
  }
  function sync(){
    const has=hasKeys(),awake=applies(),asleep=has&&!awake;
    el("tlDuration").value=String(score.duration);
    el("tlScrub").max=String(score.duration);
    showTime();
    el("tlPlay").textContent=playing?"■ Arrêter":"▶ Lire";
    el("tlPlay").disabled=!awake;el("tlClear").disabled=!has;
    el("tlPlay").setAttribute("aria-pressed",String(playing));
    el("tlHint").textContent=asleep?"Ces clés appartiennent à une autre scène : elles y restent en veille. « + Clé ici » commence une partition pour celle-ci."
      :has?"Une clé : cliquer pour y aller, Suppr ou double-clic pour l’effacer."
      :"Réglez la lumière, la densité ou la phase, puis « + Clé ici ». Avancez dans le temps et recommencez.";
    el("tlTracks").classList.toggle("asleep",asleep);
    syncBookmark();
    el("tlTracks").replaceChildren(...score.tracks.map(trackRow));
  }
  const refresh=()=>{if(!drawer.hidden)sync();};

  button.onclick=()=>{
    const open=drawer.hidden;
    drawer.hidden=!open;
    button.setAttribute("aria-expanded",String(open));
    if(open){sync();drawer.focus({preventScroll:true});}
  };
  el("tlClose").onclick=()=>{drawer.hidden=true;button.setAttribute("aria-expanded","false");button.focus();};
  el("tlDuration").onchange=()=>{
    const d=Number(el("tlDuration").value)||6;
    score={duration:d,tracks:score.tracks.map(tr=>({...tr,keys:tr.keys.filter(k=>k.t<=d)}))};
    time=Math.min(time,d);
    if(!hasKeys())playing=false;
    sync();
  };
  el("tlScrub").oninput=()=>seek(el("tlScrub").valueAsNumber);
  el("tlPlay").onclick=()=>{
    if(playing)stop();
    else if(applies()){playing=true;play();}
    sync();
  };
  el("tlAddKey").onclick=()=>{
    // Keys of another scene are replaced only when this one gets its own first key.
    if(!applies()){score=createEmptyTimeline(score.duration);owner=composition();}
    // While it plays, a key holds what is on screen, not the settings underneath.
    const shown=playing?{...config,...valuesAt(time)}:config;
    for(const tr of score.tracks){
      const val=shown[tr.key];
      if(typeof val==="number" && Number.isFinite(val))score=upsertKeyframe(score,tr.key,time,val);
    }
    sync();
  };
  el("tlLighthouse").onclick=()=>{
    openLook("panache");
    score=buildLighthouseTimeline();owner=composition();
    time=0;playing=true;play();
    sync();
  };
  el("tlClear").onclick=()=>{score=createEmptyTimeline(score.duration);playing=false;time=0;sync();};
  el("tlBookmarkSave").onclick=()=>{
    if(!bookmark.ready()||bookmark.blocker())return;
    const clock=bookmark.save(time);
    if(clock!==null)el("tlBookmarkLoad").textContent=`↺ ${clock.toFixed(1).replace(".",",")} s`;
    syncBookmark();
  };
  el("tlBookmarkLoad").onclick=()=>{
    if(!bookmark.ready()||bookmark.blocker())return;
    const meta=bookmark.restore();
    if(meta){
      if(Number.isFinite(meta.timelineTime))time=meta.timelineTime;
      onChange();sync();
    }else{
      el("tlBookmarkLoad").textContent="↺ Retrouver";
      syncBookmark();
    }
  };

  return {
    get time(){return time;},
    applies,valuesAt,refresh,
    refreshBookmark(){if(!drawer.hidden)syncBookmark();},
    // One frame of playback: the values to lay over the settings, or null.
    // Playback stops by itself when another scene is on screen.
    advance(dt,running){
      if(!playing)return null;
      if(!applies()){
        if(hasKeys()){playing=false;sync();}
        return null;
      }
      if(!running)return null;
      time=(time+dt)%score.duration;
      if(!drawer.hidden)showTime();
      return valuesAt(time);
    },
    // Projects keep the partition only when it belongs to the scene on screen.
    data:()=>applies()?score:null,
    load(saved){
      score=saved?{duration:saved.duration,tracks:saved.tracks.map(tr=>({...tr,keys:tr.keys.map(k=>({...k}))}))}:createEmptyTimeline(6);
      time=0;playing=false;owner=saved?composition():null;
      refresh();
    },
    reset(){
      score=createEmptyTimeline(6);time=0;playing=false;owner=null;
      bookmark.clear();el("tlBookmarkLoad").textContent="↺ Retrouver";
      sync();
    }
  };
}
