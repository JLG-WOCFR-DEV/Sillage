// Chains of the workbench. A chain keeps its two ends, 0 (start) and 1 (arrival), and its length, so that all three can be changed later.
// `cord`: true for a fuse, which burns from link to link (powder.js).
// `wire`: 0, or the colour of an electric wire. It holds to the terminals of electric things, and goes in front of all bodies.
// An end holds to the wall behind (item null), to a body (item), or hangs free (free). x, y: place on the wall, or on the body from its middle.
import { poleAt } from "./electric.js";
const PITCH = .24, THICK = .045, REEL = 2.5, MOVE = 9; // metres of one link, half thickness, metres per second of the winch and of a moved end
export const SHORTEST = .4, LONGEST = 25;
const COLOURS = [[.80, .15, .12], [.10, .11, .13], [.14, .36, .76], [.93, .70, .16], [.18, .52, .30]];

// n + 1 points at equal distances along a line of points.
function share(points, n) {
  const at = [0]; for (let i = 1; i < points.length; i++) at.push(at[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  return Array.from({ length: n + 1 }, (_, k) => {
    const s = at.at(-1) * k / n; let i = 1; while (i < at.length - 1 && at[i] < s) i++;
    const t = Math.min(1, Math.max(0, (s - at[i - 1]) / (at[i] - at[i - 1] || 1)));
    return [0, 1].map(c => points[i - 1][c] + (points[i][c] - points[i - 1][c]) * t);
  });
}
// A hanging line of a given length between two points; a straight one when the length is not enough.
export function hanging(a, b, length, ground = Infinity) {
  const line = sag => Array.from({ length: 41 }, (_, i) => { const t = i / 40; return [a.x + (b.x - a.x) * t, Math.min(ground, a.y + (b.y - a.y) * t + 4 * sag * t * (1 - t))]; });
  const long = points => points.reduce((s, p, i) => i ? s + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0, 0);
  let low = 0, high = length;
  if (Math.hypot(a.x - b.x, a.y - b.y) >= length) return line(0);
  for (let i = 0; i < 24; i++) { const sag = (low + high) / 2; if (long(line(sag)) < length) low = sag; else high = sag; }
  return line(low);
}

export function makeChains({ R, world, walls, add, discard, step: STEP, ground, room }) {
  const chains = [], ownerOf = new Map(); // body handle → chain, for the contacts
  const place = end => { // where an end is on the canvas
    if (!end.item) return { x: end.x, y: end.y };
    const p = end.item.body.translation(), a = end.item.body.rotation(), c = Math.cos(a), s = Math.sin(a);
    return { x: p.x + end.x * c - end.y * s, y: p.y + end.x * s + end.y * c };
  };
  const tip = (link, side) => { const p = link.body.translation(), a = link.body.rotation(), h = side * link.half; return [p.x + h * Math.cos(a), p.y + h * Math.sin(a)]; };
  const line = chain => [...chain.links.map(l => tip(l, -1)), tip(chain.links.at(-1), 1)];
  const endPlace = (chain, which) => { const end = chain.ends[which]; if (!end.free) return place(end); const [x, y] = which ? tip(chain.links.at(-1), 1) : tip(chain.links[0], -1); return { x, y }; };
  const firm = end => !end.free && (!end.item || end.item.fixed);
  const apart = chain => { const a = endPlace(chain, 0), b = endPlace(chain, 1); return Math.hypot(a.x - b.x, a.y - b.y); };
  // Between two points that cannot move, a chain is at least as long as the way.
  const least = chain => firm(chain.ends[0]) && firm(chain.ends[1]) ? Math.max(SHORTEST, apart(chain)) : SHORTEST;

  const turnOn = (a, pa, link, side) => { const j = world.createImpulseJoint(R.JointData.revolute(pa, { x: side * link.half, y: 0 }), a, link.body, true); j.setContactsEnabled(false); return j; };
  function untie(chain, which) { const j = chain.joints[which]; if (j) world.removeImpulseJoint(j, true); chain.joints[which] = null; }
  function tie(chain, which) {
    untie(chain, which);
    const end = chain.ends[which], link = which ? chain.links.at(-1) : chain.links[0];
    if (!end.free) chain.joints[which] = turnOn(end.item?.body ?? walls, { x: end.x, y: end.y }, link, which ? 1 : -1);
    // A rope from end to end carries the weight: a heavy load does not stretch the links.
    if (chain.rope) world.removeImpulseJoint(chain.rope, true);
    const [a, b] = chain.ends; chain.rope = null;
    if (!a.free && !b.free && !(firm(a) && firm(b)) && a.item !== b.item) { chain.rope = world.createImpulseJoint(R.JointData.rope(chain.length * 1.005, { x: a.x, y: a.y }, { x: b.x, y: b.y }), a.item?.body ?? walls, b.item?.body ?? walls, true); chain.rope.setContactsEnabled(true); }
  }
  // Makes the links again along a line of points, for the length of the chain. `speeds` gives the speed at a share of the way.
  function build(chain, points, speeds = null, burns = chain.links.map(fireOf)) {
    const n = Math.max(2, Math.round(chain.length / PITCH)), half = chain.length / n / 2;
    if (room() + chain.links.length < n) return false;
    release(chain);
    const p = share(points, n);
    for (let i = 0; i < n; i++) {
      const link = add({ ...(chain.wire ? { shape: "wire", size: [half * 1.05, .02], material: "wire", color: COLOURS[(chain.wire - 1) % COLOURS.length] } : chain.cord ? { shape: "cord", size: [half * 1.1, .028], material: "cord" } : { shape: "link", size: [half * 1.12, THICK, i & 1], material: "steel", color: [.62, .66, .72] }), x: (p[i][0] + p[i + 1][0]) / 2, y: (p[i][1] + p[i + 1][1]) / 2, angle: Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0]), group: 0x0002fffd, hooks: true });
      link.body.setAngularDamping(.6); link.half = half; link.chain = chain; if (chain.cord && burns.length) setFire(link, burns[Math.floor((i + .5) / n * burns.length)]);
      if (speeds) { const v = speeds((i + .5) / n); link.body.setLinvel({ x: v[0], y: v[1] }, true); }
      ownerOf.set(link.body.handle, chain);
      if (i) turnOn(chain.links[i - 1].body, { x: half, y: 0 }, link, -1);
      chain.links.push(link);
    }
    chain.built = chain.length; tie(chain, 0); tie(chain, 1);
    return true;
  }
  const fireOf = link => [link.burning, link.burnt ?? 0, link.side ?? 0];
  function setFire(link, [burning, burnt, side]) { if (!burning && !burnt) return; Object.assign(link, { burning, burnt, side }); link.look[side < 0 ? 2 : 3] = side * link.half * (1 - 2 * burnt); }
  function release(chain) {
    untie(chain, 0); untie(chain, 1); if (chain.rope) world.removeImpulseJoint(chain.rope, true); chain.rope = null;
    for (const link of chain.links) { ownerOf.delete(link.body.handle); discard(link); }
    chain.links = [];
  }
  // The chain hangs at rest between its ends, at once.
  const lay = chain => build(chain, hanging(endPlace(chain, 0), endPlace(chain, 1), chain.length, ground()));
  // Same place and same motion, with another number of links.
  function refit(chain) {
    const moved = chain.links.map(l => { const v = l.body.linvel(); return [v.x, v.y]; });
    return build(chain, line(chain), t => moved[Math.min(moved.length - 1, Math.floor(t * moved.length))]);
  }

  // ends: { item, x, y } in metres of the canvas; free: true to let it hang.
  function make(from, to, { length = null, cord = false, wire = 0 } = {}) {
    if (wire === true) wire = 1 + chains.filter(c => c.wire).length % COLOURS.length;
    const chain = { cord, wire, links: [], joints: [null, null], rope: null, ends: [{}, {}], length: 0, wanted: 0, built: 0, moving: null };
    const way = Math.hypot(from.x - to.x, from.y - to.y);
    // Between two firm points a little slack makes it hang; a load is held as it is.
    [from, to].forEach((e, i) => { chain.ends[i] = { ...hook(e.item, e.x, e.y, wire), free: false }; });
    chain.length = chain.wanted = Math.min(LONGEST, Math.max(SHORTEST, length ?? way * (wire ? 1.2 : firm(chain.ends[0]) && firm(chain.ends[1]) ? 1.06 : 1)));
    if (!lay(chain)) return null;
    [from, to].forEach((e, i) => { if (e.free) setFree(chain, i, true); });
    chains.push(chain);
    return chain;
  }
  function hook(item, x, y, wire = 0) {
    if (!item || item.chain) return { item: null, x, y }; // the links of a chain change too often to hold another one
    const p = item.body.translation(), a = item.body.rotation(), c = Math.cos(a), s = Math.sin(a), dx = x - p.x, dy = y - p.y;
    const at = { item, x: dx * c + dy * s, y: dy * c - dx * s }; if (wire && item.poles) [at.x, at.y] = item.poles[poleAt(item, at.x, at.y)]; return at;
  }
  function setFree(chain, which, free, item = null) {
    const at = endPlace(chain, which);
    if (chain.moving?.which === which) chain.moving = null; // it stops where it is
    chain.ends[which] = { ...hook(free ? null : item, at.x, at.y, chain.wire), free };
    tie(chain, which);
  }
  // Moves an end; it leaves what it held to. With `now` (pause), the chain is laid again at once; otherwise it follows with its weight.
  function moveEnd(chain, which, x, y, now = false) {
    const end = chain.ends[which];
    if (end.free || end.item) setFree(chain, which, false);
    if (!now) { chain.moving = { which, x, y }; return; }
    chain.moving = null; Object.assign(chain.ends[which], { x, y });
    // Never shorter than the way: a load too far would be thrown when time starts again.
    chain.length = chain.wanted = Math.max(chain.length, apart(chain));
    lay(chain);
  }
  // Lets go of a moved end: it holds to this body, or to the wall, as soon as it gets there.
  function dropEnd(chain, which, item, x, y, now = false) {
    moveEnd(chain, which, x, y, now);
    const goal = hook(item, x, y, chain.wire); if (now) land(chain, which, goal); else chain.moving.goal = goal;
  }
  function land(chain, which, goal) { chain.moving = null; if (goal.item) { chain.ends[which] = { ...goal, free: false }; tie(chain, which); } }
  function setLength(chain, length, now = false) {
    chain.wanted = Math.min(LONGEST, Math.max(length, least(chain)));
    if (now) { chain.length = Math.max(chain.wanted, Math.min(chain.length, apart(chain))); lay(chain); } // the winch does the rest later
  }
  // A chain becomes a fuse or a wire, or the other way.
  function setKind(chain, { cord = false, wire = 0 }) { chain.cord = cord; chain.wire = wire; if (wire) chain.ends.forEach((e, i) => { if (e.item?.poles) { [e.x, e.y] = e.item.poles[poleAt(e.item, e.x, e.y)]; } }); refit(chain); }
  function step() {
    for (const chain of chains) {
      const { moving, ends } = chain;
      if (moving) {
        if (moving.goal) Object.assign(moving, place(moving.goal)); // a body may move meanwhile
        const end = ends[moving.which], other = ends[1 - moving.which], dx = moving.x - end.x, dy = moving.y - end.y, d = Math.hypot(dx, dy), go = Math.min(1, MOVE * STEP / (d || 1));
        end.x += dx * go; end.y += dy * go;
        // Too short for a firm place at the other end: the chain gets longer.
        if (firm(other)) { const need = Math.min(LONGEST, least(chain)); if (need > chain.length) { chain.length = need; chain.wanted = Math.max(chain.wanted, need); } }
        chain.joints[moving.which].setAnchor1({ x: end.x, y: end.y });
        if (chain.rope) chain.rope[moving.which ? "setAnchor2" : "setAnchor1"]({ x: end.x, y: end.y });
        (moving.which ? chain.links.at(-1) : chain.links[0]).body.wakeUp(); if (d > 1e-4) other.item?.body.wakeUp();
        if (moving.goal && d < .02) land(chain, moving.which, moving.goal);
      }
      const gap = chain.wanted - chain.length;
      if (gap) chain.length += Math.sign(gap) * Math.min(Math.abs(gap), REEL * STEP);
      if (Math.abs(chain.length - chain.built) >= .05 || !gap && chain.length !== chain.built) refit(chain);
    }
  }
  // A link is taken away: what is left on each side is a chain of its own, open where it was cut.
  function cut(link) {
    const chain = link.chain, i = chain.links.indexOf(link), unit = 2 * link.half, right = chain.links.slice(i + 1), left = chain.links.slice(0, i);
    if (chain.rope) world.removeImpulseJoint(chain.rope, true);
    ownerOf.delete(link.body.handle); discard(link);
    const open = () => ({ item: null, x: 0, y: 0, free: true });
    const part = (links, ends, joints) => { const c = { cord: chain.cord, wire: chain.wire, links, ends, joints, rope: null, length: links.length * unit, moving: null }; c.wanted = c.built = c.length; for (const l of links) { l.chain = c; ownerOf.set(l.body.handle, c); } return c; };
    const rest = [left.length && part(left, [chain.ends[0], open()], [chain.joints[0], null]), right.length && part(right, [open(), chain.ends[1]], [null, chain.joints[1]])].filter(Boolean);
    chains.splice(chains.indexOf(chain), 1, ...rest);
  }
  function remove(chain) { release(chain); chains.splice(chains.indexOf(chain), 1); }
  // A body leaves the bench: Rapier takes its joints with it.
  function forget(item) { for (const chain of chains) { if (chain.moving?.goal?.item === item) chain.moving.goal = { item: null, x: chain.moving.x, y: chain.moving.y }; chain.ends.forEach((end, i) => { if (end.item === item) { chain.joints[i] = null; chain.rope = null; chain.ends[i] = { item: null, x: 0, y: 0, free: true }; } }); } }
  // A chain goes through the bodies that hold it, so it can start from their middle.
  const hooks = {
    filterContactPair(c1, c2, b1, b2) { const chain = ownerOf.get(b1) ?? ownerOf.get(b2), other = ownerOf.has(b1) ? b2 : b1; if (chain?.wire && other !== walls.handle) return null; return chain?.ends.some(e => e.item && (e.item.body.handle === other || e.item.soft?.nodes.some(n => n.body.handle === other))) ? null : R.SolverFlags.COMPUTE_IMPULSE; },
    filterIntersectionPair: () => true
  };
  function endAt(x, y, reach, list = chains) { let best = null, near = reach; for (const chain of list) for (const which of [0, 1]) { const p = endPlace(chain, which), d = Math.hypot(p.x - x, p.y - y); if (d < near) { near = d; best = { chain, which }; } } return best; }

  const save = indexOf => chains.map(({ cord, wire, links, ends, length, wanted }) => ({ cord, wire, length, wanted, ends: ends.map(({ item, x, y, free }) => ({ item: item ? indexOf(item) : -1, x, y, free })), links: links.map(l => { const p = l.body.translation(), v = l.body.linvel(); return [p.x, p.y, l.body.rotation(), l.half, v.x, v.y, ...fireOf(l)]; }) }));
  function load(list, items) {
    for (const { cord, wire = 0, length, wanted, ends, links } of list) {
      const chain = { cord, wire, links: [], joints: [null, null], rope: null, ends: ends.map(e => ({ ...e, item: items[e.item] ?? null })), length, wanted, built: 0, moving: null };
      const points = [...links, null].map((l, i) => { const [x, y, a, h] = l ?? links[i - 1], s = l ? -h : h; return [x + s * Math.cos(a), y + s * Math.sin(a)]; });
      if (build(chain, points, t => links[Math.min(links.length - 1, Math.floor(t * links.length))].slice(4, 6), links.map(l => l.slice(6)))) chains.push(chain);
    }
  }
  return { list: chains, make, setKind, remove, cut, forget, moveEnd, dropEnd, setFree, setLength, least, endPlace, endAt, line, place, hook, hooks, step, save, load, clear() { for (const c of [...chains]) remove(c); } };
}
