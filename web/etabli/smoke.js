// Smoke and steam as a gas that flows, on the graphics card. The puffs of burning.js and heat.js stay the physics: they say where smoke is born, where it goes and when it ends.
// Here the gas follows them, and makes its own swirls: speed on one grid, matter on a grid twice as fine. Steam ends with the puffs; smoke goes on alone, rises while it is warm, and rolls under the ceiling. Both cover exactly what the screen shows, so a place on the screen is the same place on the grids.
import { SURFACE } from "./water.js";

const STEP = 1 / 60, ROUNDS = 20, FINE = 1 / 64, LARGEST = 1440, MOST = 4600, FLOATS = 12; // FINE: metres of one cell of matter

const shader = /* wgsl */ `
struct Setting { size: vec2f, dt: f32, time: f32, keep: f32, ground: f32, cell: f32, closed: f32, ends: f32, none1: f32, none2: f32, none3: f32 } // size: metres; keep: 0 forgets everything; ground: height of the floor from 0 to 1; cell: metres of a cell of speed; closed: 1 when the room has walls and a ceiling; ends: part of the smoke that goes each second
struct Puff { place: vec4f, way: vec4f, stuff: vec4f } // x, y, radius, radius where it is born · speed, how much it is still there, how much it pulls · smoke per second, dark part, heat
@group(0) @binding(0) var<uniform> setting: Setting;
@group(0) @binding(1) var smooth_: sampler;
@group(0) @binding(2) var<storage, read> puffs: array<Puff>;
@group(0) @binding(3) var speed: texture_2d<f32>;
@group(0) @binding(4) var matter: texture_2d<f32>;
@group(0) @binding(5) var guide: texture_2d<f32>;
@group(0) @binding(6) var born: texture_2d<f32>;
@group(0) @binding(7) var solid: texture_2d<f32>;
@group(0) @binding(8) var flow: texture_2d<f32>; // what flows out of each cell, how it turns, 1 in a body
@group(0) @binding(9) var press: texture_2d<f32>;
@group(0) @binding(12) var drops: texture_2d<f32>; // the liquids, as the picture draws them
@group(0) @binding(10) var soft: texture_storage_2d<rgba16float, write>;
@group(0) @binding(11) var hard: texture_storage_2d<r32float, write>;

fn hash(p: vec2f) -> f32 { var q = fract(vec3f(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
fn noise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), u.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), u.x), u.y);
}
fn at(t: texture_2d<f32>, uv: vec2f) -> vec4f { return textureSampleLevel(t, smooth_, uv, 0.0); }
fn inside(uv: vec2f) -> f32 { return step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0); }
fn body(uv: vec2f) -> f32 { return max(step(0.4, at(solid, uv).r), step(setting.ground, uv.y)); }
// The edges of the screen are the walls and the ceiling: one cell of them. What comes from beyond comes from just inside.
fn wall(uv: vec2f) -> f32 { let one = setting.closed * setting.cell / setting.size; return max(body(uv), f32(uv.x < one.x || uv.x > 1.0 - one.x || uv.y < one.y)); }
fn within(uv: vec2f) -> vec2f { let one = 1.5 * setting.cell / setting.size; return select(uv, vec2f(clamp(uv.x, one.x, 1.0 - one.x), max(uv.y, one.y)), setting.closed > 0.5); }
fn smoky(m: vec4f) -> f32 { return smoothstep(0.01, 0.06, m.g / max(m.r, 1e-3)); } // 0 for steam, which has no dark part

// ---- The puffs on the grid of speed.
struct Spot { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) i: u32 }
struct Two { @location(0) guide: vec4f, @location(1) born: vec4f }
@vertex fn vsSpot(@builtin(vertex_index) n: u32, @builtin(instance_index) i: u32) -> Spot {
  let c = vec2f(f32(n & 1u), f32(n >> 1u)) * 2.0 - 1.0; let p = puffs[i].place; let q = (p.xy + c * p.z) / setting.size;
  return Spot(vec4f(q.x * 2.0 - 1.0, 1.0 - 2.0 * q.y, 0.0, 1.0), c, i);
}
@fragment fn fsSpot(s: Spot) -> Two {
  let p = puffs[s.i]; let r2 = dot(s.at, s.at); let w = max(1.0 - r2, 0.0); let near = p.place.z / p.place.w; let b = max(1.0 - r2 * near * near, 0.0);
  return Two(vec4f(p.way.xy * p.way.w, p.way.w, p.way.z) * w * w, vec4f(p.stuff.x, p.stuff.x * p.stuff.y, p.stuff.z, p.stuff.x * step(0.01, p.stuff.y)) * b * b);
}

// ---- Speed: carried by itself, pulled by the puffs, lifted by the heat, and stirred.
fn stir(p: vec2f) -> f32 { return noise(p * 1.9 + vec2f(0.0, 0.7 * setting.time)) + 0.42 * noise(p * 4.6 + vec2f(11.0, 1.1 * setting.time)) + 0.16 * noise(p * 10.0 + vec2f(5.0, 1.9 * setting.time)); }
@compute @workgroup_size(8, 8) fn carry(@builtin(global_invocation_id) id: vec3u) {
  let many = textureDimensions(speed); if (any(id.xy >= many)) { return; }
  let i = vec2i(id.xy); let one = 1.0 / vec2f(many); let uv = (vec2f(id.xy) + 0.5) * one; let last = vec2i(many) - 1;
  if (wall(uv) > 0.5 || setting.keep < 0.5) { textureStore(soft, i, vec4f(0.0)); return; }
  let source = within(uv - setting.dt * at(speed, uv).xy / setting.size); var v = at(speed, source).xy * inside(source);
  let g = at(guide, uv); let m = at(matter, uv); let some = smoothstep(0.0, 0.5, m.r); let alone = smoky(m) * smoothstep(0.0, 0.05, m.r);
  v *= exp(-mix(0.35, 0.15, alone) * setting.dt);
  if (g.z > 1e-4) { v += (g.xy / g.z - v) * (1.0 - exp(-3.2 * min(g.z, 1.0) * setting.dt)); } else { v *= exp(-mix(1.2, 0.1, alone) * setting.dt); }
  // Flames lift it hard, then its own warmth does. Cold smoke is a little heavy, and comes down in folds.
  v.y -= (1.5 * min(m.b, 1.5) + 1.7 * min(m.a, 1.0) - 0.08 * min(m.r, 1.5) * alone) * setting.dt;
  let p = uv * setting.size; let e = 0.02; let s = stir(p);
  v += vec2f(stir(p + vec2f(0.0, e)) - s, s - stir(p + vec2f(e, 0.0))) / e * 0.85 * some * setting.dt;
  // Small swirls die on a grid: give them back what they lose.
  let turn = textureLoad(flow, i, 0).y;
  let slope = vec2f(abs(textureLoad(flow, min(i + vec2i(1, 0), last), 0).y) - abs(textureLoad(flow, max(i - vec2i(1, 0), vec2i(0)), 0).y), abs(textureLoad(flow, min(i + vec2i(0, 1), last), 0).y) - abs(textureLoad(flow, max(i - vec2i(0, 1), vec2i(0)), 0).y));
  let n = slope / (length(slope) + 0.02); v += vec2f(n.y, -n.x) * clamp(turn, -0.6, 0.6) * 9.0 * some * setting.dt;
  textureStore(soft, i, vec4f(clamp(v, vec2f(-9.0), vec2f(9.0)), 0.0, 0.0));
}
@compute @workgroup_size(8, 8) fn measure(@builtin(global_invocation_id) id: vec3u) {
  let many = textureDimensions(speed); if (any(id.xy >= many)) { return; }
  let i = vec2i(id.xy); let last = vec2i(many) - 1;
  let l = textureLoad(speed, max(i - vec2i(1, 0), vec2i(0)), 0).xy; let r = textureLoad(speed, min(i + vec2i(1, 0), last), 0).xy; let u = textureLoad(speed, max(i - vec2i(0, 1), vec2i(0)), 0).xy; let d = textureLoad(speed, min(i + vec2i(0, 1), last), 0).xy;
  textureStore(soft, i, vec4f(0.5 * (r.x - l.x + d.y - u.y), 0.5 * (r.y - l.y - d.x + u.x), wall((vec2f(id.xy) + 0.5) / vec2f(many)), 0.0));
}
// Pressure of a neighbour: none in the open, the same against a body.
fn pushOf(i: vec2i, own: f32, many: vec2i) -> f32 { if (i.x < 0 || i.y < 0 || i.x >= many.x || i.y >= many.y) { return 0.0; } return select(textureLoad(press, i, 0).r, own, textureLoad(flow, i, 0).z > 0.5); }
@compute @workgroup_size(8, 8) fn relax(@builtin(global_invocation_id) id: vec3u) {
  let many = vec2i(textureDimensions(press)); let i = vec2i(id.xy); if (any(i >= many)) { return; }
  let own = textureLoad(press, i, 0).r * setting.keep;
  textureStore(hard, i, vec4f(0.25 * (pushOf(i - vec2i(1, 0), own, many) + pushOf(i + vec2i(1, 0), own, many) + pushOf(i - vec2i(0, 1), own, many) + pushOf(i + vec2i(0, 1), own, many) - textureLoad(flow, i, 0).x), 0.0, 0.0, 0.0));
}
@compute @workgroup_size(8, 8) fn release(@builtin(global_invocation_id) id: vec3u) {
  let many = vec2i(textureDimensions(press)); let i = vec2i(id.xy); if (any(i >= many)) { return; }
  let own = textureLoad(press, i, 0).r; let push = 0.5 * vec2f(pushOf(i + vec2i(1, 0), own, many) - pushOf(i - vec2i(1, 0), own, many), pushOf(i + vec2i(0, 1), own, many) - pushOf(i - vec2i(0, 1), own, many));
  textureStore(soft, i, vec4f((textureLoad(speed, i, 0).xy - push) * (1.0 - textureLoad(flow, i, 0).z), 0.0, 0.0));
}

// ---- Matter: smoke, its dark part, heat. Read with a sharp curve, so that thin threads stay thin.
fn sharp(uv: vec2f, many: vec2f) -> vec4f {
  let p = uv * many - 0.5; let base = floor(p); let f = p - base; let a = f * (-0.5 + f * (1.0 - 0.5 * f)); let b = 1.0 + f * f * (-2.5 + 1.5 * f); let c = f * (0.5 + f * (2.0 - 1.5 * f)); let d = f * f * (-0.5 + 0.5 * f);
  let mid = b + c; let x = array<vec2f, 3>((base - 0.5) / many, (base + 0.5 + c / mid) / many, (base + 2.5) / many); let w = array<vec2f, 3>(a, mid, d); var sum = vec4f(0.0);
  for (var j = 0; j < 3; j++) { for (var k = 0; k < 3; k++) { sum += w[k].x * w[j].y * at(matter, vec2f(x[k].x, x[j].y)); } }
  let q = (base + 0.5) / many; let o = 1.0 / many; let s = at(matter, q); let t = at(matter, q + vec2f(o.x, 0.0)); let u = at(matter, q + vec2f(0.0, o.y)); let v = at(matter, q + o);
  return clamp(sum, min(min(s, t), min(u, v)), max(max(s, t), max(u, v)));
}
@compute @workgroup_size(8, 8) fn drift(@builtin(global_invocation_id) id: vec3u) {
  let many = textureDimensions(matter); if (any(id.xy >= many)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(many); let half_ = uv - 0.5 * setting.dt * at(speed, uv).xy / setting.size; let source = within(uv - setting.dt * at(speed, half_).xy / setting.size);
  // It also spreads a little: smoke is softer than ink.
  var m = mix(sharp(source, vec2f(many)), at(matter, source), 0.30) * inside(source) * setting.keep;
  // Born in rags, not in discs.
  let p = uv * setting.size; let rag = smoothstep(0.25, 0.85, noise(p * 9.0 + vec2f(0.0, 5.0 * setting.time)) * 0.65 + 0.5 * noise(p * 21.0 + vec2f(3.0, 8.0 * setting.time)));
  m += at(born, uv) * setting.dt * 2.0 * rag;
  // Steam stays as long as the puffs that brought it, smoke as long as asked. Its flames cool at once, its warmth in some seconds.
  let there = smoothstep(0.0, 0.35, at(guide, uv).w); let steam = mix(1.9, 0.16, there); let fade = mix(steam, min(steam, setting.ends * (1.0 + m.r)), smoky(m)) + 5.0 * body(uv) + 20.0 * smoky(m) * step(${SURFACE}, at(drops, uv).r); // no smoke under water
  m *= exp(-(vec4f(0.0, 0.0, 3.4, 0.10) + fade) * setting.dt);
  textureStore(soft, vec2i(id.xy), min(m, vec4f(6.0)));
}
// ---- Light in the smoke: how much smoke stands before the workshop light, and the glow of the fire below.
@compute @workgroup_size(8, 8) fn shine(@builtin(global_invocation_id) id: vec3u) {
  let many = textureDimensions(speed); if (any(id.xy >= many)) { return; }
  let uv = (vec2f(id.xy) + 0.5) / vec2f(many); let way = vec2f(-0.52, -0.85) / setting.size; var before = 0.0; var far = 0.03 + 0.03 * hash(vec2f(id.xy)); var glow = 0.0; var all = 0.0;
  for (var k = 0; k < 12; k++) { let long = 0.035 + 0.012 * f32(k); before += at(matter, uv + way * far).r * long; far += long; }
  for (var k = 0; k < 16; k++) { let a = 2.39996 * f32(k); let r = 0.62 * sqrt((f32(k) + 0.5) / 16.0); let w = exp(-3.0 * r); glow += w * at(matter, uv + (vec2f(cos(a), sin(a)) * r + vec2f(0.0, 0.22)) / setting.size).b; all += w; }
  textureStore(soft, vec2i(id.xy), vec4f(before, glow / all, 0.0, 0.0));
}`;

