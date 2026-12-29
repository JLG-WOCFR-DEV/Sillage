// Water of the workbench: particles that keep their distances (double density relaxation, Clavet et al. 2005),
// pushed out of the solid parts, and pushing back on them: a light body floats, a wheel turns, a wall gets wet.
export const SPACING = .08; // metres between two drops at rest
const REACH = 2.1 * SPACING, RADIUS = .5 * SPACING, TOP_SPEED = 14;
// Pressure, short-range pressure, density at rest, viscosity. HOLD: share of the pressure kept below the density at rest, where it pulls the drops together.
// Harder and stickier drops line up like a crystal, and a basin then keeps its slopes for ever.
const STIFF = 260, NEAR = 500, REST = 3.5, THICK = .06, HOLD = .3;
// The soft spot that draws one drop (render.js): its radius, its height, and the sum of spots where the drawn surface lies.
export const SPOT = 1.75 * SPACING, SPOT_TOP = .36, SURFACE = .46;
// One drop stands for this much water, in square metres (density 1).
export const DROP = .866 * SPACING * SPACING;

export function makeWater(limit = 5000, cold = 20) {
  const x = new Float32Array(limit), y = new Float32Array(limit), vx = new Float32Array(limit), vy = new Float32Array(limit);
  const oldX = new Float32Array(limit), oldY = new Float32Array(limit), kickX = new Float32Array(limit), kickY = new Float32Array(limit);
  const dense = new Float32Array(limit), close = new Float32Array(limit), cellOf = new Int32Array(limit), order = new Int32Array(limit), dead = new Uint8Array(limit);
  // `heat`: degrees. Above 100, what the drop has already received to become steam (heat.js). `alone`: 1 for a drop far from all others.
  const heat = new Float32Array(limit), alone = new Float32Array(limit);
  // Only for the picture. `foam`: 0 to 1, air caught where drops run into each other.
  const foam = new Float32Array(limit), shock = new Float32Array(limit); let met = 0;
  let warm = false, hottest = cold; // nothing about heat is computed as long as everything is cold
  let pairs = 1 << 16, pairA = new Int32Array(pairs), pairB = new Int32Array(pairs), pairQ = new Float32Array(pairs), pairX = new Float32Array(pairs), pairY = new Float32Array(pairs);
  let starts = new Int32Array(0), columns = 0, rows = 0, left = 0, top = 0, count = 0, seed = 1;
  const random = () => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296; };

  function add(px, py, sx = 0, sy = 0, degrees = cold) {
    if (count >= limit) return false;
    x[count] = px; y[count] = py; vx[count] = sx; vy[count] = sy; dead[count] = 0; heat[count] = degrees; alone[count] = foam[count] = 0; if (degrees > cold + 1) { warm = true; hottest = Math.max(hottest, degrees); } count++;
    return true;
  }
  // A filled rectangle, for tanks.
  function fill(x0, y0, x1, y1) {
    let row = 0;
    for (let py = y1 - RADIUS; py > y0; py -= .866 * SPACING, row++) for (let px = x0 + RADIUS + (row & 1) * RADIUS; px < x1 - .2 * RADIUS; px += SPACING) if (!add(px, py)) return;
  }
  function drop(px, py, r, sx = 0, sy = 0) {
    for (let j = -Math.ceil(r / SPACING / .866); j * .866 * SPACING <= r; j++) for (let i = -Math.ceil(r / SPACING) - 1; i * SPACING <= r + SPACING; i++) {
      const dx = (i + (j & 1) * .5) * SPACING, dy = j * .866 * SPACING;
      if (dx * dx + dy * dy <= r * r) add(px + dx, py + dy, sx, sy);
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
    let n = 0;
    const near = (i, from, to) => {
      for (let k = from; k < to; k++) {
        const j = order[k], dx = x[j] - x[i], dy = y[j] - y[i], d2 = dx * dx + dy * dy;
        if (d2 >= REACH * REACH) continue;
        if (n === pairs) {
          const grow = (list, Type) => { const next = new Type(2 * pairs); next.set(list); return next; };
          pairA = grow(pairA, Int32Array); pairB = grow(pairB, Int32Array); pairQ = grow(pairQ, Float32Array); pairX = grow(pairX, Float32Array); pairY = grow(pairY, Float32Array); pairs *= 2;
        }
        const d = Math.sqrt(d2), w = 1 - d / REACH;
        pairA[n] = i; pairB[n] = j; pairQ[n] = w;
        // Two drops at the same place part in any direction.
        if (d > 1e-6) { pairX[n] = dx / d; pairY[n] = dy / d; } else { const a = 6.283 * random(); pairX[n] = Math.cos(a); pairY[n] = Math.sin(a); }
        n++;
      }
    };
    for (let k = 0; k < count; k++) {
      const i = order[k], c = cellOf[i];
      near(i, k + 1, starts[c + 2]); // the rest of this cell and the next one
      near(i, starts[c + columns - 1], starts[c + columns + 2]); // the three below
    }
    return n;
  }
  // `solids`: see world.js. Each one holds its place, its speed, its parts, and receives the push of the water in jx, jy, jt.
  function touch(solid, dt) {
    const m = solid.material, stick = RADIUS + 1.6 * SPACING;
    if (solid.x + solid.reach + stick < left || solid.x - solid.reach - stick > left + columns * REACH || solid.y + solid.reach + stick < top || solid.y - solid.reach - stick > top + rows * REACH) return;
    const { cos, sin } = solid, away = DROP / dt;
    // A body under water keeps no film: its surface pulls less and less once drops touch more than a quarter of it.
    solid.edge ??= solid.parts.reduce((s, p) => s + (p.ball ? 6.283 : 4) * p.reach, 0) / SPACING;
    const hold = Math.min(1, Math.max(0, 2 - 4 * solid.touched / solid.edge));
    solid.touched = 0;
    for (const part of solid.parts) {
      const cx = solid.x + part.x * cos - part.y * sin, cy = solid.y + part.x * sin + part.y * cos, r = part.reach + stick;
      const i0 = Math.max(0, Math.floor((cx - r - left) / REACH)), i1 = Math.min(columns - 1, Math.floor((cx + r - left) / REACH));
      const j0 = Math.max(0, Math.floor((cy - r - top) / REACH)), j1 = Math.min(rows - 1, Math.floor((cy + r - top) / REACH));
      for (let j = j0; j <= j1; j++) for (let k = starts[j * columns + i0], end = starts[j * columns + i1 + 1]; k < end; k++) {
        const i = order[k], rx = x[i] - solid.x, ry = y[i] - solid.y;
        const px = rx * cos + ry * sin, py = ry * cos - rx * sin;
        let far = -1e9, nx = 0, ny = 0;
        if (part.ball) { const dx = px - part.x, dy = py - part.y, d = Math.hypot(dx, dy) || 1e-6; far = d - part.ball; nx = dx / d; ny = dy / d; }
        else for (const e of part.edges) { const d = px * e[0] + py * e[1] - e[2]; if (d > far) { far = d; nx = e[0]; ny = e[1]; if (d > stick) break; } }
        if (far > stick) continue;
        if (far < SPACING) {
          solid.touched++;
          if (warm && solid.hot !== undefined) { const given = m.heat * dt * (solid.hot - Math.min(100, heat[i])); heat[i] += given; solid.hot -= given * DROP / solid.store; }
        }
        const wx = nx * cos - ny * sin, wy = nx * sin + ny * cos;
        let mx, my;
        if (far > RADIUS) {
          // The surface holds the drops that come close.
          const pull = hold * m.pull * dt * dt * (stick - far) / (stick - RADIUS);
          mx = -wx * pull; my = -wy * pull;
        } else {
          const push = RADIUS - far, sx = solid.vx - solid.spin * ry, sy = solid.vy + solid.spin * rx;
          const ux = (x[i] - oldX[i]) / dt - sx, uy = (y[i] - oldY[i]) / dt - sy, along = ux * -wy + uy * wx, hit = -(ux * wx + uy * wy);
          mx = wx * push + wy * along * m.drag * dt; my = wy * push - wx * along * m.drag * dt;
          if (hit > 1.2) { kickX[i] += wx * hit * m.splash; kickY[i] += wy * hit * m.splash; }
          if (m.soak && solid.wet < 1 && random() < m.soak * dt * (1 - solid.wet)) { dead[i] = 1; solid.wet = Math.min(1, solid.wet + 1 / solid.room); solid.drunk++; }
        }
        x[i] += mx; y[i] += my;
        const jx = -mx * away, jy = -my * away;
        solid.jx += jx; solid.jy += jy; solid.jt += rx * jy - ry * jx;
      }
    }
  }
  function step(dt, gravity, solids) {
    if (!count) return;
    for (let i = 0; i < count; i++) {
      vy[i] += gravity * dt;
      const speed = Math.hypot(vx[i], vy[i]);
      if (speed > TOP_SPEED) { vx[i] *= TOP_SPEED / speed; vy[i] *= TOP_SPEED / speed; }
      oldX[i] = x[i]; oldY[i] = y[i]; x[i] += vx[i] * dt; y[i] += vy[i] * dt; dense[i] = close[i] = kickX[i] = kickY[i] = 0;
    }
    sort();
    const n = met = findPairs();
    for (let p = 0; p < n; p++) { const w = pairQ[p], a = pairA[p], b = pairB[p], w2 = w * w; dense[a] += w2; dense[b] += w2; close[a] += w2 * w; close[b] += w2 * w; }
    const unit = .5 * dt * dt;
    for (let i = 0; i < count; i++) { alone[i] = Math.max(0, 1 - 2 * dense[i]); dense[i] = unit * STIFF * (dense[i] - REST) * (dense[i] < REST ? HOLD : 1); close[i] *= unit * NEAR; }
    for (let p = 0; p < n; p++) {
      const w = pairQ[p], a = pairA[p], b = pairB[p], move = Math.min((dense[a] + dense[b]) * w + (close[a] + close[b]) * w * w, .25 * SPACING);
      const mx = move * pairX[p], my = move * pairY[p];
      x[a] -= mx; y[a] -= my; x[b] += mx; y[b] += my;
    }
    for (const solid of solids) touch(solid, dt);
    for (let i = 0; i < count; i++) { vx[i] = (x[i] - oldX[i]) / dt + kickX[i]; vy[i] = (y[i] - oldY[i]) / dt + kickY[i]; }
    for (let p = 0; p < n; p++) {
      const w = pairQ[p] * THICK, a = pairA[p], b = pairB[p], mx = (vx[b] - vx[a]) * w, my = (vy[b] - vy[a]) * w;
      vx[a] += mx; vy[a] += my; vx[b] -= mx; vy[b] -= my;
    }
    if (warm) exchange(n, dt);
    for (let i = count - 1; i >= 0; i--) if (dead[i]) removeAt(i);
  }
  // Heat goes from drop to drop, and slowly to the air.
  function exchange(n, dt) {
    hottest = cold;
    for (let p = 0; p < n; p++) {
      const a = pairA[p], b = pairB[p], ha = heat[a], hb = heat[b], w = dt * pairQ[p];
      // Above 100 the hotter drop takes from the other: bubbles start one here, one there, instead of everywhere at the same time.
      const given = ha > 100 && hb > 100 ? 3 * w * (ha > hb ? hb - 100 : 100 - ha) : 4 * w * (Math.min(100, hb) - Math.min(100, ha));
      heat[a] += given; heat[b] -= given;
    }
    for (let i = 0; i < count; i++) { heat[i] += (cold - Math.min(100, heat[i])) * .008 * dt; hottest = Math.max(hottest, heat[i]); }
  }
  // Drops that received enough heat leave the water, if `take(x, y, vx, vy)` has room for them.
  function boil(enough, take) { for (let i = count - 1; i >= 0; i--) if (heat[i] > enough && take(x[i], y[i], .3 * vx[i], .3 * vy[i])) removeAt(i); }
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
  // Only where the water is quiet: waves, streams and splashes are drawn as they are.
  const WIDE = .08, TALL = .12, DEEP = 3; // columns, rows, and the rows of water that make a pool
  let first = 0, across = 0, filled = new Uint8Array(0), heads = new Float32Array(0), above = new Float32Array(0), under = new Float32Array(0), feet = new Float32Array(0), rise = new Float32Array(0);
  function settle(dt) {
    if (!count || !starts.length) { across = 0; return; }
    whip(dt);
    const begin = Math.floor(left / WIDE), n = Math.ceil((left + columns * REACH) / WIDE) - begin + 1, high = Math.ceil(rows * REACH / TALL) + 2;
    const before = rise, shift = begin - first, held = across, speed = new Float32Array(n), weight = new Float32Array(n);
    if (filled.length < n * high) filled = new Uint8Array(n * high); else filled.fill(0);
    heads = new Float32Array(n).fill(NaN); feet = new Float32Array(n); rise = new Float32Array(n); above = new Float32Array(n).fill(NaN); under = new Float32Array(n); first = begin; across = n;
    const columnOf = i => Math.min(n - 1, Math.max(0, Math.floor(x[i] / WIDE) - begin));
    for (let i = 0; i < count; i++) filled[columnOf(i) * high + Math.min(high - 1, Math.max(0, (y[i] - top) / TALL | 0))] = 1;
    // Three columns side by side hold every row of drops: together they tell where water stands without a gap.
    const wet = (c, r) => filled[c * high + r] || c > 0 && filled[(c - 1) * high + r] || c < n - 1 && filled[(c + 1) * high + r];
    for (let c = 0; c < n; c++) {
      let best = 0, end = 0;
      for (let r = 0, run = 0; r < high; r++) { run = wet(c, r) ? run + 1 : 0; if (run > best) { best = run; end = r; } }
      if (best < DEEP) continue;
      const ceiling = top + (end - best + 1) * TALL;
      heads[c] = surfaceAt((c + begin + .5) * WIDE, ceiling - .5 * SPOT, ceiling + 2.5 * TALL); feet[c] = top + (end + 1) * TALL;
    }
    for (let i = 0; i < count; i++) { const c = columnOf(i); if (Math.abs(y[i] - heads[c]) < .3) { speed[c] += Math.hypot(vx[i], vy[i]); weight[c]++; } }
    // Columns that touch below the surface are one pool. Its level is the middle value: floating bodies and splashes do not move it.
    for (let c = 0; c < n;) {
      if (Number.isNaN(heads[c])) { c++; continue; }
      let e = c + 1; while (e < n && heads[e] < feet[e - 1] - TALL && heads[e - 1] < feet[e] - TALL) e++;
      const level = heads.slice(c, e).sort()[(e - c) >> 1];
      if (e - c > 4) for (let k = c; k < e; k++) {
        let sum = 0, all = 0; for (let j = Math.max(c, k - 6); j <= Math.min(e - 1, k + 6); j++) { sum += speed[j]; all += weight[j]; }
        const gap = level - heads[k], calm = Math.min(1, Math.max(0, (.45 - sum / Math.max(1, all)) / .3)), near = Math.min(1, Math.max(0, (.26 - Math.abs(gap)) / .1));
        rise[k] = gap * calm * near;
      }
      // A body in the pool hides the water below it: the depth is counted from the highest water nearby.
      if (e - c > 11) for (let k = c; k < e; k++) for (let j = Math.max(c, k - 14); j <= Math.min(e - 1, k + 14); j++) { if (!(above[k] <= heads[j])) above[k] = heads[j]; under[k] = Math.max(under[k], feet[j]); }
      c = e;
    }
    // Where a body leaves no clear column of water, the pool goes on if it is as high on both sides.
    for (let c = 1, last = -1; c < n; c++) if (above[c] === above[c]) {
      if (last >= 0 && c - last > 1 && c - last < 30 && Math.abs(above[c] - above[last]) < .4) for (let k = last + 1; k < c; k++) { above[k] = Math.min(above[c], above[last]); under[k] = Math.max(under[c], under[last]); }
      last = c;
    }
    const ease = Math.min(1, 4 * dt);
    for (let c = 0; c < n; c++) { const k = c + shift, old = k >= 0 && k < held ? before[k] : 0; rise[c] = old + (rise[c] - old) * ease; }
  }
  // Drops that meet fast catch air. The foam goes out in about a second, sooner in deep water.
  function whip(dt) {
    shock.fill(0, 0, count);
    for (let p = 0; p < met; p++) { const a = pairA[p], b = pairB[p], s = ((vx[a] - vx[b]) * pairX[p] + (vy[a] - vy[b]) * pairY[p]) * pairQ[p]; if (s > 0) { shock[a] += s; shock[b] += s; } }
    for (let i = 0; i < count; i++) foam[i] = Math.min(1, foam[i] * Math.exp(-dt * (.9 + 2.5 * depth(i))) + 5 * dt * Math.min(1, Math.max(0, shock[i] - 1.1)));
  }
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
  // How far the picture moves this drop: fully at the surface, not at all half a metre below.
  function lift(i) {
    const at = x[i] / WIDE - .5 - first, c = Math.max(0, Math.min(across - 2, Math.floor(at))), t = Math.min(1, Math.max(0, at - c));
    if (across < 2) return 0;
    const deep = y[i] - (Number.isNaN(heads[c]) ? heads[c + 1] : Number.isNaN(heads[c + 1]) ? heads[c] : heads[c] + (heads[c + 1] - heads[c]) * t);
    return deep > -.15 && deep < .5 ? (rise[c] + (rise[c + 1] - rise[c]) * t) * (1 - Math.max(0, deep) / .5) : 0;
  }
  function removeAt(i) {
    const last = --count;
    x[i] = x[last]; y[i] = y[last]; vx[i] = vx[last]; vy[i] = vy[last]; dead[i] = dead[last]; dead[last] = 0; heat[i] = heat[last]; alone[i] = alone[last]; foam[i] = foam[last];
  }
  // Removes the drops for which `gone(x, y)` is true; gives their number.
  function sweep(gone) { let n = 0; for (let i = count - 1; i >= 0; i--) if (gone(x[i], y[i])) { removeAt(i); n++; } return n; }
  function push(px, py, r, sx, sy) { for (let i = 0; i < count; i++) if (Math.hypot(x[i] - px, y[i] - py) < r) { vx[i] += .3 * (sx - vx[i]); vy[i] += .3 * (sy - vy[i]); } }

  return { x, y, vx, vy, heat, alone, foam, limit, add, boil, stir, fill, drop, step, sweep, push, settle, lift, depth, clear() { count = 0; warm = false; }, get hottest() { return count ? hottest : cold; }, get warm() { return warm; }, set warm(on) { warm = on; }, get count() { return count; } };
}
