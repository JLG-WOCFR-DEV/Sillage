import {makeTracers} from "./particles.js";
const opticsQuality={eco:{width:320,levels:4,samples:24},standard:{width:640,levels:5,samples:48},ultra:{width:960,levels:6,samples:64}};
export const qualityProfiles = {
  eco: { label:"Éco", ink:[640,400], pressure:12, maxPixels:1280, dpr:1 },
  standard: { label:"Équilibrée", ink:[1280,800], pressure:20, maxPixels:2048, dpr:1.5 },
  ultra: { label:"Ultra", ink:[2048,1280], pressure:32, maxPixels:4096, dpr:2 }
};
export const palettes = {
  mineral:["#03061a","#0b26ad","#00b0f7","#82fcf0","#ffca45","#ff520b","#9e0721","#1a062e"],
  boreal:["#060319","#2b138c","#7d42e3","#61bfff","#57ffc9","#07b092","#06406b","#06143b"],
  ember:["#080212","#420531","#a6072b","#fa260e","#ff820e","#ffde66","#ff853d","#570e29"],
  orchid:["#140d29","#3a1980","#8b46b6","#ff82c0","#ffd8c1","#ffae72","#b84782","#401439"],
  graphite:["#08090d","#262b36","#4b5261","#8994a0","#e7e8e4","#c4bdab","#746e66","#34302d"]
};
export const scenePalettes = ["mineral","boreal","ember"];


// Bindings match fluid.wgsl. Each entry point receives only resources it uses.
const kernels = {
  diffuseCells:[0,2,3,5],diffuseDye:[0,2,5,6], decayPressure:[0,4,5], transferDye: [2,5,6], seedDye: [0,5], seedVelocity: [0,5], advectVelocity: [0,1,2,5,6],
  curlField: [1,5], confine: [0,1,3,5], divergence: [1,5],
  jacobi: [3,4,5], project: [1,4,5], predictDye: [0,1,2,5,6], advectDye: [0,1,2,3,5,6],
  display:[0,1,2,4,6], prefilterBloom:[0,2,5,6], reduceBloom:[2,5,6], expandBloom:[0,2,3,5,6],
  lightMask:[0,2,3,5,6], scatterRays:[0,3,5,6], finishFrame:[0,1,2,3,6]
};

