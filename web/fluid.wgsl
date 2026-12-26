struct Settings {
  // dt, simulation time, confinement strength, brush radius (fraction of height).
  step: vec4f,
  // Normalized pointer position, followed by its velocity in grid cells / second.
  brush: vec4f,
  // Scene, visualization, automatic sources, active pointer.
  flags: vec4f,
  // Start of the swept brush segment, palette phase and viewport aspect.
  look: vec4f,
  // Saturation, exposure, bloom strength, palette override.
  grading: vec4f,
  // Ink dissipation, jet flow, brush impulse and brush deposition.
  dynamics: vec4f,
  colors: array<vec4f,8>,
  physics:vec4f, // example, diffusion coefficient, buoyancy, cooling
  optics:vec4f,  // velocity dissipation, pressure retention, light shafts, shading
  background:vec4f,
  arrangement:vec4f, // cosine and sine of the angle that turns the opening pattern and its currents, thick paint, hairs of the brush
  spare:array<vec4f,7>,
  options:vec4f, // vectors, dye transport, bloom threshold, palette cycling
  diffusionLab:vec4f, // coefficient per step, implicit scheme, film strength, film thickness
  bands:vec4f, // RGB phase offsets and velocity self-advection
  bloomParams:vec4f, // soft knee, scatter radius, ray reach, ray decay
  sun:vec4f, // light origin in viewport coordinates, occlusion, sample count
  tunnel:vec4f, // tunnel (0/1), inflow (ref-cells/s), kinematic viscosity, vel advection scheme (0/1/2)
  obstacle:vec4f, // obstacle type (0..3), cx, cy, size (fraction of height)
  obstacleExtra:vec4f, // angleRad, solidActive (0/1), smokeRake (0/1), extraFlag
  strokeInfo:vec4f, // stroke count, transported colour active, refraction, paper granulation
  render:vec4f, // tone mapping (0 classic, 1 AgX), vorticity fringe, HDR peak, camera flow gain
  paint:vec4f, // wet mobility threshold, edge darkening, colour decay factor, camera flow scale
  optLab:vec4f, // schlierenAngleRad, schlierenGain, licLength, licContrast
  material:vec4f, // matVariant, iorOrMagGain, dispersionOrSpikeFreq, roughnessOrCausticGain
  combustion:vec4f, // ignitionThresh, burnRate, tempScale, sootOpacity
  vol25d:vec4f, // enabled (0/1), depthScale, camYawRad, camPitchRad
}
// Gestures, symmetric copies, comb tines and persistent elements share one list.
// seg: start.xy end.xy · force: impulse.xy (cells/s) or unit axis, chirality, radius scale
// style: kind (0 brush, 1 vortex, 2 black hole, 3 jet, 4 source, 5 eraser), ink load, hue offset, strength
// tint: transported pigment colour in display space.
struct Stroke { seg:vec4f, force:vec4f, style:vec4f, tint:vec4f }
@group(0) @binding(0) var<uniform> cfg: Settings;
@group(0) @binding(1) var vel: texture_2d<f32>;
@group(0) @binding(2) var dye: texture_2d<f32>;
@group(0) @binding(3) var aux: texture_2d<f32>;
@group(0) @binding(4) var pressure: texture_2d<f32>;
@group(0) @binding(5) var result: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var linearSampler: sampler;
@group(0) @binding(7) var solid: texture_2d<f32>;
@group(0) @binding(8) var<storage, read> strokes: array<Stroke>;
@group(0) @binding(9) var extraTex: texture_2d<f32>;
// Binding 4 carries the pressure in display, the camera flow in advectVelocity and
// advectDye, the vorticity in finishFrame and the water depth in the colour kernels.
const ASPECT = vec2f(1.6, 1.0);
// Screen to domain: cover the viewport; the wind tunnel keeps its floor in view
// and crops the top instead.
fn viewUv(screen:vec2f)->vec2f{
  let scale=min(vec2f(1),vec2f(cfg.look.w/1.6,1.6/cfg.look.w));
  let anchorFloor = (cfg.tunnel.x > 0.5) || ((u32(cfg.obstacleExtra.w) & 64u) != 0u);
  return (screen-.5)*scale+.5+vec2f(0,select(0.0,(1.0-scale.y)*.5,anchorFloor));
}

fn cell(t: texture_2d<f32>, p: vec2i) -> vec4f {
  return textureLoad(t, clamp(p, vec2i(0), vec2i(textureDimensions(t))-1), 0);
}
fn isSolidCell(p: vec2i) -> bool {
  if (cfg.obstacleExtra.y < 0.5) { return false; }
  let d = vec2i(textureDimensions(solid));
  if (p.x < 0 || p.y < 0 || p.x >= d.x || p.y >= d.y) { return true; }
  return textureLoad(solid, p, 0).x > 0.5;
}
fn sampleSolid(uv: vec2f) -> vec4f {
  return textureSampleLevel(solid, linearSampler, clamp(uv, vec2f(0.0), vec2f(1.0)), 0);
}
fn pushOutOfSolid(uv: vec2f, margin: f32) -> vec2f {
  if (cfg.obstacleExtra.y < 0.5) { return uv; }
  let s = sampleSolid(uv);
  if (s.g < margin) {
    let n = s.ba;
    let len = length(n);
    let dir = select(vec2f(0.0), n / len, len > 1e-4);
    return clamp(uv + dir * (margin - s.g) / vec2f(1.6, 1.0), vec2f(0.0005), vec2f(0.9995));
  }
  return uv;
}
fn enforceFaceBounds(p: vec2i, dims: vec2i, vIn: vec2f) -> vec2f {
  let tunnel = cfg.tunnel.x > 0.5;
  var v = vIn;
  if (isSolidCell(p)) { return vec2f(0.0); }
  if ((p.x + 1 == dims.x && !tunnel) || (p.x + 1 < dims.x && isSolidCell(p + vec2i(1, 0)))) {
    v.x = 0.0;
  }
  if (p.y + 1 == dims.y || isSolidCell(p + vec2i(0, 1))) {
    v.y = 0.0;
  }
  return v;
}
fn faceVelocity(p: vec2f) -> vec2f {
  if (cfg.tunnel.x > 0.5 && p.x <= 0.0) { return vec2f(cfg.tunnel.y, 0.0); }
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(p).g <= 0.0) { return vec2f(0.0); }
  // Face values (right, bottom) live half a cell beyond cell centres.
  let texel = 1.0 / vec2f(textureDimensions(vel));
  let q = clamp(p, vec2f(0.0), vec2f(1.0));
  return vec2f(textureSampleLevel(vel,linearSampler,q-vec2f(0.5*texel.x,0),0).x,
               textureSampleLevel(vel,linearSampler,q-vec2f(0,0.5*texel.y),0).y);
}
// Dye stores optical depth and two transported pigment concentrations.
fn pigment(depth:f32, mineral:f32, traceAmount:f32)->vec3f {
  return depth*vec3f(1,clamp(mineral,0.0,1.0),clamp(traceAmount,0.0,1.0));
}
fn spin(q: vec2f, center: vec2f, strength:f32, width:f32) -> vec2f {
  let d=q-center;
  let a=strength*exp(-dot(d,d)/width);
  return center+vec2f(cos(a)*d.x-sin(a)*d.y,sin(a)*d.x+cos(a)*d.y);
}
// Laminar smoke rake ribbons injected at the wind tunnel inlet.
// Fine smoke: one thread every 2.4 % of the height, and a thick double sheet in front of the model that fills the
// vortices. The second channel says which side of the model the smoke passes, the third how close it starts.
fn fineSmoke(y: f32) -> vec3f {
  let d = y - cfg.obstacle.z;
  let across = (fract(d / 0.024) - 0.5) * 0.024;
  let thread = 0.75 * exp(-across * across / (2.0 * 0.0036 * 0.0036));
  let strands = 0.85 + 0.65 * cos(d * 6.283185 / 0.0088);
  let sheet = strands * smoothstep(0.034, 0.026, abs(d)) * smoothstep(0.0, 0.004, abs(d));
  return pigment(max(thread, sheet), select(0.0, 1.0, d > 0.0), exp(-d * d / 0.024));
}
fn tunnelSmoke(y: f32) -> vec3f {
  if (cfg.obstacleExtra.z > 1.5) { return fineSmoke(y); }
  var depth = 0.0;
  var mineral = 0.5;
  var traceVal = 0.5;
  let cy = cfg.obstacle.z;
  let span = max(0.09, cfg.obstacle.w * 1.15);
  // 7 crisp ribbons focused around the obstacle wake plus 2 outer reference streams.
  for (var i = -4; i <= 4; i++) {
    let fi = f32(i);
    let ry = cy + fi * (span * 0.42);
    let dy = y - ry;
    let w = select(0.0085, 0.0115, i == 0);
    let g = exp(-(dy * dy) / (2.0 * w * w));
    if (g > 0.001) {
      depth += g * select(1.15, 1.45, abs(i) <= 1);
      let side = smoothstep(-2.0, 2.0, fi);
      mineral = mix(mineral, side, clamp(g, 0.0, 1.0));
      traceVal = mix(traceVal, 0.5 + 0.45 * sin(fi * 1.35), clamp(g, 0.0, 1.0));
    }
  }
  return pigment(min(depth, 1.8), mineral, traceVal);
}

// Initialize actual dye concentrations and face velocities. Once seeded, the
// visible ink is carried by the projected field, including during user input.
@compute @workgroup_size(8,8) fn seedDye(@builtin(global_invocation_id) id: vec3u) {
  let dims=textureDimensions(result);
  if (any(id.xy>=dims)) {return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
    return;
  }
  // Watercolour starts on dry paper: the dye is the water and only strokes bring it.
  if (cfg.flags.y == 10 && cfg.tunnel.x < 0.5) { textureStore(result, id.xy, vec4f(0.0)); return; }
  if (cfg.tunnel.x > 0.5) {
    // Seed laminar filaments reaching partway toward the obstacle for immediate feedback.
    let reach = select(smoothstep(0.24, 0.04, uv.x), 1.0, cfg.obstacleExtra.z > 1.5);
    let ink = tunnelSmoke(uv.y) * reach;
    textureStore(result, id.xy, vec4f(ink, 0.0));
    return;
  }
  if(cfg.physics.x>0){
    let p=(uv-.5)*vec2f(1.6,1);
    let dot1=exp(-dot(p-vec2f(-.12,.011),p-vec2f(-.12,.011))*390.0);
    let dot2=exp(-dot(p-vec2f(.11,-.04),p-vec2f(.11,-.04))*730.0);
    var amount=1.5*(dot1+dot2);
    if(cfg.physics.x==1 || cfg.physics.x==4){
      let stripe=p.y+.065*sin(p.x*12.0);
      amount=1.4*exp(-stripe*stripe*420.0)*exp(-p.x*p.x*5.0)+.55*dot2;
    }
    if(cfg.physics.x==2 || cfg.physics.x==5){amount=0.0;}
    if(cfg.physics.x==6){amount=select(0.0,1.0,all(id.xy==dims/2u));}
    textureStore(result,id.xy,vec4f(pigment(amount,.5+.49*sin(p.x*16.0),.7),0));
    return;
  }
  var q=turned((uv-0.5)*vec2f(1.6,1));
  var crossFlow=0.0;
  var span=0.28;
  if(cfg.flags.x==0){
    q=spin(q,vec2f(0.39,-0.21),4.4,0.073);
    q=spin(q,vec2f(-0.49,0.21),-3.1,0.055);
    q=spin(q,vec2f(0.17,0.17),-7.5,0.098);
    q=spin(q,vec2f(-0.22,-0.10),6.1,0.145);
    crossFlow=q.y+0.12*sin(4.0*q.x+0.7)+0.13*q.x;
  }else if(cfg.flags.x==1){
    q=spin(q,vec2f(-0.45,0.04),2.7,0.072);
    q=spin(q,vec2f(0.29,-0.10),-4.1,0.066);
    crossFlow=q.y+0.20*sin(4.1*q.x+0.37)+0.08*sin(9.0*q.x);
    span=0.18;
  }else{
    q=spin(q,vec2f(-0.31,-0.09),-4.8,0.092);
    q=spin(q,vec2f(0.30,-0.17),4.3,0.101);
    crossFlow=q.x+0.13*sin(6.7*q.y)+0.14*sin(2.5*q.y);
    span=0.24+0.14*(0.5-q.y);
  }
  let bank=exp(-pow(abs(crossFlow)/span,2.4));
  let strata=crossFlow*23.0+1.3*sin(q.x*5.0+q.y*2.7)+0.35*sin(q.x*17.0);
  let lamina=0.5+0.5*sin(strata*2.7+0.8*sin(strata*0.68));
  let filament=pow(0.5+0.5*sin(strata*11.3+2.7*sin(q.x*11.0+q.y*4.0)),7.0);
  let depth=bank*(0.28+0.96*lamina+0.31*filament+0.48*(0.5+0.5*sin(strata*0.71)));
  let material=0.5+0.5*sin(strata*0.63+3.4*q.x);
  let ink=pigment(depth,material,0.5+0.5*cos(1.7*strata-4.2*q.y));
  textureStore(result,id.xy,vec4f(ink,select(0.0,ink.x,cfg.flags.x==2)));
}
// Presets on the same scene open turned by their own angle, so that they do not all draw the same picture.
fn turned(q:vec2f)->vec2f{return vec2f(cfg.arrangement.x*q.x-cfg.arrangement.y*q.y,cfg.arrangement.y*q.x+cfg.arrangement.x*q.y);}
fn turnedBack(q:vec2f)->vec2f{return vec2f(cfg.arrangement.x*q.x+cfg.arrangement.y*q.y,cfg.arrangement.x*q.y-cfg.arrangement.y*q.x);}
fn vortex(d:vec2f, strength:f32, width:f32)->vec2f {
  return strength*vec2f(-d.y,d.x)*exp(-dot(d,d)/width);
}
// Broad currents keep coherent structures alive underneath the smaller eddies.
fn current(place:vec2f,t:f32)->vec2f{return turnedBack(sceneCurrent(turned(place),t));}
fn sceneCurrent(q:vec2f,t:f32)->vec2f{
  if(cfg.flags.x==1){
    return vec2f(34.0*cos(3.2*q.y+0.25*t),15.0*cos(4.6*q.x+0.24*t))
      +vortex(q-vec2f(0.25,-0.14),-230,0.081)
      +vortex(q-vec2f(-0.38,0.12),145,0.096);
  }
  if(cfg.flags.x==2){
    return vortex(q-vec2f(-0.28,-0.04),-305,0.105)
      +vortex(q-vec2f(0.27,-0.11),375,0.138)
      +vec2f(5.5*sin(q.y*7.0+t*.27),-37.0*exp(-q.x*q.x*13.0));
  }
  let wander=vec2f(.066*sin(.26*t),.055*sin(.31*t));
  return vortex(q-vec2f(-0.25,-0.09)-wander,315,0.14)
    +vortex(q-vec2f(0.21,0.18)+wander,-390,0.102)
    +vortex(q-vec2f(0.47,-0.23),225,0.064)
    +vec2f(8.0*cos(3.0*q.y+.22*t),4.0*sin(4.0*q.x));
}
@compute @workgroup_size(8,8) fn seedVelocity(@builtin(global_invocation_id) id: vec3u) {
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let p = vec2i(id.xy);
  let uv = (vec2f(id.xy)+0.5)/vec2f(dims);
  let q = (uv-0.5)*vec2f(1.6,1);
  if (cfg.tunnel.x > 0.5) {
    var flow = vec2f(cfg.tunnel.y, 0.0);
    // Tiny localized transverse kick right behind an obstacle at t=0 triggers
    // natural Hopf bifurcation cleanly without biasing steady-state Strouhal frequency.
    if (cfg.obstacleExtra.y > 0.5) {
      let wakeCenter = (vec2f(cfg.obstacle.y, cfg.obstacle.z) - 0.5) * vec2f(1.6, 1.0) + vec2f(cfg.obstacle.w * 0.85, 0.0);
      let dw = q - wakeCenter;
      let sigma2 = max(0.002, cfg.obstacle.w * cfg.obstacle.w * 0.45);
      flow.y += 0.04 * cfg.tunnel.y * exp(-dot(dw, dw) / sigma2);
    }
    flow = enforceFaceBounds(p, vec2i(dims), flow);
    textureStore(result, id.xy, vec4f(flow, 0.0, 1.0));
    return;
  }
  var flow=current(q,0);
  if(cfg.physics.x==1){flow=vortex(q,820,.080)+vec2f(8,0);}
  if(cfg.physics.x==4){flow=350.0*q*exp(-dot(q,q)*15.0)+vortex(q,370,.096);}
  if(cfg.physics.x==2 || cfg.physics.x==3 || cfg.physics.x==5){flow=vec2f(0);}
  flow = enforceFaceBounds(p, vec2i(dims), flow);
  textureStore(result,id.xy,vec4f(flow,0,1));
}
struct Jet { origin:vec2f, axis:vec2f, width:f32, extent:f32 }
fn emitter(k:f32)->Jet {
  let jet=sceneEmitter(k);
  let origin=.5+turnedBack((jet.origin-.5)*ASPECT)/ASPECT;
  return Jet(clamp(origin,vec2f(.06),vec2f(.94)),turnedBack(jet.axis),jet.width,jet.extent);
}
fn sceneEmitter(k:f32)->Jet {
  let t=cfg.step.y;
  let a=t*.22+k*2.0944;
  if(cfg.flags.x==1){
    return Jet(vec2f(.09+.4*k,.53+.18*sin(a*1.6+k)),normalize(vec2f(1,.55*cos(a+k))),.034,.16);
  }
  if(cfg.flags.x==2){
    return Jet(vec2f(.27+.23*k+.085*sin(a*1.4),.84+.07*cos(a+k)),normalize(vec2f(.45*sin(a*2.0+k),-1)),.055,.129);
  }
  let origin=vec2f(.50+.347*cos(a)+.045*sin(a*2.8+k),.50+.305*sin(a)+.058*cos(a*1.8));
  return Jet(origin,normalize(vec2f(-sin(a)+.42*cos(a*2.1),cos(a))),.054,.116);
}
fn jetCoordinates(uv:vec2f,jet:Jet)->vec2f{
  let d=(uv-jet.origin)*vec2f(1.6,1);
  return vec2f(dot(d,jet.axis)/jet.extent,dot(d,vec2f(-jet.axis.y,jet.axis.x))/jet.width);
}
fn brushCoordinates(uv:vec2f,start:vec2f,end:vec2f)->vec2f{
  let aspect=vec2f(1.6,1);
  let path=(end-start)*aspect;
  let offset=(uv-start)*aspect;
  let nearest=clamp(dot(offset,path)/max(dot(path,path),0.000001),0.0,1.0);
  return (offset-path*nearest)/cfg.step.w;
}
fn elementFalloff(s:Stroke,uv:vec2f)->f32{
  let d=(uv-s.seg.xy)*ASPECT;
  let r=max(cfg.step.w*s.force.w,.004);
  return exp(-dot(d,d)/(r*r));
}
fn jetFalloff(s:Stroke,uv:vec2f)->f32{
  let d=(uv-s.seg.xy)*ASPECT;
  let r=max(cfg.step.w*s.force.w,.004);
  let along=dot(d,s.force.xy);let across=dot(d,vec2f(-s.force.y,s.force.x));
  return exp(-pow((along-.9*r)/(1.8*r),2.0)-pow(across/(.55*r),2.0));
}
// Velocity change from one stroke or persistent element, in grid cells per second.
// Gestures add an impulse. Persistent elements relax the local flow toward their
// own target, which keeps them bounded however long they run.
// The pen's eraser end lifts pigment along its path (0..1 kept fraction).
fn eraseFactor(s:Stroke,uv:vec2f,dt:f32)->f32{
  let q=brushCoordinates(uv,s.seg.xy,s.seg.zw)/s.force.w;
  return exp(-dt*s.style.w*38.0*exp(-1.1*dot(q,q)));
}
fn strokeForce(s:Stroke,uv:vec2f,dt:f32,v:vec2f)->vec2f{
  let kind=u32(s.style.x+.5);
  if(kind==5u){
    // Erasing also calms the water under the tip.
    let q=brushCoordinates(uv,s.seg.xy,s.seg.zw)/s.force.w;
    return -v*(1.0-exp(-dt*s.style.w*9.0*exp(-1.1*dot(q,q))));
  }
  if(kind==0u){
    let q=brushCoordinates(uv,s.seg.xy,s.seg.zw)/s.force.w;
    return dt*cfg.dynamics.z*exp(-dot(q,q)*.84)*(6.4*s.force.xy+180.0*s.force.z*vec2f(-q.y,q.x));
  }
  let d=(uv-s.seg.xy)*ASPECT;
  let r=max(cfg.step.w*s.force.w,.004);
  var goal=vec2f(0);
  var rate=0.0;
  if(kind==1u || kind==2u){
    // A pure radial pull is a gradient that the projection would cancel, so the
    // black hole keeps only its swirl and swallows ink in advectDye.
    let swirl=select(1.0,.65,kind==2u);
    goal=s.style.w*swirl*s.force.z*260.0*vec2f(-d.y,d.x)/r*exp(-dot(d,d)/(r*r));
    rate=5.0*exp(-dot(d,d)/(2.4*r*r));
  }else if(kind==3u){
    let f=jetFalloff(s,uv);
    goal=s.style.w*160.0*s.force.xy;rate=8.0*f;
  }else{
    let f=elementFalloff(s,uv);
    goal=s.style.w*45.0*s.force.xy;rate=3.0*f;
  }
  return (goal-v)*(1.0-exp(-rate*dt));
}
// Ink carried by one stroke during this step.
// How much ink the brush can leave here. Its hairs do not all carry the same load: they draw threads along the stroke,
// that the flow then rolls up. With the same limit everywhere, a stroke filled up into one flat colour.
fn hairLimit(s:Stroke,uv:vec2f)->f32{
  let q=brushCoordinates(uv,s.seg.xy,s.seg.zw)/s.force.w;
  let path=(s.seg.zw-s.seg.xy)*ASPECT;
  let len=length(path);
  // A mirrored copy of the stroke turns the other way: its hairs are mirrored too.
  let across=select(length(q),dot(q,vec2f(-path.y,path.x))/max(len,1e-6),len>1e-5)*select(1.0,-1.0,s.force.z<0.0);
  let hair=.62*valueNoise(vec2f(across*3.6+40.0,cfg.step.y*.8))+.38*valueNoise(vec2f(across*9.5+90.0,cfg.step.y*1.6));
  let marked=max(cfg.arrangement.w-1.0,0.0); // above 100 %: the hairs without ink are wider and drier
  return 2.6-2.2*marked+(7.4+2.2*marked)*smoothstep(.12+.22*marked,.88-.08*marked,hair);
}
fn strokeDose(s:Stroke,uv:vec2f,dt:f32)->f32{
  let kind=u32(s.style.x+.5);
  if(kind==0u){
    let q=brushCoordinates(uv,s.seg.xy,s.seg.zw)/s.force.w;
    return dt*cfg.dynamics.w*s.style.y*(8.0+.055*length(s.force.xy))*exp(-1.28*dot(q,q));
  }
  if(kind==3u){return dt*s.style.w*s.style.y*2.6*jetFalloff(s,uv);}
  if(kind==4u){return dt*s.style.w*s.style.y*3.4*elementFalloff(s,uv);}
  return 0.0;
}
fn traceVel(pos: vec2f, dt: f32) -> vec2f {
  let unit = 1.0 / vec2f(320.0, 200.0);
  let v0 = faceVelocity(pos);
  if (cfg.tunnel.w < 0.5) {
    return pos - cfg.bands.w * dt * unit * v0;
  }
  let mid = pos - 0.5 * cfg.bands.w * dt * unit * v0;
  return pos - cfg.bands.w * dt * unit * faceVelocity(mid);
}
fn sampleUAtFace(tex: texture_2d<f32>, pos: vec2f, h: vec2f) -> f32 {
  if (cfg.tunnel.x > 0.5 && pos.x <= 0.0) { return cfg.tunnel.y; }
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(pos).g <= 0.0) { return 0.0; }
  return textureSampleLevel(tex, linearSampler, clamp(pos - vec2f(0.5 * h.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).x;
}
fn sampleVAtFace(tex: texture_2d<f32>, pos: vec2f, h: vec2f) -> f32 {
  if (cfg.tunnel.x > 0.5 && pos.x <= 0.0) { return 0.0; }
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(pos).g <= 0.0) { return 0.0; }
  return textureSampleLevel(tex, linearSampler, clamp(pos - vec2f(0.0, 0.5 * h.y), vec2f(0.0), vec2f(1.0)), 0).y;
}

