# Chương 02: Distributed Tracing, W3C `traceparent` & Đọc Trace Waterfall

> Trong kiến trúc phân tán, một thao tác đặt hàng `MiniShop` gọi qua 4 dịch vụ (`api-gateway → order-service → inventory-service → wallet-abc-service`). Nếu không có **Distributed Tracing**, khi tốc độ bỗng chậm gấp 5 lần, đội Backend sẽ đổ cho Ví, đội Ví đổ cho Kho và đội Mobile đổ cho mạng. Chương này mổ xẻ chuẩn **W3C Trace Context** và kỹ thuật đọc **Waterfall** chính xác đến từng mili-giây.

![Giải phẫu Header W3C traceparent và Biểu đồ Trace Waterfall](../assets/map-02-w3c-traceparent-waterfall-anatomy.svg)

---

## 1. Giải phẫu Chuẩn Quốc tế W3C Trace Context (`traceparent`)

OpenTelemetry áp dụng chuẩn **W3C Trace Context** làm định dạng truyền ngữ cảnh thống nhất giữa mọi ngôn ngữ (Node.js, Go, Java, Python) và mọi proxy (Nginx, Envoy, Cloudflare):

```text
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             ││ │                              │ │              │ ││
             ││ └────────── trace-id ──────────┘ └── parent-id ─┘ └┴─ trace-flags
             └┴─ version (00)     (32 hex)           (16 hex)         (01 = sampled)
```

### 4 Quy tắc Kỹ thuật QA cần Kiểm chứng (`OBS-01` .. `OBS-04`)

1. **`version` (`00`):** Luôn gồm 2 ký tự hex. Phiên bản `ff` bị cấm theo chuẩn W3C.
2. **`trace-id` (32 ký tự hex thường, không được toàn số `0`):** Là mã định danh **bất biến xuyên suốt toàn bộ hành trình** của request qua cả 4 dịch vụ. Nếu client gửi sẵn `traceparent` hợp lệ (`OBS-02`), `api-gateway` phải **kế thừa đúng `trace-id` đó** (không được tự tạo mới làm đứt liên kết từ Frontend/Mobile!).
3. **`parent-id` / `span-id` (16 ký tự hex thường, không toàn `0`):** Mỗi dịch vụ tạo ra `span-id` mới cho thao tác của mình, ghi nhận `parentSpanId` là `parent-id` vừa nhận được, rồi nhét `span-id` mới đó vào header `traceparent` gửi tiếp xuống dịch vụ con!
4. **Phòng thủ đầu vào hỏng (`OBS-03`):** Nếu client gửi header rác (`traceparent: broken-header` hoặc toàn số 0 `00-0000...`), Gateway **không được crash** mà phải bỏ qua giá trị hỏng và sinh mới một `trace-id` hợp lệ theo W3C.

---

## 2. Cơ chế Truyền Ngữ cảnh (Context Propagation) Qua 4 Microservices

```mermaid
sequenceDiagram
    participant C as Client / QA Test
    participant GW as api-gateway
    participant ORD as order-service
    participant INV as inventory-service
    participant WAL as wallet-abc-service

    C->>GW: POST /checkout (traceparent: 00-T1-S0-01)
    Note over GW: Root Span S1 (trace=T1, parent=S0)
    GW->>ORD: POST /orders (traceparent: 00-T1-S1-01)
    Note over ORD: Child Span S2 (trace=T1, parent=S1)
    ORD->>INV: POST /reserve (traceparent: 00-T1-S2-01)
    Note over INV: Child Span S3 (trace=T1, parent=S2)
    INV-->>ORD: 200 OK (reserved)
    ORD->>WAL: POST /debit (traceparent: 00-T1-S2-01)
    Note over WAL: Child Span S4 (trace=T1, parent=S2)
    WAL-->>ORD: 200 OK (txRef=WABC-1001)
    ORD-->>GW: 200 OK (ORD-1001 PAID)
    GW-->>C: 200 OK + Header X-Trace-Id: T1
```

---

## 3. Kỹ thuật Đọc Trace Waterfall & Phát hiện 4 Mẫu Hình Lỗi Kinh điển