export async function makeSolver(canvas, onError) {
  const defaultQuality = (canvas.clientWidth || canvas.width) < 600 ? "eco" : "standard";
  if (!navigator.gpu) throw Error("WebGPU est indisponible. Ouvrez la démo sur localhost ou HTTPS avec un navigateur compatible.");
  const adapter = await navigator.gpu.requestAdapter({powerPreference: "high-performance"});
  if (!adapter) throw Error("Aucun adaptateur WebGPU disponible. Vérifiez l’accélération graphique du navigateur.");
  const device = await adapter.requestDevice();
  device.addEventListener("uncapturederror", event => onError(event.error.message));
  device.lost.then(info => onError("Périphérique graphique perdu. Rechargez la page. " + info.message));
  const context = canvas.getContext("webgpu");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({device, format, alphaMode:"premultiplied"});
  const response = await fetch("./fluid.wgsl");
  if (!response.ok) throw Error("Chargement du solveur impossible.");
  const shader = device.createShaderModule({code:await response.text()});
  const diagnostics = await shader.getCompilationInfo();
  const errors = diagnostics.messages.filter(m=>m.type==="error");
  if (errors.length) throw Error(errors.map(m=>m.lineNum+" · "+m.message).join("\n"));
  const pipelines = {};
  await Promise.all(Object.keys(kernels).map(async name => {
    pipelines[name] = name === "display" || name === "finishFrame"
      ? await device.createRenderPipelineAsync({label:name,layout:"auto",vertex:{module:shader,entryPoint:"vertex"},
          fragment:{module:shader,entryPoint:name,targets:[{format:name==="display"?"rgba16float":format}]},primitive:{topology:"triangle-list"}})
      : await device.createComputePipelineAsync({label:name,layout:"auto",compute:{module:shader,entryPoint:name}});
  }));
  const tracers=await makeTracers(device,"rgba16float");
  const resources = {
    settings:{buffer:device.createBuffer({size:480, usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST})},
    sampler:device.createSampler({minFilter:"linear",magFilter:"linear"})
  };
  const textures = {};
  function allocate(name,size) {
    textures[name]=device.createTexture({label:name,size,format:"rgba16float",
      usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT});
    resources[name]=textures[name].createView();
  }
  let grid;
  allocate("empty",[1,1]);
  const groups = new Map();
  function bindings(kernel, fields) {
    const ids = ["settings",fields.v,fields.d,fields.a,fields.p,fields.out,"sampler"];
    const key = kernel + "/" + kernels[kernel].map(i=>ids[i]).join("/");
    if (!groups.has(key)) {
      groups.set(key,device.createBindGroup({layout:pipelines[kernel].getBindGroupLayout(0),
        entries:kernels[kernel].map(binding=>({binding,resource:resources[ids[binding]]}))}));
    }
    return groups.get(key);
  }
  const uniform = new Float32Array(120);
  let profile, inkWidth, lastColors;
  function fitTexture(name,size){
    const previous=textures[name];
    if(previous?.width===size[0] && previous.height===size[1])return;
    if(previous){previous.destroy();groups.clear();}
    allocate(name,size);
  }
  function writePalette(colors) {
    if(colors===lastColors) return;
    colors.forEach((hex,i)=>{
      const rgb=parseInt(hex.slice(1),16);
      uniform.set([(rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,0],24+i*4);
    });
    lastColors=colors;
  }
  let ink = 0, time = 0, diffusionClock=0;
  function frame(config, dt, reset) {
    const quality=config.quality ?? defaultQuality;
    const nextProfile=qualityProfiles[quality];
    const optical=opticsQuality[quality];
    const artistic=config.mode!==3 && config.mode<7;
    const bloom=artistic && config.bloomEnabled!==false ? config.bloom??1 : 0;
    const rays=artistic && config.raysEnabled!==false ? config.rays??0 : 0;
    const inkSize=config.inkSize ?? nextProfile.ink;
    let replaced=[];
    const copyInk=!!profile && inkWidth!==inkSize[0] && !reset;
    if(inkWidth!==inkSize[0]) {
      // Keep the live ink as the source until the resampling dispatch is submitted.
      if(profile) {
        replaced=[textures.d0,textures.d1,textures.predict];
        resources.previousInk=resources["d"+ink];
      }
      for(const name of ["d0","d1","predict"]) allocate(name,inkSize);
      groups.clear();
      inkWidth=inkSize[0];
    }
    profile=nextProfile;
    const gridWidth=config.grid??320;
    const gridChanged=grid?.[0]!==gridWidth;
    const copyVelocity=gridChanged && !!grid && !reset;
    if(gridChanged){
      if(copyVelocity)resources.previousVelocity=resources[currentVelocity];
      grid=[gridWidth,gridWidth*5/8];
      for(const name of ["v0","v1","p0","p1","curl","div"]){
        if(textures[name])replaced.push(textures[name]);
        allocate(name,grid);
      }
      groups.clear();
    }
    time = reset ? 0 : time + dt;
    uniform.set([dt,time,config.curl,config.radius/100,...config.brush,config.scene,config.mode,+config.auto,+config.drawing]);
    uniform.set(config.brushStart ?? config.brush.slice(0,2),12);
    uniform[14]=(config.phase ?? 0)/360;
    uniform[15]=canvas.width/canvas.height;
    uniform.set([config.saturation??1,config.exposure??1,bloom,Number((config.palette ?? "scene")!=="scene")],16);
    uniform.set([config.decay??0.065,config.flow??1,config.force??1,config.deposit??1],20);
    const colors=config.colors ?? palettes[scenePalettes[config.scene]];
    writePalette(colors);
    uniform.set([config.initial??0,config.diffusion??0,config.buoyancy??(config.scene===2?37:0),config.cooling??.65],56);
    uniform.set([config.drag??.15,config.retention??1,rays,config.shading===false?0:1],60);
    const bg=parseInt((config.background??"#020308").slice(1),16);
    uniform.set([(bg>>16)/255,((bg>>8)&255)/255,(bg&255)/255,config.transparent?1:0],64);
    uniform.fill(0,68,100);
    (config.contacts??[]).slice(0,4).forEach((touch,i)=>{
      uniform.set([...touch.start,...touch.end,...touch.force,1,0],68+i*8);
    });
    uniform.set([config.vectors?1:0,config.transport===false?0:1,config.threshold??.50,config.colorRate??0],100);
    uniform.set([config.cellDiffusion??.4,config.implicit?1:0,config.film??0,config.filmThickness??480],104);
    uniform.set([config.phaseR??.31,config.phaseG??.52,config.phaseB??.57,config.selfAdvection===false?0:1],108);
    uniform.set([config.bloomKnee??.55,config.bloomRadius??.78,config.rayLength??.72,config.rayFalloff??1.25],112);
    uniform.set([config.sunX??.50,config.sunY??.27,config.rayOcclusion??1,optical.samples],116);
    device.queue.writeBuffer(resources.settings.buffer,0,uniform);
    const encoder=device.createCommandEncoder();
    if (reset || gridChanged) {
      for (const p of ["p0","p1"]) {
        encoder.beginRenderPass({colorAttachments:[{view:resources[p],clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]}).end();
      }
    }
    let compute=encoder.beginComputePass();
    function run(kernel, fields, size=grid) {
      compute.setPipeline(pipelines[kernel]);
      compute.setBindGroup(0,bindings(kernel,fields));
      compute.dispatchWorkgroups(Math.ceil(size[0]/8),Math.ceil(size[1]/8));
    }
    if(copyVelocity){
      currentVelocity="v0";
      run("transferDye",{d:"previousVelocity",out:currentVelocity},grid);
    }
    if(copyInk) {
      ink=0;
      run("transferDye",{d:"previousInk",out:"d0"},inkSize);
    }
    if (reset) {
      ink=0;diffusionClock=0;
      currentVelocity="v0";
      run("seedVelocity",{out:"v0"});
      run("seedDye",{out:"d0"},inkSize);
    }
    const cellLab=config.initial===6;
    if (dt>0 && !cellLab) {
      const next = currentVelocity === "v0" ? "v1" : "v0";
      run("advectVelocity",{v:currentVelocity,d:"d"+ink,out:next});
      run("curlField",{v:next,out:"curl"});
      run("confine",{v:next,a:"curl",out:currentVelocity});
      if(config.projection!==false){
        run("divergence",{v:currentVelocity,out:"div"});
        // An even Jacobi count leaves pressure in the starting texture.
        const iterations=config.iterations || profile.pressure;
        if(uniform[61]<1){
          run("decayPressure",{p:"p0",out:"p1"});
        }
        const start=uniform[61]<1?1:0;
        for(let j=0;j<iterations;j++){
          const src=(start+j)%2;
          run("jacobi",{a:"div",p:"p"+src,out:"p"+(1-src)});
        }
        const pressure="p"+((start+iterations)%2);
        run("project",{v:currentVelocity,p:pressure,out:next});
        if(pressure==="p1"){
          run("transferDye",{d:"p1",out:"p0"});
        }
        currentVelocity=next;
      }
    }
    if(cellLab && dt>0){
      diffusionClock+=dt;
      if(config.singleStep || diffusionClock>=.18){
        diffusionClock=0;
        const src="d"+ink,dst="d"+(1-ink);
        let guess=src;
        // Hold the right-hand side fixed while Jacobi refines the new density.
        for(let i=0;i<(config.implicit?13:1);i++){
          const out=i%2===0?dst:"predict";
          run("diffuseCells",{d:src,a:guess,out},inkSize);
          guess=out;
        }
        ink=1-ink;
      }
    }else if(dt>0){
      const src="d"+ink, dst="d"+(1-ink);
      run("predictDye",{v:currentVelocity,d:src,out:"predict"},inkSize);
      run("advectDye",{v:currentVelocity,d:src,a:"predict",out:dst},inkSize);
      if(uniform[57]>0){
        run("diffuseDye",{d:dst,out:src},inkSize);
      }else{
        ink=1-ink;
      }

    }
    tracers.update(compute,resources[currentVelocity],resources["d"+ink],config,dt,time,reset,canvas,uniform.subarray(24,56));
    compute.end();

    fitTexture("sceneHDR",[canvas.width,canvas.height]);
    const pass=encoder.beginRenderPass({colorAttachments:[{view:resources.sceneHDR,
      clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]});
    pass.setPipeline(pipelines.display);
    pass.setBindGroup(0,bindings("display",{v:currentVelocity,d:"d"+ink,p:"p0"}));
    pass.draw(3);
    tracers.draw(pass);
    pass.end();

    let halo="empty",shafts="empty";
    if(bloom>0 || rays>0){
      const scale=Math.min(.5,optical.width/Math.max(canvas.width,canvas.height));
      const size=[Math.max(1,Math.round(canvas.width*scale)),Math.max(1,Math.round(canvas.height*scale))];
      compute=encoder.beginComputePass();
      if(bloom>0){
        const pyramid=[size];
        for(let level=1;level<optical.levels && Math.min(...pyramid[level-1])>2;level++){
          pyramid.push(pyramid[level-1].map(n=>Math.ceil(n/2)));
        }
        fitTexture("bloom0",size);
        run("prefilterBloom",{d:"sceneHDR",out:"bloom0"},size);
        halo="bloom0";
        for(let i=1;i<pyramid.length;i++){
          const smaller="bloom"+i;
          fitTexture(smaller,pyramid[i]);
          run("reduceBloom",{d:halo,out:smaller},pyramid[i]);
          halo=smaller;
        }
        for(let i=pyramid.length-2;i>=0;i--){
          const wider="halo"+i;
          fitTexture(wider,pyramid[i]);
          run("expandBloom",{d:"bloom"+i,a:halo,out:wider},pyramid[i]);
          halo=wider;
        }
      }
      if(rays>0){
        const raySize=size.map(n=>Math.max(1,Math.ceil(n/2)));
        fitTexture("rayMask",raySize);
        fitTexture("shafts",raySize);
        run("lightMask",{d:"d"+ink,a:"sceneHDR",out:"rayMask"},raySize);
        run("scatterRays",{a:"rayMask",out:"shafts"},raySize);
        shafts="shafts";
      }
      compute.end();
    }
    const output=encoder.beginRenderPass({colorAttachments:[{view:context.getCurrentTexture().createView(),
      clearValue:[0,0,0,0],loadOp:"clear",storeOp:"store"}]});
    output.setPipeline(pipelines.finishFrame);
    output.setBindGroup(0,bindings("finishFrame",{d:"sceneHDR",a:halo,v:shafts}));
    output.draw(3);
    output.end();
    device.queue.submit([encoder.finish()]);
    if(replaced.length){
      for(const texture of replaced) texture.destroy();
      delete resources.previousInk;
      delete resources.previousVelocity;
    }
  }
  let currentVelocity="v0";
  return {frame, ready:()=>device.queue.onSubmittedWorkDone(), adapter:adapter.info?.description || adapter.info?.vendor || "WebGPU"};
}
