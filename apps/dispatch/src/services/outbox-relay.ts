import { eq, isNull } from 'drizzle-orm';
import { createLogger } from '@hexdispatch/shared';
import { dispatchOutbox, type DispatchOutboxMessage } from '../db/schema';

const logger = createLogger({ service: 'dispatch-outbox-relay' });

export interface DispatchMessagePublisher {
  publish: (topic: string, key: string, payload: unknown) => Promise<void>;
}

export class DispatchOutboxRelay {
  private running = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle db
    private db: any,
    private publisher: DispatchMessagePublisher,
  ) {}

  async pollOnce(batchSize = 50): Promise<number> {
    let publishedCount = 0;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle transaction type
    await this.db.transaction(async (tx: any) => {
      const pending: DispatchOutboxMessage[] = await tx
        .select()
        .from(dispatchOutbox)
        .where(isNull(dispatchOutbox.publishedAt))
        .orderBy(dispatchOutbox.createdAt)
        .limit(batchSize)
        .for('update', { skipLocked: true });

      for (const msg of pending) {
        await this.publisher.publish(msg.topic, msg.key, msg.payload);
        await tx
          .update(dispatchOutbox)
          .set({ publishedAt: new Date() })
          .where(eq(dispatchOutbox.id, msg.id));
        publishedCount += 1;
      }
    });

    return publishedCount;
  }

  start(intervalMs = 1000): void {
    if (this.running) return;
    this.running = true;

    const loop = async () => {
      if (!this.running) return;
      try {
        await this.pollOnce();
      } catch (err) {
        logger.error({ err }, 'dispatch outbox relay poll failed');
      } finally {
        if (this.running) {
          this.timer = setTimeout(loop, intervalMs);
        }
      }
    };

    void loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
