// Bodies that catch fire: wood, plastic and rubber. A burning body gives flames, smoke and heat, blackens, lights what touches it, and goes away cell by cell (cells.js): it gets holes, breaks, and ends as ashes.
// The wind feeds the fire: hotter, taller, sooner finished, and its sparks light what stands further on.
// Water puts it out, and a wet body must dry first: the water it drank leaves as steam.
import { BOIL, SPOT_STORE } from "./heat.js";
import { makeCells, spread, nearestCell } from "./cells.js";
import { shapes } from "./shapes.js";

const LASTS = .40, CRUMB = .006; // LASTS: share of the time of the material that one cell takes; CRUMB: square metres
const LIMIT = 1100, TURNS = 3, SKIN = .05, NEAR = .12, HEAT = 9, FULL = 3, SPARKS = 3, FALLS = .55, KEEP = { wood: .85, plastic: .3, rubber: .45 }, TICK = .1, BIN = .2, DRIP = .16; // FALLS: share burnt that makes a body too weak to hold: it falls into embers; KEEP: share of a burnt cell that falls as embers; DRIP: share of the burnt cells of plastic that fall as melted drops; TICK: seconds between two steps of the cells; BIN: metres from one flame to the next; FULL: metres per second that feed a fire fully; SPARKS: metres they fly then; HEAT: same unit as FIRE in heat.js, for one metre of body

