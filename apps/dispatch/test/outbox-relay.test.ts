import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import RedisMock from 'ioredis-mock';
import { eq, isNull } from 'drizzle-orm';
import { createTestDb } from './test-db';
import { DriverClaimService } from '../src/services/driver-claim';
import { OfferManager } from '../src/services/offer-manager';
import { DispatchOutboxRelay } from '../src/services/outbox-relay';
import { dispatchOutbox } from '../src/db/schema';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Dispatch outbox relay (Phase 4)', () => {
  let dbResult: TestDbResult;
  let redis: InstanceType<typeof RedisMock>;

  beforeEach(async () => {
    dbResult = await createTestDb();
    redis = new RedisMock();
  });

  afterEach(async () => {
    redis.disconnect();
    await dbResult.clean();
  });

  it('retains events in dispatch_outbox when Kafka fails and drains them once Kafka recovers', async () => {
    let kafkaUp = false;
    const published: Array<{ topic: string; key: string; payload: unknown }> = [];
    const producer = {
      publish: async (topic: string, key: string, payload: unknown) => {
        if (!kafkaUp) throw new Error('Kafka broker unreachable');
        published.push({ topic, key, payload });
      },
    };

    const offerManager = new OfferManager({
      db: dbResult.db,
      redis: redis as unknown as ConstructorParameters<typeof OfferManager>[0]['redis'],
      claimService: new DriverClaimService(redis),
      producer,
    });

    const rideId = randomUUID();
    const driverId = randomUUID();
    const offer = await offerManager.createOffer({
      rideId,
      driverId,
      pickup: { lat: 12.9716, lng: 77.5946 },
      dropoff: { lat: 12.9352, lng: 77.6245 },
      pickupEtaSec: 120,
      cost: 120,
      policy: 'greedy',
    });
    expect(offer).not.toBeNull();
    expect(published).toHaveLength(0);

    // Event must remain durably queued in dispatch_outbox with publishedAt = NULL
    const unpublished = await dbResult.db
      .select()
      .from(dispatchOutbox)
      .where(isNull(dispatchOutbox.publishedAt));
    expect(unpublished).toHaveLength(1);
    expect(unpublished[0]!.topic).toBe('offer.sent');

    // Recover Kafka and relay
    kafkaUp = true;
    const relay = new DispatchOutboxRelay(dbResult.db, producer);
    const count1 = await relay.pollOnce();
    expect(count1).toBe(1);
    expect(published).toHaveLength(1);

    const [rowAfter] = await dbResult.db
      .select()
      .from(dispatchOutbox)
      .where(eq(dispatchOutbox.id, unpublished[0]!.id));
    expect(rowAfter!.publishedAt).not.toBeNull();

    // Second poll must be a no-op
    const count2 = await relay.pollOnce();
    expect(count2).toBe(0);
    expect(published).toHaveLength(1);

    offerManager.stop();
  });
});
