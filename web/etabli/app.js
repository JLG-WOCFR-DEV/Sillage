// The workbench page: tools, scenes and the clock. Physics in world.js, picture in render.js.
import R from "./rapier.js";
import { bindEffects } from "../effects.js";
import { benchSounds } from "./sounds.js";
import { makeWorld, HEIGHT } from "./world.js";
import { makeRenderer } from "./render.js";
import { scenes, grain } from "./scenes.js";
import { shapes } from "./shapes.js";
import { hanging, SHORTEST, LONGEST } from "./chains.js";
import { materials, dyeOf } from "./materials.js";
import { pack, unpack, fileName, keepFile } from "./file.js";
import { picture, startFilm, finer, canFilm, LONGEST as LONGEST_FILM } from "./shot.js";
import { makeLabels } from "./labels.js";
import { image, buildPanel, qualities } from "./image.js";

const el = id => document.getElementById(id), canvas = el("canvas");
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const tools = [
  ["hand", "Main", "hand-grab", "Attrape un objet. Pour le tourner, clique dessus puis tire la poignée ronde (Maj : de 15 en 15 degrés). La molette tourne aussi ce qui flotte ou qui est fixe. Dans l’eau, brasse-la."], ["place", "Poser", "presets", "Clique pour poser. Glisse pour tourner l’objet. Le sable, l’eau, l’huile, le colorant et la poudre se versent."],
  ["chain", "Chaîne", "link", "Glisse du départ à l’arrivée, ou clique les deux points. Tire une pastille pour la déplacer, touche une chaîne pour la régler. La mèche brûle. Le fil porte le courant : relie les bornes d’une pile à une ampoule."], ["axle", "Axe", "center", "Clique sur un objet pour lui donner un axe. Choisis ensuite : libre, sens horaire, sens antihoraire ou fixe. Devant un moteur électrique, l’objet se fixe à son arbre."],
  ["lamp", "Lampe", "sun", "Clique sur un objet, un feu, un interrupteur, une plaque froide, un projecteur, un ventilateur ou une montgolfière pour l’allumer ou l’éteindre. Une mèche, un tonneau ou de la poudre prend feu."], ["erase", "Gomme", "eraser", "Glisse sur les objets et sur l’eau pour les retirer."]
];
const forms = { // name, drawing in a 24 px square, size from the slider
  box: ["Bloc", '<rect x="4" y="6" width="16" height="12"/>', s => [s, s * .62]], ball: ["Boule", '<circle cx="12" cy="12" r="8"/>', s => [s]],
  triangle: ["Triangle", '<path d="M12 3l9 16H3z"/>', s => [s * 1.2, 3], "polygon"], star: ["Étoile", '<path d="M12 2l3 6.6 7 .7-5.300 4.700 1.600 7L12 17.300 5.700 21l1.600-7L2 9.300l7-.7z"/>', s => [s * 1.2]],
  ring: ["Anneau", '<path fill-rule="evenodd" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 5a4 4 0 1 1 0 8 4 4 0 0 1 0-8z"/>', s => [s * 1.2]], plank: ["Planche", '<rect x="1" y="10" width="22" height="4"/>', s => [s * 3, .08], "box"],
  wheel: ["Roue à pales", '<path d="M11 2h2v7.600l5.400-5.400 1.400 1.400L14.400 11H22v2h-7.600l5.400 5.400-1.400 1.400L13 14.400V22h-2v-7.600l-5.400 5.400-1.400-1.400L9.600 13H2v-2h7.600L4.200 5.600l1.400-1.400L11 9.600z"/>', s => [s * 2.6, 8]],
  pan: ["Gamelle", '<path d="M2 6h3v10h14V6h3v13H2z"/>', s => [s * 2.6, s * 1.3]], lid: ["Couvercle", '<path d="M10 6h4v3h8v4H2V9h8zM4 14h2v3H4zM18 14h2v3h-2z"/>', s => [s * 2.6]],
  mould: ["Moule à gelée", '<path fill-rule="evenodd" d="M8 2h8l-2 4v3l2 3 2-4 4 6v7h-3v-6l-1.500-2-2 3.500L12 11l-3.500 3.500-2-3.500L5 13v6H2v-7l4-6 2 4 2-3V6z"/>', s => [s * 2.4, s * 1.8]],
  boiler: ["Cuve à vapeur", '<path fill-rule="evenodd" d="M8 2h2v5h4V2h2v5h6v14H2V7h6zM4 9v10h16V9z"/>', s => [s * 2.3, s * 1.4]], burner: ["Feu", '<path d="M12 2c.8 3.600 5 5.600 5 10a5 5 0 0 1-10 0c0-1.900.900-3.200 2-4.200.300 1.300.900 2 1.600 2.300C10.300 7.200 10.800 4.200 12 2zM3 19h18v3H3z"/>', s => [s * 2.2, s]],
  cooler: ["Plaque froide", '<path d="M11 2h2v3l2-1.500 1 1.600-3 2.200V11l3.300-1.900.300-3.600 1.900.200-.300 2.400 2.600-1.500 1 1.700-2.600 1.500 2.200 1-.8 1.700L16.300 11 13 13v3.700l3 2.200-1 1.600-2-1.500v3h-2v-3l-2 1.500-1-1.600 3-2.200V13l-3.300-2-3.300 1.500-.8-1.700 2.200-1L3.200 8.300l1-1.700 2.600 1.500-.300-2.400 1.900-.200.300 3.600L11 11V7.300L8 5.100l1-1.600L11 5z"/>', s => [s * 2.2, .12]],
  projector: ["Projecteur", '<path d="M2 8h9l4-3v14l-4-3H2zM17 6l5-2v2l-5 2zM17 11h6v2h-6zM17 16l5 2v2l-5-2z"/>', s => [s * 1.1, s * 1.15]], lens: ["Loupe", '<path d="M12 2c4.500 6 4.500 14 0 20-4.500-6-4.500-14 0-20z"/>', s => [s * 1.25]], prism: ["Prisme", '<path fill-rule="evenodd" d="M12 3l10 18H2zm0 4.200L5.400 19h13.200z"/>', s => [s * 2]],
  fan: ["Ventilateur", '<path d="M10 2h5v20h-5zM3 9h6v6H3zM17 6h5v1.500h-5zM17 11.200h6v1.500h-6zM17 16.500h5V18h-5z"/>', s => [s * .5, s * 1.4]],
  mirror: ["Miroir", '<path d="M3.500 18.700L17.700 4.500l1.800 1.800L5.300 20.500zM9 21l1.500-1.500 1.200 1.200-1.500 1.500zM13 17l1.500-1.500 1.200 1.200-1.500 1.500zM17 13l1.500-1.500 1.200 1.200-1.500 1.500z"/>', s => [s * 1.4], "mirror"],
  blade: ["Lame", '<path d="M12 1l2.500 6v9h-5V7zM8 17h8v6H8z"/>', s => [Math.max(.035, s * .09), s * 1.2]],
  sheet: ["Toile", '<path d="M2 5h3v3.200C8 13.500 16 13.500 19 8.200V5h3v5h-1.500C17 17.500 7 17.500 3.500 10H2z"/>', s => [s * 3.2]],
  keg: ["Tonneau de poudre", '<path fill-rule="evenodd" d="M6 2h12c2.700 6.500 2.700 13.500 0 20H6C3.300 15.500 3.300 8.500 6 2zm-.8 5l-.5 2h14.600l-.5-2zm-.5 8l.5 2h13.600l.5-2z"/>', s => [s * .72, s * .92]],
  balloon: ["Ballon", '<path d="M12 1.500c4.200 0 7 3.200 7 7.200 0 4.500-3.300 8.300-6 9.600l1.300 2.200h-1.500V23h-1.600v-2.500H9.700l1.300-2.200c-2.700-1.300-6-5.100-6-9.600 0-4 2.800-7.200 7-7.200z"/>', s => [s * .84]], aerostat: ["Montgolfière", '<path d="M12 1c4.800 0 8 3.300 8 7.400 0 3.200-2.600 5.600-5 7.600H9c-2.400-2-5-4.400-5-7.600C4 4.300 7.200 1 12 1zM8.500 18.500h7V23h-7z"/>', s => [s * 1.6]],
  cell: ["Pile", '<path fill-rule="evenodd" d="M2 7h17v3h3v4h-3v3H2zM11.500 8.500L7 12.600h3l-1 3 4.500-4.100h-3z"/>', s => [s * 1.05, s * .5]], bulb: ["Ampoule", '<path d="M12 2a7 7 0 0 1 4 12.700V17H8v-2.300A7 7 0 0 1 12 2zM8.500 18h7v2h-7zM10 21h4v1.500h-4z"/>', s => [s * .56]],
  switch: ["Interrupteur", '<path d="M2 15h4.200L17 7.500l1.200 1.700L9 15.600a2.600 2.600 0 0 1-3 1.400H2zM18 15h4v2h-4z"/>', s => [s * .84]], motor: ["Moteur ou dynamo", '<path fill-rule="evenodd" d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM7.500 16V8h2L12 12l2.500-4h2v8h-2v-4.500L12 15.300l-2.500-3.800V16z"/>', s => [s * .95]],
  coil: ["Électroaimant", '<path d="M9 1h6v3H9zM5 5h14v2.500H5zM5 8.800h14v2.500H5zM5 12.600h14v2.500H5zM5 16.400h14v2.500H5zM9 20h6v3H9z"/>', s => [s * .75, s * .95]], magnet: ["Aimant", '<path d="M4 3h5v9a3 3 0 0 0 6 0V3h5v9a8 8 0 0 1-16 0z"/>', s => [s * 1.3]],
  gear: ["Engrenage", '<path d="M10 2h4l.6 3 2.500 1 2.600-1.700 2 3.500-2 2.200v3.900l2 2.300-2 3.500-2.600-1.700-2.500 1-.6 3h-4l-.6-3-2.500-1-2.600 1.700-2-3.500 2-2.300V10l-2-2.200 2-3.500L6.900 6l2.500-1z"/>', s => [.2, Math.max(7, Math.round(s * 30))]]
};
const lights = [["Lampes de la scène", { lamps: 0, strength: .6 }], ["Chaud et froid", { lamps: 1, strength: .42 }], ["Plafond d’atelier", { lamps: 2, strength: .24 }], ["Lampe à la souris", { lamps: 3, strength: .7 }]];
const tints = [[.90, .22, .20], [.96, .52, .16], [.94, .80, .26], [.32, .74, .30], [.16, .66, .62], [.20, .44, .86], [.52, .30, .82]];
const inks = [["Rouge", [.95, .10, .12]], ["Jaune", [.98, .82, .06]], ["Vert", [.08, .74, .22]], ["Bleu", [.06, .20, .92]], ["Violet", [.55, .10, .85]], ["Noir", [.05, .05, .05]]];