export function makeBurning({ R, world, heat, wind, water, bodies, embers, remove, divide, quick }) {
  const x = new Float32Array(LIMIT), y = new Float32Array(LIMIT), vx = new Float32Array(LIMIT), vy = new Float32Array(LIMIT), age = new Float32Array(LIMIT), life = new Float32Array(LIMIT), seed = new Float32Array(LIMIT), soot = new Float32Array(LIMIT);
  const lists = [x, y, vx, vy, age, life, seed, soot], spot = { x: 0, y: 0 }, ray = new R.Ray({ x: 0, y: 0 }, { x: 1, y: 0 });
  let count = 0, turn = 0, time = 0;

  function puff(px, py, dark, sx = 0) { if (count < LIMIT) { const i = count++; x[i] = px; y[i] = py; vx[i] = sx + .3 * (Math.random() - .5); vy[i] = -.7; age[i] = 0; life[i] = 4 + 3 * Math.random(); seed[i] = Math.random(); soot[i] = dark; } }
  // `px`, `py`: where the fire starts, if it is known.
  function light(item, px, py) {
    if (!item.material.burns || item.spec.safe || item.burning) return;
    if (item.material.quick) return quick(item, px, py);
    if (item.node) { item.burning = 1; item.hot = Math.max(item.hot, item.material.burns.at + 60); return; } // softfire.js does the rest
    item.burning = 1; item.hot = Math.max(item.hot, item.material.burns.at + 60); item.cells ??= makeCells(item.parts, shapes[item.spec.shape](...[item.spec.size].flat()).parts, item.seed);
    if (px !== undefined) { item.struck = []; heat.struck(item, px, py); }
    const c = item.cells; if (!item.struck?.length) { const top = topAt(item, item.x); item.struck = []; heat.struck(item, item.x, top === top ? top : item.y); }
    for (const [x, y] of item.struck) { const { cell } = nearestCell(c, x, y); if (cell >= 0) c.heat[cell] = 1; }
    item.struck.length = 0; item.clock = TICK; item.fires = [];
  }
  // Height of the top of a body at `px`, or NaN beside it.
  function topAt(item, px) {
    let best = NaN;
    for (const part of item.parts) {
      const cx = item.x + part.x * item.cos - part.y * item.sin, cy = item.y + part.x * item.sin + part.y * item.cos;
      if (Math.abs(px - cx) >= part.reach) continue;
      let from = cy - part.reach, to = cy + part.reach;
      if (part.ball) from = cy - Math.sqrt(part.ball ** 2 - (px - cx) ** 2);
      else for (const [ex, ey, far] of part.edges) { // the straight line x = px, cut by each side
        const nx = ex * item.cos - ey * item.sin, ny = ex * item.sin + ey * item.cos, rest = far - nx * (px - item.x);
        if (Math.abs(ny) < 1e-6) { if (rest < 0) to = -1e9; } else if (ny < 0) from = Math.max(from, item.y + rest / ny); else to = Math.min(to, item.y + rest / ny);
      }
      if (from <= to && !(best <= from)) best = from;
    }
    return best;
  }
  function burn(item, dt) {
    const { at, time: lasts, soot: dark } = item.material.burns, c = item.cells;
    if (!c || !item.fires) { item.burning = 0; light(item); return; }
    if (item.edge && item.doused > .2 * item.edge) { item.burning = 0; item.hot = Math.min(item.hot, .5 * at); for (let i = 0; i < c.heat.length; i++) c.heat[i] = Math.min(c.heat[i], 0); c.version++; for (let k = 0; k < 6; k++) puff(item.x, item.y - .5 * item.reach, .15); return; }
    const fed = item.fed; let air = 0, ax = 0, ay = 0;
    for (const f of item.fires) { f.wx = item.x + f.x * item.cos - f.y * item.sin; f.wy = item.y + f.x * item.sin + f.y * item.cos; if (wind.blows) { const a = wind.at(f.wx, f.wy - .2), fast = Math.hypot(a.x, a.y); if (fast > air) { air = fast; ax = a.x; ay = a.y; } } }
    item.fed += (Math.min(1, air / FULL) - fed) * Math.min(1, 3 * dt); item.hot += (650 + 250 * fed - item.hot) * Math.min(1, dt);
    if ((item.clock += dt) >= TICK) { item.clock = 0; if (!gnaw(item, air ? ax / air * fed : 0, air ? ay / air * fed : 0)) return; }
    for (const f of item.fires) heat.blaze(item, f.wx, f.wy, BIN, HEAT * (1 + fed) * BIN * f.strong, Math.min(.95, (.32 + .5 * f.strong) * (1 + .4 * fed)), f.bin, dt);
    const n = item.fires.length; if (!n) return;
    const any = () => item.fires[Math.random() * n | 0];
    if (Math.random() < (4 + 3 * n) * (.6 + .8 * dark) * (1 + .6 * fed) * dt) { const f = any(); puff(f.wx, f.wy - .35 * f.strong, dark, .5 * item.vx); }
    // What stands close to the fire warms up quickly.
    if (turn === 0) { const f = any(); warm(item, f.wx, f.wy, TURNS * dt); }
    if (turn === 0 && fed > .15) { const f = any(); spit(item, [f.wx, f.wy], TURNS * dt); }
  }
  function warm(item, x, y, dt) {
    for (const b of bodies) if (b !== item && b.material.burns && !b.burning && !b.spec.safe && !(b.soft && b.soft === item.soft) && Math.hypot(b.x - x, b.y - y) < b.reach + NEAR + .05) { const p = nearest(b, { x, y }), far = Math.hypot(p.x - x, p.y - y); if (far < NEAR + .05) { heat.struck(b, p.x, p.y); b.hot += 6 * dt * Math.max(0, 1 - b.hot / 600) / Math.min(b.store, SPOT_STORE); } }
  }
  // One step of the cells. Gives false when the body is no more.
  function gnaw(item, ax, ay) {
    const c = item.cells, { cos, sin } = item; let lost = 0;
    for (const [x, y] of item.struck ?? []) { const { cell } = nearestCell(c, x, y); if (cell >= 0) c.heat[cell] = Math.max(c.heat[cell], Math.min(1, c.heat[cell] + 2 * TICK)); }
    if (item.struck) item.struck.length = 0;
    const { lit, sum } = spread(c, TICK, LASTS * item.material.burns.time, { x: -sin, y: -cos }, { x: ax * cos + ay * sin, y: ay * cos - ax * sin }, item.fed, i => { lost++; if (item.material.drips && Math.random() < DRIP) { const [px, py] = placeOf(item, i); water.add(px, py, item.vx, item.vy, 240, item.material.drips, ...item.color); } else drop(item, i); });
    item.char = 1 - sum / c.all;
    // All charred and on fire everywhere, it holds no more.
    if (item.char > FALLS && lit > .9 * c.left.reduce((n, v) => n + (v > 0), 0) && Math.random() < 1.5 * TICK) { for (let i = 0; i < c.left.length; i++) if (c.left[i] > 0) drop(item, i); puff(item.x, item.y, item.material.burns.soot); remove(item); return false; }
    if (lost && !fall(item)) return false;
    if (!lit) { item.burning = 0; return true; }
    // One flame for each strip of the picture, from the highest cell that burns in the open air.
    const bins = new Map();
    for (let i = 0; i < c.left.length; i++) if (c.left[i] > 0 && c.heat[i] >= 1) {
      const a = i % c.nx, x = c.x0 + (a + .5) * c.sx, y = c.y0 + ((i / c.nx | 0) + .5) * c.sy, dx = x * cos - y * sin, dy = x * sin + y * cos, bin = Math.floor(dx / BIN), f = bins.get(bin);
      if (!f) bins.set(bin, { bin, x, y, dy, n: 1 }); else { f.n++; if (dy < f.dy) { f.x = x; f.y = y; f.dy = dy; } }
    }
    item.fires = [...bins.values()].map(f => ({ ...f, strong: Math.min(1, .25 + f.n * c.sx * c.sy / (BIN * .12)), wx: item.x + f.x * cos - f.y * sin, wy: item.y + f.x * sin + f.y * cos }));
    return true;
  }
  const placeOf = (item, i) => { const c = item.cells, x = c.x0 + (i % c.nx + .5) * c.sx, y = c.y0 + ((i / c.nx | 0) + .5) * c.sy; return [item.x + x * item.cos - y * item.sin, item.y + x * item.sin + y * item.cos]; };
  // The body without its burnt cells: smaller, or in pieces. Crumbs end as ashes.
  function fall(item) {
    const c = item.cells, made = divide(item, Math.max(3, CRUMB / (c.sx * c.sy)), i => drop(item, i));
    if (!made) { puff(item.x, item.y, item.material.burns.soot); return false; }
    for (const piece of made) { piece.fires = []; piece.clock = TICK; piece.fed = item.fed; }
    return true;
  }
  // Nearest point of a body to a place.
  function nearest(item, p) { let best = p, near = 1e9; for (let k = item.body.numColliders() - 1; k >= 0; k--) { const q = item.body.collider(k).projectPoint(p, true)?.point; if (q) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < near) { near = d; best = q; } } } return best; }
  // A spark leaves with the wind, falls a little, and warms the first body it meets.
  function spit(item, [px, py], dt) {
    const air = wind.at(px, py - .2), way = Math.atan2(air.y, air.x) + .7 * Math.random() - .25; if (!air.x && !air.y) return;
    ray.origin.x = px; ray.origin.y = py - .05; ray.dir.x = Math.cos(way); ray.dir.y = Math.sin(way);
    const hit = world.castRay(ray, SPARKS * item.fed, true, undefined, undefined, undefined, item.body), b = hit?.collider.parent().userData;
    if (b?.material?.burns && !b.burning) { heat.struck(b, px + hit.timeOfImpact * ray.dir.x, py - .05 + hit.timeOfImpact * ray.dir.y); b.hot += 26 * item.fed * dt * Math.max(0, 1 - b.hot / 600) / Math.min(b.store, SPOT_STORE); }
  }
  // A burnt cell falls as one or two embers.
  function drop(item, i) {
    const c = item.cells, [px, py] = placeOf(item, i); let many = (KEEP[item.material.key] ?? .5) * c.sx * c.sy / .0017;
    for (; Math.random() < many; many--) { const dx = (Math.random() - .5) * c.sx, dy = (Math.random() - .5) * c.sy; embers.add(px + dx, py + dy, item.vx - item.spin * (py - item.y), item.vy + item.spin * (px - item.x)); }
  }
  // Water that a hot body drank leaves it as steam, and keeps it near 100 degrees meanwhile.
  function dry(item, dt) {
    item.steaming = (item.steaming ?? 0) + (item.hot - BOIL) * item.store * dt * 6; item.hot = Math.max(BOIL, item.hot - (item.hot - BOIL) * Math.min(1, 25 * dt));
    if (item.steaming < 1) return;
    item.steaming = 0; const px = item.x + (Math.random() - .5) * item.reach, py = topAt(item, px);
    if (heat.add(px, (py === py ? py : item.y - item.reach) - .08, 0, -.4)) { item.drunk--; item.wet = Math.max(0, item.wet - 1 / Math.max(1, item.room)); }
  }
  function step(dt) {
    time += dt; turn = (turn + 1) % TURNS;
    for (let k = bodies.length - 1; k >= 0; k--) {
      const item = bodies[k]; if (!item) continue;
      if (item.drunk > 0 && item.hot > BOIL) dry(item, dt);
      if (!item.material.burns) continue;
      if (item.burning) { if (!item.material.quick && !item.node) burn(item, dt); }
      else if (item.hot > item.material.burns.at && !(item.edge && item.doused > .1 * item.edge)) light(item);
      // Before the flames, and after them, a hot body smokes.
      else if (item.hot > .5 * item.material.burns.at && !item.spec.safe && Math.random() < (item.node ? 1 : 5) * dt) { const px = item.x + (Math.random() - .5) * item.reach, py = topAt(item, px); if (py === py) puff(px, py, .5 * item.material.burns.soot); }
    }
    for (let i = count - 1; i >= 0; i--) {
      age[i] += dt; const ease = Math.min(1, 2 * dt), s = 6.28 * seed[i], young = Math.exp(-.5 * age[i]);
      vx[i] += ((.15 + .35 * (1 - young)) * Math.sin(1.4 * y[i] + .8 * time + .3 * s) + .22 * Math.sin(3.1 * y[i] - 1.1 * time + 1.7 * x[i] + s) + .12 - vx[i]) * ease;
      vy[i] += (.18 * Math.sin(2.1 * x[i] + .7 * time + s) - .55 - .9 * young - vy[i]) * ease;
      // The wind carries it away, and thins it.
      if (wind.blows) { const air = wind.at(x[i], y[i]), fast = Math.hypot(air.x, air.y); if (fast > .1) { const take = Math.min(1, 6 * dt); const swirl = .28 * fast; vx[i] += (air.x + swirl * Math.sin(2.3 * y[i] + 3.1 * time + s) - vx[i]) * take; vy[i] += (air.y + swirl * Math.sin(1.7 * x[i] - 4.3 * time + 2 * s) - vy[i]) * take; age[i] += .10 * fast * dt; } }
      x[i] += vx[i] * dt; y[i] += vy[i] * dt;
      if (i % TURNS === turn) slide(i);
      if (age[i] > life[i] || y[i] < -1.5) { const last = --count; for (const list of lists) list[i] = list[last]; }
    }
  }
  // Smoke goes round the bodies.
  function slide(i) {
    spot.x = x[i]; spot.y = y[i]; const near = world.projectPoint(spot, false); if (!near) return;
    let nx = x[i] - near.point.x, ny = y[i] - near.point.y; const far = Math.hypot(nx, ny); if (!near.isInside && far > SKIN || far < 1e-6) return;
    const side = (near.isInside ? -1 : 1) / far; nx *= side; ny *= side;
    x[i] = near.point.x + nx * SKIN; y[i] = near.point.y + ny * SKIN; const into = vx[i] * nx + vy[i] * ny; if (into < 0) { vx[i] -= into * nx; vy[i] -= into * ny; }
  }
  function push(px, py, r, sx, sy) { for (let i = 0; i < count; i++) if (Math.hypot(x[i] - px, y[i] - py) < r) { vx[i] += .1 * (sx - vx[i]); vy[i] += .1 * (sy - vy[i]); } }
  return { x, y, vx, vy, age, life, seed, soot, step, light, puff, nearest, warm, spit, push, clear() { count = 0; }, get count() { return count; } };
}
