/**
 * 20 Automated Observability, Distributed Tracing & Debugging Tests (OBS-01 .. OBS-20)
 * Runtime: Node.js 22+ built-in node:test & node:assert (zero external dependencies)
 */

import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createMinishopCluster } from '../minishop-microservices.mjs';
import {
  analyzeCriticalPath,
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  parseTraceparent,
  summarizeLatencyDistribution
} from '../telemetry-engine.mjs';
import {
  auditMetricsCardinalityAndSlo,
  auditObservabilityConfig,
  auditStructuredLogs,
  auditTraceIntegrity,
  evaluateErrorBudgetBurnRate
} from '../observability-auditor.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const ALL_FOUR_SERVICES = ['api-gateway', 'order-service', 'inventory-service', 'wallet-abc-service'];
const SLO_POLICY = JSON.parse(fs.readFileSync(path.join(repoRoot, 'lab/slo-policy.json'), 'utf8'));
const OTEL_CONFIG = JSON.parse(fs.readFileSync(path.join(repoRoot, 'lab/otel-collector.example.json'), 'utf8'));

let cluster;
let urls;

before(async () => {
  cluster = createMinishopCluster();
  urls = await cluster.start();
});

after(async () => {
  await cluster.stop();
});

beforeEach(() => {
  cluster.resetAll();
});

// ============================================================================
// PART A: LIVE 4-MICROSERVICE TELEMETRY & FAULT INJECTION TESTS (OBS-01..10)
// ============================================================================

test('OBS-01: Healthy 4-service checkout propagates single W3C traceparent and settles 1 ledger debit', async () => {
  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': 'idem-obs-01'
    },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });

  assert.equal(res.status, 200);
  const traceId = res.headers.get('x-trace-id');
  assert.match(traceId, /^[0-9a-f]{32}$/);

  const spans = cluster.telemetry.getSpansByTrace(traceId);
  const traceAudit = auditTraceIntegrity(spans, ALL_FOUR_SERVICES);
  assert.deepEqual(traceAudit.violations, []);
  assert.equal(spans.length, 4);

  const oracle = cluster.getOracleState();
  assert.equal(oracle.orders.length, 1);
  assert.equal(oracle.walletLedger.length, 1);
  assert.equal(oracle.inventory['SKU-001'], 19);
});

test('OBS-02: Valid incoming client traceparent is inherited across all 4 microservices', async () => {
  const clientTraceId = generateTraceId();
  const clientSpanId = generateSpanId();
  const incomingHeader = formatTraceparent(clientTraceId, clientSpanId, '01');

  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      traceparent: incomingHeader,
      'idempotency-key': 'idem-obs-02'
    },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-trace-id'), clientTraceId);

  const spans = cluster.telemetry.getSpansByTrace(clientTraceId);
  assert.equal(spans.length, 4);
  assert.deepEqual(auditTraceIntegrity(spans, ALL_FOUR_SERVICES).violations, []);
});

test('OBS-03: Malformed incoming traceparent is safely regenerated with WARN log (zero crash)', async () => {
  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      traceparent: '00-00000000000000000000000000000000-0000000000000000-01',
      'idempotency-key': 'idem-obs-03'
    },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });

  assert.equal(res.status, 200);
  const returnedTraceparent = res.headers.get('traceparent');
  const parsed = parseTraceparent(returnedTraceparent);
  assert.equal(parsed.valid, true);

  const warnLogs = cluster.telemetry
    .getLogsByTrace(parsed.traceId)
    .filter((l) => l.service === 'api-gateway' && l.level === 'WARN');
  assert.equal(warnLogs.length, 1);
});

test('OBS-04: Fault broken_trace_propagation splits wallet-abc-service trace and is caught by auditor', async () => {
  cluster.setFaultMode('broken_trace_propagation');

  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-obs-04' },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });

  assert.equal(res.status, 200);
  const gatewayTraceId = res.headers.get('x-trace-id');
  const gatewaySpans = cluster.telemetry.getSpansByTrace(gatewayTraceId);

  // Wallet span was split into a separate traceId -> auditor catches missing service!
  const audit = auditTraceIntegrity(gatewaySpans, ALL_FOUR_SERVICES);
  assert.equal(audit.passed, false);
  assert.ok(audit.violations.some((v) => v.rule === 'TRACE_MISSING_SERVICE' && v.message.includes('wallet-abc-service')));
  assert.equal(new Set(cluster.telemetry.spans.map((s) => s.traceId)).size, 2);
});

