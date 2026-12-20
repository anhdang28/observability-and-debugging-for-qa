# Chương 06: Casebook 20 Kịch bản Observability, ORR Checklist & Mẫu Bug Report Kèm Trace

> Chương cuối tổng hợp **20 kịch bản kiểm thử Observability (`OBS-01` .. `OBS-20`)** chạy thực tế trong CI, **Bảng kiểm Sẵn sàng Quan sát trước Go-Live (Observability Readiness Review — 12 tiêu chí)** và **Mẫu Bug Report kèm Trace/Log Evidence** giúp Dev tái hiện và sửa lỗi chỉ trong một vòng trao đổi.

---

## 1. Casebook 20 Kịch bản Kiểm thử Observability (`OBS-01` .. `OBS-20`)

| ID | Nhóm kiểm thử | Mức ưu tiên | Hành vi được chứng minh thực tế | Trạng thái |
| :-: | :--- | :-: | :--- | :---: |
| `OBS-01` | Live 4-Service Healthy Trace | **P0** | `POST /checkout` đi qua đủ 4 HTTP microservices với chung 1 `trace_id`, 0 orphan spans, 1 debit ledger | **Automated CI** |
| `OBS-02` | Client `traceparent` Inheritance | **P0** | Client gửi sẵn header `traceparent` hợp lệ → cả 4 dịch vụ kế thừa đúng `trace_id` gốc | **Automated CI** |
| `OBS-03` | Malformed `traceparent` Resilience | **P1** | Client gửi `traceparent` rác / toàn số 0 → Gateway không crash, tự sinh `trace_id` W3C mới + log `WARN` | **Automated CI** |
| `OBS-04` | Fault: `broken_trace_propagation` | **P0** | Tiêm lỗi quên forward `traceparent` tới `wallet-abc` → `auditTraceIntegrity` bắt chính xác `TRACE_MISSING_SERVICE` | **Automated CI** |
| `OBS-05` | Fault: `slow_inventory_n_plus_1` | **P0** | Tiêm lỗi N+1 trên `inventory-service` → Critical Path Analyzer chỉ đích danh `inventory-service` (> 70% tổng latency) | **Automated CI** |
| `OBS-06` | Fault: `wallet_timeout_after_commit` | **P0** | Lần 1 trả `504` có `X-Trace-Id`; lần 2 Retry cùng `Idempotency-Key` trả `200` → Ledger Oracle = **đúng 1 debit** | **Automated CI** |
| `OBS-07` | Fault: `pii_log_leak` (Negative) | **P0** | Chế độ leaky làm lộ JWT, số thẻ PAN & mật khẩu → `auditStructuredLogs` bắt đủ 3 vi phạm bảo mật | **Automated CI** |
| `OBS-08` | Hardened PII Redaction (Positive) | **P0** | Chế độ hardened che `<REDACTED>` cho toàn bộ JWT, PAN, password → `auditStructuredLogs` đạt 0 vi phạm | **Automated CI** |
| `OBS-09` | 5 Concurrent User Trace Isolation | **P0** | 5 request song song tạo ra 5 `trace_id` độc lập, mỗi trace đủ 4 dịch vụ, 0 rò rỉ ngữ cảnh chéo | **Automated CI** |
| `OBS-10` | RED Metrics Percentile Math Proof | **P1** | Phân phối 95% nhanh (10ms) + 5% chậm (250ms): `avg=22ms` trông đạt nhưng **`p99=250ms` vượt SLO `120ms`** | **Automated CI** |
| `OBS-11` | Dual-Proof: Trace Integrity (Fail) | **P1** | Bắt lỗi Orphan Span (`parentSpanId` không tồn tại), Multiple Root Spans & thiếu dịch vụ bắt buộc | **Automated CI** |
| `OBS-12` | Dual-Proof: Trace Integrity (Pass) | **P1** | Xác nhận cây span chuẩn của luồng checkout đạt 0 vi phạm | **Automated CI** |
| `OBS-13` | Dual-Proof: Structured Logs (Fail) | **P1** | Bắt lỗi log thiếu `timestamp`/`trace_id`/`service` và log chứa raw Bearer JWT / PAN / password | **Automated CI** |
| `OBS-14` | Dual-Proof: Structured Logs (Pass) | **P1** | Xác nhận bộ JSON log chuẩn hóa có `<REDACTED>` đạt 0 vi phạm | **Automated CI** |
| `OBS-15` | Dual-Proof: Cardinality & SLO (Fail) | **P1** | Bắt nhãn cấm `user_id`/`order_id`/`trace_id` trong metric và vi phạm ngưỡng `errorRate` / `p95Ms` | **Automated CI** |
| `OBS-16` | Dual-Proof: Cardinality & SLO (Pass) | **P1** | Kiểm định file cấu hình thật [lab/slo-policy.json](../lab/slo-policy.json) cùng snapshot khỏe mạnh đạt 0 vi phạm | **Automated CI** |
| `OBS-17` | Dual-Proof: OTel Config (Fail) | **P1** | Bắt lỗi `samplingRate = 0`, thiếu danh sách `redactFields`, và hardcode raw exporter API token | **Automated CI** |
| `OBS-18` | Dual-Proof: OTel Config (Pass) | **P1** | Kiểm định file thật [lab/otel-collector.example.json](../lab/otel-collector.example.json) đạt 0 vi phạm | **Automated CI** |
| `OBS-19` | Error Budget Burn-Rate Calculation | **P1** | Kiểm chứng toán học Burn Rate: `errorRate = 2%` trên SLO `99.9%` → `burnRate = 20x` kích hoạt **PAGE_P0 (`>= 14.4x`)** vs khỏe mạnh `0.2x` | **Automated CI** |
| `OBS-20` | Sanitized Triage Bundle & 6 Assets | **P1** | Xác minh xuất gói Triage JSON sạch 100% `<REDACTED>` (trace + logs + ledger) và tồn tại đủ 6 hình ảnh/SVG trong `assets/` | **Automated CI** |

