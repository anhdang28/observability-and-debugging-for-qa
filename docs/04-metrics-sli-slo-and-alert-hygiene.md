# Chương 04: RED Metrics, Tail Latency (`p95`/`p99`), Cardinality & SLO Error Budget

> Khi báo cáo hiệu năng hay vận hành hệ thống `MiniShop ↔ Wallet ABC`, hai sai lầm đắt giá nhất là **tin vào độ trễ trung bình (Average Latency)** và **đưa mã định danh người dùng vào nhãn Metric gây sập Prometheus**. Chương này giúp QA nắm chắc toán học của phân vị, kiểm soát Cardinality và thiết kế SLO/Error Budget có thể hành động.

![Bản đồ RED Metrics, Tail Latency, Cardinality & SLO Error Budget](../assets/map-04-metrics-sli-slo-and-alert-hygiene.svg)

---

## 1. Phương pháp RED (Cho Dịch vụ) & USE (Cho Hạ tầng)

| Mô hình | Áp dụng cho | 3 Chỉ số cốt lõi | Ví dụ trên `MiniShop ↔ Wallet ABC` |
| :--- | :--- | :--- | :--- |
| **RED** | Microservices & API hướng người dùng | **R**ate (lưu lượng req/s)<br>**E**rrors (tỷ lệ req lỗi 5xx)<br>**D**uration (phân phối độ trễ Histogram) | `http_requests_total`, `http_request_errors_total`, `http_request_duration_ms` (p50/p95/p99) |
| **USE** | Tài nguyên hệ thống (CPU, DB Pool, Disk) | **U**tilization (% sử dụng)<br>**S**aturation (hàng đợi chờ)<br>**E**rrors (lỗi phần cứng/IO) | `db_connection_pool_active`, `db_pool_wait_queue_length`, `node_eventloop_lag_ms` |

### 3 Kiểu Metric Cơ bản cần Phân biệt Rõ

1. **Counter (Chỉ tăng đơn điệu):** Đếm tổng số request, tổng số giao dịch thất bại (`http_requests_total`). Khi vẽ biểu đồ luôn bọc trong hàm `rate()` để lấy tốc độ theo giây.
2. **Gauge (Tăng/giảm tự do):** Số kết nối DB đang mở, dung lượng RAM RSS hiện tại, số đơn hàng đang `PENDING`.
3. **Histogram (Phân phối theo nhóm bucket):** Đo độ trễ `duration_ms` để tính chính xác phân vị **`p50`, `p95`, `p99`** xuyên suốt nhiều server replicas (khác với Summary vốn không thể cộng gộp giữa các pod).

---

## 2. Tại sao Average Latency Là "Lời Nói Dối" Trong Kiểm thử? (`OBS-10`)

Giả sử 100 khách hàng thanh toán `MiniShop`:
- **95 khách** nhận phản hồi rất nhanh trong **10 ms**.
- **5 khách** (1 trên 20 người dùng!) bị kẹt khóa database và phải chờ **250 ms**.

| Chỉ số | Giá trị tính ra | So với SLO (`≤ 120 ms`) | Đánh giá trung thực |
| :--- | :---: | :---: | :--- |
| **p50 (Median)** | `10 ms` | Đạt | 50% khách đầu tiên hài lòng |
| **Average (Trung bình)** | **`22 ms`** | *Trông như Đạt!* | **CHE GIẤU HOÀN TOÀN 5% khách bị chậm gấp 25 lần!** |
| **p95** | `10 ms` → `250 ms` (vùng ranh giới) | Cảnh báo | Bắt đầu lộ đuôi chậm |
| **p99 (Tail Latency)** | **`250 ms`** | **VI PHẠM NGHIÊM TRỌNG** | Bắt chính xác trải nghiệm tệ của nhóm khách bị ảnh hưởng |

> [!IMPORTANT]
> Trong kiến trúc microservices (1 trang gọi 5 API song song), chỉ cần mỗi API có 5% xác suất rơi vào đuôi chậm thì xác suất khách hàng dính ít nhất 1 bước chậm tăng vọt lên `1 - 0.95^5 = 22.6%`! Đó là lý do `OBS-10` trong `lab/` chứng minh toán học trực tiếp rằng **chỉ cổng SLO trên `p95`/`p99` mới chặn được Tail Latency Regression**.

