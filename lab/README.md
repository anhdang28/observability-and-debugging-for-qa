# Runnable 4-Microservice Fault-Injection & Observability Lab

> Bộ lab thực hành chạy **4 HTTP Microservices thật (`api-gateway`, `order-service`, `inventory-service`, `wallet-abc-service`)** bằng **Node.js 22+ built-in standard library (zero external dependencies)** kèm **In-Memory OpenTelemetry Collector**, **5 chế độ Fault Injection**, **4 Dual-Proof Auditors** và **20 Automated Tests (`OBS-01`..`OBS-20`)**.

---

## Kiến trúc Lab

```mermaid
flowchart LR
    TEST["lab/tests/observability.test.mjs\n(20 Tests: OBS-01..OBS-20)"]
    GW["api-gateway\n(node:http)"]
    ORD["order-service\n(node:http)"]
    INV["inventory-service\n(node:http)"]
    WAL["wallet-abc-service\n(node:http + Ledger)"]
    COL["telemetry-engine.mjs\n(Spans + Logs + RED Metrics)"]
    AUD["observability-auditor.mjs\n(4 Dual-Proof Auditors)"]

    TEST --> GW --> ORD
    ORD --> INV
    ORD --> WAL
    GW -.-> COL
    ORD -.-> COL
    INV -.-> COL
    WAL -.-> COL
    COL --> AUD --> TEST
```

---

## 5 Chế độ Fault Injection Điều khiển được

| Chế độ (`faultMode`) | Mô phỏng sự cố thực tế | Bài test chứng minh |
| :--- | :--- | :---: |
| `healthy` | Luồng chuẩn 4 dịch vụ, truyền đủ `traceparent`, redaction sạch `<REDACTED>` | `OBS-01`, `OBS-02`, `OBS-08`, `OBS-09` |
| `broken_trace_propagation` | `order-service` quên truyền `traceparent` sang `wallet-abc-service` → đứt chuỗi trace | `OBS-04` |
| `slow_inventory_n_plus_1` | `inventory-service` chậm ~125ms (N+1) → Critical Path Analyzer chỉ đích danh thủ phạm | `OBS-05` |
| `wallet_timeout_after_commit` | Ví commit thành công nhưng phản hồi chậm gây `504`; Retry cùng `Idempotency-Key` không Double Charge | `OBS-06` |
| `pii_log_leak` | Tắt scrubber tại `order-service` → lộ JWT, Card PAN & Password để chứng minh Negative Gate bắt chính xác | `OBS-07` |

---

## Cách chạy

```bash
# Chạy riêng 20 bài kiểm thử trong lab
npm run test:lab

# Chạy trọn bộ Validator + 20 bài kiểm thử (giống GitHub Actions CI)
npm test
```

---

**Điều hướng:** [Quay lại Trang chủ README](../README.md) · [Xem Chương 06 — Casebook & ORR Checklist](../docs/06-observability-casebook-checklist-and-bug-template.md)