let world, renderer, live = {}, W = 16, eye = { x: 0, y: 0, scale: .0125 }, tool = "hand", material = "plastic", form = "box", tint = 0, ink = 0, sceneKey = "engrenages", paused = false, light = 0;
let pointer = { x: 0, y: 0, down: false, inside: false, from: null, oldX: 0, oldY: 0 }, shown = 0, pictures = 0, slow = 0, stepMs = 0;

const effects = bindEffects("etabli.effects", () => !paused);
const sounds = benchSounds(effects);

const NARROW = 14; let least = NARROW; // metres: a creation made on a wider screen is shown whole
// The room is always 10 m high and at least `least` wide; a tall screen shows more air above.
function fit() {
  const w = innerWidth, h = innerHeight, ratio = Math.min(devicePixelRatio || 1, qualities.find(q => q[0] === image.quality)[2]), scale = Math.max(HEIGHT / h, least / w);
  renderer.resize(Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)));
  // On a tall screen the spare height goes first below the floor, behind the tools.
  const below = Math.min(h * scale - HEIGHT, 210 * scale);
  eye = { x: 0, y: HEIGHT + below - h * scale, scale: scale * h / Math.max(1, Math.round(h * ratio)), css: scale };
  return w * scale;
}
function open(key) {
  sounds.clear();
  sceneKey = key; least = NARROW; W = fit(); dropDraft(); world.clear();
  live = scenes[key].build(world, W) ?? {};
  light = scenes[key].light; el("light").value = light; el("scene").value = key;
  labels.show(live.labels); say(scenes[key].hint);
  try { history.replaceState(null, "", "#" + key); } catch {}
}
// A plain shape goes by its material: "Éponge", not "Bloc".
const labels = makeLabels(el("labels"), item => item.chain ? kinds.find(k => k[1] === kindOf(item.chain))[2] : { ...forms, box: null, ball: null, star: null, ring: null }[(item.soft ?? item).shape]?.[0] ?? (item.soft ?? item).material.name);
// The bench as it was left comes back after a visit to Sillage or a reload, for as long as the tab lives.
const KEPT = "etabli.bench.v7";
function keep() { try { sessionStorage.setItem(KEPT, JSON.stringify({ scene: sceneKey, light, least, ...world.save() })); } catch {} }
function takeBack() {
  let kept = null; try { kept = JSON.parse(sessionStorage.getItem(KEPT)); } catch {}
  const asked = [location.hash.slice(1), kept?.scene, "engrenages"].find(key => Object.hasOwn(scenes, key ?? ""));
  open(asked);
  if (kept?.scene !== asked) return;
  try { widen(kept.least); world.load(kept); light = kept.light; el("light").value = light; } catch (error) { console.warn("Établi : la scène gardée est illisible.", error); open(asked); }
}
function widen(metres = NARROW) { if (metres === least) return; least = metres; W = fit(); world.setRoom(W); }
// ---- A creation in a file.
function saveFile() {
  const name = fileName(); keepFile(new Blob([pack({ scene: sceneKey, light, width: Math.round(100 * world.edges.right) / 100, ...world.save() })], { type: "application/json" }), name); say(`Création enregistrée dans tes téléchargements : ${name}`);
}
async function openFile(file) {
  if (!file || pointer.down) return; const now = snap(), lit = light;
  const bring = (state, lamp) => { open(state.scene); widen(state.least); world.load(state); light = lamp; el("light").value = light; };
  try {
    const data = unpack(await file.text(), scenes);
    try { bring({ ...data, least: Math.max(NARROW, data.width) }, data.light); world.step(); } catch (error) { console.warn("Établi : fichier refusé.", error); bring(now, lit); throw Error("Fichier non ouvert : il est abîmé. Ta construction n’a pas changé."); }
    remember(now); say(`Création ouverte : ${file.name}. Annuler rend ta construction d’avant.`);
  } catch (error) { say(error.message); }
}
// ---- A picture or a film of the scene, without what the page draws over it.
let film = null;
async function takePicture() {
  const { width, height } = canvas, usual = eye, k = finer(canvas); let taken;
  renderer.resize(k * width, k * height); eye = { ...usual, scale: usual.scale / k };
  try { paint(performance.now(), true); taken = picture(canvas); } finally { renderer.resize(width, height); eye = usual; paint(performance.now()); }
  try { const name = fileName("png"); keepFile(await taken, name); say(`Image enregistrée dans tes téléchargements : ${name}`); } catch (error) { say(error.message); }
}
function toggleFilm() {
  if (film) { film.stop(); return; }
  if (!canFilm) { say("Ce navigateur ne sait pas enregistrer de vidéo."); return; }
  paint(performance.now(), true);
  try {
    const began = () => say(`La vidéo tourne. Le bouton rouge ou la touche V l’arrête. ${LONGEST_FILM} secondes au plus.`);
    film = startFilm(canvas, began, (blob, seconds, extension) => { film = null; showFilm(); if (!blob) { say("Aucune vidéo enregistrée."); return; } const name = fileName(extension); keepFile(blob, name); say(`Vidéo de ${Math.round(seconds)} s enregistrée dans tes téléchargements : ${name}`); });
  } catch (error) { console.warn("Établi : vidéo refusée.", error); say("La vidéo n’a pas pu démarrer."); }
  showFilm();
}
let clock = "";
function showFilm() {
  const at = film ? Math.floor(film.seconds) : 0, now = film?.waits ? "…" : film ? `${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}` : ""; if (now === clock) return;
  if (!now !== !clock) { const b = el("shot"), name = film ? "Arrêter la vidéo (V)" : "Garder une image ou une vidéo"; b.title = name; b.setAttribute("aria-label", name); b.classList.toggle("filming", !!film); b.querySelector("use").setAttribute("href", film ? "#i-stop" : "#i-camera"); }
  el("filmTime").textContent = clock = now;
}
// ---- Undo. Each action first keeps the whole bench as it is; undoing puts it back as it was just before the action.
const past = [], future = [], STEPS = 40;
let before = null, touched = false, series = { kind: "", at: 0 }; // before: the bench when the button went down; touched: this press changed something
const snap = () => ({ scene: sceneKey, least, ...world.save() });
function showUndo() { el("undo").disabled = !past.length; el("redo").disabled = !future.length; }
function remember(state = snap()) { past.push(state); if (past.length > STEPS) past.shift(); future.length = 0; series.kind = ""; showUndo(); }
// A slider or a wheel makes many small changes: those that follow each other within a second are one action.
function rememberSeries(kind) { const at = performance.now(); if (series.kind !== kind || at - series.at > 1000) remember(); series = { kind, at }; }
function endPress() {
  const { from, took } = pointer;
  if (before && (touched || took && from && Math.hypot(pointer.x - from.x, pointer.y - from.y) > .05)) remember(before);
  before = null; touched = pointer.took = false;
}
function travel(back) {
  const [from, to] = back ? [past, future] : [future, past];
  if (pointer.down || !from.length) return;
  to.push(snap()); const state = from.pop();
  if (state.scene !== sceneKey) open(state.scene); else dropDraft();
  sounds.clear(); widen(state.least); world.load(state, world.time); series.kind = ""; showUndo();
}
function change(key) { remember(); open(key); }
let hintTimer = 0;
function say(text) { el("hint").textContent = text; el("hint").classList.remove("gone"); clearTimeout(hintTimer); hintTimer = setTimeout(() => el("hint").classList.add("gone"), 6000); }

