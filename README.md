<div align="center">

<img src="docs/diagrams/banner.svg" alt="HexDispatch — Batched H3-sharded ride dispatch microservices" width="100%"/>

<br/>

![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?style=for-the-badge&logo=fastify&logoColor=white)
![Uber H3](https://img.shields.io/badge/Uber_H3-Res_6%2F8-06B6D4?style=for-the-badge)
![Redpanda](https://img.shields.io/badge/Kafka_API-Redpanda-E11D48?style=for-the-badge&logo=apachekafka&logoColor=white)
![Redis 7](https://img.shields.io/badge/Redis-7_Lua-DC382D?style=for-the-badge&logo=redis&logoColor=white)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)

<br/>

[Quick Start](#quick-start) · [Results](#results) · [Architecture](#architecture) · [Workflow](#workflow) · [Services & API](#services--api)

</div>

---

Event-driven ride-sharing dispatch backend built around **batched Uber H3 hexagonal matching**, an **EWMA surge control loop**, and an **idempotent double-entry payment saga** — with real Postgres 16, Redis 7, and Redpanda Testcontainers verification in CI.

## About

- **Optimization over greedy dispatch:** Collects requests inside 2-second H3 res-6 windows and solves minimum-cost bipartite matching (Kuhn-Munkres / Hungarian) with automatic greedy fallback when a solve runs late or fails.
- **Correctness-first state & money:** Transactional outboxes in `core-api` and `dispatch`, atomic Redis Lua driver claims (no unsafe fallback), refresh-token rotation with reuse detection, and an append-only double-entry ledger carrying the real trip fare.
- **Honest engineering claims:** Every benchmark number below comes from a committed script in this repo; smoke-scale mocks and simulator evaluations are labelled plainly next to their numbers.

---

## Quick Start

Requires **Node.js ≥ 22**, **pnpm ≥ 9**, and **Docker** (for Testcontainers suites and local infra).

```bash
git clone https://github.com/Adxrsh-17/HexDispatch.git
cd HexDispatch
pnpm install

# Run the end-to-end showcase (in-process PGlite + in-memory Redis, no Docker required)
pnpm demo
```

```bash
# Verification suite (CI runs all 127 suites incl. 7 real Postgres/Redis/Redpanda containers)
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test

# Reproducible algorithm & rule evaluations
pnpm eval          # 30-seed paired greedy vs batched Hungarian + peak sensitivity sweep
pnpm eval:surge    # 10-seed paired peak surge OFF vs ON (equalized 120 s patience)
pnpm eval:trust    # 19 non-circular TrustEngine threshold-boundary probes

# Local infrastructure (Postgres 16, Redis 7, Redpanda, Prometheus, Grafana)
pnpm infra:up
pnpm infra:down
```

---

## Results

### 1. Greedy vs Batched Hungarian Matching (Validated 30-Seed Paired Evaluation)

Full comparative report: [`docs/benchmarks/greedy-vs-batched.md`](docs/benchmarks/greedy-vs-batched.md).

Evaluated via `pnpm eval` on commit `7bb8c8c` (2026-12-27). Both policies run inside the **exact same windowed loop** with **identical 120s rider patience** and identical driver fleets; unserved requests are censored at abandonment or simulation end time (zero survivorship bias):

| Scenario   | Policy      | Completed (Mean ± Std) | Completion Rate | Share <= 5min | Mean Pickup Wait (censored) | Driver Util | Earnings Gini | Batched Win Rate |
| :--------- | :---------- | :--------------------- | :-------------- | :------------ | :-------------------------- | :---------- | :------------ | :--------------- |
| **NORMAL** | Greedy      | 534.3 ± 15.6           | 76.9%           | 42.2%         | 326.6 s                     | 84.0%       | 0.077         | -                |
| **NORMAL** | **Batched** | **539.7 ± 14.6**       | **77.7%**       | **48.3%**     | **304.3 s**                 | **83.1%**   | **0.074**     | **77%**          |
| **PEAK**   | Greedy      | 556.6 ± 12.0           | 29.7%           | 9.6%          | 249.7 s                     | 93.9%       | 0.066         | -                |
| **PEAK**   | **Batched** | **612.6 ± 14.5**       | **32.7%**       | **21.9%**     | **208.4 s**                 | **93.7%**   | **0.070**     | **100%**         |
| **RAIN**   | Greedy      | 386.3 ± 14.6           | 34.5%           | 12.5%         | 276.7 s                     | 87.7%       | 0.089         | -                |
| **RAIN**   | **Batched** | **402.6 ± 13.8**       | **36.0%**       | **18.9%**     | **251.8 s**                 | **87.4%**   | **0.088**     | **97%**          |

> **Sensitivity & Fair Comparison Summary (computed directly by `pnpm eval`):**
>
> 1. **Peak Contention:** Batched changes completed rides by **+56.0 [51.2, 60.7]** (**100% win rate**), moving 5-minute pickup share from 9.6% to 21.9%.
> 2. **Rain Shock:** Batched changes completed rides by **+16.4 [13.3, 19.5]** (**97% win rate**).
> 3. **Normal Scenario:** Batched changes completed rides by **+5.4 [3.2, 7.7]** (completion rate 76.9% vs 77.7%, **77% win rate**).
> 4. **2x Driver Supply (Peak, 10 seeds, 2s window):** Even with 240 drivers, Batched differs by **+69.2 [60.0, 77.9] rides** (+3.7% completion rate, **100% win rate**). Driver utilisation is slightly lower under batching across all three scenarios; see Section 4 of the full report.

<sub>**CI on `main` (`710b8ae`):** 127/127 suites, 317/317 tests passed, 0 skipped — all 7 Testcontainers suites (`postgres:16`, `redis:7-alpine`, `redpanda:v24.2.7`) reported `RAN`.</sub>

### 2. Surge Pricing & Elasticity

Full report: [`docs/benchmarks/peak-with-vs-without-surge.md`](docs/benchmarks/peak-with-vs-without-surge.md) (`pnpm eval:surge`, seeds 1..10, batched policy, equalized 120 s patience, commit `7bb8c8c`):

| Metric                      | No Surge (Mean ± Std) | With Surge (Mean ± Std) | Paired Diff [95% CI]     |
| :-------------------------- | :-------------------- | :---------------------- | :----------------------- |
| Completed Rides             | 612.5 ± 13.1          | 614.6 ± 11.7            | +2.1 [-4.2, 7.9]         |
| Gross Revenue (USD)         | 8,515.16 ± 95.31      | 8,926.17 ± 106.87       | +411.01 [345.67, 480.47] |
| Surge Abandoned Riders      | 0.0 ± 0.0             | 125.5 ± 12.2            | +125.5 [118.4, 132.7]    |
| Mean Pickup Wait (censored) | 207.46 ± 4.38 s       | 199.96 ± 3.41 s         | -7.50 [-9.99, -5.41] s   |

Surge raised gross revenue (+$411.01, 100% win rate) and trimmed censored wait (-7.50 s) while ~125.5 riders abandoned due to price elasticity; the completed-rides delta crosses zero, so surge did **not** reliably increase trip count.

<details>
<summary><b>Trust Boundary Probes, Smoke Load Tests & Demo Details</b></summary>

- **Trust Rules Engine (`pnpm eval:trust`, [`docs/benchmarks/trust-anomalies.md`](docs/benchmarks/trust-anomalies.md)):** 19 deterministic non-circular probes varied around each rule threshold (11 anomaly, 8 benign) yielded **TP=8, FN=3, TN=8, FP=0** (**72.7%** recall, **0.0%** FPR). Exposed blind spots: short-distance high-speed spikes (`dist <= 500 m` gate) and stationary GPS jitter ≥ 5 m resetting the 300 s frozen timer.
- **k6 smoke load tests (`pnpm bench:load`, [`docs/benchmarks/load-test-benchmarks.md`](docs/benchmarks/load-test-benchmarks.md)):** 10 virtual users for ~5 s against in-process PGlite + `ioredis-mock` (raw summaries in `docs/benchmarks/raw/`). These are smoke checks, **not** capacity figures against real Postgres, Redis, or Kafka.
- **`pnpm demo` ([`tools/scripts/demo.ts`](tools/scripts/demo.ts)):** Runs the full ride lifecycle, payment timeout recovery, ledger balance assertion, and solver-failure fallback to greedy in one process with explicit non-zero failure assertions (uses PGlite + in-memory Redis + direct calls so no Docker is needed).

</details>

---

## Architecture

One public **API Gateway** guards five internal Fastify microservices communicating over HTTP (`x-internal-token`), **Redpanda** (Kafka API), **Redis 7** (atomic Lua claims + H3 cell sets + Pub/Sub), and **PostgreSQL 16** (one isolated database per service).

<p align="center">
  <img src="docs/diagrams/architecture.svg" alt="HexDispatch system architecture and service topology" width="100%"/>
</p>

| Service        | Port | State Store                     | Role                                                                         |
| :------------- | :--- | :------------------------------ | :--------------------------------------------------------------------------- |
| **`gateway`**  | 3000 | Redis (Pub/Sub + rate limit)    | Only public entry point; JWT verification, WS room fan-out, proxy routing.   |
| **`core-api`** | 3001 | PostgreSQL (`core`)             | Auth + refresh rotation, trip state machine, real fare events, outbox relay. |
| **`location`** | 3002 | Redis (H3 res-8 cell sets)      | GPS ingestion, Lua atomic cell moves, radius search, trust anomaly rules.    |
| **`dispatch`** | 3003 | PostgreSQL (`dispatch`) + Redis | 2 s batched H3 Hungarian matcher, Lua driver claims, stalled sweep, outbox.  |
| **`pricing`**  | 3004 | PostgreSQL (`pricing`) + Redis  | EWMA surge control loop, neighbor blending, clamps, hysteresis, fare quotes. |
| **`payment`**  | 3005 | PostgreSQL (`payment`)          | Atomic event+saga commit, idempotent PSP, out-of-order callbacks, ledger.    |

---

## Workflow

End-to-end ride lifecycle from request to balanced double-entry settlement, with a single W3C `traceparent` propagated across HTTP (`internalFetch`) and Kafka message headers (`packages/shared/src/tracing.ts`):

<p align="center">
  <img src="docs/diagrams/workflow.svg" alt="HexDispatch end-to-end ride and payment workflow" width="100%"/>
</p>

<details>
<summary><b>Key Design Decisions & Reliability Guarantees</b></summary>

1. **Batched Hungarian vs Greedy:** Groups requests in 2 s windows per H3 res-6 owner cell and solves minimum-cost assignment via Kuhn-Munkres (`packages/matching`), falling back to greedy if a solve throws, exceeds its time budget, or runs late.
2. **Atomic Driver Claims (Redis Lua):** `apps/dispatch/src/services/driver-claim.ts` uses single-script Lua `acquire` / `upgrade` / `release` with zero non-atomic fallback. Verified on real Redis 7 with 50 parallel claims yielding exactly 1 winner (`apps/dispatch/test/redis-claims.testcontainers.test.ts`).
3. **Dual Transactional Outboxes:** Both `core-api` and `dispatch` write outgoing events inside the same ACID Postgres transaction as state changes and relay them via `FOR UPDATE SKIP LOCKED`.
4. **Atomic Payment Consumer & Monotonic Callbacks:** `claimEventAndUpsertSaga()` commits `processed_events` and the `PENDING` saga row in one DB transaction using the real fare from `trip.state.changed`. Duplicate and out-of-order PSP callbacks are handled monotonically.
5. **W3C Trace Context + OTLP/HTTP:** `packages/shared/src/tracing.ts` propagates one `traceId` across Fastify routes, `internalFetch`, and Kafka headers using zero heavy SDK deps, with best-effort OTLP/HTTP JSON export when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
6. **Append-Only Double-Entry Ledger:** Every settlement writes balanced debit/credit rows asserting `Σ debits == Σ credits` per transaction and globally.

</details>

---

## Services & API

All external traffic enters through the **API Gateway** (`:3000`); internal services require `x-internal-token` (exempt: `/health`, `/ready`, `/metrics`, `/docs`).

| Surface               | Highlights                                                                                       |
| :-------------------- | :----------------------------------------------------------------------------------------------- |
| **Auth & Accounts**   | `POST /auth/signup`, `/auth/login`, `/auth/refresh` (rotation + reuse detection), `/auth/logout` |
| **Rides & Lifecycle** | `POST /rides` (`Idempotency-Key`), `GET /rides/:id`, state transitions via `core-api` FSM        |
| **Location & Trust**  | `POST /drivers/me/location`, `GET /drivers/nearby`, `trust.flagged` anomaly alerts               |
| **Dispatch & Offers** | Accept/decline/expire offers guarded by conditional `UPDATE ... WHERE status = 'PENDING'`        |
| **Kafka Events**      | `ride.requested` (H3 res-6 key), `trip.state.changed` (+fare), `offer.*`, `dlq.<group>`          |

Full schemas: [OpenAPI specs](docs/api/) and [Kafka event contracts](docs/api/events.md).
