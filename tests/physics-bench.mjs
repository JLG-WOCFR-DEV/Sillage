// Q1: Local numerical verification bench for Sillage (MAC fluid, Jacobi vs Multigrid,
// wind-tunnel cylinder boundary condition, MPM bifluid stability, and Q1a i32 bounds).
import { launch, wait } from "./harness.mjs";
import { mpmAtomicBoundCheck, I32_MAX } from "../web/contracts.js";

let passed = 0, failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`✔ ${name}${detail ? " — " + detail : ""}`); }
  else { failed++; console.error(`✘ ${name}${detail ? " — " + detail : ""}`); }
}

// Q1a: Exact BigInt i32 fixed-point P2G accumulator bounds (FP_SCALE = 65536)
{
  const mOk = mpmAtomicBoundCheck(4095, 8.0, 65536);
  const mFail = mpmAtomicBoundCheck(4096, 8.0, 65536);
  const massOk = mpmAtomicBoundCheck(16383, 2.0, 65536);
  const massFail = mpmAtomicBoundCheck(16384, 2.0, 65536);
  check("Q1a : bornes i32 quantité de mouvement (±8, 4095 OK / 4096 déborde)",
    mOk.safe && !mFail.safe && mFail.worstSum > BigInt(I32_MAX),
    `maxSafe=${mOk.maxSafeCount}`);
  check("Q1a : bornes i32 masse (≤2, 16383 OK / 16384 déborde)",
    massOk.safe && !massFail.safe,
    `maxSafe=${massOk.maxSafeCount}`);
}

