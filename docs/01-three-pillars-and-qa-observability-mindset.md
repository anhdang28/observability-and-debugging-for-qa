# Chương 01: 3 Trụ cột Observability & Tư duy Shift-Left Observability cho QA

> Trong hệ thống monolithic cũ, QA chỉ cần mở 1 file log duy nhất là thấy ngay stacktrace. Trong hệ thống microservices hiện đại như **`MiniShop ↔ Wallet ABC`**, một cú bấm **"Thanh toán"** đi qua 4 dịch vụ, 2 cơ sở dữ liệu và 1 webhook bất đồng bộ. Chương này giải thích ranh giới giữa **Monitoring** và **Observability**, cách nối 3 trụ cột tín hiệu và cách QA kiểm thử tính quan sát ngay từ giai đoạn thiết kế.

![Bản đồ Lộ trình 7 Chương & 3 Trụ cột Observability](../assets/map-01-observability-roadmap-and-three-pillars.svg)

---

## 1. Monitoring vs Observability: Sự khác biệt Cốt lõi

Nhiều đội ngũ lắp đặt sẵn dashboard CPU/RAM rồi nghĩ mình đã có Observability. Thực tế, **Monitoring** và **Observability** trả lời 2 câu hỏi hoàn toàn khác nhau:

| Khía cạnh | **Monitoring (Giám sát truyền thống)** | **Observability (Khả năng quan sát)** |
| :--- | :--- | :--- |
| **Câu hỏi cốt lõi** | *"Hệ thống có đang khỏe không?"* (**Known Unknowns**) | *"TẠI SAO đơn hàng `ORD-1042` bị treo 504 ở khách hàng dùng `Wallet ABC` trong khi 99% đơn khác vẫn xanh?"* (**Unknown Unknowns**) |
| **Cách tiếp cận** | Thu thập các chỉ số định sẵn (CPU, RAM, HTTP 5xx tổng) và báo đỏ khi vượt ngưỡng | Cho phép đặt câu hỏi mới bất kỳ trên dữ liệu giàu ngữ cảnh (`trace_id`, `idempotency_key`, `span waterfall`, `structured JSON logs`) mà không cần deploy lại code để gắn thêm `console.log` |
| **Tốc độ tìm Root Cause** | Chỉ báo có cháy, Dev & QA phải đoán mò và đọc từng server log | Chỉ đích danh dịch vụ, hàm và dòng truy vấn gây nghẽn trong **< 5 phút** |
| **Giá trị với QA** | Phát hiện môi trường Staging chết | Viết Bug Report kèm bằng chứng không thể chối cãi + kiểm chứng hành vi ẩn bên dưới bề mặt `200 OK` |

---

## 2. 3 Trụ cột (Logs · Metrics · Traces) & Sức mạnh của Signal Correlation

Mỗi trụ cột đứng riêng lẻ đều có điểm mù; sức mạnh thực sự chỉ xuất hiện khi cả 3 được **nối khớp bằng cùng 1 mã tương quan (`trace_id` / `service` / `timestamp`)**:

```mermaid
flowchart LR
    M["METRICS (WHAT?)\nPhat hien: Ty le 504 tang 3% &\np99 Checkout nhay len 250ms"]
    T["TRACES (WHERE?)\nKhoanh vung: Waterfall chi ra\ninventory-service chiem 77% latency"]
    L["LOGS (WHY?)\nKet luan: JSON Log tai span_id do\nbao loi N+1 query hoac WALLET_TIMEOUT"]
    O["ORACLE (IMPACT?)\nXac minh: Wallet ABC Ledger\nchi tru tien 1 lan, khong Double Charge"]

    M -->|"Exemplar / Time Window"| T
    T -->|"trace_id + span_id"| L
    L -->|"idempotency_key + order_id"| O
```

