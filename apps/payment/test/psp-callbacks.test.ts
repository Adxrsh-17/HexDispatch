import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { createTestDb } from './test-db';
import { DoubleEntryLedger, assertLedgerInvariant } from '../src/ledger/double-entry';
import { MockPspClient, type PspCallbackEvent } from '../src/psp/mock-psp';
import { PaymentSagaService } from '../src/services/payment-saga';
import { payments, pspRecords } from '../src/db/schema';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Mock PSP duplicate and out-of-order callbacks', () => {
  let dbResult: TestDbResult;
  let ledger: DoubleEntryLedger;

  beforeEach(async () => {
    dbResult = await createTestDb();
    ledger = new DoubleEntryLedger(dbResult.db);
  });

  afterEach(async () => {
    await assertLedgerInvariant(dbResult.db);
    await dbResult.clean();
  });

  it('ignores duplicate callbacks and never downgrades CAPTURED on out-of-order AUTHORIZED', async () => {
    const received: PspCallbackEvent[] = [];
    const pspClient = new MockPspClient({
      seed: 7,
      duplicateCallbackRate: 1.0,
      outOfOrderCallback: true,
      onCallback: (ev) => {
        received.push(ev);
      },
    });
    const saga = new PaymentSagaService({ db: dbResult.db, pspClient, ledger });

    const rideId = randomUUID();
    await saga.startAuthorizeSaga(rideId, 3500);
    await saga.startCaptureSaga(rideId, 3500, randomUUID());

    // Flush buffered callbacks: duplicate=1.0 -> 2x authorize + 2x capture; outOfOrder -> capture arrives FIRST
    const delivered = await pspClient.flushCallbacks();
    expect(delivered).toBe(4);
    expect(received[0]!.status).toBe('CAPTURED');
    expect(received[2]!.status).toBe('AUTHORIZED');

    const results = [];
    for (const cb of received) {
      results.push(await saga.handlePspCallback(cb));
    }

    // Duplicate callback must be ignored; out-of-order AUTHORIZED must not downgrade CAPTURED
    expect(results.filter((r) => r.reason === 'duplicate_callback').length).toBe(2);
    expect(results.filter((r) => r.reason === 'stale_or_out_of_order').length).toBe(2);

    const [payment] = await dbResult.db.select().from(payments).where(eq(payments.rideId, rideId));
    expect(payment?.status).toBe('CAPTURED');
    expect(payment?.amountMinorUnits).toBe(3500);

    const captures = (
      await dbResult.db.select().from(pspRecords).where(eq(pspRecords.rideId, rideId))
    ).filter((r) => r.kind === 'CAPTURE');
    expect(captures).toHaveLength(1);
  });
});
