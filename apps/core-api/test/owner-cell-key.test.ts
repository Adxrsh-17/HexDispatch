import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { latLngToCell } from 'h3-js';
import { eq } from 'drizzle-orm';
import { withInternalAuth } from '@hexdispatch/shared';
import { createTestDb } from './test-db';
import { buildCoreApiApp } from '../src/app';
import { outbox } from '../src/db/schema';
import type { FastifyInstance } from 'fastify';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('ride.requested H3 res-6 owner-cell partition key (Phase 5)', () => {
  let db: TestDbResult['db'];
  let client: TestDbResult['client'];
  let app: FastifyInstance;
  let riderId: string;

  beforeAll(async () => {
    const testDb = await createTestDb();
    db = testDb.db;
    client = testDb.client;
    app = withInternalAuth(await buildCoreApiApp({ db, logLevel: 'silent' }));
    await app.ready();

    const signup = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: { email: 'shard-rider@example.com', password: 'password123', role: 'RIDER' },
    });
    riderId = signup.json().user.id;
  });

  afterAll(async () => {
    await app.close();
    await client.close();
  });

  it('keys ride.requested outbox rows by the H3 res-6 owner cell across distinct res-8 cells', async () => {
    const p1 = { lat: 12.9716, lng: 77.5946 };
    const p2 = { lat: 12.9795, lng: 77.599 };

    // Confirm points are in distinct res-8 cells but share the same res-6 owner cell
    expect(latLngToCell(p1.lat, p1.lng, 8)).not.toBe(latLngToCell(p2.lat, p2.lng, 8));
    const ownerCell = latLngToCell(p1.lat, p1.lng, 6);
    expect(latLngToCell(p2.lat, p2.lng, 6)).toBe(ownerCell);

    const dropoff = { lat: 12.9352, lng: 77.6245 };
    const r1 = await app.inject({
      method: 'POST',
      url: '/rides',
      headers: { 'x-user-id': riderId, 'x-user-role': 'RIDER' },
      payload: { pickup: p1, dropoff, vehicleType: 'sedan' },
    });
    const r2 = await app.inject({
      method: 'POST',
      url: '/rides',
      headers: { 'x-user-id': riderId, 'x-user-role': 'RIDER' },
      payload: { pickup: p2, dropoff, vehicleType: 'sedan' },
    });

    expect(r1.statusCode).toBe(201);
    expect(r2.statusCode).toBe(201);

    const [o1] = await db.select().from(outbox).where(eq(outbox.aggregateId, r1.json().id));
    const [o2] = await db.select().from(outbox).where(eq(outbox.aggregateId, r2.json().id));

    expect(o1!.key).toBe(ownerCell);
    expect(o2!.key).toBe(ownerCell);
    expect(o1!.key).toBe(o2!.key);
  });
});
