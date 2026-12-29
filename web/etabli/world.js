// The workbench itself: bodies (Rapier), water, joints and the hand that grabs. No drawing here, so it also runs in Node for the tests.
// Metres, seconds, y towards the bottom like the screen.
import { materials, materialIndex } from "./materials.js";
import { shapes } from "./shapes.js";
import { makeWater, DROP } from "./water.js";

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

export function makeWorld(R, { width = 16 } = {}) {
  const world = new R.World({ x: 0, y: GRAVITY });
  world.timestep = STEP;
  world.numSolverIterations = 8;
  const water = makeWater(), bodies = [], links = [];
  let time = 0, held = null, edges = { left: 0, right: width }, floor = true;
  const walls = world.createRigidBody(R.RigidBodyDesc.fixed());
  let wallParts = [];

  function add({ shape, size, material = "plastic", x, y, angle = 0, fixed = false, color = null, glow = 0, friction, density, group }) {
    if (bodies.length >= MAX_BODIES) return null;
    const m = materials[materialIndex[material]], form = shapes[shape](...[size].flat());
    const body = world.createRigidBody((fixed ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic()).setTranslation(x, y).setRotation(angle).setAngularDamping(.05));
    // A thin fast body must not cross another one.
    if (!fixed && form.reach < .25) body.enableCcd(true);
    let area = 0;
    for (const part of form.parts) {
      const desc = part.ball ? R.ColliderDesc.ball(part.ball) : part.half ? R.ColliderDesc.cuboid(...part.half) : R.ColliderDesc.convexHull(new Float32Array(part.points.flat()));
      desc.setDensity(density ?? m.density).setFriction(friction ?? m.friction).setRestitution(m.bounce);
      if (group) desc.setCollisionGroups(group);
      const collider = world.createCollider(desc, body);
      area += collider.volume();
    }
    const item = { body, spec: { shape, size, material, fixed, friction, density, group }, shape, look: form.look, reach: form.reach, parts: form.parts.map(readPart), material: m, kind: materialIndex[material], color: color ?? m.color, glow, fixed,
      x, y, cos: Math.cos(angle), sin: Math.sin(angle), vx: 0, vy: 0, spin: 0, jx: 0, jy: 0, jt: 0, touched: 0, wet: 0, drunk: 0, room: Math.max(1, m.room * area), seed: bodies.length * .618 % 1 };
    bodies.push(item);
    return item;
  }
  function drop(item) { const i = links.findIndex(l => l === item); if (i >= 0) links.splice(i, 1); }
  function remove(item) {
    if (held?.item === item) held = null;
    for (const link of links.filter(l => l.a === item || l.b === item)) drop(link); // Rapier removes the joints with the body
    world.removeRigidBody(item.body);
    bodies.splice(bodies.indexOf(item), 1);
  }
  const local = (item, x, y) => { const p = item.body.translation(), a = item.body.rotation(), dx = x - p.x, dy = y - p.y, c = Math.cos(a), s = Math.sin(a); return { x: dx * c + dy * s, y: dy * c - dx * s }; };
  // A hinge at a point of the canvas, between a body and another one, or the background.
  function hinge(a, b, x, y, touching = false) {
    const joint = world.createImpulseJoint(R.JointData.revolute(b ? local(b, x, y) : { x, y }, local(a, x, y)), b ? b.body : walls, a.body, true);
    joint.setContactsEnabled(touching);
    const link = { joint, a, b, speed: 0, touching };
    links.push(link);
    return link;
  }
  const axleOf = item => links.find(l => l.a === item && !l.b);
  function motor(link, speed, strength = 400) { link.speed = speed; link.strength = strength; link.joint.configureMotorVelocity(speed, speed ? strength : 0); link.a.body.wakeUp(); }
  function unpin(link) { world.removeImpulseJoint(link.joint, true); drop(link); }
  // A chain between two points. Each end holds to a body, to the background, or hangs free.
  function chain(x0, y0, x1, y1, { from = null, to = null, pinned = true, loose = 1, colors = null, material = "steel" } = {}) {
    const length = Math.hypot(x1 - x0, y1 - y0) * loose, n = Math.max(2, Math.round(length / .24)), half = length / n / 2, a = Math.atan2(y1 - y0, x1 - x0), made = [];
    const at = t => [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
    let before = from;
    for (let i = 0; i < n; i++) {
      const [x, y] = at((i + .5) / n), [jx, jy] = at(i / n);
      const link = add({ shape: "box", size: [half * 1.12, .045], material, x, y, angle: a, color: colors ? colors[i % colors.length] : [.62, .66, .72], group: 0x0002fffd });
      if (!link) break;
      link.body.setAngularDamping(.6);
      if (i || from || pinned) hinge(link, before, jx, jy);
      before = link; made.push(link);
    }
    if (to && before) hinge(to, before, x1, y1);
    return made;
  }
  function at(x, y, reach = 0) {
    let best = null, near = reach;
    for (const item of bodies) {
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
  function grab(x, y) { const item = at(x, y, .12); held = item && !item.fixed ? { item, point: local(item, x, y), x, y } : null; return held?.item ?? null; }
  function pull() {
    const { item, point } = held, b = item.body, p = b.translation(), a = b.rotation(), c = Math.cos(a), s = Math.sin(a);
    const hook = { x: p.x + point.x * c - point.y * s, y: p.y + point.x * s + point.y * c }, v = b.velocityAtPoint(hook), m = b.mass();
    // A damped spring, with a limit so that the hand does not tear the joints apart.
    let fx = 180 * (held.x - hook.x) - 22 * v.x, fy = 180 * (held.y - hook.y) - 22 * v.y;
    const strong = Math.hypot(fx, fy), most = 260;
    if (strong > most) { fx *= most / strong; fy *= most / strong; }
    const rx = hook.x - b.worldCom().x, ry = hook.y - b.worldCom().y, ease = 1 / (1 + m * (rx * rx + ry * ry) * b.invPrincipalInertia());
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
  const room = { x: 0, y: 0, cos: 1, sin: 0, vx: 0, vy: 0, spin: 0, reach: 1e3, material: { ...materials[materialIndex.stone], soak: 0, pull: 8, drag: .1 }, jx: 0, jy: 0, jt: 0, touched: 0, wet: 0, room: 1, get parts() { return wallParts; } };

  function readBody(item) {
    const p = item.body.translation(), a = item.body.rotation();
    item.x = p.x; item.y = p.y; item.cos = Math.cos(a); item.sin = Math.sin(a);
    if (item.fixed) return;
    const v = item.body.linvel(); item.vx = v.x; item.vy = v.y; item.spin = item.body.angvel();
  }
  const spot = { x: 0, y: 0 };
  function step() {
    time += STEP;
    if (held) pull();
    if (water.count) {
      const solids = [room, ...bodies];
      for (let k = 0; k < WATER_STEPS; k++) water.step(STEP / WATER_STEPS, GRAVITY, solids);
      room.jx = room.jy = room.jt = 0;
      for (const item of bodies) {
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
        if (item.wet) item.wet = Math.max(0, item.wet - STEP / 60);
      }
    }
    world.step();
    for (const item of bodies) if (item.fixed || !item.body.isSleeping()) readBody(item);
    const out = (x, y) => y > HEIGHT + 1.5 || y < -20 || x < edges.left - 1.5 || x > edges.right + 1.5;
    lost += water.sweep(out);
    for (let i = bodies.length - 1; i >= 0; i--) { const b = bodies[i]; if (!b.fixed && out(b.x, b.y - b.reach)) remove(b); }
  }
  // Everything on the bench as plain numbers, and back. Rapier keeps no more than this between two steps, apart from its contacts.
  function save() {
    const short = v => Math.round(v * 1e5) / 1e5, list = (a, n) => Array.from(a.subarray(0, n), short);
    return {
      floor, bodies: bodies.map(({ spec, body, color, glow, wet, drunk }) => { const p = body.translation(), v = body.linvel(); return { ...spec, x: p.x, y: p.y, angle: body.rotation(), color, glow, wet, drunk, vx: v.x, vy: v.y, spin: body.angvel(), damping: body.angularDamping() }; }),
      links: links.map(({ joint, a, b, speed, strength, touching }) => { const p = joint.anchor2(), at = a.body.translation(), c = Math.cos(a.body.rotation()), s = Math.sin(a.body.rotation()), q = b ? { x: at.x + p.x * c - p.y * s, y: at.y + p.x * s + p.y * c } : joint.anchor1(); return { a: bodies.indexOf(a), b: b ? bodies.indexOf(b) : -1, x: q.x, y: q.y, speed, strength, touching }; }),
      water: [water.x, water.y, water.vx, water.vy].map(a => list(a, water.count))
    };
  }
  function load(data) {
    clear(); setRoom(edges.right, data.floor);
    const made = data.bodies.map(d => {
      const item = add(d);
      item.wet = d.wet; item.drunk = d.drunk; item.body.setAngularDamping(d.damping);
      if (!d.fixed) { item.body.setLinvel({ x: d.vx, y: d.vy }, true); item.body.setAngvel(d.spin, true); }
      return item;
    });
    for (const l of data.links) { const link = hinge(made[l.a], made[l.b] ?? null, l.x, l.y, l.touching); if (l.speed) motor(link, l.speed, l.strength); }
    const [x, y, vx, vy] = data.water;
    for (let i = 0; i < x.length; i++) water.add(x[i], y[i], vx[i], vy[i]);
  }
  let lost = 0;
  function clear() { held = null; for (const item of [...bodies]) remove(item); links.length = 0; water.clear(); lost = 0; time = 0; }
  setRoom(width, true);

  return { bodies, links, water, add, remove, hinge, axleOf, motor, unpin, chain, at, grab, step, clear, save, load, setRoom, STEP, DROP,
    move(x, y) { if (held) { held.x = x; held.y = y; } }, release() { held = null; },
    get held() { return held; }, get time() { return time; }, get edges() { return edges; }, get floor() { return floor; }, get lost() { return lost; }, get asleep() { return bodies.filter(b => !b.fixed && b.body.isSleeping()).length; } };
}
