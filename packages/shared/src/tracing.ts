import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/**
 * Lightweight W3C Trace Context (`traceparent`) + OpenTelemetry OTLP/HTTP JSON exporter.
 *
 * Propagates a single trace ID across Fastify HTTP routes, `internalFetch` calls, and
 * Kafka message headers with zero heavy SDK overhead. When `OTEL_EXPORTER_OTLP_ENDPOINT`
 * is set, finished spans are exported as OTLP/HTTP JSON (`POST /v1/traces`), compatible
 * with Jaeger, Tempo, and the OpenTelemetry Collector.
 */
export const TRACEPARENT_HEADER = 'traceparent';
export const TRACE_ID_HEADER = 'x-trace-id';

const TRACEPARENT_REGEX = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

export interface TraceContext {
  traceId: string;
  spanId: string;
  traceFlags: string;
}

export interface FinishedSpan {
  name: string;
  service: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: 'OK' | 'ERROR';
  attributes: Record<string, string | number | boolean>;
}

export interface ActiveSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  traceFlags: string;
  end: (
    status?: 'OK' | 'ERROR',
    extraAttributes?: Record<string, string | number | boolean>,
  ) => void;
}

export type SpanExporter = (span: FinishedSpan) => void;

const traceStorage = new AsyncLocalStorage<TraceContext>();
let spanExporter: SpanExporter | undefined;

export function setSpanExporter(exporter: SpanExporter | undefined): void {
  spanExporter = exporter;
}

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

function nowUnixNano(): string {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

export function parseTraceparent(header: string | undefined | null): TraceContext | undefined {
  if (!header || typeof header !== 'string') return undefined;
  const match = TRACEPARENT_REGEX.exec(header.trim().toLowerCase());
  if (!match) return undefined;
  const [, traceId, spanId, traceFlags] = match;
  if (!traceId || !spanId || !traceFlags) return undefined;
  if (traceId === ZERO_TRACE_ID || spanId === ZERO_SPAN_ID) return undefined;
  return { traceId, spanId, traceFlags };
}

export function formatTraceparent(ctx: TraceContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.traceFlags}`;
}

export function createRootTraceContext(): TraceContext {
  return {
    traceId: randomHex(16),
    spanId: randomHex(8),
    traceFlags: '01',
  };
}

export function getActiveTrace(): TraceContext | undefined {
  return traceStorage.getStore();
}

export function getActiveTraceparent(): string | undefined {
  const ctx = traceStorage.getStore();
  return ctx ? formatTraceparent(ctx) : undefined;
}

export function enterTraceContext(ctx: TraceContext): void {
  traceStorage.enterWith(ctx);
}

export function startSpan(
  name: string,
  options: {
    service?: string;
    parent?: TraceContext;
    attributes?: Record<string, string | number | boolean>;
  } = {},
): ActiveSpan {
  const parent = options.parent ?? traceStorage.getStore();
  const traceId = parent?.traceId ?? randomHex(16);
  const parentSpanId = parent?.spanId;
  const spanId = randomHex(8);
  const traceFlags = parent?.traceFlags ?? '01';
  const service = options.service ?? process.env.SERVICE_NAME ?? 'hexdispatch';
  const startTimeUnixNano = nowUnixNano();
  const attributes: Record<string, string | number | boolean> = { ...(options.attributes ?? {}) };
  let ended = false;

  return {
    traceId,
    spanId,
    parentSpanId,
    traceFlags,
    end(status = 'OK', extraAttributes) {
      if (ended) return;
      ended = true;
      if (extraAttributes) Object.assign(attributes, extraAttributes);
      const finished: FinishedSpan = {
        name,
        service,
        traceId,
        spanId,
        parentSpanId,
        startTimeUnixNano,
        endTimeUnixNano: nowUnixNano(),
        status,
        attributes,
      };
      if (spanExporter) {
        spanExporter(finished);
      }
    },
  };
}

export async function runWithSpan<T>(
  name: string,
  options: {
    service?: string;
    parent?: TraceContext;
    attributes?: Record<string, string | number | boolean>;
  },
  fn: (span: ActiveSpan) => Promise<T> | T,
): Promise<T> {
  const span = startSpan(name, options);
  const ctx: TraceContext = {
    traceId: span.traceId,
    spanId: span.spanId,
    traceFlags: span.traceFlags,
  };
  return traceStorage.run(ctx, async () => {
    try {
      const result = await fn(span);
      span.end('OK');
      return result;
    } catch (err) {
      span.end('ERROR', {
        'error.message': err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  });
}

/** Converts a finished span to an OTLP/HTTP JSON payload accepted by Jaeger/Tempo/OTel Collector. */
export function toOtlpPayload(span: FinishedSpan): Record<string, unknown> {
  const attributes = Object.entries(span.attributes).map(([key, value]) => {
    if (typeof value === 'boolean') return { key, value: { boolValue: value } };
    if (typeof value === 'number') {
      return {
        key,
        value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value },
      };
    }
    return { key, value: { stringValue: value } };
  });

  return {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: span.service } }],
        },
        scopeSpans: [
          {
            scope: { name: 'hexdispatch-tracing' },
            spans: [
              {
                traceId: span.traceId,
                spanId: span.spanId,
                ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
                name: span.name,
                kind: 1,
                startTimeUnixNano: span.startTimeUnixNano,
                endTimeUnixNano: span.endTimeUnixNano,
                attributes,
                status: { code: span.status === 'OK' ? 1 : 2 },
              },
            ],
          },
        ],
      },
    ],
  };
}

/** Best-effort OTLP/HTTP JSON span exporter (fire-and-forget). */
export function createOtlpSpanExporter(endpoint: string): SpanExporter {
  const normalized = endpoint.replace(/\/+$/, '');
  const url = normalized.endsWith('/v1/traces') ? normalized : `${normalized}/v1/traces`;
  return (span) => {
    void fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(toOtlpPayload(span)),
      signal: AbortSignal.timeout(2000),
    }).catch(() => {
      // Tracing export must never break request handling
    });
  };
}

/** Activates OTLP/HTTP export automatically when `OTEL_EXPORTER_OTLP_ENDPOINT` is configured. */
export function configureTracingFromEnv(): boolean {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return false;
  setSpanExporter(createOtlpSpanExporter(endpoint));
  return true;
}

/** Extracts a string header value from KafkaJS message headers (Buffer | string | undefined). */
export function extractHeaderString(
  headers: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (!headers) return undefined;
  const raw = headers[key];
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf-8');
  if (Array.isArray(raw) && raw.length > 0) {
    const first = raw[0];
    if (typeof first === 'string') return first;
    if (Buffer.isBuffer(first)) return first.toString('utf-8');
  }
  return undefined;
}