const poured = () => materials.find(m => m.key === material).poured;
function shapeNow() {
  const [, , size, real] = forms[form], shape = real ?? form, s = Number(el("size").value), dims = size(s), coloured = ["plastic", "ceramic", "rubber", "wax", "jelly", "foam"].includes(material);
  if (form === "projector") return { shape, size: dims, material: "steel", color: [.24, .25, .29], fixed: el("fixed").checked, beam: 1 };
  if (form === "fan") return { shape, size: dims, material: "steel", color: [.52, .56, .62], fixed: el("fixed").checked, beam: 1 };
  if (form === "blade") return { shape, size: dims, material: "steel", fixed: el("fixed").checked };
  if (form === "mirror") return { shape, size: dims, material: "steel", fixed: el("fixed").checked };
  if (form === "lens" || form === "prism") return { shape, size: dims, material: "glass", fixed: el("fixed").checked };
  if (form === "cooler") return { shape, size: dims, material: "steel", color: [.60, .68, .76], fixed: el("fixed").checked, chill: 1 };
  if (["cell", "switch", "motor", "coil", "magnet"].includes(form)) return { shape, size: dims, material: "steel", fixed: el("fixed").checked, beam: form === "switch" ? 1 : 0 };
  if (form === "bulb") return { shape, size: dims, material: "glass", color: [1, .80, .50], fixed: el("fixed").checked };
  if (form === "balloon") return { shape, size: dims, material: "rubber", density: .05, color: tints[tint] };
  if (form === "aerostat") return { shape, size: dims, material: "cloth", color: tints[tint], fixed: el("fixed").checked, fire: 1 };
  if (form === "sheet") return { shape, size: dims, material: "cloth", color: tints[tint], fixed: el("fixed").checked };
  if (form === "keg") return { shape, size: dims, material: "powder", fixed: el("fixed").checked };
  if (form === "burner") return { shape, size: dims, material: "steel", color: [.24, .25, .29], fixed: el("fixed").checked, fire: 1 };
  return { shape, size: dims, material, color: coloured && material !== "rubber" ? tints[tint] : null, fixed: el("fixed").checked, ...(form === "gear" ? { friction: .08 } : {}) };
}
function ghost() {
  if (tool !== "place" || poured() || !pointer.inside && !pointer.down) return null;
  const s = shapeNow(), made = shapes[s.shape](...s.size), m = materials.findIndex(q => q.key === s.material), at = pointer.from ?? pointer;
  return { x: at.x, y: at.y, angle: turned(), look: made.look, reach: made.reach, color: s.color ?? materials[m].color, kind: m, glow: 0 };
}
const turned = () => pointer.from && Math.hypot(pointer.x - pointer.from.x, pointer.y - pointer.from.y) > .15 ? Math.atan2(pointer.y - pointer.from.y, pointer.x - pointer.from.x) : 0;

