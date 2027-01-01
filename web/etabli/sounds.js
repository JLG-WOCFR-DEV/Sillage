// Impacts come from confirmed contacts. Sample sustained sounds at 10 Hz, independent of screen refresh.
const timbre = { wax: "rubber", sponge: "rubber", powder: "wood" };
// A shock makes both bodies sound, and the softer one decides how bright it is. Highest notes that each surface lets through, in hertz; what is not here is as soft as jelly.
const bright = { steel: 11000, glass: 11000, ceramic: 9000, stone: 6500, ice: 6500, brick: 4800, plastic: 4200, wood: 3600, powder: 3600, wax: 1100, sand: 900, rubber: 750 };
// How much each timbre sounds under the same shock. The floor and what is soft make no sound of their own.
const loud = { steel: 1, glass: 1, ceramic: 1, ice: .9, plastic: .85, wood: .9, stone: .8, brick: .8, rubber: .8 };
const shatters = { glass: 1, ceramic: .74, ice: .87 }; // pitch of the falling pieces
const MOST = 4, RATE = 36, REST = .07, SPLASH = 2.5; // shocks heard in one step and in one second; seconds before the same body sounds again; metres per second of a drop that is heard
const voiceOf = item => item && !item.chain ? timbre[item.material.key] ?? item.material.key : "";
const brightOf = item => item ? bright[item.material.key] ?? 450 : 6500; // nothing: the floor or a wall
const pitchOf = item => 1.32 / (.78 + Math.sqrt(item.area ?? 1));

export function benchSounds(effects) {
  let hits = [], broken, next = 0, quiet = 0, gear, tooth, left = MOST, tapped = 0;
  const rang = new WeakMap(); // body → when it last sounded
  // `other`: what it hit; nothing for the floor or a wall.
  function impact(item, x, energy, cracked, other) {
    if (!effects.active() || item.chain || item.material.key === "sand" || energy < .18) return;
    if (cracked) {
      if (!broken || energy > broken.energy) broken = { material: voiceOf(item), x, energy };
      return;
    }
    // Both bodies may report the same shock.
    const same = hits.find(h => h.item === other && h.other === item);
    if (same) same.energy = Math.max(same.energy, energy); else hits.push({ item, other, x, energy });
  }
  function ring(w) {
    left = Math.min(MOST, left + RATE * w.STEP);
    if (w.time < quiet) return;
    const fresh = item => !(w.time - rang.get(item) < REST);
    let heard = 0;
    for (const { item, other, x, energy } of hits.sort((a, b) => b.energy - a.energy)) {
      if (left < 1 || heard === MOST || energy < .02 * hits[0].energy) break; // the strongest one hides the faint ones
      if (!fresh(item)) continue;
      const level = Math.min(.58, .12 * Math.sqrt(energy)) * (broken ? .45 : 1) * (heard ? .7 : 1), cut = Math.min(brightOf(item), brightOf(other)), mine = voiceOf(item), its = voiceOf(other);
      rang.set(item, w.time); left--; heard++;
      if (loud[mine]) effects.play(mine, level * loud[mine], x / w.edges.right, pitchOf(item), 0, cut);
      if (loud[its] && its !== mine && fresh(other)) { rang.set(other, w.time); effects.play(its, .7 * level * loud[its], x / w.edges.right, pitchOf(other), 0, cut); }
    }
  }
  // One drop heard at a time, the fastest since the last one.
  function rain(w) {
    if (w.time < tapped) return;
    const { solid, hit, x } = w.water.tap, kind = voiceOf(solid);
    if (hit > SPLASH && loud[kind]) effects.play(kind, Math.min(.11, .016 * hit) * loud[kind], x / w.edges.right, 1.25 * pitchOf(solid), 0, Math.min(2600, brightOf(solid)));
    tapped = w.time + .05 + .07 * (37 * Math.abs(x) % 1); w.water.tap.hit = 0;
  }
  function step(w) {
    if (!effects.active()) { hits.length = 0; w.water.tap.hit = 0; broken = null; return; }
    const width = w.edges.right, play = effects.play;
    for (const f of w.powder.flashes) if (f.age <= w.STEP) {
      play("blast", .72 + .4 * f.power, f.x / width, 1.24 - .62 * f.power);
      quiet = w.time + .24;
    }
    for (const p of w.air.pops) if (p.age === 0) play("pop", .58, p.x / width, 1.35 - p.r);
    if (broken) play(shatters[broken.material] ? "shards" : "split", Math.min(.69, .21 + .1 * Math.sqrt(broken.energy)), broken.x / width, shatters[broken.material]);
    ring(w); rain(w);
    hits.length = 0; broken = null;
    if (w.time < next) return;
    next = w.time + .1;
    // Follow one meshing wheel. A stopped motor or an empty bench makes no ticking sound.
    if (!gear || gear.gone || !gear.spin) {
      gear = w.links.find(l => l.a.shape === "gear" && Math.abs(l.a.spin) > .05)?.a;
      tooth = undefined;
    }
    if (gear) {
      const at = Math.floor(Math.atan2(gear.sin, gear.cos) * gear.spec.size[1] / (2 * Math.PI));
      if (tooth !== undefined && at !== tooth) play("tooth", .215, gear.x / width, .84);
      tooth = at;
    }
    const { water, heat, powder, embers, wind } = w;
    let flow = 0, centre = 0;
    for (let i = 0; i < water.count; i++) {
      const speed = water.vx[i] ** 2 + water.vy[i] ** 2;
      if (speed < 2.25) continue;
      const weight = Math.min(20, speed - 2.25);
      flow += weight; centre += weight * water.x[i];
    }
    if (flow > 6) play("water", Math.min(.28, .012 * Math.sqrt(flow)), centre / flow / width, .95);
    const spark = powder.sparks[0];
    if (spark) play("fuse", .18 * spark.strong, spark.x / width);
    else if (embers.powder) {
      for (let i = 0; i < embers.count; i++) if (embers.fuel[i] > 0 && embers.fuel[i] < 1) {
        play("fuse", .3, embers.x[i] / width, 1.32); break;
      }
    }
    const flames = heat.flames;
    if (flames.length || w.oilfire.lit) play("fire", Math.min(.38, .12 + .023 * Math.sqrt(flames.length + w.oilfire.lit)), flames.length ? flames[0].x / width : .5, .82);
    const jet = wind.jets[0];
    if (jet) play("steam", Math.min(.3, jet.speed * .025), jet.x / width);
    else if (wind.blows) play("air", .115, .5, .67);
  }
  function clear() { effects.clear(); hits.length = 0; broken = gear = null; next = quiet = tapped = 0; }
  return { impact, step, clear };
}
