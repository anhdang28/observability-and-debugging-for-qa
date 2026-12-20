# Chương 03: Structured JSON Logging, Schema Chuẩn & Chống Rò rỉ PII/Secret

> Một dòng log văn bản tự do như `"Payment error for Annie"` gần như **vô dụng khi hệ thống có 500 request/giây** — và sẽ trở thành **thảm họa an toàn thông tin** nếu Dev vô tình in nguyên `Authorization: Bearer ...` hay số thẻ thanh toán vào file log. Chương này thiết lập chuẩn **Structured JSON Logging 12 trường** và hàng rào tự động chặn rò rỉ PII/Secret cho **`MiniShop ↔ Wallet ABC`**.

![So sánh Raw Leaky Logs và Structured JSON Logging có Redaction](../assets/map-03-structured-logging-and-pii-redaction.svg)

---

## 1. Hợp đồng 12 Trường Chuẩn cho Structured JSON Logs

Mọi dòng log ghi ra `stdout` (định dạng **NDJSON / JSONL** — mỗi dòng là 1 JSON object hợp lệ) phải tuân theo schema thống nhất giữa cả 4 microservices:

| # | Tên trường JSON | Bắt buộc? | Ví dụ chuẩn | Vai trò khi QA Debug |
| :-: | :--- | :-: | :--- | :--- |
| **1** | `timestamp` | **Bắt buộc** | `"2026-12-20T15:30:01.142Z"` | Chuẩn ISO-8601 UTC (mili-giây) để sắp xếp đúng trình tự giữa các dịch vụ |
| **2** | `level` | **Bắt buộc** | `"INFO"` / `"WARN"` / `"ERROR"` | Phân loại mức độ nghiêm trọng, không ghi `ERROR` cho lỗi người dùng nhập sai form (`400`) |
| **3** | `service` | **Bắt buộc** | `"order-service"` | Biết ngay dòng log đến từ microservice nào |
| **4** | `trace_id` | **Bắt buộc** | `"4bf92f3577b34da6a3ce929d0e0e4736"` | Khóa chính nối log với Distributed Trace Waterfall |
| **5** | `span_id` | **Bắt buộc** | `"00f067aa0ba902b7"` | Khớp đúng từng bước gọi hàm cụ thể trong cây Trace |
| **6** | `message` | **Bắt buộc** | `"Wallet ABC debit timed out"` | Mô tả ngắn gọn, tĩnh (không ghép biến nhạy cảm vào chuỗi message) |
| **7** | `operation` | Khuyến nghị | `"POST /orders/checkout"` | Tên route/hành động chuẩn hóa (dùng template route, không gắn ID cụ thể) |
| **8** | `duration_ms` | Khuyến nghị | `148` | Thời gian xử lý (số nguyên/thực, không viết chuỗi `"148ms"` để truy vấn `> 100` được) |
| **9** | `http_status` | Khi có HTTP | `504` | Mã trạng thái phản hồi |
| **10** | `idempotency_key` | Luồng tiền | `"idem-ord-1001"` | Nối các lần Retry do rớt mạng với đúng 1 giao dịch tài chính (`OBS-06`) |
| **11** | `error_code` | Khi có lỗi | `"WALLET_GATEWAY_TIMEOUT"` | Mã lỗi máy đọc cố định giúp nhóm thống kê chính xác bằng `jq`/LogQL |
| **12** | `order_id` | Nghiệp vụ | `"ORD-1001"` | Định danh nghiệp vụ an toàn (không phải PII) để đối chiếu với Ledger Oracle |

---

## 2. Kỷ luật Chọn Log Level (Chống Nhiễu & Tốn Chi phí Lưu trữ)

