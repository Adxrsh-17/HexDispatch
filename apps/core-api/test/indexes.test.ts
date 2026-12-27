import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { createTestDb } from './test-db';
import { users, rides, outbox } from '../src/db/schema';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Core API query indexes (Phase 5)', () => {
  let db: TestDbResult['db'];
  let client: TestDbResult['client'];
  let targetRiderId: string;

  beforeAll(async () => {
    const testDb = await createTestDb();
    db = testDb.db;
    client = testDb.client;

    const riderRows = [];
    for (let i = 0; i < 20; i += 1) {
      riderRows.push({
        id: randomUUID(),
        email: `idx-rider-${i}@example.com`,
        passwordHash: 'hash',
        role: 'RIDER' as const,
      });
    }
    await db.insert(users).values(riderRows);
    targetRiderId = riderRows[0]!.id;

    // Seed 1,000 rides across 20 riders (50% REQUESTED/COMPLETED so both indexes are selective)
    const rideBatch = [];
    for (let i = 0; i < 1000; i += 1) {
      rideBatch.push({
        riderId: riderRows[i % riderRows.length]!.id,
        pickupLat: 12.9716,
        pickupLng: 77.5946,
        dropoffLat: 12.9352,
        dropoffLng: 77.6245,
        pickupCell: '88618925d3fffff',
        status: i % 2 === 0 ? ('REQUESTED' as const) : ('COMPLETED' as const),
        version: 1,
        fareEstimate: 500,
      });
    }
    await db.insert(rides).values(rideBatch);

    // Seed 1,000 outbox rows, 995 published and 5 unpublished
    const outboxBatch = [];
    const now = new Date();
    for (let i = 0; i < 1000; i += 1) {
      outboxBatch.push({
        aggregateId: randomUUID(),
        topic: 'trip.state.changed',
        key: 'k',
        payload: { i },
        createdAt: new Date(now.getTime() - i * 1000),
        publishedAt: i < 5 ? null : now,
      });
    }
    await db.insert(outbox).values(outboxBatch);

    await db.execute(sql`ANALYZE rides`);
    await db.execute(sql`ANALYZE outbox`);
  });

  afterAll(async () => {
    await client.close();
  });

  it('uses outbox_unpublished_idx for unpublished outbox polling', async () => {
    const plan = await client.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN SELECT * FROM outbox WHERE published_at IS NULL ORDER BY created_at ASC LIMIT 50`,
    );
    const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
    expect(text).toContain('outbox_unpublished_idx');
  });

  it('uses rides_rider_status_idx for rider active-ride lookups', async () => {
    const plan = await client.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN SELECT * FROM rides WHERE rider_id = '${targetRiderId}' AND status = 'REQUESTED'`,
    );
    const text = plan.rows.map((r) => r['QUERY PLAN']).join('\n');
    expect(text).toContain('rides_rider_status_idx');
  });
});