Khi mở một Trace Waterfall trên Jaeger / Grafana Tempo (hoặc kết quả phân tích của `lab/telemetry-engine.mjs`), QA hãy đọc ngay **4 mẫu hình (Visual Patterns)** sau:

| Mẫu hình trên Waterfall | Dấu hiệu nhận biết | Ý nghĩa gốc rễ |
| :--- | :--- | :--- |
| **1. Critical Path Bottleneck (`OBS-05`)** | 1 thanh span đơn lẻ (ví dụ `inventory-service`) kéo dài chiếm **> 70% tổng thời gian** của Root Span | Điểm nghẽn thực sự nằm ở `inventory-service` (thường do truy vấn N+1 hoặc thiếu DB index), không phải ở `wallet-abc` |
| **2. Staircase Pattern (N+1 Calls)** | 15–50 thanh span nhỏ nối đuôi nhau thành hình cầu thang bậc thang | Code gọi DB hoặc gọi HTTP tuần tự trong vòng lặp `for (const item of items) await fetch(...)` thay vì gom batch/song song |
| **3. Broken Trace / Orphan Span (`OBS-04`, `OBS-11`)** | Thiếu hẳn dịch vụ `wallet-abc` trong cây trace, hoặc xuất hiện span trỏ vào `parentSpanId` không tồn tại | Dịch vụ cha quên truyền `traceparent` qua HTTP client hoặc qua message queue (Kafka/RabbitMQ) |
| **4. Retry Storm Sawtooth** | Cùng 1 thao tác `wallet.debit` lặp lại 3–4 lần liên tiếp sau mỗi lần timeout | Retry policy cấu hình không có jitter/backoff hoặc timeout quá ngắn gây quá tải dây chuyền & nguy cơ Double Charge |

---

## 4. Code Thực tế: Bật OpenTelemetry Context Propagation (Node.js)

Trong dịch vụ Node.js thực tế, QA cần biết cách kiểm tra nhanh trong PR của Dev xem dịch vụ đã truyền `traceparent` đúng chưa:

```js
// Ví dụ chuẩn khi gọi dịch vụ hạ nguồn (order-service -> wallet-abc-service)
const outgoingTraceparent = `00-${currentSpan.traceId}-${currentSpan.spanId}-01`;

const response = await fetch(`${walletServiceUrl}/debit`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    // BẮT BUỘC truyền tiếp traceparent — quên dòng này sẽ gây lỗi OBS-04!
    traceparent: outgoingTraceparent,
    'idempotency-key': idempotencyKey
  },
  body: JSON.stringify({ orderId, amount })
});
```

> [!TIP]
> **Xử lý Truyền Ngữ cảnh Bất đồng bộ (Async Webhook / Queue):** Khi `order-service` đẩy sự kiện thanh toán vào hàng đợi (Kafka/SQS) hoặc nhận Webhook từ `Wallet ABC`, hãy nhúng trường `traceparent` vào **Message Headers** và dùng **Span Links** (liên kết giữa producer trace và consumer trace) để không bị đứt mạch quan sát giữa luồng đồng bộ và luồng nền.

---

## Tóm tắt & Lưu ý Thực chiến

1. **1 giao dịch = 1 `trace_id` xuyên suốt, mỗi hop = 1 `span_id` mới:** Kế thừa `traceparent` hợp lệ từ client và tái sinh an toàn nếu header đầu vào hỏng.
2. **Đọc Waterfall theo Critical Path trước khi kết luận thủ phạm:** Không bao giờ đổ lỗi cảm tính khi thanh span chỉ rõ dịch vụ nào đang chiếm 77% thời gian.
3. **Tự động hóa kiểm định toàn vẹn cây Trace trong CI (`auditTraceIntegrity`):** Bắt ngay lỗi đứt mạch `traceparent` hoặc Orphan Span trước khi merge PR.

---

**Điều hướng:** [Trước: Chương 01 — 3 Trụ cột Observability](./01-three-pillars-and-qa-observability-mindset.md) · [Tiếp theo: Chương 03 — Structured JSON Logging & PII Sanitization](./03-structured-logging-and-pii-sanitization.md)