// Forward RK2 predictor pass for MacCormack velocity advection (scheme == 2).
@compute @workgroup_size(8,8) fn predictVelocity(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let h = 1.0 / vec2f(dims);
  let uv = (vec2f(id.xy) + 0.5) * h;
  let dt = cfg.step.x;
  let backX = traceVel(uv + vec2f(0.5 * h.x, 0.0), dt);
  let backY = traceVel(uv + vec2f(0.0, 0.5 * h.y), dt);
  let v = enforceFaceBounds(p, vec2i(dims), vec2f(sampleUAtFace(vel, backX, h), sampleVAtFace(vel, backY, h)));
  textureStore(result, id.xy, vec4f(v, 0.0, 1.0));
}

@compute @workgroup_size(8,8) fn advectVelocity(@builtin(global_invocation_id) id: vec3u) {
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let p = vec2i(id.xy);
  let h=1.0/vec2f(dims);
  let uv=(vec2f(id.xy)+0.5)*h;
  let dt=cfg.step.x;
  let faceX = uv + vec2f(0.5 * h.x, 0.0);
  let faceY = uv + vec2f(0.0, 0.5 * h.y);
  let backX = traceVel(faceX, dt);
  let backY = traceVel(faceY, dt);
  var v = vec2f(sampleUAtFace(vel, backX, h), sampleVAtFace(vel, backY, h));

  // MacCormack correction with 4-donor min/max limiter when scheme == 2.
  if (cfg.tunnel.w > 1.5) {
    let pred = cell(aux, p).xy;
    let cur = cell(vel, p).xy;
    let revX = traceVel(faceX, -dt);
    let revY = traceVel(faceY, -dt);
    let rev = vec2f(sampleUAtFace(aux, revX, h), sampleVAtFace(aux, revY, h));
    let corr = pred + 0.5 * (cur - rev);

    let bxUv = clamp(backX - vec2f(0.5 * h.x, 0.0), vec2f(0.0), vec2f(1.0));
    let px = vec2i(floor(bxUv * vec2f(dims) - 0.5));
    let ux00 = cell(vel, px).x; let ux10 = cell(vel, px + vec2i(1, 0)).x;
    let ux01 = cell(vel, px + vec2i(0, 1)).x; let ux11 = cell(vel, px + vec2i(1, 1)).x;
    var uMin = min(min(ux00, ux10), min(ux01, ux11));
    var uMax = max(max(ux00, ux10), max(ux01, ux11));
    if (cfg.tunnel.x > 0.5 && backX.x <= 0.0) { uMin = min(uMin, cfg.tunnel.y); uMax = max(uMax, cfg.tunnel.y); }
    if (cfg.obstacleExtra.y > 0.5 && sampleSolid(backX).g <= 0.0) { uMin = min(uMin, 0.0); uMax = max(uMax, 0.0); }

    let byUv = clamp(backY - vec2f(0.0, 0.5 * h.y), vec2f(0.0), vec2f(1.0));
    let py = vec2i(floor(byUv * vec2f(dims) - 0.5));
    let vy00 = cell(vel, py).y; let vy10 = cell(vel, py + vec2i(1, 0)).y;
    let vy01 = cell(vel, py + vec2i(0, 1)).y; let vy11 = cell(vel, py + vec2i(1, 1)).y;
    var vMin = min(min(vy00, vy10), min(vy01, vy11));
    var vMax = max(max(vy00, vy10), max(vy01, vy11));
    if (cfg.obstacleExtra.y > 0.5 && sampleSolid(backY).g <= 0.0) { vMin = min(vMin, 0.0); vMax = max(vMax, 0.0); }

    // Fall back to RK2 near boundaries or solids to avoid stencil overshoot.
    let nearEdge = (backX.x <= h.x || backX.x >= 1.0 - h.x || backY.y <= h.y || backY.y >= 1.0 - h.y);
    let nearSolid = (cfg.obstacleExtra.y > 0.5 && (sampleSolid(faceX).g < 2.0 * h.y || sampleSolid(faceY).g < 2.0 * h.y));
    if (!nearEdge && !nearSolid) {
      v = vec2f(clamp(corr.x, uMin, uMax), clamp(corr.y, vMin, vMax));
    }
  }

  v *= exp(-cfg.optics.x * dt);
  if(cfg.flags.z>0 && cfg.physics.x==0 && cfg.tunnel.x < 0.5){
    let drift=current((uv-0.5)*vec2f(1.6,1),cfg.step.y);
    v+=(drift-v)*(1.0-exp(-0.54*dt));
    for(var i=0u;i<3u;i++){
      let jet=emitter(f32(i));let local=jetCoordinates(uv,jet);
      v+=cfg.dynamics.y*dt*jet.axis*(225.0*exp(-dot(local,local)));
    }
  }
  if(cfg.physics.z!=0){
    let heat=textureSampleLevel(dye,linearSampler,uv,0).a;
    v.y-=dt*cfg.physics.z*(1.0-exp(-heat));
  }
  let strokeCount=u32(cfg.strokeInfo.x);
  for(var i=0u;i<strokeCount;i++){v+=strokeForce(strokes[i],uv,dt,v);}
  if(cfg.render.w>0){
    // Optical flow from the camera drags the fluid where something moves.
    let cam=textureSampleLevel(pressure,linearSampler,uv,0);
    v+=(cam.xy-v)*(1.0-exp(-cfg.render.w*cam.z*dt*7.0));
  }
  if (cfg.obstacleExtra.y > 0.5) {
    let wallPhys = (u32(cfg.obstacleExtra.w) >> 10u) & 7u;
    if (wallPhys > 0u) {
      let sWall = sampleSolid(uv);
      if (sWall.g > 0.0) {
        if (wallPhys == 2u && sWall.g < 0.038) {
          // Porous sponge: strongly damps momentum along the wall boundary.
          let prox = 1.0 - sWall.g / 0.038;
          v *= exp(-dt * 5.2 * prox);
        } else if (wallPhys == 3u && sWall.g < 0.052) {
          // Heated wall: radiates rising thermal plumes along the wall surface.
          let prox = 1.0 - sWall.g / 0.052;
          let flicker = 0.78 + 0.22 * sin(uv.x * 46.0 + cfg.step.y * 5.4);
          v.y -= dt * 115.0 * prox * flicker;
          v.x += dt * 18.0 * prox * cos(uv.y * 38.0 - cfg.step.y * 4.2);
        } else if (wallPhys == 4u && sWall.g < 0.028) {
          // Elastic wall: lively normal velocity bounce off the boundary.
          let nLen = length(sWall.ba);
          if (nLen > 1e-4) {
            let nDir = sWall.ba / nLen;
            let vn = dot(v, nDir);
            if (vn < 0.0) {
              v -= 1.85 * vn * nDir;
            }
          }
        }
      }
    }
  }
  v = enforceFaceBounds(p, vec2i(dims), v);
  textureStore(result,id.xy,vec4f(v,0,1));
}

