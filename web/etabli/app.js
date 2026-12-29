// The workbench page: tools, scenes and the clock. Physics in world.js, picture in render.js.
import R from "./rapier.js";
import { makeWorld, HEIGHT } from "./world.js";
import { makeRenderer } from "./render.js";
import { scenes } from "./scenes.js";
import { shapes } from "./shapes.js";
import { materials } from "./materials.js";
import { image, buildPanel, qualities } from "./image.js";

const el = id => document.getElementById(id), canvas = el("canvas");
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const tools = [
  ["hand", "Main", "hand-grab", "Attrape un objet. Dans l’eau, brasse-la."], ["place", "Poser", "presets", "Clique pour poser. Glisse pour tourner l’objet. Le sable et l’eau se versent."],
  ["chain", "Chaîne", "link", "Glisse d’un point à un autre. Elle s’accroche aux objets, ou au mur du fond."], ["axle", "Axe", "center", "Clique sur un objet : axe, puis moteur, puis libre."],
  ["lamp", "Lampe", "sun", "Clique sur un objet pour l’allumer ou l’éteindre."], ["erase", "Gomme", "eraser", "Glisse sur les objets et sur l’eau pour les retirer."]
];
const forms = { // name, drawing in a 24 px square, size from the slider
  box: ["Bloc", '<rect x="4" y="6" width="16" height="12"/>', s => [s, s * .62]], ball: ["Boule", '<circle cx="12" cy="12" r="8"/>', s => [s]],
  triangle: ["Triangle", '<path d="M12 3l9 16H3z"/>', s => [s * 1.2, 3], "polygon"], star: ["Étoile", '<path d="M12 2l3 6.6 7 .7-5.300 4.700 1.600 7L12 17.300 5.700 21l1.600-7L2 9.300l7-.7z"/>', s => [s * 1.2]],
  ring: ["Anneau", '<path fill-rule="evenodd" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5a4 4 0 1 1 0 8 4 4 0 0 1 0-8z"/>', s => [s * 1.2]], plank: ["Planche", '<rect x="1" y="10" width="22" height="4"/>', s => [s * 3, .08], "box"],
  wheel: ["Roue à pales", '<path d="M11 2h2v7.600l5.400-5.400 1.400 1.400L14.400 11H22v2h-7.600l5.400 5.400-1.400 1.400L13 14.400V22h-2v-7.600l-5.400 5.400-1.400-1.400L9.600 13H2v-2h7.600L4.200 5.600l1.400-1.400L11 9.600z"/>', s => [s * 2.6, 8]],
  gear: ["Engrenage", '<path d="M10 2h4l.6 3 2.500 1 2.600-1.700 2 3.500-2 2.200v3.900l2 2.300-2 3.500-2.600-1.700-2.500 1-.6 3h-4l-.6-3-2.500-1-2.600 1.700-2-3.500 2-2.300V10l-2-2.200 2-3.500L6.900 6l2.500-1z"/>', s => [.2, Math.max(7, Math.round(s * 30))]]
};
const lights = [["Lampes de la scène", { lamps: 0, strength: .6 }], ["Chaud et froid", { lamps: 1, strength: .42 }], ["Plafond d’atelier", { lamps: 2, strength: .24 }], ["Lampe à la souris", { lamps: 3, strength: .7 }]];
const tints = [[.90, .22, .20], [.96, .52, .16], [.94, .80, .26], [.32, .74, .30], [.16, .66, .62], [.20, .44, .86], [.52, .30, .82]];

let world, renderer, live = {}, W = 16, eye = { x: 0, y: 0, scale: .0125 }, tool = "hand", material = "plastic", form = "box", tint = 0, sceneKey = "engrenages", paused = false, light = 0;
let pointer = { x: 0, y: 0, down: false, inside: false, from: null, oldX: 0, oldY: 0 }, shown = 0, pictures = 0, slow = 0, stepMs = 0;

