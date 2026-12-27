# HexDispatch Benchmarks

This directory contains benchmark reports produced by `@hexdispatch/simulator` (algorithm comparison only) and smoke-scale k6 runs against in-process mocks.

## 1. Greedy vs Batched Hungarian Matching (30-Seed Paired Evaluation)

Current reproducible report: [greedy-vs-batched.md](greedy-vs-batched.md) (`pnpm eval`, commit `096b964`, 2026-11-06). Both policies run in the same 2.0 s window loop with identical 120 s rider patience; unserved requests are right-censored at abandonment or simulation end.

| Scenario   | Policy  | Completed (Mean ± Std) | Completion Rate | Share <= 5 min | Mean Pickup Wait (censored) | Driver Util | Earnings Gini | Batched Win Rate |
| :--------- | :------ | :--------------------- | :-------------- | :------------- | :-------------------------- | :---------- | :------------ | :--------------- |
| **NORMAL** | Greedy  | 534.3 ± 15.6           | 76.94%          | 42.18%         | 326.59 s                    | 83.99%      | 0.08          | -                |
| **NORMAL** | Batched | 539.7 ± 14.6           | 77.72%          | 48.27%         | 304.26 s                    | 83.06%      | 0.07          | 77%              |
| **PEAK**   | Greedy  | 556.6 ± 12.0           | 29.74%          | 9.64%          | 249.67 s                    | 93.88%      | 0.07          | -                |
| **PEAK**   | Batched | 612.6 ± 14.5           | 32.72%          | 21.89%         | 208.40 s                    | 93.74%      | 0.07          | 100%             |
| **RAIN**   | Greedy  | 386.3 ± 14.6           | 34.52%          | 12.54%         | 276.74 s                    | 87.70%      | 0.09          | -                |
| **RAIN**   | Batched | 402.6 ± 13.8           | 35.98%          | 18.90%         | 251.77 s                    | 87.45%      | 0.09          | 97%              |

> Note: Section 4 prose in `greedy-vs-batched.md` has a stale note about the 2x supply sweep and will be updated in Phase 7 when `tools/simulator/scripts/evaluate.ts` is reconciled.

### Legacy Single-Seed Artifacts (Pre-Equalization, Historical Only)

These earlier seed-42 files were generated before batched and greedy riders shared a patience limit, so their no-driver rates are not comparable:

- **Normal:** [Greedy](normal-greedy-seed42.md) ([CSV](normal-greedy-seed42.csv), [SVG](normal-greedy-seed42-eta.svg)) | [Batched](normal-batched-seed42.md) ([CSV](normal-batched-seed42.csv), [SVG](normal-batched-seed42-eta.svg))
- **Peak:** [Greedy](peak-greedy-seed42.md) ([CSV](peak-greedy-seed42.csv), [SVG](peak-greedy-seed42-eta.svg)) | [Batched](peak-batched-seed42.md) ([CSV](peak-batched-seed42.csv), [SVG](peak-batched-seed42-eta.svg))
- **Rain:** [Greedy](rain-greedy-seed42.md) ([CSV](rain-greedy-seed42.csv), [SVG](rain-greedy-seed42-eta.svg)) | [Batched](rain-batched-seed42.md) ([CSV](rain-batched-seed42.csv), [SVG](rain-batched-seed42-eta.svg))

---

## 2. Surge Pricing & Elasticity (Not Yet Re-run After Patience Equalization)

See [peak-with-vs-without-surge.md](peak-with-vs-without-surge.md). Batched policy, peak scenario, two seeds (pre-equalization, not yet reproduced on the current simulator until Phase 7):

| Seed | Completed rides | Match rate     | Unmatched (incl. abandonments) | Gross revenue            |
| ---- | --------------- | -------------- | ------------------------------ | ------------------------ |
| 42   | 606 -> 584      | 32.2% -> 30.8% | 11.4% -> 18.9%                 | $8,584 -> $8,661 (+0.9%) |
| 100  | 598 -> 605      | 31.8% -> 33.1% | 11.3% -> 19.4%                 | $8,512 -> $8,916 (+4.7%) |

Earlier figures (+27.4% match rate, +18.2% supply retention, +22.6% revenue) were not backed by any benchmark and were removed.

---

## 3. Trust Rules & Anomaly Detection

See [trust-anomalies.md](trust-anomalies.md).

- **Injected Anomalies:** 93
- **True Positives:** 86
- **False Positives:** 0
- **Detection Rate:** 92.5% | **False Positive Rate:** 0.0%

_Caveat:_ Current anomaly injections use the same thresholds as the rules, so this benchmark is circular until Phase 7 varies inputs around the thresholds.

---

## 4. k6 Load Testing (Smoke-Scale, In-Process Mocks)

See [load-test-benchmarks.md](load-test-benchmarks.md) for the exact tables parsed from `docs/benchmarks/raw/` (`pnpm bench:load`, 10 virtual users, ~5 seconds, PGlite + `ioredis-mock`). These are **not** production capacity figures. Earlier hard-coded fallback numbers were removed.