const page = await launch({ width: 1280, height: 800 });
try {
  await page.open();
  await wait(800);
  await page.ev(`pause.click()`);
  await wait(200);

  // Q1.1: Closed box MAC projection: Multigrid vs Jacobi residual divergence
  const macRes = await page.ev(`(async () => {
    const s = __sillage.solver;
    const base = { ...__sillage.config, tunnel: false, obstacle: "none", mpmEnabled: false, swarm: false, pourEnabled: false, auto: true };
    const runWith = async (pressureSolver, iterations) => {
      const cfg = { ...base, pressureSolver, iterations, retention: 0 };
      s.frame(cfg, 0, true);
      for (let i = 0; i < 60; i++) s.frame(cfg, 1 / 60, false, { render: i === 59 });
      return await s.inspect({});
    };
    const noProj = await (async () => {
      const cfg = { ...base, projection: false, iterations: 0 };
      s.frame(cfg, 0, true);
      for (let i = 0; i < 60; i++) s.frame(cfg, 1 / 60, false, { render: i === 59 });
      return await s.inspect({});
    })();
    const jac20 = await runWith("jacobi", 20);
    const mg = await runWith("multigrid", 0);
    return { noProj, jac20, mg };
  })()`);
  check("Q1 MAC : projection réduit la divergence RMS (sans proj > Jacobi 20 > Multigrille)",
    Number.isFinite(macRes.mg.rmsDiv) && macRes.noProj.rmsDiv > macRes.jac20.rmsDiv && macRes.jac20.rmsDiv >= macRes.mg.rmsDiv * 0.9,
    `noProj=${macRes.noProj.rmsDiv.toFixed(4)} jac20=${macRes.jac20.rmsDiv.toFixed(4)} mg=${macRes.mg.rmsDiv.toFixed(4)}`);
  check("Q1 MAC : énergie cinétique finie sans NaN",
    Number.isFinite(macRes.mg.meanKE) && macRes.mg.meanKE > 0,
    `meanKE=${macRes.mg.meanKE.toFixed(2)}`);

  // Q1.2: Wind tunnel cylinder solid boundary condition
  const cylRes = await page.ev(`(async () => {
    looks.value = "karman";
    looks.dispatchEvent(new Event("change"));
    const s = __sillage.solver;
    s.frame(__sillage.config, 0, true);
    for (let i = 0; i < 90; i++) s.frame(__sillage.config, 1 / 60, false, { render: i === 89 });
    return await s.inspect({});
  })()`);
  const relDiv = cylRes.rmsDiv / Math.max(1, Math.sqrt(cylRes.meanKE || 1));
  check("Q1 Soufflerie : cylindre étanche (v_n = 0), divergence relative < 8 % et énergie finie",
    Number.isFinite(relDiv) && relDiv < 0.08 && (cylRes.maxSolidNormalVel ?? 0) < 1e-4 && Number.isFinite(cylRes.meanKE) && cylRes.meanKE > 0,
    `relDiv=${(relDiv * 100).toFixed(2)}% rmsDiv=${cylRes.rmsDiv.toFixed(4)} solidV=${(cylRes.maxSolidNormalVel ?? 0).toFixed(4)}`);

  // Q1.3: MPM Bifluide (Dam Break 262k & Rayleigh-Taylor 500k) 0.5s -> 1.5s stability & GPU stats
  const biRes = await page.ev(`(async () => {
    const s = __sillage.solver;
    const out = {};
    for (const key of ["mpmdambreak", "mpmrayleigh"]) {
      looks.value = key;
      looks.dispatchEvent(new Event("change"));
      s.frame(__sillage.config, 0, true);
      // One frame at a time: frames sent in a burst are not timed, and the figures would be the previous scene's.
      s.clearGpuStats();
      for (let i = 0; i < 90; i++) { s.frame(__sillage.config, 1 / 60, false); await s.ready(); await new Promise(r => setTimeout(r)); }
      out[key] = s.getGpuStats();
    }
    return out;
  })()`);
  check("Q1 Bifluide : Barrage 262k et Rayleigh-Taylor 500k stables sur 90 pas (0 erreur)",
    page.errors.length === 0 && [biRes.mpmdambreak, biRes.mpmrayleigh].every(g => !g.supported || (g.frame.count >= 30 && g.frame.p50 > 0)),
    [["dam", biRes.mpmdambreak], ["rt", biRes.mpmrayleigh]].map(([k, g]) => `${k}_p50=${g.frame?.p50 ?? "n/a"}ms (${g.frame?.count ?? 0} mesures)`).join(" ") + ` errs=${page.errors.length}`);

  // The matter must keep its volume. Without the correction: two liquids 74 % after 20 s, water 34 % and sand 69 % after 40 s.
  for (const [key, name, share, seconds] of [["mpmrayleigh", "Rayleigh-Taylor", .8, 20], ["mpmwater", "Eau", .27, 40], ["mpmsand", "Sable", .29, 40]]) {
    await page.ev(`looks.value="${key}";looks.dispatchEvent(new Event("change"))`);
    const [before, after] = await page.ev(`(async () => {
      const s = __sillage.solver, W = 160, H = 100;
      const area = async () => {
        const d = await s.readMpm(), cells = new Uint16Array(W * H), n = d.length / 16;
        for (let i = 0; i < d.length; i += 16) cells[Math.min(H - 1, d[i + 1] * 100 | 0) * W + Math.min(W - 1, d[i] * 100 | 0)]++;
        return cells.filter(c => c > .5 * n / (${share} * W * H)).length;
      };
      s.frame(__sillage.config, 0, true);
      const start = await area();
      for (let i = 0; i < ${seconds * 60}; i++) { s.frame(__sillage.config, 1 / 60, false, { render: false }); if (i % 6 === 0) await s.ready(); }
      return [start, await area()];
    })()`);
    check(`Q1 ${name} : volume gardé à 20 % près après ${seconds} s`, before > 0 && after > .8 * before, `${(100 * after / before).toFixed(1)} %`);
  }

  // Wet sand holds: the keep still stands after 15 s (it is .60 high at the start), the same castle falls down when dry.
  await page.ev(`looks.value="mpmwetsand";looks.dispatchEvent(new Event("change"))`);
  const castle = await page.ev(`(async () => {
    const s = __sillage.solver, wet = { ...__sillage.config, mpmTurn: 0 };
    const height = async config => {
      for (let i = 0; i < 900; i++) { s.frame(config, 1 / 60, false, { render: false }); if (i % 6 === 0) await s.ready(); }
      const d = await s.readMpm(), tops = [];
      for (let i = 0; i < d.length; i += 16) if (Math.abs(d[i] - .8) < .1) tops.push(1 - d[i + 1]);
      return tops.sort((a, b) => b - a)[Math.floor(tops.length * .02)];
    };
    s.frame(wet, 0, true);
    return { wet: await height(wet), dry: await height({ ...wet, mpmWetness: 0 }) };
  })()`);
  check("Q1 Château de sable : debout mouillé, écroulé sec", castle.wet > .48 && castle.dry < .45, `hauteur ${castle.wet.toFixed(2)} mouillé, ${castle.dry.toFixed(2)} sec`);

  // Brick wall: it stands until the ball flies, falls down, and every brick is back in place for the next round.
  await page.ev(`looks.value="mpmwall";looks.dispatchEvent(new Event("change"))`);
  const wall = await page.ev(`(async () => {
    const s = __sillage.solver, moved = [];
    let step = 0;
    s.frame(__sillage.config, 0, true);
    for (const until of [48, 300, 744]) {
      for (; step < until; step++) { s.frame(__sillage.config, 1 / 60, false, { render: false }); if (step % 6 === 0) await s.ready(); }
      const d = await s.readMpm();
      let bricks = 0, out = 0;
      for (let i = 0; i < d.length; i += 16) {
        if (d[i + 14] > 1.5) continue; // the ball
        bricks++;
        if (d[i] < .64 || d[i] > 1.20 || d[i + 1] < .31) out++;
      }
      moved.push(out / bricks);
    }
    return moved;
  })()`);
  check("Q1 Mur de briques : debout avant le choc, écroulé après, reconstruit ensuite", wall[0] < .01 && wall[1] > .2 && wall[2] < .01, wall.map(v => (100 * v).toFixed(1) + " %").join(", ") + " hors du mur");

  // Avalanche: the slope waits, lets the snow go without crushing it flat, and gets it back for the next round.
  await page.ev(`looks.value="mpmsnow";looks.dispatchEvent(new Event("change"))`);
  const snow = await page.ev(`(async () => {
    const s = __sillage.solver, W = 160, H = 100, seen = [];
    let step = 0;
    s.frame(__sillage.config, 0, true);
    for (const until of [60, 480, 744]) {
      for (; step < until; step++) { s.frame(__sillage.config, 1 / 60, false, { render: false }); if (step % 6 === 0) await s.ready(); }
      const d = await s.readMpm(), cells = new Uint16Array(W * H);
      let high = 0;
      for (let i = 0; i < d.length; i += 16) { cells[Math.min(H - 1, d[i + 1] * 100 | 0) * W + Math.min(W - 1, d[i] * 100 | 0)]++; if (d[i + 1] < .6) high++; }
      seen.push([high / (d.length / 16), cells.filter(c => c > 20).length]);
    }
    return seen;
  })()`);
  check("Q1 Avalanche : la neige attend, descend sans s'écraser, puis revient", snow[0][0] > .25 && snow[1][0] < .05 && snow[1][1] > .7 * snow[0][1] && Math.abs(snow[2][0] - snow[0][0]) < .08,
    snow.map(([high, area]) => `${(100 * high).toFixed(0)} % en haut, surface ${area}`).join(" ; "));

  // Jelly: after the fall each body is still in one piece, the ring keeps its hole, and no body went into another.
  await page.ev(`looks.value="mpmjelly";looks.dispatchEvent(new Event("change"))`);
  const jelly = await page.ev(`(async () => {
    const s = __sillage.solver, W = 64, H = 40, ends = [.2, .4, .64, .8, 1], maps = ends.map(() => new Uint16Array(W * H));
    s.frame(__sillage.config, 0, true);
    for (let i = 0; i < 360; i++) { s.frame(__sillage.config, 1 / 60, false, { render: false }); if (i % 6 === 0) await s.ready(); }
    const d = await s.readMpm(), full = d.length / 16 / .363 / 1600;
    for (let i = 0; i < d.length; i += 16) maps[ends.findIndex(e => d[i + 14] <= e + .001)][(d[i + 1] * 40 | 0) * W + (d[i] * 40 | 0)]++;
    const pieces = inside => { // groups of cells that touch
      const seen = new Uint8Array(W * H); let count = 0;
      for (let c = 0; c < W * H; c++) if (inside(c) && !seen[c]) {
        count++;
        for (const todo = [c]; todo.length;) { const q = todo.pop(); if (seen[q] || !inside(q)) continue; seen[q] = 1;
          if (q % W) todo.push(q - 1); if (q % W < W - 1) todo.push(q + 1); if (q >= W) todo.push(q - W); if (q < W * (H - 1)) todo.push(q + W); }
      }
      return count;
    };
    let mixed = 0;
    for (let c = 0; c < W * H; c++) if (maps.filter(m => m[c] > .7 * full).length > 1) mixed++;
    return { pieces: maps.map(m => pieces(c => m[c] > .3 * full)), around: pieces(c => maps[2][c] <= .3 * full), mixed };
  })()`);
  check("Q1 Gelée : cinq corps entiers, l'anneau garde son trou, aucun corps dans un autre", jelly.pieces.every(n => n === 1) && jelly.around === 2 && jelly.mixed === 0, JSON.stringify(jelly));

  // Hourglass: the neck never jams, and no grain goes through the glass (chambers are .30 wide at most, plates at .445).
  await page.ev(`looks.value="mpmhourglass";looks.dispatchEvent(new Event("change"))`);
  const sand = await page.ev(`(async () => {
    const s = __sillage.solver;
    s.frame(__sillage.config, 0, true);
    for (let i = 0; i < 1740; i++) { s.frame(__sillage.config, 1 / 60, false, { render: false }); if (i % 6 === 0) await s.ready(); }
    const d = await s.readMpm();
    let below = 0, out = 0;
    for (let i = 0; i < d.length; i += 16) {
      const x = Math.abs(d[i] - .8), y = d[i + 1] - .5;
      if (y > .03) below++;
      if (!(x < .30 && Math.abs(y) < .45) || Math.abs(y) < .03 && x > .02) out++;
    }
    return { below: below / (d.length / 16), out };
  })()`);
  check("Q1 Sablier : tout le sable passe le col en 29 s, aucun grain hors du verre", sand.below > .98 && sand.out === 0, `${(100 * sand.below).toFixed(1)} % en bas, ${sand.out} dehors`);

  // Two liquids in the same glass: they change places through the neck.
  await page.ev(`looks.value="mpmliquidglass";looks.dispatchEvent(new Event("change"))`);
  const pair = await page.ev(`(async () => {
    const s = __sillage.solver;
    s.frame(__sillage.config, 0, true);
    for (let i = 0; i < 3300; i++) { s.frame(__sillage.config, 1 / 60, false, { render: false }); if (i % 6 === 0) await s.ready(); }
    const d = await s.readMpm();
    let heavy = 0, below = 0, out = 0;
    for (let i = 0; i < d.length; i += 16) {
      const x = Math.abs(d[i] - .8), y = d[i + 1] - .5;
      if (d[i + 14] > .5) { heavy++; if (y > 0) below++; }
      if (!(x < .30 && Math.abs(y) < .45) || Math.abs(y) < .03 && x > .045) out++;
    }
    return { below: below / heavy, out };
  })()`);
  check("Q1 Sablier liquide : le liquide lourd descend en 55 s, rien hors du verre", pair.below > .4 && pair.out === 0, `${(100 * pair.below).toFixed(1)} % en bas, ${pair.out} dehors`);

  // P2: the tiled transfer must land on the very same bits as the direct one, gesture included,
  // and the fluid may only be skipped while it is exactly at rest.
  // Every reset draws new particles, so two solvers run the same history side by side.
  const p2 = await page.ev(`(async () => {
    const { makeSolver } = await import("./solver.js"), out = {};
    for (const key of ["mpmrayleigh", "mpmjelly"]) {
      looks.value = key;
      looks.dispatchEvent(new Event("change"));
      const base = JSON.parse(JSON.stringify(__sillage.config)), runs = [];
      for (const tiled of [false, true]) {
        const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 400 }), cfg = { ...base, _mpmTiled: tiled };
        const s = await makeSolver(canvas, m => console.error(m), { config: cfg });
        await s.prepare(cfg);
        s.frame(cfg, 0, true);
        for (let i = 0; i < 60; i++) { s.frame(cfg, 1 / 60, false, { render: i === 59 }); if (i % 8 === 0) await s.ready(); }
        const still = s.isFluidStill(), atRest = (await s.inspect({})).meanKE;
        for (let i = 0; i < 40; i++) {
          const x = .3 + i * .01;
          s.frame({ ...cfg, drawing: true, brush: [x, .6, 1.2, -.4], brushStart: [x - .01, .6] }, 1 / 60, false, { render: i === 39 });
          if (i % 8 === 0) await s.ready();
        }
        runs.push({ still, atRest, stirred: s.isFluidStill(), moving: (await s.inspect({})).meanKE, words: new Uint32Array((await s.readMpm()).buffer) });
      }
      const [direct, tiled] = runs.map(r => r.words);
      let differ = 0;
      for (let i = 0; i < direct.length; i++) if (direct[i] !== tiled[i]) differ++;
      out[key] = { count: direct.length / 16, differ, runs: runs.map(({ words, ...rest }) => rest) };
    }
    return out;
  })()`);
  for (const [key, r] of Object.entries(p2)) {
    check(`P2 ${key} : transfert par tuiles identique au transfert direct, au bit près`, r.count > 0 && r.differ === 0, `${r.count} particules, ${r.differ} mot(s) différent(s)`);
    check(`P2 ${key} : fluide sauté seulement au repos exact, repris dès le geste`,
      r.runs.every(x => x.still === true && x.atRest === 0 && x.stirred === false && x.moving > 0), `KE repos=${r.runs[1].atRest} geste=${r.runs[1].moving.toFixed(2)}`);
  }
  check("P2 : aucune erreur GPU ou JavaScript", page.errors.length === 0, page.errors.slice(0, 2).join(" | "));
} finally {
  await page.close();
}

console.log(`\n${passed}/${passed + failed} vérifications numériques Q1 réussies`);
if (failed > 0) process.exit(1);
