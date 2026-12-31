// Liquid crystal (view "Lignes de courant", colour "Cristal liquide"): an active nematic. Rods with no front end line up
// with their neighbours and turn with the current; where they bend, they push the fluid. The bends grow by themselves,
// curl into vortices and leave defects around which every direction meets.
// The filaments are a picture of their own: carried by the current, they sharpen across the rods and melt along them, so a
// filament keeps its place in the fluid and has no reason to break. A little fresh dust where the fluid moves keeps them all
// different: some thick, some faint, and none with a hard end.
const shaderCode = `
struct Params {
  step: vec4f, // dt, time, start again (0/1), solidActive
  view: vec4f, // canvas aspect, tunnel shift, palette phase, transparent background
  look: vec4f, // relief, width of the filaments, exposure, saturation
  matter: vec4f, // own life, stiffness, seed
  colors: array<vec4f, 8>,
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var velocity: texture_2d<f32>;
@group(0) @binding(2) var smooth_: sampler;
@group(0) @binding(3) var rods: texture_2d<f32>;
@group(0) @binding(4) var out_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var solid: texture_2d<f32>;
@group(0) @binding(6) var threads: texture_2d<f32>;
@group(0) @binding(7) var bundles: texture_2d<f32>;

const ASPECT = vec2f(1.6, 1.0);
const CELL = vec2f(1.0 / 320.0, 1.0 / 200.0); // the speeds are in these cells per second
fn hash(p: vec2i, seed: u32) -> f32 {
  var x = (bitcast<u32>(p.x) * 0x7feb352du) ^ (bitcast<u32>(p.y) * 0x846ca68bu) ^ (seed * 0x9e3779b9u);
  x = (x ^ (x >> 15u)) * 0x2c1b3c6du;
  x = (x ^ (x >> 12u)) * 0x297a2d39u;
  return f32(x ^ (x >> 15u)) / 4294967296.0;
}
fn flow(p: vec2f) -> vec2f {
  // Halfway between the places of the two components: one reading instead of two, a quarter of a cell off.
  return textureSampleLevel(velocity, smooth_, p - 0.25 / vec2f(textureDimensions(velocity)), 0.0).xy;
}
fn order(p: vec2f) -> vec2f { return textureSampleLevel(rods, smooth_, p, 0.0).xy; }
// The rods are kept as twice their angle: a rod and the same rod turned round are one.
fn along(q: vec2f) -> vec2f {
  let a = 0.5 * atan2(q.y, q.x + 1e-9);
  return vec2f(cos(a), sin(a));
}
fn atRest(p: vec2f) -> vec2f {
  let q = p * ASPECT;
  let s = cfg.matter.z * 6.2831853;
  let a = 0.35 + 0.85 * sin(q.x * 3.1 + q.y * 1.7 + s) + 0.6 * sin(q.y * 5.3 - q.x * 2.3 + 2.0 * s) + 0.3 * sin(q.x * 9.0 + q.y * 7.0 - s);
  return vec2f(cos(2.0 * a), sin(2.0 * a));
}
@compute @workgroup_size(8, 8) fn turnRods(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size);
  if (cfg.step.z > 0.5) { textureStore(out_, id.xy, vec4f(atRest(p), 0.0, 0.0)); return; }
  let dt = cfg.step.x;
  let v = flow(p);
  let back = p - dt * v * CELL;
  var q = order(back);
  let e = 5.0 * CELL;
  let c = 2.3 * CELL; // a second ring: ripples as long as the first one would slip through it
  let melt = 0.125 * (order(back + vec2f(e.x, 0.0)) + order(back - vec2f(e.x, 0.0)) + order(back + vec2f(0.0, e.y)) + order(back - vec2f(0.0, e.y))
    + order(back + c) + order(back - c) + order(back + vec2f(c.x, -c.y)) + order(back + vec2f(-c.x, c.y))) - q;
  // Neighbours pull each other into line.
  q += melt * (1.0 - exp(-dt * 28.0 * cfg.matter.y));
  let dx = (flow(p + vec2f(CELL.x, 0.0)) - flow(p - vec2f(CELL.x, 0.0))) * 0.5;
  let dy = (flow(p + vec2f(0.0, CELL.y)) - flow(p - vec2f(0.0, CELL.y))) * 0.5;
  let turn = clamp(dt * (dx.y - dy.x), -0.5, 0.5);
  q = vec2f(q.x * cos(turn) - q.y * sin(turn), q.x * sin(turn) + q.y * cos(turn));
  q += clamp(dt * 0.8 * vec2f(dx.x - dy.y, dx.y + dy.x), vec2f(-0.3), vec2f(0.3)); // stretching lines them up
  // A stroke lays the rods along the hand.
  let speed = length(v);
  let laid = vec2f(v.x * v.x - v.y * v.y, 2.0 * v.x * v.y) / max(speed * speed, 1e-6);
  q = mix(q, laid, 1.0 - exp(-dt * 9.0 * smoothstep(45.0, 130.0, speed)));
  q += q * (1.0 - dot(q, q)) * (1.0 - exp(-dt * 7.0));
  if (cfg.step.w > 0.5) { // rods lie along the walls
    let gap = textureSampleLevel(solid, smooth_, p, 0.0).g;
    let n = vec2f(textureSampleLevel(solid, smooth_, p + vec2f(e.x, 0.0), 0.0).g - textureSampleLevel(solid, smooth_, p - vec2f(e.x, 0.0), 0.0).g,
      textureSampleLevel(solid, smooth_, p + vec2f(0.0, e.y), 0.0).g - textureSampleLevel(solid, smooth_, p - vec2f(0.0, e.y), 0.0).g);
    let l2 = dot(n, n);
    if (l2 > 1e-9) { q = mix(q, vec2f(n.y * n.y - n.x * n.x, -2.0 * n.x * n.y) / l2, 1.0 - smoothstep(0.0, 0.035, gap)); }
  }
  textureStore(out_, id.xy, vec4f(q / max(1.0, length(q)), 0.0, 0.0));
}
// Bent rods push: minus the divergence of their order.
@compute @workgroup_size(8, 8) fn push(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size);
  let e = 9.0 * CELL;
  let dx = (order(p + vec2f(e.x, 0.0)) - order(p - vec2f(e.x, 0.0))) / 18.0;
  let dy = (order(p + vec2f(0.0, e.y)) - order(p - vec2f(0.0, e.y))) / 18.0;
  // Lively places and calm ones drift slowly over the crystal: long sweeps run beside the vortices.
  let c = p * ASPECT;
  let t = cfg.step.y * 0.05 + cfg.matter.z * 6.2831853;
  let lively = 0.5 + 0.5 * sin(c.x * 3.3 + 1.7 * sin(c.y * 2.1 + t) + t) * sin(c.y * 3.9 + 1.3 * sin(c.x * 2.6 - t * 1.3) - 0.7 * t);
  let f = -(4.0 + 17.0 * lively * lively) * cfg.matter.x * vec2f(dx.x + dy.y, dx.y - dy.x);
  textureStore(out_, id.xy, vec4f(clamp(f, vec2f(-6.0), vec2f(6.0)), 0.0, 0.0));
}

fn pitch(size: vec2u) -> f32 { return 0.88 * cfg.look.y * select(f32(size.y) / 400.0, f32(size.y) / 1200.0, size.y != 700u); }
// Carried by the current, then sharpened across the rods: one ridge calls its neighbours at a set distance.
@compute @workgroup_size(8, 8) fn across(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size);
  let v = flow(p);
  let back = p - cfg.step.x * v * CELL;
  let d = along(order(p));
  let n = vec2f(-d.y, d.x) * pitch(size) / vec2f(size);
  var sum = 0.0;
  for (var k = -6; k <= 6; k++) { // a sharp middle minus a wide halo
    let x = f32(k);
    sum += (0.729 * exp(-1.389 * x * x) - 0.0633 * exp(-0.0408 * x * x)) * textureSampleLevel(threads, smooth_, back + n * x, 0.0).x;
  }
  // The dust falls at the same pace on a fast screen, and never where the crystal rests: the thinnest threads would tremble there.
  let pace = select(sqrt(min(cfg.step.x * 60.0, 1.0)), 1.0, cfg.step.z > 0.5);
  sum += 0.7 * smoothstep(0.5, 14.0, length(v)) * pace * (hash(vec2i(id.xy), u32(cfg.step.y * 997.0)) - 0.5);
  textureStore(out_, id.xy, vec4f(sum, 0.0, 0.0, 0.0));
}
@compute @workgroup_size(8, 8) fn lengthwise(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(out_);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size);
  let q = order(p);
  let d = along(q) / vec2f(size);
  var sum = 0.0;
  var weights = 0.0;
  for (var k = -5; k <= 5; k++) {
    let w = exp(-f32(k * k) / 12.5);
    sum += w * textureSampleLevel(threads, smooth_, p + d * f32(k), 0.0).x;
    weights += w;
  }
  textureStore(out_, id.xy, vec4f(tanh(1.4 * sum / weights), 0.0, 0.0, 0.0));
}
@compute @workgroup_size(8, 8) fn scatter(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= textureDimensions(out_))) { return; }
  textureStore(out_, id.xy, vec4f(2.0 * hash(vec2i(id.xy), 7u) - 1.0, 0.0, 0.0, 0.0));
}

struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsCrystal(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  let aspect = max(cfg.view.x, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * scale + 0.5 + vec2f(0.0, cfg.view.y));
}
fn tint(at: f32) -> vec3f {
  let u = fract(at + cfg.view.z) * 8.0;
  let i = u32(u);
  return mix(cfg.colors[i].rgb, cfg.colors[(i + 1u) % 8u].rgb, smoothstep(0.0, 1.0, fract(u)));
}
fn sheen(thread: vec3f, lamp: vec3f, power: f32) -> f32 {
  let half = normalize(lamp + vec3f(0.0, 0.0, 1.0));
  let a = dot(thread, half);
  return pow(max(1.0 - a * a, 0.0), power * 0.5);
}
fn ridge(uv: vec2f) -> f32 {
  return textureSampleLevel(threads, smooth_, uv, 0.0).x * 0.5 + textureSampleLevel(bundles, smooth_, uv, 0.0).x * 2.6;
}
@fragment fn fsCrystal(v: Seen) -> @location(0) vec4f {
  let uv = clamp(v.uv, vec2f(0.0), vec2f(1.0));
  let e = 1.5 / vec2f(textureDimensions(threads));
  let q = order(uv);
  let lined = length(q);
  let d = along(q);
  let fine = 1.2 * textureSampleLevel(threads, smooth_, uv, 0.0).x;
  let wide = 1.4 * textureSampleLevel(bundles, smooth_, uv, 0.0).x;
  var slope = 0.67 * vec2f(ridge(uv + vec2f(e.x, 0.0)) - ridge(uv - vec2f(e.x, 0.0)), ridge(uv + vec2f(0.0, e.y)) - ridge(uv - vec2f(0.0, e.y)));
  // Only the slope across a filament: the one along it would light a white dot at every end.
  let side = vec2f(-d.y, d.x);
  slope = side * dot(slope, side);
  slope *= cfg.look.x * 1.05 * f32(textureDimensions(threads).y) / 1200.0 * smoothstep(0.15, 0.7, lined);
  let n = normalize(vec3f(-slope, 1.0));
  var thread = vec3f(d, 0.0);
  thread = normalize(thread - n * dot(thread, n));
  let key = normalize(vec3f(-0.42, -0.62, 0.66));
  let fill = normalize(vec3f(0.80, 0.30, 0.52));
  // Between crossed filters, the direction of the rods decides the colour: a whole turn of the palette around each defect.
  let angle = atan2(q.y, q.x + 1e-9) / 6.2831853;
  let body = tint(angle + 0.035 * wide);
  let other = tint(angle + 0.18);
  // The thickness of the crystal draws thin rainbows in the light of the ridges.
  let path = 520.0 + 260.0 * wide + 120.0 * fine + 300.0 * lined;
  let bow = sin(3.14159265 * path / vec3f(640.0, 540.0, 450.0));
  let lit = 0.42 + 0.80 * max(dot(n, key), 0.0);
  var col = body * lit * (0.72 + 0.20 * fine) * (0.86 + 0.20 * wide);
  col += mix(other * 1.4, vec3f(0.35) + bow * bow, 0.45) * (sheen(thread, key, 36.0) * (0.95 + 0.4 * fine) + 0.25 * sheen(thread, key, 8.0)) * pow(max(dot(n, key), 0.0), 2.0);
  col += mix(body * 1.3, vec3f(0.6, 0.8, 1.0), 0.35) * sheen(thread, fill, 56.0) * max(dot(n, fill), 0.0) * 0.5;
  col *= 0.55 + 0.45 * smoothstep(0.05, 0.65, lined); // the rods lose their order in the heart of a defect
  if (cfg.step.w > 0.5) {
    let gap = textureSampleLevel(solid, smooth_, uv, 0.0).g;
    col *= smoothstep(-0.002, 0.002, gap) * (0.45 + 0.55 * smoothstep(0.0, 0.05, gap));
  }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.w) * cfg.look.z, vec3f(0.0)), 0.0);
}
`;