// Implicit viscous velocity diffusion: (I - alpha * Laplacian) u* = u_rhs.
// Binding 1 (vel) = fixed RHS u_0, Binding 3 (aux) = current iterate u^(k).
// Enforces no-slip ghost (-u) across solid obstacles and free-slip on tunnel top/bottom walls.
@compute @workgroup_size(8,8) fn diffuseVelocity(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec2i(textureDimensions(result));
  if (any(id.xy >= vec2u(dims))) { return; }
  let p = vec2i(id.xy);
  if (isSolidCell(p)) {
    textureStore(result, id.xy, vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let tunnel = cfg.tunnel.x > 0.5;
  let freeSlipWall = ((u32(cfg.obstacleExtra.w) >> 10u) & 7u) == 1u;
  let inflow = cfg.tunnel.y;
  let alpha = cfg.tunnel.z * cfg.step.x * f32(dims.y) * f32(dims.y);
  let rhsV = cell(vel, p).xy;

  // --- U component at right face (x + 1/2, y) ---
  var uOut = 0.0;
  let uActive = (p.x + 1 < dims.x && !isSolidCell(p + vec2i(1, 0))) || (p.x + 1 == dims.x && tunnel);
  if (uActive) {
    var sumU = 0.0;
    var diagU = 0.0;
    // Left neighbor u(x-1/2, y)
    if (p.x == 0) {
      sumU += select(0.0, inflow, tunnel);
      diagU += alpha;
    } else if (isSolidCell(p - vec2i(1, 0))) {
      diagU += alpha;
    } else {
      sumU += cell(aux, p - vec2i(1, 0)).x;
      diagU += alpha;
    }
    // Right neighbor u(x+3/2, y)
    if (p.x + 1 == dims.x) {
      // Open outlet: Neumann du/dx = 0 (contributes 0 to diag & sum)
    } else if ((p.x + 2 == dims.x && !tunnel) || (p.x + 2 < dims.x && isSolidCell(p + vec2i(2, 0)))) {
      diagU += alpha;
    } else {
      sumU += cell(aux, p + vec2i(1, 0)).x;
      diagU += alpha;
    }
    // Top neighbor u(x+1/2, y-1)
    if (p.y == 0) {
      if (!tunnel) { diagU += 2.0 * alpha; } // free-slip in tunnel, no-slip in closed box
    } else if (isSolidCell(p + vec2i(0, -1)) || (p.x + 1 < dims.x && isSolidCell(p + vec2i(1, -1)))) {
      // No-slip ghost u_ghost = -u_c right at solid wall (skipped for free-slip wall composition)
      if (!freeSlipWall) { diagU += 2.0 * alpha; }
    } else {
      sumU += cell(aux, p + vec2i(0, -1)).x;
      diagU += alpha;
    }
    // Bottom neighbor u(x+1/2, y+1)
    if (p.y + 1 == dims.y) {
      if (!tunnel) { diagU += 2.0 * alpha; }
    } else if (isSolidCell(p + vec2i(0, 1)) || (p.x + 1 < dims.x && isSolidCell(p + vec2i(1, 1)))) {
      if (!freeSlipWall) { diagU += 2.0 * alpha; }
    } else {
      sumU += cell(aux, p + vec2i(0, 1)).x;
      diagU += alpha;
    }
    uOut = (rhsV.x + alpha * sumU) / (1.0 + diagU);
  }

  // --- V component at bottom face (x, y + 1/2) ---
  var vOut = 0.0;
  let vActive = (p.y + 1 < dims.y) && !isSolidCell(p + vec2i(0, 1));
  if (vActive) {
    var sumV = 0.0;
    var diagV = 0.0;
    // Left neighbor v(x-1, y+1/2)
    if (p.x == 0) {
      // Prescribed inlet v = 0 (or closed wall v = 0)
      diagV += 2.0 * alpha;
    } else if (isSolidCell(p + vec2i(-1, 0)) || isSolidCell(p + vec2i(-1, 1))) {
      if (!freeSlipWall) { diagV += 2.0 * alpha; }
    } else {
      sumV += cell(aux, p + vec2i(-1, 0)).y;
      diagV += alpha;
    }
    // Right neighbor v(x+1, y+1/2)
    if (p.x + 1 == dims.x) {
      if (!tunnel) { diagV += 2.0 * alpha; } // Neumann dv/dx = 0 at open outlet
    } else if (isSolidCell(p + vec2i(1, 0)) || isSolidCell(p + vec2i(1, 1))) {
      if (!freeSlipWall) { diagV += 2.0 * alpha; }
    } else {
      sumV += cell(aux, p + vec2i(1, 0)).y;
      diagV += alpha;
    }
    // Top neighbor v(x, y-1/2)
    if (p.y == 0 || isSolidCell(p + vec2i(0, -1))) {
      diagV += alpha;
    } else {
      sumV += cell(aux, p + vec2i(0, -1)).y;
      diagV += alpha;
    }
    // Bottom neighbor v(x, y+3/2)
    if (p.y + 2 >= dims.y || isSolidCell(p + vec2i(0, 2))) {
      diagV += alpha;
    } else {
      sumV += cell(aux, p + vec2i(0, 1)).y;
      diagV += alpha;
    }
    vOut = (rhsV.y + alpha * sumV) / (1.0 + diagV);
  }

  textureStore(result, id.xy, vec4f(uOut, vOut, 0.0, 1.0));
}

fn centred(p:vec2i)->vec2f {
  if (isSolidCell(p)) { return vec2f(0.0); }
  let tunnel = cfg.tunnel.x > 0.5;
  let v=cell(vel,p).xy;
  let uL = select(cell(vel,p-vec2i(1,0)).x, select(0.0, cfg.tunnel.y, tunnel), p.x == 0);
  let vT = select(cell(vel,p-vec2i(0,1)).y, 0.0, p.y == 0);
  return 0.5*(v+vec2f(uL, vT));
}
@compute @workgroup_size(8,8) fn curlField(@builtin(global_invocation_id) id:vec3u){
  if(any(id.xy>=textureDimensions(result))){return;}
  let p=vec2i(id.xy);
  if (isSolidCell(p)) { textureStore(result, p, vec4f(0.0, 0.0, 0.0, 1.0)); return; }
  let x=vec2i(1,0); let y=vec2i(0,1);
  let c=0.5*(centred(p+x).y-centred(p-x).y-centred(p+y).x+centred(p-y).x);
  textureStore(result,p,vec4f(c,0,0,1));
}
@compute @workgroup_size(8,8) fn confine(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let p=vec2i(id.xy); let x=vec2i(1,0); let y=vec2i(0,1);
  let g=vec2f(abs(cell(aux,p+x).x)-abs(cell(aux,p-x).x),abs(cell(aux,p+y).x)-abs(cell(aux,p-y).x));
  let n=g/max(length(g),0.001);
  var v=clamp(cell(vel,p).xy+cfg.step.x*(0.32*cfg.step.z)*cell(aux,p).x*vec2f(n.y,-n.x),vec2f(-210),vec2f(210));
  v = enforceFaceBounds(p, vec2i(dims), v);
  textureStore(result,p,vec4f(v,0,1));
}
fn trace(uv:vec2f,dt:f32)->vec2f{
  let h=cfg.options.y/vec2f(320,200);
  let p = uv-dt*h*faceVelocity(uv-0.5*dt*h*faceVelocity(uv));
  return pushOutOfSolid(p, 0.0025);
}
fn sampleDyeAt(t: texture_2d<f32>, p: vec2f) -> vec4f {
  if (cfg.tunnel.x > 0.5) {
    if (p.x <= 0.0) { return vec4f(tunnelSmoke(p.y) * min(cfg.obstacleExtra.z, 1.0), 0.0); }
    if (p.x >= 1.0) { return vec4f(0.0); }
  }
  return textureSampleLevel(t, linearSampler, clamp(p, vec2f(0.0), vec2f(1.0)), 0);
}
@compute @workgroup_size(8,8) fn transferDye(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims);
  textureStore(result,id.xy,textureSampleLevel(dye,linearSampler,uv,0));
}
@compute @workgroup_size(8,8) fn clearSolidVelocity(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let p=vec2i(id.xy);
  textureStore(result,id.xy,vec4f(enforceFaceBounds(p,vec2i(dims),cell(vel,p).xy),0,1));
}
@compute @workgroup_size(8,8) fn clearSolidDye(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
  } else {
    textureStore(result, id.xy, cell(dye, vec2i(id.xy)));
  }
}
@compute @workgroup_size(8,8) fn predictDye(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
    return;
  }
  textureStore(result,id.xy,sampleDyeAt(dye, trace(uv,cfg.step.x)));
}
@compute @workgroup_size(8,8) fn advectDye(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims); let dt=cfg.step.x;
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
    return;
  }
  let traced = trace(uv, dt);
  var c = vec3f(0.0);
  if (cfg.tunnel.x > 0.5 && (traced.x <= 0.0 || traced.x >= 1.0)) {
    c = sampleDyeAt(dye, traced).rgb;
  } else {
    // MacCormack correction limited to the four donors to avoid ringing.
    let pos=vec2i(floor(clamp(traced, vec2f(0.0), vec2f(1.0))*vec2f(dims)-0.5));
    let a=cell(dye,pos).rgb; let b=cell(dye,pos+vec2i(1,0)).rgb;
    let c0=cell(dye,pos+vec2i(0,1)).rgb; let d=cell(dye,pos+vec2i(1,1)).rgb;
    let reversed=sampleDyeAt(aux, trace(uv,-dt)).rgb;
    let corrected=cell(aux,vec2i(id.xy)).rgb+0.5*(cell(dye,vec2i(id.xy)).rgb-reversed);
    c=clamp(corrected,min(min(a,b),min(c0,d)),max(max(a,b),max(c0,d)));
  }
  c *= exp(-cfg.dynamics.x*dt);
  // Water evaporates faster than ink fades, so washes dry within a few seconds.
  if (cfg.flags.y == 10) { c *= exp(-.6*dt); }
  var heat=cell(aux,vec2i(id.xy)).a*exp(-cfg.physics.w*dt);
  if (cfg.tunnel.x > 0.5 && cfg.obstacleExtra.z > 0.5 && uv.x < 0.032) {
    let rakeMask = smoothstep(0.032, 0.008, uv.x);
    let rakeInk = tunnelSmoke(uv.y) * cfg.dynamics.y;
    c = mix(c, max(c, rakeInk), rakeMask * min(1.0, dt * 32.0));
  }
  if(cfg.physics.x==5 && cfg.flags.z>0){
    let fromJet=(uv-vec2f(.5+.08*sin(.9*cfg.step.y),.70))*vec2f(1.6,1);
    let dose=dt*5.0*exp(-dot(fromJet,fromJet)*920.0);
    heat+=dose;c+=pigment(dose,.62,.3);
  }
  if(cfg.flags.z>0 && cfg.physics.x==0 && cfg.tunnel.x < 0.5){
    for(var i=0u;i<3u;i++){
      let k=f32(i);let local=jetCoordinates(uv,emitter(k));
      let filaments=0.5+0.5*cos(9.0*local.y+0.85*sin(local.x*3.1+cfg.step.y*0.65));
      let amount=cfg.dynamics.y*dt*2.9*exp(-dot(local,local)*1.22)*(0.47+0.53*filaments);
      heat+=amount;
      c+=pigment(amount,0.5+0.5*cos(k*2.29+cfg.step.y*0.39),filaments);
    }
  }
  let strokeCount=u32(cfg.strokeInfo.x);
  for(var i=0u;i<strokeCount;i++){
    let s=strokes[i];
    var dose=strokeDose(s,uv,dt);
    let kind=u32(s.style.x+.5);
    if(kind==0u && cfg.flags.y<=6 && cfg.flags.y!=3){dose*=mix(1.0,clamp(1.0-c.x/hairLimit(s,uv),0.0,1.0),min(cfg.arrangement.w,1.0));}
    if(kind==2u){c*=exp(-dt*s.style.w*7.0*elementFalloff(s,uv));heat*=exp(-dt*s.style.w*7.0*elementFalloff(s,uv));continue;}
    if(kind==5u){let keep=eraseFactor(s,uv,dt);c*=keep;heat*=keep;continue;}
    if(dose<=0){continue;}
    let ring=select(.6,.5+.5*cos(15.0*length(brushCoordinates(uv,s.seg.xy,s.seg.zw)/s.force.w)),kind==0u);
    heat+=dose*select(1.0,2.2,kind==4u);
    c+=pigment(dose,.5+.5*cos(.9*cfg.step.y+s.style.z),ring);
  }
  if(cfg.render.w>0){
    let cam=textureSampleLevel(pressure,linearSampler,uv,0);
    let dose=dt*cfg.render.w*cam.z*2.2;
    heat+=dose;c+=pigment(dose,.5+.5*cos(.45*cfg.step.y),.55);
  }
  if (cfg.obstacleExtra.y > 0.5) {
    let wallPhys = (u32(cfg.obstacleExtra.w) >> 10u) & 7u;
    if (wallPhys == 2u) {
      let sW = sampleSolid(uv).g;
      if (sW > 0.0 && sW < 0.034) {
        let prox = 1.0 - sW / 0.034;
        c *= exp(-dt * 3.6 * prox);
      }
    } else if (wallPhys == 3u) {
      let sW = sampleSolid(uv).g;
      if (sW > 0.0 && sW < 0.038) {
        let prox = 1.0 - sW / 0.038;
        heat += dt * 1.4 * prox;
      }
    }
  }
  textureStore(result,id.xy,vec4f(c*min(1.0,8.0/max(c.x,0.0001)),min(heat,8.0)));
}
// ---------------------------------------------------------------------------
// Transported colour: rgb holds Beer-Lambert absorbance, a holds pigment load.
// Adding absorbances mixes subtractively (yellow + cyan gives green, not grey).
// In watercolour mode the dye depth is the water: dry paper holds its pigment.
fn mobility(uv:vec2f)->f32{
  if(cfg.flags.y!=10){return 1.0;}
  let w=max(cfg.paint.x,.001);
  return smoothstep(.5*w,2.0*w,textureSampleLevel(pressure,linearSampler,uv,0).x);
}
fn traceColour(uv:vec2f,dt:f32)->vec2f{return trace(uv,dt*mobility(uv));}
fn sampleColour(t:texture_2d<f32>,p:vec2f)->vec4f{
  if(cfg.tunnel.x>0.5 && (p.x<=0.0 || p.x>=1.0)){return vec4f(0);}
  return textureSampleLevel(t,linearSampler,clamp(p,vec2f(0),vec2f(1)),0);
}
fn hash2(p:vec2f)->f32{return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453);}
fn valueNoise(p:vec2f)->f32{
  let i=floor(p);let f=fract(p);let u=f*f*(3.0-2.0*f);
  return mix(mix(hash2(i),hash2(i+vec2f(1,0)),u.x),mix(hash2(i+vec2f(0,1)),hash2(i+vec2f(1,1)),u.x),u.y);
}
// Cold-pressed paper: fine tooth, medium felt marks and a slow cockle.
fn paperGrain(uv:vec2f)->f32{
  let q=uv*ASPECT;
  return .52*valueNoise(q*410.0)+.31*valueNoise(q*131.0+7.3)+.17*valueNoise(q*29.0+2.1);
}
// ---------------------------------------------------------------------------
// Cyanotype (material.x = 1 in the watercolour view): the sun turns the sheet blue, and the plants laid on it keep
// it white. The load channel holds the exposure, 0 for bare paper and 1 for full blue. Plants that move leave pale ghosts.
fn isPrint()->bool{return cfg.flags.y==10 && cfg.material.x>.5;}
// Every plant stands on y = 0 and reaches about y = 1. Result: distance to the outline, and how much sun it stops.
fn segmentGap(p:vec2f,a:vec2f,b:vec2f)->f32{
  let v=b-a;
  return length(p-a-v*clamp(dot(p-a,v)/dot(v,v),0.0,1.0));
}
fn fern(p:vec2f)->vec2f{
  var gap=max(abs(p.x)-.0065*(1.15-p.y),p.y-1.0);
  let spacing=.047;
  let tilt=vec2f(.90,.436); // direction of the side leaves
  let side=vec2f(abs(p.x),p.y-select(0.0,.5*spacing,p.x<0.0)-.10);
  let foot=side.y-side.x*tilt.y/tilt.x;
  let row=clamp(round(foot/spacing),0.0,18.0);
  let at=row*spacing;
  let q=side-vec2f(0,at);
  let along=dot(q,tilt);
  let across=dot(q,vec2f(-tilt.y,tilt.x))+.10*along*along;
  let reach=.40*smoothstep(-.10,.16,at)*pow(max(1.0-at/.90,0.0),.85)+.006;
  let left=1.0-along/reach;
  if(along>0.0 && left>0.0){
    gap=min(gap,abs(across)-.0016);
    let step=.0150;
    let j=(fract((along-.35*abs(across))/step)-.5)*step;
    let height=.0205*pow(left,.55)*min(reach/.10,1.0);
    let h=abs(across)/max(height,1e-4);
    gap=min(gap,max(abs(j)-.0062*sqrt(max(1.0-h*h,0.0)),abs(across)-height));
  }
  return vec2f(gap,1.0);
}
fn umbel(p:vec2f)->vec2f{
  let heart=vec2f(0,.60);
  var gap=max(abs(p.x-.012*sin(p.y*7.0))-.0052,max(p.y-heart.y,-p.y-.3));
  // Two narrow leaves on the stem.
  for(var k=0;k<2;k++){
    let turn=select(-1.0,1.0,k==0);
    let q=p-vec2f(0,.17+.13*f32(k));
    let u=(q.x*turn*.62+q.y*.78)/.21;
    let v=abs(-q.x*turn*.78+q.y*.62+.035*u*u);
    if(u>0.0 && u<1.0){gap=min(gap,v-.013*sqrt(u)*(1.0-u)*2.2);}
  }
  let d=p-heart;
  let spread=.155;
  let angle=atan2(d.x,d.y);
  let ray=clamp(round(angle/spread),-9.0,9.0);
  let turn=(ray+.25*(hash2(vec2f(ray,3.1))-.5))*spread;
  let reach=.33*(1.0-.16*turn*turn)*(.90+.16*hash2(vec2f(ray,7.7)));
  let out=vec2f(sin(turn),cos(turn));
  gap=min(gap,segmentGap(d,vec2f(0),out*reach)-.0017);
  let e=d-out*reach;
  let radius=length(e);
  if(radius<.07){
    let small=6.2832/13.0;
    let a=atan2(e.y,e.x);
    let near=(round(a/small)+.0)*small;
    let far=(floor(a/small)+.5)*small;
    let size=.043;
    gap=min(gap,segmentGap(e,vec2f(0),vec2f(cos(near),sin(near))*size)-.0008);
    gap=min(gap,length(e-vec2f(cos(near),sin(near))*size)-.0068);
    gap=min(gap,length(e-vec2f(cos(far),sin(far))*size*.60)-.0060);
    gap=min(gap,radius-.007);
  }
  return vec2f(gap,1.0);
}
fn eucalyptus(p:vec2f)->vec2f{
  var gap=max(abs(p.x)-.0060*(1.2-p.y),p.y-.98);
  var stop=1.0;
  let spacing=.098;
  let near=floor((p.y-.02)/spacing);
  for(var i=-2;i<=1;i++){
    let row=near+f32(i);
    if(row<0.0 || row>8.0){continue;}
    let turn=select(-1.0,1.0,(u32(row)&1u)==0u);
    let size=.27*(1.0-.055*row)*(.86+.28*hash2(vec2f(row,1.9)));
    let lean=.62+.35*hash2(vec2f(row,5.3));
    let q=p-vec2f(0,.06+row*spacing);
    let along=(q.x*turn*sin(lean)+q.y*cos(lean))/size;
    let across=-q.x*turn*cos(lean)+q.y*sin(lean)+.05*along*along;
    if(along<=0.0 || along>=1.0){continue;}
    let width=.150*size*pow(max(sin(3.1416*pow(along,.80)),0.0),.85);
    let leaf=abs(across)-max(width,.0022);
    if(leaf<gap){
      gap=leaf;
      // A thin leaf lets some sun through, its veins do not.
      let rib=smoothstep(.0030,.0012,abs(across));
      let slant=abs(fract((along*size-abs(across)*.9)/.019)-.5)*.019;
      stop=mix(.60,.98,max(rib,.75*smoothstep(.0022,.0006,slant)));
    }
  }
  return vec2f(gap,stop);
}
fn ginkgo(p:vec2f)->vec2f{
  var gap=max(abs(p.x-.10*(p.y-.42)*(p.y-.42))-.010,max(p.y-.45,-p.y));
  let d=p-vec2f(0,.40);
  let angle=atan2(d.x,d.y);
  let radius=length(d);
  let rim=.60*(1.0-.12*angle*angle)-.20*exp(-abs(angle)*13.0)+.012*sin(angle*23.0)+.008*sin(angle*41.0+1.0);
  let leaf=max(radius-rim,(abs(angle)-1.20+.30*smoothstep(.25,.0,radius))*radius);
  var stop=1.0;
  if(leaf<gap){
    gap=leaf;
    let fan=select(select(56.0,28.0,radius<.34),14.0,radius<.17);
    let vein=abs(fract(angle*fan/2.4)-.5)*2.4/fan*radius;
    stop=mix(.62,.98,smoothstep(.0085,.0025,vein));
  }
  return vec2f(gap,stop);
}
// Sun that reaches the sheet past the seven plants. They change pose, bend with the water, and one after the other
// a plant lifts off and another one takes its place.
fn sunThrough(uv:vec2f)->f32{
  let places=array<vec4f,7>( // foot, angle from the vertical, size
    vec4f(.30,1.10,.12,1.12),vec4f(.86,1.09,-.05,1.02),vec4f(1.42,1.10,-.20,1.08),vec4f(1.53,-.10,3.62,.62),
    vec4f(.52,.42,-.75,.21),vec4f(1.13,.30,.55,.17),vec4f(.06,-.08,2.50,.60));
  let kinds=array<u32,7>(0u,1u,2u,0u,3u,3u,2u);
  let t=cfg.step.y;
  var push=faceVelocity(uv)*cfg.options.y/vec2f(320,200)*ASPECT*.45;
  push*=min(1.0,.10/max(length(push),1e-5));
  let here=uv*ASPECT-push;
  var sun=1.0;
  for(var k=0u;k<7u;k++){
    let place=places[k];
    let id=f32(k);
    let life=t/(46.0+7.0*id)+.12+.11*id;
    let turn=floor(life);
    let age=fract(life);
    let laid=smoothstep(0.0,.05,age)*(1.0-smoothstep(.93,1.0,age));
    if(laid<=0.0){continue;}
    let luck=vec2f(hash2(vec2f(id,turn)),hash2(vec2f(turn+3.7,id)))-.5;
    // A plant rests for about ten seconds, long enough to print, then slides to another pose.
    let beat=t/(10.0+id)+.37*id;
    let pose=mix(hash2(vec2f(floor(beat),id+.5)),hash2(vec2f(floor(beat)+1.0,id+.5)),smoothstep(.84,1.0,fract(beat)))-.5;
    let sway=cfg.material.z*(2.0*pose+.05*sin(t*.9+id));
    let angle=place.z+.22*luck.x+.05*sway;
    let size=place.w*(1.0+.16*luck.y);
    let d=(here-place.xy-vec2f(.10,.03)*luck)/size;
    let up=vec2f(sin(angle),-cos(angle));
    var p=vec2f(d.x*-up.y+d.y*up.x,dot(d,up));
    p.x*=select(-1.0,1.0,luck.y+f32(k&1u)*.2>0.0);
    if(p.y<-.35 || p.y>1.12 || abs(p.x)>.62){continue;}
    p.x-=(.10+.10*luck.x+.10*sway)*p.y*p.y;
    var plant=vec2f(1);
    switch kinds[k]{
      case 0u:{plant=fern(p);}
      case 1u:{plant=umbel(p);}
      case 2u:{plant=eucalyptus(p);}
      default:{plant=ginkgo(p);}
    }
    // The tips do not quite touch the paper: their shadow is softer. A plant that lifts off blurs away.
    let blur=.0010+.0030*max(p.y,0.0)*max(p.y,0.0)*size+.030*(1.0-laid);
    let shade=smoothstep(blur,-blur,plant.x*size)*plant.y*laid;
    sun*=1.0-shade;
  }
  return sun;
}
fn exposePrint(old:vec4f,uv:vec2f,dt:f32)->vec4f{
  var c=old;
  // A photo is a negative: its dark parts let the sun through. Elsewhere the plants make the picture.
  let photo=clamp(c.b,0.0,1.0);
  let sun=mix(sunThrough(uv),1.0-exp(-1.5*c.r),photo);
  // Uncovered paper turns blue in a few seconds. Under a plant the blue washes out more slowly: this leaves the ghosts.
  let rate=cfg.material.y*select(.38,.30,sun>c.a);
  c.a=mix(c.a,sun,1.0-exp(-dt*rate));
  let strokeCount=u32(cfg.strokeInfo.x);
  for(var i=0u;i<strokeCount;i++){
    let s=strokes[i];
    let kind=u32(s.style.x+.5);
    if(kind==5u){c*=eraseFactor(s,uv,dt);continue;}
    // Clean water rinses the blue away.
    c.a*=exp(-2.2*max(strokeDose(s,uv,dt),0.0));
  }
  return clamp(c,vec4f(0),vec4f(14,14,14,1.6));
}
@compute @workgroup_size(8,8) fn predictColour(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {textureStore(result,id.xy,vec4f(0));return;}
  textureStore(result,id.xy,sampleColour(dye,traceColour(uv,cfg.step.x)));
}
@compute @workgroup_size(8,8) fn advectColour(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims); let dt=cfg.step.x;
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {textureStore(result,id.xy,vec4f(0));return;}
  let wetness=mobility(uv);
  let traced=traceColour(uv,dt);
  var c=sampleColour(dye,traced);
  if(!(cfg.tunnel.x>0.5 && (traced.x<=0.0 || traced.x>=1.0))){
    let pos=vec2i(floor(clamp(traced,vec2f(0),vec2f(1))*vec2f(dims)-0.5));
    let a=cell(dye,pos);let b=cell(dye,pos+vec2i(1,0));
    let c0=cell(dye,pos+vec2i(0,1));let d=cell(dye,pos+vec2i(1,1));
    let reversed=sampleColour(aux,traceColour(uv,-dt));
    let corrected=cell(aux,vec2i(id.xy))+0.5*(cell(dye,vec2i(id.xy))-reversed);
    c=clamp(corrected,min(min(a,b),min(c0,d)),max(max(a,b),max(c0,d)));
  }
  if(isPrint()){textureStore(result,id.xy,exposePrint(c,uv,dt));return;}
  // Pigment fades with the ink only while it is wet; dry washes stay put.
  c*=exp(-cfg.dynamics.x*cfg.paint.z*dt*wetness);
  let grain=paperGrain(uv);
  let settle=select(1.0,max(.15,1.0+cfg.strokeInfo.w*(grain-.5)*1.8),cfg.flags.y==10);
  let strokeCount=u32(cfg.strokeInfo.x);
  for(var i=0u;i<strokeCount;i++){
    let s=strokes[i];
    let kind=u32(s.style.x+.5);
    if(kind==2u){c*=exp(-dt*s.style.w*7.0*elementFalloff(s,uv));continue;}
    if(kind==5u){c*=eraseFactor(s,uv,dt);continue;}
    let dose=strokeDose(s,uv,dt);
    if(dose<=0){continue;}
    // Jets and sources pour without end: their fresh paint covers the old one, so a
    // closed basin never saturates and an auto colour keeps showing its current hue.
    if(kind==3u || kind==4u){c*=exp(-dose*1.6);}
    c+=dose*.42*settle*vec4f(-log(clamp(s.tint.rgb,vec3f(.025),vec3f(1))),1);
  }
  if (cfg.obstacleExtra.y > 0.5 && ((u32(cfg.obstacleExtra.w) >> 10u) & 7u) == 2u) {
    let sW = sampleSolid(uv).g;
    if (sW > 0.0 && sW < 0.034) { c *= exp(-dt * 3.6 * (1.0 - sW / 0.034)); }
  }
  textureStore(result,id.xy,clamp(c,vec4f(0),vec4f(14,14,14,4)));
}
// Load a photo (already cropped to the domain) as fully covering pigment.
@compute @workgroup_size(8,8) fn seedColour(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+0.5)/vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {textureStore(result,id.xy,vec4f(0));return;}
  let photo=textureSampleLevel(aux,linearSampler,uv,0);
  if(isPrint()){textureStore(result,id.xy,vec4f(-log(clamp(dot(photo.rgb,vec3f(.3,.59,.11)),.02,1.0)),0,photo.a,0));return;}
  textureStore(result,id.xy,photo.a*vec4f(-log(clamp(photo.rgb,vec3f(.02),vec3f(1))),1));
}
// Lucas-Kanade optical flow between two mirrored camera frames, in reference cells / second.
fn camLuma(t:texture_2d<f32>,uv:vec2f)->f32{
  return dot(textureSampleLevel(t,linearSampler,clamp(uv,vec2f(0),vec2f(1)),0).rgb,vec3f(.299,.587,.114));
}
@compute @workgroup_size(8,8) fn cameraFlow(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let h=1.0/vec2f(dims);
  let uv=(vec2f(id.xy)+0.5)*h;
  var sxx=0.0;var sxy=0.0;var syy=0.0;var sxt=0.0;var syt=0.0;var change=0.0;
  for(var j=-2;j<=2;j++){
    for(var i=-2;i<=2;i++){
      let p=uv+vec2f(f32(i),f32(j))*h*1.5;
      let ix=.5*(camLuma(aux,p+vec2f(h.x,0))-camLuma(aux,p-vec2f(h.x,0)));
      let iy=.5*(camLuma(aux,p+vec2f(0,h.y))-camLuma(aux,p-vec2f(0,h.y)));
      let it=camLuma(aux,p)-camLuma(dye,p);
      sxx+=ix*ix;sxy+=ix*iy;syy+=iy*iy;sxt+=ix*it;syt+=iy*it;change+=abs(it);
    }
  }
  let det=sxx*syy-sxy*sxy;
  var flow=vec2f(0);
  if(det>1e-7){flow=vec2f(sxy*syt-syy*sxt,sxy*sxt-sxx*syt)/det;}
  flow=clamp(flow*cfg.paint.w,vec2f(-220),vec2f(220));
  let mask=smoothstep(.35,1.6,change);
  textureStore(result,id.xy,vec4f(flow*mask,mask,1));
}

// Four symmetric samples integrate an isotropic diffusion with variance 2 D dt per axis.
@compute @workgroup_size(8,8) fn diffuseDye(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
    return;
  }
  let r=sqrt(4.0*cfg.physics.y*cfg.step.x)/vec2f(320,200);
  let x=vec2f(r.x,0);let y=vec2f(0,r.y);
  let center = textureSampleLevel(dye,linearSampler,uv,0);
  let pL = select(uv-x, uv, cfg.obstacleExtra.y > 0.5 && sampleSolid(uv-x).g <= 0.0);
  let pR = select(uv+x, uv, cfg.obstacleExtra.y > 0.5 && sampleSolid(uv+x).g <= 0.0);
  let pT = select(uv-y, uv, cfg.obstacleExtra.y > 0.5 && sampleSolid(uv-y).g <= 0.0);
  let pB = select(uv+y, uv, cfg.obstacleExtra.y > 0.5 && sampleSolid(uv+y).g <= 0.0);
  let sum=textureSampleLevel(dye,linearSampler,pL,0)+textureSampleLevel(dye,linearSampler,pR,0)
         +textureSampleLevel(dye,linearSampler,pT,0)+textureSampleLevel(dye,linearSampler,pB,0);
  textureStore(result,id.xy,select(sum*.25, center, false));
}
@compute @workgroup_size(8,8) fn diffuseCells(@builtin(global_invocation_id) id:vec3u){
  if(any(id.xy>=textureDimensions(result))){return;}
  let p=vec2i(id.xy);let x=vec2i(1,0);let y=vec2i(0,1);
  let sum=cell(aux,p+x).x+cell(aux,p-x).x+cell(aux,p+y).x+cell(aux,p-y).x;
  let old=cell(dye,p).x;let k=cfg.diffusionLab.x;
  let value=select(old+k*(sum-4.0*old),(old+k*sum)/(1.0+4.0*k),cfg.diffusionLab.y>0);
  textureStore(result,p,vec4f(clamp(value,-2048.0,2048.0),0,0,1));
}

// ---------------------------------------------------------------------------
// Phase 1.2–1.5 Compute Kernels: LIC noise, Ferrofluid height/normal, Combustion
// ---------------------------------------------------------------------------
fn hashLic2(p: vec2i, period: i32) -> f32 {
  let q = ((p % period) + period) % period;
  var n = u32(q.x) * 374761393u + u32(q.y) * 668265263u + 1442695041u;
  n = (n ^ (n >> 13u)) * 1274126177u;
  n = n ^ (n >> 16u);
  return f32(n & 0x00ffffffu) * (1.0 / 16777216.0);
}
@compute @workgroup_size(8, 8) fn seedLicNoise(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let period = i32(dims.x);
  let p = vec2i(id.xy);
  let w0 = hashLic2(p, period);
  let wRing = (
    hashLic2(p + vec2i(-1, 0), period) + hashLic2(p + vec2i(1, 0), period) +
    hashLic2(p + vec2i(0, -1), period) + hashLic2(p + vec2i(0, 1), period)
  ) * 0.175 + (
    hashLic2(p + vec2i(-1, -1), period) + hashLic2(p + vec2i(1, -1), period) +
    hashLic2(p + vec2i(-1, 1), period) + hashLic2(p + vec2i(1, 1), period)
  ) * 0.075;
  let blueHigh = clamp(0.5 + (w0 - wRing) * 1.18, 0.0, 1.0);
  let coarse = hashLic2(p / 2, max(1, period / 2));
  let fineMix = clamp(0.66 * blueHigh + 0.24 * w0 + 0.10 * coarse, 0.0, 1.0);
  let altPhase = clamp(0.5 + (hashLic2(p + vec2i(137, 293), period) - 0.5) * 1.1, 0.0, 1.0);
  textureStore(result, id.xy, vec4f(fineMix, coarse, altPhase, 1.0));
}

