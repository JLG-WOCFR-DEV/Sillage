// A creation in a file: the whole bench (world.save) with its scene, its light and its width. A file comes from outside, so it is checked before anything is touched.
import { materialIndex } from "./materials.js";
import { shapes } from "./shapes.js";
import { CUTS } from "./breaking.js";
import { KINDS } from "./water.js";
import { goodForm } from "./form.js";

const FORMAT = "etabli-creation", VERSION = 1, HEAVY = 30e6, BODIES = 1400, DROPS = 6000; // bytes, bodies, drops of each kind
const LISTS = { water: 10, steam: 6, embers: 8 }; // how many lists of the same length each kind of drop has

export const pack = state => JSON.stringify({ format: FORMAT, version: VERSION, savedAt: new Date().toISOString(), ...state });
export const fileName = (ending = "etabli.json", now = new Date()) => { const two = v => String(v).padStart(2, "0"); return `Etabli-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}h${two(now.getMinutes())}.${ending}`; };
export function keepFile(blob, name) { const link = document.createElement("a"), url = URL.createObjectURL(blob); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }

// Gives the state, or throws an error whose message is for the user.
export function unpack(text, scenes) {
  const broken = what => Error(`Fichier non ouvert : ${what}. Ta construction n’a pas changé.`);
  if (text.length > HEAVY) throw broken("il est trop gros");
  let data; try { data = JSON.parse(text); } catch { throw broken("il n’est pas lisible"); }
  if (data?.format !== FORMAT) throw broken("ce n’est pas une création de l’Établi");
  if (data.version !== VERSION) throw broken("il vient d’une version plus récente de l’Établi");
  const bad = broken("il est abîmé"), need = ok => { if (!ok) throw bad; }, real = v => typeof v === "number" && Math.abs(v) < 1e7, list = (v, most) => Array.isArray(v) && v.length <= most;
  const place = b => need(b && typeof b === "object" && real(b.x) && real(b.y) && real(b.angle) && Object.hasOwn(shapes, b.shape) && Object.hasOwn(materialIndex, b.material) && list([b.size].flat(), 6) && [b.size].flat().every(v => real(v) && Math.abs(v) <= 200) && (b.color === null || list(b.color, 3) && b.color.length === 3 && b.color.every(real)) && (b.cut == null || list(b.cut, CUTS) && b.cut.every(l => list(l, 3) && l.length === 3 && l.every(real))));
  need(list(data.bodies, BODIES) && list(data.links, BODIES) && list(data.chains, BODIES) && list(data.soft ?? [], BODIES));
  data.bodies.forEach(b => { place(b); need([b.vx, b.vy, b.spin].every(v => v === undefined || real(v))); need(b.flat == null || list(b.flat, 2) && b.flat.length === 2 && b.flat.every(v => real(v) && v >= 0 && v <= 1) && list(b.ink, 3) && b.ink.length === 3 && b.ink.every(real)); });
  for (const b of data.soft ?? []) { place(b); need(b.form === undefined || goodForm(b.form)); need(list(b.nodes, BODIES) && b.nodes.every(n => n && real(n.x) && real(n.y) && real(n.vx) && real(n.vy))); need(b.keep === undefined || list(b.keep, BODIES) && b.keep.length === b.nodes.length && b.keep.every((k, i) => Number.isInteger(k) && k > (i ? b.keep[i - 1] : -1))); }
  const many = data.bodies.length + (data.soft ?? []).reduce((sum, b) => sum + b.nodes.length, 0), one = (i, least) => Number.isInteger(i) && i >= least && i < many; need(many <= BODIES);
  for (const l of data.links) need(l && one(l.a, 0) && one(l.b, -1) && real(l.x) && real(l.y));
  for (const c of data.chains) need(c && real(c.length) && list(c.ends, 2) && c.ends.length === 2 && c.ends.every(e => e && one(e.item, -1) && real(e.x) && real(e.y)) && list(c.links, BODIES) && c.links.length && c.links.every(l => list(l, 20) && l.slice(0, 6).every(real)));
  for (const [key, most] of Object.entries(LISTS)) need(list(data[key], most) && data[key].length && data[key].every(a => list(a, DROPS) && a.length === data[key][0].length && a.every(real)));
  need(!data.water[5] || data.water[5].every(k => KINDS[k]));
  return { ...data, scene: Object.hasOwn(scenes, data.scene ?? "") ? data.scene : "vide", light: [0, 1, 2, 3].includes(data.light) ? data.light : 1, floor: data.floor !== false, width: real(data.width) ? Math.max(6, Math.min(60, data.width)) : 14, soft: data.soft ?? [] };
}
