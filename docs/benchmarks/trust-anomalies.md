# Trust Rules Evaluation: Threshold Boundaries & Blind Spots

Earlier simulator injections hard-coded large jumps well above the rule thresholds, making the benchmark circular. This report runs deterministic boundary probes directly against `TrustEngine` (`apps/location/src/trust/trust-engine.ts`) spanning benign cases, near-threshold cases, GPS jitter, and short-distance spikes.

**Execution Metadata:**

- **Command:** `pnpm eval:trust`
- **Git Commit:** `7bb8c8c`
- **Date:** 2026-12-27
- **Machine:** Windows_NT 10.0.26300 (x64), AMD Ryzen 7 7435HS , 23.7 GB RAM, Node v24.19.0

## 1. Summary

| Metric                            | Measured Value            |
| :-------------------------------- | :------------------------ |
| **Total Boundary Probes**         | 19 (11 anomaly, 8 benign) |
| **True Positives (TP)**           | 8                         |
| **False Negatives (FN)**          | 3                         |
| **True Negatives (TN)**           | 8                         |
| **False Positives (FP)**          | 0                         |
| **Recall on Probes**              | 72.7%                     |
| **False Positive Rate on Probes** | 0.0%                      |

## 2. Per-Probe Results

| Group              | Probe Case                                                       | Expected | Detected | Flag Reason        | Match    |
| :----------------- | :--------------------------------------------------------------- | :------- | :------- | :----------------- | :------- |
| SPEED_DISTANCE     | City cruise (10 m/s, 100 m / 10 s)                               | BENIGN   | BENIGN   | NONE               | **OK**   |
| SPEED_DISTANCE     | Highway (35 m/s, 700 m / 20 s)                                   | BENIGN   | BENIGN   | NONE               | **OK**   |
| SPEED_DISTANCE     | Just below speed threshold (41 m/s, 615 m / 15 s)                | BENIGN   | BENIGN   | NONE               | **OK**   |
| SPEED_DISTANCE     | Short high-speed spike (60 m/s, 300 m / 5 s)                     | ANOMALY  | BENIGN   | NONE               | **MISS** |
| SPEED_DISTANCE     | Short teleport spike (120 m/s, 240 m / 2 s)                      | ANOMALY  | BENIGN   | NONE               | **MISS** |
| SPEED_DISTANCE     | Borderline speed above rule (43 m/s, 645 m / 15 s)               | ANOMALY  | ANOMALY  | IMPOSSIBLE_SPEED   | **OK**   |
| SPEED_DISTANCE     | Moderate impossible speed (60 m/s, 600 m / 10 s)                 | ANOMALY  | ANOMALY  | IMPOSSIBLE_SPEED   | **OK**   |
| SPEED_DISTANCE     | Teleport jump just above rule (105 m/s, 1050 m / 10 s)           | ANOMALY  | ANOMALY  | TELEPORT_JUMP      | **OK**   |
| SPEED_DISTANCE     | Large teleport jump (500 m/s, 2500 m / 5 s)                      | ANOMALY  | ANOMALY  | TELEPORT_JUMP      | **OK**   |
| FROZEN_GPS         | Idle while AVAILABLE (360 s, 0 m drift)                          | BENIGN   | BENIGN   | NONE               | **OK**   |
| FROZEN_GPS         | Stopped ON_TRIP below rule (290 s, 0 m drift)                    | BENIGN   | BENIGN   | NONE               | **OK**   |
| FROZEN_GPS         | Stopped ON_TRIP at rule (300 s, 0 m drift)                       | ANOMALY  | ANOMALY  | FROZEN_GPS         | **OK**   |
| FROZEN_GPS         | Stopped ON_TRIP with minor jitter (330 s, 3 m)                   | ANOMALY  | ANOMALY  | FROZEN_GPS         | **OK**   |
| FROZEN_GPS         | Stopped ON_TRIP with >5 m GPS jitter (330 s, 8 m)                | ANOMALY  | BENIGN   | NONE               | **MISS** |
| CANCELLATION_ABUSE | 3 cancels, 0 completes in 1 hr                                   | BENIGN   | BENIGN   | NONE               | **OK**   |
| CANCELLATION_ABUSE | 4 cancels, 3 completes (57% rate) in 1 hr                        | BENIGN   | BENIGN   | NONE               | **OK**   |
| CANCELLATION_ABUSE | 4 cancels, 2 completes (67% rate) in 1 hr                        | ANOMALY  | ANOMALY  | CANCELLATION_ABUSE | **OK**   |
| CANCELLATION_ABUSE | 4 cancels, 0 completes (100% rate) in 1 hr                       | ANOMALY  | ANOMALY  | CANCELLATION_ABUSE | **OK**   |
| CANCELLATION_ABUSE | 4 cancels spaced 20 min apart (first expires out of 1 hr window) | BENIGN   | BENIGN   | NONE               | **OK**   |

## 3. Known Blind Spots Found by Varying Around Thresholds

- **Conjunction gate (`speed > 42 m/s && dist > 500 m`):** High-speed spikes over short intervals (e.g., 60 m/s over 5 s = 300 m, or 120 m/s over 2 s = 240 m) are not flagged because distance stays under 500 m.
- **Stationary GPS jitter (> 5 m):** Because `FROZEN_GPS` resets whenever `distMeters >= 5`, realistic 8 m consumer GPS drift while stationary prevents the 300 s frozen timer from firing.
- These are deterministic rule-probe results, not real driver telemetry precision/recall estimates.

## 4. Reproduce

```bash
pnpm eval:trust
```
