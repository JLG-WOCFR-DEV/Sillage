// Heat of the workbench. A fire warms the body above it, the body warms the water it touches, and boiling water leaves as steam.
// Steam rises, cools, and turns back into drops on a cold surface, or by itself when it has lost its heat: one drop gives one steam, and one steam gives one drop.
// Simple on purpose: a body has one temperature, and steam warms the surface where it condenses only in a closed vessel (elsewhere the room keeps that surface cold).
import { DROP, SURFACE, SPACING } from "./water.js";

export const COLD = 20, BOIL = 100;
// What a drop at 100 °C still has to receive before it leaves, in degrees of water. Real water asks 540.
export const LATENT = 400;
// What burns warms up where the flame touches it, however large the rest is.
export const SPOT_STORE = .05;
const FLAME = 1, PLUME = 2.2, FIRE = 18, HOTTEST = 700; // metres (the hot air goes on up to PLUME), degrees of water per second for one metre of fire, degrees
const DEW = 70, MIST = 45, AIR = .045; // steam condenses on a surface colder than DEW, and by itself below MIST; AIR: share of its heat lost each second
const ICE = .25; // share of the heat of a flame that enters a body that melts
const COLUMNS = 7, CELL = .2, TURNS = 3, SKIN = .05, CEILING = .25;

