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
  contacts:array<vec4f,8>, // 4 additional stroke segments and their impulses
  options:vec4f, // vectors, dye transport, bloom threshold, palette cycling
  diffusionLab:vec4f, // coefficient per step, implicit scheme, film strength, film thickness
  bands:vec4f, // RGB phase offsets and velocity self-advection
  bloomParams:vec4f, // soft knee, scatter radius, ray reach, ray decay
  sun:vec4f, // light origin in viewport coordinates, occlusion, sample count
  tunnel:vec4f, // tunnel (0/1), inflow (ref-cells/s), kinematic viscosity, vel advection scheme (0/1/2)
  obstacle:vec4f, // obstacle type (0..3), cx, cy, size (fraction of height)
  obstacleExtra:vec4f, // angleRad, solidActive (0/1), smokeRake (0/1), reserved
}
@group(0) @binding(0) var<uniform> cfg: Settings;
@group(0) @binding(1) var vel: texture_2d<f32>;
@group(0) @binding(2) var dye: texture_2d<f32>;
@group(0) @binding(3) var aux: texture_2d<f32>;
@group(0) @binding(4) var pressure: texture_2d<f32>;
@group(0) @binding(5) var result: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var linearSampler: sampler;
@group(0) @binding(7) var solid: texture_2d<f32>;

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
fn tunnelSmoke(y: f32) -> vec3f {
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
  if (cfg.tunnel.x > 0.5) {
    // Seed laminar filaments reaching partway toward the obstacle for immediate feedback.
    let reach = smoothstep(0.24, 0.04, uv.x);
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
  var q=(uv-0.5)*vec2f(1.6,1);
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
fn vortex(d:vec2f, strength:f32, width:f32)->vec2f {
  return strength*vec2f(-d.y,d.x)*exp(-dot(d,d)/width);
}
// Broad currents keep coherent structures alive underneath the smaller eddies.
fn current(q:vec2f,t:f32)->vec2f{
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
  if(cfg.flags.w>0){
    let local=brushCoordinates(uv,cfg.look.xy,cfg.brush.xy);
    let impulse=exp(-dot(local,local)*0.84);
    let tangent=vec2f(-local.y,local.x);
    v+=cfg.dynamics.z*dt*impulse*(6.4*cfg.brush.zw+180.0*tangent);
  }
  for(var i=0u;i<4u;i++){
    let stroke=cfg.contacts[2u*i];let motion=cfg.contacts[2u*i+1u];
    if(motion.z==0){break;}
    let q=brushCoordinates(uv,stroke.xy,stroke.zw);
    v+=dt*cfg.dynamics.z*exp(-dot(q,q)*.84)*(6.4*motion.xy+180.0*vec2f(-q.y,q.x));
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
      // No-slip ghost u_ghost = -u_c right at solid wall
      diagU += 2.0 * alpha;
    } else {
      sumU += cell(aux, p + vec2i(0, -1)).x;
      diagU += alpha;
    }
    // Bottom neighbor u(x+1/2, y+1)
    if (p.y + 1 == dims.y) {
      if (!tunnel) { diagU += 2.0 * alpha; }
    } else if (isSolidCell(p + vec2i(0, 1)) || (p.x + 1 < dims.x && isSolidCell(p + vec2i(1, 1)))) {
      diagU += 2.0 * alpha;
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
      diagV += 2.0 * alpha;
    } else {
      sumV += cell(aux, p + vec2i(-1, 0)).y;
      diagV += alpha;
    }
    // Right neighbor v(x+1, y+1/2)
    if (p.x + 1 == dims.x) {
      if (!tunnel) { diagV += 2.0 * alpha; } // Neumann dv/dx = 0 at open outlet
    } else if (isSolidCell(p + vec2i(1, 0)) || isSolidCell(p + vec2i(1, 1))) {
      diagV += 2.0 * alpha;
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
    if (p.x <= 0.0) { return vec4f(tunnelSmoke(p.y) * cfg.obstacleExtra.z, 0.0); }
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
  if(cfg.flags.w>0){
    let local=brushCoordinates(uv,cfg.look.xy,cfg.brush.xy);let r=length(local);
    let amount=cfg.dynamics.w*dt*(8.0+0.055*length(cfg.brush.zw))*exp(-1.28*r*r);
    heat+=amount;
    c+=pigment(amount,0.5+0.5*cos(0.9*cfg.step.y),0.5+0.5*cos(15.0*r));
  }
  for(var i=0u;i<4u;i++){
    let stroke=cfg.contacts[2u*i];let motion=cfg.contacts[2u*i+1u];
    if(motion.z==0){break;}
    let q=brushCoordinates(uv,stroke.xy,stroke.zw);
    let dose=dt*cfg.dynamics.w*(8.0+.055*length(motion.xy))*exp(-1.28*dot(q,q));
    heat+=dose;c+=pigment(dose,.5+.5*cos(cfg.step.y+f32(i)*2.1),.5+.5*cos(15.0*length(q)));
  }
  textureStore(result,id.xy,vec4f(c*min(1.0,8.0/max(c.x,0.0001)),min(heat,8.0)));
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

struct Vertex { @builtin(position) pos:vec4f, @location(0) uv:vec2f }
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
fn shade(uv:vec2f)->vec3f {
  if(cfg.flags.y==2){
    let v=faceVelocity(uv);let angle=atan2(v.y,v.x)/6.28318;
    return spectrum(angle+.46+cfg.look.z)*smoothstep(0.0,60.0,length(v));
  }
  let ink=textureSampleLevel(dye,linearSampler,uv,0).rgb;
  let depth=ink.x;
  let tracers=ink.yz/max(depth,.003);
  let h=1.0/vec2f(textureDimensions(dye));
  let gx=textureSampleLevel(dye,linearSampler,uv+vec2f(h.x,0),0).x-textureSampleLevel(dye,linearSampler,uv-vec2f(h.x,0),0).x;
  let gy=textureSampleLevel(dye,linearSampler,uv+vec2f(0,h.y),0).x-textureSampleLevel(dye,linearSampler,uv-vec2f(0,h.y),0).x;
  // Keep the apparent relief and neon edge widths comparable across ink grids.
  let grad=vec2f(gx,gy)*vec2f(textureDimensions(dye))/vec2f(1280,800);
  let phase=0.10+cfg.step.y*cfg.options.w*.1+cfg.look.z+0.76*log2(1.0+depth)+0.34*tracers.x+0.12*tracers.y;
  let tint=spectrum(phase);
  let coverage=smoothstep(.008,.20,depth);
  if(cfg.flags.y==3){return mix(vec3f(.975,.959,.919),vec3f(.055,.058,.068),1.0-exp(-2.6*depth));}
  if(cfg.flags.y==4){
    let gas=1.0-exp(-1.85*depth);
    return gas*(.15+.95*sqrt(max(tint,vec3f(0))))*(.76+.24*tracers.y);
  }
  if(cfg.flags.y==6){
    let band=.5+.5*cos(6.283185*(phase+cfg.bands.xyz));
    return coverage*band*band*(.68+.46*depth);
  }
  let normal=normalize(vec3f(-grad*7.0,1));
  let relief=0.74+0.31*dot(normal,vec3f(-.48,-.64,.6));
  if(cfg.flags.y==5){
    let n=normalize(vec3f(-grad*18.0,1));
    let reflection=reflect(vec3f(0,0,-1),n);
    let glint=pow(max(0.0,dot(reflection,normalize(vec3f(-.55,-.4,.9)))),14.0);
    let rim=pow(1.0-n.z,1.8);
    // Three wavelength samples of thin-film interference at a water/air interface.
    let cosFilm=sqrt(1.0-(1.0-n.z*n.z)/(1.33*1.33));
    let path=2.0*1.33*cfg.diffusionLab.w*(.62+.38*min(depth,2.4))*cosFilm;
    let interference=.5-.5*cos(6.283185*path/vec3f(650,530,460));
    let surface=mix(.78*tint,(.23+.98*interference)*(.52+.48*tint),cfg.diffusionLab.z);
    return coverage*(surface+cfg.optics.w*(glint*vec3f(.95,.91,.85)+rim*spectrum(phase+.19)));
  }
  if(cfg.flags.y==1){
    let edge=1.0-exp(-12.0*length(grad));
    let contour=pow(.5+.5*cos(phase*6.28318*3.0),10.0);
    var lineColor=mix(vec3f(.99,.026,.29),vec3f(.12,.27,1.0),.5+.5*sin(phase*11.0));
    if(cfg.grading.w>0){lineColor=tint;}
    let core=.70*pow(edge,4.0)+.48*contour*edge;
    return coverage*(lineColor*(.085+1.55*edge)+core*vec3f(.94,.63,.94));
  }
  return coverage*(tint*mix(1.0,relief,cfg.optics.w)+cfg.optics.w*.075*pow(max(0.0,dot(normal,normalize(vec3f(-.48,-.64,.95)))),17.0));
}
fn compositeSolid(base: vec3f, s: vec4f, aa: f32, isLightBg: bool, isTech: bool) -> vec3f {
  let mask = 1.0 - smoothstep(-aa, aa, s.g);
  if (mask <= 0.001) { return base; }
  let n = normalize(select(vec2f(0.0, -1.0), s.ba, length(s.ba) > 1e-4));
  let lightDir = normalize(vec2f(-0.55, -0.83));
  let lit = 0.5 + 0.5 * dot(n, lightDir);
  let rim = exp(-abs(s.g) / max(aa * 2.2, 0.003));
  var body = vec3f(0.09, 0.105, 0.13) + lit * vec3f(0.075, 0.085, 0.105);
  var edgeCol = mix(vec3f(0.32, 0.38, 0.48), vec3f(0.86, 0.90, 0.96), lit);
  if (isLightBg) {
    body = vec3f(0.14, 0.145, 0.16) + lit * vec3f(0.06, 0.06, 0.07);
    edgeCol = vec3f(0.34, 0.34, 0.36);
  } else if (isTech) {
    body = vec3f(0.11, 0.12, 0.14);
    edgeCol = vec3f(0.58, 0.64, 0.72);
  }
  let solidColor = mix(body, edgeCol, rim * 0.55);
  return mix(base, solidColor, mask);
}
@fragment fn display(in:Vertex)->@location(0) vec4f{
  let scale=min(vec2f(1),vec2f(cfg.look.w/1.6,1.6/cfg.look.w));
  let uv=(in.uv-.5)*scale+.5;
  let solidSample = sampleSolid(uv);
  let aa = max(fwidth(solidSample.g), 0.0015);
  if(cfg.flags.y>=7){
    let dims=vec2i(textureDimensions(vel));
    let p=clamp(vec2i(uv*vec2f(dims)),vec2i(0),dims-1);
    var value=cell(pressure,p).x*.045;
    if(cfg.flags.y==7){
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
    if(cfg.flags.y==9){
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
      techCol = compositeSolid(techCol, solidSample, aa, false, true);
    }
    return vec4f(techCol,1);
  }
  var c=shade(uv);

  if(cfg.flags.y==1){
    let px=1.0/vec2f(textureDimensions(dye));
    let row=floor(uv.y*180.0);
    let drift=sin(row*57.13+floor(cfg.step.y*8.0)*3.71);
    let gate=smoothstep(.86,1.0,drift);
    let fringe=px.x*(1.15+4.0*gate);
    c.r=shade(uv+vec2f(fringe,0)).r;
    c.b=shade(uv-vec2f(fringe,0)).b;
    c*=.93+.07*cos(uv.y*1850.0);
  }
  if(cfg.options.x>0){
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
    mapped = compositeSolid(mapped, solidSample, aa, cfg.flags.y == 3, false);
  }
  let solidCover = select(0.0, 1.0 - smoothstep(-aa, aa, solidSample.g), cfg.obstacleExtra.y > 0.5);
  let coverage=max(smoothstep(.0,.13,textureSampleLevel(dye,linearSampler,uv,0).x), solidCover);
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
  let scale=min(vec2f(1),vec2f(cfg.look.w/1.6,1.6/cfg.look.w));
  let simUv=(uv-.5)*scale+.5;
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
@fragment fn finishFrame(in:Vertex)->@location(0) vec4f{
  let uv=in.uv;
  let scene=textureSampleLevel(dye,linearSampler,uv,0);
  var c=scene.rgb;
  var light=vec3f(0);
  if(cfg.optics.z>0){
    let shafts=filtered4(vel,uv,.6/vec2f(textureDimensions(vel)));
    c*=1.0-.28*min(1.0,cfg.optics.z)*(1.0-shafts.a);
    light+=cfg.optics.z*1.65*shafts.rgb;
  }
  if(cfg.grading.z>0){light+=cfg.grading.z*1.45*textureSampleLevel(aux,linearSampler,uv,0).rgb;}
  // Keep the hue of bright filaments as the added light approaches white.
  if(cfg.flags.y==1){c=1.0-exp(-1.6*c);}
  c=clamp(c,vec3f(0),vec3f(1));
  c+=(1.0-c)*(1.0-exp(-light));
  if(cfg.background.w>0){return vec4f(c,max(scene.a,peak(c)));}
  if(cfg.flags.y==3 || cfg.flags.y>=7){return vec4f(c,1);}
  return vec4f(c+(1.0-c)*cfg.background.rgb,1);
}
