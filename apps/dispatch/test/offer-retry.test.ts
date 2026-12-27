import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import RedisMock from 'ioredis-mock';
import Fastify, { type FastifyInstance } from 'fastify';
import { createTestDb } from './test-db';
import { DriverClaimService } from '../src/services/driver-claim';
import { MatchingRegistry } from '../src/services/matching-registry';
import { OfferManager } from '../src/services/offer-manager';
import { DispatchEngine } from '../src/services/dispatch-engine';
import { offers } from '../src/db/schema';
import { eq } from 'drizzle-orm';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Greedy offer-creation retry (Phase 4)', () => {
  let dbResult: TestDbResult;
  let redis: InstanceType<typeof RedisMock>;
  let coreApp: FastifyInstance;
  let locationApp: FastifyInstance;
  let coreUrl: string;
  let locationUrl: string;
  let transitions: Array<{ rideId: string; to: string }>;
  let driverId: string;

  beforeEach(async () => {
    dbResult = await createTestDb();
    redis = new RedisMock();
    transitions = [];
    driverId = randomUUID();

    coreApp = Fastify({ logger: false });
    coreApp.post('/rides/:id/transition', async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { to: string };
      transitions.push({ rideId: id, to: body.to });
      return { id, status: body.to };
    });
    coreUrl = await coreApp.listen({ port: 0, host: '127.0.0.1' });

    locationApp = Fastify({ logger: false });
    locationApp.get('/drivers/nearby', async () => [
      {
        driverId,
        lat: 12.9716,
        lng: 77.5946,
        ts: new Date().toISOString(),
      },
    ]);
    locationUrl = await locationApp.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    await coreApp.close();
    await locationApp.close();
    redis.disconnect();
    await dbResult.clean();
  });

  function createEngine(offerManager: OfferManager) {
    return new DispatchEngine({
      db: dbResult.db,
      claimService: new DriverClaimService(redis),
      matchingRegistry: new MatchingRegistry(),
      offerManager,
      coreApiUrl: coreUrl,
      locationUrl,
      matchingPolicy: 'greedy',
      maxOfferAttempts: 3,
    });
  }

  it('retries transient createOffer failure in greedy mode and creates exactly one offer', async () => {
    const offerManager = new OfferManager({
      db: dbResult.db,
      redis: redis as unknown as ConstructorParameters<typeof OfferManager>[0]['redis'],
      claimService: new DriverClaimService(redis),
      coreApiUrl: coreUrl,
    });
    const realCreateOffer = offerManager.createOffer.bind(offerManager);
    let calls = 0;
    offerManager.createOffer = async (params) => {
      calls += 1;
      if (calls === 1) throw new Error('transient DB hiccup');
      return realCreateOffer(params);
    };

    const engine = createEngine(offerManager);
    const rideId = randomUUID();
    engine.registerRideState({
      rideId,
      riderId: randomUUID(),
      pickup: { lat: 12.9716, lng: 77.5946 },
      dropoff: { lat: 12.9352, lng: 77.6245 },
      vehicleType: 'sedan',
      requestedAtMs: Date.now(),
      attempts: 0,
      excludedDriverIds: new Set(),
    });

    const dispatched = await engine.dispatchRide(rideId);
    expect(dispatched).toBe(true);
    expect(calls).toBe(2);

    const rows = await dbResult.db.select().from(offers).where(eq(offers.rideId, rideId));
    expect(rows).toHaveLength(1);
  });

  it('moves ride to NO_DRIVER_FOUND when all transient offer-creation retries fail', async () => {
    const offerManager = new OfferManager({
      db: dbResult.db,
      redis: redis as unknown as ConstructorParameters<typeof OfferManager>[0]['redis'],
      claimService: new DriverClaimService(redis),
      coreApiUrl: coreUrl,
    });
    let calls = 0;
    offerManager.createOffer = async () => {
      calls += 1;
      throw new Error('persistent transient outage');
    };

    const engine = createEngine(offerManager);
    const rideId = randomUUID();
    engine.registerRideState({
      rideId,
      riderId: randomUUID(),
      pickup: { lat: 12.9716, lng: 77.5946 },
      dropoff: { lat: 12.9352, lng: 77.6245 },
      vehicleType: 'sedan',
      requestedAtMs: Date.now(),
      attempts: 0,
      excludedDriverIds: new Set(),
    });

    const dispatched = await engine.dispatchRide(rideId);
    expect(dispatched).toBe(false);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(transitions.some((t) => t.rideId === rideId && t.to === 'NO_DRIVER_FOUND')).toBe(true);
  });
});
