# Benchmark: Peak Scenario With vs Without Surge Pricing

Paired 10-seed evaluation (seeds 1..10) on the **peak** scenario using the **batched** Hungarian policy with equalized **120 s** rider patience and **2 s** batch window. All figures are generated directly by `tools/simulator/scripts/evaluate-surge.ts`.

**Execution Metadata:**

- **Command:** `pnpm eval:surge`
- **Git Commit:** `7bb8c8c`
- **Date:** 2026-12-27
- **Machine:** Windows_NT 10.0.26300 (x64), AMD Ryzen 7 7435HS , 23.7 GB RAM, Node v24.19.0
- **Seeds:** 1..10 (paired, surge OFF vs surge ON)

## 1. Paired Summary (Surge ON minus Surge OFF)

| Metric                          | No Surge (Mean ± Std) | With Surge (Mean ± Std) | Paired Diff [95% CI]             | Surge Win Rate |
| :------------------------------ | :-------------------- | :---------------------- | :------------------------------- | :------------- |
| **Completed Rides**             | 612.5 ± 13.1 rides    | 614.6 ± 11.7 rides      | **+2.1 [-4.2, 7.9] rides**       | 60%            |
| **Completion Rate**             | 32.50 ± 0.90 %        | 32.94 ± 0.88 %          | **+0.45 [-0.17, 1.03] %**        | 60%            |
| **Gross Revenue**               | 8515.16 ± 95.31 USD   | 8926.17 ± 106.87 USD    | **+411.01 [345.67, 480.47] USD** | 100%           |
| **Avg Driver Earnings**         | 70.96 ± 0.79 USD      | 74.38 ± 0.89 USD        | **+3.43 [2.88, 4.00] USD**       | 100%           |
| **Surge Abandoned Riders**      | 0.0 ± 0.0 rides       | 125.5 ± 12.2 rides      | **+125.5 [118.4, 132.7] rides**  | 0%             |
| **Mean Pickup Wait (censored)** | 207.46 ± 4.38 s       | 199.96 ± 3.41 s         | **-7.50 [-9.99, -5.41] s**       | 100%           |
| **Driver Utilisation**          | 93.86 ± 0.41 %        | 93.88 ± 0.43 %          | **+0.01 [-0.25, 0.28] %**        | 50%            |
| **Earnings Spread (Gini)**      | 0.071 ± 0.005 Gini    | 0.075 ± 0.006 Gini      | **+0.004 [-0.001, 0.010] Gini**  | 50%            |

## 2. Plain Reading

- Completed rides changed by **+2.1 [-4.2, 7.9] rides** with surge enabled (average **125.5** riders abandoned due to price elasticity per run).
- Gross revenue changed by **+411.01 [345.67, 480.47] USD**.
- This is a deterministic single-process simulator evaluation, not a live market elasticity measurement.

## 3. Reproduce

```bash
pnpm eval:surge
```