export const drawsCrystal = config => config.mode === 13 && config.licTint === 5;

export async function makeNematic(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Nematic", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("nematic.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const [turnPipeline, pushPipeline, acrossPipeline, lengthwisePipeline, scatterPipeline, crystalPipeline] = await Promise.all([
    kernel("turnRods"), kernel("push"), kernel("across"), kernel("lengthwise"), kernel("scatter"),
    device.createRenderPipelineAsync({ label: "crystal", layout: "auto", vertex: { module: shader, entryPoint: "vsCrystal" },
      fragment: { module: shader, entryPoint: "fsCrystal", targets: [{ format, blend: { color: add, alpha: add } }] } })]);

  const data = new Float32Array(48);
  const params = device.createBuffer({ label: "nematic params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const cfg = [0, { buffer: params }], look = [2, sampler];
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource })) });
  const field = (label, size) => {
    const texture = device.createTexture({ label: "nematic " + label, size, format: "rgba16float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
    return { texture, view: texture.createView(), size };
  };
  // Each layer: [the filaments, the work of the first pass].
  let rods = null, force = null, layers = null, rows = 0, current = 0, enabled = false, solidSeen = null;

  function update(pass, velocityView, solidView, config, dt, time, reset, canvas, colors, solidActive) {
    const before = enabled;
    enabled = drawsCrystal(config);
    if (!enabled) return;
    solidSeen = solidView;
    const tall = config.quality === "eco" ? 800 : 1200, resized = tall !== rows;
    if (!rods) {
      rods = [0, 1].map(i => field("rods " + i, [320, 200]));
      force = field("force", [320, 200]);
    }
    if (resized) {
      rows = tall;
      for (const texture of layers?.flat() ?? []) texture.texture.destroy();
      layers = [[tall * 1.6, tall], [1120, 700]].map((size, i) => ["filaments ", "across "].map(name => field(name + i, size)));
    }
    const again = reset || !before, aspect = canvas.width / canvas.height, seen = Math.min(1, 1.6 / aspect);
    data.set([dt, time, again ? 1 : 0, solidActive ? 1 : 0, aspect, config.tunnel ? (1 - seen) / 2 : 0, (config.phase ?? 0) / 360, config.transparent ? 1 : 0,
      config.crystalRelief ?? 1, config.crystalWidth ?? 1, config.exposure ?? 1, config.saturation ?? 1,
      config.crystalLife ?? 1, config.crystalStiff ?? 1, (config.seedAngle ?? 0) / 360, 0]);
    data.set(colors, 16);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, [w, h]) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(pipeline, entries));
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    };
    if (dt > 0 || again) {
      run(turnPipeline, [cfg, [1, velocityView], look, [3, rods[current].view], [4, rods[1 - current].view], [5, solidView]], rods[0].size);
      current = 1 - current;
      run(pushPipeline, [cfg, look, [3, rods[current].view], [4, force.view]], force.size);
    }
    for (const [threads, work] of layers) {
      if (again || resized) run(scatterPipeline, [[4, threads.view]], threads.size);
      // From scattered dust to long filaments at the first image, then one round per image.
      for (let i = again || resized ? 45 : dt > 0 ? 1 : 0; i > 0; i--) {
        run(acrossPipeline, [cfg, [1, velocityView], look, [3, rods[current].view], [4, work.view], [6, threads.view]], work.size);
        run(lengthwisePipeline, [look, [3, rods[current].view], [4, threads.view], [6, work.view]], threads.size);
      }
    }
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(crystalPipeline);
    pass.setBindGroup(0, bind(crystalPipeline, [cfg, look, [3, rods[current].view], [5, solidSeen], [6, layers[0][0].view], [7, layers[1][0].view]]));
    pass.draw(3);
  }
  const keep = () => enabled && rods ? { gpu: [rods[current].texture, force.texture, layers[0][0].texture, layers[1][0].texture], memo: { current } } : null;
  function recall(memo) { ({ current } = memo); }
  return { update, draw, isActive: () => enabled, keep, recall, getForceView: () => force?.view ?? null };
}
