# HexDispatch: Live Engineering Roadmap & Transition Specification

> **Mission:** Transform HexDispatch from an in-process, simulator-centric demonstration into an enterprise-grade, fully containerized, live-networked ride dispatch microservices platform verified over real network paths.

---

## 1. Executive Summary & Audit Baseline

The core algorithmic foundations of HexDispatch (Kuhn-Munkres bipartite matching, discrete-event city simulation with exact request conservation, EWMA surge control, and double-entry ledger math) are mathematically sound and thoroughly verified. However, as documented in [`docs/REVIEW.md`](REVIEW.md), the surrounding microservice runtime relies heavily on in-process substitutions:

- **Storage & State:** PGlite (`@electric-sql/pglite`) and `ioredis-mock` replace real PostgreSQL 16 and Redis 7 in automated tests and `pnpm demo`.
- **Event Bus:** `demo.ts` and unit test flows bypass Apache Kafka/Redpanda via direct in-memory method invocations.
- **Routing:** All pickup ETAs and dispatch cost matrices rely on Haversine chord calculations rather than real street graphs.
- **Payments:** External payment gateways are simulated via an in-memory class with hardcoded fallback amounts (`50000` minor units).
- **Chaos & Load:** `pnpm chaos` and `pnpm bench:load` simulate or run against in-process servers rather than containerized network targets.

The seeded discrete-event city simulator (`tools/simulator`) remains in the repository as an **offline algorithm-evaluation tool** (benchmarking Greedy vs. Batched under identical synthetic conditions), but will be strictly decoupled from system-level infrastructure claims. All portfolio claims regarding latency, throughput, failover recovery, and concurrent invariant enforcement must be derived directly from the live, containerized stack.

---

## 2. Current Gaps Inventory (Mocks vs. Real Architecture)

| Component / Subsystem     | Current State (In-Process Mock)                                                              | Live Production Target                                                                                            | Phase       |
| :------------------------ | :------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- | :---------- |
| **Container Topology**    | Only DB/Queue infra in `infra/docker-compose.yml`; microservices run as local Node processes | Unified `docker-compose.yml` deploying all 6 services + web UI + OSRM + Jaeger in isolated bridge network         | **Phase 1** |
| **Service Communication** | Direct memory calls in `pnpm demo`; PGlite embedded DB                                       | Real HTTP/WebSocket edge ingress, real PostgreSQL pools, real Redis Lua claims, real Kafka message pipeline       | **Phase 1** |
| **Kafka Verification**    | No real Kafka test; Testcontainers suites skipped without Docker                             | Dedicated Kafka integration suite: outbox relay $\to$ topic $\to$ consumer group $\to$ idempotent deduplication   | **Phase 1** |
| **Distributed Tracing**   | Zero OpenTelemetry instrumentation; correlation ID header only                               | W3C TraceContext propagation across HTTP headers and Kafka message headers $\to$ Jaeger / Tempo                   | **Phase 1** |
| **Trip Event Schema**     | `trip.state.changed` lacks fare fields; Payment saga defaults to $500.00                     | Real fare (`fareEstimate`, `fareFinal`, currency) and `driverId` carried in Kafka event payload                   | **Phase 2** |
| **Spatial Sharding**      | `ride.requested` keyed by H3 Res-8 cell (cross-partition scattering)                         | Keyed strictly by H3 Res-6 owner cell; partition-to-worker pinning with exclusive regional consumption            | **Phase 2** |
| **Rider Timeout**         | Batched rides in dispatch engine wait indefinitely if unassigned                             | Configurable `matchingTimeoutSec` (default 60s); triggers formal `NO_DRIVER_FOUND` state and rider notification   | **Phase 2** |
| **Auth & Security**       | Insecure refresh tokens, memory rate limiter, permissive roles                               | Rotated refresh tokens with Redis revocation, role-based guards (RIDER, DRIVER, ADMIN), schema enforcement        | **Phase 2** |
| **Concurrency Proofs**    | Driver claim races tested only against `ioredis-mock`                                        | Real Redis concurrent Lua script execution; real PostgreSQL ledger transactions under parallel race injection     | **Phase 2** |
| **Realtime Edge Path**    | Single Gateway instance; no inter-gateway synchronization                                    | Dual Gateway replicas behind Nginx load balancer; Redis Pub/Sub backplane for distributed WebSocket fan-out       | **Phase 3** |
| **Client Interface**      | Static demo script (`demo.ts`) and mock HTTP calls                                           | Full React + Vite + MapLibre GL web client: Rider UI, Driver GPS streaming mode, Live Ops H3 heatmap              | **Phase 3** |
| **Street Routing**        | Haversine planar distance at fixed 35 km/h                                                   | Self-hosted OSRM container with Coimbatore OSM extract; cached matrix lookup with haversine fallback metric       | **Phase 4** |
| **Payment Boundary**      | In-memory Mock PSP class                                                                     | Standalone HTTP PSP sandbox container with chaotic webhooks (delayed, duplicate, out-of-order) + Stripe test mode | **Phase 5** |
| **Live Load Testing**     | 5s / 10 VU in-process smoke test                                                             | Standalone load generator driving live WebSocket drivers along OSRM routes and continuous rider booking streams   | **Phase 6** |
| **CI/CD & Observability** | Basic lint/unit test GitHub Action; local Grafana dashboards                                 | Full GitHub Actions pipeline (build, test, Testcontainers, GHCR push), Grafana golden signals, alert thresholds   | **Phase 7** |
| **Documentation**         | Simulator-heavy README with unverified claims                                                | Grounded README, comprehensive architectural ADRs, interview defense guide, and verifiable portfolio summary      | **Phase 8** |

