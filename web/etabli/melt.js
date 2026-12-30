// What melts and what sets. Ice, wax and plastic have the same cells as a body that burns (cells.js): heat takes them away where it comes in, and each lost part leaves as liquid drops.
// The other way round, drops cold enough hold together: they become a body, or the body they touch grows. One drop gives one drop back.
import { COLD } from "./heat.js";
import { DROP, KINDS } from "./water.js";
import { makeCells, pieces, nearestCell } from "./cells.js";
import { shapes } from "./shapes.js";

const TICK = .1, SIDE = .05, HALF = 23, CRUMB = 5, MOST = 70, NEAR = .1; // SIDE: metres of a cell of a new body; HALF: most cells from its middle to its edge; CRUMB: fewer cells than that melt at once; MOST: new bodies
const AIR = .02, TOUCH = .3, PLATE = 1.2, FREEZER = -60; // heat for one degree of difference, each second: from the air to a cell at the edge, between two bodies that touch, from a cold plate; degrees of a cold plate

export function makeMelt({ world, water, bodies, add, remove, reshape, divide, at }) {
  let clock = 0; const owed = KINDS.map(() => 0); // melted matter that does not make a whole drop yet
  const cellsOf = item => item.cells ??= makeCells(item.parts, shapes[item.spec.shape](...[item.spec.size].flat()).parts, item.seed);
  // Drops that a whole cell gives, and heat that it takes to melt it.
  const inCell = item => { const c = item.cells; return item.stock / Math.max(.01, c.sum ??= c.left.reduce((s, v) => s + v, 0)); };
  // Heat that enters a body at a place of its own frame. Below its melting point it warms the whole body; then it melts the nearest cells.
  function enter(item, x, y, heat) {
    const { at: point } = item.material.melts; item.hot += heat / item.store; if (item.node) return; // softmelt.js does the rest
    if (item.hot <= point) return;
    const more = (item.hot - point) * item.store, c = cellsOf(item), a = Math.floor((x - c.x0) / c.sx), b = Math.floor((y - c.y0) / c.sy); let best = -1, near = 1e9; item.hot = point;
    for (let v = Math.max(0, b - 3); v <= Math.min(c.ny - 1, b + 3); v++) for (let u = Math.max(0, a - 3); u <= Math.min(c.nx - 1, a + 3); u++) { const i = v * c.nx + u, d = (u - a) ** 2 + (v - b) ** 2; if (d < near && c.left[i] > 0) { near = d; best = i; } }
    if (best < 0) best = nearestCell(c, x, y).cell;
    if (best >= 0) (c.gain ??= new Float32Array(c.left.length))[best] += more;
  }
  function give(item, px, py, heat) { const dx = px - item.x, dy = py - item.y; enter(item, dx * item.cos + dy * item.sin, dy * item.cos - dx * item.sin, heat); }

  // Bodies that touch share their heat, when one of them melts or is a cold plate.
  function conduct(item) {
    for (let k = item.body.numColliders() - 1; k >= 0; k--) {
      const mine = item.body.collider(k);
      world.contactPairsWith(mine, other => {
        const b = other.parent()?.userData; if (!b || b === item || b.shape === "cooler" || b.material.melts && item.material.melts || b.soft && b.soft === item.soft) return;
        world.contactPair(mine, other, pair => {
          if (!pair.numSolverContacts()) return;
          const p = pair.solverContactPoint(0), gap = b.hot - item.hot, most = .4 * Math.min(b.store, item.store) * Math.abs(gap), heat = Math.sign(gap) * Math.min(most, (item.shape === "cooler" ? PLATE : TOUCH * Math.min(1, b.material.heat + .1)) * Math.abs(gap) * TICK);
          if (b.material.melts) give(b, p.x, p.y, -heat); else b.hot -= heat / b.store;
          if (item.material.melts) give(item, p.x, p.y, heat);
        });
      });
    }
  }
  // Two fixed bodies never meet in Rapier: a cold plate also looks just around itself.
  function chill(item) {
    const [w, h] = item.spec.size;
    for (const side of [-1, 1]) for (let k = -2; k <= 2; k++) {
      const u = .4 * k * w, v = side * (h + .05), b = at(item.x + u * item.cos - v * item.sin, item.y + u * item.sin + v * item.cos, .06, b => b.fixed && b !== item && b.shape !== "cooler"); if (!b) continue;
      const heat = Math.min(.4 * b.store * (b.hot - item.hot), PLATE * (b.hot - item.hot) * TICK); if (b.material.melts) enter(b, 0, 0, -heat); else b.hot -= heat / b.store;
    }
  }
  function melt(item) {
    const c = item.cells, { fusion } = item.material.melts; if (!c) return;
    const gain = c.gain ??= new Float32Array(c.left.length), each = inCell(item), need = each * DROP * fusion, warm = item.hot >= item.material.melts.at ? AIR * (COLD - item.hot) * SIDE * TICK : 0; let lost = false, gone = 0, any = false;
    // Heat also spreads along the edge, so that it wears round.
    for (let i = 0; i < gain.length; i++) if (gain[i] > 0) { const a = i % c.nx, to = [a > 0 ? i - 1 : -1, a < c.nx - 1 ? i + 1 : -1, i - c.nx, i + c.nx].filter(k => k >= 0 && c.left[k] > 0); if (to.length) { const some = .5 * gain[i] / to.length; for (const k of to) gain[k] += some; gain[i] *= .5; } }
    for (let i = 0; i < c.left.length; i++) {
      if (!(c.left[i] > 0)) { gain[i] = 0; continue; }
      const a = i % c.nx, side = [a > 0 ? i - 1 : -1, a < c.nx - 1 ? i + 1 : -1, i - c.nx, i + c.nx < c.left.length ? i + c.nx : -1];
      if (warm > 0 && side.some(k => k < 0 || !(c.left[k] > 0))) gain[i] += warm;
      if (!gain[i]) continue;
      any = true; const part = Math.min(c.left[i], gain[i] / need), rest = gain[i] - part * need; c.left[i] -= part; gain[i] = 0; gone += part; pour(item, i, part * each);
      if (c.left[i] <= .02) { pour(item, i, c.left[i] * each); gone += c.left[i]; c.left[i] = 0; lost = true; }
      if (rest > 0) { const to = side.filter(k => k >= 0 && c.left[k] > 0); if (to.length) gain[to[Math.random() * to.length | 0]] += rest; }
    }
    if (!any) return;
    item.stock = Math.max(0, item.stock - gone * each); c.sum -= gone; c.version++;
    if (lost) divide(item, CRUMB, (i, share) => pour(item, i, share * each));
  }
  function pour(item, i, drops) {
    const { kind, at: point } = item.material.melts; if ((owed[kind] += drops) < 1) return;
    const c = item.cells, x = c.x0 + (i % c.nx + .5) * c.sx, y = c.y0 + ((i / c.nx | 0) + .5) * c.sy, tint = kind ? item.color : [0, 0, 0];
    while (owed[kind] >= 1 && water.add(item.x + x * item.cos - y * item.sin + .02 * (Math.random() - .5), item.y + x * item.sin + y * item.cos, item.vx, item.vy, point + (kind ? 12 : .5), kind, ...tint)) owed[kind]--;
  }

  // ---- Drops that set.
  function set() {
    const cold = water.setting(); if (!cold.length) return;
    const taken = [];
    for (let kind = 0; kind < KINDS.length; kind++) if (KINDS[kind].solid) {
      const all = cold.filter(i => water.oil[i] === kind), seen = new Set();
      for (const first of all) if (!seen.has(first)) {
        const group = [first]; seen.add(first);
        for (let k = 0; k < group.length && group.length < 260; k++) for (const j of all) if (!seen.has(j) && Math.hypot(water.x[j] - water.x[group[k]], water.y[j] - water.y[group[k]]) < 1.6 * .08) { seen.add(j); group.push(j); }
        if (hold(group, kind)) taken.push(...group);
      }
    }
    if (taken.length) water.take(taken);
  }
  // Is there matter of this body within `far` metres of a place of its frame?
  function near(item, x, y, far) {
    if (!item.cells) return item.parts.some(p => (p.ball ? Math.hypot(x - p.x, y - p.y) - p.ball : Math.max(...p.edges.map(e => x * e[0] + y * e[1] - e[2]))) < far - .03);
    const c = item.cells, a = Math.floor((x - c.x0) / c.sx), b = Math.floor((y - c.y0) / c.sy), r = Math.ceil(far / c.sx);
    for (let v = Math.max(0, b - r); v <= Math.min(c.ny - 1, b + r); v++) for (let u = Math.max(0, a - r); u <= Math.min(c.nx - 1, a + r); u++) if (c.left[v * c.nx + u] > 0 && Math.hypot(c.x0 + (u + .5) * c.sx - x, c.y0 + (v + .5) * c.sy - y) < far) return true;
    return false;
  }
  // Gives true when these drops are now part of a body.
  function hold(group, kind) {
    const key = KINDS[kind].solid, list = group.map(i => ({ x: water.x[i], y: water.y[i] }));
    const own = (item, p) => { const dx = p.x - item.x, dy = p.y - item.y; return [dx * item.cos + dy * item.sin, dy * item.cos - dx * item.sin]; };
    const close = bodies.filter(b => b.material.key === key && !b.burning && list.some(p => Math.hypot(p.x - b.x, p.y - b.y) < b.reach + NEAR && near(b, ...own(b, p), NEAR))).sort((a, b) => b.stock - a.stock);
    let main = close[0] ?? null, more = close.slice(1).filter(b => !b.fixed && !b.chain && b.shape === "lump");
    const middle = () => ({ x: list.reduce((s, p) => s + p.x, 0) / list.length, y: list.reduce((s, p) => s + p.y, 0) / list.length, cos: 1, sin: 0 });
    // Farthest cell from the middle, in the frame of the body that grows.
    const reachOf = (frame, others) => {
      let w = 0, h = 0; const see = (x, y) => { w = Math.max(w, Math.abs(x)); h = Math.max(h, Math.abs(y)); };
      for (const p of list) see(...own(frame, p)); for (const b of others) each(b, (x, y) => see(...own(frame, { x, y })));
      return [Math.ceil((w + .06) / SIDE), Math.ceil((h + .06) / SIDE)];
    };
    let size = reachOf(main ?? middle(), main ? [main, ...more] : []);
    if (Math.max(...size) > HALF && more.length) { more = []; size = reachOf(main, [main]); }
    if (main && Math.max(...size) > HALF) { main = null; more = []; size = reachOf(middle(), []); }
    if (!main && (list.length < (kind ? 2 : 4) || Math.max(...size) > HALF || bodies.filter(b => b.shape === "lump").length >= MOST)) return false;
    const frame = main ?? middle(), [nx, ny] = size.map(v => 2 * v), half = size.map(v => v * SIDE), left = new Float32Array(nx * ny), full = new Float32Array(nx * ny), index = (x, y) => { const a = Math.floor((x + half[0]) / SIDE), b = Math.floor((y + half[1]) / SIDE); return a < 0 || b < 0 || a >= nx || b >= ny ? -1 : b * nx + a; };
    // What is already solid: each new cell looks at what was there.
    for (const b of main ? [main, ...more] : []) {
      const c = cellsOf(b);
      for (let i = 0; i < left.length; i++) { const x = -half[0] + (i % nx + .5) * SIDE, y = -half[1] + ((i / nx | 0) + .5) * SIDE, [u, v] = b === main ? [x, y] : own(b, { x: frame.x + x * frame.cos - y * frame.sin, y: frame.y + x * frame.sin + y * frame.cos }), p = Math.floor((u - c.x0) / c.sx), q = Math.floor((v - c.y0) / c.sy); if (p >= 0 && q >= 0 && p < c.nx && q < c.ny) left[i] = Math.max(left[i], c.left[q * c.nx + p]); }
    }
    // The new drops fill the empty cells nearest to them, and never go into another body.
    for (const p of list) { const [x, y] = own(frame, p); for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) { const i = index(x + u * SIDE, y + v * SIDE); if (i < 0 || left[i] > 0) continue; const d = (-half[0] + (i % nx + .5) * SIDE - x) ** 2 + (-half[1] + ((i / nx | 0) + .5) * SIDE - y) ** 2; full[i] += Math.max(0, 1 - d / .0144) ** 2; } }
    const stock = list.length + (main ? main.stock + more.reduce((s, b) => s + b.stock, 0) : 0), dense = KINDS[kind].dense, room = Math.round(list.length * DROP / dense / SIDE / SIDE + (main?.debt ?? 0)), open = [];
    for (let i = 0; i < full.length; i++) if (full[i] > .06) open.push(i); open.sort((a, b) => full[b] - full[a]);
    let put = 0;
    for (const i of open) { if (put >= room) break; const x = -half[0] + (i % nx + .5) * SIDE, y = -half[1] + ((i / nx | 0) + .5) * SIDE, px = frame.x + x * frame.cos - y * frame.sin, py = frame.y + x * frame.sin + y * frame.cos; if (at(px, py, .03, b => b !== main && !more.includes(b)) || py > 9.87) continue; left[i] = 1; put++; }
    if (!main && put < CRUMB) return false;
    // Small holes close.
    for (let turn = 0; turn < 3; turn++) for (let i = 0; i < left.length; i++) if (!(left[i] > 0)) { const a = i % nx, n = (a > 0 && left[i - 1] > 0) + (a < nx - 1 && left[i + 1] > 0) + (left[i - nx] > 0) + (left[i + nx] > 0); if (n > 2) { left[i] = 1; put++; } }
    const mean = k => { let sum = 0; for (const i of group) sum += water.dye[k][i]; if (main) for (const b of [main, ...more]) sum += b.color[k] * b.stock; return sum / stock; }, color = kind ? [mean(0), mean(1), mean(2)] : null, saved = { left, heat: new Float32Array(nx * ny), black: new Float32Array(nx * ny) }, shape = shapes.lump(...half);
    if (!main) return !!add({ shape: "lump", size: half, material: key, x: frame.x, y: frame.y, cells: saved, stock, color, hot: kind ? KINDS[kind].sets : 0 });
    const heat = [main, ...more].reduce((s, b) => s + b.hot * b.store, 0) / [main, ...more].reduce((s, b) => s + b.store, 0);
    for (const b of more) remove(b);
    main.cells = makeCells([{ edges: [[1, 0, half[0]], [-1, 0, half[0]], [0, 1, half[1]], [0, -1, half[1]]] }], shape.parts, main.seed, saved); main.spec.cut = null; main.shape = main.spec.shape = "lump"; main.spec.size = half; main.look = shape.look; main.stock = stock; main.debt = Math.max(-60, Math.min(20, room - put)); if (color) main.color = color; main.hot = heat; reshape(main);
    return true;
  }
  function each(item, visit) { const c = cellsOf(item); for (let i = 0; i < c.left.length; i++) if (c.left[i] > 0) { const x = c.x0 + (i % c.nx + .5) * c.sx, y = c.y0 + ((i / c.nx | 0) + .5) * c.sy; visit(item.x + x * item.cos - y * item.sin, item.y + x * item.sin + y * item.cos); } }

  function step(dt) {
    for (const item of bodies) if (item.shape === "cooler" && item.chill) item.hot = FREEZER;
    if ((clock += dt) < TICK) return; clock = 0;
    for (let k = bodies.length - 1; k >= 0; k--) {
      const item = bodies[k], m = item?.material.melts; if (!item) continue;
      if (item.shape === "cooler" && item.chill) { conduct(item); chill(item); continue; }
      if (!m || item.node || item.burning || item.spec.safe) continue;
      conduct(item);
      // What the light brought, and the air on a body that is colder than its melting point.
      if (item.hot > m.at) { const c = cellsOf(item), i = (Math.random() * c.left.length) | 0, over = (item.hot - m.at) * item.store; item.hot = m.at; enter(item, c.x0 + (i % c.nx) * c.sx, c.y0 + (i / c.nx | 0) * c.sy, over); }
      else item.hot += (COLD - item.hot) * .012 * TICK;
      if (item.hot >= m.at && !item.cells && COLD > m.at) cellsOf(item);
      melt(item);
    }
    if (water.warm) set();
  }
  return { enter, give, conduct, step, clear() { clock = 0; owed.fill(0); } };
}
