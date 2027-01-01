// The workbench itself: bodies (Rapier), water, joints and the hand that grabs. No drawing here, so it also runs in Node for the tests.
// Metres, seconds, y towards the bottom like the screen.
import { materials, materialIndex } from "./materials.js";
import { shapes } from "./shapes.js";
import { makeWater, DROP, SPACING as DROP_SIDE } from "./water.js";
import { makeChains } from "./chains.js";
import { makeHeat, COLD } from "./heat.js";
import { makeOptics } from "./optics.js";
import { makeBurning } from "./burning.js";
import { makeOilFire } from "./oilfire.js";
import { makeWind } from "./wind.js";
import { makeEmbers } from "./embers.js";
import { makePowder } from "./powder.js";
import { makePressure } from "./pressure.js";
import { makeAir } from "./air.js";
import { makeElectric } from "./electric.js";
import { makeMagnet } from "./magnet.js";
import { makeSoft, SOFT_SHAPES } from "./soft.js";
import { makeSoftFire } from "./softfire.js";
import { makeSoftMelt } from "./softmelt.js";
import { makeBlade } from "./blade.js";
import { makeMelt } from "./melt.js";
import { makeSponge } from "./sponge.js";
import { makeSand } from "./sand.js";
import { makeBreaking, cutParts, solidOf, within } from "./breaking.js";
import { makeCells, packCells, outline, nearestCell, pieces } from "./cells.js";

export const HEIGHT = 10; // metres shown, from top to bottom
const STEP = 1 / 120, WATER_STEPS = 2, GRAVITY = 9.81;
export const MAX_BODIES = 1400;

