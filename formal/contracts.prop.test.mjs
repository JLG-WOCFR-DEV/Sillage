import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import {
  I32_MAX,
  bifluidRadiusPx,
  exportSubstepPlan,
  fixedSteps,
  gifFrameDelaysCs,
  makeSeededRng,
  mpmAtomicBoundCheck,
  strokeGroupBudget,
  withErrorScope,
} from "../web/contracts.js";

test("strokeGroupBudget (fast-check) : groupes entiers, conservation et respect de capacité", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 2048 }),
      fc.integer({ min: 1, max: 32 }),
      fc.integer({ min: 0, max: 200 }),
      fc.integer({ min: 0, max: 200 }),
      (cap, g, elem, gest) => {
        const b = strokeGroupBudget(cap, g, elem, gest);
        assert.equal(b.emittedElements + b.emittedGestures, b.emittedGroups);
        assert.equal(b.emittedGroups + b.droppedGroups, b.requestedGroups);
        assert.ok(b.emittedStrokes <= cap);
        assert.equal(b.emittedStrokes % g, 0);
        assert.ok(b.emittedElements <= elem);
        assert.ok(b.emittedGestures <= gest);
      },
    ),
    { numRuns: 400 },
  );
});

test("gifFrameDelaysCs (fast-check) : somme cumulée exacte et délai minimal >= 2 cs", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 240 }),
      fc.integer({ min: 1, max: 50 }),
      (n, fps) => {
        const delays = gifFrameDelaysCs(n, fps);
        assert.equal(delays.length, n);
        assert.ok(delays.every((d) => d >= 2));
        const sum = delays.reduce((a, b) => a + b, 0);
        assert.equal(sum, Math.round((n * 100) / fps));
      },
    ),
    { numRuns: 300 },
  );
});

test("exportSubstepPlan (fast-check) : sous-pas <= maxStepDt et somme exacte", async () => {
  await fc.assert(
    fc.property(
      fc.double({ min: 0, max: 2, noNaN: true }),
      fc.double({ min: 1 / 240, max: 1 / 15, noNaN: true }),
      (dt, cap) => {
        const { subN, stepDt } = exportSubstepPlan(dt, cap);
        assert.ok(subN >= 1);
        assert.ok(stepDt <= cap + 1e-6);
        assert.ok(Math.abs(subN * stepDt - dt) <= 1e-12);
      },
    ),
    { numRuns: 300 },
  );
});

test("bifluidRadiusPx (fast-check) : rayon toujours fini dans [0.95, 4.8]", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 7680 }),
      fc.integer({ min: 1, max: 4320 }),
      fc.integer({ min: 1, max: 500000 }),
      fc.constantFrom(0, 1, 2, 5),
      fc.constantFrom(0, 1),
      (w, h, n, mat, style) => {
        const r = bifluidRadiusPx(w, h, n, mat, style);
        assert.ok(Number.isFinite(r) && r >= 0.95 && r <= 4.8);
      },
    ),
    { numRuns: 300 },
  );
});

test("mpmAtomicBoundCheck (fast-check) : cohérence exacte avec I32_MAX", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 100000 }),
      fc.double({ min: -100, max: 100, noNaN: true }),
      (count, val) => {
        const r = mpmAtomicBoundCheck(count, val);
        assert.equal(r.safe, r.worstSum <= BigInt(I32_MAX));
      },
    ),
    { numRuns: 300 },
  );
});

test("withErrorScope (linéarité GPU) : push/pop 1:1 en succès comme en exception", async () => {
  let depth = 0;
  const mockDevice = {
    pushErrorScope() {
      depth++;
    },
    async popErrorScope() {
      depth--;
      return null;
    },
  };
  const ok = await withErrorScope(mockDevice, "validation", async () => 42);
  assert.equal(depth, 0);
  assert.equal(ok.value, 42);
  assert.equal(ok.error, null);

  const fail = await withErrorScope(mockDevice, "validation", async () => {
    throw new Error("boom");
  });
  assert.equal(depth, 0);
  assert.ok(fail.thrown instanceof Error);
});

test("makeSeededRng (fast-check) : déterminisme et bornes [0, 1)", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: -100000, max: 100000 }), (seed) => {
      const a = makeSeededRng(seed);
      const b = makeSeededRng(seed);
      for (let i = 0; i < 8; i++) {
        const x = a();
        assert.equal(x, b());
        assert.ok(x >= 0 && x < 1);
      }
    }),
    { numRuns: 200 },
  );
});

test("fixedSteps (fast-check) : même nombre de pas par seconde sur tout écran, retard borné", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 30, max: 480 }), fc.integer({ min: 1, max: 5 }), (hz, seconds) => {
      let owed = 0, done = 0;
      for (let i = 0; i < hz * seconds; i++) {
        const r = fixedSteps(owed, 1 / hz, 120, 4);
        assert.ok(Number.isInteger(r.steps) && r.steps >= 0 && r.steps <= 4 && r.owed >= 0 && r.owed < 1);
        owed = r.owed; done += r.steps;
      }
      assert.ok(Math.abs(done - 120 * seconds) <= 1, `${hz} Hz : ${done}`);
    }),
    { numRuns: 200 },
  );
  await fc.assert(
    fc.property(fc.double(), fc.double(), (owed, dt) => {
      const r = fixedSteps(owed, dt, 120, 4);
      assert.ok(r.steps >= 0 && r.steps <= 4 && r.owed >= 0 && r.owed < 1);
    }),
    { numRuns: 400 },
  );
});
