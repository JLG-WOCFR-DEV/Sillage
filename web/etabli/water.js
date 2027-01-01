// Water of the workbench: particles that keep their distances (double density relaxation, Clavet et al. 2005),
// pushed out of the solid parts, and pushing back on them: a light body floats, a wheel turns, a wall gets wet.
export const SPACING = .08; // metres between two drops at rest
const REACH = 2.1 * SPACING, RADIUS = .5 * SPACING, TOP_SPEED = 14;
// Pressure, short-range pressure, density at rest. HOLD: share of the pressure kept below the density at rest, where it pulls the drops together.
// Harder and stickier drops line up like a crystal, and a basin then keeps its slopes for ever.
// `thick` in KINDS is the viscosity: the share of their difference of speed that two close drops exchange at each step. MEET: the same, only for drops that run into each other; it calms the water without making it thick.
// Oil: weight of one drop (water = 1), how strongly it parts from water, how fast it rises in it, and how thick it is.
const OIL = .65, APART = 4, RISE = 5, SINK = 3, OILY = .09, MIX = 1.1; // SINK: a heavy drop above a light one trades places with it, so many times each second; MIX: share of a difference of dye that two close drops exchange each second
// Kinds of drops: water, oil, melted wax, melted plastic, melted jelly. weight: water = 1; thick: viscosity; cools: share of its heat that the air takes each second; most: degrees; sets: degrees below which it turns solid, into `solid`, `dense` times water. clear: how much light goes through it, for the picture of what has melted.
// Water first gives FUSION degrees below zero, as it receives LATENT above 100 (heat.js).
const FUSION = 80;
export const KINDS = [{ weight: 1, thick: .02, cools: .008, sets: -FUSION, solid: "ice", dense: .95 }, { weight: OIL, thick: OILY, cools: .008, most: 380 }, { weight: .9, thick: .14, cools: .035, most: 110, sets: 50, solid: "wax", dense: 1 }, { weight: .9, thick: .4, cools: .25, most: 260, sets: 150, solid: "plastic", dense: 1 }, { weight: 1.02, thick: .25, cools: .03, most: 110, clear: 1 }];
const SEEP = 1.5, BURST = 14, FLY = 8, FRY = 160; // metres per second (BURST: next to the drop that boils, before the oil around holds it back; FLY: at most), degrees
const STIFF = 260, NEAR = 500, REST = 3.5, THICK = KINDS[0].thick, MEET = .05, HOLD = .3;
// The soft spot that draws one drop (render.js): its radius, its height, and the sum of spots where the drawn surface lies.
export const SPOT = 1.75 * SPACING, SPOT_TOP = .36, SURFACE = .46;
// One drop stands for this much water, in square metres (density 1).
export const DROP = .866 * SPACING * SPACING;

// The corners of a convex outline once each side is pushed out by `far`.
function rimOf(edges, far) {
  const at = edges.map(e => Math.atan2(e[1], e[0])), turn = edges.map((e, i) => i).sort((a, b) => at[a] - at[b]);
  return turn.flatMap((a, i) => {
    const [ax, ay, ad] = edges[a], [bx, by, bd] = edges[turn[(i + 1) % turn.length]], k = ax * by - ay * bx;
    return Math.abs(k) < 1e-6 ? [] : [[((ad + far) * by - (bd + far) * ay) / k, (ax * (bd + far) - bx * (ad + far)) / k]];
  });
}