fn ferroEval(uv: vec2f) -> vec2f {
  let clUv = clamp(uv, vec2f(0.0), vec2f(1.0));
  let presetId = u32(cfg.material.x + 0.5);
  // A liquid metal has a smooth skin: it follows the masses of ink, not each of its filaments.
  var dyeVal = 0.0;
  var share = 0.0;
  for (var k = 0; k < 24; k++) {
    let r = sqrt((f32(k) + 0.5) / 24.0);
    let a = f32(k) * 2.399963;
    let w = exp(-2.2 * r * r);
    dyeVal += w * textureSampleLevel(dye, linearSampler, clUv + 0.034 * r * vec2f(cos(a), sin(a)) / ASPECT, 0).x;
    share += w;
  }
  dyeVal /= share;
  let vLoc = faceVelocity(clUv);
  let t = cfg.step.y;
  let magGain = max(cfg.material.y, 0.0);
  let kFreq = clamp(cfg.material.z, 15.0, 90.0);

  var magB = 0.0;
  let strokeCount = u32(cfg.strokeInfo.x);
  for (var i = 0u; i < strokeCount; i++) {
    let s = strokes[i];
    let kind = u32(s.style.x + 0.5);
    if (kind == 5u) { continue; }
    let polePos = select(s.seg.xy, s.seg.zw, kind == 0u);
    let d = (clUv - polePos) * ASPECT;
    let r0 = max(cfg.step.w * max(s.force.w, 0.45), 0.055);
    let r02 = r0 * r0;
    var wPole = s.style.w;
    if (kind == 0u) { wPole *= 1.45; }
    else if (kind == 1u) { wPole *= 1.65; }
    else if (kind == 2u) { wPole *= 2.15; }
    else { wPole *= 1.2; }
    magB += wPole * (r02 * 1.35) / (dot(d, d) + r02);
  }

  // Living ambient magnetic poles keep ferrofluid sculpted even before pointer input.
  let ambScale = select(0.58, 1.0, cfg.flags.z > 0.5);
  let pole0 = vec2f(0.50 + 0.24 * cos(t * 0.34), 0.50 + 0.20 * sin(t * 0.43));
  let pole1 = vec2f(0.50 + 0.28 * cos(t * 0.27 + 2.094), 0.50 + 0.22 * sin(t * 0.31 + 1.1));
  let pole2 = vec2f(0.50 + 0.20 * sin(t * 0.41 + 4.188), 0.50 + 0.24 * cos(t * 0.29 + 2.4));
  let d0 = (clUv - pole0) * ASPECT;
  let d1 = (clUv - pole1) * ASPECT;
  let d2 = (clUv - pole2) * ASPECT;
  magB += ambScale * (
    0.028 / (dot(d0, d0) + 0.022) +
    0.024 / (dot(d1, d1) + 0.026) +
    0.020 / (dot(d2, d2) + 0.024)
  );

  magB *= magGain * (0.68 + 0.52 * smoothstep(0.04, 1.1, dyeVal));
  let bc = 0.42;
  let magMask = smoothstep(bc, 3.0 * bc, magB);

  let q = (clUv - 0.5) * ASPECT;
  let qWarp = q - vLoc * 0.00016;
  let k0 = vec2f(1.0, 0.0);
  let k1 = vec2f(0.5, 0.8660254);
  let k2 = vec2f(-0.5, 0.8660254);
  let driftPhase = 0.14 * sin(t * 0.85);
  let hexRaw = (
    cos(dot(k0, qWarp) * kFreq + driftPhase) +
    cos(dot(k1, qWarp) * kFreq + driftPhase) +
    cos(dot(k2, qWarp) * kFreq - driftPhase)
  ) * 0.33333333;
  // A cone: sharp tip, hollow flanks, as seen on the real liquid.
  let hexSpike = pow(max(1e-5, 1.0 - 1.12 * sqrt(max(0.0, (1.0 - hexRaw) / 1.5))), 1.35);

  // Ferrofluid is its spikes: they rise in cones, highest under the poles, out of an almost flat pool.
  let spikeGain = select(0.28, 0.40 + 0.62 * smoothstep(0.6, 3.2, magB), presetId == 0u);
  let fluidGain = select(0.62, 0.08, presetId == 0u);
  var hVal = fluidGain * log2(1.0 + max(dyeVal, 0.0) * 1.35) + spikeGain * magMask * hexSpike;
  if (cfg.obstacleExtra.y > 0.5) {
    hVal *= smoothstep(0.0, 0.015, sampleSolid(clUv).g);
  }
  return vec2f(hVal, magMask);
}

@compute @workgroup_size(8, 8) fn ferroHeight(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let eps = 1.0 / vec2f(dims);
  let uv = (vec2f(id.xy) + 0.5) * eps;
  let center = ferroEval(uv);
  // The spikes need their exact slope; a pool of metal reads better from the slope of its waves alone.
  let gap = select(4.0, 1.0, u32(cfg.material.x + 0.5) == 0u);
  let hL = ferroEval(uv - vec2f(gap * eps.x, 0.0)).x;
  let hR = ferroEval(uv + vec2f(gap * eps.x, 0.0)).x;
  let hT = ferroEval(uv - vec2f(0.0, gap * eps.y)).x;
  let hB = ferroEval(uv + vec2f(0.0, gap * eps.y)).x;
  let gradH = vec2f(hR - hL, hB - hT) * (0.5 * f32(dims.y) / gap);
  let slopeScale = select(0.032, 0.046, u32(cfg.material.x + 0.5) == 0u);
  let n3 = normalize(vec3f(-gradH * slopeScale, 1.0));
  textureStore(result, id.xy, vec4f(center.x, n3.x, n3.y, center.y));
}

// Physical Planck blackbody chromaticity (900 K .. 6500 K), overflow-safe.
fn blackbody(kelvin: f32) -> vec3f {
  let tk = clamp(kelvin, 900.0, 6500.0);
  let invT = 1.0 / tk;
  let eR = 1.0;
  let eG = 1.95 * exp(-4093.0 * invT);
  let eB = 3.85 * exp(-8971.0 * invT);
  let cR = eR / max(1.0 - exp(-22307.0 * invT), 1e-4);
  let cG = eG / max(1.0 - exp(-26400.0 * invT), 1e-4);
  let cB = eB / max(1.0 - exp(-31278.0 * invT), 1e-4);
  let raw = vec3f(cR, cG, cB);
  return raw / max(raw.r, max(raw.g, raw.b));
}

@compute @workgroup_size(8, 8) fn combustBuoyancy(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dt = cfg.step.x;
  var v = cell(vel, p).xy;
  let comb = textureSampleLevel(dye, linearSampler, uv, 0);
  let lift = (comb.g - 0.15 * comb.b) * cfg.combustion.z;
  v.y -= dt * 32.0 * clamp(lift, -1.5, 4.5);
  v = enforceFaceBounds(p, vec2i(dims), clamp(v, vec2f(-210.0), vec2f(210.0)));
  textureStore(result, id.xy, vec4f(v, 0.0, 1.0));
}

// Phase 3.2: Energy-bounded external momentum forcing (Physarum -> fluid feedback).
// Executed before pressure projection so the velocity field stays strictly divergence-free.
@compute @workgroup_size(8, 8) fn applyExternalForce(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let p = vec2i(id.xy);
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dt = cfg.step.x;
  let extF = textureSampleLevel(extraTex, linearSampler, uv, 0).xy;
  var v = cell(vel, p).xy + dt * extF * 32.0;
  let spd = length(v);
  if (spd > 210.0) {
    v = v * (210.0 / spd);
  }
  v = enforceFaceBounds(p, vec2i(dims), v);
  textureStore(result, id.xy, vec4f(v, 0.0, 1.0));
}

// Dust raised by the grains (mpm.js): push in xy for applyExternalForce, dose in z for the ink.
@compute @workgroup_size(8, 8) fn addDust(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dose = textureSampleLevel(extraTex, linearSampler, uv, 0).z;
  textureStore(result, id.xy, cell(dye, vec2i(id.xy)) + vec4f(pigment(dose, 0.5, 0.5), dose)); // warm: the cloud rises
}

@compute @workgroup_size(8, 8) fn seedCombust(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
    return;
  }
  var fuel = 0.0;
  var temp = 0.0;
  var soot = 0.0;
  var burnRate = 0.0;
  if (cfg.flags.z > 0.5 && cfg.physics.x == 0 && cfg.tunnel.x < 0.5) {
    let n = 0.55 + 0.75 * valueNoise(uv * vec2f(30.0, 18.0));
    for (var b = 0u; b < 5u; b++) {
      let fb = f32(b);
      let bx = 0.30 + 0.10 * fb + 0.030 * sin(fb * 2.1);
      let by = 0.93 + 0.012 * cos(fb * 1.7);
      let dx = (uv.x - bx) * 1.6;
      let up = by - uv.y;
      let rise = smoothstep(-0.035, 0.02, up) * exp(-max(up, 0.0) / 0.14);
      let spread = 0.048 + 0.07 * max(up, 0.0);
      let spot = rise * exp(-(dx * dx) / (spread * spread)) * n;
      fuel += spot * 1.3 * smoothstep(0.18, 0.0, up);
      temp += spot * 1.35 * cfg.dynamics.y;
      soot += spot * 0.30 * smoothstep(0.02, 0.16, up);
      burnRate += spot * 1.4 * cfg.dynamics.y;
    }
  }
  textureStore(result, id.xy, vec4f(min(fuel, 4.0), min(temp, 6.0), min(soot, 5.0), min(burnRate, 8.0)));
}

@compute @workgroup_size(8, 8) fn advectReactCombust(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let dt = cfg.step.x;
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(uv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0));
    return;
  }
  let traced = trace(uv, dt);
  var combState = vec4f(0.0);
  if (!(cfg.tunnel.x > 0.5 && (traced.x <= 0.0 || traced.x >= 1.0))) {
    combState = textureSampleLevel(dye, linearSampler, clamp(traced, vec2f(0.0), vec2f(1.0)), 0);
  }
  var fuel = combState.r;
  var temp = combState.g;
  var soot = combState.b;

  // Read auxiliary dye field (binding 3) for thermal lab coupling and tunnel coherence.
  let auxInk = textureSampleLevel(aux, linearSampler, uv, 0);
  if (cfg.physics.x == 5 && cfg.flags.z > 0.5) {
    let labDose = dt * max(auxInk.a, 0.0) * 0.35;
    fuel += labDose;
    temp += labDose * 1.4;
  }

  let t = cfg.step.y;
  if (cfg.flags.z > 0.5) {
    if (cfg.tunnel.x > 0.5 && cfg.obstacleExtra.z > 0.5 && uv.x < 0.045) {
      let rakeMask = 1.0 - smoothstep(0.010, 0.045, uv.x);
      let ribbon = tunnelSmoke(uv.y).x * cfg.dynamics.y;
      let dose = dt * 6.0 * rakeMask * ribbon;
      fuel += dose * 0.9;
      temp += dose * 1.5;
    } else if (cfg.physics.x == 0 && cfg.tunnel.x < 0.5) {
      // Five burners at the bottom, so that the fire roars at once. They breathe, each at its own pace.
      let flicker = 0.35 + 1.1 * valueNoise(uv * vec2f(34.0, 20.0) - vec2f(0.0, t * 5.5));
      for (var b = 0u; b < 5u; b++) {
        let fb = f32(b);
        let bx = 0.30 + 0.10 * fb + 0.030 * sin(t * (0.7 + 0.23 * fb) + fb * 2.1);
        let by = 0.93 + 0.012 * cos(t * 0.9 + fb * 1.7);
        let db = (uv - vec2f(bx, by)) * vec2f(1.6, 1.0);
        let spot = exp(-dot(db / vec2f(0.055, 0.022), db / vec2f(0.055, 0.022)));
        let bDose = cfg.dynamics.y * dt * 6.0 * spot * flicker;
        fuel += bDose * 1.5;
        temp += bDose * 0.6;
      }
    }
  }

  let strokeCount = u32(cfg.strokeInfo.x);
  for (var i = 0u; i < strokeCount; i++) {
    let s = strokes[i];
    let kind = u32(s.style.x + 0.5);
    if (kind == 2u) {
      let damp = exp(-dt * s.style.w * 7.0 * elementFalloff(s, uv));
      fuel *= damp; temp *= damp; soot *= damp;
      continue;
    }
    if (kind == 5u) {
      let keep = eraseFactor(s, uv, dt);
      fuel *= keep; temp *= keep; soot *= keep;
      continue;
    }
    if (kind == 1u) {
      let f = elementFalloff(s, uv);
      let spark = dt * s.style.w * 1.6 * f;
      fuel += spark * 0.7;
      temp += spark * 1.4;
      continue;
    }
    let dose = strokeDose(s, uv, dt);
    if (dose <= 0.0) { continue; }
    let spdBoost = select(0.0, 0.015 * length(s.force.xy), kind == 0u);
    fuel += dose * select(1.35, 1.15, kind == 0u);
    temp += dose * (select(2.1, 1.9, kind == 0u) + spdBoost);
  }

  // Bounded Arrhenius reaction kinetics + radiative T^4 cooling + soot formation.
  let tIgn = cfg.combustion.x;
  let kBurn = cfg.combustion.y;
  // The fuel burns where it meets the air: the flame is a thin sheet around a darker core.
  let air = 1.0 - smoothstep(0.15, 1.0, fuel);
  let reactFrac = 2.4 * kBurn * smoothstep(tIgn, tIgn + 0.30, temp) * (0.14 + air) * dt;
  let omega = min(fuel, fuel * clamp(reactFrac, 0.0, 0.95));
  fuel = max(0.0, fuel - omega) * exp(-0.18 * dt);
  let t4 = min(temp * temp * temp * temp, 80.0);
  temp = clamp(temp + 3.0 * omega - 1.5 * temp * dt - 0.16 * t4 * dt, 0.0, 6.0);
  soot = min((soot + 1.0 * omega) * exp(-0.16 * dt), 5.0);
  let burnRate = min(omega / max(dt, 1e-4), 8.0);
  textureStore(result, id.xy, vec4f(min(fuel, 4.0), temp, soot, burnRate));
}

@compute @workgroup_size(8, 8) fn combustLight(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let sootOp = max(cfg.combustion.w, 0.0);
  let tempScale = cfg.combustion.z;
  let solidOn = cfg.obstacleExtra.y > 0.5;

  // 14-step Beer-Lambert shadow raymarch toward movable sun.
  let rayStep = (cfg.sun.xy - uv) * 0.52 / 14.0;
  var sunTrans = 1.0;
  for (var i = 0u; i < 14u; i++) {
    let p = uv + (f32(i) + 0.5) * rayStep;
    if (any(p < vec2f(0.0)) || any(p > vec2f(1.0))) { break; }
    if (solidOn && sampleSolid(p).g <= 0.0) {
      sunTrans *= 0.14;
      break;
    }
    let s = textureSampleLevel(dye, linearSampler, p, 0);
    sunTrans *= exp(-s.b * sootOp * 0.26);
  }

  // Warm internal flame radiance scattered onto surrounding smoke (2 rings x 8 taps).
  var flameGlow = vec3f(0.0);
  var glowWeight = 0.0;
  for (var ring = 0u; ring < 2u; ring++) {
    let rad = select(0.13, 0.045, ring == 0u);
    let rW = select(0.42, 1.0, ring == 0u);
    for (var k = 0u; k < 8u; k++) {
      let ang = (f32(k) + f32(ring) * 0.5) * 0.78539816;
      let dir = vec2f(cos(ang) / 1.6, sin(ang));
      let p = clamp(uv + dir * rad, vec2f(0.0), vec2f(1.0));
      let s = textureSampleLevel(dye, linearSampler, p, 0);
      let tEff = max(s.g * tempScale, 0.0);
      let emit = smoothstep(0.22, 0.65, tEff) * pow(max(min(tEff, 4.0), 1e-5), 1.65) * 0.42;
      let atten = exp(-s.b * sootOp * select(0.55, 0.25, ring == 0u));
      flameGlow += blackbody(900.0 + tEff * 620.0) * emit * atten * rW;
      glowWeight += rW;
    }
  }
  flameGlow /= max(glowWeight, 1.0);
  textureStore(result, id.xy, vec4f(flameGlow, sunTrans));
}

