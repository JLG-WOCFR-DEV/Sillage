// Aurora curtains (view "Contours néon", paper "Rideaux d'aurore").
// Ribbons lie across the sky. The fluid folds them, then light climbs from their lower edge:
// green first, violet higher up. "raise" sweeps each column once from the ground to the top, so a curtain
// of any height costs the same.
const shaderCode = `
struct Params {
  step: vec4f, // dt, time, reset, solidActive
  view: vec4f, // canvas aspect, tunnel shift, palette phase, transparent background
  look: vec4f, // height of the curtains, strength of the rays, exposure, saturation
  colors: array<vec4f, 8>,
}
@group(0) @binding(0) var<uniform> cfg: Params;
@group(0) @binding(1) var velocity: texture_2d<f32>;
@group(0) @binding(2) var smooth_: sampler;
@group(0) @binding(3) var folds: texture_2d<f32>;
@group(0) @binding(4) var foldsOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var dye: texture_2d<f32>;
@group(0) @binding(6) var lightOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var light: texture_2d<f32>;
@group(0) @binding(8) var solid: texture_2d<f32>;

fn hash2(p: vec2i) -> f32 {
  var x = (bitcast<u32>(p.x) * 0x7feb352du) ^ (bitcast<u32>(p.y) * 0x846ca68bu);
  x = (x ^ (x >> 15u)) * 0x2c1b3c6du;
  x = (x ^ (x >> 12u)) * 0x297a2d39u;
  return f32(x ^ (x >> 15u)) / 4294967296.0;
}
fn noise(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2i(1, 0)), w.x), mix(hash2(i + vec2i(0, 1)), hash2(i + vec2i(1, 1)), w.x), w.y);
}
fn flow(p: vec2f) -> vec2f {
  let halfCell = 0.5 / vec2f(textureDimensions(velocity));
  return vec2f(textureSampleLevel(velocity, smooth_, p - vec2f(halfCell.x, 0.0), 0.0).x,
               textureSampleLevel(velocity, smooth_, p - vec2f(0.0, halfCell.y), 0.0).y) / vec2f(320.0, 200.0);
}

// Where the sky at this place comes from, kept as a distance. It slowly returns home, so the ribbons always mend.
@compute @workgroup_size(8, 8) fn fold(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(folds));
  if (any(vec2f(id.xy) >= size)) { return; }
  let p = (vec2f(id.xy) + 0.5) / size;
  let dt = cfg.step.x;
  let mid = p - 0.5 * dt * flow(p);
  let back = clamp(p - dt * flow(mid), vec2f(0.0), vec2f(1.0));
  var away = (textureSampleLevel(folds, smooth_, back, 0.0).xy + back - p) * exp(-0.16 * dt);
  if (cfg.step.z > 0.5) { away = vec2f(0.0); }
  textureStore(foldsOut, id.xy, vec4f(away, 0.0, 0.0));
}

// The rays lean towards a far point above the picture: a column of the light texture is one ray.
const SPREAD: f32 = 1.36;
fn narrowing(y: f32) -> f32 { return mix(0.76, 1.0, y); }

// Shifted sideways by the height, the line comes back over itself: the ribbon makes folds.
fn along(home: vec2f, k: f32) -> f32 {
  let t = cfg.step.y;
  return home.x * 1.6 + 0.20 * (0.4 + noise(vec2f(home.x * 2.6 - t * 0.05, k * 5.0))) * sin(home.y * (15.0 + 3.0 * k) + t * 0.13 + k * 1.7);
}
fn gapTo(home: vec2f, x: f32, k: f32) -> f32 {
  let t = cfg.step.y;
  return home.y - 0.40 - 0.155 * k
    - (0.105 - 0.022 * k) * sin(x * (2.3 + 0.9 * k) + t * (0.050 + 0.017 * k) + k * 2.4)
    - 0.050 * sin(x * (5.3 - 0.7 * k) - t * (0.083 - 0.02 * k) + k * 4.1)
    - 0.045 * (noise(vec2f(x * 3.1 + t * 0.06, k * 9.0 + t * 0.05)) - 0.5);
}
// Bright stretches travel along the ribbon, with fine rays in them.
fn powerAt(x: f32, k: f32) -> f32 {
  let t = cfg.step.y;
  let stretch = smoothstep(0.22, 0.80, noise(vec2f(x * 1.9 - t * 0.11, 3.0 + k * 7.0 + t * 0.04)));
  let fine = noise(vec2f(x * 34.0 + t * 0.5, k * 13.0 + t * 0.35)) * 0.6 + noise(vec2f(x * 92.0 - t * 0.8, k * 17.0 + t * 0.6)) * 0.4;
  let rays = mix(1.0, 0.18 + 3.68 * fine * fine * fine, min(cfg.look.y, 1.0));
  return (0.16 + 0.84 * stretch) * rays * (1.0 - 0.27 * k);
}
const ROWS: i32 = 480;
var<private> column: array<vec3f, 480>;
@compute @workgroup_size(64) fn raise(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(lightOut);
  if (id.x >= size.x) { return; }
  let s = (f32(id.x) + 0.5) / f32(size.x) - 0.5;
  let pitch = 1.0 / f32(size.y);
  let t = cfg.step.y;
  var green = 0.0;
  var violet = 0.0;
  var fringe = 0.0;
  // Some rays shoot higher than their neighbours.
  let tall = 0.55 + 0.95 * noise(vec2f(s * 26.0 + t * 0.10, t * 0.23)) ;
  for (var row = ROWS - 1; row >= 0; row--) {
    let y = (f32(row) + 0.5) * pitch;
    let p = vec2f(0.5 + s * SPREAD * narrowing(y), y);
    let q = clamp(p, vec2f(0.0), vec2f(1.0));
    let e = 1.0 / 640.0;
    let home = p + textureSampleLevel(folds, smooth_, q, 0.0).xy;
    var feet = 0.0;
    for (var k = 0; k < 3; k++) {
      let x = along(home, f32(k));
      let gap = gapTo(home, x, f32(k));
      // The slope never passes 4 in practice: beyond this distance, no light.
      if (abs(gap) > 0.05) { continue; }
      let homeX = p + vec2f(e, 0.0) + textureSampleLevel(folds, smooth_, q + vec2f(e, 0.0), 0.0).xy;
      let homeY = p + vec2f(0.0, e * 1.6) + textureSampleLevel(folds, smooth_, q + vec2f(0.0, e * 1.6), 0.0).xy;
      let slope = length(vec2f(gapTo(homeX, along(homeX, f32(k)), f32(k)) - gap, gapTo(homeY, along(homeY, f32(k)), f32(k)) - gap)) / (e * 1.6);
      let away = gap / max(slope, 0.25);
      feet += powerAt(x, f32(k)) * exp(-away * away / (0.0042 * 0.0042));
    }
    // Painted ink feeds the light.
    let ink = textureSampleLevel(dye, smooth_, q, 0.0).x;
    feet = feet * (0.80 + 0.8 * min(ink, 1.0)) * pitch / 0.0042;
    // Curtains far away, near the ground, look shorter.
    let reach = cfg.look.x * tall * mix(0.17, 0.055, smoothstep(0.25, 0.85, y));
    green = green * exp(-pitch / (reach * 0.62)) + feet;
    violet = violet * exp(-pitch / (reach * 1.25)) + green * pitch / reach;
    fringe = fringe * exp(-pitch / 0.008) + feet;
    column[row] = vec3f(green, violet, fringe);
  }
  // On the way back down, what the curtains throw on the air below them.
  var below = 0.0;
  for (var row = 0; row < ROWS; row++) {
    below = below * exp(-pitch / 0.30) + column[row].x * pitch * 3.2;
    textureStore(lightOut, vec2u(id.x, u32(row)), vec4f(column[row], below));
  }
}

struct Seen { @builtin(position) clipPos: vec4f, @location(0) uv: vec2f }
@vertex fn vsSky(@builtin(vertex_index) i: u32) -> Seen {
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
fn stars(p: vec2f, grid: f32, share: f32) -> f32 {
  let q = p * grid;
  let size = fwidth(p.y) * grid * 0.85;
  let cell = vec2i(floor(q));
  let pick = hash2(cell + vec2i(71, 13));
  if (pick > share) { return 0.0; }
  let at = vec2f(hash2(cell + vec2i(5, 91)), hash2(cell + vec2i(33, 7))) * 0.7 + 0.15;
  let d = length(fract(q) - at) / max(size, 0.02);
  let twinkle = 0.75 + 0.25 * sin(cfg.step.y * (1.0 + 3.0 * hash2(cell)) + 40.0 * pick);
  return exp(-d * d) * twinkle * (0.25 + 0.75 * pow(hash2(cell + vec2i(17, 3)), 3.0));
}
@fragment fn fsSky(v: Seen) -> @location(0) vec4f {
  let uv = v.uv;
  let s = vec2f(0.5 + (uv.x - 0.5) / (SPREAD * narrowing(uv.y)), uv.y);
  let l = textureSampleLevel(light, smooth_, s, 0.0);
  // The light below spreads sideways: a few columns around are enough.
  var below = 0.0;
  for (var k = -3; k <= 3; k++) { below += textureSampleLevel(light, smooth_, s + vec2f(f32(k) * 0.022, 0.0), 0.0).a / 7.0; }
  let green = tint(0.545);
  let violet = tint(0.25);
  let rose = mix(violet, vec3f(1.0, 0.35, 0.55), 0.6);
  let lit = l.r + l.g;
  var col = mix(vec3f(0.010, 0.014, 0.040), vec3f(0.016, 0.050, 0.066), smoothstep(0.1, 1.0, uv.y)) * (1.0 - cfg.view.w);
  col += stars(uv * vec2f(1.6, 1.0), 46.0, 0.30) * vec3f(0.80, 0.88, 1.0) * exp(-lit * 2.0) * 0.8;
  // One light, two gases: a bright place gets brighter, not whiter.
  let high = l.g * 0.75;
  let hue = (green * l.r + mix(violet, rose, 0.25) * high) / max(l.r + high, 1e-4);
  col += hue * (1.0 - exp(-(l.r + high) * 1.05)) * 1.12;
  col += mix(vec3f(1.0), green, 0.45) * (1.0 - exp(-l.r * l.r * 0.12)) * 0.5 + rose * (1.0 - exp(-l.b * 0.6)) * 0.12;
  col += green * vec3f(0.55, 0.85, 1.0) * below * 0.16;
  if (cfg.step.w > 0.5) {
    let gap = textureSampleLevel(solid, smooth_, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0).g;
    col *= smoothstep(-0.002, 0.002, gap);
  }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(max(mix(vec3f(luma), col, cfg.look.w) * cfg.look.z, vec3f(0.0)), 0.0);
}
`;

