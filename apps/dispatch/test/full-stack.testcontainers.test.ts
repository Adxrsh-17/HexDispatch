import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import Fastify, { type FastifyInstance } from 'fastify';
import { Kafka, logLevel } from 'kafkajs';
import { Registry } from 'prom-client';
import { and, asc, eq } from 'drizzle-orm';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  TOPICS,
  type RideRequestedEvent,
  type TripStateChangedEvent,
} from '@hexdispatch/contracts';
import {
  KafkaConsumer,
  KafkaProducer,
  createKafkaMetrics,
  internalHeaders,
} from '@hexdispatch/shared';
import { runMigrations as runCoreMigrations } from '../../core-api/src/db/migrate';
import { getCoreDb } from '../../core-api/src/db/index';
import { buildCoreApiApp } from '../../core-api/src/app';
import { OutboxRelay } from '../../core-api/src/services/outbox-relay';
import { rides, rideEvents } from '../../core-api/src/db/schema';
import { offers } from '../src/db/schema';
import { runMigrations as runDispatchMigrations } from '../src/db/migrate';
import { getDispatchDb } from '../src/db/index';
import { DriverClaimService } from '../src/services/driver-claim';
import { MatchingRegistry } from '../src/services/matching-registry';
import { OfferManager } from '../src/services/offer-manager';
import { DispatchEngine } from '../src/services/dispatch-engine';
import { DispatchOutboxRelay } from '../src/services/outbox-relay';
import { runMigrations as runPaymentMigrations } from '../../payment/src/db/migrate';
import { getPaymentDb } from '../../payment/src/db/index';
import { DoubleEntryLedger, assertLedgerInvariant } from '../../payment/src/ledger/double-entry';
import { MockPspClient } from '../../payment/src/psp/mock-psp';
import { PaymentSagaService } from '../../payment/src/services/payment-saga';
import { payments } from '../../payment/src/db/schema';

