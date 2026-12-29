// Water of the workbench: particles that keep their distances (double density relaxation, Clavet et al. 2005),
// pushed out of the solid parts, and pushing back on them: a light body floats, a wheel turns, a wall gets wet.
export const SPACING = .08; // metres between two drops at rest
const REACH = 2.1 * SPACING, RADIUS = .5 * SPACING, TOP_SPEED = 14;
// Pressure (attraction below the density at rest), short-range pressure, viscosity.
const STIFF = 260, NEAR = 1050, REST = 2.7, THICK = .06;
// One drop stands for this much water, in square metres (density 1).
export const DROP = .866 * SPACING * SPACING;

export function makeWater(limit = 5000) {
  const x = new Float32Array(limit), y = new Float32Array(limit), vx = new Float32Array(limit), vy = new Float32Array(limit);
  const oldX = new Float32Array(limit), oldY = new Float32Array(limit), kickX = new Float32Array(limit), kickY = new Float32Array(limit);
  const dense = new Float32Array(limit), close = new Float32Array(limit), cellOf = new Int32Array(limit), order = new Int32Array(limit), dead = new Uint8Array(limit);
  let pairs = 1 << 16, pairA = new Int32Array(pairs), pairB = new Int32Array(pairs), pairQ = new Float32Array(pairs), pairX = new Float32Array(pairs), pairY = new Float32Array(pairs);
  let starts = new Int32Array(0), columns = 0, rows = 0, left = 0, top = 0, count = 0, seed = 1;
  const random = () => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296; };

  function add(px, py, sx = 0, sy = 0) {
    if (count >= limit) return false;
    x[count] = px; y[count] = py; vx[count] = sx; vy[count] = sy; dead[count] = 0; count++;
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
        const wx = nx * cos - ny * sin, wy = nx * sin + ny * cos;
        let mx, my;
        if (far > RADIUS) {
          // The surface holds the drops that come close.
          const pull = m.pull * dt * dt * (stick - far) / (stick - RADIUS);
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
    const n = findPairs();
    for (let p = 0; p < n; p++) { const w = pairQ[p], a = pairA[p], b = pairB[p], w2 = w * w; dense[a] += w2; dense[b] += w2; close[a] += w2 * w; close[b] += w2 * w; }
    const unit = .5 * dt * dt;
    for (let i = 0; i < count; i++) { dense[i] = unit * STIFF * (dense[i] - REST); close[i] *= unit * NEAR; }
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
    for (let i = count - 1; i >= 0; i--) if (dead[i]) removeAt(i);
  }
  function removeAt(i) {
    const last = --count;
    x[i] = x[last]; y[i] = y[last]; vx[i] = vx[last]; vy[i] = vy[last]; dead[i] = dead[last]; dead[last] = 0;
  }
  // Removes the drops for which `gone(x, y)` is true; gives their number.
  function sweep(gone) { let n = 0; for (let i = count - 1; i >= 0; i--) if (gone(x[i], y[i])) { removeAt(i); n++; } return n; }
  function push(px, py, r, sx, sy) { for (let i = 0; i < count; i++) if (Math.hypot(x[i] - px, y[i] - py) < r) { vx[i] += .3 * (sx - vx[i]); vy[i] += .3 * (sy - vy[i]); } }

  return { x, y, vx, vy, limit, add, fill, drop, step, sweep, push, clear() { count = 0; }, get count() { return count; } };
}
