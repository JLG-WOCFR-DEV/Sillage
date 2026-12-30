// What is lighter than the air. A balloon goes up until something sharp, hot or fast bursts it. A hot-air balloon goes up while its burner warms it, and comes down as it cools.
// The air of the bench is much heavier than real air: a few balloons lift a crate.
import { solidOf } from "./breaking.js";
import { COLD } from "./heat.js";

const AIR = .3, FULL = 100, HOTTEST = 130, RISE = 45, COOL = .07; // what one square metre of air weighs, compared to water; degrees above the room for a full lift; most degrees; degrees gained each second, and share of its heat lost each second, on top of heat.js
const DRAG = 6.5, UPRIGHT = .35, HIGH = .6; // force for a speed of one, for a radius of one metre; how far above its middle the air lifts it, in radii; metres below the top of the scene where the lift fades
const POP = { hot: 85, touch: 130, shock: 6, near: .05, angle: 1.22 }, SCRAPS = 5, LEAVE = 8; // degrees of the balloon, degrees of what it touches, metres per second lost or gained at once, metres from a corner, radians of a corner that is sharp; pieces of a balloon, and seconds before they go
const SOFT = new Set(["jelly", "foam", "rubber", "sand", "wax", "cloth", "cord"]);

export function makeAir({ world, bodies, heat, wind, add, remove }) {
  const pops = [], corners = new WeakMap(); let popped = 0; // pops: { x, y, r, age }, for the picture
  // Sharp corners of a body, in its own frame. They change when a shock or fire changes its outline.
  function sharp(item) {
    let list = corners.get(item.parts); if (list) return list;
    list = []; if (!SOFT.has(item.material.key) && !item.chain) for (const { points } of solidOf(item.spec, item.cells)) points?.forEach((p, i) => {
      const a = points.at(i - 1), b = points[(i + 1) % points.length], ax = a[0] - p[0], ay = a[1] - p[1], bx = b[0] - p[0], by = b[1] - p[1];
      if (Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) < POP.angle) list.push(p);
    });
    corners.set(item.parts, list); return list;
  }
  // Gives true when what the balloon touches bursts it.
  function pricked(item) {
    let hurt = false;
    for (let k = 0; k < item.body.numColliders() && !hurt; k++) { const own = item.body.collider(k); world.contactPairsWith(own, other => {
      const by = other.parent()?.userData; if (hurt || !by || by.shape === "balloon") return;
      const list = sharp(by), burns = by.burning || by.hot > POP.touch; if (!list.length && !burns) return;
      world.contactPair(own, other, m => { for (let i = 0; i < m.numSolverContacts(); i++) {
        const p = m.solverContactPoint(i), dx = p.x - by.x, dy = p.y - by.y, x = dx * by.cos + dy * by.sin, y = dy * by.cos - dx * by.sin;
        if (burns || list.some(q => Math.hypot(q[0] - x, q[1] - y) < POP.near)) hurt = true;
      } });
    }); }
    return hurt;
  }
  function pop(item) {
    const { x, y, vx, vy, color } = item, r = item.look[1]; remove(item); popped++; pops.push({ x, y, r, age: 0 });
    for (let k = 0; k < SCRAPS; k++) {
      const a = 6.283 * (k + Math.random()) / SCRAPS, piece = add({ shape: "box", size: [(.13 + .08 * Math.random()) * r + .02, .014], material: "rubber", density: .4, color, x: x + .6 * r * Math.cos(a), y: y + .6 * r * Math.sin(a), angle: a + 1.57 }); if (!piece) return;
      piece.body.setLinvel({ x: .4 * vx + 3 * Math.cos(a), y: .4 * vy + 3 * Math.sin(a) - 1 }, true); piece.leaves = LEAVE; piece.body.setAngvel(16 * (Math.random() - .5), true); piece.body.setLinearDamping(1.2);
    }
  }
  function step(dt) {
    for (let k = pops.length - 1; k >= 0; k--) if ((pops[k].age += dt) > .25) pops.splice(k, 1);
    for (let k = bodies.length - 1; k >= 0; k--) {
      const b = bodies[k], own = b?.shape === "balloon"; if (b?.leaves && (b.leaves -= dt) <= 0) { remove(b); continue; }
      if (!own && b?.shape !== "aerostat") continue;
      const r = b.look[1];
      if (own) {
        const jump = b.oldX === undefined ? 0 : Math.hypot(b.vx - b.oldX, b.vy - b.oldY); b.oldX = b.vx; b.oldY = b.vy;
        if (b.hot > POP.hot || b.burning || jump > POP.shock || pricked(b)) { pop(b); continue; }
      } else {
        if (b.fire) { b.hot += RISE * (1 - (b.hot - COLD) / (HOTTEST - COLD)) * dt; const y = 1.70 * r; heat.flames.push({ x: b.x - y * b.sin, y: b.y + y * b.cos, height: .7 * r, free: 0, room: .7 * r, seed: b.seed * 7, gap: .24 * r, tall: .8, lean: Math.max(-.6, Math.min(.6, -b.sin - .1 * b.vx)), item: b }); }
        b.hot = Math.min(HOTTEST, b.hot + (COLD - b.hot) * COOL * dt);
      }
      if (b.fixed) continue;
      const full = own ? 1 : Math.max(0, Math.min(1, (b.hot - COLD) / FULL)), area = own ? 3.6 * r * r : 3.75 * r * r;
      const up = 9.81 * AIR * area * full * Math.max(0, Math.min(1, (b.y - r) / HIGH)), lever = UPRIGHT * r, air = wind.blows ? wind.at(b.x, b.y) : null, m = b.body.mass();
      // The air slows it, or takes it along, without ever going past its own speed.
      const ease = m * (1 - Math.exp(-DRAG * r * r * dt / m));
      b.body.applyImpulseAtPoint({ x: ((air?.x ?? 0) - b.vx) * ease, y: ((air?.y ?? 0) - b.vy) * ease - up * dt }, { x: b.x + lever * b.sin, y: b.y - lever * b.cos }, true);
    }
  }
  return { step, pop, pops, clear() { pops.length = 0; popped = 0; }, get popped() { return popped; } };
}
