export const maxParticles=1048576;
// Below this the buffer stays small; the foam look asks for up to a million grains.
const baseCapacity=200000;

const shaderCode=`
struct Params {
  time:vec4f, // step, sim time, active count, first index to initialize
  view:vec4f, // viewport pixels, marker radius in pixels, trail duration
  style:vec4f, // opacity, palette phase, coloring mode (4 = foam, 5 = sparks of the fire), density masking
  bounds:vec4f, // tunnel (0/1), solidActive (0/1), inflow (ref-cells/s), solidEdited (0/1)
  colors:array<vec4f,8>,
}
struct Tracer { pos:vec2f, clock:f32, life:f32, history:array<vec2f,4>, ink:f32, speed:f32 }
@group(0) @binding(0) var<uniform> cfg:Params;
@group(0) @binding(1) var velocity:texture_2d<f32>;
@group(0) @binding(2) var linearSampler:sampler;
@group(0) @binding(3) var<storage,read_write> moving:array<Tracer>;
@group(0) @binding(4) var<storage,read> visible:array<Tracer>;
@group(0) @binding(5) var dye:texture_2d<f32>;
@group(0) @binding(6) var solid:texture_2d<f32>;

fn hash(i:u32)->f32{
 var x=i; x=(x^(x>>16u))*0x7feb352du; x=(x^(x>>15u))*0x846ca68bu;
 return f32(x^(x>>16u))/4294967296.0;
}
fn sampleSolid(p:vec2f)->vec4f{
 return textureSampleLevel(solid,linearSampler,clamp(p,vec2f(0.0),vec2f(1.0)),0);
}
fn flow(p:vec2f)->vec2f{
 if(cfg.bounds.x>0.5 && p.x<=0.0){return vec2f(cfg.bounds.z/320.0,0.0);}
 if(cfg.bounds.y>0.5 && sampleSolid(p).g<=0.0){return vec2f(0.0);}
 let halfCell=.5/vec2f(textureDimensions(velocity));
 let q=clamp(p,vec2f(0.0),vec2f(1.0));
 return vec2f(textureSampleLevel(velocity,linearSampler,q-vec2f(halfCell.x,0),0).x,
              textureSampleLevel(velocity,linearSampler,q-vec2f(0,halfCell.y),0).y)/vec2f(320,200);
}
fn spawnFluidPos(seed:u32, atInlet:bool)->vec2f{
 let margin=0.004;
 for(var attempt=0u;attempt<12u;attempt++){
   let s=seed+attempt*1597u;
   let px=select(hash(s*2u),0.004+0.012*hash(s*2u),atInlet);
   let py=0.01+0.98*hash(s*2u+1u);
   let p=vec2f(px,py);
   if(cfg.bounds.y<0.5 || sampleSolid(p).g>margin){return p;}
 }
 return vec2f(0.005,0.05+0.90*hash(seed+991u));
}
@compute @workgroup_size(128) fn advance(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;if(i>=u32(cfg.time.z)){return;}
 var t=moving[i];
 let dt=cfg.time.x;
 let tunnel=cfg.bounds.x>0.5;
 let hasSolid=cfg.bounds.y>0.5;
 let margin=0.004;
 let needsInit=i>=u32(cfg.time.w)||t.life<=0.0;
 let seed=i+u32(cfg.time.y*997.0)*7477u+13u;
 // Trails move in steps: each grain starts its clock at its own moment, or grains born together line up in columns.
 let period=max(.015,cfg.view.w*.10);
 let phase=period*hash(seed+57u);
 if(needsInit){
   let atInlet=tunnel && i<u32(cfg.time.w);
   t.pos=spawnFluidPos(seed,atInlet);
   t.life=7.0+15.0*hash(seed+813u);
   // Foam: grains start on an even lattice and never expire, so the flow
   // gathers them into filaments and leaves bubble-like voids between them.
   if(cfg.style.z==4 && !atInlet){
     let n=u32(cfg.time.z);let cols=u32(ceil(sqrt(f32(n)*1.6)));let rows=(n+cols-1u)/cols;
     let jitter=vec2f(hash(i*3u+7u),hash(i*3u+11u))-.5;
     let lattice=(vec2f(f32(i%cols),f32(i/cols))+.5+.35*jitter)/vec2f(f32(cols),f32(rows));
     if(!hasSolid || sampleSolid(lattice).g>margin){t.pos=lattice;}
     t.life=1e9;
   }
   if(cfg.style.z==5){
     // A spark is born in the hot gas (the ink is then the fire: g = heat) and goes out in a second or two.
     t.life=0.0;
     for(var k=0u;k<8u&&t.life<=0.0;k++){
       let p=vec2f(hash(seed+k*919u),.25+.72*hash(seed+k*919u+5u));
       if(textureSampleLevel(dye,linearSampler,p,0).g>.7){t.pos=p;t.life=.4+2.2*pow(hash(seed+813u),2.0);}
     }
   }
   for(var k=0;k<4;k++){t.history[k]=t.pos;}
   t.clock=phase;
 }else if(dt>0){
   t.clock+=dt;t.life-=dt;
   if(t.clock>=period){
     t.history[3]=t.history[2];t.history[2]=t.history[1];t.history[1]=t.history[0];t.history[0]=t.pos;t.clock=0;
   }
   let mid=t.pos+0.5*dt*flow(t.pos);
   var nextPos=t.pos+dt*flow(mid);
   if(tunnel && nextPos.x>=0.996){
     t.pos=spawnFluidPos(seed+517u,true);
     for(var k=0;k<4;k++){t.history[k]=t.pos;}
     t.clock=phase;t.life=select(7.0+15.0*hash(seed+813u),1e9,cfg.style.z==4);
   }else{
     t.pos=clamp(nextPos,vec2f(.0005),vec2f(.9995));
   }
 }
 // Enforce strict obstacle containment (during motion AND live mask editing).
 if(hasSolid){
   let s=sampleSolid(t.pos);
   if(s.g<=margin){
     let n=s.ba;let len=length(n);
     var pushed=t.pos;
     if(len>1e-4){
       pushed=clamp(t.pos+(n/len)*(margin-s.g+0.002)/vec2f(1.6,1.0),vec2f(.001),vec2f(.999));
     }
     if(sampleSolid(pushed).g>margin*0.5){
       t.pos=pushed;
       // Clamp history points out of solid so trails never cut across walls.
       for(var k=0;k<4;k++){
         if(sampleSolid(t.history[k]).g<=0.0){t.history[k]=t.pos;}
       }
     }else{
       t.pos=spawnFluidPos(seed+2311u,tunnel);
       for(var k=0;k<4;k++){t.history[k]=t.pos;}
       t.clock=phase;
     }
   }
 }
 if(cfg.style.z==6){
   // Dust in the aurora: "dye" is the light of the curtains (its columns lean, see aurora.js). Green here, violet there.
   let light=textureSampleLevel(dye,linearSampler,vec2f(.5+(t.pos.x-.5)/(1.36*mix(.76,1.0,t.pos.y)),t.pos.y),0);
   var below=0.0;
   for(var k=-3;k<=3;k++){below+=textureSampleLevel(dye,linearSampler,vec2f(.5+(t.pos.x-.5)/(1.36*mix(.76,1.0,t.pos.y))+f32(k)*.03,t.pos.y),0).a/7.0;}
   t.ink=light.r+.8*below;t.speed=light.g+.4*below;
 }else{
   t.ink=textureSampleLevel(dye,linearSampler,t.pos,0).x;
   t.speed=length(flow(t.pos));
 }
 moving[i]=t;
}
struct Sprite { @builtin(position) pos:vec4f, @location(0) uv:vec2f,@location(1) color:vec4f }
@vertex fn sprite(@builtin(vertex_index) vertex:u32,@builtin(instance_index) i:u32)->Sprite{
 let t=visible[i];let seg=vertex/6u;
 let corners=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1));
 let corner=corners[vertex%6u];let aspect=cfg.view.x/cfg.view.y;
 let scale=min(vec2f(1),vec2f(aspect/1.6,1.6/aspect));
 var a=t.pos;var b=t.pos;
 if(cfg.view.w>0){b=t.history[seg];if(seg>0u){a=t.history[seg-1u];}}
 let delta=(a-b)*cfg.view.xy/scale;
 let axis=select(vec2f(1,0),delta/max(length(delta),.00001),length(delta)>.001);
 let foam=cfg.style.z==4;let flake=cfg.style.z==6;
 let bulk=hash(i+79u);
 let radius=select(select(cfg.view.z*(.6+.8*bulk),cfg.view.z*(.55+1.6*pow(bulk,12.0)),flake),cfg.view.z*.55,foam)*mix(1.0,.25,f32(seg)/3.0);
 let px=(a+b)*.5+(axis*corner.x*(.5*length(delta)+radius)+vec2f(-axis.y,axis.x)*corner.y*radius)*scale/cfg.view.xy;
 let shift=vec2f(0,select(0.0,(1.0-scale.y)*.5,cfg.bounds.x>.5));
 let ndc=(px-.5-shift)*vec2f(2,-2)/scale;
 let u=fract(hash(i+31u)+cfg.style.y)*8.0;let idx=u32(u);
 var color=mix(cfg.colors[idx].rgb,cfg.colors[(idx+1u)%8u].rgb,fract(u));
 if(cfg.style.z==1){color=vec3f(1,.95,.81);}if(cfg.style.z==2){color=vec3f(.13,.16,.22);}
 if(cfg.style.z==3){let heat=smoothstep(.02,.42,t.speed);color=mix(vec3f(.55,.025,.002),vec3f(3.2,1.35,.14),heat);}
 if(cfg.style.z==5){color=mix(vec3f(1.6,.10,.01),vec3f(3.6,1.7,.45),smoothstep(.1,1.3,t.life));}
 if(foam){
   // Soap foam: slow grains glow violet, fast ones turn azure, the fastest froth white.
   let x=smoothstep(.0,.34,t.speed);
   color=mix(vec3f(.17,.03,.21),vec3f(.06,.46,1.0),x)+vec3f(.8,.93,1.0)*x*x*x*.35;
   color*=.8+.4*hash(i+5u);
 }
 var glow=select(mix(1.0,smoothstep(.02,.84,t.ink),cfg.style.w),1.0,foam||cfg.style.z==5);
 if(flake){
   // A flake turns on itself and flashes when it faces the eye.
   let turn=cfg.time.y*(.5+2.2*hash(i+401u))+6.283*hash(i+977u);
   let flash=pow(.5+.5*cos(turn),18.0);
   let green=mix(cfg.colors[4].rgb,vec3f(1),.35);let violet=mix(cfg.colors[2].rgb,vec3f(1),.30);
   color=(green*min(t.ink,2.5)+violet*min(t.speed,2.5)*.8+vec3f(.10,.16,.24)*(1.0-.6*cfg.style.w))*(.14+2.6*flash);
   glow=.25+.75*hash(i+5u);
 }
 let fade=(1.0-f32(seg)*.23)*glow;
 return Sprite(vec4f(ndc,0,1),corner,vec4f(color,cfg.style.x*fade*min(t.life*4.0,1.0)));
}
@fragment fn paint(s:Sprite)->@location(0) vec4f{
 let a=s.color.a*(1.0-smoothstep(.35,1.0,length(s.uv)));
 return vec4f(s.color.rgb,a);
}`;