function press() {
  // Lamps and axles are not for the links of a chain. A fuse can be lit.
  pointer.from = { x: pointer.x, y: pointer.y, item: world.at(pointer.x, pointer.y, .1, tool === "lamp" ? canLight : notLink) };
  before = snap(); touched = tool === "lamp" && !!pointer.from.item ;
  if (tool === "hand" && onKnob()) { knob.from = knob.item.body.rotation() - Math.atan2(pointer.y - knob.item.y, pointer.x - knob.item.x); touched = true; return; }
  if (tool === "hand") { world.grab(pointer.x, pointer.y); pointer.took = !!world.held; const b = pointer.from.item; knob = b && canTurn(b) ? { item: b } : null; }
  if (tool === "chain") pressChain();
  if (tool === "lamp" && !pointer.from.item && world.embers.powder) { world.embers.kindle(pointer.x, pointer.y, .15); touched = true; }
  if (tool === "lamp" && pointer.from.item) { const b = pointer.from.item.soft ?? pointer.from.item; if (b.material.quick) { if (b.burning) b.burning = 0; else world.powder.light(b, pointer.x, pointer.y); } else if (b.shape === "burner" || b.shape === "aerostat") b.fire = b.fire ? 0 : 1; else if (b.shape === "cooler") b.chill = b.chill ? 0 : 1; else if (b.shape === "projector" || b.shape === "fan" || b.shape === "switch") b.beam = b.beam ? 0 : 1; else b.glow = b.glow ? 0 : 5; if (b.glow && !b.material.quick && b.color[0] + b.color[1] + b.color[2] < .9) b.color = [1, .8, .5]; }
  if (tool === "axle" && pointer.from.item && !pointer.from.item.fixed) {
    const b = pointer.from.item, axle = world.axleOf(b), middle = b.body.translation(), chosenBefore = pinned; pinned = null; touched = true;
    // Round things turn on their middle; the others on the clicked point.
    const under = world.bodies.find(m => m.shape === "motor" && m !== b && Math.hypot(m.x - pointer.x, m.y - pointer.y) < m.look[1]), held = world.links.find(l => l.a === b && l.b?.shape === "motor");
    if (held) { world.unpin(held); say("L’objet a quitté l’arbre du moteur."); } else if (!axle && under) { world.hinge(b, under, under.x, under.y); say("L’objet tient à l’arbre du moteur électrique."); }
    else if (!axle) { const round = [1, 4, 5, 6].includes(b.look[0]); pinned = world.hinge(b, null, round ? middle.x : pointer.x, round ? middle.y : pointer.y); setTurn("free"); }
    // The first click on an axle shows what it does. The next ones change it.
    else if (axle !== chosenBefore) { pinned = axle; touched = false; say(turns[turnOf(axle)][1]); }
    else { pinned = axle; setTurn(b.soft ? "none" : { free: "right", right: "left", left: "fixed", fixed: "none" }[turnOf(axle)]); }
  }
}
// ---- The round handle that turns a body: `knob.item` is the last body touched by the hand, or a floating one under the pointer. `from`: while the handle is pulled, angle between the pointer and the body.
let knob = null; const KNOB = 13, AWAY = 30; // pixels: radius, distance from the edge of the body
const canTurn = item => !item.soft && !item.chain && item.material.key !== "sand", keepAngle = () => { const { item, from } = knob, angle = Math.atan2(pointer.y - item.y, pointer.x - item.x) + from, part = Math.PI / 12; return pointer.shift ? Math.round(angle / part) * part : angle; };
// Above the body, as it is turned, or on its other side when the page has no room there. Gives pixels of the page.
function knobAt() {
  const { item } = knob, a = item.body.rotation(), up = Math.max(...item.parts.flatMap(p => p.points ? p.points.map(q => -q[1]) : p.ball - p.y)), x = (item.x - eye.x) / eye.css, y = (item.y - eye.y) / eye.css, far = (Number.isFinite(up) ? up : item.reach) / eye.css + AWAY;
  const spot = way => [x + way * far * Math.sin(a), y - way * far * Math.cos(a)], free = ([px, py]) => px > 20 && py > 20 && px < innerWidth - 20 && py < innerHeight - 20;
  if (knob.from === undefined) knob.way = free(spot(1)) || !free(spot(-1)) ? 1 : -1;
  return { x, y, at: spot(knob.way) };
}
const inPage = () => [(pointer.x - eye.x) / eye.css, (pointer.y - eye.y) / eye.css];
function onKnob() { if (!knob || !world.bodies.includes(knob.item)) return false; const { at } = knobAt(), [x, y] = inPage(); return Math.hypot(at[0] - x, at[1] - y) < KNOB + 9; }
function showKnob() {
  if (knob && (tool !== "hand" || !world.bodies.includes(knob.item))) knob = null;
  if (tool !== "hand" || world.held?.item && world.held.item !== knob?.item) return "";
  const free = !pointer.down && pointer.inside && !onKnob(), over = free ? world.at(pointer.x, pointer.y, .1) : null; if (over?.floats && canTurn(over)) knob = { item: over };
  const cursor = knob && knob.from !== undefined ? "grabbing" : onKnob() ? "grab" : ""; if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  if (!knob) return "";
  const { x, y, at } = knobAt(), n = v => v.toFixed(1), degrees = ((Math.round(knob.item.body.rotation() * 180 / Math.PI) % 360) + 360) % 360;
  return `<path class="stem" d="M${n(x)} ${n(y)}L${n(at[0])} ${n(at[1])}"/><circle class="knob" cx="${n(at[0])}" cy="${n(at[1])}" r="${KNOB}"/><use href="#i-redo" x="${n(at[0] - 8)}" y="${n(at[1] - 8)}" width="16" height="16"/>${knob.from === undefined ? "" : `<text x="${n(at[0])}" y="${n(at[1] - KNOB - 8)}">${degrees}°</text>`}`;
}
// ---- Axles. `pinned`: the axle shown in the bar.
let pinned = null;
const turns = { free: ["Libre", "Axe libre : l’objet tourne quand on le pousse."], right: ["↻ Horaire", "Rotation dans le sens horaire."], left: ["↺ Antihoraire", "Rotation dans le sens antihoraire."], fixed: ["Fixe", "Axe fixe : l’objet ne tourne plus."], none: ["", "Axe retiré."] };
const turnOf = axle => axle.locked ? "fixed" : axle.speed > 0 ? "right" : axle.speed < 0 ? "left" : "free";
function setTurn(way) {
  const axle = pinned, speed = axle.pace ??= Math.abs(axle.speed) || 1.6;
  if (way === "none") { world.unpin(axle); pinned = null; } else if (way === "right" || way === "left") world.motor(axle, way === "right" ? speed : -speed, axle.strength || 200 * axle.a.body.mass());
  else world.rest(axle, way === "fixed");
  say(turns[way][1]);
}
function showAxles() {
  if (pinned && !world.links.includes(pinned)) pinned = null;
  el("axleBar").hidden = tool !== "axle"; if (tool !== "axle") return "";
  const now = pinned && turnOf(pinned);
  for (const b of el("axleBar").children) { b.disabled = !pinned || pinned.a.soft && !["free", "none"].includes(b.dataset.key); b.setAttribute("aria-pressed", String(b.dataset.key === now)); }
  return world.links.filter(l => !l.b && !l.a.chain).map(l => { const p = world.pinAt(l), x = ((p.x - eye.x) / eye.css).toFixed(1), y = ((p.y - eye.y) / eye.css).toFixed(1); return `${l === pinned ? `<circle cx="${x}" cy="${y}" r="8" fill="#fff3a7"/>` : ""}<text x="${x}" y="${y - 15}">${turns[turnOf(l)][0]}</text>`; }).join("");
}
function release() {
  const { from } = pointer;
  if (!from) return;
  if (tool === "place" && !poured()) { const made = world.add({ ...shapeNow(), x: from.x, y: from.y, angle: turned() }); if (made) {
    // A motor comes with a wheel on its shaft.
    if (form === "motor") { const wheel = world.add({ shape: "wheel", size: [2.1 * made.look[1], 6], material: "wood", x: from.x, y: from.y }); if (wheel) world.hinge(wheel, made, from.x, from.y); }
    touched = true; tint = (tint + 1) % tints.length; } else say("L’établi est plein : retire des objets avec la gomme."); }
  if (tool === "chain") releaseChain();
  endPress(); world.release(); pointer.from = null; if (knob) knob.from = undefined;
}
// ---- Chains. `draft`: the start of a chain that waits for its arrival. `chosen`: the chain shown in the bar. `moving`: the end that follows the pointer.
const notLink = item => !item.chain, canLight = item => !item.chain || item.chain.cord;
let draft = null, kind = "chain", chosen = null, moving = null;
const kindOf = chain => chain.wire ? "wire" : chain.cord ? "cord" : "chain", make = () => ({ cord: kind === "cord", wire: kind === "wire" });
// A wire goes to the terminal near the finger, even when the finger falls beside the body.
const terminalAt = (x, y) => { let best = null, near = Math.max(.2, 14 * eye.css); for (const item of world.bodies) for (const [px, py] of item.poles ?? []) { const p = world.chains.place({ item, x: px, y: py }), d = Math.hypot(p.x - x, p.y - y); if (d < near) { near = d; best = item; } } return best; };
const holderAt = (x, y) => (kind === "wire" && terminalAt(x, y)) || world.at(x, y, .1, notLink);
function dropDraft() { draft = null; moving = null; chosen = null; }
function pressChain() {
  const { x, y } = pointer;
  if (draft) return; // this press gives the arrival
  const reach = Math.max(.2, 20 * eye.css), end = (chosen && world.chains.endAt(x, y, reach, [chosen])) || world.chains.endAt(x, y, reach), link = world.at(x, y, .12, item => !!item.chain);
  // A terminal takes several wires: a drag from it starts a new one. To move a wire, first choose it with a click on it.
  const near = kind === "wire" ? holderAt(x, y) : null, fresh = kind === "wire" && terminalAt(x, y) && (!end || end.chain !== chosen);
  if (end && !fresh) { chosen = end.chain; kind = kindOf(chosen); moving = { ...end, x, y, started: false }; }
  else if (link && !fresh) { chosen = link.chain; kind = kindOf(chosen); }
  else { chosen = null; draft = { ...world.chains.hook(near || pointer.from.item, x, y, kind === "wire"), waits: false }; }
}
function dragChain() {
  if (moving && !world.chains.list.includes(moving.chain)) moving = null; // cut meanwhile
  if (!moving) return;
  // A simple click on an end only chooses the chain.
  if (!moving.started && Math.hypot(pointer.x - moving.x, pointer.y - moving.y) < .08) return;
  moving.started = true; world.chains.moveEnd(moving.chain, moving.which, pointer.x, pointer.y, paused);
}
function releaseChain() {
  dragChain();
  const { x, y } = pointer;
  if (moving) { if (moving.started) touched = true, world.chains.dropEnd(moving.chain, moving.which, holderAt(x, y), x, y, paused); moving = null; return; }
  if (!draft) return;
  const start = world.chains.place(draft), way = Math.hypot(x - start.x, y - start.y);
  if (way < SHORTEST) { if (draft.waits) draft = null; else { draft.waits = true; say("Clique maintenant le point d’arrivée. Échap annule."); } return; }
  const to = holderAt(x, y);
  chosen = world.chains.make({ ...start, item: draft.item }, { x, y, item: to === draft.item ? null : to }, make()); draft = null;
  if (chosen) touched = true; else say("L’établi est plein : retire des objets avec la gomme.");
  if (kind === "wire") chosen = null; // the next wire often starts where this one ends
}
function dropChain() { remember(); world.chains.remove(chosen); }
function chooseKind(key) { kind = key; if (chosen && kindOf(chosen) !== key) { remember(); world.chains.setKind(chosen, { cord: key === "cord", wire: key === "wire" ? 1 : 0 }); } }
function toggleEnd(which) {
  const end = chosen.ends[which], at = world.chains.endPlace(chosen, which); remember();
  world.chains.setFree(chosen, which, !end.free, end.free ? holderAt(at.x, at.y) : null);
}
let marks = "", bar = ""; const kinds = [["kindChain", "chain", "Chaîne"], ["kindCord", "cord", "Mèche"], ["kindWire", "wire", "Fil"]];
function showChains() {
  if (chosen && !world.chains.list.includes(chosen)) chosen = null;
  const on = tool === "chain", px = (x, y) => `${((x - eye.x) / eye.css).toFixed(1)} ${((y - eye.y) / eye.css).toFixed(1)}`, path = (list, name) => `<path class="${name}" d="M${list.map(p => px(...p)).join("L")}"/>`;
  const dot = (p, which, open, name) => { const [x, y] = px(p.x, p.y).split(" "), color = which ? "#ffb55e" : "#7fe3a1"; return `<circle cx="${x}" cy="${y}" r="8" fill="${color}"${open ? ` class="open" style="stroke:${color}"` : ""}/>${name ? `<text x="${x}" y="${y - 15}">${which ? "Arrivée" : "Départ"}</text>` : ""}`; };
  let now = showAxles() + showKnob();
  if (on) {
    if (chosen) now += path(world.chains.line(chosen), "chosen");
    for (const chain of world.chains.list) for (const which of [0, 1]) now += dot(world.chains.endPlace(chain, which), which, chain.ends[which].free, chain === chosen);
    if (draft) {
      const from = world.chains.place(draft), to = pointer, way = Math.hypot(to.x - from.x, to.y - from.y), item = holderAt(to.x, to.y);
      if (pointer.inside || pointer.down) now += path(hanging(from, to, way * ((!draft.item || draft.item.fixed) && (!item || item.fixed) ? 1.06 : 1)), "draft") + dot(to, 1, false, true);
      now += dot(from, 0, false, true);
    }
  }
  if (now !== marks) el("marks").innerHTML = marks = now;
  el("chainBar").hidden = !on; for (const id of ["chainStart", "chainEnd", "chainDelete"]) el(id).hidden = !chosen; el("chainLength").parentElement.hidden = !chosen;
  for (const [id, key] of kinds) el(id).setAttribute("aria-pressed", String(kind === key));
  if (!on || !chosen) { bar = ""; return; }
  const where = end => end.free ? "libre" : end.item ? "objet" : "mur", least = Math.ceil(world.chains.least(chosen) * 20) / 20, state = [...chosen.ends.map(where), chosen.wanted.toFixed(2), least].join();
  if (state === bar) return;
  bar = state;
  for (const [which, id, name] of [[0, "chainStart", "Départ"], [1, "chainEnd", "Arrivée"]]) { const end = chosen.ends[which], b = el(id); b.textContent = `${name} : ${where(end)}`; b.setAttribute("aria-pressed", String(!end.free)); b.title = end.free ? "Accrocher ce bout là où il est" : "Libérer ce bout"; }
  const slider = el("chainLength"); slider.min = least; slider.max = Math.max(12, Math.min(LONGEST, Math.ceil(chosen.wanted * 1.2))); slider.value = chosen.wanted; el("chainMetres").textContent = chosen.wanted.toFixed(1).replace(".", ",") + " m";
}
let pourClock = 0;
// What a held button does over time, once per physics step.
function hold() {
  const { x, y } = pointer, dx = x - pointer.oldX, dy = y - pointer.oldY;
  if (knob && knob.from !== undefined) world.aim(knob.item, keepAngle());
  else if (tool === "hand" && !world.held) for (const w of [world.water, world.heat, world.burning]) w.push(x, y, .5, dx / world.STEP * .5, dy / world.STEP * .5);
  if (tool === "erase") { const b = world.at(x, y, .04); if (b) { world.remove(b); touched = true; } for (const w of [world.water, world.heat, world.embers]) if (w.sweep((a, c) => Math.hypot(a - x, c - y) < .3)) touched = true; }
  if (tool === "place" && poured() && (pourClock += world.STEP) > .035) {
    pourClock = 0; touched = true;
    if (material === "sand" || material === "powder") effects.play("grain", .2, x / W, .84, .1);
    const j = () => (Math.random() - .5) * .3;
    if (material === "dye") world.water.add(x + .2 * j(), y, 0, 1.5, undefined, 0, ...dyeOf(inks[ink][1]).map(v => 9 * v));
    else if (material === "water" || material === "oil") { for (let i = 0; i < 3; i++) world.water.add(x + (i - 1) * .08 + j() * .05, y, 0, 2, undefined, material === "oil" ? 1 : 0); }
    else if (material === "powder") for (let i = 0; i < 7; i++) world.embers.pour(x + 1.2 * j(), y + .5 * j(), 0, 1);
    else for (let i = 0; i < 3; i++) world.add({ shape: "ball", size: [grain()], material: "sand", x: x + j(), y: y + .5 * j() });
  }
  pointer.oldX = x; pointer.oldY = y;
}
function tick() { live.update?.(world.time); if (pointer.from) hold(); world.step(); sounds.step(world); }

