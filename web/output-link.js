// The detached output (second screen, projector, OBS): a page of its own that follows this one,
// either by showing the canvas as a stream, or by running its own solver on the state sent here.
import {hasRelay,openRelay} from "./relay.js";

const el=id=>document.getElementById(id);

// state() is the whole composition; gesture() what the hand does right now; ball() where the ball of
// "Bille d'encre" lies, or null; photo() the picture used as pigment, as a data URL, or null.
export function makeOutputLink({canvas,state,gesture,ball,photo,flashLabel}){
  const channel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("sillage-output-v1"):null;
  // followers run their own fluid, viewers show the stream.
  let followers=0,viewers=0,lastSync=0,ballShown=false,photoSent;

  // The relay reaches an output in another browser (OBS); such an output listens to the relay only.
  let away=0;
  function post(message){
    try{channel?.postMessage(message);}catch{}
    if(away>0)relay?.post(message);
  }

  function sendState(reset=false){
    if(followers<=0)return;
    const picture=photo();
    if(picture!==photoSent)post({type:"photo",photo:photoSent=picture});
    post({type:"state",...state(),reset:!!reset});
  }
  function sendBall(){
    const place=ball();
    if(place||ballShown)post({type:"ball",ball:place});
    ballShown=!!place;
  }
  // Called after each image; the full state goes out once a second, in case a message was lost.
  function afterImage(now,moving,overrides){
    if(followers+viewers<=0)return;
    sendBall();
    if(followers<=0)return;
    if(moving||overrides)post({type:"gesture",...gesture(),modulation:overrides||null});
    if(now-lastSync>1000){lastSync=now;sendState();}
  }
  function hear(msg,far){
    if(!msg||typeof msg!=="object")return;
    if(msg.type==="ready"){
      if(msg.mode==="stream"){
        if(canvas.captureStream&&!window.__sillageOutputStream)window.__sillageOutputStream=canvas.captureStream(60);
        post({type:"stream-ready"});viewers++;
      }else if(msg.mode==="sync"){followers++;if(far)away++;photoSent=undefined;sendState(true);}
      sendBall();
    }else if(msg.type==="closed"){
      if(far)away=Math.max(0,away-1);
      if(msg.mode==="sync")followers=Math.max(0,followers-1);else viewers=Math.max(0,viewers-1);
    }
  }
  channel?.addEventListener("message",event=>hear(event.data,false));
  const relay=hasRelay?openRelay(msg=>hear(msg,true),()=>relay.post({type:"hello"})):null;
  // An output opened before this page, or left open while it reloaded, answers and is followed again.
  addEventListener("load",()=>channel?.postMessage({type:"hello"}),{once:true});
  el("openOutput").addEventListener("click",()=>{
    if(canvas.captureStream)try{window.__sillageOutputStream=canvas.captureStream(60);}catch{}
    window.open("output.html","sillage-output","popup,width=1280,height=800");
    try{channel?.postMessage({type:"stream-ready"});}catch{}
  });
  el("copyObsUrl").onclick=async()=>{
    const url=new URL("output.html?mode=sync",location.href).href;
    try{
      await navigator.clipboard.writeText(url);
      flashLabel(el("copyObsUrl"),hasRelay?"Lien OBS copié":"Copié, sans suivi dans OBS");
    }catch{window.prompt("Copier le lien OBS",url);}
  };
  el("copyObsUrl").title=hasRelay?"Source navigateur pour OBS : elle suit l’atelier en direct"
    :"OBS a son propre navigateur : il ne suit l’atelier qu’avec la version locale de Sillage";
  return {sendState,afterImage};
}
