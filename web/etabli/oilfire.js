// Oil that burns. The fire runs over the oil from drop to drop, but only where the oil meets the air. Water does not put it out: the oil floats on it.
// A lid does: no way up for the air, no fire. Oil that is hot enough lights by itself, and water that falls in it leaves at once and throws it up (see `boil` in water.js).
const TICK = .1, BIN = .2, ROW = .35, LASTS = 24, FLASH = 310, SMOKES = 190, HEAT = 9, WARMS = 12, HOTTEST = 180, CHOKE = 1.1, CROWN = [-1.1, -.55, 0, .55, 1.1], BALLS = 70, ROLLS = .75; // seconds between two looks around; metres from one flame to the next, sideways and up; seconds that a drop burns; degrees where it lights by itself, and where it smokes; heat to the body above (as in burning.js); degrees that a burning drop takes each second, and up to where; seconds without air before it goes out; directions where the air can come from; balls of fire at most, and the seconds that one lasts

export function makeOilFire({ R, world, heat, water, bodies, burning }) {
  // balls: { x, y, old, seed }, old from 0 to 1, for the picture.
  const stove = { seed: .37, fire: 1, oil: true }, balls = [], places = new Map(), ray = new R.Ray({ x: 0, y: 0 }, { x: 0, y: -1 });
  let clock = 0, lit = 0;

  // Drops drawn above this one keep the air from it.
  function open(i) { let free = true; const x = water.x[i], y = water.y[i]; water.around(x, y - .07, .075, j => { if (j !== i && water.y[j] < y - .035 && Math.abs(water.x[j] - x) < .055) free = false; }); return free; }
  const keyOf = i => 1e4 * Math.floor(water.y[i] / ROW) + Math.floor(water.x[i] / BIN);
  function closed(px, py) { ray.origin.x = px; ray.origin.y = py - .02; return CROWN.every(a => { ray.dir.x = Math.sin(a); ray.dir.y = -Math.cos(a); return world.castRay(ray, 6, true); }); }
  function beside(px, py) { ray.origin.x = px; ray.origin.y = py - .12; ray.dir.y = 0; return [-1, 1].some(side => { ray.dir.x = side; return world.castRay(ray, .3, true); }); }
  // For the light that a lens gathers. Ready: the nearest drop is oil that does not burn yet, with air above.
  function ready(px, py) { let near = 1, best = -1; water.around(px, py, .12, (j, d) => { if (d < near) { near = d; best = j; } }); return best >= 0 && water.oil[best] === 1 && water.fire[best] <= 0 && !closed(px, py); }
  function light(px, py) { water.around(px, py, .12, j => { if (open(j)) water.light(j); }); }
  function smoke(px, py, dt) { if (Math.random() < 7 * dt) burning.puff(px, py - .05, .15); }
  // Flames, burning oil and heat light the oil that they reach.
  function look() {
    for (const f of heat.flames) if (f.item !== stove) {
      const long = Math.hypot(1, f.lean); for (let d = 0; d <= f.height; d += .12) water.around(f.x + d * f.lean / long, f.y - d / long, .13, j => { if (Math.random() < .5) water.light(j); });
    }
    for (let i = 0; i < water.count; i++) if (water.oil[i] === 1) {
      if (water.fire[i] > 0) { if (!places.get(keyOf(i))?.closed && open(i)) water.around(water.x[i], water.y[i], .16, j => { if (water.fire[j] <= 0 && water.oil[j] === 1 && Math.random() < .5 && open(j)) water.light(j); }); }
      else if (water.heat[i] > SMOKES && open(i)) {
        if (water.heat[i] > FLASH && Math.random() < .15 && !closed(water.x[i], water.y[i])) water.light(i); else if (Math.random() < .05) burning.puff(water.x[i], water.y[i] - .05, .1);
      }
    }
    // Beside a wall the flame is thin: it does not show on the other side.
    for (const p of places.values()) { p.closed = closed(p.x, p.y); p.thin = beside(p.x, p.y); }
    for (const p of [...places.values(), ...balls]) {
      for (const b of bodies) if (b.material.burns && !b.burning && !b.spec.safe && Math.hypot(b.x - p.x, b.y - p.y) < b.reach + .2) { const q = burning.nearest(b, p); if (Math.hypot(q.x - p.x, q.y - p.y) < .16) { heat.struck(b, q.x, q.y); b.hot += 8 * TICK * Math.max(0, 1 - b.hot / 600) / Math.min(b.store, .05); } }
    }
  }
  // Water that boils in burning oil throws a mist of oil up: it burns at once, in a ball of fire that rises.
  function roll(dt) {
    const b = water.bursts; for (let k = 0; k < b.length; k += 2) for (let n = 0; n < 3 && balls.length < BALLS; n++) balls.push({ x: b[k] + .3 * (Math.random() - .5), y: b[k + 1] - .1, vx: 2.6 * (Math.random() - .5), vy: -2.5 - 4.5 * Math.random(), age: -.12 * Math.random(), old: 0, seed: Math.random() }); b.length = 0;
    for (let k = balls.length - 1; k >= 0; k--) {
      const f = balls[k]; f.age += dt; if (f.age > ROLLS) { if (Math.random() < .5) burning.puff(f.x, f.y - .2, 1, f.vx); balls[k] = balls[balls.length - 1]; balls.pop(); continue; } if (f.age < 0) continue;
      const fast = Math.hypot(f.vx, f.vy) || 1; ray.origin.x = f.x; ray.origin.y = f.y; ray.dir.x = f.vx / fast; ray.dir.y = f.vy / fast; if (world.castRay(ray, .15, true)) { f.vx *= -.3; f.vy *= .2; } // what stops it holds it
      const slow = 1 - 2.2 * dt; f.vx *= slow; f.vy *= slow; f.x += f.vx * dt; f.y += f.vy * dt; f.old = f.age / ROLLS;
    }
  }
  function step(dt) {
    roll(dt);
    if (!water.oils) { places.clear(); lit = 0; return; }
    if ((clock += dt) >= TICK) { clock = 0; look(); }
    for (const p of places.values()) p.n = p.sx = p.sy = p.high = 0;
    const gone = []; lit = 0;
    for (let i = 0; i < water.count; i++) if (water.fire[i] > 0) {
      if (!open(i)) { if (Math.random() < dt / CHOKE) water.fire[i] *= -1; continue; }
      lit++; const key = keyOf(i); let p = places.get(key); if (!p) places.set(key, p = { n: 0, sx: 0, sy: 0, high: 0, x: 0, y: 0, bin: key % 1e4, tall: 0, fresh: true, closed: false, thin: false });
      p.n++; p.sx += water.x[i]; p.sy += water.y[i]; p.high += water.alone[i];
      if (p.closed && Math.random() < dt / CHOKE) { water.fire[i] *= -1; continue; }
      // A drop alone in the air burns faster.
      water.fire[i] -= dt / LASTS * (1 + 4 * water.alone[i]); if (water.fire[i] <= 0) { water.fire[i] = 0; gone.push(i); }
      if (water.heat[i] < HOTTEST) { water.heat[i] += WARMS * dt; water.warm = true; }
    }
    for (const [key, p] of places) if (!p.n) places.delete(key);
    for (const [key, p] of places) {
      // A wide fire has tall flames.
      let wide = 0; for (let k = -3; k <= 3; k++) if (places.has(key + k) || places.has(key + k + 1e4) || places.has(key + k - 1e4)) wide++;
      const tall = Math.min(.95, .42 + .08 * wide + .05 * Math.max(0, p.n - 3) + .3 * p.high / p.n) * (p.closed ? .5 : 1);
      p.x = p.sx / p.n; p.y = p.sy / p.n; p.tall += (tall - p.tall) * (p.fresh ? 1 : Math.min(1, 4 * dt)); p.fresh = false;
      heat.blaze(stove, p.x, p.y, p.thin ? BIN / 2 : BIN, HEAT * BIN * Math.min(1, .4 * p.n), p.tall, p.bin, dt);
      if (Math.random() < 2.6 * p.tall * dt) burning.puff(p.x, p.y - .5 * p.tall, .8);
    }
    if (gone.length) water.take(gone);
  }
  return { balls, step, ready, light, smoke, clear() { places.clear(); balls.length = 0; lit = 0; }, get lit() { return lit; } };
}
