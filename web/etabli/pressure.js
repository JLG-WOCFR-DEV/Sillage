// Steam under pressure. A vessel that is closed, or open by a narrow hole only, holds its steam: the more steam in the less room, the harder it pushes.
// Every few steps the bench is laid on a grid, to find the places full of steam that are shut off from the open air. Their pressure pushes on each face of what surrounds them, so a lid jumps, a ball flies, and a vessel with a hole on one side goes the other way.
// Water passes the pressure on, unchanged when it has no way out (Pascal); when it has one, it runs there, up a pipe for example.

const CELL = .0625, SEAL = .033, NECK = .16, WET = .055, EVERY = 4; // metres: side of a cell; a gap twice as wide as SEAL is shut; a hole twice as wide as NECK, or more, is an opening; what one drop fills around it; steps between two grids
const GAS = 1.3, TOP = 60, JET = 4.2, FASTEST = 16, THROAT = .11, WIDE = .25, HOLD = 1.7, BURST = 220, SWEEPS = 24, POCKET = .12; // pressure of one steam in one square metre (1: a decimetre of water), and the most; metres per second of a jet for a pressure of one, and the most; share of a hole that lets steam out, more when it is wider than WIDE; a lid at rest sticks up to this many times its weight; how much pressure a wall holds, see `strain`; POCKET: square metres added to each room, so that one steam alone in a corner does not blow it up

