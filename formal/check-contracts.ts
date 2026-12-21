import assert from "node:assert/strict";
import {
  emitted_strokes_count,
  mpm_worst_sum_safe,
  remaining_group_budget,
} from "./sillage_contracts.rt";

// Appels littéraux vérifiés à la compilation par TypeScript 7.1 + contentMapper Rattle :
assert.equal(remaining_group_budget(64, 16), 48);
assert.equal(emitted_strokes_count(32, 8), 256);
assert.equal(mpm_worst_sum_safe(1000, 65536), 65536000);

// Preuve que le compilateur TS 7.1 rejette statiquement les appels invalides :
export function _compileTimeRejections(): void {
  // @ts-expect-error précondition violée : emitted_elements <= max_groups
  remaining_group_budget(16, 32);
  // @ts-expect-error précondition violée : 0 < group_size
  emitted_strokes_count(10, 0);
  // @ts-expect-error précondition violée : group_size <= 32
  emitted_strokes_count(10, 64);
  // @ts-expect-error précondition violée : contributions <= 32767
  mpm_worst_sum_safe(40000, 65536);
}

// Vérification à l'exécution que les violations dynamiques sont rejetées :
const badBudget = (m: number, e: number) =>
  (remaining_group_budget as (x: number, y: number) => number)(m, e);
const badStrokes = (g: number, s: number) =>
  (emitted_strokes_count as (x: number, y: number) => number)(g, s);
const badMpm = (c: number, p: number) =>
  (mpm_worst_sum_safe as (x: number, y: number) => number)(c, p);

assert.throws(() => badBudget(16, 32));
assert.throws(() => badStrokes(10, 0));
assert.throws(() => badMpm(40000, 65536));

console.log(
  "Sillage Rattle contracts OK (compile-time + runtime): remaining_group_budget, emitted_strokes_count, mpm_worst_sum_safe",
);