---

## 2. Observability Readiness Review (ORR) — Checklist 12 Tiêu chí Trước Go-Live

Mọi dịch vụ mới trong hệ sinh thái `MiniShop ↔ Wallet ABC` cần đạt đủ **12 tiêu chí** sau trước khi duyệt Release Sign-Off:

| # | Nhóm | Tiêu chí kiểm duyệt trước Go-Live | Bằng chứng đạt chuẩn |
| :-: | :--- | :--- | :--- |
| **1** | **Tracing** | Hỗ trợ đầy đủ W3C `traceparent` trên mọi HTTP entrypoint & outgoing client | `OBS-01`, `OBS-02` PASS |
| **2** | **Tracing** | Xử lý an toàn khi nhận `traceparent` sai định dạng (không 500 crash) | `OBS-03` PASS |
| **3** | **Tracing** | Trả `X-Trace-Id` trong response header của **mọi mã trạng thái (2xx, 4xx, 5xx)** | Kiểm chứng trên `504` (`OBS-06`) |
| **4** | **Tracing** | Không tồn tại Orphan Span hoặc đứt mạch trace giữa các dịch vụ | `auditTraceIntegrity()` = 0 lỗi |
| **5** | **Logging** | 100% log xuất dạng Structured JSON (NDJSON) có `timestamp`, `level`, `service`, `trace_id`, `span_id` | `auditStructuredLogs()` = 0 lỗi |
| **6** | **Security** | Centralized Redaction che `<REDACTED>` cho JWT, password, API key, số thẻ 16 số, OTP | Dual-Proof `OBS-07` & `OBS-08` |
| **7** | **Logging** | Không dùng `ERROR` cho lỗi đầu vào khách hàng (`400`/`401`/`404`) | Review Log Level matrix |
| **8** | **Metrics** | Có đủ RED Metrics (`rate`, `errors`, `duration_ms` Histogram `p50/p95/p99`) | Dashboard Grafana + `OBS-10` |
| **9** | **Metrics** | Zero High-Cardinality Labels (`user_id`, `order_id`, `trace_id`, `email`) | `auditMetricsCardinalityAndSlo()` |
| **10** | **SLO** | Có tệp định nghĩa SLO rõ ràng (Availability, `p95`, Error Budget) | [lab/slo-policy.json](../lab/slo-policy.json) |
| **11** | **Alerting** | Cảnh báo P0 gắn với **Burn Rate** & đính kèm link Runbook xử lý | `OBS-19` + Runbook Ch.05 |
| **12** | **Sampling** | Môi trường Staging giữ `samplingRate = 1.0`; Production bật Tail Sampling giữ 100% trace lỗi/chậm | [lab/otel-collector.example.json](../lab/otel-collector.example.json) |

---

## 3. Mẫu Bug Report Kèm Trace & Log Evidence (Chuẩn QA Microservices)

````markdown
### [BUG][Checkout][P0] `inventory-service` gây chậm 132ms (77% tổng thời gian) do truy vấn N+1

- **Environment:** Staging (`api.minishop.test`) • Commit `order-service@a1b2c3d` / `inventory-service@9f8e7d6`
- **Correlation IDs:**
  - `X-Trace-Id`: `4bf92f3577b34da6a3ce929d0e0e4736`
  - `Idempotency-Key`: `idem-qa-2026-005`
  - `Order ID`: `ORD-1005`
- **Severity / SLO Impact:** High — `p95` nhảy lên `172 ms`, vượt ngưỡng SLO `≤ 120 ms` trong `slo-policy.json`.

#### Distributed Trace Waterfall Summary
| Service | Operation | Span Duration | Share of Total | Status |
| :--- | :--- | :---: | :---: | :---: |
| `api-gateway` | `POST /checkout` | `172 ms` | 100% | `200 OK` |
| `└ order-service` | `orchestrateCheckout` | `160 ms` | 93% | `200 OK` |
| `  └ inventory-service` | `POST /inventory/reserve` | **`132 ms`** | **77% (Critical Path)** | `200 OK` |
| `  └ wallet-abc-service` | `POST /wallet/debit` | `22 ms` | 13% | `200 OK` |

#### Sanitized Structured Log Excerpt (`jq 'select(.trace_id=="4bf92f35...")'`)
```json
{"timestamp":"2026-12-20T15:35:10.220Z","level":"WARN","service":"inventory-service","trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"a9c41f02e81b7301","message":"Detected N+1 stock lookup loop","duration_ms":132,"authorization":"Bearer <REDACTED>"}
```

#### Independent Data Oracle Verification
- `Wallet ABC Ledger`: `1 DEBIT` (250,000 VND) — Không có Double Charge; lỗi thuần túy về hiệu năng tại `inventory-service`.
````

---

## Tóm tắt & Lưu ý Thực chiến

1. **Một Bug Report kèm `X-Trace-Id` + Bảng Waterfall + JSON Log đã che `<REDACTED>` có giá trị gấp 10 lần một ảnh chụp màn hình lỗi chung chung.**
2. **Dùng ORR Checklist 12 tiêu chí trước mỗi đợt phát hành dịch vụ mới** để biến Observability thành năng lực có thể đo lường và kiểm thử tự động trong CI.

---

**Điều hướng:** [Trước: Chương 05 — Triage 5 Phút & 5 Sự cố Thực chiến](./05-root-cause-triage-runbook-and-incident-cases.md) · [Quay lại Trang chủ README](../README.md) · [Mở Lab Hướng dẫn](../lab/README.md)