export function makePressure({ world, heat, water, bodies, wind, breaking, edges, ground, linked }) {
  let nx = 0, ny = 0, x0 = 0, clock = 0, side = [0, 0, 0, 0], rooms = [], pushes = [];
  let near = new Uint8Array(0), owner = new Int32Array(0), wet = near, label = owner, press = new Float32Array(0), queue = owner, flow = false; // near: 2 in a body or its skin, 1 close to one; label: 0 nothing known, 1 open air, 2 and more: a room of steam, -1 water under pressure
  const at = (px, py) => { const i = (px - x0) / CELL | 0, j = py / CELL | 0; return i >= 0 && i < nx && j >= 0 && j < ny ? j * nx + i : -1; };

  // The skin of a wall belongs to what is beside it.
  const cellOf = (px, py) => { const c = at(px, py); if (c >= nx && c < near.length - nx && !label[c] && near[c] === 2) { const i = (px - x0) / CELL % 1 < .5 ? -1 : 1, j = py / CELL % 1 < .5 ? -nx : nx; for (const d of [c + i, c + j, c + i + j, c - i, c - j]) if (label[d]) return d; } return c; };
  // Steam also stands in the film of water that wets a wall: it belongs to the room two cells away at most.
  const roomOf = (px, py) => { const c = cellOf(px, py); if (c < 0) return 0; if (label[c] < 1) for (let r = 1; r < 3; r++) for (const s of side) { const d = c + r * s; if (label[d] > 0) return label[d]; } return label[c]; };

  function size() {
    const { left, right } = edges(); x0 = left; nx = Math.ceil((right - left) / CELL) + 2; ny = Math.round(10 / CELL); const n = nx * ny;
    if (near.length !== n) { near = new Uint8Array(n); wet = new Uint8Array(n); owner = new Int32Array(n); label = new Int32Array(n); press = new Float32Array(n); queue = new Int32Array(n); }
    x0 -= CELL; near.fill(0); wet.fill(0); owner.fill(-1); label.fill(0);
    const low = ground(); for (let j = 0; j < ny; j++) { if ((j + .5) * CELL > low) near.fill(2, j * nx, (j + 1) * nx); near[j * nx] = near[(j + 1) * nx - 1] = 2; }
  }
  function lay() {
    bodies.forEach((b, k) => {
      const { cos, sin } = b;
      for (const p of b.parts) {
        const cx = b.x + p.x * cos - p.y * sin, cy = b.y + p.x * sin + p.y * cos, r = p.reach + NECK, i1 = Math.min(nx - 1, (cx + r - x0) / CELL | 0), j1 = Math.min(ny - 1, (cy + r) / CELL | 0);
        for (let j = Math.max(0, (cy - r) / CELL | 0); j <= j1; j++) for (let i = Math.max(0, (cx - r - x0) / CELL | 0); i <= i1; i++) {
          const c = j * nx + i; if (near[c] === 2) continue;
          const wx = x0 + (i + .5) * CELL - b.x, wy = (j + .5) * CELL - b.y, lx = wx * cos + wy * sin, ly = wy * cos - wx * sin; let far = -1e9;
          if (p.ball) far = Math.hypot(lx - p.x, ly - p.y) - p.ball; else for (const e of p.edges) { const d = lx * e[0] + ly * e[1] - e[2]; if (d > far) { far = d; if (d >= NECK) break; } }
          if (far < SEAL) { near[c] = 2; owner[c] = k; } else if (far < NECK) near[c] = 1;
        }
      }
    });
    for (let i = 0; i < water.count; i++) if (water.alone[i] < .5) {
      const px = water.x[i], py = water.y[i], c = at(px, py); if (c < nx || c >= near.length - nx) continue; wet[c] = 1;
      const i0 = c % nx, j0 = c / nx | 0; for (let j = -1; j < 2; j++) for (let k = -1; k < 2; k++) if (Math.hypot(x0 + (i0 + k + .5) * CELL - px, (j0 + j + .5) * CELL - py) < WET) wet[c + j * nx + k] = 1;
    }
    // A cell that water surrounds is water, even if no drop is there right now.
    if (water.count) for (let c = nx; c < near.length - nx; c++) if (!wet[c] && near[c] < 2) { const n = (wet[c - 1] === 1) + (wet[c + 1] === 1) + (wet[c - nx] === 1) + (wet[c + nx] === 1); if (n > 1 && n + (near[c - 1] === 2) + (near[c + 1] === 2) + (near[c - nx] === 2) + (near[c + nx] === 2) > 2) wet[c] = 2; }
  }
  // From the cells in the queue, each label goes to all the cells it can reach. `kind` 0: wide places only; 1: narrow ones too; 2: water.
  function spread(from, end, kind) {
    for (let k = from; k < end; k++) {
      const c = queue[k], own = label[c];
      for (let q = 0; q < 4; q++) { const d = c + side[q]; if (d < 0 || d >= label.length || label[d] || near[d] === 2) continue; if (kind === 2 ? !wet[d] : wet[d] || !kind && near[d]) continue; label[d] = own; queue[end++] = d; }
    }
    return end;
  }
  function find() {
    let end = 0; rooms = []; pushes = []; flow = false; side = [-1, 1, -nx, nx]; const last = near.length - nx;
    for (let i = 0; i < nx; i++) for (let c = i; c <= last + i; c += last) if (!near[c] && !wet[c]) { label[c] = 1; queue[end++] = c; } // the top of the scene, and its bottom when there is no floor
    end = spread(0, end, 0);
    // Steam gathers right under a ceiling: its room starts a little lower.
    const first = []; for (let k = 0; k < heat.count; k++) { if (heat.bubble[k]) continue; let c = at(heat.x[k], heat.y[k]); if (c < 0) continue; for (let q = 0; q < 5 && c < last && !label[c] && (near[c] || wet[c]); q++) c += nx; if (label[c] || near[c] || wet[c]) continue; first.push(first.length); label[c] = first.length + 1; queue[end++] = c; end = spread(end - 1, end, 0); }
    if (!first.length) return;
    // Rooms and open air then grow into the narrow places, and meet in the middle of the hole between them. Rooms that meet are one.
    spread(0, end, 1);
    const root = k => { while (first[k] !== k) k = first[k]; return k; };
    for (let c = nx; c < last; c++) if (label[c] > 1) for (const d of [c + 1, c + nx]) if (label[d] > 1 && label[d] !== label[c]) first[root(label[d] - 2)] = root(label[c] - 2);
    const place = first.map((_, k) => { const r = root(k); if (r === k) rooms.push({ count: 0, cells: 0, press: 0, holes: [], k }); return r; }), number = place.map(r => rooms.findIndex(q => q.k === r));
    for (let c = 0; c < label.length; c++) if (label[c] > 1) { const k = number[label[c] - 2]; label[c] = k + 2; rooms[k].cells++; }
    for (let k = 0; k < heat.count; k++) { const own = heat.bubble[k] ? 0 : roomOf(heat.x[k], heat.y[k]); if (own > 1) rooms[own - 2].count++; }
    for (const r of rooms) r.press = Math.min(TOP, GAS * r.count / (r.cells * CELL * CELL + POCKET));
    const got = new Map();
    const push = (c, d, p) => { // the face between a cell under pressure and a body
      const k = owner[d]; if (k < 0) return; const item = bodies[k], dx = d - c === 1 ? 1 : c - d === 1 ? -1 : 0, dy = dx ? 0 : d > c ? 1 : -1, f = p * CELL, px = x0 + (c % nx + .5 + .5 * dx) * CELL, py = ((c / nx | 0) + .5 + .5 * dy) * CELL;
      let g = got.get(item); if (!g) got.set(item, g = { item, x: 0, y: 0, turn: 0, px: 0, py: 0, n: 0, most: 0 }); g.x += f * dx; g.y += f * dy; g.turn += (px - item.x) * f * dy - (py - item.y) * f * dx; g.px += px; g.py += py; g.n++; g.most = Math.max(g.most, p);
    };
    soak(push);
    for (let c = nx; c < label.length - nx; c++) if (label[c] > 1) {
      const r = rooms[label[c] - 2];
      for (let q = 0; q < 4; q++) {
        const d = c + side[q]; if (label[d] === label[c]) continue;
        if (near[d] === 2) push(c, d, r.press);
        else if (label[d] === 1) { // a hole
          const px = x0 + (.5 * (c % nx + d % nx) + .5) * CELL, py = (.5 * ((c / nx | 0) + (d / nx | 0)) + .5) * CELL; let h = r.holes.find(h => Math.hypot(h.x / h.n - px, h.y / h.n - py) < .32); if (!h) r.holes.push(h = { x: 0, y: 0, dx: 0, dy: 0, n: 0 });
          h.x += px; h.y += py; h.n++; if (Math.abs(d - c) === 1) h.dx += d - c; else h.dy += Math.sign(d - c);
        }
      }
    }
    for (const r of rooms) {
      for (const h of r.holes) { const l = Math.hypot(h.dx, h.dy); h.x /= h.n; h.y /= h.n; h.wide = l * CELL + 2 * SEAL; if (l) { h.dx /= l; h.dy /= l; } }
      r.holes = r.holes.filter(h => h.dx || h.dy);
    }
    pushes = [...got.values()];
  }
  // Water that touches a room of steam. Its pressure goes evenly from the steam to the open air, or is the same everywhere when it is shut in.
  function soak(push) {
    let end = 0; const last = label.length - nx;
    for (let c = nx; c < last; c++) if (label[c] > 1) for (let q = 0; q < 4; q++) { const d = c + side[q]; if (!label[d] && wet[d] && near[d] < 2) { label[d] = -1; queue[end++] = d; } }
    if (!end) { press.fill(0); return; }
    end = spread(0, end, 2);
    let own = 0, open = false; for (const r of rooms) own = Math.max(own, r.press);
    for (let k = 0; k < end; k++) { const c = queue[k]; if (press[c] === 0) press[c] = own; for (let q = 0; q < 4; q++) if (label[c + side[q]] === 1) open = true; }
    if (!open && rooms.length === 1) for (let k = 0; k < end; k++) press[queue[k]] = own;
    else for (let k = 0; k < SWEEPS; k++) for (let q = 0; q < end; q++) {
      const c = queue[k & 1 ? end - 1 - q : q]; let sum = 0, n = 0;
      for (let j = 0; j < 4; j++) { const d = c + side[j], own = label[d]; if (near[d] === 2) continue; n++; if (own === -1) sum += press[d]; else if (own > 1) sum += rooms[own - 2].press; }
      if (n) press[c] += 1.75 * (sum / n - press[c]);
    }
    for (let k = 0; k < end; k++) { const c = queue[k]; for (let q = 0; q < 4; q++) if (near[c + side[q]] === 2) push(c, c + side[q], press[c]); }
    for (let c = 0; c < label.length; c++) if (label[c] !== -1) press[c] = label[c] > 1 ? rooms[label[c] - 2].press : 0;
    flow = open;
  }
  // Water runs from high to low pressure.
  function drive(dt) {
    for (let i = 0; i < water.count; i++) {
      const c = cellOf(water.x[i], water.y[i]); if (c < nx || c >= label.length - nx || label[c] !== -1) continue;
      const p = d => near[d] === 2 ? press[c] : press[d]; water.vx[i] += (p(c - 1) - p(c + 1)) / (2 * CELL) * dt; water.vy[i] += (p(c - nx) - p(c + nx)) / (2 * CELL) * dt;
    }
  }
  // A long thin wall gives way before a short thick one.
  const strain = g => { const long = 2 * g.item.reach, thick = g.item.area / long; return g.most * (long / thick) ** 2 / (g.item.material.breaks.at * BURST); };
  function shove(g, dt) {
    const { item } = g; if (item.gone) return;
    if (g.most > 2 && breaking.can(item) && strain(g) > 1) { g.most = 0; breaking.crack(item, g.px / g.n, g.py / g.n, 2.5, 7); return; }
    if (item.fixed || item.floats) return;
    const weight = 9.81 * item.body.mass(), up = -g.y, slow = Math.hypot(item.vx, item.vy) < .06;
    // A lid at rest sticks a little: it waits, then jumps.
    if (up > Math.abs(g.x) && (item.shape === "lid" || !linked(item))) { if (slow && item.freed && up < weight) item.freed = false; if (!item.freed) { if (up < HOLD * weight) return; item.freed = true; } }
    if (item.body.isSleeping() && Math.hypot(g.x, g.y) < .1 * weight) return;
    const m = item.body.worldCom(); item.body.applyImpulse({ x: g.x * dt, y: g.y * dt }, true); item.body.applyTorqueImpulse((g.turn - (m.x - item.x) * g.y + (m.y - item.y) * g.x) * dt, true);
  }
  function step(dt) {
    if (!heat.count) { if (rooms.length) clear(); return; }
    if (clock++ % EVERY === 0) { size(); lay(); find(); aim(); }
    if (!rooms.length) return;
    for (const g of pushes) shove(g, dt);
    if (flow) drive(dt);
    for (const r of rooms) for (const h of r.holes) if (r.count && Math.random() < r.count / (r.cells * CELL * CELL) * h.wide * h.speed * THROAT * (1 + (h.wide / WIDE) ** 3) * dt) blow(r, h);
  }
  // The steam closest to a hole goes through it.
  function blow(r, h) {
    const own = rooms.indexOf(r) + 2; let best = -1, least = 1e9;
    for (let k = 0; k < heat.count; k++) { if (heat.bubble[k] || roomOf(heat.x[k], heat.y[k]) !== own) continue; const d = Math.hypot(heat.x[k] - h.x, heat.y[k] - h.y); if (d < least) { least = d; best = k; } }
    if (best < 0) return;
    const side = (Math.random() - .5) * .5 * h.wide, v = h.speed * (.8 + .3 * Math.random()); r.count--;
    heat.x[best] = h.x + .5 * CELL * h.dx - side * h.dy; heat.y[best] = h.y + .5 * CELL * h.dy + side * h.dx; heat.vx[best] = v * h.dx; heat.vy[best] = v * h.dy; heat.age[best] = 0;
  }
  function aim() {
    wind.jets.length = 0;
    for (const r of rooms) for (const h of r.holes) { h.speed = Math.min(FASTEST, JET * Math.sqrt(r.press)); if (h.speed > 1.5) wind.jets.push({ x: h.x, y: h.y, cos: h.dx, sin: h.dy, half: .5 * h.wide, speed: h.speed }); }
    for (const b of bodies) if (b.shape === "boiler") { const c = at(b.x, b.y - .5 * b.look[2]), p = c >= 0 && label[c] ? label[c] > 1 ? rooms[label[c] - 2].press : label[c] < 0 ? press[c] : 0 : 0; b.press = (b.press ?? 0) + .25 * (p - (b.press ?? 0)); }
  }
  function clear() { rooms = []; pushes = []; flow = false; clock = 0; wind.jets.length = 0; press.fill(0); for (const b of bodies) if (b.press) b.press = 0; }
  // Pressure at a place, and whether steam is shut in there.
  return { step, clear, of: (px, py) => { const c = at(px, py); return rooms.length && c >= 0 ? label[c] > 1 ? rooms[label[c] - 2].press : label[c] < 0 ? press[c] : 0 : 0; }, shut: (px, py) => { if (!rooms.length) return false; return roomOf(px, py) > 1; }, held: (px, py) => { const k = rooms.length ? roomOf(px, py) : 0; return k < 0 || k > 1; }, get rooms() { return rooms; } };
}