---

## 3. Phased Execution Plan & Acceptance Criteria

### Phase 1: Real Infrastructure & Distributed Foundation

- **Unified Docker Compose Stack:** Multi-stage Dockerfiles (`apps/*/Dockerfile`) with non-root security context (`USER node`), explicit healthchecks, and dependency caching.
- **Service Isolation:** Remove in-memory shortcuts from production paths. DB migrations (Drizzle) and seeds run automatically upon container launch.
- **Kafka Integration Suite (Testcontainers):** Assert at-least-once outbox relay delivery, consumer group rebalance resilience, and deduplication via `processed_events`.
- **OpenTelemetry Instrumentation:** Deploy `@opentelemetry/sdk-node` with auto-instrumentation for HTTP, Fastify, ioredis, and kafkajs; export traces to Jaeger (`:16686`).
- **Live E2E Verification Script (`pnpm demo:live`):** Execute complete 7-step ride lifecycle exclusively against the public Gateway URL (`http://localhost:3000`).

### Phase 2: Correctness Gaps, Sharding, & Concurrency Invariants

- **Fare Propagation:** Enrich `trip.state.changed` with `fareEstimateMinorUnits`, `fareFinalMinorUnits`, and `driverId`. Eliminate hardcoded fallback values in `payment-saga.ts`.
- **H3 Region-6 Partition Sharding:** Re-key `ride.requested` by H3 Res-6 owner cell. Write an integration test proving two dispatch instances never process the same cell concurrently.
- **Rider Patience & Expiry:** Enforce per-ride matching timeout. Transition unserviced rides to `NO_DRIVER_FOUND` after deadline and broadcast terminal state over WebSockets.
- **Security Hardening:** Implement refresh token rotation in Redis, RBAC authorization middleware, per-IP and per-user rate limiters, and resolve dependency audit advisories.
- **Real-Database Concurrency Tests:** Run 50 parallel driver claim attempts against live Redis and 50 parallel settlement postings against live PostgreSQL, asserting mutual exclusion and zero ledger imbalance.

### Phase 3: Real-Time Client Path & Distributed WebSockets

- **Distributed WebSocket Gateway:** Bi-directional messaging protocol on Fastify WebSocket with Redis Pub/Sub message bus bridging multiple gateway instances.
- **Load Balancer Integration:** Deploy Nginx reverse proxy routing traffic across two Gateway containers with WebSocket connection upgrade support.
- **Interactive Web Application (`apps/web`):**
  - **Rider View:** Interactive map, pickup/dropoff selection, upfront quote display, live vehicle approach tracking.
  - **Driver View:** Online/offline toggle, GPS simulation mode driving along route coordinates, interactive offer accept/decline modal.
  - **Ops Dashboard:** Real-time H3 hexagonal heatmap showing driver supply, pending demand, active surge multipliers, and matcher latency.
- **Wire Protocol Documentation:** Author `docs/api/realtime.md` detailing frames, heartbeats, and reconnect backoff specifications.

### Phase 4: Real Road Routing Engine (OSRM)

- **OSRM Containerization:** Package OSRM backend with an OpenStreetMap extract of Coimbatore (via Geofabrik). Provide reproducible crop and build scripts without checking binary blobs into git.
- **Routing Client & Circuit Breaker:** Implement an HTTP routing client with local in-memory LRU caching, request timeouts, and automatic fallback to Haversine with a Prometheus fallback counter metric.
- **System Integration:** Wire OSRM driving durations into Hungarian cost matrix, upfront pricing fare formulas, and Trust Rules map-matching.

### Phase 5: Production Payment Boundary & Chaotic Sandbox

- **Payment Provider Abstraction:** Define strict `PaymentProvider` TypeScript interface for pluggable integrations.
- **Standalone PSP Sandbox Container:** Dedicated service simulating real payment gateway behavior, with configurable chaotic failure modes:
  - Injected network delays (500ms to 5000ms).
  - Webhook duplicates (2x - 3x event deliveries).
  - Out-of-order deliveries (Capture webhook arriving before Authorization).
  - Intermittent HTTP 500/504 errors.
- **Stripe Test Mode Adapter:** Production-ready adapter utilizing official Stripe SDK, activated when `STRIPE_SECRET_KEY` is present.
- **Cryptographic Webhook Verification & Reconciliation:** HMAC-SHA256 signature validation, idempotent processing, and scheduled cron job detecting discrepancies between general ledger and PSP balances.

### Phase 6: Live Load Testing & Empirical Validation

