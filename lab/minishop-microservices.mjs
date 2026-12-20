/**
 * Runnable 4-Microservice HTTP Cluster (MiniShop <-> Wallet ABC) with 5 Fault Injection Modes
 * Runtime: Node.js 22+ built-in node:http & fetch (zero external dependencies)
 *
 * Services:
 *  1. api-gateway       - Entrypoint, W3C traceparent validation, returns X-Trace-Id on ALL responses
 *  2. order-service     - Orchestrates inventory reservation & Wallet ABC debit, handles idempotency
 *  3. inventory-service - Manages SKU stock (supports N+1 slowdown fault)
 *  4. wallet-abc-service- Independent Payment Ledger with idempotent debit (supports timeout-after-commit fault)
 */

import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import {
  TelemetryCollector,
  generateTraceId,
  generateSpanId,
  formatTraceparent,
  parseTraceparent
} from './telemetry-engine.mjs';

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function createMinishopCluster() {
  const telemetry = new TelemetryCollector();
  let faultMode = 'healthy';
  let timedOutKeys = new Set();

  let state = createInitialState();

  function createInitialState() {
    return {
      orderSeq: 1000,
      inventory: { 'SKU-001': 20 },
      orders: new Map(),
      ordersByIdempotencyKey: new Map(),
      walletLedger: [],
      walletByIdempotencyKey: new Map()
    };
  }

  function resetAll() {
    telemetry.reset();
    state = createInitialState();
    faultMode = 'healthy';
    timedOutKeys = new Set();
  }

  function setFaultMode(mode) {
    faultMode = mode;
  }

  // Track active service URLs once bound
  const urls = { gateway: '', order: '', inventory: '', wallet: '' };

  // --- Service 4: wallet-abc-service ---
  const walletServer = http.createServer(async (req, res) => {
    const startMs = performance.now();
    const parsed = parseTraceparent(req.headers['traceparent']);
    const traceId = parsed.valid ? parsed.traceId : generateTraceId();
    const parentSpanId = parsed.valid ? parsed.parentSpanId : null;
    const spanId = generateSpanId();

    try {
      const body = await readJson(req);
      const idempotencyKey = req.headers['idempotency-key'] || body.idempotencyKey;

      let txRecord;
      let replayed = false;
      if (idempotencyKey && state.walletByIdempotencyKey.has(idempotencyKey)) {
        txRecord = state.walletByIdempotencyKey.get(idempotencyKey);
        replayed = true;
      } else {
        txRecord = {
          txRef: `WABC-${state.walletLedger.length + 1001}`,
          orderId: body.orderId,
          amount: body.amount,
          type: 'DEBIT',
          idempotencyKey
        };
        state.walletLedger.push(txRecord);
        if (idempotencyKey) {
          state.walletByIdempotencyKey.set(idempotencyKey, txRecord);
        }
      }

      // Fault mode: wallet commits debit, then responds too slowly on first attempt -> caller times out 504
      if (faultMode === 'wallet_timeout_after_commit' && idempotencyKey && !timedOutKeys.has(idempotencyKey)) {
        timedOutKeys.add(idempotencyKey);
        await delay(120);
      } else {
        await delay(8);
      }

      const durationMs = Math.round(performance.now() - startMs);
      telemetry.recordSpan({
        traceId,
        spanId,
        parentSpanId,
        isRoot: !parsed.valid,
        service: 'wallet-abc-service',
        operation: 'POST /wallet/debit',
        durationMs,
        status: 'OK'
      });
      telemetry.recordLog({
        level: 'INFO',
        service: 'wallet-abc-service',
        trace_id: traceId,
        span_id: spanId,
        operation: 'POST /wallet/debit',
        duration_ms: durationMs,
        idempotency_key: idempotencyKey,
        order_id: body.orderId,
        message: replayed ? 'Wallet debit replayed idempotently' : 'Wallet debit committed'
      });
      return sendJson(res, 200, { txRef: txRecord.txRef, replayed }, { 'x-trace-id': traceId });
    } catch (err) {
      return sendJson(res, 500, { error: err.message }, { 'x-trace-id': traceId });
    }
  });

  // --- Service 3: inventory-service ---
  const inventoryServer = http.createServer(async (req, res) => {
    const startMs = performance.now();
    const parsed = parseTraceparent(req.headers['traceparent']);
    const traceId = parsed.valid ? parsed.traceId : generateTraceId();
    const parentSpanId = parsed.valid ? parsed.parentSpanId : null;
    const spanId = generateSpanId();

    const body = await readJson(req);
    const { sku, qty } = body;

    if (faultMode === 'slow_inventory_n_plus_1') {
      // Simulate N+1 sequential lookup bottleneck (~125ms)
      await delay(125);
    } else {
      await delay(6);
    }

    if ((state.inventory[sku] ?? 0) < qty) {
      const durationMs = Math.round(performance.now() - startMs);
      telemetry.recordSpan({
        traceId,
        spanId,
        parentSpanId,
        isRoot: false,
        service: 'inventory-service',
        operation: 'POST /inventory/reserve',
        durationMs,
        status: 'ERROR'
      });
      telemetry.recordLog({
        level: 'ERROR',
        service: 'inventory-service',
        trace_id: traceId,
        span_id: spanId,
        error_code: 'INVENTORY_OUT_OF_STOCK',
        duration_ms: durationMs,
        message: `Insufficient stock for ${sku}`
      });
      return sendJson(res, 409, { errorCode: 'INVENTORY_OUT_OF_STOCK' }, { 'x-trace-id': traceId });
    }

    state.inventory[sku] -= qty;
    const durationMs = Math.round(performance.now() - startMs);
    telemetry.recordSpan({
      traceId,
      spanId,
      parentSpanId,
      isRoot: false,
      service: 'inventory-service',
      operation: 'POST /inventory/reserve',
      durationMs,
      status: 'OK'
    });
    telemetry.recordLog({
      level: faultMode === 'slow_inventory_n_plus_1' ? 'WARN' : 'INFO',
      service: 'inventory-service',
      trace_id: traceId,
      span_id: spanId,
      operation: 'POST /inventory/reserve',
      duration_ms: durationMs,
      message:
        faultMode === 'slow_inventory_n_plus_1'
          ? 'Detected slow N+1 stock lookup loop'
          : `Reserved ${qty} unit(s) of ${sku}`
    });
    return sendJson(res, 200, { reserved: true, remaining: state.inventory[sku] }, { 'x-trace-id': traceId });
  });

  // --- Service 2: order-service ---
  const orderServer = http.createServer(async (req, res) => {
    const startMs = performance.now();
    const parsed = parseTraceparent(req.headers['traceparent']);
    const traceId = parsed.valid ? parsed.traceId : generateTraceId();
    const parentSpanId = parsed.valid ? parsed.parentSpanId : null;
    const spanId = generateSpanId();

    const body = await readJson(req);
    const idempotencyKey = req.headers['idempotency-key'] || `idem-${spanId}`;
    const outgoingTraceparent = formatTraceparent(traceId, spanId, '01');

    const shouldLeakPii = faultMode === 'pii_log_leak';
    telemetry.recordLog(
      {
        level: 'INFO',
        service: 'order-service',
        trace_id: traceId,
        span_id: spanId,
        operation: 'POST /orders/checkout',
        idempotency_key: idempotencyKey,
        authorization: req.headers['authorization'] || 'Bearer <REDACTED>',
        card_number: body.cardNumber || '<REDACTED>',
        password: body.password || '<REDACTED>',
        message: 'Starting checkout orchestration'
      },
      { redact: !shouldLeakPii }
    );

    // Check existing order for idempotent retry
    let order = state.ordersByIdempotencyKey.get(idempotencyKey);
    if (!order) {
      // Reserve stock via inventory-service
      const invRes = await fetch(`${urls.inventory}/inventory/reserve`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          traceparent: outgoingTraceparent
        },
        body: JSON.stringify({ sku: body.sku || 'SKU-001', qty: body.qty || 1 })
      });
      if (!invRes.ok) {
        const durationMs = Math.round(performance.now() - startMs);
        telemetry.recordSpan({
          traceId,
          spanId,
          parentSpanId,
          isRoot: false,
          service: 'order-service',
          operation: 'POST /orders/checkout',
          durationMs,
          status: 'ERROR'
        });
        return sendJson(res, 409, { errorCode: 'INVENTORY_OUT_OF_STOCK' }, { 'x-trace-id': traceId });
      }

      state.orderSeq += 1;
      order = {
        orderId: `ORD-${state.orderSeq}`,
        sku: body.sku || 'SKU-001',
        qty: body.qty || 1,
        amount: body.amount || 250000,
        status: 'PENDING',
        idempotencyKey
      };
      state.orders.set(order.orderId, order);
      state.ordersByIdempotencyKey.set(idempotencyKey, order);
    }

    // Call wallet-abc-service (faultMode 'broken_trace_propagation' intentionally omits traceparent!)
    const walletHeaders = {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey
    };
    if (faultMode !== 'broken_trace_propagation') {
      walletHeaders.traceparent = outgoingTraceparent;
    }

    const controller = new AbortController();
    const timeoutHandle =
      faultMode === 'wallet_timeout_after_commit' ? setTimeout(() => controller.abort(), 50) : null;

    try {
      const walletRes = await fetch(`${urls.wallet}/wallet/debit`, {
        method: 'POST',
        headers: walletHeaders,
        body: JSON.stringify({ orderId: order.orderId, amount: order.amount }),
        signal: controller.signal
      });
      if (timeoutHandle) clearTimeout(timeoutHandle);

      const walletData = await walletRes.json();
      order.status = 'PAID';
      order.txRef = walletData.txRef;

      const durationMs = Math.round(performance.now() - startMs);
      telemetry.recordSpan({
        traceId,
        spanId,
        parentSpanId,
        isRoot: false,
        service: 'order-service',
        operation: 'POST /orders/checkout',
        durationMs,
        status: 'OK'
      });
      telemetry.recordLog({
        level: 'INFO',
        service: 'order-service',
        trace_id: traceId,
        span_id: spanId,
        operation: 'POST /orders/checkout',
        duration_ms: durationMs,
        order_id: order.orderId,
        idempotency_key: idempotencyKey,
        message: 'Order checkout completed PAID'
      });
      return sendJson(
        res,
        200,
        { orderId: order.orderId, status: order.status, txRef: order.txRef, replayed: walletData.replayed },
        { 'x-trace-id': traceId }
      );
    } catch {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      const durationMs = Math.round(performance.now() - startMs);
      telemetry.recordSpan({
        traceId,
        spanId,
        parentSpanId,
        isRoot: false,
        service: 'order-service',
        operation: 'POST /orders/checkout',
        durationMs,
        status: 'ERROR'
      });
      telemetry.recordLog({
        level: 'ERROR',
        service: 'order-service',
        trace_id: traceId,
        span_id: spanId,
        operation: 'POST /orders/checkout',
        duration_ms: durationMs,
        order_id: order.orderId,
        idempotency_key: idempotencyKey,
        error_code: 'WALLET_GATEWAY_TIMEOUT',
        message: 'Timed out waiting for wallet-abc-service response'
      });
      return sendJson(
        res,
        504,
        { errorCode: 'WALLET_GATEWAY_TIMEOUT', orderId: order.orderId, traceId },
        { 'x-trace-id': traceId }
      );
    }
  });

  // --- Service 1: api-gateway ---
  const gatewayServer = http.createServer(async (req, res) => {
    const startMs = performance.now();
    const rawTraceHeader = req.headers['traceparent'];
    const parsed = parseTraceparent(rawTraceHeader);
    const traceId = parsed.valid ? parsed.traceId : generateTraceId();
    const spanId = generateSpanId();

    if (rawTraceHeader && !parsed.valid) {
      telemetry.recordLog({
        level: 'WARN',
        service: 'api-gateway',
        trace_id: traceId,
        span_id: spanId,
        operation: 'POST /checkout',
        message: 'Received malformed traceparent header; generated fresh W3C trace_id'
      });
    }

    const body = await readJson(req);
    const outgoingTraceparent = formatTraceparent(traceId, spanId, '01');

    const orderRes = await fetch(`${urls.order}/orders/checkout`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        traceparent: outgoingTraceparent,
        ...(req.headers['idempotency-key'] ? { 'idempotency-key': req.headers['idempotency-key'] } : {}),
        ...(req.headers['authorization'] ? { authorization: req.headers['authorization'] } : {})
      },
      body: JSON.stringify(body)
    });

    const data = await orderRes.json();
    const durationMs = Math.round(performance.now() - startMs);
    const isError = orderRes.status >= 500;
    const statusClass = `${Math.floor(orderRes.status / 100)}xx`;

    telemetry.recordSpan({
      traceId,
      spanId,
      parentSpanId: parsed.valid ? parsed.parentSpanId : null,
      isRoot: true,
      service: 'api-gateway',
      operation: 'POST /checkout',
      durationMs,
      status: isError ? 'ERROR' : 'OK'
    });
    telemetry.recordHttpMetric({
      service: 'api-gateway',
      route: '/checkout',
      statusClass,
      durationMs,
      isError
    });
    telemetry.recordLog({
      level: isError ? 'ERROR' : 'INFO',
      service: 'api-gateway',
      trace_id: traceId,
      span_id: spanId,
      operation: 'POST /checkout',
      http_status: orderRes.status,
      duration_ms: durationMs,
      message: isError ? 'Gateway returned upstream error' : 'Gateway checkout succeeded'
    });

    return sendJson(res, orderRes.status, data, {
      'x-trace-id': traceId,
      traceparent: outgoingTraceparent
    });
  });

  function listen(srv) {
    return new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`));
    });
  }

  function close(srv) {
    return new Promise((resolve) => srv.close(resolve));
  }

  return {
    telemetry,
    resetAll,
    setFaultMode,
    getOracleState() {
      return {
        inventory: { ...state.inventory },
        orders: Array.from(state.orders.values()),
        walletLedger: [...state.walletLedger]
      };
    },
    async start() {
      urls.wallet = await listen(walletServer);
      urls.inventory = await listen(inventoryServer);
      urls.order = await listen(orderServer);
      urls.gateway = await listen(gatewayServer);
      return { ...urls };
    },
    async stop() {
      await Promise.all([
        close(gatewayServer),
        close(orderServer),
        close(inventoryServer),
        close(walletServer)
      ]);
    }
  };
}