---

## 3. Bẫy High-Cardinality Explosion (`OBS-15` vs `OBS-16`)

Mỗi tổ hợp giá trị duy nhất của tập nhãn (labels) tạo ra **1 chuỗi thời gian (Time-Series)** riêng trong bộ nhớ RAM của Prometheus/Mimir:

```text
Số time-series = |service| × |route| × |status_class|
```

- **An toàn (Bounded Cardinality):** `4 services × 10 routes × 4 status_classes = 160 time-series` → Nhẹ như lông hồng.
- **Thảm họa (Unbounded / High Cardinality):** Nếu Dev thêm `user_id` (100.000 người dùng) hoặc `order_id` (1.000.000 đơn hàng) hoặc `trace_id` vào nhãn metric → `160 × 1.000.000 = 160 triệu time-series` → **Đánh sập OOM toàn bộ cụm Prometheus ngay giờ cao điểm Flash Sale!**

**Quy tắc phân tách tín hiệu:**
- **Metrics:** Chỉ chứa nhãn hữu hạn (`service`, `route`, `method`, `status_class`, `error_code` dạng enum).
- **Logs & Traces:** Chứa mọi định danh chi tiết có độ phân giải vô hạn (`user_id`, `order_id`, `trace_id`, `idempotency_key`).

---

## 4. SLI, SLO, Error Budget & Multi-Window Burn Rate Alerting (`OBS-19`)

| Khái niệm | Định nghĩa chuẩn SRE | Áp dụng cho `MiniShop Checkout` ([lab/slo-policy.json](../lab/slo-policy.json)) |
| :--- | :--- | :--- |
| **SLI** (Indicator) | Chỉ số đo trực tiếp trải nghiệm người dùng | Tỷ lệ request `POST /checkout` trả kết quả hợp lệ (không 5xx) và hoàn tất `≤ 120 ms` |
| **SLO** (Objective) | Mục tiêu cam kết nội bộ trong cửa sổ 30 ngày | **99.9%** thành công (`maxErrorRate = 0.001`) và **`p95 ≤ 120 ms`** |
| **Error Budget** | Phần trăm lỗi được phép "chi tiêu" (`1 - SLO`) | `0.1%` trong 30 ngày (~43.2 phút lỗi 100%, hoặc 1.000 request lỗi trên 1.000.000 request) |
| **Burn Rate** | Tốc độ đốt ngân sách lỗi hiện tại = `actualErrorRate / errorBudget` | `Burn Rate = 1x` → đốt vừa hết sau 30 ngày; **`Burn Rate ≥ 14.4x`** → đốt sạch 2% ngân sách tháng chỉ trong **1 giờ** → **PAGE KHẨN CẤP P0!** |

> [!TIP]
> **Xóa bỏ Alert Fatigue:** Đừng bao giờ đánh thức kỹ sư lúc 3 giờ sáng chỉ vì CPU tăng 85% trong 2 phút trong khi người dùng không hề gặp lỗi. Hãy đặt **Paging Alert** theo **Burn Rate của triệu chứng người dùng** (`Fast Burn ≥ 14.4x` trong 5m/1h → Page ngay; `Slow Burn 2x–6x` → Tạo ticket xử lý trong giờ hành chính).

---

## Tóm tắt & Lưu ý Thực chiến

1. **Quên Average Latency đi:** Luôn báo cáo và đặt Quality Gate trên **`p95` và `p99`** từ dữ liệu Histogram.
2. **Cấm tuyệt đối `user_id`, `order_id`, `trace_id`, `email` trong nhãn Metric:** Kiểm định tự động bằng `auditMetricsCardinalityAndSlo()` (`OBS-15` / `OBS-16`).
3. **Gắn Cảnh báo với Error Budget Burn Rate:** Bảo vệ trải nghiệm người dùng thực tế đồng thời bảo vệ giấc ngủ và sự tập trung của đội ngũ kỹ thuật.

---

**Điều hướng:** [Trước: Chương 03 — Structured JSON Logging & PII Redaction](./03-structured-logging-and-pii-sanitization.md) · [Tiếp theo: Chương 05 — Quy trình Root-Cause Triage 5 Phút & 5 Sự cố Thực chiến](./05-root-cause-triage-runbook-and-incident-cases.md)