export function makeHeat({ R, world, water, bodies, wind, limit = 3000 }) {
  const x = new Float32Array(limit), y = new Float32Array(limit), vx = new Float32Array(limit), vy = new Float32Array(limit), hot = new Float32Array(limit), age = new Float32Array(limit), seed = new Float32Array(limit), bubble = new Uint8Array(limit);
  const flames = []; // { x, y, height, free, seed, gap, item }: gap: metres to the next one; room: free metres above it; tall: see blaze; lean: metres sideways for one metre along the flame; free is 1 when nothing stops the flame
  let melting = null, shut = () => false, held = shut, count = 0, turn = 0, time = 0, crowd = new Float32Array(0);
  const ray = new R.Ray({ x: 0, y: 0 }, { x: 0, y: -1 }), spot = { x: 0, y: 0 };

  function add(px, py, sx = 0, sy = 0, heat = BOIL, since = 0) {
    if (count >= limit) return false;
    x[count] = px; y[count] = py; vx[count] = sx; vy[count] = sy; hot[count] = heat; age[count] = since; seed[count] = Math.random(); bubble[count] = 0; count++;
    return true;
  }
  function removeAt(i) { const last = --count; for (const list of [x, y, vx, vy, hot, age, seed, bubble]) list[i] = list[last]; }

  function burn(item, dt) {
    // A fire under water goes out.
    if (item.edge && item.doused > .5 * item.edge) { item.fire = 0; return; }
    item.hot += (400 - item.hot) * Math.min(1, dt);
    const [w, h, wall] = item.look.slice(1), inside = w - 2 * wall, gap = 2 * .82 * inside / (COLUMNS - 1), v = h - 2 * wall, power = FIRE * 2 * w / COLUMNS;
    for (let k = 0; k < COLUMNS; k++) {
      const u = (2 * k / (COLUMNS - 1) - 1) * .82 * inside;
      ray.origin.x = item.x + u * item.cos - v * item.sin; ray.origin.y = item.y + u * item.sin + v * item.cos - .01;
      blaze(item, ray.origin.x, ray.origin.y, gap, power, 1, k, dt);
    }
  }
  // The fire starts where the heat came: the last places are kept, in the frame of the body.
  function struck(item, px, py) { const dx = px - item.x, dy = py - item.y, list = item.struck ??= []; list.push([dx * item.cos + dy * item.sin, dy * item.cos - dx * item.sin]); if (list.length > 9) list.shift(); }
  function hangs(body) { const soft = body?.soft, index = body?.index; if (!soft?.sheet) return false; const a = soft.nodes[Math.max(0, index - 1)], b = soft.nodes[Math.min(soft.nodes.length - 1, index + 1)]; return Math.abs(b.y - a.y) > 1.5 * Math.abs(b.x - a.x); }
  // One flame that starts from a point and warms what is above it. `tall`: 1 for a burner, less for a body that burns.
  function blaze(item, px, py, gap, power, tall, k, dt) {
    // The wind lays the flame down.
    const push = wind.blows ? wind.at(px, py - .3).x : 0, lean = Math.max(-1.2, Math.min(1.2, .35 * push)), long = Math.hypot(1, lean);
    ray.origin.x = px; ray.origin.y = py; ray.dir.x = lean / long; ray.dir.y = -1 / long;
    const reach = FLAME * tall, hit = world.castRay(ray, PLUME, true, undefined, undefined, undefined, item.body, item.soft && (c => c.parent()?.userData?.soft !== item.soft)), room = hit ? hit.timeOfImpact : PLUME, far = Math.min(reach, room), above = room < reach ? hit.collider.parent().userData : null;
    if (above?.material.burns) struck(above, px + far * ray.dir.x, py + far * ray.dir.y);
    if (above?.material.melts && !above.burning) melting?.give(above, px + far * ray.dir.x, py + far * ray.dir.y, power * (1 - .5 * far / reach) * ICE * dt);
    else if (above) above.hot += power * (1 - .5 * far / reach) * Math.max(0, 1 - above.hot / HOTTEST) * dt / (above.material.burns ? 3.5 * Math.min(above.store, SPOT_STORE) : above.store); // wood and plastic keep the heat out for a while, and keep it where it came
    const open = room >= reach || hangs(above); // cloth that hangs does not stop a flame
    flames.push({ x: px, y: py, height: open ? reach : far, free: open ? 1 : 0, room: open ? Math.max(room, reach) : room, seed: item.seed * 7 + k * 1.37, gap, tall, lean, item });
  }
  // Steam keeps its distances: each cell pushes towards the emptier ones.
  function spread(dt) {
    let left = 1e9, right = -1e9, top = 1e9, low = -1e9;
    for (let i = 0; i < count; i++) { left = Math.min(left, x[i]); right = Math.max(right, x[i]); top = Math.min(top, y[i]); low = Math.max(low, y[i]); }
    const x0 = left - 1.5 * CELL, y0 = top - 1.5 * CELL, wide = Math.ceil((right - x0) / CELL) + 3, high = Math.ceil((low - y0) / CELL) + 3;
    if (crowd.length < wide * high) crowd = new Float32Array(2 * wide * high); else crowd.fill(0, 0, wide * high);
    const cell = i => ((y[i] - y0) / CELL | 0) * wide + ((x[i] - x0) / CELL | 0);
    for (let i = 0; i < count; i++) if (!bubble[i]) crowd[cell(i)]++;
    const push = 1.1 * dt, most = 6;
    for (let i = 0; i < count; i++) if (!bubble[i]) {
      const c = cell(i), dx = crowd[c - 1] - crowd[c + 1], dy = crowd[c - wide] - crowd[c + wide];
      vx[i] += push * Math.max(-most, Math.min(most, dx)); vy[i] += push * Math.max(-most, Math.min(most, dy));
    }
  }
  // Gives true when the steam became a drop on the surface it touches.
  function meet(i, dt) {
    spot.x = x[i]; spot.y = y[i];
    const near = world.projectPoint(spot, false); if (!near) return false;
    let nx = x[i] - near.point.x, ny = y[i] - near.point.y; const far = Math.hypot(nx, ny);
    if (!near.isInside && far > SKIN) return false;
    if (far < 1e-6) { nx = 0; ny = -1; } else { const side = (near.isInside ? -1 : 1) / far; nx *= side; ny *= side; }
    const body = near.collider.parent().userData;
    if (!bubble[i] && (body?.hot ?? COLD) < DEW && Math.random() < 3 * dt && water.add(near.point.x + nx * .5 * SPACING, near.point.y + ny * .5 * SPACING, body?.vx ?? 0, body?.vy ?? 0, .5 * (hot[i] + COLD))) { if (body && shut(x[i], y[i])) body.hot += LATENT * DROP / body.store; return true; }
    x[i] = near.point.x + nx * SKIN; y[i] = near.point.y + ny * SKIN;
    const into = (vx[i] - (body?.vx ?? 0)) * nx + (vy[i] - (body?.vy ?? 0)) * ny;
    if (into < 0) { vx[i] -= into * nx; vy[i] -= into * ny; }
    return false;
  }
  function step(dt) {
    time += dt; flames.length = 0;
    let any = false;
    for (const item of bodies) {
      if (item.fire && item.shape === "burner") burn(item, dt);
      if (!item.material.melts || item.burning) item.hot += (COLD - item.hot) * .08 * dt;
      if (Math.abs(item.hot - COLD) > 1) any = true;
    }
    water.warm = any || water.warm && (water.hottest > COLD + 1 || water.coldest < COLD - 1);
    if (water.warm) water.boil(BOIL + LATENT, add);
    if (!count) return;
    spread(dt); turn = (turn + 1) % TURNS;
    for (let i = count - 1; i >= 0; i--) {
      const inWater = water.stir(x[i], y[i], bubble[i] ? 5 * dt : 0) > SURFACE;
      if (!inWater && bubble[i]) age[i] = 0;
      bubble[i] = inWater ? 1 : 0; age[i] += dt;
      const ease = Math.min(1, (inWater ? 10 : 2.5) * dt), s = 6.28 * seed[i];
      if (inWater) { vx[i] += (.3 * Math.sin(9 * age[i] + s) - vx[i]) * ease; vy[i] += (-1 - vy[i]) * ease; }
      else {
        const lift = .3 + .9 * (hot[i] - COLD) / (BOIL - COLD);
        vx[i] += (.32 * Math.sin(1.9 * y[i] + .7 * time) + .22 * Math.sin(4.1 * y[i] - 1.3 * time + 2 * x[i] + s) - vx[i]) * ease;
        vy[i] += (.25 * Math.sin(2.3 * x[i] + .6 * time + s) - lift - vy[i]) * ease;
        if (wind.blows) { const air = wind.at(x[i], y[i]); if (air.x || air.y) { const take = Math.min(1, 6 * dt); vx[i] += (air.x - vx[i]) * take; vy[i] += (air.y - vy[i]) * take; } }
        if (!shut(x[i], y[i])) hot[i] += (COLD - hot[i]) * AIR * dt; // a closed vessel keeps its steam as hot as its walls
      }
      x[i] += vx[i] * dt; y[i] += vy[i] * dt;
      if (y[i] < CEILING) { y[i] = CEILING; vy[i] = Math.max(0, vy[i]); }
      // A bubble that finds no way out, under a film of water for example, ends as a drop. Not in a closed vessel: the steam above only pushed it back.
      if (inWater && age[i] > 1.5 && Math.random() < 3 * dt && !held(x[i], y[i]) && water.add(x[i], y[i], vx[i], 0, .5 * (hot[i] + COLD))) { removeAt(i); continue; }
      const quick = vx[i] * vx[i] + vy[i] * vy[i] > 9;
      if ((quick || i % TURNS === turn) && meet(i, quick ? dt : TURNS * dt) || !inWater && hot[i] < MIST && Math.random() < .6 * dt && water.add(x[i], y[i], vx[i], 0, hot[i])) removeAt(i);
    }
  }
  function sweep(gone) { let n = 0; for (let i = count - 1; i >= 0; i--) if (gone(x[i], y[i])) { removeAt(i); n++; } return n; }
  function push(px, py, r, sx, sy) { for (let i = 0; i < count; i++) if (Math.hypot(x[i] - px, y[i] - py) < r) { vx[i] += .1 * (sx - vx[i]); vy[i] += .1 * (sy - vy[i]); } }
  return { x, y, vx, vy, hot, age, seed, bubble, flames, limit, blaze, struck, set melting(m) { melting = m; }, set shut(f) { shut = f; }, set held(f) { held = f; }, add, step, sweep, push, clear() { count = 0; flames.length = 0; }, get count() { return count; } };
}
