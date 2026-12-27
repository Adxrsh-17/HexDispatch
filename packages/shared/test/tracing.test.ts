import { describe, it, expect, afterEach } from 'vitest';
import { createServer } from 'node:http';
import type { Kafka } from 'kafkajs';
import { Registry } from 'prom-client';
import { buildServer } from '../src/server';
import { internalFetch } from '../src/internal-auth';
import { KafkaProducer, KafkaConsumer, createKafkaMetrics } from '../src/kafka';
import {
  TRACEPARENT_HEADER,
  TRACE_ID_HEADER,
  createOtlpSpanExporter,
  formatTraceparent,
  getActiveTrace,
  parseTraceparent,
  setSpanExporter,
  type FinishedSpan,
} from '../src/tracing';

describe('W3C Trace Context and OTLP propagation across HTTP + Kafka', () => {
  afterEach(() => {
    setSpanExporter(undefined);
  });

  it('parses valid traceparent headers and rejects malformed or zero IDs', () => {
    const valid = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const parsed = parseTraceparent(valid);
    expect(parsed).toEqual({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      traceFlags: '01',
    });
    expect(formatTraceparent(parsed!)).toBe(valid);

    expect(parseTraceparent(undefined)).toBeUndefined();
    expect(parseTraceparent('not-a-traceparent')).toBeUndefined();
    expect(parseTraceparent(`00-${'0'.repeat(32)}-00f067aa0ba902b7-01`)).toBeUndefined();
    expect(
      parseTraceparent(`00-4bf92f3577b34da6a3ce929d0e0e4736-${'0'.repeat(16)}-01`),
    ).toBeUndefined();
  });

  it('propagates one traceId from HTTP entry -> internalFetch -> KafkaProducer -> KafkaConsumer', async () => {
    const spans: FinishedSpan[] = [];
    setSpanExporter((s) => spans.push(s));

    const incomingTraceId = '11111111222222223333333344444444';
    const incomingParent = `00-${incomingTraceId}-aaaaaaaaaaaaaaaa-01`;

    // Stub downstream HTTP service
    let downstreamTraceparent: string | undefined;
    const downstream = createServer((req, res) => {
      downstreamTraceparent = req.headers[TRACEPARENT_HEADER] as string | undefined;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => downstream.listen(0, '127.0.0.1', resolve));
    const addr = downstream.address();
    const downstreamUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    // Stub Kafka capturing headers sent by producer and feeding them into consumer
    let capturedHeaders: Record<string, string> | undefined;
    let runHandler: ((args: unknown) => Promise<void>) | undefined;
    const fakeKafka = {
      producer: () => ({
        connect: async () => {},
        disconnect: async () => {},
        send: async ({ messages }: { messages: Array<{ headers?: Record<string, string> }> }) => {
          capturedHeaders = messages[0]?.headers;
        },
        sendBatch: async () => {},
      }),
      consumer: () => ({
        connect: async () => {},
        disconnect: async () => {},
        subscribe: async () => {},
        run: async ({ eachMessage }: { eachMessage: (args: unknown) => Promise<void> }) => {
          runHandler = eachMessage;
        },
      }),
    } as unknown as Kafka;

    const metrics = createKafkaMetrics(new Registry());
    const producer = new KafkaProducer(fakeKafka, metrics);
    const consumer = new KafkaConsumer(fakeKafka, 'dispatch-trace-test', producer, metrics);

    let consumerTraceId: string | undefined;
    await consumer.subscribe(['ride.requested'], async () => {
      consumerTraceId = getActiveTrace()?.traceId;
    });

    const app = buildServer({ service: 'core-api', logLevel: 'silent' });
    app.post('/rides', async () => {
      await internalFetch(downstreamUrl);
      await producer.publish('ride.requested', 'cell-1', { rideId: 'r-1' });
      return { ok: true };
    });

    const res = await app.inject({
      method: 'POST',
      url: '/rides',
      headers: { [TRACEPARENT_HEADER]: incomingParent },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers[TRACE_ID_HEADER]).toBe(incomingTraceId);
    expect(parseTraceparent(downstreamTraceparent)?.traceId).toBe(incomingTraceId);
    expect(parseTraceparent(capturedHeaders?.[TRACEPARENT_HEADER])?.traceId).toBe(incomingTraceId);

    // Feed published Kafka message (with Buffer headers, as KafkaJS does) into consumer
    await runHandler!({
      topic: 'ride.requested',
      partition: 0,
      message: {
        key: Buffer.from('cell-1'),
        value: Buffer.from(JSON.stringify({ rideId: 'r-1' })),
        headers: {
          [TRACEPARENT_HEADER]: Buffer.from(capturedHeaders![TRACEPARENT_HEADER]!),
        },
      },
    });

    expect(consumerTraceId).toBe(incomingTraceId);

    const httpSpan = spans.find((s) => s.service === 'core-api');
    const kafkaSpan = spans.find((s) => s.name === 'kafka.consume ride.requested');
    expect(httpSpan?.traceId).toBe(incomingTraceId);
    expect(httpSpan?.parentSpanId).toBe('aaaaaaaaaaaaaaaa');
    expect(kafkaSpan?.traceId).toBe(incomingTraceId);
    expect(kafkaSpan?.parentSpanId).toBe(httpSpan?.spanId);

    await app.close();
    await new Promise<void>((resolve) => downstream.close(() => resolve()));
  });

  it('exports valid OTLP/HTTP JSON payloads to an OTLP endpoint', async () => {
    let receivedBody: {
      resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: Array<{ traceId: string }> }> }>;
    } = {};
    const collector = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as typeof receivedBody;
        res.writeHead(200);
        res.end();
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
    const addr = collector.address();
    const url = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

    const exporter = createOtlpSpanExporter(url);
    exporter({
      name: 'POST /rides',
      service: 'core-api',
      traceId: '11111111222222223333333344444444',
      spanId: 'bbbbbbbbbbbbbbbb',
      startTimeUnixNano: '1000000000',
      endTimeUnixNano: '2000000000',
      status: 'OK',
      attributes: { 'http.status_code': 201 },
    });

    await new Promise((r) => setTimeout(r, 150));
    expect(receivedBody.resourceSpans?.[0]?.scopeSpans?.[0]?.spans?.[0]?.traceId).toBe(
      '11111111222222223333333344444444',
    );
    await new Promise<void>((resolve) => collector.close(() => resolve()));
  });
});