async function isDockerAvailable(): Promise<boolean> {
  try {
    const { execSync } = await import('node:child_process');
    execSync('docker info', { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('No port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

const dockerAvailable = await isDockerAvailable();

describe.skipIf(!dockerAvailable)(
  'Full ride lifecycle on real Postgres 16 + Redis 7 + Redpanda',
  () => {
    let pgContainer: StartedPostgreSqlContainer;
    let redisContainer: StartedTestContainer;
    let redpandaContainer: StartedTestContainer;
    let redis: Redis;
    let coreApp: FastifyInstance;
    let locationApp: FastifyInstance;
    let coreDbConn: ReturnType<typeof getCoreDb>;
    let dispatchDbConn: ReturnType<typeof getDispatchDb>;
    let paymentDbConn: ReturnType<typeof getPaymentDb>;
    let kafka: Kafka;
    let driverId = '';

    beforeAll(async () => {
      const rpPort = await getFreePort();
      [pgContainer, redisContainer, redpandaContainer] = await Promise.all([
        new PostgreSqlContainer('postgres:16')
          .withDatabase('core')
          .withUsername('hex')
          .withPassword('hex_dev_only')
          .start(),
        new GenericContainer('redis:7-alpine').withExposedPorts(6379).start(),
        new GenericContainer('docker.redpanda.com/redpandadata/redpanda:v24.2.7')
          .withCommand([
            'redpanda',
            'start',
            '--mode=dev-container',
            '--smp=1',
            '--memory=512M',
            `--kafka-addr=internal://0.0.0.0:${rpPort}`,
            `--advertise-kafka-addr=internal://127.0.0.1:${rpPort}`,
          ])
          .withExposedPorts({ container: rpPort, host: rpPort })
          .withWaitStrategy(Wait.forLogMessage(/Successfully started Redpanda!/i))
          .withStartupTimeout(90_000)
          .start(),
      ]);

      const coreUri = pgContainer.getConnectionUri();
      const baseUri = coreUri.slice(0, coreUri.lastIndexOf('/'));
      const dispatchUri = `${baseUri}/dispatch`;
      const paymentUri = `${baseUri}/payment`;

      // Create separate databases inside the same Postgres 16 container
      const adminConn = getCoreDb(coreUri);
      await adminConn.client.unsafe('CREATE DATABASE dispatch');
      await adminConn.client.unsafe('CREATE DATABASE payment');
      await adminConn.close();

      await Promise.all([
        runCoreMigrations(coreUri),
        runDispatchMigrations(dispatchUri),
        runPaymentMigrations(paymentUri),
      ]);

      coreDbConn = getCoreDb(coreUri);
      dispatchDbConn = getDispatchDb(dispatchUri);
      paymentDbConn = getPaymentDb(paymentUri);

      redis = new Redis({
        host: redisContainer.getHost(),
        port: redisContainer.getMappedPort(6379),
      });
      await redis.ping();

      kafka = new Kafka({
        clientId: 'hexdispatch-fullstack-test',
        brokers: [`127.0.0.1:${rpPort}`],
        logLevel: logLevel.ERROR,
      });

      const admin = kafka.admin();
      await admin.connect();
      await admin.createTopics({
        topics: [
          { topic: TOPICS.RIDE_REQUESTED, numPartitions: 1, replicationFactor: 1 },
          { topic: TOPICS.TRIP_STATE_CHANGED, numPartitions: 1, replicationFactor: 1 },
          { topic: TOPICS.OFFER_SENT, numPartitions: 1, replicationFactor: 1 },
          { topic: TOPICS.RIDE_MATCHED, numPartitions: 1, replicationFactor: 1 },
        ],
      });
      await admin.disconnect();

      coreApp = await buildCoreApiApp({ db: coreDbConn.db, logLevel: 'silent' });
      locationApp = Fastify({ logger: false });
      locationApp.get('/drivers/nearby', async () => [
        { driverId, lat: 12.9716, lng: 77.5946, ts: new Date().toISOString() },
      ]);
      await locationApp.listen({ port: 0, host: '127.0.0.1' });
    }, 120_000);

    afterAll(async () => {
      if (paymentDbConn) {
        await assertLedgerInvariant(paymentDbConn.db);
        await paymentDbConn.close();
      }
      if (dispatchDbConn) await dispatchDbConn.close();
      if (coreDbConn) await coreDbConn.close();
      if (coreApp) await coreApp.close();
      if (locationApp) await locationApp.close();
      if (redis) await redis.quit();
      await Promise.all([pgContainer?.stop(), redisContainer?.stop(), redpandaContainer?.stop()]);
    });

    it('runs a full ride across Postgres, Redis, and Redpanda and captures the real fare', async () => {
      const coreUrl = await coreApp.listen({ port: 0, host: '127.0.0.1' });
      const addr = locationApp.server.address();
      const locationUrl =
        typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : 'http://127.0.0.1:0';

      const riderRes = await coreApp.inject({
        method: 'POST',
        url: '/auth/signup',
        headers: internalHeaders(),
        payload: { email: 'fs-rider@example.com', password: 'password123', role: 'RIDER' },
      });
      expect(riderRes.statusCode).toBe(201);
      const riderId = riderRes.json().user.id as string;

      const driverRes = await coreApp.inject({
        method: 'POST',
        url: '/auth/signup',
        headers: internalHeaders(),
        payload: {
          email: 'fs-driver@example.com',
          password: 'password123',
          role: 'DRIVER',
          vehicleType: 'sedan',
          plate: 'KA-01-FS-0001',
        },
      });
      expect(driverRes.statusCode).toBe(201);
      driverId = driverRes.json().user.id as string;

      const kafkaMetrics = createKafkaMetrics(new Registry());
      const producer = new KafkaProducer(kafka, kafkaMetrics);
      const coreRelay = new OutboxRelay(coreDbConn.db, producer);
      const dispatchRelay = new DispatchOutboxRelay(dispatchDbConn.db, producer);
      const claimService = new DriverClaimService(redis);
      const offerManager = new OfferManager({
        db: dispatchDbConn.db,
        redis,
        claimService,
        producer,
        useOutboxRelay: true,
        coreApiUrl: coreUrl,
      });
      const dispatchEngine = new DispatchEngine({
        db: dispatchDbConn.db,
        claimService,
        matchingRegistry: new MatchingRegistry(),
        offerManager,
        coreApiUrl: coreUrl,
        locationUrl,
        matchingPolicy: 'greedy',
      });
      const paymentSaga = new PaymentSagaService({
        db: paymentDbConn.db,
        pspClient: new MockPspClient({ seed: 1, timeoutRate: 0 }),
        ledger: new DoubleEntryLedger(paymentDbConn.db),
      });

      const dispatchConsumer = new KafkaConsumer(
        kafka,
        `disp-${randomUUID().slice(0, 6)}`,
        producer,
        kafkaMetrics,
      );
      const paymentConsumer = new KafkaConsumer(
        kafka,
        `pay-${randomUUID().slice(0, 6)}`,
        producer,
        kafkaMetrics,
      );

      await dispatchConsumer.subscribe<RideRequestedEvent>([TOPICS.RIDE_REQUESTED], async (ev) => {
        await dispatchEngine.handleRideRequested(ev);
      });
      await paymentConsumer.subscribe<TripStateChangedEvent>(
        [TOPICS.TRIP_STATE_CHANGED],
        async (ev) => {
          await paymentSaga.handleTripStateChanged(ev);
        },
      );

      // Give KafkaJS consumer groups a moment to settle before polling outbox
      await new Promise((r) => setTimeout(r, 500));

      // 1. Create ride in core-api
      const rideRes = await coreApp.inject({
        method: 'POST',
        url: '/rides',
        headers: internalHeaders({ 'x-user-id': riderId, 'x-user-role': 'RIDER' }),
        payload: {
          pickup: { lat: 12.9716, lng: 77.5946 },
          dropoff: { lat: 12.9352, lng: 77.6245 },
          vehicleType: 'sedan',
        },
      });
      expect(rideRes.statusCode).toBe(201);
      const rideId = rideRes.json().id as string;
      const fareEstimate = rideRes.json().fareEstimate as number;

      // 2. Relay ride.requested to Redpanda -> dispatch creates offer + claims real Redis
      await coreRelay.pollOnce();
      const pendingOffer = await waitFor(async () => {
        const list = await dispatchDbConn.db
          .select()
          .from(offers)
          .where(and(eq(offers.driverId, driverId), eq(offers.status, 'PENDING')));
        return list[0];
      });
      expect(pendingOffer.rideId).toBe(rideId);

      // 3. Driver accepts, arrives, starts, completes
      await offerManager.acceptOffer(pendingOffer.id, driverId);
      await dispatchEngine.driverArrived(rideId, driverId);
      await dispatchEngine.startTrip(rideId, driverId);
      await dispatchEngine.completeTrip(rideId, driverId);

      // 4. Relay trip.state.changed + dispatch outbox through Redpanda -> payment captures exact fare
      await coreRelay.pollOnce();
      await dispatchRelay.pollOnce();

      const captured = await waitFor(async () => {
        const [p] = await paymentDbConn.db
          .select()
          .from(payments)
          .where(eq(payments.rideId, rideId));
        return p?.status === 'CAPTURED' ? p : undefined;
      });
      expect(captured.amountMinorUnits).toBe(fareEstimate);

      const [coreRide] = await coreDbConn.db.select().from(rides).where(eq(rides.id, rideId));
      expect(coreRide?.status).toBe('COMPLETED');
      const events = await coreDbConn.db
        .select()
        .from(rideEvents)
        .where(eq(rideEvents.rideId, rideId))
        .orderBy(asc(rideEvents.version));
      expect(events.map((e) => e.toState)).toEqual([
        'REQUESTED',
        'MATCHING',
        'OFFERED',
        'ASSIGNED',
        'DRIVER_ARRIVED',
        'IN_PROGRESS',
        'COMPLETED',
      ]);

      dispatchEngine.stop();
      offerManager.stop();
      await dispatchConsumer.disconnect();
      await paymentConsumer.disconnect();
      await producer.disconnect();
    }, 60_000);
  },
);
