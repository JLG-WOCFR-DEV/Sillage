// Powder, fuses and kegs. A fuse is a cord (chains.js) that burns from link to link and lights what its end holds. Loose powder burns in a flash, from grain to grain (embers.js).
// A keg goes off: rays leave from its middle and stop on the first thing they meet, so a wall shelters what is behind it. They break, push and light what they reach.
const RATE = .5, HISS = .35, TICK = .1, RAYS = 240, FORCE = 210, FLY = 20, SPLASH = 27, DUST = 14, TOP = 18, CRACKS = 16, DOUSED = .3; // metres of cord burnt in one second; seconds between the light and the blast of a keg; seconds between two looks around; rays of a blast; push on one metre of body, for one square metre of powder; most metres per second that a blast gives to a link of a chain, a drop, a grain, a body; bodies that one blast breaks; share of its edge under water that puts a fuse out

export function makePowder({ R, world, heat, water, bodies, embers, burning, oilfire, chains, breaking, remove }) {
  const ray = new R.Ray({ x: 0, y: 0 }, { x: 1, y: 0 }), spot = { x: 0, y: 0 }, blasts = [], flashes = [], sparks = []; // flashes: { x, y, age, power }; sparks: { x, y, strong }, where a fuse burns
  let clock = 0;
  const under = item => item.edge && item.doused > DOUSED * item.edge;

  // `side`: the end of the link where the fire starts, -1 or 1. `wait`: seconds before a keg goes off.
  function light(item, px, py, side = 0, wait = HISS) {
    if (item.burning || item.gone || under(item)) return;
    item.burning = 1;
    if (!item.chain) { item.fuse = wait; return; }
    item.burnt ??= 0; if (item.burnt) return; // lit again where it stopped
    item.side = side || (px !== undefined && (px - item.x) * item.cos + (py - item.y) * item.sin > 0 ? 1 : -1);
    // Lit in the middle, a fuse burns both ways.
    const { links } = item.chain, other = links[links.indexOf(item) + item.side]; if (other) light(other, undefined, undefined, -item.side);
  }
  function fizz(item, dt) {
    if (under(item)) { item.burning = 0; for (let k = 0; k < 3; k++) burning.puff(item.x, item.y - .05, .1); return; }
    const long = 2 * item.half; item.burnt += RATE * dt / long; const at = item.side * item.half * (1 - 2 * Math.min(1, item.burnt)), x = item.x + at * item.cos, y = item.y + at * item.sin;
    sparks.push({ x, y, strong: 1 }); if (Math.random() < 5 * dt) burning.puff(x, y - .05, .12);
    if (item.burnt < 1) { item.look[item.side < 0 ? 2 : 3] = at; return; }
    const { chain } = item, i = chain.links.indexOf(item), next = chain.links[i - item.side];
    if (next) light(next, undefined, undefined, item.side);
    else {
      const end = chain.ends[item.side < 0 ? 1 : 0]; if (end.item) burning.light(end.item, x, y);
      embers.kindle(x, y, .14); for (const b of bodies) if (b !== item && b.material.quick && !b.chain && !b.burning && near(b, x, y, .12)) light(b);
    }
    remove(item);
  }
  function near(b, x, y, far) { if (Math.hypot(b.x - x, b.y - y) > b.reach + far) return false; const q = burning.nearest(b, { x, y }); return Math.hypot(q.x - x, q.y - y) < far; }

  function burn(item, dt) {
    if (item.chain) return fizz(item, dt);
    if (under(item)) { item.burning = 0; return; }
    sparks.push({ x: item.x + item.look[2] * item.sin, y: item.y - item.look[2] * item.cos, strong: 1.6 });
    if ((item.fuse = (item.fuse ?? HISS) - dt) > 0) return;
    const { x, y, vx, vy } = item, power = item.area;
    // The fuses it held catch fire where they held it.
    for (const c of [...chains.list]) if (c.cord) c.ends.forEach((end, k) => { if (end.item === item) { const link = k ? c.links.at(-1) : c.links[0]; light(link, undefined, undefined, k ? 1 : -1); } });
    remove(item); blasts.push({ x, y, power, turn: 0 }); flashes.push({ x, y, power, age: 0 });
    for (let n = Math.min(44, 16 + 70 * power | 0); n > 0; n--) { const a = 6.283 * Math.random(), v = (1.2 + 6 * Math.random()) * (.6 + power), far = .35 * Math.random(); oilfire.balls.push({ x: x + far * Math.cos(a), y: y + far * Math.sin(a), vx: .3 * vx + v * Math.cos(a), vy: .3 * vy + v * Math.sin(a) - 1, age: -.10 * Math.random(), old: 0, seed: Math.random() }); }
    for (let n = 24 + 60 * power | 0; n > 0; n--) { const a = 6.283 * Math.random(), far = .9 * Math.sqrt(Math.random()) * (.5 + power); burning.puff(x + far * Math.cos(a), y + far * Math.sin(a) - .2, .35 + .5 * Math.random()); }
    for (let n = 26; n > 0; n--) { const a = 6.283 * Math.random(), v = 3 + 10 * Math.random(); embers.add(x, y, v * Math.cos(a), v * Math.sin(a) - 2, .008 + .012 * Math.random(), 1, 1.5 + 3 * Math.random()); }
  }

  // Rays from the middle of a blast. Gives how far each one goes, and calls `visit(item, x, y, dx, dy, push)` for each body that one meets.
  function shine({ x, y, power }, visit) {
    const reach = 3 + 4 * power, far = new Float32Array(RAYS).fill(reach), wide = 6.283 / RAYS; ray.origin.x = x; ray.origin.y = y;
    spot.x = x; spot.y = y; const inside = world.projectPoint(spot, true), own = inside?.isInside ? inside.collider.parent() : undefined; // what covers the middle does not stop everything
    for (let k = 0; k < RAYS; k++) {
      const a = (k + .5) * wide; ray.dir.x = Math.cos(a); ray.dir.y = Math.sin(a);
      const hit = world.castRay(ray, reach, true, undefined, undefined, undefined, own); if (!hit) continue;
      const d = far[k] = hit.timeOfImpact, item = hit.collider.parent()?.userData; if (item && !item.gone) visit(item, x + d * ray.dir.x, y + d * ray.dir.y, ray.dir.x, ray.dir.y, FORCE * power * fade(d, reach) * wide * Math.max(.15, d), d);
    }
    // Open to the blast: nothing stands between its middle and this place.
    const open = (px, py) => { const d = Math.hypot(px - x, py - y); return d < reach && d < far[(Math.atan2(py - y, px - x) / wide + RAYS) % RAYS | 0] + .14 ? d : -1; };
    return { reach, open };
  }
  const fade = (d, reach) => (1 - d / reach) / (d + .35);

  // First turn: what the blast is strong enough to break. Rapier finds the pieces after its next step, so the push comes on the second turn, piece by piece.
  function shatter(blast) {
    const got = new Map();
    shine(blast, (item, x, y, dx, dy, push) => { const g = got.get(item); if (g) { g.x += dx * push; g.y += dy * push; if (push > g.most) { g.most = push; g.px = x; g.py = y; } } else got.set(item, { x: dx * push, y: dy * push, most: push, px: x, py: y }); });
    const list = [];
    for (const [item, g] of got) if (breaking.can(item)) {
      const mass = item.area * item.material.density, speed = Math.min(TOP, Math.hypot(g.x, g.y) / mass), load = .5 * mass * speed * speed / (item.material.breaks.at * item.area / (2 * item.reach));
      if (load > 1) list.push({ item, load, speed, x: g.px, y: g.py });
    }
    for (const { item, load, speed, x, y } of list.sort((a, b) => b.load - a.load).slice(0, CRACKS)) breaking.crack(item, x, y, load, speed);
  }
  function push(blast) {
    const got = new Map(), { x, y, power } = blast, hot = .8 + power;
    const { reach, open } = shine(blast, (item, px, py, dx, dy, push, d) => { const g = got.get(item) ?? { list: [], x: 0, y: 0, d, px, py }; g.list.push([px, py, dx * push, dy * push]); g.x += dx * push; g.y += dy * push; if (d < g.d) { g.d = d; g.px = px; g.py = py; } got.set(item, g); });
    for (const [item, g] of got) {
      if (!item.fixed && !item.floats) {
        const all = Math.hypot(g.x, g.y) / item.body.mass(), most = item.chain ? 5 : TOP, ease = Math.min(1, most / all);
        for (const [px, py, jx, jy] of g.list) { spot.x = jx * ease; spot.y = jy * ease; item.body.applyImpulseAtPoint(spot, { x: px, y: py }, true); }
        const v = item.body.linvel(); item.vx = v.x; item.vy = v.y;
      }
      if (item.material.quick) { if (g.d < (item.chain ? .35 : 2 * hot)) light(item, g.px, g.py, 0, .06 + .12 * g.d); }
      else if (item.material.burns && !item.burning && g.d < hot && Math.random() < .5) burning.light(item, g.px, g.py);
    }
    const kick = (list, share, most, then) => { for (let i = 0; i < list.count; i++) { const d = open(list.x[i], list.y[i]); if (d < 0) continue; const v = Math.min(most, share * power * fade(d, reach)) * (.7 + .6 * Math.random()) / (d + .01); list.vx[i] += v * (list.x[i] - x); list.vy[i] += v * (list.y[i] - y); then?.(i, d); } };
    kick(water, SPLASH, 12, (i, d) => { water.flung[i] = 30; if (d < hot) water.light(i); });
    kick(embers, FLY, DUST, (i, d) => { embers.wake(i); if (d < hot) embers.lightAt(i); });
    kick(burning, 12, 5); kick(heat, 12, 5);
  }
  function step(dt) {
    sparks.length = 0;
    for (let k = bodies.length - 1; k >= 0; k--) { const b = bodies[k]; if (b?.burning && b.material.quick) burn(b, dt); }
    for (let k = blasts.length - 1; k >= 0; k--) if (blasts[k].turn++) { push(blasts[k]); blasts.splice(k, 1); } else shatter(blasts[k]);
    for (let k = flashes.length - 1; k >= 0; k--) if ((flashes[k].age += dt) > .5) flashes.splice(k, 1);
    if ((clock += dt) < TICK) return;
    clock = 0; if (embers.powder) for (const f of heat.flames) for (let d = 0; d <= f.height; d += .12) embers.kindle(f.x + d * f.lean, f.y - d, .12);
  }
  return { light, step, sparks, flashes, clear() { blasts.length = flashes.length = sparks.length = 0; } };
}
