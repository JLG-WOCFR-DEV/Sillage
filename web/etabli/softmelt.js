// Jelly that melts. Each ball of the body (soft.js) that is hot enough gives its matter back, drop by drop, and shrinks meanwhile; an empty ball goes away. The drops are a thick syrup.
// Syrup that has cooled and lies still sets again: its drops become one jelly, with the outline they had, so a mould gives it its shape.
// In warm water the jelly dissolves instead: it leaves water with its colour. Syrup that falls into water does the same.
import { COLD } from "./heat.js";
import { DROP } from "./water.js";
import { formOf } from "./form.js";
import { dyeOf, materials } from "./materials.js";

const TICK = .1, AIR = .08, INSIDE = .03, SLIM = .55, DYE = 3, SHINE = 1.3, SYRUP = 4; // seconds between two looks; share of its heat that a ball gives to the air each second; share of a difference of heat that two close balls exchange in one look; share of its radius that a ball loses before it goes; strength of the colour in water, and how much brighter the syrup is than the jelly, which light goes through; its kind of drop in water.js
const JELLY = materials.find(m => m.key === "jelly");

const LOOK = .5, SET = 31, CALM = .12, CLOSE = 1.6 * .08, THICK = 5, LEAST = 20, WIDEST = 4.5, REST = 4, FLAT = .22, FADE = .3; // to set: seconds between two looks, degrees, metres per second, metres between two neighbours, neighbours of a drop inside the syrup (a thin film stays syrup), least drops, most metres, seconds without a new drop, least mean thickness in metres (syrup would seep through a thinner jelly), seconds for the picture to go from syrup to jelly