test('OBS-05: Fault slow_inventory_n_plus_1 pinpoints inventory-service as >70% Critical Path bottleneck', async () => {
  cluster.setFaultMode('slow_inventory_n_plus_1');

  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'idem-obs-05' },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });

  assert.equal(res.status, 200);
  const traceId = res.headers.get('x-trace-id');
  const spans = cluster.telemetry.getSpansByTrace(traceId);
  const criticalPath = analyzeCriticalPath(spans);

  assert.equal(criticalPath.bottleneckService, 'inventory-service');
  assert.ok(criticalPath.bottleneckDurationMs >= 100, `Expected >=100ms, got ${criticalPath.bottleneckDurationMs}`);
  assert.ok(criticalPath.shareOfTotal >= 0.7, `Expected >=70% share, got ${criticalPath.shareOfTotal}`);
});

test('OBS-06: Fault wallet_timeout_after_commit returns 504 with X-Trace-Id; Retry settles with 1 ledger debit', async () => {
  cluster.setFaultMode('wallet_timeout_after_commit');
  const idemKey = 'idem-obs-06-retry';

  // Attempt 1 -> 504 Gateway Timeout with traceable X-Trace-Id & ERROR log
  const res1 = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idemKey },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });
  assert.equal(res1.status, 504);
  const trace1 = res1.headers.get('x-trace-id');
  assert.match(trace1, /^[0-9a-f]{32}$/);
  const errLogs = cluster.telemetry.getLogsByTrace(trace1).filter((l) => l.error_code === 'WALLET_GATEWAY_TIMEOUT');
  assert.equal(errLogs.length, 1);

  // Wait briefly for in-flight wallet commit to finish before client retries
  await new Promise((r) => setTimeout(r, 110));

  // Attempt 2 -> Same Idempotency-Key -> 200 OK (replayed) & ONLY 1 debit in Wallet Ledger!
  const res2 = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idemKey },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
  });
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.equal(body2.status, 'PAID');
  assert.equal(body2.replayed, true);

  const oracle = cluster.getOracleState();
  assert.equal(oracle.orders.length, 1);
  assert.equal(oracle.walletLedger.length, 1);
  assert.equal(oracle.inventory['SKU-001'], 19);
});

test('OBS-07: Fault pii_log_leak exposes JWT, Card PAN & Password and is caught by Log Auditor', async () => {
  cluster.setFaultMode('pii_log_leak');

  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.simulatedpayload.sig123',
      'idempotency-key': 'idem-obs-07'
    },
    body: JSON.stringify({
      sku: 'SKU-001',
      qty: 1,
      amount: 250000,
      cardNumber: '4111-1111-1111-4242',
      password: 'SimulatedLeakPassword!99'
    })
  });
  assert.equal(res.status, 200);

  const traceId = res.headers.get('x-trace-id');
  const logs = cluster.telemetry.getLogsByTrace(traceId);
  const audit = auditStructuredLogs(logs);
  assert.equal(audit.passed, false);
  const rules = new Set(audit.violations.map((v) => v.rule));
  assert.ok(rules.has('LOG_SECRET_JWT_LEAK'));
  assert.ok(rules.has('LOG_PII_CARD_PAN_LEAK'));
  assert.ok(rules.has('LOG_SECRET_PASSWORD_LEAK'));
});

test('OBS-08: Hardened redaction mode scrubs JWT, Card PAN & Password cleanly with 0 violations', async () => {
  cluster.setFaultMode('healthy');

  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.simulatedpayload.sig123',
      'idempotency-key': 'idem-obs-08'
    },
    body: JSON.stringify({
      sku: 'SKU-001',
      qty: 1,
      amount: 250000,
      cardNumber: '4111-1111-1111-4242',
      password: 'SimulatedSecretPassword!99'
    })
  });
  assert.equal(res.status, 200);

  const traceId = res.headers.get('x-trace-id');
  const logs = cluster.telemetry.getLogsByTrace(traceId);
  const audit = auditStructuredLogs(logs);
  assert.deepEqual(audit.violations, []);
  const serialized = JSON.stringify(logs);
  assert.ok(serialized.includes('<REDACTED>'));
  assert.ok(!serialized.includes('SimulatedSecretPassword!99'));
  assert.ok(!serialized.includes('4111-1111-1111-4242'));
});