export async function makeAurora(device, format = "rgba16float") {
  const shader = device.createShaderModule({ label: "Rideaux d'aurore", code: shaderCode });
  const errors = (await shader.getCompilationInfo()).messages.filter(m => m.type === "error");
  if (errors.length) throw new Error("aurora.wgsl: " + errors.map(e => `${e.lineNum}:${e.linePos} ${e.message}`).join("\n"));
  const kernel = entryPoint => device.createComputePipelineAsync({ label: entryPoint, layout: "auto", compute: { module: shader, entryPoint } });
  const add = { srcFactor: "one", dstFactor: "one" };
  const [foldPipeline, raisePipeline, skyPipeline] = await Promise.all([kernel("fold"), kernel("raise"),
    device.createRenderPipelineAsync({ label: "sky", layout: "auto", vertex: { module: shader, entryPoint: "vsSky" },
      fragment: { module: shader, entryPoint: "fsSky", targets: [{ format, blend: { color: add, alpha: add } }] } })]);

  const data = new Float32Array(44);
  let params, sampler, foldTex, foldViews, lightTex, lightView, enabled = false, current = 0, solidView = null;
  const bind = (pipeline, entries) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: entries.map(([binding, resource]) => ({ binding, resource })) });
  const texture = (label, size) => device.createTexture({ label, size, format: "rgba16float",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST });
  function allocate(columns) {
    if (lightTex?.width !== columns) {
      lightTex = texture("aurora light", [columns, 480]); // the old one may still serve this frame: left to the collector
      lightView = lightTex.createView();
    }
    if (params) return;
    params = device.createBuffer({ label: "aurora params", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
    foldTex = [texture("aurora folds 0", [640, 400]), texture("aurora folds 1", [640, 400])];
    foldViews = foldTex.map(t => t.createView());
  }

  function update(pass, velocityView, dyeView, solid, config, dt, time, reset, canvas, colors, solidActive) {
    const starts = !enabled;
    enabled = config.mode === 1 && config.neonCurtain === 1;
    if (!enabled) return;
    allocate(config.quality === "eco" ? 720 : 1440);
    solidView = solid;
    const aspect = canvas.width / canvas.height, seen = Math.min(1, 1.6 / aspect);
    data.set([dt, time, reset || starts ? 1 : 0, solidActive ? 1 : 0, aspect, config.tunnel ? (1 - seen) / 2 : 0, (config.phase ?? 0) / 360,
      config.transparent ? 1 : 0, config.curtainHeight ?? 1, config.curtainRays ?? 1, config.exposure ?? 1, config.saturation ?? 1]);
    data.set(colors, 12);
    device.queue.writeBuffer(params, 0, data);
    const base = [[0, { buffer: params }], [2, sampler]];
    if (dt > 0 || reset || starts) {
      pass.setPipeline(foldPipeline);
      pass.setBindGroup(0, bind(foldPipeline, [...base, [1, velocityView], [3, foldViews[current]], [4, foldViews[1 - current]]]));
      pass.dispatchWorkgroups(80, 50);
      current = 1 - current;
    }
    pass.setPipeline(raisePipeline);
    pass.setBindGroup(0, bind(raisePipeline, [...base, [3, foldViews[current]], [5, dyeView], [6, lightView]]));
    pass.dispatchWorkgroups(Math.ceil(lightTex.width / 64));
  }
  function draw(pass) {
    if (!enabled) return;
    pass.setPipeline(skyPipeline);
    pass.setBindGroup(0, bind(skyPipeline, [[0, { buffer: params }], [2, sampler], [7, lightView], [8, solidView]]));
    pass.draw(3);
  }
  // The grains shine in this light.
  const getLight = () => enabled ? lightView : null;
  const keep = () => enabled ? { gpu: [foldTex[current]], memo: { current } } : null;
  function recall(memo) { ({ current } = memo); }
  return { update, draw, getLight, isActive: () => enabled, keep, recall };
}
