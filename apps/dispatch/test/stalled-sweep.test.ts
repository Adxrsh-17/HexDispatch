import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import RedisMock from 'ioredis-mock';
import Fastify, { type FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { createTestDb } from './test-db';
import { DriverClaimService } from '../src/services/driver-claim';
import { MatchingRegistry } from '../src/services/matching-registry';
import { OfferManager } from '../src/services/offer-manager';
import { DispatchEngine } from '../src/services/dispatch-engine';
import { offers } from '../src/db/schema';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Dispatch stalled-ride sweep (Phase 4)', () => {
  let dbResult: TestDbResult;
  let redis: InstanceType<typeof RedisMock>;
  let coreApp: FastifyInstance;
  let locationApp: FastifyInstance;
  let coreUrl: string;
  let locationUrl: string;
  let transitions: Array<{ rideId: string; to: string }>;
  let coreRides: Array<{
    id: string;
    riderId: string;
    status: string;
    pickupLat: number;
    pickupLng: number;
    dropoffLat: number;
    dropoffLng: number;
    createdAt: string;
  }>;
  let driverId: string;

  beforeEach(async () => {
    dbResult = await createTestDb();
    redis = new RedisMock();
    transitions = [];
    coreRides = [];
    driverId = randomUUID();

    coreApp = Fastify({ logger: false });
    coreApp.get('/rides', async (req) => {
      const { status } = req.query as { status: string };
      return coreRides.filter((r) => r.status === status);
    });
    coreApp.post('/rides/:id/transition', async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { to: string };
      transitions.push({ rideId: id, to: body.to });
      const ride = coreRides.find((r) => r.id === id);
      if (ride) ride.status = body.to;
      return { id, status: body.to };
    });
    coreUrl = await coreApp.listen({ port: 0, host: '127.0.0.1' });

    locationApp = Fastify({ logger: false });
    locationApp.get('/drivers/nearby', async () => [
      { driverId, lat: 12.9716, lng: 77.5946, ts: new Date().toISOString() },
    ]);
    locationUrl = await locationApp.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    await coreApp.close();
    await locationApp.close();
    redis.disconnect();
    await dbResult.clean();
  });

  function createEngine() {
    const claimService = new DriverClaimService(redis);
    const offerManager = new OfferManager({
      db: dbResult.db,
      redis: redis as unknown as ConstructorParameters<typeof OfferManager>[0]['redis'],
      claimService,
      coreApiUrl: coreUrl,
    });
    return new DispatchEngine({
      db: dbResult.db,
      claimService,
      matchingRegistry: new MatchingRegistry(),
      offerManager,
      coreApiUrl: coreUrl,
      locationUrl,
      matchingPolicy: 'greedy',
      matchingTimeoutMs: 5_000,
    });
  }

  it('expires stalled rides with no PENDING offer and recovers missing MATCHING rides without duplicating offers', async () => {
    const engine = createEngine();

    // 1. Stalled in-memory ride past timeout with no offer
    const stalledRideId = randomUUID();
    engine.registerRideState({
      rideId: stalledRideId,
      riderId: randomUUID(),
      pickup: { lat: 12.9716, lng: 77.5946 },
      dropoff: { lat: 12.9352, lng: 77.6245 },
      vehicleType: 'sedan',
      requestedAtMs: Date.now() - 10_000,
      attempts: 0,
      excludedDriverIds: new Set(),
    });

    // 2. Ride past timeout that DOES have a PENDING offer (must NOT expire)
    const activeOfferRideId = randomUUID();
    await dbResult.db.insert(offers).values({
      rideId: activeOfferRideId,
      driverId: randomUUID(),
      status: 'PENDING',
      pickupEtaSec: 120,
      cost: 120,
      policy: 'greedy',
      expiresAt: new Date(Date.now() + 30_000),
    });
    engine.registerRideState({
      rideId: activeOfferRideId,
      riderId: randomUUID(),
      pickup: { lat: 12.9716, lng: 77.5946 },
      dropoff: { lat: 12.9352, lng: 77.6245 },
      vehicleType: 'sedan',
      requestedAtMs: Date.now() - 10_000,
      attempts: 1,
      excludedDriverIds: new Set(),
    });

    // 3. Ride stranded in core-api MATCHING not known in memory
    const recoveredRideId = randomUUID();
    coreRides.push({
      id: recoveredRideId,
      riderId: randomUUID(),
      status: 'MATCHING',
      pickupLat: 12.9716,
      pickupLng: 77.5946,
      dropoffLat: 12.9352,
      dropoffLng: 77.6245,
      createdAt: new Date().toISOString(),
    });

    const summary = await engine.sweepStalledRides();
    expect(summary.expired).toBe(1);
    expect(summary.recovered).toBe(1);
    expect(transitions.some((t) => t.rideId === stalledRideId && t.to === 'NO_DRIVER_FOUND')).toBe(
      true,
    );
    expect(
      transitions.some((t) => t.rideId === activeOfferRideId && t.to === 'NO_DRIVER_FOUND'),
    ).toBe(false);

    const recoveredOffers = await dbResult.db
      .select()
      .from(offers)
      .where(eq(offers.rideId, recoveredRideId));
    expect(recoveredOffers).toHaveLength(1);

    // Running sweep again must NOT duplicate the offer
    await engine.sweepStalledRides();
    const afterSecondSweep = await dbResult.db
      .select()
      .from(offers)
      .where(eq(offers.rideId, recoveredRideId));
    expect(afterSecondSweep).toHaveLength(1);
  });
});