let last = 0, owed = 0;
document.addEventListener("visibilitychange", () => {
  last = 0; owed = 0;
  if (document.hidden) film?.stop(); // nothing is drawn any more: the film would freeze
  if (!document.hidden) { shown = performance.now(); pictures = 0; }
});
function draw(now) {
  requestAnimationFrame(draw);
  if (document.hidden) { last = 0; owed = 0; return; }
  const passed = last ? Math.min(.1, (now - last) / 1000) : 0; last = now;
  if (!paused) {
    owed += passed;
    const from = performance.now(); let n = 0;
    // Six steps at most: on a slow machine the scene slows down, it never piles up late work.
    while (owed >= world.STEP && n < 6) { tick(); owed -= world.STEP; n++; }
    if (owed >= world.STEP) owed = 0;
    stepMs += .05 * (performance.now() - from - stepMs);
  }
  if (!paused) world.water.settle(passed);
  showChains(); labels.step(world, eye, now);
  if (film) { paint(now, true); film.take(); showFilm(); }
  if (!film || ghost() || under()) paint(now);
  pictures++;
  if (now - shown > 500) { el("stats").textContent = `${Math.round(1000 * pictures / (now - shown))} IPS · ${world.bodies.filter(b => !b.node).length + world.soft.list.length} objets · ${world.water.count} gouttes${world.heat.count ? ` · ${world.heat.count} en vapeur` : ""}${world.embers.count ? ` · ${world.embers.count} ${world.embers.powder ? "grains" : "braises"}` : ""} · calcul ${stepMs.toFixed(1)} ms${renderer.gpuMs === null ? "" : ` · image ${renderer.gpuMs.toFixed(2)} ms`}`; shown = now; pictures = 0; }
}
// What the pointer is about to act on: it gets a yellow edge.
function under() {
  if (knob && (knob.from !== undefined || onKnob())) return knob.item;
  return (pointer.inside || pointer.down) && ["hand", "axle", "lamp", "erase", "chain"].includes(tool) ? world.held?.item ?? world.at(pointer.x, pointer.y, .1, tool === "lamp" ? canLight : ["axle", "chain"].includes(tool) ? notLink : null) : null;
}
function paint(now, clean = false) { // clean: only the scene, for a file
  const l = lights[light][1], wide = canvas.width * eye.scale, high = canvas.height * eye.scale;
  renderer.frame(world, { eye, light: { ...l, x: (pointer.x - eye.x) / wide, y: (pointer.y - eye.y) / high }, ghostOf: clean ? null : ghost(), marked: clean ? null : under(), ahead: paused ? 0 : owed, image, time: now / 1000 });
}

