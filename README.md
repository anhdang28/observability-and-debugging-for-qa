# Observability, Distributed Tracing & Root-Cause Debugging for QA

[![Observability QA](https://img.shields.io/badge/Observability_QA-Traces_%7C_Logs_%7C_Metrics-2563eb)](#bản-đồ-kiến-trúc--hình-ảnh-minh-họa-visual-maps)
[![OpenTelemetry & W3C](https://img.shields.io/badge/Standard-W3C_traceparent_%26_OpenTelemetry-0f766e)](./docs/02-distributed-tracing-and-w3c-traceparent.md)
[![PII & SLO Gates](https://img.shields.io/badge/Quality_Gates-PII_Redaction_%7C_Cardinality_%7C_SLO-7c3aed)](./docs/04-metrics-sli-slo-and-alert-hygiene.md)
[![Node.js 22+ Lab](https://img.shields.io/badge/Node.js_22%2B_Lab-20_Automated_Tests-16a34a)](./lab/README.md)
[![CI Verification](https://github.com/anhdang28/observability-and-debugging-for-qa/actions/workflows/verify.yml/badge.svg)](./.github/workflows/verify.yml)

![Distributed Observability, OpenTelemetry Tracing and Root-Cause Debugging Banner](./assets/hero-observability-debugging-banner.jpg)

> **Sổ tay kỹ thuật thực chiến về Observability & Root-Cause Debugging dành cho QA Engineer (W3C `traceparent` / OpenTelemetry Distributed Tracing, Structured JSON Logging & PII Redaction, RED Metrics / `p95`-`p99` Tail Latency, Cardinality Control, SLO Error Budget & Quy trình Triage 5 Phút)** đi kèm **5 Bản đồ Trực quan SVG** và **Runnable 4-Microservice Fault-Injection Lab (20 Automated Tests)** chạy thực tế bằng **Node.js 22+ built-in standard library (zero external dependencies)** trên miền nghiệp vụ mô phỏng thống nhất **`MiniShop ↔ Wallet ABC`**.

---

## Tại sao Repository này tồn tại?

Trong hệ thống phân tán nhiều microservices, một lỗi `504 Gateway Timeout` hoặc độ trễ bất thường hiếm khi lộ nguyên nhân trên giao diện người dùng. Repository này trang bị cho QA Engineer năng lực **nhìn xuyên suốt cả 4 dịch vụ backend (`api-gateway → order-service → inventory-service → wallet-abc-service`)** và biến tính quan sát thành cổng kiểm định tự động trong CI:

- **Truy vết xuyên suốt bằng chuẩn W3C `traceparent`:** Kiểm chứng kế thừa `trace_id`, tự phục hồi khi nhận header lỗi và bắt tự động lỗi **Broken Trace Propagation** (`OBS-04`) khi một dịch vụ quên truyền ngữ cảnh.
- **Khoanh vùng nút cổ chai bằng Critical Path Waterfall:** Chứng minh bằng số liệu `inventory-service` (N+1 query) chiếm > 70% tổng thời gian (`OBS-05`) thay vì đổ lỗi cảm tính giữa các đội ngũ.
- **Bảo mật Log & Chống Rò rỉ PII (Dual-Proof):** Bắt tự động lỗi in thô Bearer JWT, số thẻ 16 số và mật khẩu (`OBS-07`), đồng thời xác minh bộ lọc `<REDACTED>` (`OBS-08`).
- **Toán học Metrics & SLO không nói dối:** Chứng minh `Average Latency` che giấu đuôi chậm `p99` (`OBS-10`), chặn nhãn High-Cardinality (`user_id`, `order_id`) làm sập Prometheus (`OBS-15`) và kiểm chứng công thức **Error Budget Burn Rate (`≥ 14.4x` Fast Burn)** (`OBS-19`).

---

## Bản đồ Kiến trúc & Hình ảnh Minh họa (Visual Maps)

![Bản đồ Lộ trình 7 Chương, 3 Trụ cột Observability & Kiến trúc Lab](./assets/map-01-observability-roadmap-and-three-pillars.svg)

| Bản đồ trực quan (`assets/`) | Phạm vi minh họa | Xem trực tiếp trong chương |
| :--- | :--- | :--- |
| **[map-01-observability-roadmap-and-three-pillars.svg](./assets/map-01-observability-roadmap-and-three-pillars.svg)** | Lộ trình 7 chương (Ch.00 → Ch.06), tam giác Signal Correlation (Traces · Logs · Metrics) & kiến trúc 4-Microservice Lab | [Chương 01](./docs/01-three-pillars-and-qa-observability-mindset.md) |
| **[map-02-w3c-traceparent-waterfall-anatomy.svg](./assets/map-02-w3c-traceparent-waterfall-anatomy.svg)** | Giải phẫu 4 phần header `traceparent`, biểu đồ Trace Waterfall chỉ điểm N+1 `inventory-service` & cảnh báo đứt mạch trace | [Chương 02](./docs/02-distributed-tracing-and-w3c-traceparent.md) |
| **[map-03-structured-logging-and-pii-redaction.svg](./assets/map-03-structured-logging-and-pii-redaction.svg)** | So sánh Raw Leaky Log (`OBS-07`) vs Structured JSON Log có `<REDACTED>` (`OBS-08`) + 2 lệnh `jq` truy vấn tức thì | [Chương 03](./docs/03-structured-logging-and-pii-sanitization.md) |
| **[map-04-metrics-sli-slo-and-alert-hygiene.svg](./assets/map-04-metrics-sli-slo-and-alert-hygiene.svg)** | Lời nói dối của Average vs `p99`, chặn High-Cardinality Labels & bảng Multi-Window Error Budget Burn Rate | [Chương 04](./docs/04-metrics-sli-slo-and-alert-hygiene.md) |
| **[map-05-root-cause-triage-and-coverage-matrix.svg](./assets/map-05-root-cause-triage-and-coverage-matrix.svg)** | Quy trình Root-Cause Triage 5 phút (UI → `X-Trace-Id` → Waterfall → Logs → Ledger) & bản đồ phủ 20 bài test (`OBS-01`..`OBS-20`) | [Chương 05](./docs/05-root-cause-triage-runbook-and-incident-cases.md) |

---

## Bản đồ Nội dung (7 Chương + Config Artifacts + Runnable 4-Service Lab)

| # | Module / Tài nguyên | Trọng tâm kiến thức & Thực hành trên `MiniShop ↔ Wallet ABC` | Liên kết trực tiếp |
| :-: | :--- | :--- | :--- |
| **00** | **CLI Triage Cheatsheet & Top 10 Lỗi** | Kiến trúc OpenTelemetry Stack, cheatsheet `curl` (đo DNS/TCP/TLS/TTFB), **`jq` lọc JSON logs**, LogQL/PromQL, SANITIZED HAR & **Top 10 lỗi Observability** | [00-local-debugging-and-cli-triage-cheatsheet.md](./docs/00-local-debugging-and-cli-triage-cheatsheet.md) |
| **01** | **3 Trụ cột & Tư duy Shift-Left O11y** | Monitoring vs Observability, chuỗi tương quan Metrics → Traces → Logs → Data Oracle & **5 yêu cầu O11y AC** QA đưa vào RFC/PR | [01-three-pillars-and-qa-observability-mindset.md](./docs/01-three-pillars-and-qa-observability-mindset.md) |
| **02** | **Distributed Tracing & W3C `traceparent`** | Giải phẫu `00-<trace-id>-<span-id>-01`, context propagation qua 4 dịch vụ, 4 mẫu hình Waterfall (Critical Path, Staircase N+1, Orphan, Retry Storm) & Async Span Links | [02-distributed-tracing-and-w3c-traceparent.md](./docs/02-distributed-tracing-and-w3c-traceparent.md) |
| **03** | **Structured JSON Logging & PII Redaction** | Hợp đồng **12 trường JSON chuẩn**, kỷ luật chọn Log Level (`DEBUG/INFO/WARN/ERROR`) & hàng rào tự động che `<REDACTED>` cho JWT/PAN/Password | [03-structured-logging-and-pii-sanitization.md](./docs/03-structured-logging-and-pii-sanitization.md) |
| **04** | **RED Metrics, Cardinality & SLO** | RED vs USE, Counter/Gauge/Histogram, chứng minh **Average Lie vs `p99`**, chặn High-Cardinality Labels (`user_id`/`order_id`) & **Error Budget Burn Rate** | [04-metrics-sli-slo-and-alert-hygiene.md](./docs/04-metrics-sli-slo-and-alert-hygiene.md) |
| **05** | **Root-Cause Triage 5 Phút & 5 Sự cố** | Quy trình điều tra 5 bước + phân tích sâu **5 sự cố Microservices chạy thật trong Lab** (`broken_trace`, `N+1`, `504 timeout after commit`, `pii_leak`, `concurrent isolation`) | [05-root-cause-triage-runbook-and-incident-cases.md](./docs/05-root-cause-triage-runbook-and-incident-cases.md) |
| **06** | **Casebook (20 TCs), ORR & Bug Template** | 20 kịch bản kiểm thử (`OBS-01`..`OBS-20`), **ORR Checklist 12 tiêu chí trước Go-Live** & **Mẫu Bug Report kèm bảng Waterfall + JSON Log sạch** | [06-observability-casebook-checklist-and-bug-template.md](./docs/06-observability-casebook-checklist-and-bug-template.md) |
| **LAB** | **Runnable 4-Microservice Fault Lab** | 4 HTTP Microservices (`api-gateway`, `order`, `inventory`, `wallet-abc`), In-Memory Telemetry Collector, `slo-policy.json`, `otel-collector.example.json`, 4 Auditors & **20 Automated Tests** | [lab/README.md](./lab/README.md) · [observability.test.mjs](./lab/tests/observability.test.mjs) |

---

## Quickstart (Chạy thực tế trong 3 giây)

### Yêu cầu môi trường

- **Node.js 22+** (toàn bộ 4 HTTP Microservices, Collector, 4 Dual-Proof Auditors và Repo Validator chạy hoàn toàn trên **Node.js 22+ built-in standard library — zero external dependencies**, không cần `npm install` và không cần dựng Docker/Jaeger/Prometheus để kiểm chứng).

```bash
# 1. Clone repository
git clone https://github.com/anhdang28/observability-and-debugging-for-qa.git
cd observability-and-debugging-for-qa

# 2. Chạy bộ xác thực toàn vẹn repository (Markdown links, Mermaid, SVG, JSON, YAML, sanitization)
npm run verify

# 3. Chạy 20 bài kiểm thử tự động Microservices Fault Injection & Observability Gates (OBS-01..OBS-20)
npm run test:lab

# 4. Chạy trọn gói giống GitHub Actions CI
npm test
```

---

## Cấu trúc Thư mục (Directory Tree)

```text
observability-and-debugging-for-qa/
├── README.md                                                  # Trang tổng quan flagship, Hero Banner, 5 Visual Maps & Quickstart
├── package.json                                               # Scripts chạy kiểm định (Node.js 22+, zero external dependencies)
├── .github/
│   └── workflows/
│       └── verify.yml                                         # CI Gate: npm run verify && npm run test:lab + Step Summary
├── scripts/
│   └── validate-repo.mjs                                      # Validator: links, Mermaid, SVG hygiene, JSON, YAML & sanitization
├── assets/
│   ├── hero-observability-debugging-banner.jpg                # Ảnh minh họa kiến trúc Observability & Root-Cause Debugging (16:9)
│   ├── map-01-observability-roadmap-and-three-pillars.svg     # Bản đồ lộ trình 7 chương, 3 Trụ cột & Kiến trúc Lab
│   ├── map-02-w3c-traceparent-waterfall-anatomy.svg           # Bản đồ giải phẫu W3C traceparent & Trace Waterfall Critical Path
│   ├── map-03-structured-logging-and-pii-redaction.svg        # Bản đồ so sánh Raw Leaky Logs vs Hardened JSON + jq queries
│   ├── map-04-metrics-sli-slo-and-alert-hygiene.svg           # Bản đồ Average Lie vs p99, Cardinality & SLO Burn Rate
│   └── map-05-root-cause-triage-and-coverage-matrix.svg       # Bản đồ Triage 5 phút & Ma trận phủ 20 bài test (OBS-01..20)
├── docs/
│   ├── 00-local-debugging-and-cli-triage-cheatsheet.md        # Ch.00: Cheatsheet curl/jq/LogQL/PromQL, HAR Hygiene & Top 10 Lỗi
│   ├── 01-three-pillars-and-qa-observability-mindset.md       # Ch.01: Monitoring vs O11y, Signal Correlation & Shift-Left O11y AC
│   ├── 02-distributed-tracing-and-w3c-traceparent.md          # Ch.02: Chuẩn W3C traceparent, Waterfall Patterns & Context Propagation
│   ├── 03-structured-logging-and-pii-sanitization.md          # Ch.03: 12-Field JSON Schema, Log Levels & PII/Secret Redaction
│   ├── 04-metrics-sli-slo-and-alert-hygiene.md                # Ch.04: RED/USE Metrics, Tail Latency, Cardinality & SLO Burn Rate
│   ├── 05-root-cause-triage-runbook-and-incident-cases.md     # Ch.05: Quy trình Triage 5 Phút & 5 Sự cố Microservices Thực chiến
│   └── 06-observability-casebook-checklist-and-bug-template.md# Ch.06: Casebook 20 TCs, 12-Point ORR Checklist & Bug Report Template
└── lab/
    ├── README.md                                              # Tài liệu kỹ thuật chi tiết về 4-Service Lab & 20 bài test
    ├── otel-collector.example.json                            # Cấu hình mẫu OTel Collector chuẩn hóa (được kiểm định bởi OBS-18)
    ├── slo-policy.json                                        # Chính sách SLO chính thức cho MiniShop Checkout (kiểm định bởi OBS-16)
    ├── telemetry-engine.mjs                                   # W3C traceparent, Span Collector, Critical Path, JSON Scrubber & RED Metrics
    ├── minishop-microservices.mjs                             # 4 HTTP Microservices thật (node:http) + 5 chế độ Fault Injection + Ledger Oracle
    ├── observability-auditor.mjs                              # 4 Dual-Proof Auditors (Trace, Logs/PII, Cardinality/SLO, OTel Config) + Burn Rate
    └── tests/
        └── observability.test.mjs                             # 20 Automated Tests (OBS-01 .. OBS-20) chạy bằng node:test
```

---

## Tuyên bố Miền Mô phỏng (Simulated Domain Disclaimer)

> [!NOTE]
> Toàn bộ dịch vụ (**`MiniShop`**, **`Wallet ABC`**, `api-gateway`, `order-service`, `inventory-service`, `wallet-abc-service`), tên miền (`*.minishop.test`), tài khoản mẫu (`buyer.demo@minishop.test`), số thẻ giả định và mã trace/log trong repository này là **dữ liệu mô phỏng 100% phục vụ học tập và chia sẻ kỹ thuật QA**. Không chứa mã nguồn nội bộ, thông tin khách hàng, đường dẫn cá nhân hay bí mật của bất kỳ tổ chức thực tế nào.
