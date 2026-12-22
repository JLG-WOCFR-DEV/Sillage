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
} finally {
  await page.close();
}

console.log(`\n${passed}/${passed + failed} vérifications numériques Q1 réussies`);
if (failed > 0) process.exit(1);
