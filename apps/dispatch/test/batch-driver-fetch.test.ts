import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import RedisMock from 'ioredis-mock';
import Fastify, { type FastifyInstance } from 'fastify';
import { createTestDb } from './test-db';
import { DriverClaimService } from '../src/services/driver-claim';
import { MatchingRegistry } from '../src/services/matching-registry';
import { OfferManager } from '../src/services/offer-manager';
import { DispatchEngine } from '../src/services/dispatch-engine';
import { TOPICS, type RideRequestedEvent } from '@hexdispatch/contracts';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Batched region driver fetch (Phase 5)', () => {
  let dbResult: TestDbResult;
  let redis: InstanceType<typeof RedisMock>;
  let coreApp: FastifyInstance;
  let locationApp: FastifyInstance;
  let coreUrl: string;
  let locationUrl: string;
  let nearbyCalls: number;

  beforeEach(async () => {
    dbResult = await createTestDb();
    redis = new RedisMock();
    nearbyCalls = 0;

    coreApp = Fastify({ logger: false });
    coreApp.post('/rides/:id/transition', async (req) => {
      const { id } = req.params as { id: string };
      const body = req.body as { to: string };
      return { id, status: body.to };
    });
    coreUrl = await coreApp.listen({ port: 0, host: '127.0.0.1' });

    locationApp = Fastify({ logger: false });
    locationApp.get('/drivers/nearby', async () => {
      nearbyCalls += 1;
      return Array.from({ length: 5 }, (_, i) => ({
        driverId: randomUUID(),
        lat: 12.9716 + i * 0.001,
        lng: 77.5946 + i * 0.001,
        ts: new Date().toISOString(),
      }));
    });
    locationUrl = await locationApp.listen({ port: 0, host: '127.0.0.1' });
  });

  afterEach(async () => {
    await coreApp.close();
    await locationApp.close();
    redis.disconnect();
    await dbResult.clean();
  });

  it('calls location /drivers/nearby exactly once per region per window for 5 pending rides', async () => {
    const claimService = new DriverClaimService(redis);
    const offerManager = new OfferManager({
      db: dbResult.db,
      redis: redis as unknown as ConstructorParameters<typeof OfferManager>[0]['redis'],
      claimService,
      coreApiUrl: coreUrl,
    });
    const engine = new DispatchEngine({
      db: dbResult.db,
      claimService,
      matchingRegistry: new MatchingRegistry(),
      offerManager,
      coreApiUrl: coreUrl,
      locationUrl,
      matchingPolicy: 'batched',
      batchWindowMs: 0,
    });

    for (let i = 0; i < 5; i += 1) {
      const event: RideRequestedEvent = {
        eventId: randomUUID(),
        type: TOPICS.RIDE_REQUESTED,
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        payload: {
          rideId: randomUUID(),
          riderId: randomUUID(),
          pickup: { lat: 12.9716 + i * 0.0005, lng: 77.5946 + i * 0.0005 },
          dropoff: { lat: 12.9352, lng: 77.6245 },
          pickupCell: '88618925d3fffff',
          vehicleType: 'sedan',
          requestedAt: new Date().toISOString(),
        },
      };
      await engine.handleRideRequested(event);
    }

    const result = await engine.runBatchCycle();
    expect(result.assignmentsCount).toBe(5);
    expect(nearbyCalls).toBe(1);

    engine.stop();
    offerManager.stop();
  });
});
