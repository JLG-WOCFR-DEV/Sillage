// Wet sand. Water spreads from grain to grain, and the thin bridges that it makes between them hold them together: a heap keeps steep sides, a hand takes a lump.
// Dry sand runs, and so does sand full of water: a bridge needs air around it.
const CELL = .09, EVERY = 4; // the search for neighbours, in metres, and every how many steps
const GAP = .012, DAMP = [.03, .12], SOAKED = 1.2; // a bridge crosses this gap; it starts and is full at these moistures; drops all around a grain undo its bridges
const STIFF = .3, STICK = .2, YIELD = .04; // how a bridge pulls back, how it slows, how far it stretches before it gives way
const SPREAD = 8, FULL = .5, FALL = 20; // moisture evens out, and what is over FULL runs down
const DEEP = .1, INSIDE = 5; // a grain with this many neighbours dries ten times slower
const REST = 60, STILL = .005, FEW = .05; // a lump sleeps when all its grains but a few have moved less than STILL in REST steps

export function makeSand({ water, bodies, step }) {
  let tick = 0, last = 0, grains = [], bridges = new Map(), wet = false; const cells = new Map();
  const under = b => water.count > 0 && (b.touched > SOAKED * b.edge || water.inPool(b.x, b.y));
  const strength = b => under(b) ? 0 : Math.min(1, Math.max(0, (b.wet - DAMP[0]) / (DAMP[1] - DAMP[0])));
  // Two grains that touch or nearly, one of them wet. A bridge remembers how they stood when it was made.
  function look() {
    grains = bodies.filter(b => b.material.key === "sand"); wet = grains.some(b => b.wet > 0); if (!wet) { for (const b of grains) b.beside = 0; bridges.clear(); return; }
    cells.clear(); const key = (i, j) => i * 4096 + j, old = bridges; bridges = new Map();
    for (const b of grains) { b.no ??= ++last; b.beside = 0; const k = key(Math.floor(b.x / CELL), Math.floor(b.y / CELL)), list = cells.get(k); if (list) list.push(b); else cells.set(k, [b]); }
    for (const a of grains) {
      const i = Math.floor(a.x / CELL), j = Math.floor(a.y / CELL);
      for (let u = -1; u < 2; u++) for (let v = -1; v < 2; v++) for (const b of cells.get(key(i + u, j + v)) ?? []) if (a.no < b.no) {
        const dx = b.x - a.x, dy = b.y - a.y; if (Math.hypot(dx, dy) - a.reach - b.reach > GAP) continue; a.beside++; b.beside++;
        if (a.wet || b.wet) { const k = a.no * 67108864 + b.no; bridges.set(k, old.get(k) ?? { a, b, dx, dy }); }
      }
    }
  }
  function hold() {
    const turn = tick++ % EVERY === 0; if (turn || grains.some(b => b.gone)) look(); if (turn) share(EVERY * step); if (!wet) return;
    for (const b of grains) { const s = b.grip = strength(b), stiff = s > .5; if (stiff !== !!b.stiff) { b.stiff = stiff; b.body.lockRotations(stiff, !stiff); } b.px = b.py = 0; }
    for (const p of bridges.values()) {
      const { a, b } = p, s = Math.min(a.grip, b.grip), dx = b.x - a.x, dy = b.y - a.y; if (!s) { p.dx = dx; p.dy = dy; continue; }
      let ex = dx - p.dx, ey = dy - p.dy; const far = Math.hypot(ex, ey); if (far > YIELD) { const k = YIELD / far; ex *= k; ey *= k; p.dx = dx - ex; p.dy = dy - ey; } // it gives way
      const m = s * Math.min(a.mass ??= a.body.mass(), b.mass ??= b.body.mass()), jx = m * (STIFF / step * ex + STICK * (b.vx - a.vx)), jy = m * (STIFF / step * ey + STICK * (b.vy - a.vy)); a.px += jx; a.py += jy; b.px -= jx; b.py -= jy;
    }
    if (tick % REST === 0) rest();
    for (const b of grains) if ((b.px || b.py) && !b.fixed && !b.gone && !b.body.isSleeping()) b.body.applyImpulse({ x: b.px, y: b.py }, false);
  }
  // Water goes from the wetter grain to the drier one, and what a grain cannot hold runs down.
  function share(dt) {
    for (const b of grains) if (b.wet < 1 && under(b) && (b.beside < 2 || Math.abs(b.vy) > .4)) b.wet = 1; // it falls through water
    for (const { a, b } of bridges.values()) {
      const down = (b.y - a.y) / (a.reach + b.reach), high = down > 0 ? a : b, low = down > 0 ? b : a;
      const given = Math.min(1 - low.wet, high.wet, .25 * Math.min(1, SPREAD * dt) * (high.wet - low.wet) + Math.min(.4, FALL * dt) * Math.abs(down) * Math.max(0, high.wet - FULL)); high.wet -= given; low.wet = Math.max(0, low.wet + given);
    }
  }
  // Packed grains always tremble a little, too much for Rapier to let them sleep. A lump sleeps as a whole once nearly all of it stays in place.
  function rest() {
    const up = new Map(), top = b => { while (up.get(b) !== b) { up.set(b, up.get(up.get(b))); b = up.get(b); } return b; }, lumps = new Map();
    for (const { a, b } of bridges.values()) { for (const g of [a, b]) if (!up.has(g)) up.set(g, g); up.set(top(a), top(b)); }
    for (const b of up.keys()) { const far = Math.hypot(b.x - b.ax, b.y - b.ay), t = top(b); let l = lumps.get(t); if (!l) lumps.set(t, l = { all: [], moved: 0 }); l.all.push(b); l.moved += far < STILL ? 0 : far < 8 * STILL ? 1 : 1e6; b.ax = b.x; b.ay = b.y; }
    for (const { all, moved } of lumps.values()) if (moved <= FEW * all.length) for (const b of all) if (!b.body.isSleeping()) b.body.sleep();
  }
  return { step: hold, drying: b => b.beside >= INSIDE ? DEEP : 1, get bridges() { return bridges.size; } };
}
