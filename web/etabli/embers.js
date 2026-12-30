// Embers: what a fire drops, and loose powder. Small grains that fall, pile up, glow, cool down to ash and go away. They have their own solver, much lighter than Rapier, so that thousands of them fit on the bench:
// each step moves the grains, then pushes apart those that overlap and holds them by friction. Bodies push the grains; the grains are too light to push back.
import { SPOT_STORE } from "./heat.js";

export const LIMIT = 4000;
const TURNS = 2, CELL = .07, GRAVITY = 9.81, HOLD = 1.5, SLIDE = 1, DEEP = .012, STILL = .006, REST = 30, THICK = .8, HEAT = 3.2, FLASH = .16, DRY = 25, NEXT = .085, RUN = 14; // friction at rest and while it slides; most metres a body pushes a grain in one turn; a grain that has moved less than that, in metres, in so many steps, sleeps; speed kept from one step to the next in a heap; heat to a body it touches, each second; powder: seconds that a grain burns, seconds that a wet one takes to dry, metres to the grains it lights, and how fast

export function makeEmbers({ world: { heat, wind, water }, bodies, ground, sides, light, smoke }) {
  const list = n => new Float32Array(n), x = list(LIMIT), y = list(LIMIT), vx = list(LIMIT), vy = list(LIMIT), size = list(LIMIT), hot = list(LIMIT), life = list(LIMIT), seed = list(LIMIT), ox = list(LIMIT), oy = list(LIMIT), calm = new Uint8Array(LIMIT), near = new Uint8Array(LIMIT), ax = list(LIMIT), ay = list(LIMIT), held = new Uint8Array(LIMIT), fuel = list(LIMIT); // fuel: 0 for an ember; powder: 1 when dry, less as it burns, up to 2 when wet; calm: steps since the place ax, ay; held: 1 when something is below
  const lists = [x, y, vx, vy, size, hot, life, seed, calm, ax, ay, near, fuel];
  let powder = 0, count = 0, tick = 0, columns = 0, rows = 0, left = 0, top = 0, starts = new Int32Array(0), order = new Int32Array(LIMIT), cellOf = new Int32Array(LIMIT), pairA = new Int32Array(8 * LIMIT), pairB = new Int32Array(8 * LIMIT), pairs = 0;

  function add(px, py, sx = 0, sy = 0, r = .013 + .021 * Math.random() ** 2, heat = .75 + .25 * Math.random(), rest = 40 + 50 * Math.random(), load = 0) {
    // When the bench is full, the oldest one goes away: the lists keep no order, so the one with the least time left.
    let i = count; if (count < LIMIT) count++; else { i = 0; for (let k = 1; k < 40; k++) { const q = Math.random() * LIMIT | 0; if (life[q] < life[i]) i = q; } }
    x[i] = px; y[i] = py; vx[i] = sx; vy[i] = sy; size[i] = r; hot[i] = heat; life[i] = rest; fuel[i] = load; seed[i] = Math.random(); calm[i] = 0; ax[i] = px; ay[i] = py;
  }
  // Loose powder. When the bench is full, no more of it comes.
  function pour(px, py, sx = 0, sy = 0) { if (count >= LIMIT) return false; add(px, py, sx, sy, .013 + .009 * Math.random(), 0, 1e6, 1); powder++; return true; }
  function lightAt(i) { if (fuel[i] !== 1) return; fuel[i] = .999; hot[i] = 1; wake(i); vx[i] += .8 * (Math.random() - .5); vy[i] -= 1.8 * Math.random() ** 2; }
  function kindle(px, py, r) { if (!count || !starts.length) return; near_(px, py, r, lightAt); }
  // Each grain closer than r, with the cells of the last step.
  function near_(px, py, r, visit) {
    const i0 = Math.max(0, Math.floor((px - r - left) / CELL)), i1 = Math.min(columns - 1, Math.floor((px + r - left) / CELL)), j1 = Math.min(rows - 1, Math.floor((py + r - top) / CELL)); if (i1 < i0) return;
    for (let j = Math.max(0, Math.floor((py - r - top) / CELL)); j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) { const i = order[k]; if (i < count && Math.hypot(x[i] - px, y[i] - py) < r) visit(i); }
  }
  // A grain that burns lights those around it, a moment after it caught fire: this gives its speed to the flame.
  function run(dt) { for (let i = 0; i < count; i++) if (fuel[i] > 0 && fuel[i] < .8) near_(x[i], y[i], NEXT, j => { if (fuel[j] === 1 && Math.random() < RUN * dt) lightAt(j); }); }
  function wake(i) { calm[i] = 0; ax[i] = x[i]; ay[i] = y[i]; }
  function removeAt(i) { const last = --count; for (const l of lists) l[i] = l[last]; }
  function sort() {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < count; i++) { x0 = Math.min(x0, x[i]); x1 = Math.max(x1, x[i]); y0 = Math.min(y0, y[i]); y1 = Math.max(y1, y[i]); }
    left = x0 - CELL; top = y0 - CELL; columns = Math.floor((x1 - left) / CELL) + 2; rows = Math.floor((y1 - top) / CELL) + 2;
    const n = columns * rows + 1; if (starts.length < n) starts = new Int32Array(2 * n); else starts.fill(0, 0, n);
    for (let i = 0; i < count; i++) starts[cellOf[i] = Math.floor((y[i] - top) / CELL) * columns + Math.floor((x[i] - left) / CELL)]++;
    for (let c = 0, sum = 0; c < n; c++) { sum += starts[c]; starts[c] = sum; }
    for (let i = 0; i < count; i++) order[--starts[cellOf[i]]] = i;
    pairs = 0;
    const look = (i, from, to) => { for (let k = from; k < to; k++) { const j = order[k]; if (calm[i] >= REST && calm[j] >= REST) continue; const dx = x[j] - x[i], dy = y[j] - y[i], far = size[i] + size[j] + .004; if (dx * dx + dy * dy < far * far && pairs < pairA.length) { pairA[pairs] = i; pairB[pairs++] = j; } } };
    for (let k = 0; k < count; k++) { const i = order[k], c = cellOf[i]; look(i, k + 1, starts[c + 2]); if (c + columns + 2 < n) look(i, starts[c + columns - 1], starts[c + columns + 2]); else if (c + columns - 1 < n) look(i, starts[c + columns - 1], count); }
  }
  // Each grain near a part of a body: `visit(i, far, nx, ny)`, with the way out in the canvas.
  function around(item, reach, visit) {
    if (item.x + item.reach + reach < left || item.x - item.reach - reach > left + columns * CELL || item.y + item.reach + reach < top || item.y - item.reach - reach > top + rows * CELL) return;
    const { cos, sin } = item;
    for (const part of item.parts) {
      const cx = item.x + part.x * cos - part.y * sin, cy = item.y + part.x * sin + part.y * cos, r = part.reach + reach;
      const i0 = Math.max(0, Math.floor((cx - r - left) / CELL)), i1 = Math.min(columns - 1, Math.floor((cx + r - left) / CELL)), j1 = Math.min(rows - 1, Math.floor((cy + r - top) / CELL)); if (i1 < i0) continue;
      for (let j = Math.max(0, Math.floor((cy - r - top) / CELL)); j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
        const i = order[k], dx = x[i] - item.x, dy = y[i] - item.y, px = dx * cos + dy * sin, py = dy * cos - dx * sin; let far = -1e9, nx = 0, ny = 0;
        if (part.ball) { const a = px - part.x, b = py - part.y, d = Math.hypot(a, b) || 1e-6; far = d - part.ball; nx = a / d; ny = b / d; }
        else for (const e of part.edges) { const d = px * e[0] + py * e[1] - e[2]; if (d > far) { far = d; nx = e[0]; ny = e[1]; if (d > reach) break; } }
        if (far < reach) visit(i, far, nx * cos - ny * sin, nx * sin + ny * cos);
      }
    }
  }
  // Pushes a grain out by `deep` along nx, ny; friction holds it to what moves by mx, my in this step.
  function lean(i, deep, nx, ny, mx, my, hold = HOLD, slide = SLIDE) {
    x[i] += nx * deep; y[i] += ny * deep; near[i]++; if (ny < -.3) held[i] = 1;
    const tx = x[i] - ox[i] - mx, ty = y[i] - oy[i] - my, along = tx * -ny + ty * nx, most = Math.abs(along) < hold * deep ? 1 : Math.min(1, slide * deep / Math.abs(along));
    x[i] += ny * along * most; y[i] -= nx * along * most;
  }
  function step(dt) {
    if (!count) { powder = 0; return; }
    tick++; powder = 0; let burns = false; const low = ground(), [west, east] = sides();
    for (let i = count - 1; i >= 0; i--) {
      // Under others it keeps its heat longer; the wind makes it glow again and burns it faster.
      let blown = 0; if (wind.blows && near[i] < 5) { const air = wind.at(x[i], y[i]), fast = Math.hypot(air.x, air.y); blown = Math.min(1, fast / 4); if (blown > .1) { const take = Math.min(1, .05 / size[i] * dt * blown); vx[i] += (air.x - vx[i]) * take; vy[i] += (air.y - vy[i]) * take; if (fast > 1.5 && calm[i] >= REST) wake(i); } }
      if (fuel[i] > 0) {
        powder++; if (fuel[i] > 1) fuel[i] = Math.max(1, fuel[i] - dt / DRY);
        else if (fuel[i] < 1) { burns = true; fuel[i] -= dt / FLASH * (.6 + .8 * seed[i]); if (fuel[i] <= 0) { if (Math.random() < .16) smoke(x[i], y[i]); removeAt(i); continue; } }
      }
      else { life[i] -= dt * (1 + blown); hot[i] = Math.max(0, hot[i] - dt * (.022 + .034 * seed[i]) * (1 - .1 * Math.min(7, near[i])) * (1 - 3 * blown * Math.min(1, life[i] / 30))); if (hot[i] > 1) hot[i] = 1; }
      if (life[i] < 0) { size[i] -= .006 * dt; if (size[i] < .004) { removeAt(i); continue; } }
      near[i] = held[i] = 0;
      // A grain that sleeps opens an eye now and then: what held it may be gone.
      if (calm[i] >= REST && (tick + i) % 60 === 0) calm[i] = REST - 1;
      ox[i] = x[i]; oy[i] = y[i]; if (calm[i] >= REST) continue;
      vy[i] += GRAVITY * dt; const slow = 1 - .4 * dt; vx[i] *= slow; vy[i] *= slow; x[i] += vx[i] * dt; y[i] += vy[i] * dt;
    }
    if (!count) return;
    sort(); if (burns) run(dt);
    for (let turn = 0; turn < TURNS; turn++) {
      for (let k = 0; k < pairs; k++) {
        const a = pairA[k], b = pairB[k]; let dx = x[b] - x[a], dy = y[b] - y[a], d = Math.hypot(dx, dy); const deep = size[a] + size[b] - d; if (turn === 0 && deep > -.003) { near[a]++; near[b]++; if (powder) { if (hot[a] > .5 && !fuel[a]) lightAt(b); if (hot[b] > .5 && !fuel[b]) lightAt(a); } } if (deep <= 0) continue;
        if (d < 1e-6) { dx = 1e-6; d = 1e-6; } const nx = dx / d, ny = dy / d; if (ny > .3) held[a] = 1; else if (ny < -.3) held[b] = 1;
        // What moves wakes what sleeps.
        if (calm[a] >= REST !== calm[b] >= REST) { const i = calm[a] >= REST ? b : a, j = i === a ? b : a; if (deep > .008 || Math.hypot(vx[i], vy[i]) > .6) wake(j); }
        const wa = calm[a] >= REST ? 0 : 1, wb = calm[b] >= REST ? 0 : 1, all = wa + wb; if (!all) continue;
        const push = Math.min(DEEP, deep); x[a] -= nx * push * wa / all; y[a] -= ny * push * wa / all; x[b] += nx * push * wb / all; y[b] += ny * push * wb / all;
        const tx = x[b] - ox[b] - x[a] + ox[a], ty = y[b] - oy[b] - y[a] + oy[a], along = tx * -ny + ty * nx, most = Math.abs(along) < HOLD * push ? 1 : Math.min(1, SLIDE * push / Math.abs(along)), sx = -ny * along * most, sy = nx * along * most;
        x[a] += sx * wa / all; y[a] += sy * wa / all; x[b] -= sx * wb / all; y[b] -= sy * wb / all;
      }
      for (const item of bodies) {
        const moves = !item.fixed && Math.abs(item.vx) + Math.abs(item.vy) + Math.abs(item.spin) > .05;
        around(item, .034, (i, far, nx, ny) => {
          const deep = size[i] - far; if (deep <= 0) return;
          if (calm[i] >= REST) { if (!moves || deep < .001) return; wake(i); }
          lean(i, Math.min(DEEP + Math.hypot(item.vx, item.vy) * dt, deep), nx, ny, (item.vx - item.spin * (y[i] - item.y)) * dt, (item.vy + item.spin * (x[i] - item.x)) * dt, item.material.friction, .8 * item.material.friction);
        });
      }
      for (let i = 0; i < count; i++) if (calm[i] < REST) { const r = size[i]; if (y[i] + r > low) lean(i, y[i] + r - low, 0, -1, 0, 0); if (low < 1e6) { if (x[i] - r < west) lean(i, west - x[i] + r, 1, 0, 0, 0); if (x[i] + r > east) lean(i, x[i] + r - east, -1, 0, 0, 0); } }
    }
    for (let i = 0; i < count; i++) if (calm[i] < REST) {
      const dx = x[i] - ox[i], dy = y[i] - oy[i], far = Math.hypot(dx, dy);
      if (++calm[i] >= REST) { if (held[i] && Math.hypot(x[i] - ax[i], y[i] - ay[i]) < STILL) { x[i] = ox[i]; y[i] = oy[i]; vx[i] = vy[i] = 0; continue; } wake(i); }
      if (far > 0) { const most = Math.min(near[i] > 1 ? THICK : 1, 14 * dt / far); vx[i] = dx * most / dt; vy[i] = dy * most / dt; }
    }
    if (tick % 4 === 0 && water.count) soak(); const every = burns ? 4 : 12; if (tick % every === 0) touch(every * dt);
  }
  // What the embers do around them: they warm what can burn.
  function touch(dt) {
    for (const item of bodies) if (item.material.burns && !item.burning && !item.spec.safe) {
      let sum = 0, at = -1; around(item, powder ? .1 : .05, i => { if (hot[i] > .45) { sum += hot[i]; if (fuel[i] > 0 && item.material.quick) light(item, x[i], y[i]); if (at < 0 || Math.random() < .2) at = i; } });
      if (at >= 0) { item.hot += HEAT * Math.min(12, sum) * dt * Math.max(0, 1 - item.hot / 520) / Math.min(item.store, SPOT_STORE); heat.struck(item, x[at], y[at]); }
    }
  }
  // Water puts them out, oil catches fire from them.
  function soak() {
    for (let k = 0; k < water.count; k++) {
      const a = Math.floor((water.x[k] - left) / CELL), b = Math.floor((water.y[k] - top) / CELL); if (a < 0 || b < 0 || a >= columns || b >= rows) continue;
      for (let j = Math.max(0, b - 1); j <= Math.min(rows - 1, b + 1); j++) for (let q = starts[j * columns + Math.max(0, a - 1)], end = starts[j * columns + Math.min(columns, a + 2)]; q < end; q++) {
        const i = order[q]; if (Math.hypot(x[i] - water.x[k], y[i] - water.y[k]) > .08) continue;
        if (water.oil[k] === 1) { if (hot[i] > .5) water.light(k); continue; }
        if (fuel[i] > 0) { fuel[i] = 2; hot[i] = 0; }
        if (hot[i] > .3 && Math.random() < .09) smoke(x[i], y[i], 0); hot[i] *= .67; vx[i] += .11 * (water.vx[k] - vx[i]); vy[i] += .11 * (water.vy[k] - vy[i]); if (Math.hypot(water.vx[k], water.vy[k]) > .5) wake(i);
      }
    }
  }
  function sweep(out) { let n = 0; for (let i = count - 1; i >= 0; i--) if (out(x[i], y[i])) { removeAt(i); n++; } if (n) for (let i = 0; i < count; i++) wake(i); return n; }
  return { x, y, vx, vy, size, hot, life, seed, near, fuel, limit: LIMIT, add, pour, wake, kindle, lightAt, step, sweep, get powder() { return powder; }, clear() { count = powder = 0; }, get count() { return count; } };
}