// Edges of a convex outline, as outward normal and distance; its middle and its reach from there.
function readPart(part) {
  if (part.ball) return { ball: part.ball, x: 0, y: 0, reach: part.ball };
  const p = part.points, x = p.reduce((s, q) => s + q[0], 0) / p.length, y = p.reduce((s, q) => s + q[1], 0) / p.length;
  const edges = p.map((a, i) => {
    const b = p[(i + 1) % p.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let nx = (b[1] - a[1]) / l, ny = (a[0] - b[0]) / l;
    if (nx * (x - a[0]) + ny * (y - a[1]) > 0) { nx = -nx; ny = -ny; }
    return [nx, ny, nx * a[0] + ny * a[1]];
  });
  return { edges, x, y, reach: Math.max(...p.map(q => Math.hypot(q[0] - x, q[1] - y))) };
}

export function makeWorld(R, { width = 16, impact } = {}) {
  const world = new R.World({ x: 0, y: GRAVITY });
  world.timestep = STEP;
  world.numSolverIterations = 8;
  const water = makeWater(), bodies = [], links = [];
  let time = 0, held = null, edges = { left: 0, right: width }, floor = true;
  const walls = world.createRigidBody(R.RigidBodyDesc.fixed());
  let wallParts = [];

  function fill(body, parts, { density, friction, group, hooks }, m) {
    let area = 0;
    for (const part of parts) {
      const desc = part.ball ? R.ColliderDesc.ball(part.ball) : part.half ? R.ColliderDesc.cuboid(...part.half) : R.ColliderDesc.convexHull(new Float32Array(part.points.flat()));
      if (part.at) desc.setTranslation(...part.at);
      desc.setDensity((density ?? m.density) * (part.heavy ?? 1)).setFriction(friction ?? m.friction).setRestitution(m.bounce);
      if (group) desc.setCollisionGroups(group);
      if (hooks) desc.setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS);
      const collider = world.createCollider(desc, body);
      area += collider.volume();
    }
    return area;
  }
  const storeOf = (area, m) => Math.max(.002, area * m.density * (m.key === "steel" ? .11 : .2));
  // The water that a body drank weighs too. `load`: how many times denser it is than when dry and in its full shape (`squash`, see sponge.js). A grain of sand holds less than a drop: it stays as it is.
  function weigh(item) {
    if (item.room < 1) return;
    const load = (1 + item.wet * item.material.room * DROP / (item.spec.density ?? item.material.density)) / (item.squash ? item.squash[0] * item.squash[1] : 1); if (load === item.load || load > 1 && Math.abs(load / item.load - 1) < .01) return;
    for (let k = item.body.numColliders(); k--;) { const c = item.body.collider(k); c.setDensity(c.density() * load / item.load); }
    item.load = load; if (!item.fixed) item.body.wakeUp();
  }
  // Farthest point of a body from the origin of its frame.
  const reachOf = parts => Math.max(...parts.map(p => p.ball ?? Math.max(...p.points.map(q => Math.hypot(q[0], q[1])))));
  // Fire or a shock took a part of the body away.
  function reshape(item) {
    const { body, spec, cells, material: m } = item, parts = solidOf(spec, cells), size = cells && outline(cells); if (!parts.length) return remove(item);
    while (body.numColliders()) world.removeCollider(body.collider(0), true);
    item.area = fill(body, parts, spec, m); item.load = 1; item.parts = parts.map(readPart); item.store = storeOf(item.area, m); item.room = m.room * item.area; item.reach = spec.cut || !size ? reachOf(parts) : size.reach; item.edge = size ? size.round / DROP_SIDE : undefined;
    // What was fixed to the lost part comes off.
    const gone = p => cells && nearestCell(cells, p.x, p.y).far > 1.5 * Math.max(cells.sx, cells.sy) || spec.cut && !within(spec.cut, p.x, p.y, .06);
    for (const l of links.filter(l => l.a === item && gone(l.joint.anchor2()) || l.b === item && gone(l.joint.anchor1()))) unpin(l);
    if (chains.list.some(c => c.ends.some(e => e.item === item && gone(e)))) chains.forget(item);
    if (held?.item === item && gone(held.point)) held = null;
  }
  // After a loss of cells, by fire or by melting: the body gets smaller, or falls into pieces. Pieces of `least` cells or fewer are lost, `lose(cell, share)` says where.
  // Gives the new bodies, or null when nothing is left.
  function divide(item, least, lose) {
    const c = item.cells, list = pieces(c), big = list.filter(p => p.length > least), hook = holds(item)[0], v = { x: item.vx, y: item.vy }, sum = p => p.reduce((s, i) => s + c.left[i], 0), total = sum(list.flat());
    for (const p of list) if (!big.includes(p)) for (const i of p) { lose(i, c.left[i]); if (item.stock) item.stock *= 1 - c.left[i] / total; c.left[i] = c.heat[i] = 0; }
    c.sum = undefined; if (!big.length) { remove(item); return null; }
    const held_ = hook && nearestCell(c, hook.x, hook.y).cell, own = big.find(p => p.includes(held_)) ?? big.reduce((a, b) => b.length > a.length ? b : a), rest = big.reduce((s, p) => s + sum(p), 0), stock = item.stock;
    const others = big.filter(p => p !== own).map(p => { const left = new Float32Array(c.left.length); for (const i of p) left[i] = c.left[i]; return { left, heat: c.heat.slice(), black: c.black, share: sum(p) / rest }; }), made = [];
    for (const o of others) for (let i = 0; i < c.left.length; i++) if (o.left[i] > 0) c.left[i] = 0;
    for (const o of others) { const piece = part(item, { cells: o, stock: stock * o.share }, v); if (piece) { if (stock) item.stock -= stock * o.share; made.push(piece); } }
    reshape(item); return made;
  }
  // A new body, part of another one: same place, same speed, same state.
  function part(item, own, v) {
    const piece = add({ ...item.spec, fixed: false, x: item.x, y: item.y, angle: Math.atan2(item.sin, item.cos), color: item.color, glow: item.glow, hot: item.hot, burning: item.burning, char: item.char, seed: item.seed, ...own }); if (!piece) return null;
    const m = piece.body.worldCom(), w = item.spin; piece.body.setAngvel(w, true); piece.body.setLinvel({ x: v.x - w * (m.y - item.y), y: v.y + w * (m.x - item.x) }, true); readBody(piece); piece.wet = item.wet;
    return piece;
  }
  // A shock breaks a body along lines: each of `list` is { cut, area }. The part that something holds, or else the largest one, stays the body itself. Gives all the pieces.
  function split(item, list) {
    const all = list.reduce((s, p) => s + p.area, 0), hook = holds(item)[0], own = hook && list.find(p => within(p.cut, hook.x, hook.y, .01)) || list.reduce((a, b) => b.area > a.area ? b : a), c = item.cells, { stock, drunk } = item, made = [item], v = { x: item.vx, y: item.vy };
    const inside = cut => { if (!c) return null; const left = c.left.slice(); for (let i = 0; i < left.length; i++) if (!within(cut, c.x0 + (i % c.nx + .5) * c.sx, c.y0 + ((i / c.nx | 0) + .5) * c.sy, .6 * Math.max(c.sx, c.sy))) left[i] = 0; return { left, heat: c.heat.map((h, i) => left[i] > 0 ? h : 0), black: c.black.slice() }; };
    if (item.fixed) { item.fixed = item.spec.fixed = false; item.body.setBodyType(R.RigidBodyType.Dynamic, true); item.body.enableCcd(true); }
    const mine = inside(own.cut);
    for (const p of list) if (p !== own) { const share = p.area / all, piece = part(item, { cut: p.cut, cells: inside(p.cut), stock: stock * share }, v); if (!piece) continue; if (stock) item.stock -= stock * share; piece.drunk = drunk * share; item.drunk -= drunk * share; made.push(piece); }
    item.spec.cut = own.cut; if (c) { c.left = mine.left; c.heat = mine.heat; c.sum = undefined; c.gain?.fill(0); c.version++; }
    if (item.burning) for (const p of made) { p.fires = []; p.clock = 1; p.fed = item.fed; }
    reshape(item); return made;
  }
  // Where joints and chains hold a body: the piece with that place stays the body itself.
  function holds(item) { return [...links.flatMap(l => l.a === item ? [l.joint.anchor2()] : l.b === item ? [l.joint.anchor1()] : []), ...chains.list.flatMap(c => c.ends.filter(e => e.item === item)), ...(held?.item === item ? [held.point] : [])]; }
  // A soft body is many small ones: `add` gives the one in its middle, and `item.soft` is the whole.
  function add(asked) {
    const m = materials[materialIndex[asked.material ?? "plastic"]]; if (asked.shape === "node" || !(m.soft && SOFT_SHAPES.has(asked.shape) || asked.shape === "sheet")) return addOne(asked);
    const body = soft.make(asked, m); if (!body) return null; const near = p => Math.hypot(...p); return body.nodes[body.rest.reduce((best, p, i) => near(p) < near(body.rest[best]) ? i : best, 0)];
  }
  function addOne({ shape, size, material = "plastic", x, y, angle = 0, fixed = false, color = null, glow = 0, friction, density, group, hooks, fire = 0, hot = COLD, beam = 0, safe = false, name, burning = 0, char = 0, seed = bodies.length * .618 % 1, cells = null, cut = null, chill = 0, stock = 0 }) {
    if (bodies.length >= MAX_BODIES) return null;
    const m = materials[materialIndex[material]], form = shapes[shape](...[size].flat());
    const body = world.createRigidBody((fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic()).setTranslation(x, y).setRotation(angle).setAngularDamping(.05));
    if (form.floats) { body.setGravityScale(0, false); body.setLinearDamping(6); body.setAngularDamping(6); body.setAdditionalMassProperties(400, { x: 0, y: 0 }, 300 * form.reach * form.reach, false); } // so heavy that a wire does not pull it
    if (form.airy) body.setAngularDamping(2.5);
    if (form.node) body.lockRotations(true, false);
    // A thin fast body must not cross another one.
    if (!fixed && !form.node && (form.reach < .25 || cut)) body.enableCcd(true);
    // `cells`: what fire has left of it, see cells.js. `cut`: what a shock has left of it, see breaking.js.
    const base = cutParts(form.parts, cut), whole = base.map(readPart), rest = cells ? makeCells(whole, form.parts, seed, cells) : null, solid = rest ? solidOf({ cut }, rest) : base, area = fill(body, solid, { density, friction, group, hooks }, m);
    // `fire`: 1 for a burner that is lit. `beam`: 1 for a projector that shines or a fan that blows. `burning`: 1 while the body itself burns, `char`: share already burnt; `fed`: 0 to 1, how much the wind feeds its fire; `safe`: a scene needs it, it never burns. `hot`: degrees; `store`: heat it takes to gain one, compared to a square metre of water.
    // `name`: how a scene finds this body again after Undo or in a file. `chill`: 1 for a cold plate that runs. `stock`: drops that a body gives when it melts.
    const item = { body, fire, beam, chill, stock: m.melts ? stock || area * m.density / DROP : 0, burning, char, fed: 0, area, doused: 0, floats: !!form.floats, hot, store: form.node && m.burns ? .008 : storeOf(area, m), cells: rest, spec: { shape, size, material, fixed, friction, density, group, safe: safe || shape === "aerostat", cut, name }, shape, look: form.look, poles: form.poles, slick: form.slick, reach: cut ? reachOf(solid) : rest ? outline(rest).reach : form.reach, parts: rest ? solid.map(readPart) : whole, material: m, kind: materialIndex[m.key], color: color ?? m.color, glow, fixed,
      x, y, cos: Math.cos(angle), sin: Math.sin(angle), vx: 0, vy: 0, ux: 0, uy: 0, spin: 0, jx: 0, jy: 0, jt: 0, touched: 0, wet: 0, drunk: 0, load: 1, room: m.room * area, seed, ...(m.squeeze ? { flat: [0, 0], shown: [0, 0], ink: [0, 0, 0] } : null) };
    bodies.push(item); body.userData = item;
    return item;
  }
  function drop(item) { const i = links.findIndex(l => l === item); if (i >= 0) links.splice(i, 1); }
  function remove(item) { if (item.soft) soft.remove(item.soft); else if (item.chain) chains.cut(item); else { chains.forget(item); discard(item); } }
  function discard(item) {
    if (held?.item === item) held = null;
    for (const link of links.filter(l => l.a === item || l.b === item)) drop(link); // Rapier removes the joints with the body
    item.fire = item.burning = 0; item.gone = true;
    world.removeRigidBody(item.body);
    bodies.splice(bodies.indexOf(item), 1);
  }
  const local = (item, x, y) => { const p = item.body.translation(), a = item.body.rotation(), dx = x - p.x, dy = y - p.y, c = Math.cos(a), s = Math.sin(a); return { x: dx * c + dy * s, y: dy * c - dx * s }; };
  // A hinge at a point of the canvas, between a body and another one, or the background.
  function join(a, b, x, y, touching, locked = false) {
    const from = b ? local(b, x, y) : { x, y }, to = local(a, x, y), turned = a.body.rotation() - (b?.body.rotation() ?? 0);
    const joint = world.createImpulseJoint(locked ? R.JointData.fixed(from, turned, to, 0) : R.JointData.revolute(from, to), b ? b.body : walls, a.body, true);
    joint.setContactsEnabled(touching);
    return joint;
  }
  function hinge(a, b, x, y, touching = false) {
    const link = { joint: join(a, b, x, y, touching), a, b, speed: 0, touching, locked: false };
    links.push(link);
    return link;
  }
  // Where a hinge is on the bench.
  function pinAt({ joint, a, b }) { if (!b) return joint.anchor1(); const p = joint.anchor2(), at = a.body.translation(), c = Math.cos(a.body.rotation()), s = Math.sin(a.body.rotation()); return { x: at.x + p.x * c - p.y * s, y: at.y + p.x * s + p.y * c }; }
  // No motor any more. A locked hinge holds the body at the angle it has now. The joint is a new one: Rapier keeps the axle stiff when the speed of its motor goes back to zero.
  function rest(link, locked) {
    const p = pinAt(link); world.removeImpulseJoint(link.joint, true);
    link.joint = join(link.a, link.b, p.x, p.y, link.touching, locked); link.locked = locked; link.speed = 0; link.a.body.wakeUp();
  }
  const events = new R.EventQueue(true); // Rapier asks which contacts to skip only when it has a queue
  const chains = makeChains({ R, world, walls, add, discard, step: STEP, ground: () => floor ? HEIGHT - .2 : Infinity, room: () => MAX_BODIES - bodies.length });
  // A blade has cut a soft body: what held one of its balls holds the nearest new one.
  function rehang(body, balls) {
    const near = (x, y) => balls.reduce((a, b) => Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a), own = (item, x, y) => item?.soft === body ? near(x, y) : item;
    for (const l of links.filter(l => l.a.soft === body || l.b?.soft === body)) { const p = l.joint.anchor2(), { a } = l, x = a.x + p.x * a.cos - p.y * a.sin, y = a.y + p.x * a.sin + p.y * a.cos; unpin(l); hinge(own(a, x, y), own(l.b, x, y), x, y, l.touching); }
    for (const c of chains.list) c.ends.forEach((end, i) => { if (end.item?.soft === body) { const p = chains.endPlace(c, i); chains.setFree(c, i, false, near(p.x, p.y)); } });
    if (held?.item.soft === body) held.item = near(held.item.x, held.item.y);
  }
  const soft = makeSoft({ R, world, add: addOne, discard, rehang, forget: item => chains.forget(item), room: () => MAX_BODIES - bodies.length, shapes, readPart });
  const wind = makeWind({ R, world, bodies }), heat = makeHeat({ R, world, water, bodies, wind });
  const embers = makeEmbers({ world: { heat, wind, water }, bodies, ground: () => floor ? HEIGHT - .12 : Infinity, sides: () => [edges.left, edges.right], light: (item, x, y) => powder.light(item, x, y), smoke: (x, y, dark = .3) => burning.puff(x, y - .1, dark) });
  const burning = makeBurning({ R, world, heat, wind, water, bodies, embers, remove, divide, quick: (item, x, y) => powder.light(item, x, y) });
  const melting = makeMelt({ world, water, bodies, add, remove, reshape, divide, at }); water.enter = melting.enter; heat.melting = melting;
  const softfire = makeSoftFire({ soft, heat, wind, embers, burning });
  const softmelt = makeSoftMelt({ soft, water, melting, bodies, room: () => ({ ...edges, ground: floor ? HEIGHT - .12 : Infinity }) }), blade = makeBlade({ world, bodies, soft, now: () => time });
  const oilfire = makeOilFire({ R, world, heat, water, bodies, burning });
  const breaking = makeBreaking({ world, bodies, split, impact, now: () => time }), struck = [];
  const powder = makePowder({ R, world, heat, water, bodies, embers, burning, oilfire, chains, breaking, remove });
  const pressure = makePressure({ world, heat, water, bodies, wind, breaking, edges: () => edges, ground: () => floor ? HEIGHT - .12 : Infinity, linked: item => links.some(l => l.a === item || l.b === item) }); heat.shut = pressure.shut; heat.held = pressure.held;
  const air = makeAir({ world, bodies, heat, wind, add, remove });
  const electric = makeElectric({ world, bodies, links, chains, burning }), magnet = makeMagnet({ bodies, nearest: burning.nearest });
  const optics = makeOptics({ R, world, water, bodies, light: burning.light, oilfire });
  const sponge = makeSponge({ world, water, bodies, at, fill, weigh, readPart, inside: (x, y, far) => x > edges.left + far && x < edges.right - far && (!floor || y < HEIGHT - .12 - far), hand: item => held?.item === item ? held.force : null });
  const sand = makeSand({ water, bodies, step: STEP });
  const axleOf = item => links.find(l => l.a === item && !l.b);
  function motor(link, speed, strength = 400) { if (link.locked) rest(link, false); link.speed = speed; link.strength = strength; link.joint.configureMotorVelocity(speed, strength); link.a.body.wakeUp(); }
  function unpin(link) { world.removeImpulseJoint(link.joint, true); drop(link); }
  // `of`: which bodies count.
  function at(x, y, reach = 0, of = null) {
    let best = null, near = reach;
    for (const item of bodies) {
      if (of && !of(item)) continue;
      const p = item.body.translation();
      if (Math.hypot(p.x - x, p.y - y) > item.reach + reach) continue;
      const q = local(item, x, y);
      for (const part of item.parts) {
        const far = part.ball ? Math.hypot(q.x - part.x, q.y - part.y) - part.ball : Math.max(...part.edges.map(e => q.x * e[0] + q.y * e[1] - e[2]));
        if (far <= near) { near = far; best = item; }
      }
    }
    return best;
  }
  function grab(x, y) { const item = at(x, y, .12); held = item && !item.fixed ? { item, point: local(item, x, y), x, y } : null; if (held && item.floats) hang(x, y); return held?.item ?? null; }
  // A floating body follows the hand without turning; taken by an end, it turns on its middle and stays in place.
  function hang(x, y) { const { item } = held, p = item.body.translation(); held.away = { x: p.x - x, y: p.y - y }; if (Math.hypot(held.away.x, held.away.y) > .62 * item.reach) held.angle = item.body.rotation() - Math.atan2(y - p.y, x - p.x); }
  function carry() {
    const { item, away, angle } = held, b = item.body, p = b.translation(), turning = angle !== undefined;
    let vx = turning ? 0 : 14 * (held.x + away.x - p.x), vy = turning ? 0 : 14 * (held.y + away.y - p.y); const speed = Math.hypot(vx, vy); if (speed > 7) { vx *= 7 / speed; vy *= 7 / speed; }
    b.setLinvel({ x: vx, y: vy }, true);
    const gap = turning ? angle + Math.atan2(held.y - p.y, held.x - p.x) - b.rotation() : 0; b.setAngvel(Math.max(-9, Math.min(9, 14 * Math.atan2(Math.sin(gap), Math.cos(gap)))), true);
  }
  function turn(item, by) { item.body.setRotation(item.body.rotation() + by, true); readBody(item); if (held?.angle !== undefined) hang(held.x, held.y); }
  // Turns a body towards an angle, once per step. One that can fall stays where it is meanwhile, unless an axle or a chain holds it, and pushes what it meets.
  function aim(item, angle) {
    const b = item.body, gap = Math.atan2(Math.sin(angle - b.rotation()), Math.cos(angle - b.rotation()));
    if (item.fixed) { turn(item, Math.max(-9 * STEP, Math.min(9 * STEP, gap))); return; }
    if (!links.some(l => l.a === item || l.b === item) && !chains.list.some(c => c.ends.some(e => e.item === item))) b.setLinvel({ x: 0, y: -GRAVITY * STEP * b.gravityScale() }, true);
    b.setAngvel(Math.max(-9, Math.min(9, 20 * gap)), true);
  }
  function pull() {
    const { item, point } = held, b = item.body, p = b.translation(), a = b.rotation(), c = Math.cos(a), s = Math.sin(a);
    const hook = { x: p.x + point.x * c - point.y * s, y: p.y + point.x * s + point.y * c }, v = b.velocityAtPoint(hook), m = b.mass();
    // A damped spring, with a limit so that the hand does not tear the joints apart.
    let fx = 180 * (held.x - hook.x) - 22 * v.x, fy = 180 * (held.y - hook.y) - 22 * v.y;
    const strong = Math.hypot(fx, fy), most = 260;
    if (strong > most) { fx *= most / strong; fy *= most / strong; }
    const rx = hook.x - b.worldCom().x, ry = hook.y - b.worldCom().y, ease = 1 / (1 + m * (rx * rx + ry * ry) * b.invPrincipalInertia());
    held.force = { x: fx * m * ease, y: fy * m * ease };
    b.applyImpulseAtPoint({ x: fx * m * ease * STEP, y: fy * m * ease * STEP }, hook, true);
    b.applyImpulse({ x: 0, y: -GRAVITY * m * STEP }, true);
    b.setAngvel(b.angvel() * .985, true);
  }

  // The floor and the sides. An open floor lets everything fall out of the scene.
  function setRoom(right, hasFloor = floor, leftSide = 0) {
    edges = { left: leftSide, right }; floor = hasFloor;
    while (walls.numColliders()) world.removeCollider(walls.collider(0), true);
    const width_ = right - leftSide, middle = (leftSide + right) / 2;
    const list = [[leftSide - 1, HEIGHT / 2 - 10, 1, 25], [right + 1, HEIGHT / 2 - 10, 1, 25]];
    if (floor) list.push([middle, HEIGHT - .12 + 2, width_ / 2 + 2, 2]);
    for (const [x, y, w, h] of list) world.createCollider(R.ColliderDesc.cuboid(w, h).setTranslation(x, y).setFriction(.7).setRestitution(.1), walls);
    wallParts = list.map(([x, y, w, h]) => ({ ...readPart(shapes.box(w, h).parts[0]), x, y, edges: [[1, 0, x + w], [-1, 0, w - x], [0, 1, y + h], [0, -1, h - y]] }));
  }
  const room = { x: 0, y: 0, cos: 1, sin: 0, vx: 0, vy: 0, spin: 0, reach: 1e3, material: { ...materials[materialIndex.stone], soak: 0, pull: 8, drag: .1 }, jx: 0, jy: 0, jt: 0, touched: 0, wet: 0, room: 1, hot: COLD, store: 1e9, get parts() { return wallParts; } };

  function readBody(item) {
    const p = item.body.translation(), a = item.body.rotation();
    item.x = p.x; item.y = p.y; item.cos = Math.cos(a); item.sin = Math.sin(a);
    if (item.fixed) return;
    const v = item.body.linvel(); item.vx = v.x; item.vy = v.y; item.spin = item.body.angvel();
  }
  // A thin piece squeezed between two others can jump out like a pip: it never goes faster than a real fall. A jammed chain that comes free can also throw what it holds: nothing on a bench of ten metres needs more than 35 metres per second.
  function calm(item) { const fast = Math.hypot(item.vx, item.vy), most = item.spec.cut ? 14 : 35; if (fast > most) { item.vx *= most / fast; item.vy *= most / fast; item.body.setLinvel({ x: item.vx, y: item.vy }, true); } if (item.spec.cut && Math.abs(item.spin) > 40) item.body.setAngvel(item.spin = 40 * Math.sign(item.spin), true); }
  const spot = { x: 0, y: 0 };
  function step() {
    time += STEP;
    if (held) held.item.soft ? soft.pull(held, STEP) : held.away ? carry() : pull();
    chains.step();
    if (water.count) {
      const solids = [...bodies.filter(b => !b.fixed), ...bodies.filter(b => b.fixed), room]; // the walls come last: a drop squeezed between a body and the bottom of a pan stays in the pan
      for (let k = 0; k < WATER_STEPS; k++) water.step(STEP / WATER_STEPS, GRAVITY, solids);
      room.jx = room.jy = room.jt = 0;
      for (const item of bodies) {
        // A grain is smaller than a drop: drops would carry it. It gets what real water gives, its lift and its drag, and still pushes the drops away. At rest, neither one moves it.
        if (item.material.key === "sand" && item.touched && !item.fixed) {
          const under = Math.min(1, item.touched / item.edge), m = item.body.mass(); item.jt = 0;
          if (item.body.isSleeping()) { item.jx = item.jy = 0; continue; }
          item.jx = -m * under * 6 * STEP * item.vx; item.jy = -m * under * STEP * (GRAVITY / item.material.density + 6 * item.vy);
        }
        if (item.jx || item.jy || item.jt) {
          const mass = item.fixed ? 0 : item.body.mass(), most = 1.5 * mass, strong = Math.hypot(item.jx, item.jy), ease = strong > most ? most / strong : 1;
          // A trickle does not wake a body at rest.
          if (mass && (!item.body.isSleeping() || strong > .15 * mass * GRAVITY * STEP)) {
            const c = item.body.worldCom(), turn = item.jt - (c.x - item.x) * item.jy + (c.y - item.y) * item.jx;
            spot.x = item.jx * ease; spot.y = item.jy * ease;
            item.body.applyImpulse(spot, true); item.body.applyTorqueImpulse(turn * ease, true);
          }
          item.jx = item.jy = item.jt = 0;
        }
      }
    }
    // What the air reaches dries, in one minute: a few drops on the body slow it down, more of them stop it.
    for (const item of bodies) if (item.wet || item.load !== 1) {
      const under = !water.count || !item.touched ? 0 : item.room < 1 ? 1 : item.touched / item.edge;
      if (under < 1) item.wet = Math.max(0, item.wet - (1 - under) * STEP / 60 * (item.room < 1 ? sand.drying(item) : 1)); weigh(item);
    }
    electric.step(STEP); magnet.step(STEP);
    wind.step(STEP); if (wind.blows && water.count) water.blow(wind.at, STEP); heat.step(STEP); pressure.step(STEP); air.step(STEP); burning.step(STEP); softfire.step(STEP); oilfire.step(STEP); melting.step(STEP); softmelt.step(STEP); blade.step(STEP); optics.step(STEP); embers.step(STEP); powder.step(STEP);
    soft.step(STEP, held); sand.step();
    world.step(events, chains.hooks);
    // `ux`, `uy`: speed before this step. A body that loses much of it at once has met something hard.
    struck.length = 0;
    for (const item of bodies) { item.ux = item.vx; item.uy = item.vy; if (item.node) { if (!item.fixed && !item.soft.asleep) { const p = item.body.translation(), v = item.body.linvel(); item.x = p.x; item.y = p.y; item.vx = v.x; item.vy = v.y; if (Math.hypot(v.x, v.y) > 30) calm(item); } } else if (item.fixed || !item.body.isSleeping()) { readBody(item); if (!item.fixed) calm(item); if (!item.fixed && Math.hypot(item.vx - item.ux, item.vy - item.uy - GRAVITY * STEP) > breaking.SHOCK) struck.push(item); } }
    if (struck.length) breaking.step(struck); sponge.step(STEP);
    const out = (x, y) => y > HEIGHT + 1.5 || y < -20 || x < edges.left - 1.5 || x > edges.right + 1.5;
    lost += water.sweep(out); embers.sweep(out);
    for (let i = bodies.length - 1; i >= 0; i--) { const b = bodies[i]; if (b && !b.fixed && out(b.x, b.y - b.reach)) remove(b); }
  }
  // Everything on the bench as plain numbers, and back. Rapier keeps no more than this between two steps, apart from its contacts.
  function save() {
    const own = bodies.filter(b => !b.chain && !b.soft); own.push(...soft.list.flatMap(b => b.nodes)); // the balls come last, in the order of `soft`
    const short = v => Math.round(v * 1e5) / 1e5, list = (a, n) => Array.from(a.subarray(0, n), short);
    return {
      floor, chains: chains.save(item => own.indexOf(item)), soft: soft.save(), bodies: own.filter(b => !b.soft).map(({ spec, body, color, glow, wet, drunk, fire, hot, beam, chill, stock, burning, char, seed, cells, flat, ink }) => { const p = body.translation(), v = body.linvel(); return { ...spec, x: p.x, y: p.y, angle: body.rotation(), color, glow, wet, drunk, fire, hot, beam, chill, stock, burning, char, seed, cells: cells && packCells(cells), flat, ink, vx: v.x, vy: v.y, spin: body.angvel(), damping: body.angularDamping() }; }),
      links: links.map(link => { const { a, b, speed, strength, touching, locked } = link, { x, y } = pinAt(link); return { a: own.indexOf(a), b: b ? own.indexOf(b) : -1, x, y, speed, strength, touching, locked }; }),
      water: [water.x, water.y, water.vx, water.vy, water.heat, water.oil, ...water.dye, water.fire].map(a => list(a, water.count)), steam: [heat.x, heat.y, heat.vx, heat.vy, heat.hot, heat.age].map(a => list(a, heat.count)),
      embers: [embers.x, embers.y, embers.vx, embers.vy, embers.size, embers.hot, embers.life, embers.fuel].map(a => list(a, embers.count))
    };
  }
  function load(data, at = 0) { // at: the time the clock shows then
    clear(); time = at; setRoom(edges.right, data.floor);
    const made = data.bodies.map(d => {
      const item = add(d);
      item.wet = d.wet; item.drunk = d.drunk; if (item.flat && d.flat) { item.flat = [...d.flat]; item.ink = [...d.ink]; sponge.shape(item); } item.body.setAngularDamping(d.damping);
      if (!d.fixed) { item.body.setLinvel({ x: d.vx, y: d.vy }, true); item.body.setAngvel(d.spin, true); readBody(item); }
      return item;
    });
    for (const [i, b] of soft.load(data.soft ?? [], d => soft.make(d, materials[materialIndex[d.material]])).entries()) made.push(...(b?.nodes ?? data.soft[i].nodes.map(() => null)));
    for (const l of data.links) { const link = hinge(made[l.a], made[l.b] ?? null, l.x, l.y, l.touching); if (l.speed) motor(link, l.speed, l.strength); if (l.locked) rest(link, true); }
    chains.load(data.chains, made);
    for (const [to, lists] of [[water, data.water], [heat, data.steam], [embers, data.embers]]) lists[0].forEach((_, i) => to.add(...lists.map(list => list[i])));
  }
  let lost = 0;
  function clear() { held = null; chains.clear(); soft.clear(); for (const item of [...bodies]) remove(item); links.length = 0; water.clear(); heat.clear(); embers.clear(); powder.clear(); burning.clear(); oilfire.clear(); melting.clear(); softmelt.clear(); blade.clear(); breaking.clear(); pressure.clear(); air.clear(); electric.clear(); wind.clear(); optics.clear(); lost = 0; time = 0; }
  setRoom(width, true);

  return { bodies, links, soft, blade, water, heat, embers, powder, burning, oilfire, breaking, pressure, air, electric, wind, optics, turn, aim, add, remove, hinge, axleOf, motor, rest, pinAt, named: name => bodies.find(b => b.spec.name === name) ?? soft.list.find(b => b.spec.name === name), unpin, chains, at, grab, step, clear, save, load, setRoom, STEP, DROP,
    move(x, y) { if (held) { held.x = x; held.y = y; } }, release() { held = null; },
    get held() { return held; }, get time() { return time; }, get edges() { return edges; }, get floor() { return floor; }, get lost() { return lost; }, get asleep() { return bodies.filter(b => !b.fixed && b.body.isSleeping()).length; } };
}