- **Real-World Client Load Generator:** Standalone test suite registering synthetic riders and drivers, opening persistent WebSocket sessions, streaming GPS coordinates along OSRM trajectories, and generating dynamic demand.
- **Stress & Chaos Scenarios:**
  - Sustained peak traffic (ramping to degradation threshold).
  - Sudden monsoon demand burst.
  - Mid-flight chaos: killing a dispatch worker, pausing Redis, injecting PostgreSQL latency.
- **Empirical Measurement & Benchmarks:** Capture raw Prometheus and k6 telemetry into `docs/benchmarks/raw/`. Report p50/p95/p99 dispatch latency, Kafka consumer lag, error rates, and failure recovery times.
- **Live Greedy vs. Batched Comparison:** Execute identical live traffic load against greedy and batched configurations (minimum 5 runs each) to determine empirical throughput lift.

### Phase 7: Production CI/CD, Deployment & Monitoring

- **Automated CI Pipeline:** GitHub Actions workflow executing typecheck, linting, unit tests, Testcontainers integration suites, container builds, and GHCR registry pushes.
- **Deployment Manifests:** Provide production-grade Docker Compose for single-VM deployment and lightweight Kubernetes manifests (K3s/Kind) with ConfigMaps, Secrets, and PersistentVolumeClaims.
- **Full-Stack Observability:** Provision Grafana dashboards covering the Four Golden Signals (Latency, Traffic, Errors, Saturation) for all microservices, JVM/Node runtimes, and Kafka consumers.

### Phase 8: Portfolio Polish & Technical Defense

- **README Overhaul:** Professional SDE portfolio presentation featuring architecture diagrams, "Is It Real?" verification matrix, live benchmark tables, and verified performance numbers.
- **Technical Interview Notes (`docs/INTERVIEW-NOTES.md`):** Deep-dive technical explanations for every architectural trade-off (Hungarian vs. Greedy, Saga vs. 2PC, Redis Lua atomicity, EWMA control loops, H3 spatial sharding).
- **Interactive Demo Script (`docs/DEMO.md`):** Step-by-step 3-minute walkthrough script with curl commands, WebSocket testing instructions, and UI verification steps.
- **Resume-Ready Summary:** Concise bullet points linking directly to committed empirical evidence files.

---

## 4. Phase Breakdown & Effort Estimates

|    Phase    | Description                                                            | Estimated Effort | Primary Deliverables                                                        |
| :---------: | :--------------------------------------------------------------------- | :--------------: | :-------------------------------------------------------------------------- |
| **Phase 0** | Roadmap, Audit Baseline, & Architectural Alignment                     |   **3 Hours**    | `docs/ROADMAP-LIVE.md`, Gap Analysis                                        |
| **Phase 1** | Real Infrastructure: Compose, Multi-stage Docker, Testcontainers, OTel |   **10 Hours**   | `docker-compose.yml`, Dockerfiles, Kafka Testcontainers, OTel, `demo:live`  |
| **Phase 2** | Correctness Gaps: Real Fare in Kafka, H3 Sharding, Timeouts, Auth      |   **8 Hours**    | Updated schemas, Res-6 sharding, Redis token auth, concurrency tests        |
| **Phase 3** | Real-Time Client Path: Distributed WebSockets, Nginx, React Web UI     |   **12 Hours**   | Redis Pub/Sub WS gateway, Nginx LB, MapLibre UI, `realtime.md`              |
| **Phase 4** | Road Routing Engine: Self-hosted OSRM container, Coimbatore extract    |   **6 Hours**    | OSRM setup, routing client, cache, fallback metrics                         |
| **Phase 5** | Payment Boundary: Standalone Sandbox, Webhooks, Stripe Adapter         |   **8 Hours**    | PSP sandbox container, chaotic webhooks, Stripe integration, reconciliation |
| **Phase 6** | Live Load Testing: Realistic Traffic Generator, Live Benchmarks        |   **10 Hours**   | Load generator package, raw k6 benchmarks, live policy comparison           |
| **Phase 7** | Deployment & CI/CD: GitHub Actions, K8s manifests, Grafana             |   **6 Hours**    | CI workflow, K3s manifests, health/ready probes, alerts                     |
| **Phase 8** | Documentation & Portfolio Polish: Interview Notes, Live Demo Script    |   **5 Hours**    | Rewritten README, `INTERVIEW-NOTES.md`, `DEMO.md`, Resume bullets           |
|  **Total**  | **Comprehensive Productionization**                                    |   **68 Hours**   | **Complete SDE Portfolio Microservices Platform**                           |

---

## 5. Environment & Execution Disclosures

- **Host Environment:** Windows 11, Node.js v24.19.0, pnpm v9.15.9.
- **Docker Daemon Availability:** `docker` is currently **NOT INSTALLED** or not available on the PATH in this local environment (`docker: command not found`).
- **Operating Policy Under Rule 2:** All Dockerfiles, docker-compose configurations, OSRM scripts, and Testcontainers suites will be written, statically validated, and cleanly committed. In places where live container execution requires Docker, commands and manifests will be documented with exact instructions for local execution, with outputs honestly flagged as `NOT RUN (Requires Docker)` until executed on an environment with a running Docker engine.
