# Chương 00: Bộ công cụ Debug Thực tế, Cheatsheet `curl` / `jq` / OTel & Top 10 Lỗi Observability

> Khi hệ thống phân tán **`MiniShop ↔ Wallet ABC`** báo `504 Gateway Timeout` hoặc giao dịch bị treo ở môi trường Staging, một QA Engineer thành thạo dòng lệnh có thể **chụp đúng `trace_id`, lọc toàn bộ JSON logs của 4 microservices, dựng bằng chứng sạch `<REDACTED>` và chỉ ra dịch vụ gốc gây lỗi trong vòng 3 phút**. Chương 00 là sổ tay CLI thực chiến dùng hằng ngày.

---

## 1. Kiến trúc Ngăn xếp Observability Thực tế (OpenTelemetry Stack)

```mermaid
flowchart LR
    subgraph Apps["4 Microservices MiniShop <-> Wallet ABC"]
        GW["api-gateway"]
        ORD["order-service"]
        INV["inventory-service"]
        WAL["wallet-abc-service"]
        GW --> ORD
        ORD --> INV
        ORD --> WAL
    end

    subgraph Collector["OpenTelemetry Collector"]
        OTEL["Receive OTLP -> Redact PII -> Batch -> Export"]
    end

    subgraph Backends["Backend Quan sat & Truy van"]
        TR["Traces: Jaeger / Tempo"]
        LG["Logs: Grafana Loki / OpenSearch"]
        MT["Metrics: Prometheus / Mimir"]
        UI["Grafana Unified Dashboard"]
        TR --> UI
        LG --> UI
        MT --> UI
    end

    Apps -->|"traceparent + JSON + RED"| Collector --> Backends
```

---

## 2. Cheatsheet Lệnh Thực chiến Cho QA Engineer (`curl`, `jq`, `docker`, LogQL, PromQL)

### 2.1. Gửi Request có chủ đích gắn `traceparent` & Đo thời gian từng pha mạng (`curl`)

```bash
# 1. Gửi request checkout kèm W3C traceparent tự tạo để dễ tìm ngay trên Jaeger/Loki
curl -i -X POST https://api.minishop.test/checkout \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <REDACTED>" \
  -H "Idempotency-Key: idem-qa-2026-001" \
  -H "traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" \
  -d '{"sku":"SKU-001","qty":1,"amount":250000}'

# 2. Đo chi tiết thời gian DNS / TCP / TLS / TTFB (phân biệt lỗi mạng vs backend chậm)
curl -o /dev/null -s -w \
  "dns=%{time_namelookup}s tcp=%{time_connect}s tls=%{time_appconnect}s ttfb=%{time_starttransfer}s total=%{time_total}s status=%{http_code}\n" \
  https://api.minishop.test/health
```

### 2.2. Lọc Structured JSON Logs siêu tốc bằng `jq` (Thay cho `grep` mù quáng)

| Mục tiêu điều tra | Lệnh `jq` thực chiến |
| :--- | :--- |
| **Theo dõi 1 giao dịch xuyên suốt 4 microservices** | `jq -c 'select(.trace_id=="4bf92f3577b34da6a3ce929d0e0e4736") \| {ts:.timestamp, svc:.service, op:.operation, ms:.duration_ms, err:.error_code}' logs.jsonl` |
| **Tìm tất cả lỗi `ERROR` hoặc chậm `> 100ms`** | `jq -c 'select(.level=="ERROR" or (.duration_ms // 0) > 100)' logs.jsonl` |
| **Đếm số lỗi nhóm theo `error_code` để thấy lỗi nổi bật** | `jq -s 'map(select(.error_code != null)) \| group_by(.error_code) \| map({code:.[0].error_code, count:length})' logs.jsonl` |
| **Kiểm tra nhanh rò rỉ JWT / số thẻ 16 số trong log** | `grep -nE "(Bearer eyJ\|[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{4})" logs.jsonl` |
| **Lọc log trực tiếp từ container Docker theo `trace_id`** | `docker compose logs --no-log-prefix order-service wallet-abc \| jq -R 'fromjson? \| select(.trace_id=="...")'` |

### 2.3. Cặp câu truy vấn LogQL (Grafana Loki) & PromQL (Prometheus) QA cần thuộc

```logql
# LogQL (Loki): Tìm toàn bộ log của 1 trace_id xuyên suốt namespace staging-minishop
{env="staging", app=~"api-gateway|order-service|inventory-service|wallet-abc"} | json | trace_id="4bf92f3577b34da6a3ce929d0e0e4736"

# LogQL: Đếm tốc độ lỗi WALLET_GATEWAY_TIMEOUT mỗi 5 phút
sum by (service) (rate({env="staging"} | json | error_code="WALLET_GATEWAY_TIMEOUT" [5m]))
```

```promql
# PromQL (Prometheus): Tính p95 latency của route /checkout trong 5 phút gần nhất
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_ms_bucket{route="/checkout"}[5m])))

# PromQL: Tính tỷ lệ lỗi 5xx của order-service
sum(rate(http_requests_total{service="order-service", status=~"5.."}[5m]))
  / sum(rate(http_requests_total{service="order-service"}[5m]))
```

