/**
 * 4 Dual-Proof Observability Quality Gate Auditors + Error Budget Burn-Rate Calculator
 * Runtime: Node.js 22+ built-in standard library (zero external dependencies)
 */

const VALID_LOG_LEVELS = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']);
const RAW_JWT_REGEX = /Bearer\s+eyJ[A-Za-z0-9._-]+/;
const RAW_CARD_PAN_REGEX = /\b(?:\d{4}-){3}\d{4}\b|\b4\d{15}\b/;
const RAW_PASSWORD_FIELD_REGEX = /"(?:password|passwd|secret)"\s*:\s*"(?!<REDACTED>)[^"]+"/i;

/**
 * 1. Audits distributed trace integrity: single traceId, single root, zero orphans, all expected services.
 */
export function auditTraceIntegrity(spans, expectedServices = []) {
  const violations = [];
  if (!Array.isArray(spans) || spans.length === 0) {
    return {
      passed: false,
      violations: [{ rule: 'TRACE_EMPTY', message: 'No spans captured for trace.' }]
    };
  }

  const traceIds = new Set(spans.map((s) => s.traceId));
  if (traceIds.size > 1) {
    violations.push({
      rule: 'TRACE_MULTIPLE_IDS',
      message: `Expected 1 unified traceId, found ${traceIds.size}.`
    });
  }

  const rootSpans = spans.filter((s) => s.isRoot);
  if (rootSpans.length !== 1) {
    violations.push({
      rule: 'TRACE_INVALID_ROOT_COUNT',
      message: `Expected exactly 1 root span, found ${rootSpans.length}.`
    });
  }

  const spanIds = new Set(spans.map((s) => s.spanId));
  for (const span of spans) {
    if (!span.isRoot && (!span.parentSpanId || !spanIds.has(span.parentSpanId))) {
      violations.push({
        rule: 'TRACE_ORPHAN_SPAN',
        message: `Span ${span.spanId} (${span.service}) references missing parentSpanId "${span.parentSpanId}".`
      });
    }
  }

  const presentServices = new Set(spans.map((s) => s.service));
  for (const svc of expectedServices) {
    if (!presentServices.has(svc)) {
      violations.push({
        rule: 'TRACE_MISSING_SERVICE',
        message: `Expected service "${svc}" missing from trace (possible broken traceparent propagation).`
      });
    }
  }

  return { passed: violations.length === 0, violations };
}

/**
 * 2. Audits structured JSON logs for schema completeness and zero PII/Secret leakage.
 */
export function auditStructuredLogs(logRecords) {
  const violations = [];
  if (!Array.isArray(logRecords) || logRecords.length === 0) {
    return {
      passed: false,
      violations: [{ rule: 'LOG_EMPTY', message: 'No structured logs captured.' }]
    };
  }

  for (let idx = 0; idx < logRecords.length; idx++) {
    const rec = logRecords[idx];
    if (!rec || typeof rec !== 'object') {
      violations.push({ rule: 'LOG_NOT_JSON_OBJECT', message: `Log #${idx} is not a structured JSON object.` });
      continue;
    }

    for (const field of ['timestamp', 'level', 'service', 'trace_id', 'message']) {
      if (!rec[field]) {
        violations.push({
          rule: `LOG_MISSING_${field.toUpperCase()}`,
          message: `Log #${idx} is missing required field "${field}".`
        });
      }
    }

    if (rec.level && !VALID_LOG_LEVELS.has(rec.level)) {
      violations.push({
        rule: 'LOG_INVALID_LEVEL',
        message: `Log #${idx} has invalid level "${rec.level}".`
      });
    }

    const serialized = JSON.stringify(rec);
    if (RAW_JWT_REGEX.test(serialized)) {
      violations.push({
        rule: 'LOG_SECRET_JWT_LEAK',
        message: `Log #${idx} leaked raw Bearer JWT token.`
      });
    }
    if (RAW_CARD_PAN_REGEX.test(serialized)) {
      violations.push({
        rule: 'LOG_PII_CARD_PAN_LEAK',
        message: `Log #${idx} leaked raw 16-digit payment card PAN.`
      });
    }
    if (RAW_PASSWORD_FIELD_REGEX.test(serialized)) {
      violations.push({
        rule: 'LOG_SECRET_PASSWORD_LEAK',
        message: `Log #${idx} leaked unredacted password/secret field.`
      });
    }
  }

  return { passed: violations.length === 0, violations };
}

