# HexDispatch Benchmarks

This directory contains benchmark reports produced by `@hexdispatch/simulator` (algorithm comparison only) and smoke-scale k6 runs against in-process mocks.

## 1. Greedy vs Batched Hungarian Matching (30-Seed Paired Evaluation)

Current reproducible report: [greedy-vs-batched.md](greedy-vs-batched.md) (`pnpm eval`, commit `7bb8c8c`, 2026-12-27). Both policies run in the same 2.0 s window loop with identical 120 s rider patience; unserved requests are right-censored at abandonment or simulation end.

| Scenario   | Policy  | Completed (Mean ± Std) | Completion Rate | Share <= 5 min | Mean Pickup Wait (censored) | Driver Util | Earnings Gini | Batched Win Rate |
| :--------- | :------ | :--------------------- | :-------------- | :------------- | :-------------------------- | :---------- | :------------ | :--------------- |
| **NORMAL** | Greedy  | 534.3 ± 15.6           | 76.94%          | 42.18%         | 326.59 s                    | 83.99%      | 0.08          | -                |
| **NORMAL** | Batched | 539.7 ± 14.6           | 77.72%          | 48.27%         | 304.26 s                    | 83.06%      | 0.07          | 77%              |
| **PEAK**   | Greedy  | 556.6 ± 12.0           | 29.74%          | 9.64%          | 249.67 s                    | 93.88%      | 0.07          | -                |
| **PEAK**   | Batched | 612.6 ± 14.5           | 32.72%          | 21.89%         | 208.40 s                    | 93.74%      | 0.07          | 100%             |
| **RAIN**   | Greedy  | 386.3 ± 14.6           | 34.52%          | 12.54%         | 276.74 s                    | 87.70%      | 0.09          | -                |
| **RAIN**   | Batched | 402.6 ± 13.8           | 35.98%          | 18.90%         | 251.77 s                    | 87.45%      | 0.09          | 97%              |

Section 4 of `greedy-vs-batched.md` is now generated directly from the measured evaluation and sensitivity arrays (no hand-typed prose).

### Legacy Single-Seed Artifacts (Pre-Equalization, Historical Only)

These earlier seed-42 files were generated before batched and greedy riders shared a patience limit, so their no-driver rates are not comparable:

- **Normal:** [Greedy](normal-greedy-seed42.md) ([CSV](normal-greedy-seed42.csv), [SVG](normal-greedy-seed42-eta.svg)) | [Batched](normal-batched-seed42.md) ([CSV](normal-batched-seed42.csv), [SVG](normal-batched-seed42-eta.svg))
- **Peak:** [Greedy](peak-greedy-seed42.md) ([CSV](peak-greedy-seed42.csv), [SVG](peak-greedy-seed42-eta.svg)) | [Batched](peak-batched-seed42.md) ([CSV](peak-batched-seed42.csv), [SVG](peak-batched-seed42-eta.svg))
- **Rain:** [Greedy](rain-greedy-seed42.md) ([CSV](rain-greedy-seed42.csv), [SVG](rain-greedy-seed42-eta.svg)) | [Batched](rain-batched-seed42.md) ([CSV](rain-batched-seed42.csv), [SVG](rain-batched-seed42-eta.svg))

---

## 2. Surge Pricing & Elasticity (10-Seed Paired Evaluation)

Reproducible report: [peak-with-vs-without-surge.md](peak-with-vs-without-surge.md) (`pnpm eval:surge`, commit `7bb8c8c`, 2026-12-27, seeds 1..10, batched policy, equalized 120 s patience):

- **Completed rides diff:** `+2.1 [-4.2, 7.9]` rides (60% win rate — CI crosses zero).
- **Gross revenue diff:** `+$411.01 [345.67, 480.47]` USD (100% win rate).
- **Surge-abandoned riders:** `125.5 ± 12.2` per run.
- **Mean censored wait diff:** `-7.50 [-9.99, -5.41]` s (100% win rate).

---

## 3. Trust Rules & Threshold Boundary Probes

Reproducible report: [trust-anomalies.md](trust-anomalies.md) (`pnpm eval:trust`, commit `7bb8c8c`, 2026-12-27). Non-circular probes varied around each rule threshold (11 anomaly, 8 benign):

- **True Positives:** 8 | **False Negatives:** 3 | **True Negatives:** 8 | **False Positives:** 0
- **Recall on probes:** 72.7% | **False Positive Rate on probes:** 0.0%
- Exposed blind spots: short-distance high-speed spikes (`dist <= 500 m` gate) and stationary GPS jitter >= 5 m.

---

## 4. k6 Load Testing (Smoke-Scale, In-Process Mocks)

See [load-test-benchmarks.md](load-test-benchmarks.md) for the exact tables parsed from `docs/benchmarks/raw/` (`pnpm bench:load`, 10 virtual users, ~5 seconds, PGlite + `ioredis-mock`). These are **not** production capacity figures. Earlier hard-coded fallback numbers were removed.
