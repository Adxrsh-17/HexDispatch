import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { Kafka, logLevel } from 'kafkajs';
import { Registry } from 'prom-client';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { dlqTopic } from '@hexdispatch/contracts';
import { KafkaProducer, KafkaConsumer, createKafkaMetrics } from '../src/kafka';

async function isDockerAvailable(): Promise<boolean> {
  try {
    const { execSync } = await import('node:child_process');
    execSync('docker info', { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not obtain ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 15_000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

const dockerAvailable = await isDockerAvailable();

describe.skipIf(!dockerAvailable)('Kafka wrapper on real Redpanda', () => {
  let container: StartedTestContainer;
  let kafka: Kafka;
  let broker: string;

  beforeAll(async () => {
    const port = await getFreePort();
    broker = `127.0.0.1:${port}`;
    container = await new GenericContainer('docker.redpanda.com/redpandadata/redpanda:v24.2.7')
      .withCommand([
        'redpanda',
        'start',
        '--mode=dev-container',
        '--smp=1',
        '--memory=512M',
        `--kafka-addr=internal://0.0.0.0:${port}`,
        `--advertise-kafka-addr=internal://127.0.0.1:${port}`,
      ])
      .withExposedPorts({ container: port, host: port })
      .withWaitStrategy(Wait.forLogMessage(/Successfully started Redpanda!/i))
      .withStartupTimeout(90_000)
      .start();

    kafka = new Kafka({
      clientId: 'hexdispatch-p6-test',
      brokers: [broker],
      logLevel: logLevel.ERROR,
    });
  }, 120_000);

  afterAll(async () => {
    if (container) await container.stop();
  });

  it('publishes and consumes messages, retries failures, and sends poison messages to DLQ', async () => {
    const topic = `test.p6.${randomUUID().slice(0, 8)}`;
    const groupId = `grp-${randomUUID().slice(0, 8)}`;
    const dlq = dlqTopic(groupId);

    const admin = kafka.admin();
    await admin.connect();
    await admin.createTopics({
      topics: [
        { topic, numPartitions: 1, replicationFactor: 1 },
        { topic: dlq, numPartitions: 1, replicationFactor: 1 },
      ],
    });
    await admin.disconnect();

    const kafkaMetrics = createKafkaMetrics(new Registry());
    const producer = new KafkaProducer(kafka, kafkaMetrics);
    const consumer = new KafkaConsumer(kafka, groupId, producer, kafkaMetrics);
    const dlqConsumer = new KafkaConsumer(kafka, `dlq-${groupId}`, producer, kafkaMetrics);

    const received: Array<{ id: string; poison?: boolean }> = [];
    let poisonAttempts = 0;
    let dlqEntry: { originalTopic: string; error: string } | undefined;

    await dlqConsumer.subscribe<{ originalTopic: string; error: string }>(
      [dlq],
      async (msg) => {
        dlqEntry = msg;
      },
      { maxRetries: 0 },
    );

    await consumer.subscribe<{ id: string; poison?: boolean }>(
      [topic],
      async (msg) => {
        if (msg.poison) {
          poisonAttempts += 1;
          throw new Error('permanent poison failure');
        }
        received.push(msg);
      },
      { maxRetries: 2, initialBackoffMs: 25 },
    );

    await producer.publish(topic, 'ok-1', { id: 'ok-1' });
    await producer.publish(topic, 'bad-1', { id: 'bad-1', poison: true });

    await waitFor(() => (received.length === 1 ? true : undefined));
    const gotDlq = await waitFor(() => dlqEntry);

    expect(received[0]?.id).toBe('ok-1');
    expect(poisonAttempts).toBe(3); // 1 initial attempt + 2 retries
    expect(gotDlq.originalTopic).toBe(topic);
    expect(gotDlq.error).toContain('permanent poison failure');

    await consumer.disconnect();
    await dlqConsumer.disconnect();
    await producer.disconnect();
  }, 45_000);
});
