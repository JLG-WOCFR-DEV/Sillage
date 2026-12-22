// The detached output (second screen, projector, OBS): a page of its own that follows this one,
// either by showing the canvas as a stream, or by running its own solver on the state sent here.
const el=id=>document.getElementById(id);

// state() is the whole composition; gesture(overrides) what the hand and the sound do right now.
export function makeOutputLink({canvas,state,gesture,flashLabel}){
  const channel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("sillage-output-v1"):null;
  let followers=0,lastSync=0;

  function sendState(reset=false){
    if(!channel||followers<=0)return;
    try{channel.postMessage({type:"state",...state(),reset:!!reset});}catch{}
  }
  // Called after each image; the full state goes out once a second, in case a message was lost.
  function afterImage(now,moving,overrides){
    if(!channel||followers<=0)return;
    if(moving||overrides)try{channel.postMessage({type:"gesture",...gesture(),modulation:overrides||null});}catch{}
    if(now-lastSync>1000){lastSync=now;sendState();}
  }
  channel?.addEventListener("message",event=>{
    const msg=event.data;
    if(!msg||typeof msg!=="object")return;
    if(msg.type==="ready"){
      if(msg.mode==="stream"){
        if(canvas.captureStream&&!window.__sillageOutputStream)window.__sillageOutputStream=canvas.captureStream(60);
        channel.postMessage({type:"stream-ready"});
      }else if(msg.mode==="sync"){followers++;sendState(true);}
    }else if(msg.type==="closed"&&msg.mode==="sync")followers=Math.max(0,followers-1);
  });
  el("openOutput").addEventListener("click",()=>{
    if(canvas.captureStream)try{window.__sillageOutputStream=canvas.captureStream(60);}catch{}
    window.open("/output","sillage-output","popup,width=1280,height=800");
    try{channel?.postMessage({type:"stream-ready"});}catch{}
  });
  el("copyObsUrl").onclick=async()=>{
    const url=new URL("/output?mode=sync",location.href).href;
    try{
      await navigator.clipboard.writeText(url);
      flashLabel(el("copyObsUrl"),"Lien OBS copié");
    }catch{window.prompt("Copier le lien OBS",url);}
  };
  return {sendState,afterImage};
}