function choose(name) {
  endPress(); tool = name; world.release(); pointer.from = null; dropDraft();
  for (const b of el("tools").children) b.setAttribute("aria-pressed", String(b.dataset.key === name));
  el("options").hidden = name !== "place"; say(tools.find(t => t[0] === name)[3]);
}
function refresh() {
  for (const b of el("materials").children) b.setAttribute("aria-pressed", String(b.dataset.key === material));
  for (const b of el("shapes").children) b.setAttribute("aria-pressed", String(b.dataset.key === form));
  for (const b of el("inks").children) b.setAttribute("aria-pressed", String(b.dataset.key === String(ink)));
  el("inks").hidden = el("inkName").hidden = material !== "dye"; el("inkName").textContent = inks[ink][0]; el("shapes").hidden = poured(); el("size").parentElement.hidden = poured(); el("fixed").parentElement.hidden = poured();
}
function button(key, label, inside, title, act) { const b = document.createElement("button"); b.type = "button"; b.dataset.key = key; b.title = title; b.setAttribute("aria-label", label); b.innerHTML = inside; b.onclick = act; return b; }
function pause(on = !paused) { if (on) sounds.clear(); paused = on; el("pause").setAttribute("aria-pressed", String(on)); el("pause").innerHTML = icon(on ? "play" : "pause"); el("pause").setAttribute("aria-label", on ? "Lecture" : "Pause"); }
function oneStep() { pause(true); tick(); tick(); world.water.settle(2 * world.STEP); }
function showImage(on) { el("image").hidden = !on; el("imageButton").setAttribute("aria-expanded", String(on)); el("imageButton").setAttribute("aria-pressed", String(on)); }