### 2.4. Trích xuất Bằng chứng Mạng Sạch từ Chrome DevTools (HAR Hygiene)

> [!CAUTION]
> **Tuyệt đối không đính kèm file `.har` thô lên Jira / GitHub Issue!** Tệp `.har` mặc định chứa nguyên vẹn header `Authorization: Bearer ...`, `Cookie` phiên đăng nhập và mật khẩu form POST. Trước khi chia sẻ file `.har`, luôn bật tùy chọn **Export HAR (sanitized)** trên Chrome DevTools hoặc lọc xóa trường `Authorization`/`Cookie`/`password` thành `<REDACTED>`.

---

## 3. Top 10 Lỗi Observability Hay Gặp Ngoài Thực tế & Cách Phát hiện Sớm

| # | Lỗi Observability kinh điển | Hậu quả khi gặp sự cố thật | Cách QA bắt sớm (Shift-Left) |
| :-: | :--- | :--- | :--- |
| **1** | **Broken Trace Propagation (`OBS-04`)** | `order-service` gọi `wallet-abc` bằng HTTP client mới mà quên gắn `traceparent` → Đứt đôi vết, không biết đơn nào gây trừ ví | Chạy `auditTraceIntegrity()` trong CI khẳng định 100% spans của 4 dịch vụ dùng chung 1 `trace_id` |
| **2** | **Rò rỉ PII / JWT trong Error Log (`OBS-07`)** | Dev `console.error(req.headers, req.body)` khi catch lỗi → Lộ token và số thẻ ra Loki/ELK | Chạy `auditStructuredLogs()` quét mẫu JWT, 16-digit PAN, password trên log test fail |
| **3** | **High-Cardinality Label Explosion (`OBS-15`)** | Gắn `user_id` hoặc `order_id` làm label Prometheus → Tạo hàng triệu time-series, đánh sập RAM hệ thống giám sát | Chặn cứng danh sách nhãn cấm (`user_id`, `order_id`, `trace_id`, `email`) trong `auditMetricsCardinalityAndSlo()` |
| **4** | **Chỉ đo Average Latency (`OBS-10`)** | 95% user nhanh 10ms, 5% user bị treo 250ms; `avg = 22ms` trông rất đẹp nên bỏ lọt bug suy giảm hiệu năng đuôi | Bắt buộc tính và đặt cổng kiểm duyệt trên **Histogram `p95` và `p99`** |
| **5** | **Log không có `trace_id` / không phải JSON (`OBS-13`)** | Khi 50 user gọi cùng lúc (`OBS-09`), không thể phân biệt dòng log lỗi thuộc về đơn hàng nào | Kiểm định schema JSON bắt buộc có `timestamp`, `level`, `service`, `trace_id`, `message` |
| **6** | **Response lỗi không trả `X-Trace-Id`** | QA hoặc CSKH chụp màn hình báo lỗi "Đã có lỗi xảy ra" nhưng không có mã định danh để tra ngược log | Bắt buộc API Gateway trả header `X-Trace-Id` trên **mọi phản hồi cả `2xx`, `4xx` lẫn `5xx`** |
| **7** | **Head Sampling đặt về `0` hoặc quá thấp ở Staging** | Khi QA tái hiện bug khó trên Staging thì trace lại không được lưu lại | Kiểm định cấu hình OTel (`0 < samplingRate <= 1`; Staging luôn giữ `1.0` = 100%) |
| **8** | **Nuốt Exception (Swallowed Errors)** | `catch (err) { return null; }` → Span hiện `status=OK`, Metrics 0 lỗi nhưng nghiệp vụ thất bại im lặng | Kết hợp kiểm thử **Negative Control** + đối chiếu **Independent Backend/Ledger Oracle** |
| **9** | **Clock Skew giữa các node dịch vụ** | Span con có thời gian bắt đầu sớm hơn Span cha trên Waterfall làm sai lệch phân tích Critical Path | Đồng bộ NTP trên toàn bộ node và dùng `monotonic clock` (`performance.now()`) đo `duration_ms` |
| **10** | **Alert Fatigue (Báo động giả lúc 3h sáng)** | Đặt cảnh báo theo CPU > 80% trong 1 phút → Mỗi đêm nổ 40 tin nhắn, cả team tắt thông báo bỏ qua sự cố thật | Chuyển sang **Multi-Window Error Budget Burn Rate Alerting** gắn với triệu chứng người dùng (`OBS-19`) |

---

## Tóm tắt & Lưu ý Thực chiến

1. **Làm chủ `curl` + `jq` giúp QA tự lập 100% khi debug:** Chỉ cần 1 mã `trace_id` là kéo ra toàn bộ hành trình qua 4 microservices trong vài giây.
2. **Bảo vệ dữ liệu người dùng ngay trong bằng chứng debug:** Luôn che `<REDACTED>` trong log, XML và file HAR trước khi đính kèm ticket.
3. **Biến 10 lỗi trên thành Quality Gate tự động trong CI** thay vì chờ lên Production mới phát hiện trace bị đứt hay log lộ token.

---

**Điều hướng:** [Trang chủ README](../README.md) · [Tiếp theo: Chương 01 — 3 Trụ cột Observability & Tư duy QA](./01-three-pillars-and-qa-observability-mindset.md)
