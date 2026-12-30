// Satin (view "Lignes de courant", colour "Soie"). Threads are combed along the current in three passes, each
// one longer than the one before: together they give long unbroken threads for few samples. Then they are lit as threads:
// their shine depends on their direction, so the cloth changes tone wherever the current turns.
// With the colour "Soie qui garde les plis", the threads remember the last current that laid them down.
const shaderCode = `
struct Params {
  step: vec4f, // dt, time, travelling shine (0/1), solidActive
  view: vec4f, // canvas aspect, tunnel shift, palette phase, transparent background
  look: vec4f, // relief, length of the threads, exposure, saturation
  colors: array<vec4f, 8>,
  memory: vec4f, // threads keep their direction (0/1), start again (0/1)
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var velocity: texture_2d<f32>;
@group(0) @binding(2) var smooth_: sampler;
@group(0) @binding(3) var threads: texture_2d<f32>;
@group(0) @binding(4) var threadsOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var solid: texture_2d<f32>;
@group(0) @binding(6) var pressure: texture_2d<f32>;
@group(0) @binding(7) var laid: texture_2d<f32>;
@group(0) @binding(8) var laidOut: texture_storage_2d<rgba16float, write>;

const ASPECT = vec2f(1.6, 1.0);
fn hash(p: vec2i, seed: u32) -> f32 {
  var x = (bitcast<u32>(p.x) * 0x7feb352du) ^ (bitcast<u32>(p.y) * 0x846ca68bu) ^ (seed * 0x9e3779b9u);
  x = (x ^ (x >> 15u)) * 0x2c1b3c6du;
  x = (x ^ (x >> 12u)) * 0x297a2d39u;
  return f32(x ^ (x >> 15u)) / 4294967296.0;
}
fn noise(p: vec2f, seed: u32) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i, seed), hash(i + vec2i(1, 0), seed), w.x), mix(hash(i + vec2i(0, 1), seed), hash(i + vec2i(1, 1), seed), w.x), w.y);
}
// The loose fibre before combing: fine, wide (pleats) and in between (shine).
@compute @workgroup_size(8, 8) fn fibre(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(threadsOut);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / f32(size.y);
  let fine = noise(p * 560.0, 1u);
  let wide = 0.70 * noise(p * 15.0, 2u) + 0.30 * noise(p * 38.0, 3u);
  textureStore(threadsOut, id.xy, vec4f(fine, wide, noise(p * 90.0, 4u), 0.0) - vec4f(0.5, 0.5, 0.5, 0.0));
}
fn flow(p: vec2f) -> vec2f {
  // Halfway between the places of the two components: one reading instead of two, a quarter of a cell off.
  return textureSampleLevel(velocity, smooth_, p - 0.25 / vec2f(textureDimensions(velocity)), 0.0).xy;
}
// A thread has a direction but no front end: it is kept as twice its angle, so that averages never cancel.
fn twice(v: vec2f) -> vec2f { return vec2f(v.x * v.x - v.y * v.y, 2.0 * v.x * v.y) / max(dot(v, v), 1e-9); }
// How the cloth hangs before anyone touches it.
fn hanging(p: vec2f) -> vec2f {
  let q = p * ASPECT;
  let t = cfg.step.y * 0.04;
  let a = -0.55 + 0.75 * sin(q.x * 2.3 + q.y * 1.3 + t) + 0.45 * sin(q.y * 3.7 - q.x * 1.9 - t * 1.4 + 1.0);
  return vec2f(cos(2.0 * a), sin(2.0 * a));
}
@compute @workgroup_size(8, 8) fn lay(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(laidOut);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size);
  let dt = cfg.step.x;
  let v = flow(p);
  let back = p - dt * v / vec2f(320.0, 200.0);
  var kept = textureSampleLevel(laid, smooth_, back, 0.0).xy;
  kept = mix(kept, twice(v), 1.0 - exp(-dt * 7.0 * smoothstep(3.0, 70.0, length(v))));
  kept = mix(kept, hanging(p), 1.0 - exp(-dt / 45.0));
  if (cfg.memory.y > 0.5) { kept = hanging(p); }
  textureStore(laidOut, id.xy, vec4f(kept, 0.0, 0.0));
}
// Stiff cloth: a crease turns over a certain width. The memory itself stays sharp, or it would melt with time.
@compute @workgroup_size(8, 8) fn stiffen(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(laidOut);
  if (any(id.xy >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / vec2f(size);
  var sum = vec3f(0.0);
  for (var j = -4; j <= 4; j++) {
    for (var i = -4; i <= 4; i++) {
      let o = vec2f(f32(i), f32(j));
      let w = exp(-dot(o, o) / 7.0);
      sum += w * vec3f(textureSampleLevel(laid, smooth_, p + o * 3.0 / vec2f(size), 0.0).xy, 1.0);
    }
  }
  textureStore(laidOut, id.xy, vec4f(sum.xy / sum.z, 0.0, 0.0));
}
fn heading(p: vec2f, before: vec2f) -> vec3f { // direction, speed
  if (cfg.memory.x > 0.5) {
    let w = textureSampleLevel(velocity, smooth_, p, 0.0).xy; // the laid threads are bound here
    let a = 0.5 * atan2(w.y, w.x + 1e-9);
    let d = vec2f(cos(a), sin(a));
    return vec3f(select(d, -d, dot(d, before) < 0.0), 60.0 * smoothstep(0.0, 0.8, length(w)));
  }
  let v = flow(p);
  let speed = length(v);
  return vec3f(select(before, v / max(speed, 1e-6), speed > 0.02), speed);
}
// Average along the current, both ways. "stride" is in heights of the picture.
fn comb(uv: vec2f, stride: f32, count: i32, travel: bool, far_: bool) -> vec4f { // the last number says how much of the thread was followed
  let first = heading(uv, vec2f(1.0, 0.0)).xy;
  var sum = textureSampleLevel(threads, smooth_, uv, 0.0).rgb;
  var weights = vec3f(1.0);
  let clock = cfg.step.y * 0.55;
  for (var side = -1.0; side < 2.0; side += 2.0) {
    var p = uv;
    var dir = first;
    var hold = 1.0;
    for (var k = 1; k <= count; k++) {
      let mid = heading(p + 0.5 * side * stride * dir / ASPECT, dir);
      p += side * stride * mid.xy / ASPECT;
      // Neighbours part ways where the current stops or turns short: long strides fade out there instead of jumping.
      if (far_) { hold *= smoothstep(0.2, 9.0, mid.z) * smoothstep(0.72, 1.0, dot(mid.xy, dir)); }
      dir = mid.xy;
      if (far_ && cfg.step.w > 0.5) { hold *= smoothstep(0.0, 0.045, textureSampleLevel(solid, smooth_, p, 0.0).g); }
      let far = f32(k) / f32(count + 1);
      let w = hold * (0.5 + 0.5 * cos(3.14159265 * far));
      // The shine slides along the thread: its window moves with the clock.
      let window = select(1.0, 0.5 + 0.5 * cos(6.2831853 * (side * far * 0.9 + clock)), travel);
      let share = vec3f(w, w, w * window);
      sum += share * textureSampleLevel(threads, smooth_, 1.0 - abs(1.0 - abs(p)), 0.0).rgb; // mirrored past the edges
      weights += share;
    }
  }
  return vec4f(sum / weights, weights.x / f32(count + 1));
}
@compute @workgroup_size(8, 8) fn combShort(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(threadsOut);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  textureStore(threadsOut, id.xy, vec4f(comb(uv, 0.0012, 11, false, false).rgb, 0.0));
}
@compute @workgroup_size(8, 8) fn combLong(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(threadsOut);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  textureStore(threadsOut, id.xy, vec4f(comb(uv, 0.0085 * cfg.look.y, 11, false, false).rgb, 0.0));
}
@compute @workgroup_size(8, 8) fn combFar(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(threadsOut);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let own = textureSampleLevel(threads, smooth_, uv, 0.0).rgb;
  let far = comb(uv, 0.011 * cfg.look.y, 18, cfg.step.z > 0.5, true);
  // Threads end now and then, pleats run on.
  textureStore(threadsOut, id.xy, vec4f(vec3f(mix(own.r, far.r, 0.5), far.gb) * vec3f(26.0, 7.0, 16.0), far.a));
}
// Where threads fan out, the long strides leave ribs, one per stride. A window two strides wide cancels them.
@compute @workgroup_size(8, 8) fn combLast(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(threadsOut);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  textureStore(threadsOut, id.xy, vec4f(comb(uv, 0.011 * cfg.look.y / 6.0, 5, false, false).rgb, textureSampleLevel(threads, smooth_, uv, 0.0).a));
}

struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsCloth(@builtin(vertex_index) i: u32) -> Seen {
  let ndc = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  let aspect = max(cfg.view.x, 0.1);
  let scale = min(vec2f(1.0), vec2f(aspect / 1.6, 1.6 / aspect));
  return Seen(vec4f(ndc, 0.0, 1.0), ndc * vec2f(0.5, -0.5) * scale + 0.5 + vec2f(0.0, cfg.view.y));
}
fn tint(at: f32) -> vec3f {
  let u = fract(at + cfg.view.z) * 8.0;
  let i = u32(u);
  return mix(cfg.colors[i].rgb, cfg.colors[(i + 1u) % 8u].rgb, fract(u));
}
fn sheen(thread: vec3f, lamp: vec3f, power: f32) -> f32 {
  let half = normalize(lamp + vec3f(0.0, 0.0, 1.0));
  let along = dot(thread, half);
  return pow(max(1.0 - along * along, 0.0), power * 0.5);
}
@fragment fn fsCloth(v: Seen) -> @location(0) vec4f {
  let uv = clamp(v.uv, vec2f(0.0), vec2f(1.0));
  let e = 1.0 / vec2f(textureDimensions(threads));
  let dx = textureSampleLevel(threads, smooth_, uv + vec2f(e.x, 0.0), 0.0).rg - textureSampleLevel(threads, smooth_, uv - vec2f(e.x, 0.0), 0.0).rg;
  let dy = textureSampleLevel(threads, smooth_, uv + vec2f(0.0, e.y), 0.0).rg - textureSampleLevel(threads, smooth_, uv - vec2f(0.0, e.y), 0.0).rg;
  let g = 1.0 / vec2f(textureDimensions(pressure));
  let px = textureSampleLevel(pressure, smooth_, uv + vec2f(g.x, 0.0), 0.0).x - textureSampleLevel(pressure, smooth_, uv - vec2f(g.x, 0.0), 0.0).x;
  let py = textureSampleLevel(pressure, smooth_, uv + vec2f(0.0, g.y), 0.0).x - textureSampleLevel(pressure, smooth_, uv - vec2f(0.0, g.y), 0.0).x;
  let here = heading(uv, vec2f(1.0, 0.0));
  let dir = here.xy;
  let speed = here.z;
  let combed = textureSampleLevel(threads, smooth_, uv, 0.0);
  // Where the current stops or meets a wall, threads cross: the cloth lies flat.
  let whole = smoothstep(0.12, 0.60, combed.a) * smoothstep(0.3, 6.0, speed);
  let t = combed.rgb * whole;
  // Pleats, threads and the hollows of the eddies.
  var slope = cfg.look.x * whole * (vec2f(dx.y, dy.y) * 9.0 + vec2f(dx.x, dy.x) * 0.16 + clamp(vec2f(px, py) * 0.02, vec2f(-0.6), vec2f(0.6)));
  slope /= 1.0 + 0.55 * length(slope);
  let n = normalize(vec3f(-slope, 1.0));
  var thread = vec3f(dir, 0.0);
  thread = normalize(thread - n * dot(thread, n) + n * t.r * 0.05 * (1.0 - cfg.memory.x));
  let key = normalize(vec3f(-0.42, -0.62, 0.66));
  let fill = normalize(vec3f(0.80, 0.30, 0.52));
  // Shot silk: the warp has one colour, the weft another, and the angle decides which one shows.
  let turn = dot(normalize(thread.xy), normalize(vec2f(0.55, -0.84)));
  let warp = tint(0.27 + 0.16 * smoothstep(0.0, 110.0, speed));
  let weft = tint(0.62);
  let shown = smoothstep(0.25, 1.05, turn * turn) * smoothstep(0.3, 6.0, speed);
  let between = tint(0.75); // a third colour on the way, or the two would meet in grey
  let cloth = mix(mix(warp, between, shown), mix(between, weft, shown), shown);
  let lit = 0.25 + 0.75 * max(dot(n, key), 0.0);
  var col = cloth * lit * (0.55 + 0.08 * t.r);
  let gloss = sheen(thread, key, 46.0) * (0.75 + 0.22 * t.r) + 0.30 * sheen(thread, key, 9.0) * lit;
  col += mix(cloth * 1.5, vec3f(1.0, 0.95, 0.86), 0.30) * max(gloss, 0.0) * max(dot(n, key), 0.0) * (1.15 + 0.5 * max(t.b, 0.0));
  col += mix(cloth * 1.3, vec3f(0.55, 0.75, 1.0), 0.35) * sheen(thread, fill, 60.0) * max(dot(n, fill), 0.0) * 0.55 * (1.0 + 0.25 * t.r);
  col *= 0.55 + 0.45 * smoothstep(-1.4, 0.9, t.g); // less light at the bottom of the pleats
  if (cfg.step.w > 0.5) {
    let gap = textureSampleLevel(solid, smooth_, uv, 0.0).g;
    col *= smoothstep(-0.002, 0.002, gap) * (0.45 + 0.55 * smoothstep(0.0, 0.05, gap));
  }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.w) * cfg.look.z, vec3f(0.0)), 0.0);
}
`;