export function makeSoftMelt({ soft, water, melting, bodies, room }) {
  let clock = 0, pause = 0, resting = []; const owed = [0, 0]; // syrup and coloured water that do not make a whole drop yet
  function pour(b, body, drops) {
    const wet = b.doused > 1 ? 1 : 0, { at, kind } = body.material.melts, tint = wet ? dyeOf(body.color).map(v => DYE * v) : body.color.map(v => SHINE * v); owed[wet] += drops;
    while (owed[wet] >= 1) { // from its upper half: below may be a wall
      const a = -3.142 * Math.random(), r = .6 * b.look[1]; if (!water.add(b.x + r * Math.cos(a), b.y + r * Math.sin(a), b.vx, b.vy, at + 5, wet ? 0 : kind, ...tint)) return; owed[wet]--; }
  }
  function slim(b, body) {
    const r = body.ball * (1 - SLIM * b.char); if (Math.abs(r - b.look[1]) < .02 * body.ball) return;
    b.body.collider(0).setRadius(r); b.look = [1, r, 0, 0]; b.reach = r; b.parts = [{ ...b.parts[0], ball: r, reach: r }]; b.edge = b.weight = undefined;
  }
  function dissolve() {
    for (let i = 0; i < water.count; i++) if (water.oil[i] === SYRUP) {
      let wet = 0, thick = 0; water.around(water.x[i], water.y[i], .13, j => { if (j !== i) water.oil[j] ? thick++ : wet++; });
      if (wet > 2 && wet > thick && Math.random() < .2) water.dissolve(i, dyeOf(water.dye.map(d => Math.min(1, d[i] / SHINE))).map(v => DYE * v));
    }
  }
  // Metres from a place to the nearest solid, negative inside, among `list`.
  function wallFrom(list) {
    const { left, right, ground } = room();
    return (x, y) => {
      let far = Math.min(x - left, right - x, ground - y);
      for (const b of list) { const dx = x - b.x, dy = y - b.y; if (Math.hypot(dx, dy) > b.reach + far) continue; const u = dx * b.cos + dy * b.sin, v = dy * b.cos - dx * b.sin; for (const p of b.parts) far = Math.min(far, p.ball ? Math.hypot(u - p.x, v - p.y) - p.ball : Math.max(...p.edges.map(e => u * e[0] + v * e[1] - e[2]))); }
      return far;
    };
  }
  function set() {
    const { x, y, vx, vy, heat, oil } = water, grid = new Map(), key = (a, b) => a * 65536 + b, cell = i => [Math.floor(x[i] / CLOSE) + 1000, Math.floor(y[i] / CLOSE) + 1000], all = [];
    for (let i = 0; i < water.count; i++) if (oil[i] === SYRUP) { all.push(i); const k = key(...cell(i)); grid.has(k) ? grid.get(k).push(i) : grid.set(k, [i]); }
    if (all.length < LEAST) return;
    const near = i => { const [a, b] = cell(i), out = []; for (let v = b - 1; v <= b + 1; v++) for (let u = a - 1; u <= a + 1; u++) for (const j of grid.get(key(u, v)) ?? []) if (j !== i && Math.hypot(x[j] - x[i], y[j] - y[i]) < CLOSE) out.push(j); return out; };
    const seen = new Set(), taken = [], before = resting; resting = [];
    for (const first of all) {
      if (seen.has(first) || near(first).length < THICK) continue;
      const group = [first]; seen.add(first);
      for (const i of group) { const beside = near(i); if (beside.length >= THICK) for (const j of beside) if (!seen.has(j)) { seen.add(j); group.push(j); } }
      if (group.length < LEAST) continue;
      let hot = 0, fast = 0, most = 0; for (const i of group) { hot += heat[i] / group.length; most = Math.max(most, heat[i]); fast += (vx[i] ** 2 + vy[i] ** 2) / group.length; }
      if (hot > SET || most > SET + 6 || fast > CALM * CALM) continue;
      const cx = group.reduce((s, i) => s + x[i], 0) / group.length, cy = group.reduce((s, i) => s + y[i], 0) / group.length, old = before.find(o => Math.abs(o.n - group.length) < 2 && Math.hypot(o.x - cx, o.y - cy) < .1), since = (old?.since ?? -LOOK) + LOOK; resting.push({ n: old?.n ?? group.length, x: cx, y: cy, since }); if (since < REST) continue;
      const wide = Math.max(...group.map(i => Math.hypot(x[i] - cx, y[i] - cy))) + .3; if (group.length * DROP < FLAT * 2 * (wide - .3)) continue;
      const made = formOf(group.map(i => [x[i], y[i]]), wallFrom(bodies.filter(b => Math.hypot(b.x - cx, b.y - cy) < b.reach + wide)), WIDEST); if (!made) continue;
      const body = soft.make({ ...made, shape: "lump", material: "jelly", color: water.dye.map(d => Math.min(1, group.reduce((s, i) => s + d[i], 0) / group.length / SHINE)) }, JELLY); if (!body) continue;
      for (const b of body.nodes) b.hot = hot; body.fresh = 1;
      taken.push(...group); soft.lose(body, []); // what a wall parts is two jellies
    }
    if (taken.length) water.take(taken);
  }
  function step(dt) {
    for (const b of soft.list) if (b.fresh > 0) b.fresh -= dt / FADE;
    if ((pause += dt) > LOOK) { pause = 0; if (water.oils) set(); }
    if ((clock += dt) < TICK) return; clock = 0; if (water.oils) dissolve();
    for (const body of [...soft.list]) {
      const m = body.material.melts; if (!m) continue;
      const { nodes, groups, drops } = body, dead = []; let moved = false;
      for (const b of nodes) melting.conduct(b);
      nodes.forEach((b, i) => {
        b.hot += (COLD - b.hot) * AIR * TICK;
        for (const k of groups[i]) if (k < i) { const o = nodes[k], given = INSIDE * (b.hot - o.hot); b.hot -= given; o.hot += given; }
      });
      nodes.forEach((b, i) => {
        if (b.hot > m.at) { const part = Math.min(1 - b.char, (b.hot - m.at) * b.store / (drops * DROP * m.fusion)); b.hot = m.at; b.char += part; moved = true; pour(b, body, part * drops); if (b.char > .99) dead.push(i); }
        slim(b, body);
      });
      if (moved && !dead.length) { body.still = 0; if (body.asleep) for (const b of nodes) if (!b.fixed) b.body.wakeUp(); }
      // What the last balls still held goes with them.
      if (dead.length) for (const b of soft.lose(body, dead)) pour(b, body, (1 - b.char) * drops);
    }
  }
  return { step, clear() { clock = pause = 0; resting = []; owed.fill(0); } };
}
