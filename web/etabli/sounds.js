// Impacts come from confirmed contacts. Sample sustained sounds at 10 Hz, independent of screen refresh.
const timbre = { ice: "glass", ceramic: "glass", brick: "stone", wax: "rubber", sponge: "rubber", powder: "wood" };

export function benchSounds(effects) {
  let hit, broken, next = 0, quiet = 0, gear, tooth;
  function impact(item, x, energy, cracked) {
    if (!effects.active() || item.chain || item.material.key === "sand" || energy < .18) return;
    const material = timbre[item.material.key] ?? item.material.key;
    // Keep only the strongest contact and fracture in a step, even for a pile of fragments.
    if (cracked) {
      if (!broken || energy > broken.energy) broken = { material, x, energy };
    } else if (!hit || energy > hit.energy) hit = { material, x, energy, area: item.area };
  }
  function step(w) {
    if (!effects.active()) { hit = broken = null; return; }
    const width = w.edges.right, play = effects.play;
    for (const f of w.powder.flashes) if (f.age <= w.STEP) {
      play("blast", .72 + .4 * f.power, f.x / width, 1.24 - .62 * f.power);
      quiet = w.time + .24;
    }
    for (const p of w.air.pops) if (p.age === 0) play("pop", .58, p.x / width, 1.35 - p.r);
    if (broken) play(broken.material === "glass" ? "shards" : "split", Math.min(.69, .21 + .1 * Math.sqrt(broken.energy)), broken.x / width);
    if (hit && w.time >= quiet) {
      const strength = Math.min(.58, .12 * Math.sqrt(hit.energy));
      play(hit.material, broken ? .45 * strength : strength, hit.x / width, 1.32 / (.78 + Math.sqrt(hit.area)));
    }
    hit = broken = null;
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
  function clear() { effects.clear(); hit = broken = gear = null; next = quiet = 0; }
  return { impact, step, clear };
}