export function makeWater(limit = 5000, cold = 20) {
  const x = new Float32Array(limit), y = new Float32Array(limit), vx = new Float32Array(limit), vy = new Float32Array(limit);
  const oldX = new Float32Array(limit), oldY = new Float32Array(limit), kickX = new Float32Array(limit), kickY = new Float32Array(limit);
  const dense = new Float32Array(limit), close = new Float32Array(limit), sandy = new Uint8Array(limit), meets = new Uint8Array(limit), cellOf = new Int32Array(limit), order = new Int32Array(limit), rowX = new Float32Array(limit), rowY = new Float32Array(limit), dead = new Uint8Array(limit);
  // `heat`: degrees. Above 100, what the drop has already received to become steam (heat.js). `alone`: 1 for a drop far from all others.
  const heat = new Float32Array(limit), alone = new Float32Array(limit);
  // Only for the picture. `foam`: 0 to 1, air caught where drops run into each other.
  const foam = new Float32Array(limit), shock = new Float32Array(limit); let met = 0;
  // `oil`: 1 for a drop of oil. `dye`: what the drop takes from red, green and blue. Dye goes from drop to drop, never into oil.
  // `flung`: steps during which a drop thrown up by a burst does not stick to the others.
  // `fire`, for oil: what is left to burn, from 1 to 0, and below zero when the fire is out; 0 for a drop that never burnt.
  const oil = new Uint8Array(limit), fire = new Float32Array(limit), flung = new Uint8Array(limit), dye = [0, 1, 2].map(() => new Float32Array(limit)); let oils = 0, dyed = false, beat = 0;
  let warm = false, hottest = cold, coldest = cold; // nothing about heat is computed as long as everything is cold
  let pairs = 1 << 16, pairA = new Int32Array(pairs), pairB = new Int32Array(pairs), pairQ = new Float32Array(pairs), pairX = new Float32Array(pairs), pairY = new Float32Array(pairs);
  let starts = new Int32Array(0), columns = 0, rows = 0, left = 0, top = 0, count = 0, seed = 1;
  const random = () => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296; };

  // Keep the strongest contact and a measure of the splash for each surface until sounds.js reads them.
  const taps = new Map();
  function tap(hit, px, solid) {
    const key = solid ? solid.material.key : "water", last = taps.get(key);
    if (!last) taps.set(key, { hit, x: px, solid, count: 1 });
    else {
      last.count++;
      if (hit > last.hit) { last.hit = hit; last.x = px; last.solid = solid; }
    }
  }
  // A fast drop meets slower water with more water underneath, not a thin film on a plate.
  function plunge(upper, lower) {
    const hit = vy[upper] - vy[lower];
    if (hit < 3 || vy[upper] < 2.5 || Math.abs(vy[lower]) > 2 || oil[upper] || oil[lower]) return;
    let below = 0;
    around(x[lower], y[lower] + 2.5 * SPACING, SPACING, i => { if (!oil[i] && vx[i] ** 2 + vy[i] ** 2 < 1) below++; });
    if (below >= 3) tap(hit, x[upper], null);
  }
  const trades = [], bursts = []; let enter = null; // heat that a drop gives to a body that melts, see melt.js
  function add(px, py, sx = 0, sy = 0, degrees = cold, oily = 0, red = 0, green = 0, blue = 0, burns = 0) {
    if (count >= limit) return false;
    x[count] = px; y[count] = py; vx[count] = sx; vy[count] = sy; dead[count] = 0; heat[count] = degrees; alone[count] = foam[count] = 0; oil[count] = oily; fire[count] = burns; if (oily) oils++; dye[0][count] = red; dye[1][count] = green; dye[2][count] = blue; if (red + green + blue > 0) dyed = true; if (Math.abs(degrees - cold) > 1) { warm = true; hottest = Math.max(hottest, degrees); coldest = Math.min(coldest, degrees); } count++;
    return true;
  }
  // A filled rectangle, for tanks.
  function fill(x0, y0, x1, y1, ...kind) {
    let row = 0;
    for (let py = y1 - RADIUS; py > y0; py -= .866 * SPACING, row++) for (let px = x0 + RADIUS + (row & 1) * RADIUS; px < x1 - .2 * RADIUS; px += SPACING) if (!add(px, py, 0, 0, cold, ...kind)) return;
  }
  function drop(px, py, r, sx = 0, sy = 0, ...kind) {
    for (let j = -Math.ceil(r / SPACING / .866); j * .866 * SPACING <= r; j++) for (let i = -Math.ceil(r / SPACING) - 1; i * SPACING <= r + SPACING; i++) {
      const dx = (i + (j & 1) * .5) * SPACING, dy = j * .866 * SPACING;
      if (dx * dx + dy * dy <= r * r) add(px + dx, py + dy, sx, sy, cold, ...kind);
    }
  }
  function sort() {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < count; i++) { x0 = Math.min(x0, x[i]); x1 = Math.max(x1, x[i]); y0 = Math.min(y0, y[i]); y1 = Math.max(y1, y[i]); }
    left = x0 - REACH; top = y0 - REACH;
    columns = Math.ceil((x1 - left) / REACH) + 2; rows = Math.ceil((y1 - top) / REACH) + 2;
    if (starts.length < columns * rows + 1) starts = new Int32Array(2 * columns * rows + 1); else starts.fill(0, 0, columns * rows + 1);
    for (let i = 0; i < count; i++) starts[cellOf[i] = ((y[i] - top) / REACH | 0) * columns + ((x[i] - left) / REACH | 0)]++;
    let total = 0;
    for (let c = 0; c <= columns * rows; c++) { total += starts[c]; starts[c] = total; }
    for (let i = count - 1; i >= 0; i--) order[--starts[cellOf[i]]] = i;
  }
  function findPairs() {
    // The drops of one cell lie side by side here: the processor reads them much faster than through `order`.
    for (let k = 0; k < count; k++) { rowX[k] = x[order[k]]; rowY[k] = y[order[k]]; }
    const across = columns, first = starts; let n = 0, A = pairA, B = pairB, Q = pairQ, X = pairX, Y = pairY;
    for (let k = 0; k < count; k++) {
      const i = order[k], c = cellOf[i], px = rowX[k], py = rowY[k];
      if (n + count > pairs) {
        const grow = (list, Type) => { const next = new Type(2 * pairs + count); next.set(list); return next; };
        A = pairA = grow(pairA, Int32Array); B = pairB = grow(pairB, Int32Array); Q = pairQ = grow(pairQ, Float32Array); X = pairX = grow(pairX, Float32Array); Y = pairY = grow(pairY, Float32Array); pairs = A.length;
      }
      // The rest of this cell and the next one, then the three below.
      for (let below = 0; below < 2; below++) for (let l = below ? first[c + across - 1] : k + 1, end = below ? first[c + across + 2] : first[c + 2]; l < end; l++) {
        const dx = rowX[l] - px, dy = rowY[l] - py, d2 = dx * dx + dy * dy;
        if (d2 >= REACH * REACH) continue;
        const d = Math.sqrt(d2);
        A[n] = i; B[n] = order[l]; Q[n] = 1 - d / REACH;
        // Two drops at the same place part in any direction.
        if (d > 1e-6) { X[n] = dx / d; Y[n] = dy / d; } else { const a = 6.283 * random(); X[n] = Math.cos(a); Y[n] = Math.sin(a); }
        n++;
      }
    }
    return n;
  }
  // A grain of sand takes the room of a drop: the water around it feels fuller, and its level rises.
  function fillUp(solid) {
    const cx = solid.x, cy = solid.y, i0 = Math.max(0, Math.floor((cx - REACH - left) / REACH)), i1 = Math.min(columns - 1, Math.floor((cx + REACH - left) / REACH));
    if (i1 < i0) return;
    for (let j = Math.max(0, Math.floor((cy - REACH - top) / REACH)), j1 = Math.min(rows - 1, Math.floor((cy + REACH - top) / REACH)); j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
      const i = order[k], w = 1 - Math.hypot(x[i] - cx, y[i] - cy) / REACH; if (w > 0) { dense[i] += w * w; close[i] += w * w * w; if (w > .4) sandy[i] = 1; }
    }
  }
  // Water that freezes or boils stays at 0 or 100 degrees meanwhile.
  const degreesOf = i => oil[i] ? heat[i] : Math.min(100, Math.max(0, heat[i]));
  // `solids`: see world.js. Each one holds its place, its speed, its parts, and receives the push of the water in jx, jy, jt.
  function touch(solid, dt) {
    const m = solid.material, stick = RADIUS + 1.6 * SPACING;
    if (solid.x + solid.reach + stick < left || solid.x - solid.reach - stick > left + columns * REACH || solid.y + solid.reach + stick < top || solid.y - solid.reach - stick > top + rows * REACH) { solid.touched = solid.doused = 0; return; }
    const { cos, sin } = solid, away = DROP / dt;
    // A body under water keeps no film: its surface pulls less and less once drops touch more than a quarter of it.
    solid.edge ??= solid.parts.reduce((s, p) => s + (p.ball ? 6.283 : 4) * p.reach, 0) / SPACING;
    const hold = Math.min(1, Math.max(0, 2 - 4 * solid.touched / solid.edge));
    // Sand that falls in the water drinks nothing: it takes the place of the water (sand.js wets it). Its small grains push the drops gently.
    const grain = solid.room < 1 && m.soak > 0, thirsty = m.soak && !(grain && Math.abs(solid.vy) > .4), most = grain ? 12 * dt : m.melts && (!solid.node || solid.char) ? 2 * dt : 1; // ice that forms among the drops parts them gently, and jelly that melts lets its own drops out
    solid.touched = solid.doused = 0; // doused: drops that can put a fire out
    for (const part of solid.parts) {
      const cx = solid.x + part.x * cos - part.y * sin, cy = solid.y + part.x * sin + part.y * cos, r = part.reach + stick, edges = part.edges, sides = edges?.length;
      let x0 = cx - r, x1 = cx + r, y0 = cy - r, y1 = cy + r;
      if (!part.ball) { // a long wall is thin: only the drops along it, not all those of the tank. One cell more, as the drops have moved since they were sorted
        let l = 1e9, t = 1e9, right = -1e9, low = -1e9;
        for (const [px, py] of part.rim ??= rimOf(part.edges, stick + REACH)) { const wx = solid.x + px * cos - py * sin, wy = solid.y + px * sin + py * cos; if (wx < l) l = wx; if (wx > right) right = wx; if (wy < t) t = wy; if (wy > low) low = wy; }
        x0 = Math.max(x0, l); x1 = Math.min(x1, right); y0 = Math.max(y0, t); y1 = Math.min(y1, low);
      }
      const i0 = Math.max(0, Math.floor((x0 - left) / REACH)), i1 = Math.min(columns - 1, Math.floor((x1 - left) / REACH));
      const j0 = Math.max(0, Math.floor((y0 - top) / REACH)), j1 = Math.min(rows - 1, Math.floor((y1 - top) / REACH));
      if (i1 < i0) continue;
      for (let j = j0; j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
        const i = order[k], rx = x[i] - solid.x, ry = y[i] - solid.y;
        const px = rx * cos + ry * sin, py = ry * cos - rx * sin;
        let far = -1e9, nx = 0, ny = 0;
        if (part.ball) { const dx = px - part.x, dy = py - part.y, d = Math.hypot(dx, dy) || 1e-6; far = d - part.ball; nx = dx / d; ny = dy / d; }
        else for (let q = 0; q < sides; q++) { const e = edges[q], d = px * e[0] + py * e[1] - e[2]; if (d > far) { far = d; nx = e[0]; ny = e[1]; if (d > stick) break; } }
        if (far > stick) continue;
        if (far < SPACING) {
          solid.touched++; if (!oil[i]) solid.doused++;
          if (warm && solid.hot !== undefined) { const given = m.heat * dt * (solid.hot - degreesOf(i)); heat[i] += given; if (m.melts && enter) enter(solid, px, py, -given * DROP); else solid.hot -= given * DROP / solid.store; }
        }
        const wx = nx * cos - ny * sin, wy = nx * sin + ny * cos; if (far < SPACING) meets[i] |= wy > .3 ? 1 : wy > -.5 ? 2 : 4; // 1: the body lies on this drop, no surface here; 2: a wall stands beside it; 4: the drop rests on it
        let mx, my;
        if (far > RADIUS) {
          // The surface holds the drops that come close.
          const c = Math.floor(x[i] / WIDE) - first, edge = Math.abs(wy) < .5 && fresh > 0 && c >= 0 && c < across && pond[c] && y[i] > heads[c] - .15 && y[i] < feet[c]; // the water of a basin does not climb its walls
          const pull = (edge ? CLIMB : 1) * hold * (solid.slick ?? m.pull) * dt * dt * (stick - far) / (stick - RADIUS);
          mx = -wx * pull; my = -wy * pull;
        } else {
          const push = Math.min(most, RADIUS - far), sx = solid.vx - solid.spin * ry, sy = solid.vy + solid.spin * rx;
          const ux = (x[i] - oldX[i]) / dt - sx, uy = (y[i] - oldY[i]) / dt - sy, along = ux * -wy + uy * wx, hit = -(ux * wx + uy * wy);
          const grip = (oil[i] && solid.slick === undefined ? Math.min(.9, m.drag + 2 * KINDS[oil[i]].thick) : m.drag) * along * dt; // a thick liquid also clings to what it runs on, unless it is greased
          mx = wx * push + wy * grip; my = wy * push - wx * grip;
          if (hit > 2.5 && !solid.chain) {
            // Pressure can push a resting drop into a wall. Only count the incoming speed.
            const incoming = -((vx[i] - sx) * wx + (vy[i] - sy) * wy);
            if (incoming > 2.5) tap(incoming, x[i], solid);
          }
          if (hit > 1.2) { kickX[i] += wx * hit * m.splash; kickY[i] += wy * hit * m.splash; }
          // A pinch of sand has room for less than one drop: only some of them take one.
          if (thirsty && !oil[i] && solid.wet < (solid.hold ?? 1) && random() < m.soak * dt * (1 - solid.wet)) { const gain = Math.min(1 - solid.wet, 1 / solid.room); solid.wet += gain; if (solid.room >= 1 || random() < solid.room * gain) { dead[i] = 1; solid.drunk++; if (solid.ink) for (let k = 0; k < 3; k++) solid.ink[k] += (dye[k][i] - solid.ink[k]) / Math.max(1, solid.wet * solid.room); } }
        }
        x[i] += mx; y[i] += my;
        const heavy = KINDS[oil[i]].weight * away, jx = -mx * heavy, jy = -my * heavy;
        solid.jx += jx; solid.jy += jy; solid.jt += rx * jy - ry * jx;
      }
    }
  }
  function step(dt, gravity, solids) {
    if (!count) return;
    for (let i = 0; i < count; i++) {
      vy[i] += gravity * dt; if (flung[i]) flung[i]--;
      if (fresh > 0) { const c = Math.floor(x[i] / WIDE) - first; if (c >= 0 && c < across && y[i] > heads[c] - .15 && y[i] < feet[c]) {
        const slow = 1 - CALM * Math.max(.1, quiet[c]) * dt; vx[i] = vx[i] * slow + quiet[c] * tilt[c] * Math.min(1, .1 / KINDS[oil[i]].thick) * dt; vy[i] *= slow;
      } }
      const speed = Math.hypot(vx[i], vy[i]);
      if (speed > TOP_SPEED) { vx[i] *= TOP_SPEED / speed; vy[i] *= TOP_SPEED / speed; }
      oldX[i] = x[i]; oldY[i] = y[i]; x[i] += vx[i] * dt; y[i] += vy[i] * dt; dense[i] = close[i] = kickX[i] = kickY[i] = sandy[i] = meets[i] = 0;
    }
    fresh -= dt; sort();
    const n = met = findPairs(), A = pairA, B = pairB, Q = pairQ, X = pairX, Y = pairY, mixed = oils > 0;
    for (let p = 0; p < n; p++) { const w = Q[p], a = A[p], b = B[p], w2 = w * w; dense[a] += w2; dense[b] += w2; close[a] += w2 * w; close[b] += w2 * w; }
    for (const solid of solids) if (solid.room < 1 && solid.material.soak && solid.touched) fillUp(solid);
    const unit = .5 * dt * dt;
    for (let i = 0; i < count; i++) { alone[i] = Math.max(0, 1 - 2 * dense[i]); dense[i] = unit * STIFF * (dense[i] - REST) * (dense[i] < REST ? HOLD : 1); close[i] *= unit * NEAR; }
    for (let p = 0; p < n; p++) {
      const w = Q[p], a = A[p], b = B[p];
      if (w > .3 && Math.abs(vy[a] - vy[b]) > 3) {
        if (Y[p] > .6) plunge(a, b); else if (Y[p] < -.6) plunge(b, a);
      }
      if (mixed && oil[a] !== oil[b]) { const wa = KINDS[oil[a]].weight, wb = KINDS[oil[b]].weight; kickY[wa < wb ? a : b] -= RISE * dt * w * Math.min(1, 3 * Math.abs(wa - wb)); // oil and water push each other away, and the lighter one moves more
        if ((wa - wb) * Y[p] > .15 && w > .08 && random() < SINK * dt) trades.push(a, b);
        const move = Math.min(Math.max(0, dense[a] + dense[b]) * w + (close[a] + close[b]) * w * w + APART * dt * dt * w, .25 * SPACING), ka = 2 * wb / (wa + wb), kb = 2 - ka;
        x[a] -= ka * move * X[p]; y[a] -= ka * move * Y[p]; x[b] += kb * move * X[p]; y[b] += kb * move * Y[p];
        continue;
      }
      const move = Math.min((dense[a] + dense[b]) * w + (close[a] + close[b]) * w * w, .25 * SPACING);
      const mx = move * X[p], my = move * Y[p];
      x[a] -= mx; y[a] -= my; x[b] += mx; y[b] += my;
    }
    for (const solid of solids) touch(solid, dt);
    for (let i = 0; i < count; i++) { vx[i] = (x[i] - oldX[i]) / dt + kickX[i]; vy[i] = (y[i] - oldY[i]) / dt + kickY[i];
      // Between grains a drop only seeps.
      if (sandy[i]) { const speed = Math.hypot(vx[i], vy[i]); if (speed > SEEP) { vx[i] *= SEEP / speed; vy[i] *= SEEP / speed; } }
    }
    for (let p = 0; p < n; p++) {
      const a = A[p], b = B[p], w = Q[p] * (mixed && oil[a] && oil[a] === oil[b] ? flung[a] || flung[b] ? 0 : KINDS[oil[a]].thick : THICK), mx = (vx[b] - vx[a]) * w, my = (vy[b] - vy[a]) * w;
      vx[a] += mx; vy[a] += my; vx[b] -= mx; vy[b] -= my;
      const meet = (vx[a] - vx[b]) * X[p] + (vy[a] - vy[b]) * Y[p]; if (meet > 0) { const k = MEET * Q[p] * meet; vx[a] -= k * X[p]; vy[a] -= k * Y[p]; vx[b] += k * X[p]; vy[b] += k * Y[p]; }
    }
    // Without this, water poured on oil would lie on it for ever, as in a hammock.
    for (let k = 0; k < trades.length; k += 2) for (const l of [x, y, vx, vy]) { const a = trades[k], b = trades[k + 1], v = l[a]; l[a] = l[b]; l[b] = v; }
    trades.length = 0;
    if (warm) exchange(n, dt);
    // Dye is slow: one step out of eight is enough.
    if (dyed && (beat = (beat + 1) % 8) === 0) blend(n, 8 * dt);
    for (let i = count - 1; i >= 0; i--) if (dead[i]) removeAt(i);
  }
  function blend(n, dt) {
    for (const d of dye) for (let p = 0; p < n; p++) {
      const a = pairA[p], b = pairB[p]; if (d[a] === d[b] || oils && (oil[a] || oil[b])) continue;
      const given = MIX * dt * pairQ[p] * (d[b] - d[a]); d[a] += given; d[b] -= given;
    }
  }
  // Heat goes from drop to drop, and slowly to the air.
  function exchange(n, dt) {
    hottest = coldest = cold;
    for (let p = 0; p < n; p++) {
      const a = pairA[p], b = pairB[p], ha = heat[a], hb = heat[b], w = dt * pairQ[p];
      // Above 100 the hotter drop takes from the other: bubbles start one here, one there, instead of everywhere at the same time.
      const given = ha > 100 && hb > 100 && !oil[a] && !oil[b] ? 3 * w * (ha > hb ? hb - 100 : 100 - ha) : 4 * w * (degreesOf(b) - degreesOf(a));
      heat[a] += given; heat[b] -= given;
    }
    for (let i = 0; i < count; i++) { const k = KINDS[oil[i]]; heat[i] += (cold - degreesOf(i)) * k.cools * dt; if (heat[i] > k.most) heat[i] = k.most; hottest = Math.max(hottest, heat[i]); coldest = Math.min(coldest, heat[i]); }
  }
  // Drops that received enough heat leave the water, if `take(x, y, vx, vy)` has room for them. Their dye stays behind; oil never boils here.
  function boil(enough, take) { for (let i = count - 1; i >= 0; i--) if ((heat[i] > enough || oils && heat[i] > 110 && !oil[i] && flash(i, enough)) && !oil[i] && take(x[i], y[i], .3 * vx[i], .3 * vy[i])) { if (oils) burst(i); if (dyed) leave(i); removeAt(i); } }
  // Water in oil hotter than FRY takes at once from the oil around it all the heat it still needs.
  function flash(i, enough) {
    let rest = 0; around(x[i], y[i], 1.6 * REACH, j => { if (oil[j] === 1 && heat[j] > FRY) rest += heat[j] - FRY; });
    const share = (enough - heat[i]) / rest; if (!(share < 1)) return false;
    around(x[i], y[i], 1.6 * REACH, j => { if (oil[j] === 1 && heat[j] > FRY) heat[j] -= share * (heat[j] - FRY); });
    return true;
  }
  // A drop of water that boils inside hot oil throws it up.
  function burst(i) {
    const px = x[i], py = y[i]; let lit = false; around(px, py, .5, j => { if (fire[j] > 0) lit = true; });
    around(px, py, 1.6 * REACH, (j, d) => { if (oil[j] !== 1 || heat[j] < 130) return; const push = BURST * (1 - d / (1.6 * REACH)) * (.3 + random()); vx[j] = Math.max(-2.5, Math.min(2.5, vx[j] + .5 * push * (x[j] - px) / (d + .02))); vy[j] = Math.max(-FLY, vy[j] - push); flung[j] = 30; if (lit) light(j); }); if (lit) bursts.push(px, py);
  }
  // A drop of another kind becomes water with this dye.
  function dissolve(i, stain) { if (!oil[i]) return; oil[i] = 0; oils--; dyed = true; dye.forEach((d, k) => { d[i] = stain[k]; }); }
  function light(i) { if (oil[i] === 1 && fire[i] <= 0) fire[i] = fire[i] < 0 ? -fire[i] : .5 + Math.random() / 2; }
  // Each drop closer than `r`: `visit(i, distance)`.
  function around(px, py, r, visit) {
    if (!count || !starts.length) return;
    const i0 = Math.max(0, Math.floor((px - r - left) / REACH)), i1 = Math.min(columns - 1, Math.floor((px + r - left) / REACH)); if (i1 < i0) return;
    for (let j = Math.max(0, Math.floor((py - r - top) / REACH)), j1 = Math.min(rows - 1, Math.floor((py + r - top) / REACH)); j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
      const i = order[k]; if (i >= count) continue; const d = Math.hypot(x[i] - px, y[i] - py); if (d < r) visit(i, d);
    }
  }
  // Drops cold enough to be solid, and slow enough. `take` removes them once they are.
  function setting() { const list = []; for (let i = 0; i < count; i++) if (heat[i] < KINDS[oil[i]].sets && vx[i] * vx[i] + vy[i] * vy[i] < 1) list.push(i); return list; }
  function take(list) { for (const i of list.sort((a, b) => b - a)) removeAt(i); }
  function leave(i) {
    let best = -1, near = 1e9; const c = ((x[i] - left) / REACH | 0), r = ((y[i] - top) / REACH | 0);
    for (let j = Math.max(0, r - 1); j <= Math.min(rows - 1, r + 1); j++) for (let k = starts[j * columns + Math.max(0, c - 1)], end = starts[j * columns + Math.min(columns - 1, c + 1) + 1]; k < end; k++) { const o = order[k], d = (x[o] - x[i]) ** 2 + (y[o] - y[i]) ** 2; if (o !== i && o < count && !oil[o] && d < near) { near = d; best = o; } }
    if (best >= 0) for (const d of dye) d[best] += d[i];
  }
  // How full of water a place is (the drawn surface is at SURFACE). A bubble that rises there lifts the drops around it by `up` metres per second.
  function stir(px, py, up) {
    if (!count || !starts.length) return 0;
    let sum = 0;
    const i0 = Math.max(0, Math.floor((px - SPOT - left) / REACH)), i1 = Math.min(columns - 1, Math.floor((px + SPOT - left) / REACH));
    if (i1 < i0) return 0;
    for (let j = Math.max(0, Math.floor((py - SPOT - top) / REACH)), j1 = Math.min(rows - 1, Math.floor((py + SPOT - top) / REACH)); j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
      const i = order[k], w = 1 - ((x[i] - px) ** 2 + (y[i] - py) ** 2) / (SPOT * SPOT);
      if (w > 0 && i < count) { sum += w * w * SPOT_TOP; vy[i] -= up * w; }
    }
    return sum;
  }
  // ---- The surface as it is drawn. Drops stand in rows: at rest they keep a relief of a few centimetres that real water has not.
  // Column by column, `settle` measures how far the drawn surface is from the level of its pool, and `lift` moves the drops by that much in the picture.
  // Only where the water is quiet: waves, streams and splashes are drawn as they are, without the small bumps that only the drops make (EVEN: columns on each side).
  // The rows also hold a real slope that the weight of water would flatten: LEVEL is how much stronger than its weight the slope of a quiet surface pushes the drops, and CALM the share of their speed that the last small waves lose each second (large ones: a tenth of it). CLIMB: share of the pull of a wall that is left for the water of a basin.
  const WIDE = .08, TALL = .12, EVEN = 5, LEVEL = 3, CALM = 2, CLIMB = .1; // columns, rows
  const STILL = .05; // metres per second: drops at rest still tremble a little
  // SKIN: metres of water that the wind moves; GUST: push of a gust for a wind of one metre per second; SWELL: for each length of wave, its turns in one metre, in one second, and its share.
  const SKIN = .6, GUST = 2, SWELL = [[2.6, .6], [1.7, .4]].map(([l, share]) => [6.283 / l, .9 * Math.sqrt(9.81 * 6.283 / l), share]);
  let gust = new Float32Array(0), drag = gust, white = gust, gale = 0, clock = 0; // gale: seconds during which the picture still takes the wind into account
  let tilt = new Float32Array(0), quiet = tilt, pond = new Uint8Array(0), fresh = 0; // for each column: push along it, and share of it that applies, and 1 in a basin or a puddle; seconds during which all this holds
  let first = 0, across = 0, filled = new Uint8Array(0), heads = new Float32Array(0), above = new Float32Array(0), under = new Float32Array(0), bed = new Float32Array(0), stain = new Float32Array(0), feet = new Float32Array(0), rise = new Float32Array(0), unrest = new Float32Array(0), goo = new Float32Array(0), covered = new Uint8Array(0);
  function settle(dt) {
    if (!count || !starts.length) { across = 0; return; }
    gale -= dt; fresh = .1; whip(dt); if (dyed) { dyed = false; for (let i = 0; i < count && !dyed; i++) dyed = dye[0][i] + dye[1][i] + dye[2][i] > 1e-4; }
    const begin = Math.floor(left / WIDE), n = Math.ceil((left + columns * REACH) / WIDE) - begin + 1, high = Math.ceil(rows * REACH / TALL) + 2;
    const before = rise, stirred = unrest, shift = begin - first, held = across, speed = new Float32Array(n), low = new Float32Array(n), weight = new Float32Array(n), thick = new Uint16Array(n), walled = new Uint8Array(n);
    if (filled.length < n * high) filled = new Uint8Array(n * high); else filled.fill(0);
    heads = new Float32Array(n).fill(NaN); feet = new Float32Array(n); rise = new Float32Array(n); tilt = new Float32Array(n); quiet = new Float32Array(n); covered = new Uint8Array(n); pond = new Uint8Array(n); unrest = new Float32Array(n); above = new Float32Array(n).fill(NaN); under = new Float32Array(n); bed = new Float32Array(n); first = begin; across = n;
    const strip = [], columnOf = i => Math.min(n - 1, Math.max(0, Math.floor(x[i] / WIDE) - begin));
    for (let i = 0; i < count; i++) filled[columnOf(i) * high + Math.min(high - 1, Math.max(0, (y[i] - top) / TALL | 0))] |= 1 | meets[i] & 4;
    // Three columns side by side hold every row of drops: together they tell where water stands without a gap.
    const wet = (c, r) => filled[c * high + r] | (c > 0 ? filled[(c - 1) * high + r] : 0) | (c < n - 1 ? filled[(c + 1) * high + r] : 0);
    for (let c = 0; c < n; c++) {
      // The deepest water that rests on something: not what hangs under a plate or falls above the basin.
      let best = 0, end = 0, rests = 0;
      for (let r = 0, run = 0, held = 0; r < high; r++) { const w = wet(c, r); run = w ? run + 1 : 0; held = w ? held | w & 4 : 0; if (run && (held > rests || held === rests && run >= best)) { best = run; end = r; rests = held; } }
      if (!best) continue; thick[c] = best;
      const ceiling = top + (end - best + 1) * TALL;
      heads[c] = surfaceAt((c + begin + .5) * WIDE, ceiling - .5 * SPOT, ceiling + 2.5 * TALL); feet[c] = top + (end + 1) * TALL;
    }
    for (let i = 0; i < count; i++) { const c = columnOf(i); if (y[i] < feet[c]) low[c] = Math.max(low[c], y[i]); if (Math.abs(y[i] - heads[c]) < .3) { speed[c] += Math.hypot(vx[i], vy[i]); weight[c]++; } if (meets[i] & 1 && y[i] < heads[c] + .12) covered[c] = 1; if (meets[i] & 2) walled[c] = 1; }
    // A column too thin to have a surface does not cut a puddle in two. A wall does.
    for (let c = 1, last = -1; c < n; c++) if (heads[c - 1] === heads[c - 1]) last = c - 1; else if (heads[c] === heads[c] && last >= 0 && c - last < 5 && heads[c] < feet[last] && heads[last] < feet[c] && !walled.subarray(last, c + 1).includes(1)) {
      for (let k = last + 1; k < c; k++) { heads[k] = heads[last] + (heads[c] - heads[last]) * (k - last) / (c - last); feet[k] = Math.max(feet[last], feet[c]); }
    }
    // Columns that touch below the surface are one pool. Its level is the middle value: floating bodies and splashes do not move it.
    for (let c = 0; c < n;) {
      if (Number.isNaN(heads[c])) { c++; continue; }
      let e = c + 1; while (e < n && heads[e] < feet[e - 1] && heads[e - 1] < feet[e]) e++;
      // A thin film that runs along a slope is no pool.
      const drop = Math.abs(feet[e - 1] - feet[c]); if (drop > .13 && drop > .1 * WIDE * (e - c) && thick.subarray(c, e).reduce((s, v) => s + v, 0) < 3 * (e - c)) { for (; c < e; c++) unrest[c] = 1; continue; }
      const level = heads.slice(c, e).sort()[(e - c) >> 1]; let waves = false; if (gale > 0) for (let k = c; k < e; k++) if (drag[k + shift]) waves = true;
      for (let k = c; k < e; k++) {
        let sum = 0, all = 0; for (let j = Math.max(c, k - 6); j <= Math.min(e - 1, k + 6); j++) { sum += speed[j]; all += weight[j]; }
        const quick = sum / Math.max(1, all); unrest[k] = Math.min(1, Math.max(0, (quick - STILL) / .22)); if (e - c <= 4) continue; pond[k] = 1;
        if (waves) continue; // drawn as they are
        // The mean height around, and on each side, as far as a body that floats or a jump of the surface.
        let mean = (EVEN + 1) * heads[k], share = EVEN + 1; const side = [0, 0], many = [0, 0];
        if (!covered[k]) for (const way of [0, 1]) for (let far = 1, j = k; far <= EVEN; far++) { const next = way ? j + 1 : j - 1; if (next < c || next >= e || covered[next] || Math.abs(heads[next] - heads[j]) > .1) break; j = next; mean += (EVEN + 1 - far) * heads[j]; share += EVEN + 1 - far; side[way] += heads[j]; many[way]++; }
        const gap = level - heads[k], even = mean / share - heads[k], calm = Math.min(1, Math.max(0, (.45 - quick) / .3)) * Math.min(1, Math.max(0, (.26 - Math.abs(gap)) / .1));
        rise[k] = gap * calm + even * (1 - calm) * Math.min(1, Math.max(0, (.3 - Math.abs(even)) / .1));
        const [hb, ha] = side.map((sum, way) => many[way] ? sum / many[way] : heads[k]), wide = WIDE * (many[0] + many[1] + (many[0] > 0) + (many[1] > 0)) / 2, slope = wide ? (ha - hb) / wide : 0;
        tilt[k] = LEVEL * 9.81 * Math.max(-.3, Math.min(.3, slope)); quiet[k] = Math.min(1, Math.max(0, (.3 - quick) / .2)); if (covered[k] || covered[k - 1] || covered[k + 1] || covered[k - 2] || covered[k + 2]) tilt[k] = 0; // the water rises or dips along a body: this is no slope
      }
      // A body in the pool hides the water below it: the depth is counted from the highest water nearby, less far among waves.
      // `bed`: the lowest drops found on both sides, so that a block on the bottom is under water down to its foot, but not the inside of a slope.
      if (e - c > 11) for (let k = c; k < e; k++) {
        let l = 0, r = 0; for (let far = waves ? 3 : 14, j = Math.max(c, k - far); j <= Math.min(e - 1, k + far); j++) { if (!(above[k] <= heads[j])) above[k] = heads[j]; under[k] = Math.max(under[k], feet[j]); if (j <= k) l = Math.max(l, low[j]); if (j >= k) r = Math.max(r, low[j]); }
        bed[k] = Math.max(Math.min(l, r), Math.max(l, r) - .14);
      }
      c = e;
    }
    // Between a floating body and a wall, a narrow strip of water belongs to the pool beside it when both stand on the same bottom.
    for (let c = 0; c < n; c++) if (above[c] !== above[c] && heads[c] === heads[c]) for (let far = 1; far < 14; far++) {
      const k = [c - far, c + far].find(k => k >= 0 && k < n && above[k] === above[k] && under[k] - feet[k] < 1 && Math.abs(feet[k] - feet[c]) < .25 && heads[c] > above[k] - .3); if (k === undefined) continue;
      strip.push([c, above[k], feet[c], Math.max(low[c], bed[k])]); break;
    }
    for (const [c, a, u, b] of strip) { above[c] = a; under[c] = u; bed[c] = b; }
    // Mean dye of each column, for the bodies seen through the water, or colour of what has melted where it fills most of the column (`goo`: 1).
    const inside = i => { const c = columnOf(i); return y[i] > above[c] - .1 && y[i] < under[c]; };
    stain = new Float32Array(3 * n); goo = new Float32Array(n); if (dyed) { weight.fill(0); if (oils) { for (let i = 0; i < count; i++) if (inside(i)) goo[columnOf(i)] += oil[i] > 1 ? 1 : -1; for (let c = 0; c < n; c++) goo[c] = goo[c] > 0 ? 1 : 0; } for (let i = 0; i < count; i++) if (oil[i] !== 1 && inside(i)) { const c = columnOf(i); if (oil[i] > 1 !== goo[c] > 0) continue; weight[c]++; for (let k = 0; k < 3; k++) stain[3 * c + k] += dye[k][i]; } for (let c = 0; c < n; c++) for (let k = 0; k < 3; k++) stain[3 * c + k] /= Math.max(1, weight[c]); }
    // Where a body leaves no clear column of water, the pool goes on if it is as high on both sides.
    for (let c = 1, last = -1; c < n; c++) if (above[c] === above[c]) {
      if (last >= 0 && c - last > 1 && c - last < 14 && Math.abs(above[c] - above[last]) < .4) for (let k = last + 1; k < c; k++) { above[k] = Math.min(above[c], above[last]); under[k] = Math.max(under[c], under[last]); bed[k] = Math.max(bed[c], bed[last]); goo[k] ||= goo[last]; if (dyed) for (let q = 0; q < 3; q++) stain[3 * k + q] ||= stain[3 * last + q]; }
      last = c;
    }
    const ease = Math.min(1, 4 * dt), slow = Math.min(1, dt);
    for (let c = 0; c < n; c++) {
      const k = c + shift, kept = k >= 0 && k < held, old = kept ? before[k] : 0, was = kept ? stirred[k] : 0; rise[c] = old + (rise[c] - old) * ease;
      if (heads[c] !== heads[c] && c) unrest[c] = unrest[c - 1]; else unrest[c] = was + (unrest[c] - was) * slow; // a hole under a body goes on like the water beside it
    }
  }
  // Pools as the picture needs them, without their very edge, where the walls stand: for each column of water its top, its bottom, and its dye. Gives the number of columns; the first one starts at `poolStart`.
  function pools(to, most) { const n = count ? Math.min(most, across) : 0; for (let c = 0; c < n; c++) to.set([above[c] === above[c] && above[c - 1] < 1e6 && above[c + 1] < 1e6 ? above[c] : 1e6, bed[c] + .04, unrest[c], goo[c], stain[3 * c], stain[3 * c + 1], stain[3 * c + 2], 0], 8 * c); return n; }
  // Drops that meet fast catch air. The foam goes out in about a second, sooner in deep water, where there is no air to catch.
  function whip(dt) {
    shock.fill(0, 0, count);
    for (let p = 0; p < met; p++) { const a = pairA[p], b = pairB[p], s = ((vx[a] - vx[b]) * pairX[p] + (vy[a] - vy[b]) * pairY[p]) * pairQ[p]; if (s > 0) { shock[a] += s; shock[b] += s; } }
    for (let i = 0; i < count; i++) foam[i] = Math.min(1, foam[i] * Math.exp(-dt * (.9 + 5 * depth(i))) + 5 * dt * Math.min(1, Math.max(0, shock[i] - 1.1)) * Math.max(0, 1 - 3 * depth(i)));
  }
  // The wind on the pools: `at(x, y)` gives its speed. It drags the first drops along, and its gusts press here and suck there.
  // The gusts run about as fast as real waves of their length, so each wave grows on its way.
  function blow(at, dt) {
    gale = .3; clock += dt;
    if (drag.length < across) { [gust, drag, white] = [0, 1, 2].map(() => new Float32Array(2 * across)); }
    for (let c = 0; c < across; c++) {
      gust[c] = drag[c] = 0; if (Number.isNaN(heads[c]) || above[c] !== above[c]) continue;
      const px = (c + first + .5) * WIDE, air = at(px, heads[c] - .2).x; if (Math.abs(air) < .3) continue;
      let sum = 0; for (const [k, w, share] of SWELL) sum += share * Math.sin(k * Math.sign(air) * px - w * clock);
      const crest = .5 * (heads[Math.max(0, c - 7)] + heads[Math.min(across - 1, c + 7)]) - heads[c]; white[c] = Math.min(1, Math.max(0, 8 * crest - .7)) || 0;
      drag[c] = air; gust[c] = Math.min(12, GUST * air * air) * Math.min(1, feet[c] - heads[c]) * sum; // shallow water has smaller waves
    }
    for (let i = 0; i < count; i++) {
      const c = Math.floor(x[i] / WIDE) - first, air = c >= 0 && c < across ? drag[c] : 0, deep = y[i] - heads[c]; if (!air || !(deep > -.1 && deep < SKIN)) continue;
      const share = Math.min(1, 1 - deep / SKIN); vx[i] += .3 * (air - vx[i]) * share * dt; vy[i] += gust[c] * share * dt;
      if (deep < .1) foam[i] = Math.min(1, foam[i] + 5 * dt * white[c]); // the crests break and turn white
    }
  }
  function inPool(px, py) { const c = Math.floor(px / WIDE) - first; return c >= 0 && c < across && py > above[c] && py < under[c] + 1.2; }
  // Metres of water above this drop; 0 for a drop in the air or in a narrow stream.
  function depth(i) {
    const c = Math.floor(x[i] / WIDE) - first;
    return c >= 0 && c < across && y[i] > above[c] && y[i] < under[c] ? y[i] - above[c] : 0;
  }
  // Height where the sum of the soft spots reaches SURFACE, going down from y0.
  function surfaceAt(px, y0, y1) {
    const i0 = Math.max(0, Math.floor((px - SPOT - left) / REACH)), i1 = Math.min(columns - 1, Math.floor((px + SPOT - left) / REACH));
    for (let py = y0, above = 0; py < y1; py += .02) {
      let sum = 0;
      for (let j = Math.max(0, Math.floor((py - SPOT - top) / REACH)), j1 = Math.min(rows - 1, Math.floor((py + SPOT - top) / REACH)); j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
        const i = order[k], w = 1 - ((x[i] - px) ** 2 + (y[i] - py) ** 2) / (SPOT * SPOT);
        if (w > 0 && i < count) sum += w * w * SPOT_TOP;
      }
      if (sum >= SURFACE) return py - .02 * (sum - SURFACE) / Math.max(1e-6, sum - above);
      above = sum;
    }
    return NaN;
  }
  // How far the picture moves this drop: fully at the surface, not at all half a metre below or on the bottom.
  function lift(i) {
    const at = x[i] / WIDE - .5 - first, c = Math.max(0, Math.min(across - 2, Math.floor(at))), t = Math.min(1, Math.max(0, at - c));
    if (across < 2) return 0;
    const deep = y[i] - (Number.isNaN(heads[c]) ? heads[c + 1] : Number.isNaN(heads[c + 1]) ? heads[c] : heads[c] + (heads[c + 1] - heads[c]) * t);
    const far = Math.min(.5, Math.max(TALL, Math.max(feet[c], feet[c + 1]) - Math.min(heads[c] || 1e9, heads[c + 1] || 1e9)));
    return deep > -.15 && deep < far ? (rise[c] + (rise[c + 1] - rise[c]) * t) * (1 - Math.max(0, deep) / far) : 0;
  }
  function removeAt(i) {
    const last = --count;
    x[i] = x[last]; y[i] = y[last]; vx[i] = vx[last]; vy[i] = vy[last]; dead[i] = dead[last]; dead[last] = 0; heat[i] = heat[last]; alone[i] = alone[last]; foam[i] = foam[last];
    if (oil[i]) oils--; oil[i] = oil[last]; fire[i] = fire[last]; for (const d of dye) d[i] = d[last];
  }
  // Removes the drops for which `gone(x, y)` is true; gives their number.
  function sweep(gone) { let n = 0; for (let i = count - 1; i >= 0; i--) if (gone(x[i], y[i])) { removeAt(i); n++; } return n; }
  function push(px, py, r, sx, sy) { for (let i = 0; i < count; i++) if (Math.hypot(x[i] - px, y[i] - py) < r) { vx[i] += .3 * (sx - vx[i]); vy[i] += .3 * (sy - vy[i]); } }

  return { x, y, vx, vy, heat, alone, foam, oil, fire, flung, bursts, taps, dye, limit, pools, inPool, WIDE, get poolStart() { return first * WIDE; }, get oils() { return oils; }, add, light, dissolve, around, boil, setting, take, set enter(f) { enter = f; }, stir, fill, drop, step, sweep, push, settle, blow, lift, depth, clear() { bursts.length = 0; taps.clear(); count = oils = gale = 0; warm = dyed = false; hottest = coldest = cold; }, get hottest() { return count ? hottest : cold; }, get coldest() { return count ? coldest : cold; }, get warm() { return warm; }, set warm(on) { warm = on; }, get count() { return count; } };
}