function buildPage() {
  el("tools").append(...tools.map(([key, name, picture, hint], i) => button(key, name, `${icon(picture)}<span class="word">${name}</span>`, `${name} (${i + 1}) : ${hint}`, () => choose(key))));
  el("materials").append(...materials.filter(m => !m.hidden).sort((a, b) => !!a.poured - !!b.poured).map(m => button(m.key, m.name, `<i style="background:rgb(${m.color.map(v => Math.round(255 * v))})"></i><span class="word">${m.name}</span>`, m.name, () => { material = m.key; refresh(); })));
  el("shapes").append(...Object.entries(forms).map(([key, [name, path]]) => button(key, name, `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`, name, () => { form = key; refresh(); })));
  el("inks").append(...inks.map(([name, color], i) => button(String(i), "Colorant " + name.toLowerCase(), `<i style="background:rgb(${color.map(v => Math.round(255 * v))})"></i><span class="word">${name}</span>`, name, () => { ink = i; refresh(); })));
  el("scene").append(...Object.entries(scenes).map(([key, s]) => new Option(s.name, key))); el("light").append(...lights.map(([name], i) => new Option(name, i)));
  el("scene").onchange = e => { change(e.target.value); canvas.focus(); }; el("light").onchange = e => { light = Number(e.target.value); canvas.focus(); };
  el("pause").onclick = () => pause(); el("step").onclick = oneStep; el("reset").onclick = () => change(sceneKey); el("undo").onclick = () => travel(true); el("redo").onclick = () => travel(false);
  el("saveFile").onclick = saveFile; el("openFile").onclick = () => el("file").click(); el("file").onchange = e => { openFile(e.target.files[0]); e.target.value = ""; };
  // While a film runs, the button stops it instead of opening its menu.
  el("shot").onclick = e => { if (film) { e.preventDefault(); toggleFilm(); canvas.focus(); } };
  for (const [id, act] of [["shotPicture", takePicture], ["shotFilm", toggleFilm]]) el(id).onclick = () => { el("shotMenu").hidePopover(); act(); canvas.focus(); };
  addEventListener("dragover", e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }); addEventListener("drop", e => { if (e.dataTransfer.files.length) { e.preventDefault(); openFile(e.dataTransfer.files[0]); } });
  const read = e => { pointer.x = eye.x + e.clientX * eye.css; pointer.y = eye.y + e.clientY * eye.css; pointer.inside = true; pointer.shift = e.shiftKey; world.move(pointer.x, pointer.y); if (pointer.down) dragChain(); if (paused && pointer.down && knob && knob.from !== undefined) world.turn(knob.item, keepAngle() - knob.item.body.rotation()); };
  canvas.onpointerdown = e => { if (e.button || pointer.down) return; canvas.setPointerCapture(e.pointerId); read(e); pointer.id = e.pointerId; pointer.oldX = pointer.x; pointer.oldY = pointer.y; pointer.down = true; press(); };
  canvas.onpointermove = e => { if (!pointer.down || e.pointerId === pointer.id) read(e); };
  canvas.onpointerup = e => { if (e.pointerId !== pointer.id) return; read(e); release(); pointer.down = false; };
  canvas.onpointercancel = () => { if (moving?.started) releaseChain(); endPress(); dropDraft(); world.release(); pointer.from = null; pointer.down = false; if (knob) knob.from = undefined; };
  canvas.onpointerleave = () => { pointer.inside = false; };
  canvas.onwheel = e => {
    const over = tool === "hand" ? world.held?.item ?? world.at(pointer.x, pointer.y, .1) : null;
    if (over?.floats || over?.fixed && canTurn(over)) { e.preventDefault(); if (!pointer.down) rememberSeries("turn"); world.turn(over, Math.sign(e.deltaY) * .04); }
    if (tool !== "place") return; e.preventDefault(); const s = el("size"); s.value = Number(s.value) - Math.sign(e.deltaY) * .04; };
  canvas.oncontextmenu = e => e.preventDefault();
  addEventListener("keydown", e => {
    if (e.key === "Escape") { showImage(false); draft = null; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && "zy".includes(e.key.toLowerCase())) { e.preventDefault(); travel(e.key.toLowerCase() === "z" && !e.shiftKey); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && "so".includes(e.key.toLowerCase())) { e.preventDefault(); if (e.key.toLowerCase() === "s") saveFile(); else el("file").click(); return; }
    if (e.target.matches("input,select") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === " " && !e.target.matches("button")) { e.preventDefault(); pause(); } else if (e.key === "ArrowRight") oneStep(); else if (e.key.toLowerCase() === "r") change(sceneKey);
    else if (e.key.toLowerCase() === "p") { if (!e.repeat) takePicture(); } else if (e.key.toLowerCase() === "v") { if (!e.repeat) toggleFilm(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && chosen) dropChain();
    else if (tools[Number(e.key) - 1]) choose(tools[Number(e.key) - 1][0]);
  });
  // The scene keeps its content: only the sides move.
  addEventListener("resize", () => { W = fit(); world.setRoom(W); });
  for (const [id, key] of kinds) el(id).onclick = () => chooseKind(key);
  for (const b of el("axleBar").children) b.onclick = () => { remember(); setTurn(b.dataset.key); canvas.focus(); };
  el("chainStart").onclick = () => toggleEnd(0); el("chainEnd").onclick = () => toggleEnd(1); el("chainDelete").onclick = dropChain;
  el("chainLength").oninput = e => { rememberSeries("length"); world.chains.setLength(chosen, Number(e.target.value), paused); };
  buildPanel(el("image"), () => { W = fit(); }); el("imageButton").onclick = () => showImage(el("image").hidden);
  addEventListener("pagehide", keep);
  choose("hand"); refresh(); showUndo();
}
function fail(reason) { el("reason").textContent = reason; el("failure").hidden = false; }

try {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw Error("Ce navigateur ne propose pas WebGPU. Chrome ou Edge à jour conviennent.");
  const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has("timestamp-query") ? ["timestamp-query"] : [] });
  device.addEventListener("uncapturederror", e => console.error(e.error.message));
  device.lost.then(info => { if (info.reason !== "destroyed") fail("La carte graphique s’est arrêtée. Recharge la page."); });
  [renderer] = await Promise.all([makeRenderer(device, canvas), R.init()]);
  world = makeWorld(R, { impact: sounds.impact });
  buildPage();
  takeBack();
  window.__etabli = { world, image, get live() { return live; }, renderer, open, choose, scenes, get gpuMs() { return renderer.gpuMs; }, get stepMs() { return stepMs; }, pick: (m, f) => { material = m; form = f ?? form; refresh(); }, pause };
  requestAnimationFrame(draw);
} catch (error) { console.error(error); fail(error.message); }