export async function makeSmoke(device) {
  const module = device.createShaderModule({ label: "etabli smoke", code: shader }), plus = { color: { dstFactor: "one" }, alpha: { dstFactor: "one" } };
  const names = ["carry", "measure", "relax", "release", "drift", "shine"], [splat, ...made] = await Promise.all([
    device.createRenderPipelineAsync({ label: "etabli:smoke spots", layout: "auto", vertex: { module, entryPoint: "vsSpot" }, fragment: { module, entryPoint: "fsSpot", targets: [{ format: "rgba16float", blend: plus }, { format: "rgba16float", blend: plus }] }, primitive: { topology: "triangle-strip" } }),
    ...names.map(entryPoint => device.createComputePipelineAsync({ label: "etabli:smoke " + entryPoint, layout: "auto", compute: { module, entryPoint } }))]), pipes = Object.fromEntries(names.map((n, i) => [n, made[i]]));
  const setting = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), puffs = device.createBuffer({ size: MOST * FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const data = new Float32Array(MOST * FLOATS), sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  let textures = [], views = null, groups = null, size = null, count = 0, last = 0, owed = 0, quiet = 1e9, enough = 3, fed = false, forget = true;

  // `w`, `h`: metres that the screen shows. `solid`, `drops`: the pictures of the bodies and of the liquids.
  function resize(w, h, solid, drops) {
    if (!size || Math.abs(size.w - w) > 1e-3 || Math.abs(size.h - h) > 1e-3) renew(w, h);
    bind(solid, drops);
  }
  function renew(w, h) {
    for (const t of textures) t.destroy();
    const cell = Math.max(FINE, w / LARGEST, h / LARGEST), small = [Math.ceil(w / cell / 2), Math.ceil(h / cell / 2)], fine = small.map(v => 2 * v); textures = []; size = { w, h, small, fine };
    const make = (many, format = "rgba16float", more = 0) => { const t = device.createTexture({ size: many, format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | more }); textures.push(t); return t.createView(); };
    views = { speed: make(small), speedB: make(small), guide: make(small, undefined, GPUTextureUsage.RENDER_ATTACHMENT), born: make(small, undefined, GPUTextureUsage.RENDER_ATTACHMENT), flow: make(small), press: make(small, "r32float"), pressB: make(small, "r32float"), light: make(small) };
    views.matter = make(fine, undefined, GPUTextureUsage.COPY_DST); size.matter = textures.at(-1); views.matterB = make(fine, undefined, GPUTextureUsage.COPY_SRC); size.matterB = textures.at(-1);
    forget = true;
  }
  // Only the picture of the bodies changed: finer pixels, same room. The smoke stays.
  function bind(solid, drops) {
    const group = (pipe, list) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: Object.entries(list).map(([binding, resource]) => ({ binding: Number(binding), resource: resource instanceof GPUBuffer ? { buffer: resource } : resource })) }), v = views;
    groups = { splat: group(splat, { 0: setting, 2: puffs }), carry: group(pipes.carry, { 0: setting, 1: sampler, 3: v.speed, 4: v.matter, 5: v.guide, 7: solid, 8: v.flow, 10: v.speedB }), measure: group(pipes.measure, { 0: setting, 1: sampler, 3: v.speedB, 7: solid, 10: v.flow }),
      relax: [[v.press, v.pressB], [v.pressB, v.press]].map(([a, b]) => group(pipes.relax, { 0: setting, 8: v.flow, 9: a, 11: b })), release: group(pipes.release, { 3: v.speedB, 8: v.flow, 9: v.press, 10: v.speed }),
      drift: group(pipes.drift, { 0: setting, 1: sampler, 3: v.speed, 4: v.matter, 5: v.guide, 6: v.born, 7: solid, 12: drops, 10: v.matterB }), shine: group(pipes.shine, { 0: setting, 1: sampler, 3: v.speed, 4: v.matter, 10: v.light }) };
  }
  // `there`: how much of it is left; `born`: smoke it gives each second, inside `core` metres.
  function puff(x, y, r, core, vx, vy, there, born, dark, hot, pull = 1) { if (count < MOST) data.set([x, y, r, core, vx, vy, there, pull, born, dark, hot, 0], FLOATS * count++); fed = true; }
  // Something that moves drags the smoke around it, and brings none.
  function sweep(x, y, r, vx, vy) { if (still() || count >= MOST) return; data.set([x, y, r, r, vx, vy, 0, 1, 0, 0, 0, 0], FLOATS * count++); }
  const still = () => !fed && quiet > enough;
  // `lasts`: from 0, smoke goes with its puffs, to 1, it stays for minutes. `now`: time of the workbench. It goes back when a scene starts again: the smoke is forgotten. Gives the seconds the picture is late.
  function step(encoder, eye, floor, now, lasts) {
    const ends = 1.9 * Math.pow(.01, lasts); enough = 3 + 4 / ends; // seconds without a puff before the gas stops
    if (now < last || now > last + 1) forget = true;
    owed = forget ? STEP : Math.min(owed + now - last, 2 * STEP); quiet = fed ? 0 : quiet + Math.max(0, now - last); fed = false; last = now;
    const rounds = Math.floor(owed / STEP + 1e-6); if (!rounds || quiet > enough && !forget) { if (quiet > enough) owed = 0; count = 0; return owed; }
    owed -= rounds * STEP;
    for (let i = 0; i < count; i++) { data[FLOATS * i] -= eye.x; data[FLOATS * i + 1] -= eye.y; }
    device.queue.writeBuffer(setting, 0, new Float32Array([size.w, size.h, STEP, now % 1000, forget ? 0 : 1, floor ? (9.88 - eye.y) / size.h : 9, size.w / size.small[0], floor ? 1 : 0, ends, 0, 0, 0])); if (count) device.queue.writeBuffer(puffs, 0, data, 0, FLOATS * count);
    const spots = encoder.beginRenderPass({ colorAttachments: [views.guide, views.born].map(view => ({ view, loadOp: "clear", storeOp: "store" })) });
    if (count) { spots.setPipeline(splat); spots.setBindGroup(0, groups.splat); spots.draw(4, count); } spots.end();
    for (let k = 0; k < rounds; k++) {
      const pass = encoder.beginComputePass(), run = (name, many, bind = groups[name]) => { pass.setPipeline(pipes[name]); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(Math.ceil(many[0] / 8), Math.ceil(many[1] / 8)); };
      run("carry", size.small); run("measure", size.small); for (let j = 0; j < ROUNDS; j++) run("relax", size.small, groups.relax[j & 1]);
      run("release", size.small); run("drift", size.fine); pass.end();
      encoder.copyTextureToTexture({ texture: size.matterB }, { texture: size.matter }, size.fine);
    }
    const light = encoder.beginComputePass(); light.setPipeline(pipes.shine); light.setBindGroup(0, groups.shine); light.dispatchWorkgroups(Math.ceil(size.small[0] / 8), Math.ceil(size.small[1] / 8)); light.end();
    forget = false; count = 0; return owed;
  }
  return { resize, puff, sweep, step, get size() { return size; }, get views() { return views; } };
}