// The room is always 10 m high and at least 14 m wide; a tall screen shows more air above.
function fit() {
  const w = innerWidth, h = innerHeight, ratio = Math.min(devicePixelRatio || 1, qualities.find(q => q[0] === image.quality)[2]), scale = Math.max(HEIGHT / h, 14 / w);
  renderer.resize(Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)));
  // On a tall screen the spare height goes first below the floor, behind the tools.
  const below = Math.min(h * scale - HEIGHT, 210 * scale);
  eye = { x: 0, y: HEIGHT + below - h * scale, scale: scale * h / Math.max(1, Math.round(h * ratio)), css: scale };
  return w * scale;
}
function open(key) {
  sceneKey = key; W = fit(); world.clear();
  live = scenes[key].build(world, W) ?? {};
  light = scenes[key].light; el("light").value = light; el("scene").value = key;
  el("labels").replaceChildren(...(live.labels ?? []).map(l => { const s = document.createElement("span"); s.textContent = l.text; return s; }));
  placeLabels(); say(scenes[key].hint);
  try { history.replaceState(null, "", "#" + key); } catch {}
}
function placeLabels() { (live.labels ?? []).forEach((l, i) => { const s = el("labels").children[i]; s.style.left = (l.x - eye.x) / eye.css + "px"; s.style.top = (l.y - eye.y) / eye.css + "px"; }); }
// The bench as it was left comes back after a visit to Sillage or a reload, for as long as the tab lives.
const KEPT = "etabli.bench.v1";
function keep() { try { sessionStorage.setItem(KEPT, JSON.stringify({ scene: sceneKey, light, ...world.save() })); } catch {} }
function takeBack() {
  let kept = null; try { kept = JSON.parse(sessionStorage.getItem(KEPT)); } catch {}
  const asked = [location.hash.slice(1), kept?.scene, "engrenages"].find(key => Object.hasOwn(scenes, key ?? ""));
  open(asked);
  if (kept?.scene !== asked) return;
  try { world.load(kept); light = kept.light; el("light").value = light; } catch (error) { console.warn("Établi : la scène gardée est illisible.", error); open(asked); }
}
let hintTimer = 0;
function say(text) { el("hint").textContent = text; el("hint").classList.remove("gone"); clearTimeout(hintTimer); hintTimer = setTimeout(() => el("hint").classList.add("gone"), 6000); }

const poured = () => materials.find(m => m.key === material).poured;
function shapeNow() {
  const [, , size, real] = forms[form], shape = real ?? form, s = Number(el("size").value), dims = size(s), coloured = ["plastic", "ceramic", "rubber"].includes(material);
  return { shape, size: dims, material, color: coloured && material !== "rubber" ? tints[tint] : null, fixed: el("fixed").checked, ...(form === "gear" ? { friction: .08 } : {}) };
}
function ghost() {
  if (tool !== "place" || poured() || !pointer.inside && !pointer.down) return null;
  const s = shapeNow(), made = shapes[s.shape](...s.size), m = materials.findIndex(q => q.key === material), at = pointer.from ?? pointer;
  return { x: at.x, y: at.y, angle: turned(), look: made.look, reach: made.reach, color: s.color ?? materials[m].color, kind: m, glow: 0 };
}
const turned = () => pointer.from && Math.hypot(pointer.x - pointer.from.x, pointer.y - pointer.from.y) > .15 ? Math.atan2(pointer.y - pointer.from.y, pointer.x - pointer.from.x) : 0;

