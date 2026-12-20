# Chương 05: Quy trình Root-Cause Triage 5 Phút & 5 Sự cố Microservices Thực chiến

> Khi nhận báo cáo lỗi *"Thanh toán MiniShop bị treo hoặc báo lỗi không rõ nguyên nhân"*, sự khác biệt giữa QA mới vào nghề và một QA Engineer dày dạn nằm ở **tốc độ khoanh vùng chính xác nguyên nhân gốc có bằng chứng**. Chương này chuẩn hóa quy trình **Triage 5 bước** và mổ xẻ **5 sự cố thực chiến** đang chạy trực tiếp trong `lab/`.

![Quy trình Root-Cause Triage 5 Phút & Ma trận 20 Kịch bản Kiểm thử](../assets/map-05-root-cause-triage-and-coverage-matrix.svg)

---

## 1. Quy trình Root-Cause Triage 5 Phút cho QA Engineer

```mermaid
flowchart LR
    S1["Buoc 1 (0:00 - 0:30)\nLay X-Trace-Id & Idempotency-Key\ntu HTTP Response / UI Error"]
    S2["Buoc 2 (0:30 - 1:30)\nMo Distributed Trace Waterfall\nTim service cham / loi / dut mach"]
    S3["Buoc 3 (1:30 - 3:00)\nLoc Structured JSON Logs\ntheo trace_id + span_id"]
    S4["Buoc 4 (3:00 - 4:00)\nSoi Metrics RED & Wallet Oracle\nXac dinh pham vi & tac dong tien"]
    S5["Buoc 5 (4:00 - 5:00)\nDong goi Triage Bundle <REDACTED>\nmo Bug Report kem bang chung"]

    S1 --> S2 --> S3 --> S4 --> S5
```

### Câu hỏi kiểm tra tại từng bước

- **Bước 1 — Lấy dấu vết:** Phản hồi HTTP trả về `X-Trace-Id` là gì? Người dùng có bấm Retry không (nếu có, các lần thử có giữ cùng `Idempotency-Key` không)?
- **Bước 2 — Xem cây Waterfall:** Đủ cả 4 dịch vụ (`api-gateway → order-service → inventory-service → wallet-abc-service`) không? Thanh span nào chiếm tỷ trọng thời gian lớn nhất? Có span nào trả `status=ERROR` không?
- **Bước 3 — Đọc JSON Logs:** Lọc theo `trace_id` để đọc chính xác `error_code`, `duration_ms` và thông điệp lỗi tại đúng `span_id` vừa khoanh vùng.
- **Bước 4 — Đánh giá tác động dữ liệu (Oracle Check):** Truy vấn số dư / sổ cái `Wallet ABC Ledger` và tồn kho `SKU-001`. Lỗi `504` vừa rồi đã trừ tiền hay chưa? Có đang xảy ra diện rộng trên RED Metrics không?
- **Bước 5 — Xuất Bằng chứng Sạch:** Chạy scrubber đảm bảo 0 JWT/số thẻ/mật khẩu lọt vào file đính kèm trước khi tạo Jira/GitHub Issue.

---

## 2. Phân tích Sâu 5 Sự cố Microservices Thực chiến (Chạy Thật trong `lab/`)

Tất cả 5 sự cố dưới đây đều có chế độ tiêm lỗi (`faultMode`) chạy thật qua HTTP trong [lab/minishop-microservices.mjs](../lab/minishop-microservices.mjs) và được kiểm chứng tự động trong `lab/tests/observability.test.mjs`:

### Sự cố #1: Đứt Mạch `traceparent` (`broken_trace_propagation` — `OBS-04`)
- **Triệu chứng:** Khách hàng báo bị trừ tiền ở `Wallet ABC` nhưng khi tra `trace_id` của đơn hàng trên Jaeger thì **hoàn toàn không thấy span nào của `wallet-abc-service`**.
- **Nguyên nhân gốc:** Lập trình viên viết client gọi `wallet-abc-service` bên trong `order-service` quên đính kèm header `traceparent` vào request mới, khiến `wallet-abc-service` tự sinh một `trace_id` thứ hai hoàn toàn tách biệt!
- **Cách phát hiện tự động:** `auditTraceIntegrity(traceSpans, ['api-gateway', 'order-service', 'inventory-service', 'wallet-abc-service'])` báo ngay `TRACE_MISSING_SERVICE`.

