import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { TOPICS, type TripStateChangedEvent } from '@hexdispatch/contracts';
import { createTestDb } from './test-db';
import { DoubleEntryLedger, assertLedgerInvariant } from '../src/ledger/double-entry';
import { MockPspClient } from '../src/psp/mock-psp';
import { PaymentSagaService } from '../src/services/payment-saga';
import { payments } from '../src/db/schema';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Payment saga fare handling (no placeholder amount)', () => {
  let dbResult: TestDbResult;
  let saga: PaymentSagaService;

  beforeEach(async () => {
    dbResult = await createTestDb();
    saga = new PaymentSagaService({
      db: dbResult.db,
      pspClient: new MockPspClient({ seed: 1, timeoutRate: 0 }),
      ledger: new DoubleEntryLedger(dbResult.db),
    });
  });

  afterEach(async () => {
    await assertLedgerInvariant(dbResult.db);
    await dbResult.clean();
  });

  it('rejects ASSIGNED event when fareEstimate is missing instead of using placeholder 50000', async () => {
    const rideId = randomUUID();
    const event: TripStateChangedEvent = {
      eventId: randomUUID(),
      type: TOPICS.TRIP_STATE_CHANGED,
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: rideId,
      payload: {
        rideId,
        from: 'OFFERED',
        to: 'ASSIGNED',
        version: 1,
        actor: 'DRIVER',
      },
    };

    await expect(saga.handleTripStateChanged(event)).rejects.toThrow(/fare/i);
    const rows = await dbResult.db.select().from(payments).where(eq(payments.rideId, rideId));
    expect(rows).toHaveLength(0);
  });

  it('rejects COMPLETED event when fareFinal and fareEstimate are missing', async () => {
    const rideId = randomUUID();
    const event: TripStateChangedEvent = {
      eventId: randomUUID(),
      type: TOPICS.TRIP_STATE_CHANGED,
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: rideId,
      payload: {
        rideId,
        from: 'IN_PROGRESS',
        to: 'COMPLETED',
        version: 4,
        actor: 'DRIVER',
      },
    };

    await expect(saga.handleTripStateChanged(event)).rejects.toThrow(/fare/i);
    const rows = await dbResult.db.select().from(payments).where(eq(payments.rideId, rideId));
    expect(rows).toHaveLength(0);
  });
});