| Trụ cột | Bản chất dữ liệu | Ưu điểm lớn nhất | Điểm mù nếu dùng đơn lẻ |
| :--- | :--- | :--- | :--- |
| **Metrics** | Số liệu tổng hợp theo chuỗi thời gian (Counter, Gauge, Histogram) | Rẻ, lưu dài hạn, vẽ biểu đồ xu hướng và kích hoạt Alert nhanh | Không biết chi tiết từng request cá biệt bị lỗi do đâu |
| **Traces** | Cây các khoảng thực thi (`Span`) xuyên suốt nhiều dịch vụ | Thấy ngay cấu trúc gọi tuần tự/song song, **Critical Path** và dịch vụ làm đứt luồng | Không thể lưu toàn bộ payload chi tiết hay mọi trạng thái biến nội bộ |
| **Logs** | Sự kiện rời rạc có cấu trúc JSON tại 1 điểm trong code | Giàu chi tiết nghiệp vụ (`error_code`, `idempotency_key`, nguyên nhân cụ thể) | Chi phí lưu trữ cao và rất khó lần chuỗi qua nhiều microservice nếu thiếu `trace_id` |

---

## 3. Vai trò của QA Engineer trong Shift-Left Observability

QA không đợi đến khi hệ thống gặp sự cố Production mới đi xin quyền xem Grafana. Trong quy trình **Shift-Left**, QA đưa **Observability Acceptance Criteria (O11y AC)** ngay vào giai đoạn Refinement / RFC Review:

> [!IMPORTANT]
> **5 Yêu cầu Observability QA nên kiểm tra trên mọi tính năng mới (ví dụ luồng Thanh toán `MiniShop ↔ Wallet ABC`):**
> 1. **Correlation Contract:** API Gateway bắt buộc chấp nhận W3C `traceparent` đầu vào (nếu hợp lệ), truyền xuyên suốt toàn bộ dịch vụ hạ nguồn và trả lại `X-Trace-Id` trong response header kể cả khi trả `4xx/5xx`.
> 2. **Log Schema & Redaction:** Mọi sự kiện tạo đơn/trừ tiền/lỗi đều ghi log JSON có `trace_id`, `span_id`, `service`, `error_code` và đã che `<REDACTED>` cho mọi token, mật khẩu, số thẻ.
> 3. **Bounded Metrics:** Phát sinh đủ RED metrics (`rate`, `errors`, `duration_ms` dạng Histogram) chỉ dùng nhãn hữu hạn (`service`, `route`, `status_class`), tuyệt đối cấm nhãn `user_id`/`order_id`.
> 4. **Actionable Error Codes:** Không trả mã lỗi chung chung `"INTERNAL_ERROR"` cho mọi tình huống; phân tách rõ `INVENTORY_OUT_OF_STOCK`, `WALLET_GATEWAY_TIMEOUT`, `IDEMPOTENCY_CONFLICT`.
> 5. **Verifiable in CI:** Có bài kiểm thử tự động chứng minh cả chiều dương (telemetry đủ & sạch) lẫn chiều âm (phát hiện đứt trace hoặc rò rỉ PII).

---

## Tóm tắt & Lưu ý Thực chiến

1. **Observability là siêu năng lực của QA hiện đại:** Giúp QA nâng cấp từ người *"chụp ảnh màn hình báo lỗi UI"* thành kỹ sư *"truy vết tận gốc dịch vụ sai và chứng minh tác động dữ liệu"*.
2. **Không dùng 3 trụ cột rời rạc:** Luôn đi theo chuỗi **Metrics (What) → Traces (Where) → Structured Logs (Why) → Data Oracle (Impact)**.
3. **Kiểm thử Observability như một yêu cầu phi chức năng bắt buộc (NFR):** Đưa vào Definition of Done trước khi Go-Live.

---

**Điều hướng:** [Trước: Chương 00 — CLI Cheatsheet & Top 10 Lỗi](./00-local-debugging-and-cli-triage-cheatsheet.md) · [Tiếp theo: Chương 02 — Distributed Tracing & W3C `traceparent`](./02-distributed-tracing-and-w3c-traceparent.md)
