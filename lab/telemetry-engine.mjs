/**
 * In-Memory OpenTelemetry-Compatible Telemetry Engine
 * Runtime: Node.js 22+ built-in standard library (zero external dependencies)
 *
 * Implements:
 *  - W3C Trace Context (traceparent) parser & generator
 *  - Distributed Span Collector + Critical Path Waterfall Analyzer
 *  - Structured JSON Logger with Centralized PII/Secret Redaction Scrubber
 *  - RED Metrics Registry with exact Percentile calculation (avg, p50, p95, p99)
 *  - Sanitized Triage Bundle Exporter
 */

import crypto from 'node:crypto';

const TRACEPARENT_REGEX = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

export function generateTraceId() {
  return crypto.randomBytes(16).toString('hex');
}

export function generateSpanId() {
  return crypto.randomBytes(8).toString('hex');
}

export function formatTraceparent(traceId, spanId, flags = '01') {
  return `00-${traceId}-${spanId}-${flags}`;
}

/**
 * Parses an incoming W3C traceparent header.
 * Returns { valid: true, version, traceId, parentSpanId, flags } or { valid: false }.
 */
export function parseTraceparent(headerValue) {
  if (typeof headerValue !== 'string') return { valid: false };
  const match = headerValue.trim().toLowerCase().match(TRACEPARENT_REGEX);
  if (!match) return { valid: false };
  const [, version, traceId, parentSpanId, flags] = match;
  if (version === 'ff' || traceId === ZERO_TRACE_ID || parentSpanId === ZERO_SPAN_ID) {
    return { valid: false };
  }
  return { valid: true, version, traceId, parentSpanId, flags };
}

const SENSITIVE_KEY_REGEX = /(authorization|password|passwd|secret|token|apikey|api_key|card_number|cardnumber|pan|cvv|otp)/i;
const BEARER_JWT_REGEX = /Bearer\s+[A-Za-z0-9._-]{10,}/gi;
const CARD_PAN_REGEX = /\b(?:\d{4}[- ]?){3}\d{4}\b/g;

export function scrubValue(key, value) {
  if (value === null || value === undefined) return value;
  if (SENSITIVE_KEY_REGEX.test(String(key))) {
    if (typeof value === 'string' && value.toLowerCase().startsWith('bearer ')) {
      return 'Bearer <REDACTED>';
    }
    return '<REDACTED>';
  }
  if (typeof value === 'string') {
    return value
      .replace(BEARER_JWT_REGEX, 'Bearer <REDACTED>')
      .replace(CARD_PAN_REGEX, '<REDACTED>');
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubValue('', item));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubValue(k, v);
    }
    return out;
  }
  return value;
}

export function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const rank = Math.ceil((p / 100) * sortedValues.length) - 1;
  const idx = Math.min(sortedValues.length - 1, Math.max(0, rank));
  return sortedValues[idx];
}

export function summarizeLatencyDistribution(valuesMs) {
  if (!valuesMs.length) {
    return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...valuesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1]
  };
}

export function analyzeCriticalPath(spans) {
  if (!spans.length) return null;
  const rootSpan = spans.find((s) => s.isRoot) || spans[0];
  const leafSpans = spans.filter((s) => !spans.some((child) => child.parentSpanId === s.spanId));
  const candidates = leafSpans.length > 0 ? leafSpans : spans;
  const slowest = candidates.reduce((best, cur) => (cur.durationMs > best.durationMs ? cur : best), candidates[0]);
  const rootTotal = Math.max(rootSpan.durationMs, slowest.durationMs, 1);
  return {
    traceId: rootSpan.traceId,
    rootDurationMs: rootSpan.durationMs,
    bottleneckService: slowest.service,
    bottleneckOperation: slowest.operation,
    bottleneckDurationMs: slowest.durationMs,
    shareOfTotal: Number((slowest.durationMs / rootTotal).toFixed(2))
  };
}

export class TelemetryCollector {
  constructor() {
    this.reset();
  }

  reset() {
    this.spans = [];
    this.logs = [];
    this.metrics = {
      requestsTotal: 0,
      errorsTotal: 0,
      durationsMs: [],
      seriesLabels: []
    };
  }

  recordSpan(span) {
    this.spans.push(span);
  }

  recordLog(entry, { redact = true } = {}) {
    const base = {
      timestamp: new Date().toISOString(),
      ...entry
    };
    const finalRecord = redact ? scrubValue('', base) : base;
    this.logs.push(finalRecord);
    return finalRecord;
  }

  recordHttpMetric({ service, route, statusClass, durationMs, isError, extraLabels = {} }) {
    this.metrics.requestsTotal += 1;
    if (isError) this.metrics.errorsTotal += 1;
    this.metrics.durationsMs.push(durationMs);
    this.metrics.seriesLabels.push({ service, route, status_class: statusClass, ...extraLabels });
  }

  getSpansByTrace(traceId) {
    return this.spans.filter((s) => s.traceId === traceId);
  }

  getLogsByTrace(traceId) {
    return this.logs.filter((l) => l.trace_id === traceId);
  }

  getMetricsSnapshot() {
    const latency = summarizeLatencyDistribution(this.metrics.durationsMs);
    const errorRate =
      this.metrics.requestsTotal === 0
        ? 0
        : Number((this.metrics.errorsTotal / this.metrics.requestsTotal).toFixed(4));
    return {
      requestsTotal: this.metrics.requestsTotal,
      errorsTotal: this.metrics.errorsTotal,
      errorRate,
      ...latency,
      seriesLabels: [...this.metrics.seriesLabels]
    };
  }

  exportSanitizedTriageBundle(traceId, ledgerSnapshot = []) {
    const spans = this.getSpansByTrace(traceId);
    const logs = this.getLogsByTrace(traceId).map((log) => scrubValue('', log));
    return {
      exportedAt: new Date().toISOString(),
      traceId,
      criticalPath: analyzeCriticalPath(spans),
      spans,
      logs,
      ledgerEntries: ledgerSnapshot
    };
  }
}