### Sự cố #2: Cổ chai N+1 Ẩn ở Kho hàng (`slow_inventory_n_plus_1` — `OBS-05`)
- **Triệu chứng:** API `POST /checkout` vẫn trả `200 OK` nhưng thời gian phản hồi nhảy vọt lên > 150 ms; team thanh toán bị đổ oan là ví `Wallet ABC` chậm.
- **Bằng chứng Waterfall:** Hàm `analyzeCriticalPath()` phân tích từng span trong cùng `trace_id` và chỉ rõ **`inventory-service` chiếm > 70% tổng thời gian thực thi** trong khi `wallet-abc-service` chỉ tốn vài mili-giây!
- **Giá trị QA:** Chấm dứt ngay tranh cãi đổ lỗi giữa các team bằng con số đo lường không thể chối cãi.

### Sự cố #3: Timeout Sau Khi Đã Commit Ví (`wallet_timeout_after_commit` — `OBS-06`)
- **Triệu chứng:** Lần bấm Thanh toán đầu tiên trả về `504 Gateway Timeout` (kèm header `X-Trace-Id` rõ ràng). Người dùng hoang mang bấm Thanh toán lại lần thứ 2.
- **Điều tra qua Trace + Ledger Oracle:**
  - Trace #1 cho thấy `wallet-abc-service` thực chất **đã trừ tiền và ghi nhận `WABC-*` thành công**, nhưng bị trễ vượt ngưỡng timeout của `order-service`.
  - Khi client gửi lại lần #2 với **cùng `Idempotency-Key`**, Trace #2 trả `200 OK` (`replayed: true`) và **Independent Wallet Ledger Oracle chứng minh chỉ có đúng 1 bản ghi `DEBIT` duy nhất (0 Double Charge)**.

### Sự cố #4: Rò rỉ JWT, Số thẻ & Mật khẩu vào Error Log (`pii_log_leak` — `OBS-07` vs `OBS-08`)
- **Triệu chứng:** Trong chế độ `pii_log_leak`, khi xử lý giao dịch, dịch vụ vô tình ghi thẳng `Authorization: Bearer eyJ...`, `card_number: 4111-1111-1111-4242` và `password` ra JSON log.
- **Phòng thủ Dual-Proof:** `auditStructuredLogs()` lập tức phát hiện đủ 3 nhóm vi phạm (`LOG_SECRET_JWT_LEAK`, `LOG_PII_CARD_PAN_LEAK`, `LOG_SECRET_PASSWORD_LEAK`); khi chuyển về chế độ `hardened`, toàn bộ trường nhạy cảm được che thành `<REDACTED>` và đạt 0 vi phạm.

### Sự cố #5: Nhiễu Dữ liệu Đồng thời & Bùng nổ Cardinality (`OBS-09` & `OBS-15`)
- **Triệu chứng:** Khi 5 khách hàng đặt hàng đồng thời (`OBS-09`), nếu lưu `traceId` vào biến global thay vì truyền theo ngữ cảnh request (`AsyncLocalStorage` / request scope), log của khách A sẽ gắn nhầm `trace_id` của khách B!
- **Xác minh:** `OBS-09` bắn 5 request song song (`Promise.all`) và khẳng định 5 `trace_id` tách bạch hoàn toàn (mỗi trace có đủ 4 dịch vụ, 0 giao thoa log/span). Đồng thời `OBS-15` chặn việc gắn `user_id` / `order_id` vào nhãn Metric.

---

## Tóm tắt & Lưu ý Thực chiến

1. **Triage theo dữ liệu, không đoán mò:** Luôn bắt đầu từ `X-Trace-Id` → Waterfall Critical Path → Structured JSON Log → Independent Ledger Oracle.
2. **Chủ động tiêm lỗi (Fault Injection) ngay trên Staging/CI:** Đừng chờ Production gặp `504 Timeout After Commit` mới kiểm tra xem `X-Trace-Id` và `Idempotency-Key` có hoạt động đúng không.
3. **Kiểm tra cô lập ngữ cảnh song song (`OBS-09`):** Luôn test đồng thời nhiều request để chắc chắn hệ thống không bị trộn `trace_id` giữa các người dùng.

---

**Điều hướng:** [Trước: Chương 04 — RED Metrics, Cardinality & SLO](./04-metrics-sli-slo-and-alert-hygiene.md) · [Tiếp theo: Chương 06 — Casebook 20 Kịch bản, ORR Checklist & Mẫu Bug Evidence](./06-observability-casebook-checklist-and-bug-template.md)
