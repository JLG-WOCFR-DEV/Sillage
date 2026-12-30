// Cloth and foam that burn. The fire goes from ball to ball (soft.js), faster upwards and with the wind. A burnt ball goes away: the body gets a hole, breaks in two, and what is left falls.
// Wet balls do not catch fire: a hammock full of water burns only at its dry ends.
const TICK = .1, BIN = .2, HEAT = 9, FULL = 3, TURNS = 3, ASHES = { cloth: .35, foam: .9 }; // seconds between two looks around; metres from one flame to the next; same unit as FIRE in heat.js for one metre; metres per second that feed a fire fully; steps between two looks at the neighbours; embers left by one ball

export function makeSoftFire({ soft, heat, wind, embers, burning }) {
  let turn = 0;
  const wet = (b, share) => b.edge && b.doused > share * b.edge;
  const ash = (x, y, vx, vy) => embers.add(x, y, vx, vy, undefined, .5 + .1 * Math.random()); // they glow, without a flame of their own
  // One look around: the balls burn, light their neighbours, and the burnt ones go. Gives the flames.
  function spread(body, { at, time, soot, runs }) {
    const fed = body.fed, air = body.air ?? [0, 0], dead = [], bins = new Map();
    body.nodes.forEach((b, i) => {
      if (!b.burning) return;
      if (wet(b, .2)) { b.burning = 0; b.hot = Math.min(b.hot, .5 * at); for (let k = 0; k < 2; k++) burning.puff(b.x, b.y - .05, .15); return; }
      b.hot += (650 + 250 * fed - b.hot) * TICK; b.fed = fed; b.char += TICK / time * (.75 + .5 * (7.31 * (b.index + 1) * .618 % 1)) * (1 + fed);
      if (b.char >= 1) { dead.push(i); return; }
      for (const k of body.groups[i]) {
        const o = body.nodes[k]; if (o.burning || wet(o, .1)) continue;
        const dx = o.x - b.x, dy = o.y - b.y, far = Math.hypot(dx, dy) || 1, way = Math.max(.6, 1 - 1.6 * dy / far + 2 * fed * (dx * air[0] + dy * air[1]) / far); o.hot += at * runs / body.gap * way * TICK;
      }
      const bin = Math.floor(b.x / BIN), f = bins.get(bin); if (!f) bins.set(bin, { b, top: b.y, low: b.y, bin, n: 1 }); else { f.n++; if (body.sheet ? b.y > f.b.y : b.y < f.b.y) f.b = b; f.top = Math.min(f.top, b.y); f.low = Math.max(f.low, b.y); }
    });
    body.flames = [...bins.values()]; // Along hanging cloth, one flame starts from the lowest ball and covers the part that burns.
    for (const f of body.flames) { f.strong = Math.min(1, (body.sheet ? .30 : .38) + .16 * f.n); f.tall = body.sheet ? .55 + .8 * (f.low - f.top) : .26 + .5 * f.strong; }
    if (!dead.length) return;
    for (const i of dead) { const b = body.nodes[i]; for (let many = ASHES[body.material.key] ?? .5; Math.random() < many; many--) ash(b.x + .08 * (Math.random() - .5), b.y, b.vx, b.vy); if (Math.random() < .5) burning.puff(b.x, b.y, soot); }
    const alone = soft.lose(body, dead); for (const b of alone) ash(b.x, b.y, b.vx, b.vy);
  }
  function step(dt) {
    turn = (turn + 1) % TURNS;
    for (const body of [...soft.list]) {
      const fire = body.material.burns; if (!fire || !body.nodes.some(b => b.burning)) { body.flames = null; continue; }
      body.fed ??= 0; body.clock = (body.clock ?? TICK) + dt; if (body.clock >= TICK) { body.clock = 0; spread(body, fire); }
      const flames = (body.flames ?? []).filter(f => f.b.burning && f.b.soft === body); let best = 0; body.air = null;
      for (const { b, strong, tall, bin } of flames) {
        if (wind.blows) { const a = wind.at(b.x, b.y - .1), fast = Math.hypot(a.x, a.y); if (fast > best) { best = fast; body.air = [a.x / fast, a.y / fast]; } }
        const sides = body.sheet ? [-.07, 0, .07] : [0]; for (const side of sides) heat.blaze(b, b.x + side, b.y, BIN, HEAT * (1 + body.fed) * BIN * strong / sides.length, Math.min(.95, tall * (1 + .4 * body.fed)), bin + side, dt); // cloth burns on both faces
      }
      body.fed += (Math.min(1, best / FULL) - body.fed) * Math.min(1, 3 * dt); if (!flames.length) continue;
      const { b } = flames[Math.random() * flames.length | 0];
      if (Math.random() < (3 + 3 * flames.length) * (.5 + .8 * fire.soot) * dt) burning.puff(b.x, b.y - .25, fire.soot, .5 * b.vx);
      if (!turn) { burning.warm(b, b.x, b.y, TURNS * dt); if (body.fed > .15) burning.spit(b, [b.x, b.y], TURNS * dt); }
    }
  }
  return { step };
}