function press() {
  pointer.from = { x: pointer.x, y: pointer.y, item: world.at(pointer.x, pointer.y, .1) };
  if (tool === "hand") world.grab(pointer.x, pointer.y);
  if (tool === "lamp" && pointer.from.item) { const b = pointer.from.item; b.glow = b.glow ? 0 : 5; if (b.glow && b.color[0] + b.color[1] + b.color[2] < .9) b.color = [1, .8, .5]; }
  if (tool === "axle" && pointer.from.item && !pointer.from.item.fixed) {
    const b = pointer.from.item, axle = world.axleOf(b), middle = b.body.translation();
    // Round things turn on their middle; the others on the clicked point.
    if (!axle) { const round = [1, 4, 5, 6].includes(b.look[0]); world.hinge(b, null, round ? middle.x : pointer.x, round ? middle.y : pointer.y); }
    else if (!axle.speed) world.motor(axle, 1.6, 200 * b.body.mass()); else world.unpin(axle);
  }
}
function release() {
  const { from } = pointer;
  if (!from) return;
  if (tool === "place" && !poured()) { if (world.add({ ...shapeNow(), x: from.x, y: from.y, angle: turned() })) tint = (tint + 1) % tints.length; else say("L’établi est plein : retire des objets avec la gomme."); }
  if (tool === "chain" && Math.hypot(pointer.x - from.x, pointer.y - from.y) > .4) { const to = world.at(pointer.x, pointer.y, .1); world.chain(from.x, from.y, pointer.x, pointer.y, { from: from.item, to: to === from.item ? null : to }); }
  world.release(); pointer.from = null;
}
let pourClock = 0;
// What a held button does over time, once per physics step.
function hold() {
  const { x, y } = pointer, dx = x - pointer.oldX, dy = y - pointer.oldY;
  if (tool === "hand" && !world.held) world.water.push(x, y, .5, dx / world.STEP * .5, dy / world.STEP * .5);
  if (tool === "erase") { const b = world.at(x, y, .04); if (b) world.remove(b); world.water.sweep((a, c) => Math.hypot(a - x, c - y) < .3); }
  if (tool === "place" && poured() && (pourClock += world.STEP) > .035) {
    pourClock = 0;
    const j = () => (Math.random() - .5) * .3;
    if (material === "water") { for (let i = 0; i < 3; i++) world.water.add(x + (i - 1) * .08 + j() * .05, y, 0, 2); }
    else world.add({ shape: "ball", size: [.055 + .025 * Math.random()], material: "sand", x: x + j(), y });
  }
  pointer.oldX = x; pointer.oldY = y;
}
function tick() { live.update?.(world.time); if (pointer.from) hold(); world.step(); }

let before = 0, owed = 0;
function draw(now) {
  requestAnimationFrame(draw);
  const passed = Math.min(.1, (now - before) / 1000 || 0); before = now;
  if (!paused) {
    owed += passed;
    const from = performance.now(); let n = 0;
    // Six steps at most: on a slow machine the scene slows down, it never piles up late work.
    while (owed >= world.STEP && n < 6) { tick(); owed -= world.STEP; n++; }
    if (owed >= world.STEP) owed = 0;
    stepMs += .05 * (performance.now() - from - stepMs);
  }
  if (!paused) world.water.settle(passed);
  paint(now);
  pictures++;
  if (now - shown > 500) { el("stats").textContent = `${Math.round(1000 * pictures / (now - shown))} IPS · ${world.bodies.length} objets · ${world.water.count} gouttes · calcul ${stepMs.toFixed(1)} ms${renderer.gpuMs === null ? "" : ` · image ${renderer.gpuMs.toFixed(2)} ms`}`; shown = now; pictures = 0; }
}
function paint(now) {
  const seen = pointer.inside || pointer.down, marked = seen && ["hand", "axle", "lamp", "erase", "chain"].includes(tool) ? world.held?.item ?? world.at(pointer.x, pointer.y, .1) : null;
  const l = lights[light][1], wide = canvas.width * eye.scale, high = canvas.height * eye.scale;
  renderer.frame(world, { eye, light: { ...l, x: (pointer.x - eye.x) / wide, y: (pointer.y - eye.y) / high }, ghostOf: ghost(), marked, ahead: paused ? 0 : owed, image, time: now / 1000 });
}

function choose(name) {
  tool = name; world.release(); pointer.from = null;
  for (const b of el("tools").children) b.setAttribute("aria-pressed", String(b.dataset.key === name));
  el("options").hidden = name !== "place"; say(tools.find(t => t[0] === name)[3]);
}
function refresh() {
  for (const b of el("materials").children) b.setAttribute("aria-pressed", String(b.dataset.key === material));
  for (const b of el("shapes").children) b.setAttribute("aria-pressed", String(b.dataset.key === form));
  el("shapes").hidden = poured(); el("size").parentElement.hidden = poured(); el("fixed").parentElement.hidden = poured();
}
function button(key, label, inside, title, act) { const b = document.createElement("button"); b.type = "button"; b.dataset.key = key; b.title = title; b.setAttribute("aria-label", label); b.innerHTML = inside; b.onclick = act; return b; }
function pause(on = !paused) { paused = on; el("pause").setAttribute("aria-pressed", String(on)); el("pause").innerHTML = icon(on ? "play" : "pause"); el("pause").setAttribute("aria-label", on ? "Lecture" : "Pause"); }
function oneStep() { pause(true); tick(); tick(); world.water.settle(2 * world.STEP); }
function showImage(on) { el("image").hidden = !on; el("imageButton").setAttribute("aria-expanded", String(on)); el("imageButton").setAttribute("aria-pressed", String(on)); }