test('OBS-09: 5 concurrent checkout requests maintain strictly isolated traceIds and spans', async () => {
  const responses = await Promise.all(
    [1, 2, 3, 4, 5].map((n) =>
      fetch(`${urls.gateway}/checkout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': `idem-conc-${n}` },
        body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000 })
      })
    )
  );

  const traceIds = new Set();
  for (const res of responses) {
    assert.equal(res.status, 200);
    const tid = res.headers.get('x-trace-id');
    traceIds.add(tid);
    const spans = cluster.telemetry.getSpansByTrace(tid);
    assert.equal(spans.length, 4);
    assert.deepEqual(auditTraceIntegrity(spans, ALL_FOUR_SERVICES).violations, []);
  }
  assert.equal(traceIds.size, 5);

  const oracle = cluster.getOracleState();
  assert.equal(oracle.orders.length, 5);
  assert.equal(oracle.walletLedger.length, 5);
  assert.equal(oracle.inventory['SKU-001'], 15);
});

test('OBS-10: RED Metrics math proves Average Latency (22ms) hides p99 Tail Latency breach (250ms)', () => {
  const latencies = [...Array(95).fill(10), ...Array(5).fill(250)];
  const summary = summarizeLatencyDistribution(latencies);

  assert.equal(summary.p50Ms, 10);
  assert.equal(summary.avgMs, 22);
  assert.equal(summary.p99Ms, 250);
  assert.ok(summary.avgMs < SLO_POLICY.maxP95Ms, 'Average looks artificially green');
  assert.ok(summary.p99Ms > SLO_POLICY.maxP99Ms, 'p99 exposes severe tail breach');
});

// ============================================================================
// PART B: DUAL-PROOF OBSERVABILITY AUDITORS, BURN RATE & ASSETS (OBS-11..20)
// ============================================================================

test('OBS-11: Trace Integrity Auditor catches orphan spans, duplicate root spans & missing services', () => {
  const brokenSpans = [
    { traceId: 't1', spanId: 's1', parentSpanId: null, isRoot: true, service: 'api-gateway' },
    { traceId: 't1', spanId: 's2', parentSpanId: null, isRoot: true, service: 'order-service' },
    { traceId: 't1', spanId: 's3', parentSpanId: 'missing-parent', isRoot: false, service: 'inventory-service' }
  ];
  const audit = auditTraceIntegrity(brokenSpans, ALL_FOUR_SERVICES);
  assert.equal(audit.passed, false);
  const rules = new Set(audit.violations.map((v) => v.rule));
  assert.ok(rules.has('TRACE_INVALID_ROOT_COUNT'));
  assert.ok(rules.has('TRACE_ORPHAN_SPAN'));
  assert.ok(rules.has('TRACE_MISSING_SERVICE'));
});

test('OBS-12: Trace Integrity Auditor passes on a valid 4-service span tree', () => {
  const validSpans = [
    { traceId: 't1', spanId: 's1', parentSpanId: null, isRoot: true, service: 'api-gateway' },
    { traceId: 't1', spanId: 's2', parentSpanId: 's1', isRoot: false, service: 'order-service' },
    { traceId: 't1', spanId: 's3', parentSpanId: 's2', isRoot: false, service: 'inventory-service' },
    { traceId: 't1', spanId: 's4', parentSpanId: 's2', isRoot: false, service: 'wallet-abc-service' }
  ];
  const audit = auditTraceIntegrity(validSpans, ALL_FOUR_SERVICES);
  assert.deepEqual(audit.violations, []);
});

test('OBS-13: Structured Log Auditor catches missing schema fields and raw secrets', () => {
  const badLogs = [
    { level: 'INVALID', message: 'No trace or timestamp' },
    {
      timestamp: '2026-12-20T00:00:00Z',
      level: 'ERROR',
      service: 'order-service',
      trace_id: 'abc',
      message: 'Failed with Bearer eyJhbGciOiJIUzI1NiJ9.bad.sig',
      password: 'RawPassword123'
    }
  ];
  const audit = auditStructuredLogs(badLogs);
  assert.equal(audit.passed, false);
  const rules = new Set(audit.violations.map((v) => v.rule));
  assert.ok(rules.has('LOG_MISSING_TIMESTAMP'));
  assert.ok(rules.has('LOG_MISSING_TRACE_ID'));
  assert.ok(rules.has('LOG_INVALID_LEVEL'));
  assert.ok(rules.has('LOG_SECRET_JWT_LEAK'));
  assert.ok(rules.has('LOG_SECRET_PASSWORD_LEAK'));
});

test('OBS-14: Structured Log Auditor passes on compliant redacted JSON logs', () => {
  const goodLogs = [
    {
      timestamp: '2026-12-20T15:30:00.000Z',
      level: 'INFO',
      service: 'order-service',
      trace_id: '4bf92f3577b34da6a3ce929d0e0e4736',
      span_id: '00f067aa0ba902b7',
      authorization: 'Bearer <REDACTED>',
      password: '<REDACTED>',
      message: 'Checkout succeeded'
    }
  ];
  const audit = auditStructuredLogs(goodLogs);
  assert.deepEqual(audit.violations, []);
});

test('OBS-15: Metrics Auditor catches high-cardinality user_id/order_id labels and SLO breaches', () => {
  const badSnapshot = {
    errorRate: 0.025,
    p95Ms: 185,
    p99Ms: 310,
    seriesLabels: [{ service: 'order-service', route: '/checkout', user_id: 'u_12345', order_id: 'ORD-999' }]
  };
  const audit = auditMetricsCardinalityAndSlo(badSnapshot, SLO_POLICY);
  assert.equal(audit.passed, false);
  const rules = new Set(audit.violations.map((v) => v.rule));
  assert.ok(rules.has('METRIC_HIGH_CARDINALITY_LABEL'));
  assert.ok(rules.has('SLO_ERROR_RATE_BREACH'));
  assert.ok(rules.has('SLO_P95_LATENCY_BREACH'));
  assert.ok(rules.has('SLO_P99_LATENCY_BREACH'));
});

test('OBS-16: Real lab/slo-policy.json passes with bounded-cardinality healthy metrics snapshot', () => {
  const healthySnapshot = {
    errorRate: 0.0005,
    p95Ms: 42,
    p99Ms: 88,
    seriesLabels: [{ service: 'api-gateway', route: '/checkout', status_class: '2xx' }]
  };
  const audit = auditMetricsCardinalityAndSlo(healthySnapshot, SLO_POLICY);
  assert.deepEqual(audit.violations, []);
});

test('OBS-17: OTel Config Auditor catches samplingRate=0, disabled redaction & raw exporter key', () => {
  const badConfig = {
    samplingRate: 0,
    processors: { piiRedaction: { enabled: false, redactFields: [] } },
    exporter: { apiKey: 'raw-otel-secret-token' }
  };
  const audit = auditObservabilityConfig(badConfig);
  assert.equal(audit.passed, false);
  const rules = new Set(audit.violations.map((v) => v.rule));
  assert.ok(rules.has('OTEL_MISSING_SERVICE_NAME'));
  assert.ok(rules.has('OTEL_INVALID_SAMPLING_RATE'));
  assert.ok(rules.has('OTEL_MISSING_PII_REDACTION'));
  assert.ok(rules.has('OTEL_HARDCODED_EXPORTER_KEY'));
});

test('OBS-18: Real lab/otel-collector.example.json passes OTel Config Auditor 100%', () => {
  const audit = auditObservabilityConfig(OTEL_CONFIG);
  assert.deepEqual(audit.violations, []);
});

test('OBS-19: Error Budget Burn-Rate classifies Fast Burn (>=14.4x), Slow Burn (2-6x) & Healthy (<1x)', () => {
  const fastBurn = evaluateErrorBudgetBurnRate({ actualErrorRate: 0.02, availabilitySlo: 0.999 });
  assert.equal(fastBurn.burnRate, 20);
  assert.equal(fastBurn.action, 'PAGE_P0');

  const slowBurn = evaluateErrorBudgetBurnRate({ actualErrorRate: 0.003, availabilitySlo: 0.999 });
  assert.equal(slowBurn.burnRate, 3);
  assert.equal(slowBurn.action, 'TICKET_BUSINESS_HOURS');

  const healthy = evaluateErrorBudgetBurnRate({ actualErrorRate: 0.0002, availabilitySlo: 0.999 });
  assert.equal(healthy.burnRate, 0.2);
  assert.equal(healthy.action, 'HEALTHY');
});

test('OBS-20: Sanitized Triage Bundle scrubs all secrets and all 6 visual assets exist', async () => {
  const res = await fetch(`${urls.gateway}/checkout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.triage.secret',
      'idempotency-key': 'idem-obs-20'
    },
    body: JSON.stringify({ sku: 'SKU-001', qty: 1, amount: 250000, password: 'TriagePassword!1' })
  });
  assert.equal(res.status, 200);
  const traceId = res.headers.get('x-trace-id');
  const bundle = cluster.telemetry.exportSanitizedTriageBundle(traceId, cluster.getOracleState().walletLedger);

  assert.equal(bundle.traceId, traceId);
  assert.equal(bundle.spans.length, 4);
  assert.equal(bundle.ledgerEntries.length, 1);
  assert.deepEqual(auditStructuredLogs(bundle.logs).violations, []);

  const expectedAssets = [
    'assets/hero-observability-debugging-banner.jpg',
    'assets/map-01-observability-roadmap-and-three-pillars.svg',
    'assets/map-02-w3c-traceparent-waterfall-anatomy.svg',
    'assets/map-03-structured-logging-and-pii-redaction.svg',
    'assets/map-04-metrics-sli-slo-and-alert-hygiene.svg',
    'assets/map-05-root-cause-triage-and-coverage-matrix.svg'
  ];
  for (const rel of expectedAssets) {
    const full = path.join(repoRoot, rel);
    assert.ok(fs.existsSync(full), `Missing visual asset: ${rel}`);
    assert.ok(fs.statSync(full).size > 1000, `Visual asset unexpectedly tiny: ${rel}`);
  }
});
