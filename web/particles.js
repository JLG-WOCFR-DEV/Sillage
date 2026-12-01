export const maxParticles=200000;

const shaderCode=`
struct Params {
  time:vec4f, // step, sim time, active count, first index to initialize
  view:vec4f, // viewport pixels, marker radius in pixels, trail duration
  style:vec4f, // opacity, palette phase, coloring mode, density masking
  colors:array<vec4f,8>,
}
struct Tracer { pos:vec2f, clock:f32, life:f32, history:array<vec2f,4>, ink:f32, speed:f32 }
@group(0) @binding(0) var<uniform> cfg:Params;
@group(0) @binding(1) var velocity:texture_2d<f32>;
@group(0) @binding(2) var linearSampler:sampler;
@group(0) @binding(3) var<storage,read_write> moving:array<Tracer>;
@group(0) @binding(4) var<storage,read> visible:array<Tracer>;
@group(0) @binding(5) var dye:texture_2d<f32>;
fn hash(i:u32)->f32{
 var x=i; x=(x^(x>>16u))*0x7feb352du; x=(x^(x>>15u))*0x846ca68bu;
 return f32(x^(x>>16u))/4294967296.0;
}
fn flow(p:vec2f)->vec2f{
 let halfCell=.5/vec2f(textureDimensions(velocity));
 return vec2f(textureSampleLevel(velocity,linearSampler,p-vec2f(halfCell.x,0),0).x,
              textureSampleLevel(velocity,linearSampler,p-vec2f(0,halfCell.y),0).y)/vec2f(320,200);
}
@compute @workgroup_size(128) fn advance(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;if(i>=u32(cfg.time.z)){return;}
 var t=moving[i];
 let dt=cfg.time.x;
 if(i>=u32(cfg.time.w)||t.life<=0.0){
   let seed=i+u32(cfg.time.y*997.0)*7477u;
   t.pos=vec2f(hash(seed*2u),hash(seed*2u+1u));
   for(var k=0;k<4;k++){t.history[k]=t.pos;}
   t.clock=0;t.life=7.0+15.0*hash(seed+813u);
 }else if(dt>0){
   t.clock+=dt;t.life-=dt;
   if(t.clock>=max(.015,cfg.view.w*.10)){
     t.history[3]=t.history[2];t.history[2]=t.history[1];t.history[1]=t.history[0];t.history[0]=t.pos;t.clock=0;
   }
   t.pos=clamp(t.pos+dt*flow(t.pos+0.5*dt*flow(t.pos)),vec2f(.0001),vec2f(.9999));
 }
 t.ink=textureSampleLevel(dye,linearSampler,t.pos,0).x;
 t.speed=length(flow(t.pos));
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
 let radius=cfg.view.z*(.6+.8*hash(i+79u))*mix(1.0,.25,f32(seg)/3.0);
 let px=(a+b)*.5+(axis*corner.x*(.5*length(delta)+radius)+vec2f(-axis.y,axis.x)*corner.y*radius)*scale/cfg.view.xy;
 let ndc=(px-.5)*vec2f(2,-2)/scale;
 let u=fract(hash(i+31u)+cfg.style.y)*8.0;let idx=u32(u);
 var color=mix(cfg.colors[idx].rgb,cfg.colors[(idx+1u)%8u].rgb,fract(u));
 if(cfg.style.z==1){color=vec3f(1,.95,.81);}if(cfg.style.z==2){color=vec3f(.13,.16,.22);}
 if(cfg.style.z==3){let heat=smoothstep(.02,.42,t.speed);color=mix(vec3f(.55,.025,.002),vec3f(3.2,1.35,.14),heat);}
 let fade=(1.0-f32(seg)*.23)*mix(1.0,smoothstep(.02,.84,t.ink),cfg.style.w);
 return Sprite(vec4f(ndc,0,1),corner,vec4f(color,cfg.style.x*fade*min(t.life*4.0,1.0)));
}
@fragment fn paint(s:Sprite)->@location(0) vec4f{
 let a=s.color.a*(1.0-smoothstep(.35,1.0,length(s.uv)));
 return vec4f(s.color.rgb,a);
}`;

export async function makeTracers(device,format) {
  const shader=device.createShaderModule({label:"Traceurs lagrangiens",code:shaderCode});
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
  const params=device.createBuffer({size:176,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const sampler=device.createSampler({minFilter:"linear",magFilter:"linear"});
  const data=new Float32Array(44);
  let buffer,renderGroups=new Map(),groups=new WeakMap(),count=0,vertices=6;
  function update(pass,velocity,ink,config,dt,time,reset,canvas,colors){
    const previous=count;
    count=Math.min(maxParticles,Math.max(0,Math.floor(config.particles??0)));
    if(!count)return;
    if(!buffer){
      buffer=device.createBuffer({label:"positions et historique des traceurs",size:maxParticles*56,usage:GPUBufferUsage.STORAGE});
      for(const pipeline of [render,embers]){
        renderGroups.set(pipeline,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
          {binding:0,resource:{buffer:params}},{binding:4,resource:{buffer}}]}));
      }
    }
    activePipeline=config.particleColor===3?embers:render;
    const trail=config.trail??0;
    vertices=trail>0?24:6;
    data.set([dt,time,count,reset?0:previous,canvas.width,canvas.height,(config.particleSize??1.25)*canvas.width/(canvas.clientWidth||canvas.width),
      trail,config.particleOpacity??.7,(config.phase??0)/360,config.particleColor??0,config.particleInk??.55]);
    data.set(colors,12);
    device.queue.writeBuffer(params,0,data);
    if(dt===0&&!reset&&count<=previous)return;
    if(!groups.has(velocity))groups.set(velocity,new WeakMap());
    const inkGroups=groups.get(velocity);
    if(!inkGroups.has(ink))inkGroups.set(ink,device.createBindGroup({layout:compute.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:params}},{binding:1,resource:velocity},{binding:2,resource:sampler},{binding:3,resource:{buffer}},{binding:5,resource:ink}]}));
    pass.setPipeline(compute);pass.setBindGroup(0,inkGroups.get(ink));pass.dispatchWorkgroups(Math.ceil(count/128));
  }
  function draw(pass){
    if(!count)return;
    pass.setPipeline(activePipeline);pass.setBindGroup(0,renderGroups.get(activePipeline));pass.draw(vertices,count);
  }
  return {update,draw};
}
