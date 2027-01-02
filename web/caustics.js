// Light that crosses liquid glass (view "Caustiques"). The ink is a layer of glass with a smooth surface. One ray goes
// through each point of it, bends, and lands on the floor below: where rays gather, the floor shines. The three colours
// bend by different amounts, which gives the rainbow edges. The picture itself is drawn by causticsShade in fluid.wgsl.
const SURFACE = [320, 200];
const shaderCode = `
struct Params {
  look: vec4f, // time, distance to the floor, spread of the colours, swell of the surface
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var smooth_: sampler;
@group(0) @binding(3) var target_: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var surface: texture_storage_2d<rgba32float, write>; // in half precision, the steps of the height would show in the light
@group(0) @binding(4) var pressure: texture_2d<f32>;
@group(0) @binding(5) var<storage, read_write> landed: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> counted: array<u32>;

const ASPECT = vec2f(1.6, 1.0);
const UNIT = 64.0; // one ray; four rays start from each cell, or their grid would show where the glass spreads them

// Thickness of the glass: the ink, without the threads that are too thin to be glass, and the hollows of the eddies.
@compute @workgroup_size(8, 8) fn gather(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(surface);
  if (any(id.xy >= size)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(size);
  let step = 0.25 / vec2f(size);
  let ink = 0.25 * (textureSampleLevel(source, smooth_, uv + step, 0.0).x + textureSampleLevel(source, smooth_, uv - step, 0.0).x
    + textureSampleLevel(source, smooth_, uv + vec2f(step.x, -step.y), 0.0).x + textureSampleLevel(source, smooth_, uv + vec2f(-step.x, step.y), 0.0).x);
  let hollow = clamp(textureSampleLevel(pressure, smooth_, uv, 0.0).x * 0.04, -1.0, 1.0);
  // The surface never lies quite still.
  let q = uv * ASPECT;
  let t = cfg.look.x;
  let swell = sin(q.x * 9.0 + q.y * 5.0 + t * 0.50 + 1.2 * sin(q.y * 7.0 - t * 0.31)) + sin(q.y * 12.0 - q.x * 6.0 - t * 0.43 + 1.1 * sin(q.x * 8.0 + t * 0.37))
    + 0.6 * sin(q.x * 17.0 - q.y * 13.0 + t * 0.71);
  let glass = 1.0 - exp(-max(ink, 0.0) * 1.1);
  textureStore(surface, id.xy, vec4f(glass + 0.18 * hollow + cfg.look.w * swell, glass, 0.0, 0.0));
}
fn blur(id: vec2u, along: vec2i) {
  let size = vec2i(textureDimensions(source));
  let p = vec2i(id);
  if (any(p >= size)) { return; }
  var sum = vec4f(0.0);
  var total = 0.0;
  for (var k = -10; k <= 10; k++) {
    let w = exp(-f32(k * k) / 32.0);
    sum += textureLoad(source, clamp(p + along * k, vec2i(0), size - 1), 0) * w;
    total += w;
  }
  textureStore(surface, p, sum / total);
}
@compute @workgroup_size(8, 8) fn blurAcross(@builtin(global_invocation_id) id: vec3u) { blur(id.xy, vec2i(1, 0)); }
@compute @workgroup_size(8, 8) fn blurDown(@builtin(global_invocation_id) id: vec3u) { blur(id.xy, vec2i(0, 1)); }

// Slope of the surface, in heights of the picture. zw = height and ink.
@compute @workgroup_size(8, 8) fn incline(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(source));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  let last = size - 1;
  let here = textureLoad(source, p, 0);
  let e = textureLoad(source, clamp(p + vec2i(1, 0), vec2i(0), last), 0).x - textureLoad(source, clamp(p - vec2i(1, 0), vec2i(0), last), 0).x;
  let s = textureLoad(source, clamp(p + vec2i(0, 1), vec2i(0), last), 0).x - textureLoad(source, clamp(p - vec2i(0, 1), vec2i(0), last), 0).x;
  textureStore(target_, p, vec4f(vec2f(e, s) * 0.5 * f32(size.y), here.xy));
}
// Cubic reading in four bilinear ones: with a plain one the light would show the cells of the surface.
fn cubic(uv: vec2f) -> vec4f {
  let size = vec2f(textureDimensions(source));
  let p = uv * size - 0.5;
  let base = floor(p);
  let f = p - base;
  let g = 1.0 - f;
  let w0 = g * g * g / 6.0;
  let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  let w3 = f * f * f / 6.0;
  let a = w0 + w1;
  let b = 1.0 - a;
  let lo = (base - 0.5 + w1 / a) / size;
  let hi = (base + 1.5 + w3 / b) / size;
  return a.y * (a.x * textureSampleLevel(source, smooth_, lo, 0.0) + b.x * textureSampleLevel(source, smooth_, vec2f(hi.x, lo.y), 0.0))
       + b.y * (a.x * textureSampleLevel(source, smooth_, vec2f(lo.x, hi.y), 0.0) + b.x * textureSampleLevel(source, smooth_, hi, 0.0));
}
@compute @workgroup_size(256) fn clear(@builtin(global_invocation_id) id: vec3u) {
  let at = id.x + id.y * 256u * 256u;
  if (at < arrayLength(&landed)) { atomicStore(&landed[at], 0u); }
}
@group(0) @binding(7) var floorSize: texture_2d<f32>; // only its size is read
@compute @workgroup_size(8, 8) fn shine(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(floorSize));
  if (any(vec2i(id.xy) >= size * 2)) { return; }
  let start = (vec2f(id.xy) + 0.5) * 0.5 - 0.5;
  let uv = (start + 0.5) / vec2f(size);
  // Flat against the edges: the light would leave a dark strip there.
  let slope = cubic(uv).xy * smoothstep(vec2f(0.0), vec2f(0.03, 0.048), min(uv, 1.0 - uv));
  for (var c = 0; c < 3; c++) {
    // Glass is thicker under a ridge, and brings the light back under it.
    var at = start + slope * cfg.look.y * (1.0 + cfg.look.z * f32(c - 1)) * f32(size.y);
    // The edges of the picture send the light back.
    at = abs(at);
    at = vec2f(size - 1) - abs(vec2f(size - 1) - at);
    let base = vec2i(floor(at));
    let f = at - vec2f(base);
    for (var k = 0; k < 4; k++) {
      let o = vec2i(k & 1, k >> 1);
      let n = base + o;
      if (any(n < vec2i(0)) || any(n >= size)) { continue; }
      let w = select(1.0 - f, f, o == vec2i(1));
      atomicAdd(&landed[(n.y * size.x + n.x) * 3 + c], u32(w.x * w.y * UNIT + 0.5));
    }
  }
}
// Light on the floor (1 = without glass) and height of the surface.
@compute @workgroup_size(8, 8) fn gatherLight(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2i(textureDimensions(target_));
  let p = vec2i(id.xy);
  if (any(p >= size)) { return; }
  var sum = vec3f(0.0);
  let weight = array(6.0, 4.0, 1.0);
  for (var k = 0; k < 25; k++) {
    let o = vec2i(k % 5, k / 5) - 2;
    let n = clamp(p + o, vec2i(0), size - 1);
    let i = (n.y * size.x + n.x) * 3;
    sum += vec3f(f32(counted[i]), f32(counted[i + 1]), f32(counted[i + 2])) * weight[abs(o.x)] * weight[abs(o.y)];
  }
  textureStore(target_, p, vec4f(sum / (1024.0 * UNIT), cubic((vec2f(p) + 0.5) / vec2f(size)).z));
}
`;

