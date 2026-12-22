// The detached output (second screen, projector, OBS): a page of its own that follows this one,
// either by showing the canvas as a stream, or by running its own solver on the state sent here.
const el=id=>document.getElementById(id);

// state() is the whole composition; gesture() what the hand does right now; ball() where the ball of
// "Bille d'encre" lies, or null.
export function makeOutputLink({canvas,state,gesture,ball,flashLabel}){
  const channel=typeof BroadcastChannel!=="undefined"?new BroadcastChannel("sillage-output-v1"):null;
  // followers run their own fluid, viewers show the stream.
  let followers=0,viewers=0,lastSync=0,ballShown=false;

  function sendState(reset=false){
    if(!channel||followers<=0)return;
    try{channel.postMessage({type:"state",...state(),reset:!!reset});}catch{}
  }
  function sendBall(){
    const place=ball();
    if(place||ballShown)try{channel.postMessage({type:"ball",ball:place});}catch{}
    ballShown=!!place;
  }
  // Called after each image; the full state goes out once a second, in case a message was lost.
  function afterImage(now,moving,overrides){
    if(!channel||followers+viewers<=0)return;
    sendBall();
    if(followers<=0)return;
    if(moving||overrides)try{channel.postMessage({type:"gesture",...gesture(),modulation:overrides||null});}catch{}
    if(now-lastSync>1000){lastSync=now;sendState();}
  }
  channel?.addEventListener("message",event=>{
    const msg=event.data;
    if(!msg||typeof msg!=="object")return;
    if(msg.type==="ready"){
      if(msg.mode==="stream"){
        if(canvas.captureStream&&!window.__sillageOutputStream)window.__sillageOutputStream=canvas.captureStream(60);
        channel.postMessage({type:"stream-ready"});viewers++;
      }else if(msg.mode==="sync"){followers++;sendState(true);}
      sendBall();
    }else if(msg.type==="closed"){
      if(msg.mode==="sync")followers=Math.max(0,followers-1);else viewers=Math.max(0,viewers-1);
    }
  });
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
      flashLabel(el("copyObsUrl"),"Lien OBS copié");
    }catch{window.prompt("Copier le lien OBS",url);}
  };
  return {sendState,afterImage};
}