export async function makeSatin(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Satin", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("satin.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const [layPipeline, stiffenPipeline, fibrePipeline, shortPipeline, longPipeline, farPipeline, lastPipeline, clothPipeline] = await Promise.all([kernel("lay"), kernel("stiffen"), kernel("fibre"), kernel("combShort"), kernel("combLong"), kernel("combFar"), kernel("combLast"),
    device.createRenderPipelineAsync({ label: "cloth", layout: "auto", vertex: { module: shader, entryPoint: "vsCloth" },
      fragment: { module: shader, entryPoint: "fsCloth", targets: [{ format, blend: { color: add, alpha: add } }] } })]);

  const data = new Float32Array(48);
  const params = device.createBuffer({ label: "satin params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const base = [[0, { buffer: params }], [2, sampler]];
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource })) });
  let views = null, width = 0, enabled = false, inputs = null, laid = null, current = 0, remembers = false;

  function update(pass, velocityView, solidView, pressureView, config, dt, time, reset, canvas, colors, solidActive) {
    enabled = config.mode === 13 && (config.licTint === 3 || config.licTint === 4);
    const remembered = remembers;
    remembers = enabled && config.licTint === 4;
    if (!enabled) return;
    const columns = config.quality === "eco" ? 960 : 1600, rows = columns / 1.6;
    const fresh = columns !== width;
    if (fresh) {
      width = columns;
      views = ["loose", "short", "long", "far", "last"].map(label => device.createTexture({ label: "satin " + label, size: [columns, rows], format: "rgba16float",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }).createView());
    }
    const aspect = canvas.width / canvas.height, seen = Math.min(1, 1.6 / aspect);
    data.set([dt, time, config.licAnimate === false || remembers ? 0 : 1, solidActive ? 1 : 0, aspect, config.tunnel ? (1 - seen) / 2 : 0, (config.phase ?? 0) / 360,
      config.transparent ? 1 : 0, (config.licContrast ?? 1.5) / 1.5, (config.licSteps ?? 16) / 16, config.exposure ?? 1, config.saturation ?? 1]);
    data.set(colors, 12);
    const again = reset || !remembered;
    data.set([remembers ? 1 : 0, again ? 1 : 0], 44);
    device.queue.writeBuffer(params, 0, data);
    const run = (pipeline, entries, w = columns, h = rows) => {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind(pipeline, entries));
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    };
    if (remembers) {
      laid ??= [0, 1, 2].map(i => {
        const texture = device.createTexture({ label: "satin laid " + i, size: [640, 400], format: "rgba16float",
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
        return { texture, view: texture.createView() };
      });
      if (dt > 0 || again) {
        run(layPipeline, [...base, [1, velocityView], [7, laid[current].view], [8, laid[1 - current].view]], 640, 400);
        current = 1 - current;
      }
      run(stiffenPipeline, [[2, sampler], [7, laid[current].view], [8, laid[2].view]], 640, 400);
      velocityView = laid[2].view;
    }
    inputs = { velocityView, solidView, pressureView };
    if (fresh) run(fibrePipeline, [[4, views[0]]]);
    run(shortPipeline, [...base, [1, velocityView], [3, views[0]], [4, views[1]], [5, solidView]]);
    run(longPipeline, [...base, [1, velocityView], [3, views[1]], [4, views[2]], [5, solidView]]);
    run(farPipeline, [...base, [1, velocityView], [3, views[2]], [4, views[3]], [5, solidView]]);
    run(lastPipeline, [...base, [1, velocityView], [3, views[3]], [4, views[4]], [5, solidView]]);
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(clothPipeline);
    pass.setBindGroup(0, bind(clothPipeline, [...base, [1, inputs.velocityView], [3, views[4]], [5, inputs.solidView], [6, inputs.pressureView]]));
    pass.draw(3);
  }
  // Unless the threads remember, everything here comes from the fluid of the moment: nothing to keep.
  const keep = () => remembers && laid ? { gpu: [laid[current].texture], memo: { current } } : null;
  function recall(memo) { ({ current } = memo); }
  return { update, draw, isActive: () => enabled, keep, recall };
}