function buildPage() {
  el("tools").append(...tools.map(([key, name, picture, hint], i) => button(key, name, `${icon(picture)}<span class="word">${name}</span>`, `${name} (${i + 1}) : ${hint}`, () => choose(key))));
  el("materials").append(...materials.map(m => button(m.key, m.name, `<i style="background:rgb(${m.color.map(v => Math.round(255 * v))})"></i><span class="word">${m.name}</span>`, m.name, () => { material = m.key; refresh(); })));
  el("shapes").append(...Object.entries(forms).map(([key, [name, path]]) => button(key, name, `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`, name, () => { form = key; refresh(); })));
  el("scene").append(...Object.entries(scenes).map(([key, s]) => new Option(s.name, key))); el("light").append(...lights.map(([name], i) => new Option(name, i)));
  el("scene").onchange = e => { open(e.target.value); canvas.focus(); }; el("light").onchange = e => { light = Number(e.target.value); canvas.focus(); };
  el("pause").onclick = () => pause(); el("step").onclick = oneStep; el("reset").onclick = () => open(sceneKey);
  const read = e => { pointer.x = eye.x + e.clientX * eye.css; pointer.y = eye.y + e.clientY * eye.css; pointer.inside = true; world.move(pointer.x, pointer.y); };
  canvas.onpointerdown = e => { if (e.button || pointer.down) return; canvas.setPointerCapture(e.pointerId); read(e); pointer.id = e.pointerId; pointer.oldX = pointer.x; pointer.oldY = pointer.y; pointer.down = true; press(); };
  canvas.onpointermove = e => { if (!pointer.down || e.pointerId === pointer.id) read(e); };
  canvas.onpointerup = e => { if (e.pointerId !== pointer.id) return; read(e); release(); pointer.down = false; };
  canvas.onpointercancel = () => { world.release(); pointer.from = null; pointer.down = false; };
  canvas.onpointerleave = () => { pointer.inside = false; };
  canvas.onwheel = e => { if (tool !== "place") return; e.preventDefault(); const s = el("size"); s.value = Number(s.value) - Math.sign(e.deltaY) * .04; };
  canvas.oncontextmenu = e => e.preventDefault();
  addEventListener("keydown", e => {
    if (e.key === "Escape") showImage(false);
    if (e.target.matches("input,select") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " && !e.target.matches("button")) { e.preventDefault(); pause(); } else if (e.key === "ArrowRight") oneStep(); else if (e.key.toLowerCase() === "r") open(sceneKey);
    else if (tools[Number(e.key) - 1]) choose(tools[Number(e.key) - 1][0]);
  });
  // The scene keeps its content: only the sides move.
  addEventListener("resize", () => { W = fit(); world.setRoom(W); placeLabels(); });
  buildPanel(el("image"), () => { W = fit(); }); el("imageButton").onclick = () => showImage(el("image").hidden);
  addEventListener("pagehide", keep);
  choose("hand"); refresh();
}
function fail(reason) { el("reason").textContent = reason; el("failure").hidden = false; }

try {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw Error("Ce navigateur ne propose pas WebGPU. Chrome ou Edge à jour conviennent.");
  const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has("timestamp-query") ? ["timestamp-query"] : [] });
  device.addEventListener("uncapturederror", e => console.error(e.error.message));
  device.lost.then(info => { if (info.reason !== "destroyed") fail("La carte graphique s’est arrêtée. Recharge la page."); });
  [renderer] = await Promise.all([makeRenderer(device, canvas), R.init()]);
  world = makeWorld(R);
  buildPage();
  takeBack();
  window.__etabli = { world, image, get live() { return live; }, renderer, open, choose, scenes, get gpuMs() { return renderer.gpuMs; }, get stepMs() { return stepMs; }, pick: (m, f) => { material = m; form = f ?? form; refresh(); }, pause };
  requestAnimationFrame(draw);
} catch (error) { console.error(error); fail(error.message); }