export async function makeCaustics(device) {
  const shader = device.createShaderModule({ label: "Caustics", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("caustics.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const names = ["gather", "blurAcross", "blurDown", "incline", "clear", "shine", "gatherLight"];
  const pipes = Object.fromEntries(await Promise.all(names.map(async entryPoint =>
    [entryPoint, await device.createComputePipelineAsync({ label: "caustics " + entryPoint, layout: "auto", compute: { module: shader, entryPoint } })])));
  const data = new Float32Array(4);
  const params = device.createBuffer({ label: "caustics params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  const texture = (label, size, format = "rgba16float") => device.createTexture({ label: "caustics " + label, size, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
  let a = null, b = null, slope = null, light = null, rays = null, width = 0, enabled = false;

  function update(pass, inkView, pressureView, config, time) {
    enabled = config.mode === 14 && !(config.causticsSource >= 4);
    if (!enabled) return;
    a ??= texture("surface", SURFACE, "rgba32float").createView();
    b ??= texture("surface, other side", SURFACE, "rgba32float").createView();
    slope ??= texture("slope", SURFACE).createView();
    const columns = config.quality === "eco" ? 480 : config.quality === "ultra" ? 1120 : 800, rows = columns / 1.6;
    if (columns !== width) {
      light?.destroy();
      rays?.destroy();
      width = columns;
      light = texture("light", [columns, rows]);
      light.view = light.createView();
      rays = device.createBuffer({ label: "caustics rays", size: columns * rows * 12, usage: GPUBufferUsage.STORAGE });
    }
    data.set([time, .011 * ((config.causticIor ?? 1.33) - 1), .11 * (config.causticDispersion ?? .65), .012]);
    device.queue.writeBuffer(params, 0, data);
    const run = (name, entries, ...groups) => {
      pass.setPipeline(pipes[name]);
      pass.setBindGroup(0, device.createBindGroup({ layout: pipes[name].getBindGroupLayout(0),
        entries: Object.entries(entries).map(([binding, resource]) => ({ binding: +binding, resource })) }));
      pass.dispatchWorkgroups(...groups);
    };
    const buffer = { buffer: params }, [w, h] = SURFACE.map(n => Math.ceil(n / 8)), [x, y] = [columns, rows].map(n => Math.ceil(n / 8));
    run("gather", { 0: buffer, 1: inkView, 2: sampler, 4: pressureView, 8: a }, w, h);
    for (let i = 0; i < 2; i++) {
      run("blurAcross", { 1: a, 8: b }, w, h);
      run("blurDown", { 1: b, 8: a }, w, h);
    }
    run("incline", { 1: a, 3: slope }, w, h);
    const cells = Math.ceil(columns * rows * 3 / 256);
    run("clear", { 5: { buffer: rays } }, Math.min(cells, 256), Math.ceil(cells / 256));
    run("shine", { 0: buffer, 1: slope, 2: sampler, 5: { buffer: rays }, 7: light.view }, x * 2, y * 2);
    run("gatherLight", { 1: slope, 2: sampler, 3: light.view, 6: { buffer: rays } }, x, y);
  }
  // Everything here comes from the ink of the moment: nothing to keep.
  return { update, getMap: () => enabled ? light?.view ?? null : null, isActive: () => enabled, keep: () => null, recall() {} };
}