/**
 * 3. Audits metrics snapshot against cardinality limits & SLO thresholds.
 */
export function auditMetricsCardinalityAndSlo(metricsSnapshot, sloPolicy) {
  const violations = [];
  const forbidden = new Set(sloPolicy.forbiddenMetricLabels || []);

  for (const labelSet of metricsSnapshot.seriesLabels || []) {
    for (const key of Object.keys(labelSet)) {
      if (forbidden.has(key)) {
        violations.push({
          rule: 'METRIC_HIGH_CARDINALITY_LABEL',
          message: `Metric label "${key}" is unbounded/high-cardinality and must be moved to Logs/Traces.`
        });
      }
    }
  }

  if (metricsSnapshot.errorRate > sloPolicy.maxErrorRate) {
    violations.push({
      rule: 'SLO_ERROR_RATE_BREACH',
      message: `Error rate ${metricsSnapshot.errorRate} exceeds SLO limit ${sloPolicy.maxErrorRate}.`
    });
  }

  if (metricsSnapshot.p95Ms > sloPolicy.maxP95Ms) {
    violations.push({
      rule: 'SLO_P95_LATENCY_BREACH',
      message: `p95 latency ${metricsSnapshot.p95Ms}ms exceeds SLO limit ${sloPolicy.maxP95Ms}ms.`
    });
  }

  if (sloPolicy.maxP99Ms && metricsSnapshot.p99Ms > sloPolicy.maxP99Ms) {
    violations.push({
      rule: 'SLO_P99_LATENCY_BREACH',
      message: `p99 latency ${metricsSnapshot.p99Ms}ms exceeds SLO limit ${sloPolicy.maxP99Ms}ms.`
    });
  }

  return { passed: violations.length === 0, violations };
}

/**
 * 4. Audits OpenTelemetry Collector / Service configuration.
 */
export function auditObservabilityConfig(otelConfig) {
  const violations = [];

  if (!otelConfig?.serviceName) {
    violations.push({ rule: 'OTEL_MISSING_SERVICE_NAME', message: 'Missing serviceName in OTel config.' });
  }

  const rate = otelConfig?.samplingRate;
  if (typeof rate !== 'number' || rate <= 0 || rate > 1) {
    violations.push({
      rule: 'OTEL_INVALID_SAMPLING_RATE',
      message: `samplingRate must be in (0, 1] (got ${rate}).`
    });
  }

  const redactFields = otelConfig?.processors?.piiRedaction?.redactFields || [];
  const enabled = Boolean(otelConfig?.processors?.piiRedaction?.enabled);
  if (!enabled || !redactFields.includes('authorization') || !redactFields.includes('password')) {
    violations.push({
      rule: 'OTEL_MISSING_PII_REDACTION',
      message: 'OTel collector must enable piiRedaction covering at least authorization and password.'
    });
  }

  const apiKey = otelConfig?.exporter?.apiKey;
  if (typeof apiKey === 'string' && !apiKey.startsWith('${')) {
    violations.push({
      rule: 'OTEL_HARDCODED_EXPORTER_KEY',
      message: 'Exporter apiKey must use an environment placeholder like "${OTEL_EXPORTER_API_KEY}".'
    });
  }

  return { passed: violations.length === 0, violations };
}

/**
 * Computes Error Budget Burn Rate and classifies alert severity (Multi-Window SRE standard).
 */
export function evaluateErrorBudgetBurnRate({ actualErrorRate, availabilitySlo, fastBurnThreshold = 14.4, slowBurnThreshold = 2.0 }) {
  const errorBudget = Number((1 - availabilitySlo).toFixed(6));
  const burnRate = errorBudget === 0 ? Infinity : Number((actualErrorRate / errorBudget).toFixed(2));
  let action = 'HEALTHY';
  if (burnRate >= fastBurnThreshold) {
    action = 'PAGE_P0';
  } else if (burnRate >= slowBurnThreshold) {
    action = 'TICKET_BUSINESS_HOURS';
  }
  return { errorBudget, burnRate, action };
}