export async function makeTracers(device,format) {
  const shader=device.createShaderModule({label:"Traceurs lagrangiens",code:shaderCode});
  const diag=await shader.getCompilationInfo();
  const errs=diag.messages.filter(m=>m.type==="error");
  if(errs.length)throw Error("particles.wgsl: "+errs.map(e=>e.lineNum+" "+e.message).join("\n"));
  function spritePipeline(additive){
    const blend={
      color:{srcFactor:"src-alpha",dstFactor:additive?"one":"one-minus-src-alpha"},
      alpha:{srcFactor:"one",dstFactor:"one-minus-src-alpha"}
    };
    return device.createRenderPipelineAsync({label:additive?"drawEmbers":"drawTracers",layout:"auto",
      vertex:{module:shader,entryPoint:"sprite"},fragment:{module:shader,entryPoint:"paint",targets:[{format,blend}]}});
  }
  const [compute,render,embers]=await Promise.all([
    device.createComputePipelineAsync({label:"advanceTracers",layout:"auto",compute:{module:shader,entryPoint:"advance"}}),
    spritePipeline(false),spritePipeline(true)
  ]);
  let activePipeline=render;
  const params=device.createBuffer({size:192,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const sampler=device.createSampler({minFilter:"linear",magFilter:"linear"});
  const data=new Float32Array(48);
  let buffer,renderGroups=new Map(),groups=new WeakMap(),count=0,vertices=6,lastSolid=null,capacity=0,lastFoam=false,lastSparks=false;
  function update(pass,velocity,ink,solidView,config,dt,time,reset,canvas,colors,solidActive,solidChanged,fire,aurora){
    // "Braises" over a fire are its sparks. They start again when the fire comes or goes.
    let previous=count;
    count=Math.min(maxParticles,Math.max(0,Math.floor(config.particles??0)));
    if(!count)return;
    // The foam lattice depends on the count: rebuild it whenever either changes.
    const foam=config.particleColor===4;
    const sparks=!!fire&&config.particleColor===3;
    if(sparks!==lastSparks){previous=0;lastSparks=sparks;}
    if(foam!==lastFoam||(foam&&count!==previous)){previous=0;lastFoam=foam;}
    if(!buffer||count>capacity){
      // The old buffer may still be referenced by this frame's encoder: let GC reclaim it.
      previous=0;renderGroups=new Map();groups=new WeakMap();
      capacity=count>baseCapacity?maxParticles:baseCapacity;
      buffer=device.createBuffer({label:"positions et historique des traceurs",size:capacity*56,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
      for(const pipeline of [render,embers]){
        renderGroups.set(pipeline,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
          {binding:0,resource:{buffer:params}},{binding:4,resource:{buffer}}]}));
      }
    }
    if(solidView!==lastSolid){groups=new WeakMap();lastSolid=solidView;}
    const flakes=!!aurora&&config.particleColor===5;
    if(flakes)ink=aurora;
    activePipeline=config.particleColor===3||foam||flakes?embers:render;
    const trail=config.trail??0;
    vertices=trail>0?24:6;
    data.set([dt,time,count,reset?0:previous,canvas.width,canvas.height,(config.particleSize??1.25)*canvas.width/(canvas.clientWidth||canvas.width),
      trail,config.particleOpacity??.7,(config.phase??0)/360,sparks?5:flakes?6:config.particleColor===5?0:config.particleColor??0,config.particleInk??.55,
      config.tunnel?1:0,solidActive?1:0,config.inflow??70,solidChanged?1:0]);
    data.set(colors,16);
    device.queue.writeBuffer(params,0,data);
    if(dt===0&&!reset&&!solidChanged&&count<=previous&&previous>0)return;
    if(!groups.has(velocity))groups.set(velocity,new WeakMap());
    const inkGroups=groups.get(velocity);
    if(!inkGroups.has(ink))inkGroups.set(ink,device.createBindGroup({layout:compute.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:params}},{binding:1,resource:velocity},{binding:2,resource:sampler},
      {binding:3,resource:{buffer}},{binding:5,resource:ink},{binding:6,resource:solidView}]}));
    pass.setPipeline(compute);pass.setBindGroup(0,inkGroups.get(ink));pass.dispatchWorkgroups(Math.ceil(count/128));
  }
  function draw(pass){
    if(!count)return;
    pass.setPipeline(activePipeline);pass.setBindGroup(0,renderGroups.get(activePipeline));pass.draw(vertices,count);
  }
  // What a kept instant needs from this engine (see keepState in solver.js).
  const keep=()=>count?{gpu:[[buffer,count*56]],memo:{count,lastFoam,lastSparks}}:null;
  function recall(memo){({count,lastFoam,lastSparks}=memo);}
  return {update,draw,keep,recall,getBuffer:()=>buffer,getCount:()=>count};
}
