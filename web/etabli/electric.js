// Electricity. Each cell, lamp, motor or coil has two terminals; wires, steel chains and steel bodies that touch join them. The laws of Kirchhoff give the current everywhere, so lamps in a row are dim, and lamps side by side are bright.
// A motor is also a dynamo: what turns it makes a current.
const VOLTS = 9, INSIDE = .3, WIRE = .04, SHUT = .02, TOUCH = .02; // volts of a cell; ohms: in a cell, along a wire, in a closed switch, between two pieces of steel that touch
const OHMS = { bulb: 20, motor: 2, coil: 5, fan: 6, projector: 12 }, GRIP = 2.2, SHORT = 14, EVERY = 6, TURNS = 2; // volts of a motor for one radian per second, and newton metres for one ampere; amperes that make a cell smoke; steps between two looks at what touches what; strength of a coil on one cell, compared to a bar magnet
export const metal = b => b.material.key === "steel" && !b.poles && b.shape !== "magnet" && !b.gone;
export const wattsOf = 4; // of a lamp at its full light

export function makeElectric({ world, bodies, links, chains, burning }) {
  let clock = 0, branches = [], count = 0, live = false, table = new Float64Array(0), volts = new Float64Array(0); // branches: { a, b, ohms, item, chain, amps }
  const rotorOf = item => { const l = links.find(l => l.a === item || l.b === item); return l && (l.a === item ? l.b : l.a); };
  // Which node each terminal and each piece of steel is, and what joins them.
  function lay() {
    branches = []; const nodes = new Map(); count = 0; let source = false;
    const node = (item, which = 0) => { let own = nodes.get(item); if (!own) nodes.set(item, own = []); return own[which] ??= count++; };
    const seen = new Set(), todo = [], reach = item => { if (metal(item) && !seen.has(item)) { seen.add(item); todo.push(item); } };
    for (const b of bodies) if (b.poles) {
      b.amps = 0; b.wired = 0; if (b.shape === "cell" || b.shape === "motor") source = true;
      if (b.shape !== "switch" || b.beam) branches.push({ a: node(b, 0), b: node(b, 1), ohms: b.shape === "cell" ? INSIDE : b.shape === "switch" ? SHUT : OHMS[b.shape], item: b, chain: null, amps: 0 });
    }
    for (const c of chains.list) if (!c.cord) {
      c.amps = 0; const [p, q] = c.ends.map(e => e.free || !e.item || !e.item.poles && !metal(e.item) ? null : e); if (!p || !q || p.item === q.item && !p.item.poles) continue;
      const which = e => e.item.poles ? poleAt(e.item, e.x, e.y) : 0;
      for (const e of [p, q]) { if (e.item.poles) e.item.wired |= 1 << which(e); else reach(e.item); }
      branches.push({ a: node(p.item, which(p)), b: node(q.item, which(q)), ohms: WIRE * Math.max(1, c.length), item: null, chain: c, amps: 0 });
    }
    // Steel that touches steel carries the current on.
    while (todo.length) { const b = todo.pop(); for (let k = 0; k < b.body.numColliders(); k++) { const own = b.body.collider(k); world.contactPairsWith(own, other => {
      const o = other.parent()?.userData; if (!o || o === b || o.chain || !metal(o)) return;
      let on = false; world.contactPair(own, other, m => { if (m.numSolverContacts()) on = true; }); if (!on) return;
      reach(o); if (b.body.handle < o.body.handle) branches.push({ a: node(b), b: node(o), ohms: TOUCH, item: null, chain: null, amps: 0 });
    }); } }
    live = source && branches.length > 1; if (table.length < count * (count + 1)) { table = new Float64Array(2 * count * (count + 1)); volts = new Float64Array(2 * count); }
  }
  const pushOf = item => item?.shape === "cell" ? VOLTS : item?.shape === "motor" ? GRIP * item.turns : 0; // from terminal 0 to terminal 1
  // One equation for each node: what comes in goes out.
  function solve() {
    const n = count, wide = n + 1; table.fill(0, 0, n * wide);
    for (const { a, b, ohms, item } of branches) {
      if (a === b) continue; const g = 1 / ohms, e = pushOf(item) * g; table[a * wide + a] += g; table[b * wide + b] += g; table[a * wide + b] -= g; table[b * wide + a] -= g; table[a * wide + n] -= e; table[b * wide + n] += e;
    }
    for (let i = 0; i < n; i++) table[i * wide + i] += 1e-7;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const f = table[j * wide + i] / table[i * wide + i]; if (f) for (let k = i; k <= n; k++) table[j * wide + k] -= f * table[i * wide + k]; }
    for (let i = n - 1; i >= 0; i--) { let s = table[i * wide + n]; for (let k = i + 1; k < n; k++) s -= table[i * wide + k] * volts[k]; volts[i] = s / table[i * wide + i]; }
    for (const s of branches) { s.amps = (volts[s.a] - volts[s.b] + pushOf(s.item)) / s.ohms; if (Math.abs(s.amps) < 1e-4) s.amps = 0; if (s.chain) s.chain.amps = s.amps; else if (s.item) s.item.amps = s.amps; }
  }
  function step(dt) {
    if (clock++ % EVERY === 0) lay();
    for (const b of bodies) if (b.shape === "motor") { b.rotor = rotorOf(b); b.turns = b.rotor ? b.rotor.spin - b.spin : 0; }
    if (live) solve();
    for (const c of chains.list) if (c.wire && c.amps) c.flow = (c.flow ?? 0) + Math.sign(c.amps) * Math.min(3, .5 + 1.2 * Math.abs(c.amps)) * dt; // for the picture
    for (const { item: b } of branches) {
      if (!b || b.gone) continue; const amps = Math.abs(b.amps), share = amps * amps * (OHMS[b.shape] ?? 0);
      if (b.shape === "bulb") b.glow = share < .02 ? 0 : 5 * Math.min(1.5, Math.pow(share / wattsOf, .8));
      if (b.shape === "coil") b.power = TURNS * b.amps * (INSIDE + OHMS.coil) / VOLTS;
      // A fan or a projector works on its own as long as no wire holds it.
      if ((b.shape === "fan" || b.shape === "projector") && b.wired) { const much = Math.min(1.2, amps * (INSIDE + OHMS[b.shape]) / VOLTS); b.beam = much < .05 ? 0 : b.shape === "fan" ? 1 : Math.min(1, much); if (b.shape === "fan") b.speed = 6 * much; }
      if (b.shape === "motor" && b.rotor && amps) {
        const own = b.rotor.body, still = 1 / Math.max(1e-6, own.principalInertia()), pull = GRIP * b.amps * dt / (1 + dt * GRIP * GRIP / OHMS.motor * still); // the motor alone never takes it past its own speed
        own.applyTorqueImpulse(-pull, true); if (!b.fixed) b.body.applyTorqueImpulse(pull, true);
      }
      if (b.shape === "cell" && amps > SHORT && Math.random() < 4 * dt) burning.puff(b.x, b.y - b.look[2], .35);
    }
  }
  return { step, clear() { branches = []; live = false; clock = 0; }, get branches() { return branches; } };
}
// The terminal closest to a place of the body.
export function poleAt(item, x, y) { const [p, q] = item.poles; return Math.hypot(p[0] - x, p[1] - y) <= Math.hypot(q[0] - x, q[1] - y) ? 0 : 1; }
