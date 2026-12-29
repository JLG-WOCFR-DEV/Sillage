// Bodies that catch fire: wood, plastic and rubber. A burning body gives flames, smoke and heat, blackens, lights what touches it, and ends as ashes.
// The wind feeds the fire: hotter, taller, sooner finished, and its sparks light what stands further on.
// Water puts it out, and a wet body must dry first: the water it drank leaves as steam.
import { BOIL } from "./heat.js";

const LIMIT = 1100, TURNS = 3, SKIN = .05, NEAR = .12, HEAT = 9, FULL = 3, SPARKS = 3, ASHES = 60; // FULL: metres per second that feed a fire fully; SPARKS: metres they fly then; HEAT: same unit as FIRE in heat.js, for one metre of body

export function makeBurning({ R, world, heat, wind, bodies, add, remove }) {
  const x = new Float32Array(LIMIT), y = new Float32Array(LIMIT), vx = new Float32Array(LIMIT), vy = new Float32Array(LIMIT), age = new Float32Array(LIMIT), life = new Float32Array(LIMIT), seed = new Float32Array(LIMIT), soot = new Float32Array(LIMIT);
  const ashes = [], lists = [x, y, vx, vy, age, life, seed, soot], spot = { x: 0, y: 0 }, ray = new R.Ray({ x: 0, y: 0 }, { x: 1, y: 0 });
  let count = 0, turn = 0, time = 0;

  function puff(px, py, dark, sx = 0) { if (count < LIMIT) { const i = count++; x[i] = px; y[i] = py; vx[i] = sx + .3 * (Math.random() - .5); vy[i] = -.7; age[i] = 0; life[i] = 4 + 3 * Math.random(); seed[i] = Math.random(); soot[i] = dark; } }
  function light(item) { if (!item.material.burns || item.spec.safe || item.burning) return; item.burning = 1; item.hot = Math.max(item.hot, item.material.burns.at + 60); }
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
    const { at, time: lasts, soot: dark } = item.material.burns;
    if (item.edge && item.doused > .2 * item.edge) { item.burning = 0; item.hot = Math.min(item.hot, .5 * at); for (let k = 0; k < 6; k++) puff(item.x, item.y - .5 * item.reach, .15); return; }
    const size = Math.sqrt(item.area), wide = 2 * item.reach, strong = Math.min(1, .35 + 6 * item.char) * Math.min(1, 6 * (1 - item.char)), fed = item.fed, tall = Math.min(.95, (.45 + .6 * size) * (1 + .4 * fed)) * strong;
    item.hot += (650 + 250 * fed - item.hot) * Math.min(1, dt); item.char += (1 + 1.2 * fed) * dt / (lasts * Math.min(2, Math.max(.5, size / .5)));
    const n = Math.max(3, Math.min(9, Math.ceil(wide / .22))), tops = [];
    for (let k = 0; k < n; k++) { const px = item.x + ((k + .5) / n * 2 - 1) * item.reach, py = topAt(item, px); if (py === py) tops.push([px, py]); }
    let air = 0; if (wind.blows) for (const [px, py] of tops) { const a = wind.at(px, py - .2); air = Math.max(air, Math.hypot(a.x, a.y)); }
    item.fed += (Math.min(1, air / FULL) - fed) * Math.min(1, 3 * dt);
    tops.forEach(([px, py], k) => heat.blaze(item, px, py - .01, Math.max(.12, wide / n), HEAT * (1 + fed) * wide / n * strong, tall, k, dt));
    if (tops.length && Math.random() < (5 + 14 * size) * (.6 + .8 * dark) * (1 + .6 * fed) * dt) { const [px, py] = tops[Math.random() * tops.length | 0]; puff(px, py - .55 * tall, dark, .5 * item.vx); }
    // What stands close to the fire warms up quickly.
    if (turn === 0) for (const b of bodies) if (b !== item && b.material.burns && !b.burning && Math.hypot(b.x - item.x, b.y - item.y) < b.reach + item.reach + NEAR && gap(item, b) < NEAR) b.hot += 3 * TURNS * dt * Math.max(0, 1 - b.hot / 600) / b.store;
    if (turn === 0 && fed > .15 && tops.length) spit(item, tops[Math.random() * tops.length | 0], TURNS * dt);
    if (item.char >= 1) crumble(item);
  }
  // A spark leaves with the wind, falls a little, and warms the first body it meets.
  function spit(item, [px, py], dt) {
    const air = wind.at(px, py - .2), way = Math.atan2(air.y, air.x) + .7 * Math.random() - .25; if (!air.x && !air.y) return;
    ray.origin.x = px; ray.origin.y = py - .05; ray.dir.x = Math.cos(way); ray.dir.y = Math.sin(way);
    const b = world.castRay(ray, SPARKS * item.fed, true, undefined, undefined, undefined, item.body)?.collider.parent().userData;
    if (b?.material?.burns && !b.burning) b.hot += 12 * item.fed * dt * Math.max(0, 1 - b.hot / 600) / b.store;
  }
  // Nearest point of a body to a place; and about how far two bodies stand from each other.
  function nearest(item, p) { let best = p, near = 1e9; for (let k = item.body.numColliders() - 1; k >= 0; k--) { const q = item.body.collider(k).projectPoint(p, true)?.point; if (q) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < near) { near = d; best = q; } } } return best; }
  function gap(a, b) { const p = nearest(b, { x: a.x, y: a.y }), q = nearest(a, p), r = nearest(b, q); return Math.hypot(q.x - r.x, q.y - r.y); }
  function crumble(item) {
    const n = Math.min(8, Math.max(2, Math.round(16 * item.area))), { x: px, y: py, reach, vx: sx } = item, dark = item.material.burns.soot;
    for (let k = 0; k < 5; k++) puff(px + (Math.random() - .5) * reach, py, dark);
    remove(item);
    for (let k = 0; k < n; k++) { const a = 2.4 * k, r = .55 * reach * Math.sqrt((k + .5) / n), g = .16 + .10 * Math.random(); ashes.push(add({ shape: "ball", size: [.026 + .012 * Math.random()], material: "sand", x: px + r * Math.cos(a), y: py + .5 * r * Math.sin(a), color: [g, .96 * g, .92 * g] })); }
    // The oldest ashes go away.
    while (ashes.length > ASHES) { const old = ashes.shift(); if (bodies.includes(old)) remove(old); }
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
      if (item.burning) burn(item, dt);
      else if (item.hot > item.material.burns.at && !(item.edge && item.doused > .1 * item.edge)) light(item);
      // Before the flames, and after them, a hot body smokes.
      else if (item.hot > .5 * item.material.burns.at && !item.spec.safe && Math.random() < 5 * dt) { const px = item.x + (Math.random() - .5) * item.reach, py = topAt(item, px); if (py === py) puff(px, py, .5 * item.material.burns.soot); }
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
  return { x, y, vx, vy, age, life, seed, soot, step, light, push, clear() { count = ashes.length = 0; }, get count() { return count; } };
}
