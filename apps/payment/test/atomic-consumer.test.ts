import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { TOPICS, type TripStateChangedEvent } from '@hexdispatch/contracts';
import { createTestDb } from './test-db';
import { DoubleEntryLedger, assertLedgerInvariant } from '../src/ledger/double-entry';
import { MockPspClient } from '../src/psp/mock-psp';
import { PaymentSagaService } from '../src/services/payment-saga';
import { payments, paymentSagas, processedEvents } from '../src/db/schema';

type TestDbResult = Awaited<ReturnType<typeof createTestDb>>;

describe('Payment consumer atomicity (processed_events + saga row)', () => {
  let dbResult: TestDbResult;

  beforeEach(async () => {
    dbResult = await createTestDb();
  });

  afterEach(async () => {
    await assertLedgerInvariant(dbResult.db);
    await dbResult.clean();
  });

  it('rolls back processed_events mark if creating the saga row fails, so redelivery succeeds', async () => {
    const db = dbResult.db;
    let shouldFailSagaInsert = true;

    const faultInjectedDb = new Proxy(db, {
      get(target, prop) {
        if (prop === 'insert') {
          return (table: unknown) => {
            if (table === paymentSagas && shouldFailSagaInsert) {
              throw new Error('simulated crash before saga row persisted');
            }
            return target.insert(table as Parameters<typeof target.insert>[0]);
          };
        }
        if (prop === 'transaction') {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test proxy wrapper
          return (fn: (tx: any) => Promise<unknown>) =>
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test proxy wrapper
            target.transaction((tx: any) => {
              const wrappedTx = new Proxy(tx, {
                get(txTarget, txProp) {
                  if (txProp === 'insert') {
                    return (table: unknown) => {
                      if (table === paymentSagas && shouldFailSagaInsert) {
                        throw new Error('simulated crash before saga row persisted');
                      }
                      return txTarget.insert(table);
                    };
                  }
                  const val = Reflect.get(txTarget, txProp);
                  return typeof val === 'function' ? val.bind(txTarget) : val;
                },
              });
              return fn(wrappedTx);
            });
        }
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    const saga = new PaymentSagaService({
      db: faultInjectedDb,
      pspClient: new MockPspClient({ seed: 1, timeoutRate: 0 }),
      ledger: new DoubleEntryLedger(db),
    });

    const rideId = randomUUID();
    const eventId = randomUUID();
    const assignedEvent: TripStateChangedEvent = {
      eventId,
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
        fareEstimate: 4200,
      },
    };

    // First delivery crashes after attempting to mark event processed + insert saga
    await expect(saga.handleTripStateChanged(assignedEvent)).rejects.toThrow(/simulated crash/i);

    // Must NOT have committed processed_events without the saga row
    const marksAfterCrash = await db
      .select()
      .from(processedEvents)
      .where(eq(processedEvents.eventId, eventId));
    expect(marksAfterCrash).toHaveLength(0);

    // Redelivery after recovery must succeed and authorize the exact fare
    shouldFailSagaInsert = false;
    await saga.handleTripStateChanged(assignedEvent);

    const marksAfterRetry = await db
      .select()
      .from(processedEvents)
      .where(eq(processedEvents.eventId, eventId));
    expect(marksAfterRetry).toHaveLength(1);

    const [sagaRow] = await db.select().from(paymentSagas).where(eq(paymentSagas.rideId, rideId));
    expect(sagaRow?.state).toBe('COMPLETED');

    const [payment] = await db.select().from(payments).where(eq(payments.rideId, rideId));
    expect(payment?.status).toBe('AUTHORIZED');
    expect(payment?.amountMinorUnits).toBe(4200);
  });
});