| Log Level | Khi nào dùng? | Ví dụ ĐÚNG trên `MiniShop` | Ví dụ SAI (Anti-Pattern) |
| :--- | :--- | :--- | :--- |
| **`DEBUG`** | Chỉ bật tạm khi debug cục bộ/Staging | Chi tiết bước tính giảm giá voucher nội bộ | Bật `DEBUG` mặc định trên Production gây phình hóa đơn Loki gấp 10 lần |
| **`INFO`** | Mốc chuyển trạng thái nghiệp vụ quan trọng | Đơn `ORD-1001` chuyển `PENDING → PAID`, `duration_ms=42` | Log từng bước vào/ra hàm nhỏ trong vòng lặp 1.000 phần tử |
| **`WARN`** | Bất thường có thể tự phục hồi hoặc đầu vào hỏng | Client gửi `traceparent` sai định dạng → tự sinh `trace_id` mới (`OBS-03`); Retry lần 1 thành công | Ghi `WARN` khi kết nối database chết hoàn toàn |
| **`ERROR`** | Thao tác thất bại, ảnh hưởng trực tiếp người dùng | `WALLET_GATEWAY_TIMEOUT` trả `504` cho khách hàng (`OBS-06`) | Ghi `ERROR` khi người dùng nhập sai mật khẩu (`401`) làm nhiễu Alert |

---

## 3. Hàng rào Chống Rò rỉ PII & Secret (Dual-Proof `OBS-07` vs `OBS-08`)

Log tập trung thường được truy cập bởi nhiều kỹ sư QA, Dev, SRE và lưu trữ nhiều tuần. Do đó, **bất kỳ dữ liệu xác thực hoặc dữ liệu cá nhân nhạy cảm nào xuất hiện ở dạng thô trong log đều là lỗ hổng bảo mật mức Cao (High Security Finding)**.

### Danh sách Dữ liệu Bắt buộc Che `<REDACTED>`

| Nhóm dữ liệu nhạy cảm | Mẫu nhận diện (Pattern) | Bắt buộc chuyển thành |
| :--- | :--- | :--- |
| **JWT / Bearer Token** | `Authorization: Bearer eyJ...` | `Authorization: Bearer <REDACTED>` |
| **Mật khẩu / API Key / Secret** | Các key JSON chứa `password`, `secret`, `apiKey`, `token`, `cvv`, `otp` | `"<REDACTED>"` |
| **Số thẻ thanh toán (PAN — PCI-DSS)** | Chuỗi 16 chữ số thẻ (ví dụ `4111-1111-1111-4242` hoặc `4111111111114242`) | `"<REDACTED>"` (hoặc tối đa giữ 4 số cuối `****-4242` khi thật sự cần) |
| **Stacktrace & Đường dẫn cục bộ** | Đường dẫn máy cá nhân hoặc câu lệnh SQL chứa tham số thô | Chỉ giữ `error_code` + tên module chuẩn hóa ở phản hồi client; che đường dẫn nhạy cảm |

> [!WARNING]
> **Không dựa vào ý thức nhớ che log bằng tay của từng lập trình viên:** Hãy đặt cơ chế **Centralized Redaction Scrubber** ngay tại lớp Logger (`telemetry-engine.mjs`) và tại OpenTelemetry Collector Processor, đồng thời dùng bộ kiểm định **`auditStructuredLogs()` (`OBS-07` / `OBS-08`)** chạy tự động trong CI để bắt mọi trường hợp rò rỉ mới phát sinh!

---

## Tóm tắt & Lưu ý Thực chiến

1. **Mọi dòng log đều phải là JSON hợp lệ có `trace_id` và `span_id`:** Biến log thành cơ sở dữ liệu truy vấn được tức thì thay vì đống văn bản hỗn loạn.
2. **Phân biệt rành ròi `WARN` (client sai / tự phục hồi) và `ERROR` (lỗi hệ thống thật):** Giữ tín hiệu sạch cho cả dashboard lẫn cảnh báo.
3. **Kiểm thử Dual-Proof cho PII Redaction:** Luôn chạy bài kiểm thử với dữ liệu chứa JWT, số thẻ và mật khẩu giả lập để khẳng định 100% bị che thành `<REDACTED>` trong log đầu ra.

---

**Điều hướng:** [Trước: Chương 02 — Distributed Tracing & `traceparent`](./02-distributed-tracing-and-w3c-traceparent.md) · [Tiếp theo: Chương 04 — RED Metrics, Tail Latency, Cardinality & SLO](./04-metrics-sli-slo-and-alert-hygiene.md)