struct Vertex { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
// The full "display" pipeline holds every rendering and takes seconds to compile the first time. Setting
// fixedMode builds one rendering alone, without overlays or 2.5D volume, in a fraction of that: the first image
// uses it while the full one compiles in the background.
override fixedMode:f32=-1;
fn shownMode()->f32{if(fixedMode>=0){return fixedMode;}return cfg.flags.y;}
@vertex fn vertex(@builtin(vertex_index) i:u32)->Vertex {
  let p=vec2f(f32((i<<1u)&2u),f32(i&2u));
  return Vertex(vec4f(p*vec2f(2,-2)+vec2f(-1,1),0,1),p);
}
fn luminance(c:vec3f)->f32 {return dot(c,vec3f(0.24,0.57,0.19));}
// Pigment ramps in display space. Optical depth controls the bands; tracers
// shift their phase as streams of different material meet.
fn spectrum(phase:f32)->vec3f{
  let u=fract(phase)*8.0;let i=u32(u);
  return mix(cfg.colors[i].rgb,cfg.colors[(i+1u)%8u].rgb,smoothstep(0.0,1.0,fract(u)));
}
// Fine billows carried by the flow: two noise layers slide along the local velocity
// and cross-fade, so the detail moves with the smoke without stretching forever.
fn smokeBillows(uv:vec2f)->f32{
  let period=.7;
  var drift=faceVelocity(uv)*cfg.options.y/vec2f(320,200)*period;
  drift*=min(1.0,.09/max(length(drift),1e-5));
  let t=cfg.step.y/period;
  var sum=0.0;
  for(var layer=0;layer<2;layer++){
    let phase=fract(t+.5*f32(layer));
    let cycle=floor(t+.5*f32(layer));
    let q=(uv-drift*(phase-.5))*ASPECT*16.0+vec2f(cycle*17.31,cycle*-9.77)+f32(layer)*41.3;
    let n=.54*valueNoise(q)+.30*valueNoise(q*2.13+3.7)+.16*valueNoise(q*4.7+9.1);
    sum+=(1.0-abs(2.0*phase-1.0))*n;
  }
  return sum;
}
// How much of the lamp a point sees past the solids: a cone of shadow with a soft edge.
fn lampSeen(uv:vec2f,dir:vec2f,dist:f32)->f32{
  if(cfg.obstacleExtra.y<=.5){return 1.0;}
  var seen=1.0;
  var t=.006;
  for(var i=0;i<18 && t<dist && seen>0.0;i++){
    let gap=sampleSolid(uv+dir*t/ASPECT).g;
    seen=min(seen,.5+gap/(.11*t+.004));
    t+=clamp(gap,.010,.12);
  }
  return smoothstep(0.0,1.0,clamp(seen,0.0,1.0));
}
// Colour of the smoke: each source changes its shade as it blows, so the layers of a plume keep their own. The dark
// colours of a palette would make holes in the smoke: they turn pale instead.
fn smokeColour(tracer:f32)->vec3f{
  let c=spectrum(.25+.27*tracer+cfg.step.y*cfg.options.w*.1+cfg.look.z);
  let top=max(max(c.r,max(c.g,c.b)),.02);
  return mix(vec3f(.80,.82,.88),c/top,smoothstep(.10,.55,top));
}
// Volumetric-looking smoke: each pixel looks towards a point light through the ink
// (Beer-Lambert), with a multiple-scattering tail, a cool light from behind that comes from
// eight directions, and solids that block the lamp. material = self-shadow, density, billows, colour.
fn smokeShade(uv:vec2f,depth:f32,tracer:f32)->vec3f{
  let sm=cfg.material;
  let sigma=max(sm.y,.05);
  // Smoke has no hard edge: soften the ink with a small cross blur before shading it.
  let px=2.2/vec2f(textureDimensions(dye));
  let soft=.4*depth+.15*(textureSampleLevel(dye,linearSampler,uv+vec2f(px.x,0),0).x+textureSampleLevel(dye,linearSampler,uv-vec2f(px.x,0),0).x
    +textureSampleLevel(dye,linearSampler,uv+vec2f(0,px.y),0).x+textureSampleLevel(dye,linearSampler,uv-vec2f(0,px.y),0).x);
  // Billows carve the thin smoke into wisps and only mark the thick one.
  let puff=smokeBillows(uv);
  let carve=clamp(sm.z,0.0,1.5)*(1.0-puff);
  let dense=max(soft*(1.0+.9*clamp(sm.z,0.0,1.5)*(puff-.5))-.26*carve*exp(-1.1*soft),0.0);
  let alpha=1.0-exp(-.85*sigma*dense);
  let lightUv=viewUv(cfg.sun.xy);
  let toLight=(lightUv-uv)*ASPECT;
  let dist=length(toLight);
  let dir=toLight/max(dist,1e-4);
  let lightCol=vec3f(1.0,.93,.82);
  // In the corner (0, 0) the lamp is out of the picture. Elsewhere the air around it glows a little.
  let lamp=f32(any(cfg.sun.xy>vec2f(0)));
  let core=lightCol*1.1*exp(-dist*dist/.00009)*lamp;
  let air=lamp*min(sm.x,1.0)*(.16*exp(-dist*dist/.05)+.15/(1.0+4.0*dist*dist));
  if(alpha<.001 && air<.001){return core;}
  // The samples are close together near the pixel and reach as far as the lamp.
  let steps=16;
  var od=0.0;
  for(var i=0;i<steps;i++){
    let k=(f32(i)+.5)/f32(steps);
    od+=textureSampleLevel(dye,linearSampler,uv+toLight*k*k/ASPECT,0).x*k;
  }
  od*=2.0*dist/f32(steps);
  let seen=lampSeen(uv,dir,dist);
  let tau=sm.x*sigma*5.5*od;
  // Multiple scattering keeps the far side of thick smoke from going pitch black.
  let scatter=seen*(exp(-tau)+.5*exp(-.35*tau))+(.35+.65*seen)*.26*exp(-.10*tau);
  let falloff=1.0/(1.0+2.4*dist*dist);
  // Light from all around, stronger from behind (above and away from the lamp): it draws the rolls and the edges.
  let behind=normalize(vec2f(-dir.x*.8,-.75));
  let glow=select(vec3f(.56,.50,.43),vec3f(.68,.78,1.0),lamp>.5); // a lamp out of the picture: dust in plain daylight
  var around=vec3f(0);
  for(var k=0;k<8;k++){
    let a=f32(k)*.785398+.3;
    let w=vec2f(cos(a),sin(a));
    let ring=textureSampleLevel(dye,linearSampler,uv+w*.016/ASPECT,0).x+1.6*textureSampleLevel(dye,linearSampler,uv+w*.050/ASPECT,0).x;
    let sky=.5+.5*dot(w,behind);
    around+=mix(vec3f(.18,.19,.22),glow,sky*sky)*exp(-(.25+.75*min(sm.x,1.0))*.75*sigma*ring);
  }
  let ambient=around*.34+vec3f(.075,.080,.095);
  let albedo=mix(vec3f(.80,.82,.88),smokeColour(tracer),clamp(sm.w,0.0,1.0));
  let direct=lightCol*1.9*scatter*falloff;
  return albedo*(direct+ambient)*alpha+(core+lightCol*air*seen*(.25+.75*exp(-.5*tau)))*(1.0-alpha);
}
// Fine smoke of the wind tunnel: warm above the model, cool below, pale far from it. Each vortex keeps the colour of
// the side it comes from, and a faint glow shows the rotation of the air between the threads.
fn windSmoke(uv:vec2f,depth:f32,tracers:vec2f,grad:vec2f)->vec3f{
  let turn=cfg.step.y*cfg.options.w*.1+cfg.look.z;
  let above=spectrum(.625+turn);
  let below=spectrum(.25+turn);
  let alpha=1.0-exp(-2.3*depth);
  let close=smoothstep(.10,.65,tracers.y);
  let tint=mix(vec3f(.40,.44,.52),mix(above,below,smoothstep(.2,.8,tracers.x)),close);
  let n=normalize(vec3f(-grad*5.0,1));
  let lit=.62+.45*max(dot(n,normalize(vec3f(-.35,-.7,.62))),0.0);
  let gloss=.16*pow(max(dot(n,normalize(vec3f(-.2,-.42,.9))),0.0),24.0)*alpha;
  let g=velocityGradient(uv);
  let spin=g.z-g.y;
  let glow=select(below,above,spin>0.0)*(1.0-exp(-max(abs(spin)-12.0,0.0)*.006));
  // The densest strands turn almost white, so the rolled sheets show their layers.
  let dense=smoothstep(.55,1.5,depth)*close;
  return mix(tint,vec3f(1),.42*dense)*lit*alpha*(.94+.36*dense)+gloss+glow*.30*(1.0-.7*alpha);
}
// How many pixels of the picture one cell of ink covers (set once per pixel by display).
var<private> cellPixels:f32=1.0;
// Joins the cells of a grid by a cubic curve (B-spline, four readings).
fn curveAt(t:texture_2d<f32>,uv:vec2f)->vec4f{
  let dims=vec2f(textureDimensions(t));
  let at=clamp(uv,vec2f(0),vec2f(1))*dims-.5;
  let f=fract(at);let home=floor(at)+.5;
  let w0=(1.0-f)*(1.0-f)*(1.0-f)/6.0;
  let near=w0+(4.0-6.0*f*f+3.0*f*f*f)/6.0;
  let a=(home-w0/near)/dims;
  let b=(home+1.0+f*f*f/6.0/(1.0-near))/dims;
  return mix(mix(textureSampleLevel(t,linearSampler,b,0),textureSampleLevel(t,linearSampler,vec2f(a.x,b.y),0),near.x),
    mix(textureSampleLevel(t,linearSampler,vec2f(b.x,a.y),0),textureSampleLevel(t,linearSampler,a,0),near.x),near.y);
}
// Reads the ink: by the curve when its cells are larger than the pixels. Straight lines from cell to cell drew steps
// along the oblique edges.
fn inkAt(uv:vec2f)->vec4f{
  let plain=textureSampleLevel(dye,linearSampler,uv,0);
  let share=smoothstep(1.05,1.5,cellPixels);
  if(share<=0.0){return plain;}
  return mix(plain,curveAt(dye,uv),share);
}
fn shade(uv:vec2f)->vec3f {
  if(shownMode()==2){
    let v=faceVelocity(uv);let angle=atan2(v.y,v.x)/6.28318;
    return spectrum(angle+.46+cfg.look.z)*smoothstep(0.0,60.0,length(v));
  }
  let ink=inkAt(uv).rgb;
  let depth=ink.x;
  let tracers=ink.yz/max(depth,.003);
  let h=1.0/vec2f(textureDimensions(dye));
  let right=inkAt(uv+vec2f(h.x,0)).x;let left=inkAt(uv-vec2f(h.x,0)).x;
  let below=inkAt(uv+vec2f(0,h.y)).x;let above=inkAt(uv-vec2f(0,h.y)).x;
  let gx=right-left;
  let gy=below-above;
  // Keep the apparent relief and neon edge widths comparable across ink grids.
  let grad=vec2f(gx,gy)*vec2f(textureDimensions(dye))/vec2f(1280,800);
  let phase=0.10+cfg.step.y*cfg.options.w*.1+cfg.look.z+0.76*log2(1.0+depth)+0.34*tracers.x+0.12*tracers.y;
  // On a steep edge the colour runs through a good part of the palette within one pixel. That pixel shows the mean
  // of the colours it holds, and the steepest ones take the colour of the thick ink next to them.
  let run=.76*1.4427*length(vec2f(max(abs(right-depth),abs(depth-left)),max(abs(below-depth),abs(depth-above))))/(1.0+depth);
  var tint=spectrum(phase);
  if(run>.12){
    let near=inkAt(uv+normalize(vec2f(gx,gy)+vec2f(1e-6,0))*h*3.0).rgb;
    let part=min(run,.8);
    let mean=(tint+spectrum(phase-.36*part)+spectrum(phase-.18*part)+spectrum(phase+.18*part)+spectrum(phase+.36*part))*.2;
    let inner=0.10+cfg.step.y*cfg.options.w*.1+cfg.look.z+0.76*log2(1.0+near.x)+(0.34*near.y+0.12*near.z)/max(near.x,.003);
    tint=mix(mix(tint,mean,smoothstep(.12,.2,run)),spectrum(inner),smoothstep(.2,.5,run));
  }
  let coverage=smoothstep(.008,.20,depth);
  if(shownMode()==3){if(cfg.material.x>.5){return vec3f(0);} // the sheet of sumi.js is drawn over it
    return mix(vec3f(.975,.959,.919),vec3f(.055,.058,.068),1.0-exp(-2.6*depth));}
  if(shownMode()==4){
    if((u32(cfg.obstacleExtra.w) & 8192u) != 0u){return smokeShade(uv,depth,tracers.x);}
    let gas=1.0-exp(-1.85*depth);
    return gas*(.15+.95*sqrt(max(tint,vec3f(0))))*(.76+.24*tracers.y);
  }
  if(shownMode()==6){
    let band=.5+.5*cos(6.283185*(phase+cfg.bands.xyz));
    return coverage*band*band*(.68+.46*depth);
  }
  if(shownMode()==0 && cfg.tunnel.x>.5 && cfg.obstacleExtra.z>1.5){return windSmoke(uv,depth,tracers,grad);}
  let normal=normalize(vec3f(-grad*7.0,1));
  let relief=0.74+0.31*dot(normal,vec3f(-.48,-.64,.6));
  if(shownMode()==5){
    if(cfg.material.x>.5){return vec3f(0);} // the bubbles of foam.js are drawn over it
    // On the ridge of a thin fold the slope turns over within one pixel. The reflection then spreads over all the
    // slopes that the pixel holds, instead of lighting one pixel out of two.
    let turn=vec2f(right+left-2.0*depth,below+above-2.0*depth)*vec2f(textureDimensions(dye))/vec2f(1280,800)*18.0;
    let spread=dot(turn,turn);
    let n=normalize(vec3f(-grad*18.0,1));
    let reflection=reflect(vec3f(0,0,-1),n);
    let sharp=14.0/(1.0+26.0*spread);
    let glint=pow(max(0.0,dot(reflection,normalize(vec3f(-.55,-.4,.9)))),sharp)*(sharp+1.0)/15.0;
    let facing=1.0/sqrt(1.0+dot(grad,grad)*324.0+2.0*spread);
    let rim=pow(1.0-facing,1.8);
    // Three wavelength samples of thin-film interference at a water/air interface.
    let cosFilm=sqrt(1.0-(1.0-facing*facing)/(1.33*1.33));
    let path=2.0*1.33*cfg.diffusionLab.w*(.62+.38*min(depth,2.4))*cosFilm;
    let interference=.5-.5*cos(6.283185*path/vec3f(650,530,460));
    let surface=mix(.78*tint,(.23+.98*interference)*(.52+.48*tint),cfg.diffusionLab.z);
    return coverage*(surface+cfg.optics.w*(glint*vec3f(.95,.91,.85)+rim*spectrum(phase+.19)));
  }
  if(shownMode()==1){
    if(cfg.material.x>.5){return vec3f(0);} // aurora.js or icefield.js draws over it
    let edge=1.0-exp(-12.0*length(grad));
    let contour=pow(.5+.5*cos(phase*6.28318*3.0),10.0);
    var lineColor=mix(vec3f(.99,.026,.29),vec3f(.12,.27,1.0),.5+.5*sin(phase*11.0));
    if(cfg.grading.w>0){lineColor=tint;}
    let core=.70*pow(edge,4.0)+.48*contour*edge;
    return coverage*(lineColor*(.085+1.55*edge)+core*vec3f(.94,.63,.94));
  }
  return coverage*(tint*mix(1.0,relief,cfg.optics.w)+cfg.optics.w*.075*pow(max(0.0,dot(normal,normalize(vec3f(-.48,-.64,.95)))),17.0));
}
fn colourAt(uv:vec2f)->vec4f{return textureSampleLevel(aux,linearSampler,clamp(uv,vec2f(0),vec2f(1)),0);}
// Light leaving a pigment layer on a dark ground keeps its hue whatever its load.
fn emitted(p:vec4f)->vec3f{return exp(-p.rgb/max(p.a,.001))*min(p.a,1.0);}
// Thick wet paint: the colour alone, with a clear edge, its own relief and reflections.
fn thickness(uv:vec2f)->f32{let a=colourAt(uv).a;return 1.0-exp(-1.3*a);}
fn thickPaint(uv:vec2f)->vec4f{
  let paint=colourAt(uv);
  if(paint.a<.02){return vec4f(0);}
  let near=1.25/vec2f(textureDimensions(aux));
  let far=vec2f(.0075)/ASPECT;
  let steep=vec2f(thickness(uv+vec2f(near.x,0))-thickness(uv-vec2f(near.x,0)),thickness(uv+vec2f(0,near.y))-thickness(uv-vec2f(0,near.y)))/(2.0*near.y);
  let wide=vec2f(thickness(uv+vec2f(far.x,0))-thickness(uv-vec2f(far.x,0)),thickness(uv+vec2f(0,far.y))-thickness(uv-vec2f(0,far.y)))/(2.0*far.y);
  let slope=steep*.010+wide*.030;
  let n=normalize(vec3f(-slope,1));
  let sun=normalize(vec3f((cfg.sun.xy-uv)*ASPECT+vec2f(-.25,-.45),.8));
  // Two paints that mix keep the hue of a real mix, but not its darkness.
  var tint=exp(-paint.rgb/paint.a);
  tint*=mix(1.0,.92/max(max(tint.r,max(tint.g,tint.b)),.05),.85);
  let grey=luminance(tint);
  tint=max(mix(vec3f(grey),tint,1.06),vec3f(0));
  let lit=max(dot(n,sun),0.0);
  var col=pow(tint,vec3f(1.0+.45*thickness(uv)))*(.30+.85*lit);
  let r=reflect(vec3f(0,0,-1),n);
  col+=vec3f(1,.98,.95)*(.75*smoothstep(.955,.985,dot(r,sun))+.16*pow(max(dot(r,sun),0.0),10.0))
    +vec3f(.75,.86,1)*.35*pow(1.0-n.z,2.5)*max(-n.y,0.0);
  // The edge is as sharp as its slope allows: about one pixel.
  let soft=clamp(length(steep)*.0011,.004,.05);
  return vec4f(col,smoothstep(-soft,soft,thickness(uv)-.10));
}
// The blue print. Its tones follow the palette, from the last colour (bare paper) to the first (deep blue).
fn printShade(uv:vec2f,exposure:f32,wet:vec2f,water:f32)->vec3f{
  let grain=paperGrain(uv);
  let q=uv*ASPECT;
  // The liquid was laid with a wide brush: bristles inside, a torn edge around, and bare paper outside.
  let scale=min(vec2f(1),vec2f(cfg.look.w/1.6,1.6/cfg.look.w));
  let half=scale*ASPECT*.5;
  let away=half-abs(q-.5*ASPECT);
  let bristle=valueNoise(vec2f(q.x*3.0,q.y*150.0))*.6+valueNoise(vec2f(q.x*8.0,q.y*420.0))*.4;
  let rag=vec2f(.028+.060*bristle*valueNoise(vec2f(q.y*9.0,2.0)),.026+.018*valueNoise(vec2f(q.x*7.0,5.0))+.010*valueNoise(q*60.0));
  let coat=smoothstep(-.003,.004,away.x-rag.x)*smoothstep(-.003,.004,away.y-rag.y);
  // Where the brush ends, the liquid gathers and prints darker.
  let pool=.10*coat*(1.0-smoothstep(.0,.030,min(away.x-rag.x,away.y-rag.y)));
  var tone=exposure*(.90+.12*bristle+.10*(valueNoise(q*3.1)-.5)+pool);
  tone=clamp(tone*(1.0+cfg.strokeInfo.w*.34*(grain-.5)),0.0,1.0)*coat;
  let step=(1.0-pow(tone,1.25))*7.0;
  let i=u32(min(step,6.0));
  let ink=mix(cfg.colors[i].rgb,cfg.colors[i+1u].rgb,step-f32(i));
  let paper=vec3f(.965,.952,.918)*(.95+.07*grain);
  var col=mix(paper,ink*ink*mix(1.0,.75,tone)/max(ink,vec3f(.35))*(.93+.12*grain),smoothstep(0.0,.12,tone));
  let damp=smoothstep(.02,.7,water);
  let n=normalize(vec3f(-wet*6.0,1));
  let gloss=pow(max(0.0,dot(reflect(vec3f(0,0,-1),n),normalize(vec3f(-.5,-.55,.9)))),24.0);
  return col*(1.0-.12*damp)+damp*.16*gloss;
}
fn colourShade(uv:vec2f)->vec3f{
  if(shownMode()==11 && cfg.arrangement.z>=1.0){let p=thickPaint(uv);return p.rgb*p.a;}
  let hc=1.0/vec2f(textureDimensions(aux));
  let paint=colourAt(uv);
  let water=textureSampleLevel(dye,linearSampler,uv,0).x;
  let hd=1.0/vec2f(textureDimensions(dye));
  let wet=vec2f(textureSampleLevel(dye,linearSampler,uv+vec2f(hd.x,0),0).x-textureSampleLevel(dye,linearSampler,uv-vec2f(hd.x,0),0).x,
                textureSampleLevel(dye,linearSampler,uv+vec2f(0,hd.y),0).x-textureSampleLevel(dye,linearSampler,uv-vec2f(0,hd.y),0).x)
           *vec2f(textureDimensions(dye))/vec2f(1280,800);
  if(isPrint()){return printShade(uv,paint.a,wet,water);}
  if(shownMode()==10){
    let grain=paperGrain(uv);
    let edgeGrad=vec2f(colourAt(uv+vec2f(hc.x,0)).a-colourAt(uv-vec2f(hc.x,0)).a,
                       colourAt(uv+vec2f(0,hc.y)).a-colourAt(uv-vec2f(0,hc.y)).a)*vec2f(textureDimensions(aux))/vec2f(1280,800);
    // Pigment migrates to the rim of a drying wash, darkening its edge.
    let edge=1.0+cfg.paint.y*2.4*smoothstep(.02,.5,length(edgeGrad));
    let settle=1.0+cfg.strokeInfo.w*(.5-grain)*.7;
    let paper=vec3f(.972,.955,.915)*(.95+.07*grain);
    var col=paper*exp(-paint.rgb*.85*edge*settle);
    let damp=smoothstep(.02,.7,water);
    let n=normalize(vec3f(-wet*6.0,1));
    let gloss=pow(max(0.0,dot(reflect(vec3f(0,0,-1),n),normalize(vec3f(-.5,-.55,.9)))),24.0);
    col=col*(1.0-.09*damp)+damp*.10*gloss;
    return col;
  }
  // The ink layer behaves as a lens: each channel bends by its own index.
  let bend=-wet*cfg.strokeInfo.z*.018;
  let col=vec3f(emitted(colourAt(uv+bend*1.12)).r,emitted(colourAt(uv+bend)).g,emitted(colourAt(uv+bend*.88)).b);
  let n=normalize(vec3f(-wet*9.0,1));
  let glint=pow(max(0.0,dot(reflect(vec3f(0,0,-1),n),normalize(vec3f(-.55,-.4,.9)))),18.0);
  let under=(1.0-min(paint.a,1.0))*shade(uv);
  let thin=col+under+cfg.strokeInfo.z*.12*glint*vec3f(.95,.92,.86);
  if(cfg.arrangement.z<=0){return thin;}
  let thick=thickPaint(uv);
  return mix(thin,thick.rgb*thick.a,cfg.arrangement.z);
}
fn schlierenShade(uv: vec2f) -> vec3f {
  let srcMode = u32(cfg.material.x + 0.5);
  var grad = vec2f(0.0);
  if (srcMode != 1u) {
    let hd = 1.0 / vec2f(textureDimensions(dye));
    let scaleD = vec2f(textureDimensions(dye)) / vec2f(1280.0, 800.0);
    let dx = textureSampleLevel(dye, linearSampler, clamp(uv + vec2f(hd.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).x
           - textureSampleLevel(dye, linearSampler, clamp(uv - vec2f(hd.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).x;
    let dy = textureSampleLevel(dye, linearSampler, clamp(uv + vec2f(0.0, hd.y), vec2f(0.0), vec2f(1.0)), 0).x
           - textureSampleLevel(dye, linearSampler, clamp(uv - vec2f(0.0, hd.y), vec2f(0.0), vec2f(1.0)), 0).x;
    let gradDye = vec2f(dx, dy) * scaleD;
    grad = select(gradDye, 0.65 * gradDye, srcMode == 2u);
  }
  if (srcMode >= 1u) {
    let hp = 1.0 / vec2f(textureDimensions(pressure));
    let scaleP = vec2f(textureDimensions(pressure)) / vec2f(320.0, 200.0);
    let px = textureSampleLevel(pressure, linearSampler, clamp(uv + vec2f(hp.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).x
           - textureSampleLevel(pressure, linearSampler, clamp(uv - vec2f(hp.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).x;
    let py = textureSampleLevel(pressure, linearSampler, clamp(uv + vec2f(0.0, hp.y), vec2f(0.0), vec2f(1.0)), 0).x
           - textureSampleLevel(pressure, linearSampler, clamp(uv - vec2f(0.0, hp.y), vec2f(0.0), vec2f(1.0)), 0).x;
    let gradPres = vec2f(px, py) * scaleP * 0.08;
    grad += select(gradPres, 0.35 * gradPres, srcMode == 2u);
  }
  // The cells of the ink follow an oblique wall in steps. Against the wall, the exact shape gives the slope instead:
  // the thin layer that holds to the wall shows as one clean line, bright on one side and dark on the other.
  if (cfg.obstacleExtra.y > 0.5) {
    let base = sampleSolid(uv);
    if (base.g < 0.03) {
      let wall = evalCrispSolid(uv, base);
      grad = mix(wall.yz * 0.22 * exp(-max(wall.x, 0.0) * 130.0), grad, smoothstep(0.007, 0.017, wall.x));
    }
  }
  let knife = vec2f(cos(cfg.optLab.x), sin(cfg.optLab.x));
  let gain = max(cfg.optLab.y, 0.01);
  let g = dot(knife, grad);
  let ks = 10.0;
  let invPi = 0.318309886;
  let intensity = clamp(0.5 + gain * invPi * atan(ks * g), 0.0, 1.0);
  let isMono = (u32(cfg.obstacleExtra.w) & 8u) != 0u;
  if (isMono) {
    let darkTone = vec3f(0.035, 0.038, 0.045);
    let midTone = vec3f(0.54, 0.535, 0.515);
    let hiTone = vec3f(0.97, 0.955, 0.915);
    return select(
      mix(darkTone, midTone, intensity * 2.0),
      mix(midTone, hiTone, (intensity - 0.5) * 2.0),
      intensity >= 0.5
    );
  }
  let signedResp = clamp(2.0 * invPi * atan(ks * g * gain), -1.0, 1.0);
  let neutralBg = vec3f(0.52, 0.53, 0.55);
  let palPhase = 0.5 + 0.44 * signedResp + cfg.look.z + cfg.step.y * cfg.options.w * 0.1;
  let palCol = spectrum(palPhase) * (0.72 + 0.56 * intensity);
  return mix(neutralBg, palCol, smoothstep(0.02, 0.72, abs(signedResp)));
}

// ---------------------------------------------------------------------------
// Mode 13 — LIC (Line Integral Convolution)
// ---------------------------------------------------------------------------
fn mirrorUv(q: vec2f) -> vec2f {
  return clamp(1.0 - abs(fract(q * 0.5) * 2.0 - 1.0), vec2f(0.001), vec2f(0.999));
}
fn sampleLicNoise(p: vec2f) -> f32 {
  return textureSampleLevel(extraTex, linearSampler, mirrorUv(p * ASPECT), 0).r;
}
fn licShade(uv: vec2f) -> vec3f {
  let steps = clamp(u32(cfg.optLab.z + 0.5), 8u, 24u);
  let contrast = max(cfg.optLab.w, 0.1);
  let tintKind = u32(cfg.material.x + 0.5);
  if (tintKind >= 3u) { return vec3f(0.0); } // the cloth of satin.js is drawn over it
  let isAnim = (u32(cfg.obstacleExtra.w) & 16u) != 0u;
  let solidOn = cfg.obstacleExtra.y > 0.5;
  let gridDims = vec2f(textureDimensions(vel));
  let ds = 1.25 / gridDims;
  let invSpan = 3.14159265 / f32(steps + 1u);
  let t = cfg.step.y;

  let w0 = select(1.0, 0.65 + 0.35 * cos(-4.5 * t), isAnim);
  var acc = w0 * sampleLicNoise(uv);
  var wSum = w0;

  // Forward RK2 streamline integration
  var pFwd = uv;
  for (var k = 1u; k <= steps; k++) {
    let v1 = faceVelocity(pFwd);
    let spd1 = length(v1);
    if (spd1 < 1e-4) { break; }
    let dir1 = v1 / spd1;
    let mid = pFwd + 0.5 * ds * dir1;
    if (any(mid < vec2f(0.001)) || any(mid > vec2f(0.999)) || (solidOn && sampleSolid(mid).g <= 0.0)) { break; }
    let v2 = faceVelocity(mid);
    let spd2 = length(v2);
    let dir2 = select(dir1, v2 / spd2, spd2 > 1e-4);
    let pNext = pFwd + ds * dir2;
    if (any(pNext < vec2f(0.001)) || any(pNext > vec2f(0.999)) || (solidOn && sampleSolid(pNext).g <= 0.0)) { break; }
    pFwd = pNext;
    let fk = f32(k);
    let hannW = 0.5 * (1.0 + cos(fk * invSpan));
    let phaseW = select(1.0, 0.65 + 0.35 * cos(0.6 * fk - 4.5 * t), isAnim);
    let w = hannW * phaseW;
    acc += w * sampleLicNoise(pFwd);
    wSum += w;
  }

  // Backward RK2 streamline integration
  var pBack = uv;
  for (var k = 1u; k <= steps; k++) {
    let v1 = faceVelocity(pBack);
    let spd1 = length(v1);
    if (spd1 < 1e-4) { break; }
    let dir1 = v1 / spd1;
    let mid = pBack - 0.5 * ds * dir1;
    if (any(mid < vec2f(0.001)) || any(mid > vec2f(0.999)) || (solidOn && sampleSolid(mid).g <= 0.0)) { break; }
    let v2 = faceVelocity(mid);
    let spd2 = length(v2);
    let dir2 = select(dir1, v2 / spd2, spd2 > 1e-4);
    let pNext = pBack - ds * dir2;
    if (any(pNext < vec2f(0.001)) || any(pNext > vec2f(0.999)) || (solidOn && sampleSolid(pNext).g <= 0.0)) { break; }
    pBack = pNext;
    let fk = f32(k);
    let hannW = 0.5 * (1.0 + cos(fk * invSpan));
    let phaseW = select(1.0, 0.65 + 0.35 * cos(-0.6 * fk - 4.5 * t), isAnim);
    let w = hannW * phaseW;
    acc += w * sampleLicNoise(pBack);
    wSum += w;
  }

  let licAvg = acc / max(wSum, 1e-4);
  let gainScale = (2.8 + 0.30 * f32(steps)) * contrast;
  let ribbon = 1.0 / (1.0 + exp(-(licAvg - 0.5) * gainScale));

  let v0 = faceVelocity(uv);
  let spd = length(v0);
  let spdNorm = smoothstep(0.0, 95.0, spd);

  if (tintKind == 2u) {
    let charcoal = vec3f(0.042, 0.046, 0.054);
    let pewter = vec3f(0.43, 0.45, 0.48);
    let silver = vec3f(0.93, 0.94, 0.96);
    let eng = select(mix(charcoal, pewter, ribbon * 2.0), mix(pewter, silver, (ribbon - 0.5) * 2.0), ribbon >= 0.5);
    return eng * (0.78 + 0.30 * smoothstep(0.0, 65.0, spd));
  }
  if (tintKind == 1u) {
    let hv = 1.0 / gridDims;
    let dvdx = 0.5 * (faceVelocity(uv + vec2f(hv.x, 0.0)).y - faceVelocity(uv - vec2f(hv.x, 0.0)).y);
    let dudy = 0.5 * (faceVelocity(uv + vec2f(0.0, hv.y)).x - faceVelocity(uv - vec2f(0.0, hv.y)).x);
    let vortSigned = clamp((dvdx - dudy) * 0.055, -1.0, 1.0);
    let posCol = vec3f(1.0, 0.26, 0.14);
    let negCol = vec3f(0.10, 0.58, 1.0);
    let neutCol = vec3f(0.24, 0.27, 0.34);
    let vortCol = mix(neutCol, select(negCol, posCol, vortSigned >= 0.0), smoothstep(0.03, 0.72, abs(vortSigned)));
    return vortCol * (0.20 + 1.12 * ribbon) + vec3f(0.15) * pow(max(ribbon, 1e-5), 3.5) * smoothstep(0.0, 50.0, spd);
  }
  let palPhase = 0.08 + 0.74 * spdNorm + cfg.look.z + t * cfg.options.w * 0.1;
  let palCol = spectrum(palPhase);
  let speedLift = 0.26 + 0.86 * smoothstep(0.0, 45.0, spd);
  return palCol * (0.18 + 1.06 * ribbon) * speedLift + vec3f(0.14) * pow(max(ribbon, 1e-5), 3.2) * spdNorm;
}

// ---------------------------------------------------------------------------
// Mode 14 — Liquid Glass & Analytical Hessian Caustics
// ---------------------------------------------------------------------------
fn causticHeight(p: vec2f) -> f32 {
  let q = clamp(p, vec2f(0.0), vec2f(1.0));
  // Four readings cover the cell that the height stands for: a single one skipped fine threads and drew dotted lines.
  let r = 0.25 / vec2f(320.0, 200.0);
  let dVal = 0.25 * (textureSampleLevel(dye, linearSampler, q + r, 0).x + textureSampleLevel(dye, linearSampler, q - r, 0).x
    + textureSampleLevel(dye, linearSampler, q + vec2f(r.x, -r.y), 0).x + textureSampleLevel(dye, linearSampler, q + vec2f(-r.x, r.y), 0).x);
  let pVal = textureSampleLevel(pressure, linearSampler, q, 0).x;
  return 0.78 * dVal + 0.22 * clamp(pVal * 0.04, -1.0, 1.0);
}
fn causticBg(p: vec2f, hasRealTex: bool) -> vec3f {
  let q = clamp(p, vec2f(0.0), vec2f(1.0));
  if (hasRealTex) {
    return textureSampleLevel(extraTex, linearSampler, q, 0).rgb;
  }
  // Procedural architectural studio light-table backdrop harmonized with active palette.
  let palBase = spectrum(0.18 + cfg.look.z + 0.42 * q.x + 0.24 * q.y + cfg.step.y * cfg.options.w * 0.05);
  let palHi = spectrum(0.62 + cfg.look.z - 0.25 * q.y);
  let sunDist = length((q - cfg.sun.xy) * ASPECT);
  let poolGlow = exp(-sunDist * sunDist * 1.45);
  let baseGrad = mix(vec3f(0.045, 0.060, 0.088), palBase * 0.46 + vec3f(0.08, 0.11, 0.15), 0.55)
               + (palHi * 0.32 + vec3f(0.18, 0.21, 0.25)) * poolGlow;

  // Delicate optical ceramic grid so Cauchy refraction bends lines unmistakably.
  let cellCoord = q * vec2f(16.0, 10.0);
  let fCell = abs(fract(cellCoord) - 0.5);
  let majorLine = smoothstep(0.455, 0.495, max(fCell.x, fCell.y));
  let subCoord = q * vec2f(64.0, 40.0);
  let fSub = abs(fract(subCoord) - 0.5);
  let minorLine = smoothstep(0.465, 0.498, max(fSub.x, fSub.y));
  let nodeDot = 1.0 - smoothstep(0.02, 0.09, length(fract(cellCoord + 0.5) - 0.5));
  let tileTint = select(0.95, 1.04, ((i32(floor(cellCoord.x)) + i32(floor(cellCoord.y))) & 1) == 0);
  var col = baseGrad * tileTint;
  col += (vec3f(0.16, 0.22, 0.28) + palHi * 0.14) * majorLine * (0.45 + 0.55 * poolGlow);
  col += vec3f(0.055, 0.070, 0.090) * minorLine;
  col += (vec3f(0.28, 0.34, 0.42) + palHi * 0.22) * nodeDot * (0.4 + 0.6 * poolGlow);
  return col;
}
fn focusSum(x: f32) -> f32 {
  let m = 0.14;
  return select(sign(x) * (1.0 + log(max(abs(x), m) / m)), x / m, abs(x) < m);
}
// How the glass curves at each texel of the ink: across, down, and twisted, then its height. Kept in a texture, so that the picture
// can read it many times in each pixel.
@compute @workgroup_size(8, 8) fn causticBend(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(result);
  if (any(id.xy >= dims)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(dims);
  let e = 1.0 / vec2f(320.0, 200.0);
  let h = causticHeight(uv);
  textureStore(result, id.xy, vec4f(
    causticHeight(uv - vec2f(e.x, 0.0)) - 2.0 * h + causticHeight(uv + vec2f(e.x, 0.0)),
    causticHeight(uv - vec2f(0.0, e.y)) - 2.0 * h + causticHeight(uv + vec2f(0.0, e.y)),
    0.25 * (causticHeight(uv + e) - causticHeight(uv + vec2f(-e.x, e.y)) - causticHeight(uv + vec2f(e.x, -e.y)) + causticHeight(uv - e)),
    h));
}
fn glassHeight(p: vec2f) -> f32 { return textureSampleLevel(aux, linearSampler, clamp(p, vec2f(0.0), vec2f(1.0)), 0).w; }
// Light gathered by a surface curved this way, for the three colours. Mean over the part of the pixel that it stands for.
fn causticFocus(bend: vec3f, alphaK: vec3f) -> vec3f {
  let j = (1.0 + alphaK * bend.x) * (1.0 + alphaK * bend.y) - (alphaK * bend.z) * (alphaK * bend.z);
  let w = clamp(fwidth(j) * 0.25, vec3f(0.02), vec3f(8.0));
  let sum = vec3f(focusSum(j.x + w.x) - focusSum(j.x - w.x), focusSum(j.y + w.y) - focusSum(j.y - w.y), focusSum(j.z + w.z) - focusSum(j.z - w.z));
  return clamp(sum / (2.0 * w) - 1.0, vec3f(0.0), vec3f(5.0));
}
fn causticsShade(uv: vec2f) -> vec3f {
  let hasRealTex = (u32(cfg.obstacleExtra.w) & 32u) != 0u;
  let ior = clamp(cfg.material.y, 1.02, 2.2);
  let disp = max(cfg.material.z, 0.0);
  let cGain = max(cfg.material.w, 0.0);

  let eps = 1.0 / vec2f(320.0, 200.0);
  let hL = glassHeight(uv - vec2f(eps.x, 0.0));
  let hR = glassHeight(uv + vec2f(eps.x, 0.0));
  let hT = glassHeight(uv - vec2f(0.0, eps.y));
  let hB = glassHeight(uv + vec2f(0.0, eps.y));
  let hTL = glassHeight(uv + vec2f(-eps.x, -eps.y));
  let hTR = glassHeight(uv + vec2f(eps.x, -eps.y));
  let hBL = glassHeight(uv + vec2f(-eps.x, eps.y));
  let hBR = glassHeight(uv + vec2f(eps.x, eps.y));

  let gx = ((hTR + 2.0 * hR + hBR) - (hTL + 2.0 * hL + hBL)) * 0.125;
  let gy = ((hBL + 2.0 * hB + hBR) - (hTL + 2.0 * hT + hTR)) * 0.125;
  let slope = 2.8 + 4.8 * (ior - 1.0);
  let n = normalize(vec3f(-vec2f(gx, gy) * slope, 1.0));

  // Cauchy RGB chromatic dispersion refraction
  let baseBend = (ior - 1.0) * 0.088;
  let deltaR = n.xy * baseBend * (1.0 - 0.22 * disp);
  let deltaG = n.xy * baseBend;
  let deltaB = n.xy * baseBend * (1.0 + 0.26 * disp);
  let refrCol = vec3f(
    causticBg(uv - deltaR, hasRealTex).r,
    causticBg(uv - deltaG, hasRealTex).g,
    causticBg(uv - deltaB, hasRealTex).b
  );

  // Analytical 2D Hessian caustics with RGB spectral offset
  // The lines are often thinner than a pixel: sixteen readings in each, or they break into dots. Their mean is the one of
  // the light on the screen, which saturates: otherwise a pixel half lit is as white as a full one.
  let alphaK = 22.0 * (ior - 1.0) * vec3f(1.0 - 0.11 * disp, 1.0, 1.0 + 0.13 * disp);
  let across = dpdx(uv);
  let down = dpdy(uv);
  var lit = vec3f(0.0);
  for (var k = 0; k < 16; k++) {
    let at = (vec2f(f32(k % 4), f32(k / 4)) - 1.5) * 0.25;
    let bend = textureSampleLevel(aux, linearSampler, uv + at.x * across + at.y * down, 0).xyz;
    let energy = causticFocus(bend, alphaK) * cGain * 0.40;
    lit += energy / (1.0 + energy * 2.0) / 16.0;
  }
  let causticEnergy = lit / (1.0 - lit * 2.0);

  let dyeDepth = textureSampleLevel(dye, linearSampler, uv, 0).x;
  let glassTint = mix(
    vec3f(1.0),
    0.76 + 0.36 * spectrum(0.20 + cfg.look.z + 0.32 * dyeDepth),
    clamp(dyeDepth * 0.22, 0.0, 0.34)
  );
  let litFloor = refrCol * glassTint * (1.0 + causticEnergy * 1.15)
               + causticEnergy * vec3f(0.46, 0.48, 0.52);

  // Schlick Fresnel (F0 = 0.04) + GGX specular glint toward movable sun
  let vDir = vec3f(0.0, 0.0, 1.0);
  let ndotv = max(n.z, 0.001);
  let fresnel = 0.04 + 0.96 * pow(max(1.0 - ndotv, 1e-5), 5.0);
  let lDir = normalize(vec3f((cfg.sun.xy - uv) * ASPECT, 0.72));
  let hDir = normalize(lDir + vDir);
  let ndoth = max(dot(n, hDir), 0.0);
  let ndotl = max(dot(n, lDir), 0.0);
  let alphaG = 0.09;
  let a2 = alphaG * alphaG;
  let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  let ggxD = a2 / (3.14159265 * denom * denom);
  let kG = (alphaG + 1.0) * (alphaG + 1.0) * 0.125;
  let ggxG = (ndotv / (ndotv * (1.0 - kG) + kG)) * (ndotl / (ndotl * (1.0 - kG) + kG));
  let ggxSpec = (ggxD * ggxG * fresnel) / max(4.0 * ndotv * ndotl, 0.001) * ndotl * 1.15;

  let reflDir = reflect(-vDir, n);
  let envRefl = mix(vec3f(0.14, 0.20, 0.30), vec3f(0.95, 0.98, 1.0), smoothstep(-0.25, 0.75, -reflDir.y))
              + 0.22 * spectrum(0.48 + 0.28 * reflDir.x + cfg.look.z);
  return litFloor * (1.0 - fresnel * 0.62) + envRefl * fresnel * 0.82 + vec3f(1.0, 0.98, 0.95) * ggxSpec;
}

// ---------------------------------------------------------------------------
// Mode 15 — Ferrofluid & Liquid Metal PBR
// ---------------------------------------------------------------------------
fn sampleStudioEnv(rDir: vec3f, rough: f32) -> vec3f {
  let soft = 0.045 + 0.42 * rough;
  // High-contrast architectural studio base so liquid chrome/gold reads authentically.
  let studioBase = mix(vec3f(0.025, 0.030, 0.042), vec3f(0.10, 0.12, 0.16), smoothstep(-0.6, 0.7, -rDir.y));

  // Overhead rectangular studio softbox (-Y is up in UV space).
  let boxX = 1.0 - smoothstep(0.58 - soft, 0.58 + soft, abs(rDir.x));
  let boxY = (1.0 - smoothstep(-0.18 - soft, -0.18 + soft, rDir.y)) * (1.0 - smoothstep(0.88 - soft, 0.88 + soft, -rDir.y));
  let softbox = boxX * boxY * vec3f(2.15, 2.20, 2.30) / (1.0 + 2.2 * rough);

  // Crisp horizon studio strip band.
  let hDist = (rDir.y - 0.06) / (0.09 + 0.26 * rough);
  let horizonBand = exp(-(hDist * hDist)) * vec3f(1.05, 1.12, 1.24) / (1.0 + 1.5 * rough);

  // Two palette-driven colored rim lights on opposite edges.
  let rimLDir = normalize(vec3f(-0.84, -0.24, 0.48));
  let rimRDir = normalize(vec3f(0.84, 0.30, 0.45));
  let rimPow = mix(14.0, 3.0, clamp(rough * 1.8, 0.0, 1.0));
  let rimL = pow(max(dot(rDir, rimLDir), 1e-5), rimPow) * (0.40 + 1.15 * spectrum(0.22 + cfg.look.z));
  let rimR = pow(max(dot(rDir, rimRDir), 1e-5), rimPow) * (0.40 + 1.15 * spectrum(0.72 + cfg.look.z));

  // Secondary top-right specular accent strip.
  let accentDir = normalize(vec3f(0.45, -0.68, 0.58));
  let accent = pow(max(dot(rDir, accentDir), 1e-5), mix(36.0, 5.0, rough)) * vec3f(1.35, 1.38, 1.45);

  return studioBase + softbox + horizonBand + rimL + rimR + accent;
}
fn ferroShade(uv: vec2f) -> vec3f {
  let fm = curveAt(extraTex, uv);
  let hVal = fm.x;
  let magMask = fm.a;
  let n = normalize(vec3f(fm.y, fm.z, sqrt(max(0.01, 1.0 - dot(fm.yz, fm.yz)))));
  let vDir = vec3f(0.0, 0.0, 1.0);
  let ndotv = max(n.z, 0.001);
  let rough = clamp(cfg.material.w, 0.03, 0.55);
  let presetKind = u32(cfg.material.x + 0.5);

  var albedo = vec3f(0.018, 0.021, 0.028);
  var f0 = vec3f(0.20, 0.215, 0.24);
  var metallic = 0.25;
  var effRough = clamp(rough * 0.85, 0.03, 0.48);

  if (presetKind == 1u) {
    // Mercure: mirror liquid chrome
    albedo = vec3f(0.02);
    f0 = vec3f(0.95, 0.96, 0.98);
    metallic = 1.0;
    effRough = clamp(rough * 0.55, 0.03, 0.35);
  } else if (presetKind == 2u) {
    // Or liquide
    albedo = vec3f(0.03, 0.02, 0.005);
    f0 = vec3f(1.0, 0.78, 0.34);
    metallic = 1.0;
    effRough = clamp(rough * 0.85, 0.04, 0.45);
  } else if (presetKind == 3u) {
    // Nacre / Bismuth: metallic Fresnel + grazing thin-film iridescence
    albedo = vec3f(0.035, 0.038, 0.048);
    let filmPhase = 2.5 * (1.0 - ndotv) + 0.55 * hVal + cfg.look.z * 2.0 + cfg.step.y * cfg.options.w * 0.14;
    let iridCol = 0.5 + 0.5 * cos(6.283185 * (filmPhase + vec3f(0.0, 0.33, 0.67)));
    f0 = mix(vec3f(0.74, 0.78, 0.86), 0.32 + 0.68 * iridCol, 0.62 + 0.38 * (1.0 - ndotv));
    metallic = 0.92;
    effRough = clamp(rough * 0.78, 0.04, 0.45);
  }

  let lDir = normalize(vec3f((cfg.sun.xy - uv) * ASPECT, 0.65));
  let hDir = normalize(lDir + vDir);
  let ndotl = max(dot(n, lDir), 0.0);
  let ndoth = max(dot(n, hDir), 0.0);
  let vdoth = max(dot(vDir, hDir), 0.0);

  let a = effRough * effRough;
  let a2 = a * a;
  let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
  let ggxD = a2 / (3.14159265 * denom * denom);
  let kG = (effRough + 1.0) * (effRough + 1.0) * 0.125;
  let ggxG = (ndotv / (ndotv * (1.0 - kG) + kG)) * (ndotl / (ndotl * (1.0 - kG) + kG));
  let fDirect = f0 + (vec3f(1.0) - f0) * pow(max(1.0 - vdoth, 1e-5), 5.0);
  // The lamp has a size: without a limit, one pixel of a sharp crest outshone the picture and left four halos around it.
  let specDirect = min((ggxD * ggxG * fDirect) / max(4.0 * ndotv * ndotl, 0.001) * ndotl * 1.45, vec3f(2.5));

  let rDir = reflect(-vDir, n);
  let envCol = sampleStudioEnv(rDir, effRough);
  let fEnv = f0 + (max(vec3f(1.0 - effRough), f0) - f0) * pow(max(1.0 - ndotv, 1e-5), 5.0);

  let kD = (vec3f(1.0) - fDirect) * (1.0 - metallic);
  let ao = 0.56 + 0.44 * smoothstep(0.0, 0.55, hVal);
  var col = (kD * albedo * (0.28 + 0.72 * ndotl) + envCol * fEnv) * ao + specDirect;
  if (presetKind == 0u) {
    // Crisp obsidian spike crest sheen on Rosensweig tips
    let tipGlint = magMask * smoothstep(0.35, 0.95, hVal) * pow(max(1.0 - ndotv, 1e-5), 2.2) * 0.32;
    col += tipGlint * vec3f(0.72, 0.82, 0.96);
  }
  return col;
}

// ---------------------------------------------------------------------------
// Mode 16 — Combustion & Self-Shadowed Blackbody
// ---------------------------------------------------------------------------
fn combustShade(uv: vec2f) -> vec3f {
  if (cfg.material.x > 0.5) { return vec3f(0.0); } // lava.js, fireworks.js or lanterns.js draws over it
  let clUv = clamp(uv, vec2f(0.0), vec2f(1.0));
  let comb = textureSampleLevel(aux, linearSampler, clUv, 0);
  let lit = textureSampleLevel(extraTex, linearSampler, clUv, 0);
  let fuel = comb.r;
  let temp = comb.g;
  let soot = comb.b;
  let burnRate = comb.a;
  let flameBounce = lit.rgb;
  let sunTrans = lit.a;

  let tempScale = cfg.combustion.z;
  let sootOp = cfg.combustion.w;
  let tEff = max(temp, 0.0) * tempScale;
  let tk = 1000.0 + tEff * 620.0 + 420.0 * (1.0 - exp(-burnRate));
  let flameMask = smoothstep(0.14, 0.42, tEff);
  // The burning sheet is the brightest, the hot gas glows, the core that has no air stays dark.
  let core = smoothstep(0.35, 1.5, fuel);
  let radiance = flameMask * (0.30 * pow(min(tEff, 3.5), 1.7) * (1.0 - 0.7 * core) + 1.5 * (1.0 - exp(-0.8 * burnRate)));
  let flameEmit = blackbody(tk) * radiance;

  // Premixed blue-violet reaction zone hint at hot fuel-rich ignition fronts
  let premix = vec3f(0.10, 0.26, 0.95) * smoothstep(0.55, 1.6, fuel) * (1.0 - smoothstep(0.5, 1.6, tEff)) * 0.30;

  // Beer-Lambert soot transmittance + directional sunlit & flame-lit smoke shading
  let tau = exp(-sootOp * soot * 1.45);
  let hs = 1.0 / vec2f(textureDimensions(aux));
  let sx = textureSampleLevel(aux, linearSampler, clamp(clUv + vec2f(hs.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).b
         - textureSampleLevel(aux, linearSampler, clamp(clUv - vec2f(hs.x, 0.0), vec2f(0.0), vec2f(1.0)), 0).b;
  let sy = textureSampleLevel(aux, linearSampler, clamp(clUv + vec2f(0.0, hs.y), vec2f(0.0), vec2f(1.0)), 0).b
         - textureSampleLevel(aux, linearSampler, clamp(clUv - vec2f(0.0, hs.y), vec2f(0.0), vec2f(1.0)), 0).b;
  let sunDir2 = normalize(cfg.sun.xy - clUv + vec2f(1e-4));
  let smokeRim = clamp(0.5 - 1.8 * dot(vec2f(sx, sy), sunDir2), 0.15, 1.0);

  let smokeAlbedo = vec3f(0.52, 0.49, 0.47);
  let sunLit = vec3f(0.90, 0.93, 1.0) * sunTrans * (0.45 + 0.55 * smokeRim);
  let ambLit = vec3f(0.045, 0.052, 0.068);
  let smokeScatter = smokeAlbedo * (ambLit + sunLit) + flameBounce * (0.40 + 0.45 * min(soot, 1.5));

  let ground = cfg.background.rgb * (0.35 + 0.65 * sunTrans);
  return ground * tau + smokeScatter * (1.0 - tau) + (flameEmit + premix) * mix(0.28, 1.0, tau);
}
// High-definition obstacle SDF & smooth normal (exact analytical for cylinder/airfoil, 5-tap smoothed for EDT/walls).
fn evalCrispSolid(uv: vec2f, sBase: vec4f) -> vec3f {
  let texel = 1.0 / max(vec2f(textureDimensions(solid)), vec2f(1.0));
  let sL = sampleSolid(uv - vec2f(texel.x * 0.65, 0.0)).g;
  let sR = sampleSolid(uv + vec2f(texel.x * 0.65, 0.0)).g;
  let sT = sampleSolid(uv - vec2f(0.0, texel.y * 0.65)).g;
  let sB = sampleSolid(uv + vec2f(0.0, texel.y * 0.65)).g;
  var sdf = sBase.g * 0.48 + (sL + sR + sT + sB) * 0.13;
  var n2 = vec2f((sR - sL) / max(texel.x * 1.3 * 1.6, 1e-4), (sB - sT) / max(texel.y * 1.3, 1e-4));
  let nLen = length(n2);
  n2 = select(select(vec2f(0.0, -1.0), sBase.ba, length(sBase.ba) > 1e-4), n2 / nLen, nLen > 1e-4);

  let obsId = u32(cfg.obstacle.x + 0.5);
  if (obsId == 1u) {
    // Exact analytical cylinder SDF (infinite resolution, zero jaggedness!)
    let dVec = (uv - cfg.obstacle.yz) * ASPECT;
    let dist = length(dVec);
    let r = max(cfg.obstacle.w * 0.5, 0.01);
    let cylSdf = dist - r;
    if (cylSdf < sdf + 0.008) {
      sdf = min(sdf, cylSdf);
      if (cylSdf <= sdf + 0.002 && dist > 1e-4) {
        n2 = dVec / dist;
      }
    }
  } else if (obsId == 2u) {
    // Exact analytical rotated NACA 2415 airfoil SDF
    let chord = max(cfg.obstacle.w * 2.15, 0.04);
    let a = cfg.obstacleExtra.x;
    let ca = cos(a); let sa = sin(a);
    let rel = (uv - cfg.obstacle.yz) * ASPECT;
    let rx = rel.x * ca + rel.y * sa;
    let ry = -rel.x * sa + rel.y * ca;
    let xn = clamp(rx / chord + 0.35, 0.0, 1.0);
    let yt = 5.0 * 0.15 * chord * (0.2969 * sqrt(max(xn, 1e-5)) - 0.1260 * xn - 0.3516 * xn * xn + 0.2843 * xn * xn * xn - 0.1036 * xn * xn * xn * xn);
    let yc = select(
      (0.02 / 0.36) * (0.2 + 0.8 * xn - xn * xn) * chord,
      (0.02 / 0.16) * (0.8 * xn - xn * xn) * chord,
      xn < 0.4
    );
    let dxLead = max(0.0, -0.35 * chord - rx);
    let dxTrail = max(0.0, rx - 0.65 * chord);
    let dySurf = abs(ry + yc) - yt;
    let foilSdf = select(max(dySurf, max(-0.35 * chord - rx, rx - 0.65 * chord)), length(vec2f(max(dxLead, dxTrail), max(dySurf, 0.0))), (dxLead > 0.0 || dxTrail > 0.0 || dySurf > 0.0));
    if (foilSdf < sdf + 0.01) {
      sdf = min(sdf, foilSdf);
    }
  }
  return vec3f(sdf, n2);
}

fn compositeSolid(base: vec3f, uv: vec2f, crisp: vec3f, aa: f32, isLightBg: bool, isTech: bool) -> vec3f {
  let sdf = crisp.x;
  let mask = 1.0 - smoothstep(-aa * 0.85, aa * 0.85, sdf);
  if (mask <= 0.001) { return base; }

  let n2 = normalize(select(vec2f(0.0, -1.0), crisp.yz, length(crisp.yz) > 1e-4));
  // Smooth 3D beveled normal: flat/gently curved interior (zero center pinch!), sculpted rim bevel.
  let bevelW = max(aa * 14.0, 0.026);
  let rimFrac = 1.0 - smoothstep(0.0, bevelW, -sdf);
  let n3 = normalize(vec3f(n2 * (rimFrac * 0.88), sqrt(max(1.0 - rimFrac * rimFrac * 0.77, 0.12))));

  let sunDir = normalize(vec3f((cfg.sun.xy - uv) * ASPECT, 0.68));
  let vDir = vec3f(0.0, 0.0, 1.0);
  let hVec = normalize(sunDir + vDir);
  let ndl = clamp(dot(n3, sunDir) * 0.68 + 0.32, 0.0, 1.0);
  let ndv = max(dot(n3, vDir), 0.0);
  let ndh = max(dot(n3, hVec), 0.0);
  let fres = pow(1.0 - ndv, 4.0);
  let edgeLine = exp(-abs(sdf) / max(aa * 1.6, 0.0018));

  let shaderKind = (u32(cfg.obstacleExtra.w) >> 7u) & 7u;
  var solidColor = vec3f(0.0);

  if ((u32(cfg.obstacleExtra.w) & 8192u) != 0u && shaderKind == 0u && cfg.obstacle.x > 0.5 && cfg.obstacle.x < 1.5) {
    // In the volumetric smoke the ball is a real sphere of dark satin metal, lit by the lamp and edged by the light from behind.
    let away = (uv - cfg.obstacle.yz) * ASPECT / max(cfg.obstacle.w * 0.5, 0.01);
    let round = normalize(vec3f(away, sqrt(max(1.0 - dot(away, away), 0.0)) + 1e-3));
    let toLamp = (viewUv(cfg.sun.xy) - uv) * ASPECT;
    let lamp = normalize(vec3f(toLamp, 0.22));
    let side = normalize(toLamp + vec2f(1e-4));
    let lit = max(dot(round, lamp), 0.0) / (1.0 + 2.4 * dot(toLamp, toLamp));
    let gloss = pow(max(dot(round, normalize(lamp + vDir)), 0.0), 38.0);
    let edge = pow(1.0 - round.z, 2.6);
    let back = edge * smoothstep(-0.2, 1.0, dot(round.xy, normalize(vec2f(-side.x * 0.8, -0.75))));
    solidColor = vec3f(0.020, 0.022, 0.028) + vec3f(1.0, 0.93, 0.82) * (0.42 * lit + 0.75 * gloss + 0.5 * edge * lit)
      + vec3f(0.42, 0.55, 0.80) * back * 0.55;
  } else if (isTech) {
    let body = vec3f(0.10, 0.115, 0.14) * (0.75 + 0.35 * ndl);
    solidColor = mix(body, vec3f(0.62, 0.70, 0.80), edgeLine * 0.65);
  } else if (shaderKind == 1u) {
    // 1: Chrome / Mirror PBR reflecting synthetic studio HDRI + sun specular
    let rDir = reflect(-vDir, n3);
    let env = sampleStudioEnv(rDir, 0.07);
    let spec = pow(ndh, 64.0) * 1.45;
    let chromeF0 = vec3f(0.92, 0.94, 0.98);
    solidColor = env * mix(chromeF0 * 0.82, vec3f(1.0), fres) + vec3f(1.0, 0.98, 0.95) * spec;
    solidColor = mix(solidColor, vec3f(0.95, 0.98, 1.0), edgeLine * 0.35);
  } else if (shaderKind == 2u) {
    // 2: Refractive Optical Glass bending live fluid behind the obstacle!
    let rOff = n2 * (rimFrac * 0.028 + 0.005);
    let bgR = shade(clamp(uv - rOff * 1.15, vec2f(0.001), vec2f(0.999))).r;
    let bgG = shade(clamp(uv - rOff, vec2f(0.001), vec2f(0.999))).g;
    let bgB = shade(clamp(uv - rOff * 0.85, vec2f(0.001), vec2f(0.999))).b;
    let refracted = vec3f(bgR, bgG, bgB) * vec3f(0.90, 0.96, 1.04) + vec3f(0.025, 0.035, 0.055);
    let rDir = reflect(-vDir, n3);
    let env = sampleStudioEnv(rDir, 0.05);
    let glassFres = 0.06 + 0.94 * fres;
    let spec = pow(ndh, 96.0) * 1.65;
    solidColor = mix(refracted, env, glassFres * 0.75) + vec3f(1.0) * spec + vec3f(0.75, 0.90, 1.0) * (edgeLine * 0.55);
  } else if (shaderKind == 3u) {
    // 3: Neon / Holo Contour (deep obsidian core + glowing palette rim)
    let palRim = spectrum(fract(atan2(n2.y, n2.x) / 6.2831853 + cfg.step.y * 0.08 + cfg.look.z));
    let haloRim = exp(-abs(sdf) / max(aa * 5.5, 0.008));
    let coreCol = vec3f(0.025, 0.03, 0.048) * (0.7 + 0.4 * ndl) + palRim * (haloRim * 0.38);
    solidColor = coreCol + (palRim * 1.55 + vec3f(0.35)) * edgeLine;
  } else if (shaderKind == 4u) {
    // 4: Woven Carbon Fiber + Automotive Clearcoat
    let pCell = uv * ASPECT * 190.0;
    let ix = floor(pCell.x); let iy = floor(pCell.y);
    let fx = fract(pCell.x); let fy = fract(pCell.y);
    let twill = (u32(ix + iy) & 1u) == 0u;
    let weave = select(0.55 + 0.45 * sin(fy * 3.14159265), 0.55 + 0.45 * sin(fx * 3.14159265), twill);
    let carbonBase = mix(vec3f(0.04, 0.044, 0.052), vec3f(0.16, 0.17, 0.19), weave);
    let clearSpec = pow(ndh, 52.0) * 0.95;
    let rDir = reflect(-vDir, n3);
    let env = sampleStudioEnv(rDir, 0.10);
    solidColor = carbonBase * (0.55 + 0.65 * ndl) + env * (0.04 + 0.48 * fres) + vec3f(1.0, 0.98, 0.95) * clearSpec;
    solidColor = mix(solidColor, vec3f(0.65, 0.72, 0.82), edgeLine * 0.35);
  } else if (shaderKind == 5u) {
    // 5: Porous Stone / Organic Sponge (matte pumice micro-cavities)
    let pS = uv * ASPECT * 95.0;
    let cA = sin(pS.x + sin(pS.y * 1.3)) * cos(pS.y - cos(pS.x * 1.1));
    let cB = sin(pS.x * 2.3 - pS.y * 1.7) * cos(pS.y * 2.1 + pS.x * 1.5);
    let pore = smoothstep(-0.35, 0.55, cA * 0.6 + cB * 0.4);
    let stoneA = vec3f(0.14, 0.13, 0.12);
    let stoneB = vec3f(0.36, 0.33, 0.29);
    let nPore = normalize(n3 + vec3f(cA * 0.18, cB * 0.18, 0.0));
    let ndlP = clamp(dot(nPore, sunDir) * 0.72 + 0.28, 0.0, 1.0);
    solidColor = mix(stoneA, stoneB, pore) * (0.55 + 0.65 * ndlP);
    solidColor = mix(solidColor, vec3f(0.62, 0.58, 0.50), edgeLine * 0.32);
  } else if (shaderKind == 6u) {
    // 6: Volcanic Ember Rock (dark basalt crust split by pulsing magma fissures)
    let pV = uv * ASPECT * 28.0;
    let crack = abs(sin(pV.x + 1.4 * sin(pV.y * 1.2)) + cos(pV.y * 1.1 - 1.3 * cos(pV.x * 0.9)));
    let fissure = exp(-crack * 6.5) * (0.72 + 0.28 * sin(cfg.step.y * 2.8 + pV.x * 0.4));
    let basalt = vec3f(0.055, 0.048, 0.052) * (0.62 + 0.55 * ndl) + vec3f(0.28, 0.22, 0.20) * pow(ndh, 24.0) * 0.35;
    let magma = mix(vec3f(0.95, 0.22, 0.03), vec3f(1.0, 0.82, 0.28), smoothstep(0.35, 0.95, fissure));
    solidColor = basalt + magma * (fissure * 1.45 + edgeLine * 0.55);
  } else if (shaderKind == 7u) {
    // 7: Glacial Crystal Ice (frosted facet refraction + cyan rim)
    let pI = uv * ASPECT * 42.0;
    let facet = vec2f(sin(pI.x * 1.3 + pI.y * 0.7), cos(pI.y * 1.4 - pI.x * 0.8));
    let rOff = (n2 * (rimFrac * 0.022 + 0.004)) + facet * 0.0028;
    let bg = shade(clamp(uv - rOff, vec2f(0.001), vec2f(0.999))) * vec3f(0.84, 0.96, 1.08);
    let nIce = normalize(n3 + vec3f(facet * 0.14, 0.0));
    let rDir = reflect(-vDir, nIce);
    let env = sampleStudioEnv(rDir, 0.16) * vec3f(0.78, 0.92, 1.0);
    let spec = pow(max(dot(nIce, hVec), 0.0), 72.0) * 1.35;
    solidColor = mix(bg + vec3f(0.08, 0.16, 0.22), env, 0.18 + 0.68 * fres) + vec3f(0.88, 0.97, 1.0) * (spec + edgeLine * 0.65);
  } else {
    // 0: Crisp Studio Graphite (default, zero center pinch!)
    let baseTone = select(vec3f(0.085, 0.095, 0.118), vec3f(0.14, 0.145, 0.16), isLightBg);
    let spec = pow(ndh, 32.0) * select(0.34, 0.18, isLightBg);
    let bevelShade = baseTone * (0.68 + 0.55 * ndl) + vec3f(0.85, 0.90, 0.98) * (spec + fres * 0.24);
    let edgeCol = select(mix(vec3f(0.38, 0.44, 0.56), vec3f(0.92, 0.95, 1.0), ndl), vec3f(0.32, 0.33, 0.36), isLightBg);
    solidColor = mix(bevelShade, edgeCol, edgeLine * 0.52);
  }

  return mix(base, solidColor, mask);
}
fn sampleVolHeight(q: vec2f) -> f32 {
  let cq = clamp(q, vec2f(0.001), vec2f(0.999));
  if (shownMode() == 15) {
    return clamp(textureSampleLevel(extraTex, linearSampler, cq, 0).x * 0.85, 0.0, 1.0);
  }
  if (shownMode() == 16) {
    let cb = textureSampleLevel(aux, linearSampler, cq, 0);
    return clamp((cb.g * 0.7 + cb.b * 0.55) * 0.75, 0.0, 1.0);
  }
  let d = textureSampleLevel(dye, linearSampler, cq, 0).x;
  return clamp(log2(1.0 + max(d, 0.0) * 1.45) * 0.52, 0.0, 1.0);
}
// Velocity gradient (du/dx, du/dy, dv/dx, dv/dy) by centred differences, x in aspect units.
fn velocityGradient(uv:vec2f)->vec4f{
  let e=1.5/vec2f(textureDimensions(vel));
  let dx=(faceVelocity(uv+vec2f(e.x,0))-faceVelocity(uv-vec2f(e.x,0)))/(2.0*e.x*1.6);
  let dy=(faceVelocity(uv+vec2f(0,e.y))-faceVelocity(uv-vec2f(0,e.y)))/(2.0*e.y);
  return vec4f(dx.x,dy.x,dx.y,dy.y);
}
// Discrete divergence of one cell, as the projection sees it (mode 7 uses the same stencil).
fn cellDivergence(p:vec2i)->f32{
  let dims=vec2i(textureDimensions(vel));
  if(isSolidCell(p)){return 0.0;}
  let tunnel=cfg.tunnel.x>0.5;
  let v=cell(vel,p).xy;
  let uR=select(v.x,0.0,(p.x+1==dims.x && !tunnel) || (p.x+1<dims.x && isSolidCell(p+vec2i(1,0))));
  let uL=select(select(cell(vel,p-vec2i(1,0)).x,0.0,isSolidCell(p-vec2i(1,0))),select(0.0,cfg.tunnel.y,tunnel),p.x==0);
  let vB=select(v.y,0.0,p.y+1==dims.y || isSolidCell(p+vec2i(0,1)));
  let vT=select(cell(vel,p-vec2i(0,1)).y,0.0,p.y==0 || isSolidCell(p-vec2i(0,1)));
  return (uR-uL)+(vB-vT);
}
// Readings of the picture in each pixel. These views draw lines and reflections thinner than one: a single reading
// broke them into dots. The others gain nothing from it (each measured against thirty six readings).
fn readings()->i32{
  if(shownMode()==12 || shownMode()==15 || (shownMode()==11 && cfg.arrangement.z>0)){return 4;}
  if(shownMode()==1){return 2;}
  return 1;
}
// The picture at one point; "deep" is the same point once the 2.5D volume has shifted it.
fn viewAt(uv:vec2f,deep:vec2f)->vec3f{
  if(shownMode()==12){return schlierenShade(uv);}
  if(shownMode()==13){return licShade(uv);}
  if(shownMode()==14){
    if(cfg.material.x<3.5){return causticsShade(deep);}
    return vec3f(0); // glass.js, frost.js or jellies.js draws the picture
  }
  if(shownMode()==15){return ferroShade(deep);}
  if(shownMode()==16){return combustShade(deep);}
  if(shownMode()>=10){return colourShade(deep);}
  if(shownMode()==1){
    let fringe=vec2f(1.15/f32(textureDimensions(dye).x),0);
    return vec3f(shade(deep+fringe).r,shade(deep).g,shade(deep-fringe).b);
  }
  return shade(deep);
}
@fragment fn display(in:Vertex)->@location(0) vec4f{
  let uv=viewUv(in.uv);
  cellPixels=1.0/max(fwidth(uv.y)*f32(textureDimensions(dye).y),1e-4);
  let solidSample = sampleSolid(uv);
  let crispSolid = select(vec3f(1.0, 0.0, -1.0), evalCrispSolid(uv, solidSample), cfg.obstacleExtra.y > 0.5);
  let aa = max(fwidth(crispSolid.x), 0.0012);
  if(shownMode()>=7 && shownMode()<=9){
    let dims=vec2i(textureDimensions(vel));
    let p=clamp(vec2i(uv*vec2f(dims)),vec2i(0),dims-1);
    var value=cell(pressure,p).x*.045;
    if(shownMode()==7){
      if (isSolidCell(p)) {
        value = 0.0;
      } else {
        let tunnel = cfg.tunnel.x > 0.5;
        let v=cell(vel,p).xy;
        let uR = select(v.x, 0.0, (p.x+1 == dims.x && !tunnel) || (p.x+1 < dims.x && isSolidCell(p+vec2i(1,0))));
        let uL = select(select(cell(vel,p-vec2i(1,0)).x, 0.0, isSolidCell(p-vec2i(1,0))), select(0.0, cfg.tunnel.y, tunnel), p.x==0);
        let vB = select(v.y, 0.0, p.y+1 == dims.y || isSolidCell(p+vec2i(0,1)));
        let vT = select(cell(vel,p-vec2i(0,1)).y, 0.0, p.y==0 || isSolidCell(p-vec2i(0,1)));
        value = (uR - uL) + (vB - vT);
      }
    }
    if(shownMode()==9){
      let size=vec2f(textureDimensions(dye));
      value=cell(dye,vec2i(uv*size)).x;
      let f=abs(fract(uv*size)-.5);
      let grid=smoothstep(.467,.5,max(f.x,f.y));
      let dyeColor=select(vec3f(.06,.22,.33),vec3f(.94,.18,.13),value<0);
      return vec4f(mix(mix(vec3f(.96,.945,.91),dyeColor,1.0-exp(-8.0*abs(value))),vec3f(.7,.69,.66),grid*.55),1);
    }
    let signedColor=select(vec3f(.15,.62,.97),vec3f(1,.34,.15),value>0);
    var techCol = mix(vec3f(.032,.039,.056),signedColor,1.0-exp(-abs(value)));
    if (cfg.obstacleExtra.y > 0.5) {
      techCol = compositeSolid(techCol, uv, crispSolid, aa, false, true);
    }
    return vec4f(techCol,1);
  }
  // Optional Volume 2.5D: 8-step Parallax Occlusion Mapping (POM) + soft cast shadow on fluid relief!
  var sUv = uv;
  var volShadow = 1.0;
  var volRim = 0.0;
  let volActive = fixedMode < 0 && cfg.vol25d.x > 0.5 && shownMode() != 12 && shownMode() != 13 && shownMode() != 3 && shownMode() != 10;
  if (volActive) {
    let dScale = clamp(cfg.vol25d.y, 0.2, 2.4);
    let edgeFade = smoothstep(0.0, 0.06, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
    let viewTilt = vec2f(sin(cfg.vol25d.z), sin(cfg.vol25d.w)) + (uv - 0.5) * 0.44;
    let raySpan = (viewTilt / ASPECT) * (0.040 * dScale * edgeFade);
    var layerZ = 1.0;
    let stepZ = 1.0 / 8.0;
    var curUv = clamp(uv - raySpan * 0.45, vec2f(0.001), vec2f(0.999));
    let deltaUv = raySpan * stepZ;
    var prevH = 0.0;
    var prevZ = 1.0;
    var curH = sampleVolHeight(curUv);
    for (var s = 0; s < 8; s++) {
      if (layerZ <= curH) { break; }
      prevH = curH;
      prevZ = layerZ;
      curUv = clamp(curUv + deltaUv, vec2f(0.001), vec2f(0.999));
      layerZ -= stepZ;
      curH = sampleVolHeight(curUv);
    }
    let afterD = curH - layerZ;
    let beforeD = prevH - prevZ;
    let wInterp = clamp(afterD / max(afterD - beforeD, 1e-4), 0.0, 1.0);
    sUv = clamp(curUv - deltaUv * wInterp, vec2f(0.001), vec2f(0.999));

    let baseH = sampleVolHeight(sUv);
    let sunUv2 = viewUv(cfg.sun.xy);
    let toSun = normalize((sunUv2 - sUv) * ASPECT + vec2f(1e-4, 0.0));
    let shStep = (toSun / ASPECT) * (0.038 * dScale);
    var shOcc = 0.0;
    for (var k = 1; k <= 6; k++) {
      let fk = f32(k) / 6.0;
      let hS = sampleVolHeight(sUv + shStep * fk);
      shOcc = max(shOcc, (hS - (baseH + fk * 0.44)) * (1.1 - 0.5 * fk));
    }
    volShadow = clamp(1.0 - shOcc * 1.95, 0.34, 1.0);
    let hDx = sampleVolHeight(sUv + vec2f(0.003, 0.0)) - sampleVolHeight(sUv - vec2f(0.003, 0.0));
    let hDy = sampleVolHeight(sUv + vec2f(0.0, 0.003)) - sampleVolHeight(sUv - vec2f(0.0, 0.003));
    let nVol = normalize(vec3f(-hDx * 4.5 * dScale, -hDy * 4.5 * dScale, 1.0));
    let lVol = normalize(vec3f(toSun, 0.62));
    volRim = pow(1.0 - max(nVol.z, 0.0), 2.2) * max(dot(nVol, lVol), 0.0) * baseH * volShadow * 0.55;
  }

  var c=vec3f(0);
  let reads=readings();
  let across=dpdx(uv);let down=dpdy(uv);
  for(var k=0;k<reads;k++){
    var at=vec2f(0);
    if(reads==2){at=vec2f(.25)*(2.0*f32(k)-1.0);}
    if(reads==4){at=array<vec2f,4>(vec2f(-.125,-.375),vec2f(.375,-.125),vec2f(.125,.375),vec2f(-.375,.125))[k];}
    let shift=at.x*across+at.y*down;
    c+=viewAt(uv+shift,sUv+shift)/f32(reads);
  }
  if (volActive) {
    c = c * mix(0.45, 1.08, volShadow) + vec3f(0.95, 0.97, 1.0) * volRim;
  }
  // Analysis overlays, one bit each: 1 arrows, 2 wall behaviour, 4 rotation, 8 heat,
  // 16 pressure, 32 streamlines, 64 closed eddies, 128 solver error.
  let overlay=select(u32(cfg.options.x+.5),0u,fixedMode>=0);
  if((overlay&16u)!=0u){
    // Pressure relative to its surroundings (a ring of eight samples), so a
    // background gradient such as the tunnel's inlet-to-outlet drop is removed:
    // red where it pushes, blue where it pulls, with isobars.
    var around=0.0;
    for(var k=0;k<8;k++){
      let a=f32(k)*.785398;
      around+=textureSampleLevel(pressure,linearSampler,clamp(uv+vec2f(cos(a)/1.6,sin(a))*.14,vec2f(0),vec2f(1)),0).x;
    }
    let pr=(textureSampleLevel(pressure,linearSampler,uv,0).x-around/8.0)*.06;
    let amount=1.0-exp(-abs(pr)*1.2);
    let pTint=select(vec3f(.2,.55,1.0),vec3f(1.0,.35,.15),pr>0.0);
    let isobar=smoothstep(.42,.49,abs(fract(pr*2.0)-.5))*smoothstep(.05,.3,abs(pr));
    c=mix(c,mix(pTint,vec3f(1),.25*isobar),.5*amount+.35*isobar);
  }
  if((overlay&32u)!=0u){
    // Streamlines: sparse noise smeared along the flow (line integral convolution).
    var acc=0.0;var wsum=0.0;
    for(var side=-1.0;side<=1.0;side+=2.0){
      var q=uv;
      for(var k=0;k<18;k++){
        let v=faceVelocity(q);
        let sp=length(v);
        if(sp<1e-3){break;}
        q+=side*(v/sp)*vec2f(1.0/1.6,1.0)*.0035;
        let cellId=floor(q*vec2f(400.0,250.0));
        let n=fract(sin(dot(cellId,vec2f(12.9898,78.233)))*43758.5453);
        let wgt=1.0-f32(k)/18.0;
        acc+=step(.985,n)*wgt;wsum+=wgt;
      }
    }
    let flowSpeed=length(faceVelocity(uv));
    let filament=clamp(acc/max(wsum,1e-3)*14.0,0.0,1.0)*smoothstep(.5,8.0,flowSpeed);
    c=mix(c*(1.0-.25*filament),vec3f(.95,.98,1.0),.6*filament);
  }
  if((overlay&64u)!=0u){
    // Closed eddies (Okubo-Weiss): where rotation beats strain, fluid loops back on itself.
    let g=velocityGradient(uv);
    let wz=g.z-g.y;let sn=g.x-g.w;let ss=g.z+g.y;
    let ow=sn*sn+ss*ss-wz*wz;
    let eddy=smoothstep(400.0,2500.0,-ow);
    let hatch=smoothstep(.55,.75,fract((uv.x*1.6+uv.y)*90.0));
    c=mix(c,vec3f(.78,.45,1.0),eddy*(.18+.55*hatch));
  }
  if((overlay&128u)!=0u){
    // Solver error: what the pressure projection left of the divergence.
    let dims=vec2i(textureDimensions(vel));
    let div=cellDivergence(clamp(vec2i(uv*vec2f(dims)),vec2i(0),dims-1));
    let err=1.0-exp(-max(abs(div)-.04,0.0)*10.0);
    c=mix(c,vec3f(1.0,.2,.85),.8*err);
  }
  if((overlay&8u)!=0u){
    // Isotherms: a warm wash plus lines of equal temperature.
    let h=textureSampleLevel(dye,linearSampler,uv,0).w;
    let warm=smoothstep(.04,2.5,h);
    let heatTint=mix(vec3f(.25,.45,1.0),vec3f(1.0,.38,.08),warm);
    let iso=smoothstep(.40,.48,abs(fract(h*2.5)-.5))*smoothstep(.02,.2,h);
    c=mix(c,mix(heatTint*1.15,vec3f(1),.3*iso),.22*smoothstep(.02,.3,h)+.6*iso);
  }
  if((overlay&4u)!=0u){
    // Signed vorticity from centred differences of the face velocities.
    let e=1.5/vec2f(textureDimensions(vel));
    let dvy=faceVelocity(uv+vec2f(e.x,0)).y-faceVelocity(uv-vec2f(e.x,0)).y;
    let dvx=faceVelocity(uv+vec2f(0,e.y)).x-faceVelocity(uv-vec2f(0,e.y)).x;
    let w=dvy/(2.0*e.x*1.6)-dvx/(2.0*e.y);
    let amount=1.0-exp(-max(abs(w)-25.0,0.0)*.012);
    let spinTint=select(vec3f(.2,.5,1.0),vec3f(1.0,.25,.2),w>0.0);
    c=mix(c,spinTint,.62*amount);
  }
  if((overlay&2u)!=0u && cfg.obstacleExtra.y>0.5){
    let sW=sampleSolid(uv);
    let d=sW.g;
    let phys=(u32(cfg.obstacleExtra.w)>>10u)&7u;
    let reach=select(.026,.045,phys==3u);
    if(d>0.0 && d<reach && length(sW.ba)>1e-4){
      let n=normalize(sW.ba);let t=vec2f(-n.y,n.x);
      let band=1.0-smoothstep(reach*.35,reach,d);
      let v=faceVelocity(uv);
      let vt=dot(v,t);let rub=smoothstep(.2,4.0,abs(vt));
      let along=dot(uv*vec2f(1.6,1.0),t)*240.0;
      let time=cfg.step.y;
      var wallTint=vec3f(0);var wallMix=0.0;
      if(phys==1u){
        // Slippery: bright streaks sliding with the flow.
        let streak=smoothstep(.75,1.0,fract(along*.22-time*1.6*sign(vt)));
        wallTint=vec3f(.44,.89,1.0);wallMix=band*(.25+.75*streak)*(.35+.65*rub);
      }else if(phys==2u){
        // Porous: a spongy dot field that drinks the ink.
        let cell=fract(uv*vec2f(176.0,110.0))-.5;
        let dots=1.0-smoothstep(.16,.26,length(cell));
        wallTint=vec3f(.89,.69,.29);wallMix=band*(.3+.6*dots);
      }else if(phys==3u){
        // Heated: flickering plumes that climb away from the wall.
        let flame=.5+.5*sin(d*260.0-time*7.0+sin(along*.35)*2.0);
        wallTint=mix(vec3f(1.0,.55,.1),vec3f(1.0,.18,.08),flame);wallMix=band*(.35+.55*flame);
      }else if(phys==4u){
        // Elastic: ripples that pulse harder where the flow hits the wall.
        let hit=smoothstep(.2,3.0,max(-dot(v,n),0.0));
        let ripple=.5+.5*cos(d*520.0-time*9.0);
        wallTint=vec3f(.49,1.0,.6);wallMix=band*ripple*(.3+.7*hit);
      }else{
        // Solid (no-slip): comb teeth whose glow goes from cool to hot with the shear.
        let tooth=smoothstep(.55,.7,fract(along*.5))*(1.0-smoothstep(reach*.5,reach*.8,d));
        wallTint=mix(vec3f(.78,.8,.84),vec3f(1.0,.54,.24),rub);wallMix=band*(.18+.55*rub)+tooth*(.25+.5*rub);
      }
      c=mix(c,wallTint,clamp(wallMix,0.0,.9));
    }
  }
  if((overlay&1u)!=0u){
    let grid=vec2f(32,20);let local=fract(uv*grid)-.5;
    let v=faceVelocity((floor(uv*grid)+.5)/grid);
    let direction=v/max(length(v),.001);let along=dot(local,direction);
    let side=abs(dot(local,vec2f(-direction.y,direction.x)));
    let shaft=1.0-smoothstep(.02,.045,length(local-direction*clamp(along,-.28,.22)));
    let head=select(0.0,1.0,along>.04 && along<.29 && side<(.29-along)*.56);
    let border=smoothstep(.475,.50,max(abs(local.x),abs(local.y)));
    c=mix(c,vec3f(.16,.56,.67),.19*border);
    c=mix(c,vec3f(.08,.54,.67),max(shaft,head)*smoothstep(.0,3.0,length(v)));
  }

  c=mix(vec3f(luminance(c)),c,cfg.grading.x)*cfg.grading.y;
  var mapped=max(c,vec3f(0));
  if (cfg.obstacleExtra.y > 0.5) {
    mapped = compositeSolid(mapped, uv, crispSolid, aa, shownMode() == 3 || shownMode() == 10 || shownMode() == 12, false);
  }
  let solidCover = select(0.0, 1.0 - smoothstep(-aa, aa, crispSolid.x), cfg.obstacleExtra.y > 0.5);
  var inkCover=smoothstep(.0,.13,textureSampleLevel(dye,linearSampler,uv,0).x);
  if(shownMode()==11){inkCover=max(inkCover,min(1.0,colourAt(uv).a*4.0));}
  if(shownMode()==16){
    let cCov=textureSampleLevel(aux,linearSampler,clamp(uv,vec2f(0.0),vec2f(1.0)),0);
    inkCover=max(inkCover,clamp(cCov.g*0.85+cCov.b*1.45,0.0,1.0));
  }
  if(shownMode()==13 || shownMode()==14 || shownMode()==15){inkCover=1.0;}
  let coverage=max(inkCover, solidCover);
  if(cfg.background.w>0){return vec4f(mapped*coverage,coverage);}
  return vec4f(mapped,1);
}


// Optical passes work in screen space on the composed HDR fluid and tracers.
fn peak(c:vec3f)->f32 {return max(c.r,max(c.g,c.b));}
fn filtered4(t:texture_2d<f32>,uv:vec2f,offset:vec2f)->vec4f {
  let diagon=vec2f(offset.x,-offset.y);
  return .25*(textureSampleLevel(t,linearSampler,uv+offset,0)+textureSampleLevel(t,linearSampler,uv-offset,0)
             +textureSampleLevel(t,linearSampler,uv+diagon,0)+textureSampleLevel(t,linearSampler,uv-diagon,0));
}
@compute @workgroup_size(8,8) fn prefilterBloom(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dims);
  let c=filtered4(dye,uv,.25/vec2f(dims)).rgb;
  let brightness=peak(c);
  let threshold=cfg.options.z;
  let knee=max(.0001,threshold*cfg.bloomParams.x);
  let soft=clamp(brightness-threshold+knee,0.0,2.0*knee);
  let contribution=max(brightness-threshold,soft*soft/(4.0*knee));
  textureStore(result,id.xy,vec4f(c*contribution/max(brightness,.0001),1));
}
@compute @workgroup_size(8,8) fn reduceBloom(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dims);
  textureStore(result,id.xy,filtered4(dye,uv,.33/vec2f(dims)));
}
@compute @workgroup_size(8,8) fn expandBloom(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dims);
  let radius=cfg.bloomParams.y;
  let wide=filtered4(aux,uv,(.65+radius)/vec2f(textureDimensions(aux))).rgb;
  let fine=textureSampleLevel(dye,linearSampler,uv,0).rgb;
  textureStore(result,id.xy,vec4f(mix(fine,wide,.42+.53*radius),1));
}
@compute @workgroup_size(8,8) fn lightMask(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dims);
  let simUv=viewUv(uv);
  if (cfg.obstacleExtra.y > 0.5 && sampleSolid(simUv).g <= 0.0) {
    textureStore(result, id.xy, vec4f(0.0, 0.0, 0.0, 0.0));
    return;
  }
  let density=textureSampleLevel(dye,linearSampler,simUv,0).x;
  let lit=filtered4(aux,uv,.25/vec2f(dims)).rgb;
  let transmission=exp(-cfg.sun.z*(1.9*density+.45*peak(lit)));
  textureStore(result,id.xy,vec4f(lit,transmission));
}
@compute @workgroup_size(8,8) fn scatterRays(@builtin(global_invocation_id) id:vec3u){
  let dims=textureDimensions(result);
  if(any(id.xy>=dims)){return;}
  let uv=(vec2f(id.xy)+.5)/vec2f(dims);
  let step=(cfg.sun.xy-uv)*cfg.bloomParams.z/cfg.sun.w;
  var emission=vec3f(0);
  var visibility=0.0;
  var total=0.0;
  var weight=1.0;
  var throughput=1.0;
  let falloff=exp(-cfg.bloomParams.w/cfg.sun.w);
  let absorption=6.0*cfg.bloomParams.z/cfg.sun.w;
  // Fixed spatial jitter breaks radial bands without shimmering when paused.
  let jitter=fract(52.9829189*fract(dot(vec2f(id.xy),vec2f(.06711056,.00583715))));
  for(var i=0u;i<u32(cfg.sun.w);i++){
    let mask=textureSampleLevel(aux,linearSampler,uv+(f32(i)+jitter)*step,0);
    // Dense intervening pigment attenuates contributions farther along this ray.
    emission+=weight*throughput*mask.rgb;
    visibility+=weight*throughput;
    throughput*=exp(-absorption*(1.0-mask.a));
    total+=weight;weight*=falloff;
  }
  let local=textureSampleLevel(aux,linearSampler,uv,0);
  // Scattered light is clearest in gaps between the directly lit filaments.
  let scattering=mix(.40,2.25,exp(-2.2*peak(local.rgb)));
  textureStore(result,id.xy,vec4f(emission*(scattering/total),visibility/total));
}
// AgX base contrast curve (Wrensch's polynomial fit of the Blender sigmoid).
fn agxContrast(x:vec3f)->vec3f{
  let x2=x*x;let x4=x2*x2;
  return 15.5*x4*x2-40.14*x4*x+31.96*x4-6.868*x2*x+.4298*x2+.1191*x-.00232;
}
fn agx(linear:vec3f)->vec3f{
  let inset=mat3x3f(vec3f(.842479062253094,.0423282422610123,.0423756549057051),
                    vec3f(.0784335999999992,.878468636469772,.0784336),
                    vec3f(.0792237451477643,.0791661274605434,.879142973793104));
  let outset=mat3x3f(vec3f(1.19687900512017,-.0528968517574562,-.0529716355144438),
                     vec3f(-.0980208811401368,1.15190312990417,-.0980434501171241),
                     vec3f(-.0990297440797205,-.0989611768448433,1.15107367264116));
  let minEv=-12.47393;let maxEv=4.026069;
  var c=clamp(log2(max(inset*linear,vec3f(1e-10))),vec3f(minEv),vec3f(maxEv));
  c=agxContrast((c-minEv)/(maxEv-minEv));
  // "Punchy" look: firmer toe and richer colour than the neutral base.
  let luma=dot(c,vec3f(.2126,.7152,.0722));
  c=pow(max(c,vec3f(0)),vec3f(1.35));
  c=luma+1.4*(c-luma);
  // Back to linear through the outset, then to display encoding.
  return pow(clamp(outset*pow(max(c,vec3f(0)),vec3f(2.2)),vec3f(0),vec3f(1)),vec3f(1.0/2.2));
}
@fragment fn finishFrame(in:Vertex)->@location(0) vec4f{
  let uv=in.uv;
  let scene=textureSampleLevel(dye,linearSampler,uv,0);
  var c=scene.rgb;
  if(cfg.render.y>0){
    // Strong vortices split the light like a thick lens.
    let simUv=clamp(viewUv(uv),vec2f(0),vec2f(1));
    let spin=abs(textureSampleLevel(pressure,linearSampler,simUv,0).x);
    let radial=uv-.5;
    let shift=normalize(radial+vec2f(1e-4))*cfg.render.y*.0065*smoothstep(1.5,24.0,spin);
    c.r=textureSampleLevel(dye,linearSampler,uv+shift,0).r;
    c.b=textureSampleLevel(dye,linearSampler,uv-shift,0).b;
  }
  var light=vec3f(0);
  if(cfg.optics.z>0){
    let shafts=filtered4(vel,uv,.6/vec2f(textureDimensions(vel)));
    c*=1.0-.28*min(1.0,cfg.optics.z)*(1.0-shafts.a);
    light+=cfg.optics.z*1.65*shafts.rgb;
  }
  if(cfg.grading.z>0){light+=cfg.grading.z*1.45*textureSampleLevel(aux,linearSampler,uv,0).rgb;}
  let isSchlierenMono=cfg.flags.y==12 && ((u32(cfg.obstacleExtra.w) & 8u) != 0u);
  let paperLike=cfg.flags.y==3 || cfg.flags.y==10 || (cfg.flags.y>=7 && cfg.flags.y<=9) || isSchlierenMono
    || (cfg.flags.y==5 && cfg.material.x==3); // ink drop in a lit glass of water
  if(cfg.render.x>0.5 && !paperLike){
    // Filmic path: work in linear light and let AgX roll the highlights off.
    var lin=pow(max(c,vec3f(0)),vec3f(2.2))*1.6+light*.4;
    if(cfg.background.w<=0){lin+=pow(cfg.background.rgb,vec3f(2.2))*(1.0-min(peak(c),1.0));}
    var mapped=agx(lin);
    if(cfg.render.z>1){mapped*=1.0+(cfg.render.z-1.0)*smoothstep(.55,1.0,peak(mapped))*smoothstep(.9,3.0,peak(lin));}
    if(cfg.background.w>0){return vec4f(mapped,max(scene.a,min(peak(mapped),1.0)));}
    return vec4f(mapped,1);
  }
  // Keep the hue of bright filaments as the added light approaches white.
  if(cfg.flags.y==1){c=1.0-exp(-1.6*c);}
  let over=max(c-vec3f(1),vec3f(0));
  c=clamp(c,vec3f(0),vec3f(1));
  c+=(1.0-c)*(1.0-exp(-light));
  // HDR displays keep what the SDR curve clips: highlights and light shafts.
  if(cfg.render.z>1){c+=(cfg.render.z-1.0)*(.35*over+.25*light*smoothstep(.6,1.0,peak(c)));}
  if(cfg.background.w>0){return vec4f(c,max(scene.a,min(peak(c),1.0)));}
  if(paperLike){return vec4f(c,1);}
  return vec4f(c+(1.0-min(c,vec3f(1)))*cfg.background.rgb,1);
}
