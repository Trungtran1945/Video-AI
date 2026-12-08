# Video-AI (AI Shorts Factory)

> Nền tảng SaaS tự động sản xuất video bằng AI với kiến trúc hàng đợi linh hoạt, thiết kế Provider Pattern đa mô hình và quy trình pipeline xử lý video hoàn toàn tự động.

> **Chỉ muốn chạy thử? (không cần API key):** `node scripts/docker-stack.mjs trial` (cần Node.js; máy chỉ có Docker dùng `docker compose -p video_ai -f docker-compose.trial.yml up -d --build`) → mở `http://localhost` → đăng nhập `demo@local.test` / `demo12345678`. Đây là **Demo mode** dùng dữ liệu mô phỏng; xem [hướng dẫn chi tiết](docs/LOCAL_TRIAL_SETUP.md) và [§6.4](#64-chạy-thử-local-bằng-docker-demo-mode).

---

## 📌 Mục lục

- [1. Giới thiệu tổng quan](#1-giới-thiệu-tổng-quan)
- [2. Hai chế độ sản xuất chính (Modes)](#2-hai-chế-độ-sản-xuất-chính-modes)
  - [2.1. SUMMARY (Review phim & Video tóm tắt)](#21-summary-review-phim--video-tóm-tắt)
  - [2.2. TRANSLATE_DUB (Dịch thuật & Lồng tiếng video)](#22-translate_dub-dịch-thuật--lồng-tiếng-video)
- [3. Tính năng nổi bật](#3-tính-năng-nổi-bật)
- [4. Kiến trúc hệ thống](#4-kiến-trúc-hệ-thống)
- [5. Cấu trúc thư mục](#5-cấu-trúc-thư-mục)
- [6. Hướng dẫn cài đặt & Khởi chạy](#6-hướng-dẫn-cài-đặt--khởi-chạy)
  - [6.1. Yêu cầu môi trường](#61-yêu-cầu-môi-trường)
  - [6.2. Chạy phát triển nội bộ (Local Development)](#62-chạy-phát-triển-nội-bộ-local-development)
  - [6.3. Khởi chạy bằng Docker Compose](#63-khởi-chạy-bằng-docker-compose)
  - [6.4. Chạy thử local bằng Docker (Demo mode)](#64-chạy-thử-local-bằng-docker-demo-mode)
- [7. Kiểm thử & Chất lượng mã nguồn](#7-kiểm-thử--chất-lượng-mã-nguồn)
- [8. Bản đồ API (API Reference)](#8-bản-đồ-api-api-reference)
- [9. Hệ thống tài liệu chi tiết](#9-hệ-thống-tài-liệu-chi-tiết)
- [10. Nguyên tắc phát triển (Guidelines)](#10-nguyên-tắc-phát-triển-guidelines)

---

## 1. Giới thiệu tổng quan

**Video-AI** (hay **AI Shorts Factory**) là giải pháp sản xuất video tự động hóa đầu cuối dành cho content creators, marketers và các nhà sáng tạo nội dung số.

Hệ thống hoạt động theo tôn chỉ: **Người dùng cấu hình đầu vào → AI thực thi pipeline đa tầng → Người dùng nhận thành phẩm hoàn chỉnh** (không yêu cầu dựng timeline thủ công phức tạp), nhưng vẫn cung cấp đầy đủ công cụ can thiệp tinh chỉnh (Manual Transcript Editor, Watermark/Subtitle Masking, Redubbing) khi cần kiểm soát chất lượng.

---

## 2. Hai chế độ sản xuất chính (Modes)

| Chế độ | Mục đích | Đầu vào | Quy trình & Đầu ra |
| :--- | :--- | :--- | :--- |
| **`SUMMARY`** | **Review phim / Video tóm tắt** | Video dài **2–3 tiếng** (phim, tài liệu, bài giảng) | Video tóm tắt **20–30 phút** cô đọng, tự động nhận diện cảnh (scene detection), sinh kịch bản review, thuyết minh AI và cắt dựng hình ảnh khớp với lời đọc. |
| **`TRANSLATE_DUB`** | **Dịch thuật & Lồng tiếng đa phong cách** | Video ngoại ngữ (≤ 2GB), chọn 1 trong **13 phong cách dịch** | Video giữ nguyên nhịp hình ảnh gốc, nhận dạng giọng nói ASR/STT, dịch phụ đề tiếng Việt tự nhiên và **lồng tiếng AI ép khớp thời lượng gốc (Forced Alignment TTS)**. |

### 2.1. SUMMARY (Review phim & Video tóm tắt)
Pipeline gồm 8 công đoạn tuần tự:
```
summary.transcribe ➔ summary.sceneDetect ➔ summary.analyze ➔ summary.script ➔ summary.align ➔ summary.tts ➔ summary.subtitle ➔ summary.render
```
- **Transcribe & Analyze**: Chuyển giọng nói gốc thành văn bản, dùng LLM phân tích cấu trúc mạch truyện và các cao trào.
- **Scene Detect**: Cắt video thành các phân đoạn cảnh (scene cut detection) bằng FFmpeg.
- **Script & Align**: Sinh kịch bản lời bình review, ghép nối nội dung lời đọc với các cảnh quay phù hợp nhất trong video gốc.
- **TTS & Render**: Tạo giọng thuyết minh, tạo phụ đề động ASS và xuất file video hoàn chỉnh.

### 2.2. TRANSLATE_DUB (Dịch thuật & Lồng tiếng video)
Pipeline gồm 6 công đoạn:
```
dub.ingest ➔ dub.stt ➔ dub.merge ➔ dub.translate ➔ dub.ttsAlign ➔ dub.render
```
- **13 Phong cách dịch thuật (`StylePreset`)**:
  1. `co-trang`: Cổ phong, kiếm hiệp cung đình ("bổn tọa", "hiền muội").
  2. `bat-trend`: Gen Z, tiếng lóng thịnh hành, phong cách viral.
  3. `review-phim`: Sắc sảo, góc nhìn điện ảnh, dí dỏm.
  4. `tinh-cam`: Nhẹ nhàng, học đường, xưng hô anh/em/bạn.
  5. `tai-lieu`: Chuẩn mực, trung tính, phong cách thuyết minh thời sự.
  6. `hai-huoc`: Hài hước, chơi chữ, tạo twist bất ngờ.
  7. `chinh-luan`: Nghiêm trang, ngữ pháp báo chí khách quan.
  8. `gaming`: Esports, năng lượng cao, thuật ngữ gaming streamer.
  9. `kinh-di`: Căng thẳng, rùng rợn, giật gân.
  10. `the-thao`: Sôi động, cảm thán, phong cách bình luận trực tiếp.
  11. `cong-nghe`: Chuẩn xác thuật ngữ kỹ thuật chuyên ngành.
  12. `tre-em`: Trong sáng, từ ngữ đơn giản, phù hợp gia đình.
  13. `sat-nghia`: Trung thành tuyệt đối với nguyên tác, giữ nguyên câu từ.
- **Vùng che phụ đề (Subtitle Masking)**: Hỗ trợ tạo vùng che phụ đề thủ công hoặc định vị phụ đề mới tại vị trí tối ưu (`bottom`) mà không phụ thuộc OCR.
- **Forced Alignment TTS Speed Adjustment**: Tự động điều chỉnh tốc độ đọc (speed stretch) hoặc rút gọn văn bản bằng LLM để giọng lồng tiếng khớp chính xác timestamp của từng câu nói trong video gốc.
- **In-Place Mutation & Redub**: Người dùng có thể sửa trực tiếp từng câu dịch (`PATCH /projects/:id/segments/:id/translation`) và kích hoạt quy trình lồng tiếng lại (`POST /projects/:id/translate-dub/redub`) mà không cần chạy lại STT.

---

## 3. Tính năng nổi bật

- **Upload Resumable chuẩn TUS-like**: Hỗ trợ upload video lớn phân mảnh theo chunk (16MB), có khả năng tạm dừng/tiếp tục và tự động phục hồi phiên tải lên khi khởi động lại backend.
- **Cập nhật thời gian thực qua Server-Sent Events (SSE)**: Theo dõi tiến độ từng công đoạn pipeline (`progress`, logs, stage transition) qua kết nối SSE bảo mật dùng vé tạm thời (`sse-ticket`), giảm tải cho client mà không cần polling liên tục.
- **Cơ chế chịu lỗi & Tự phục hồi (Fault-Tolerance & Recovery)**:
  - Dự án bị ngắt quãng do máy chủ khởi động lại sẽ được quét và tự động chuyển về hàng đợi để chạy tiếp từ công đoạn chưa hoàn thành (`firstRunnableStage`).
  - Hàng đợi dự phòng: Tự động hạ cấp sang polling nếu kết nối SSE bị gián đoạn.
- **Kiến trúc cơ sở dữ liệu mạnh mẽ**: Sử dụng PostgreSQL 16+ với kết nối client/server qua connection pool (`pg.Pool`), transaction ACID nguyên tử, schema versioning và quan hệ toàn vẹn dữ liệu (Foreign Keys, JSONB, Timestamps).
- **Bảo vệ tài nguyên & Rate Limit**: QuotaGuard cảnh báo ngưỡng sử dụng API, bộ nhớ đệm kết quả gọi nhà cung cấp AI (`provider_cache`) và cơ chế giãn cách gọi API (Rate Limit Margin) an toàn cho tài khoản Free Tier.

---

## 4. Kiến trúc hệ thống

```
┌────────────────────────────────────────────────────────┐
│                   FRONTEND (SPA)                       │
│     React 18 + Vite 6 + TailwindCSS + Radix/shadcn     │
│   TanStack Query v5 + Zustand + SSE Realtime Listener  │
└───────────────────────────┬────────────────────────────┘
                            │ HTTP REST (/api/v1) & SSE
                            ▼
┌────────────────────────────────────────────────────────┐
│                   BACKEND (Node.js)                    │
│             Express 4 (ESM) + Middlewares              │
│  ┌───────────────────────┐  ┌───────────────────────┐  │
│  │    Pipeline Runner    │  │   Resumable Upload    │  │
│  │ (SUMMARY / TRANSLATE) │  │   (TUS-like chunks)   │  │
│  └───────────┬───────────┘  └───────────────────────┘  │
│              │                                         │
│  ┌───────────▼───────────┐  ┌───────────────────────┐  │
│  │   Provider Pattern    │  │   PostgreSQL 16+      │  │
│  │ Gemini/OpenAI/EdgeTTS │  │ Connection Pool (pg)  │  │
│  └───────────────────────┘  └───────────────────────┘  │
└──────────────┬───────────────────────────┬─────────────┘
               │                           │
               ▼                           ▼
┌───────────────────────────┐ ┌───────────────────────────┐
│       REDIS 7 + BULLMQ    │ │       FFmpeg MODULE       │
│  Job queue, notifications │ │ Transcode, Scene Detect,  │
│      & cleanup workers    │ │ Speed Stretch, Conform    │
└───────────────────────────┘ └───────────────────────────┘
```

### Multi-Engine AI Provider Matrix

| Loại Provider | Nhà cung cấp hỗ trợ | Ghi chú |
| :--- | :--- | :--- |
| **LLM (Language)** | Google Gemini (`gemini-2.5-flash`), OpenAI GPT, Mock | Tóm tắt, dịch thuật theo StylePreset, rút gọn câu |
| **ASR (Speech-to-Text)** | OpenAI Whisper, Mock | Trích xuất âm thanh và nhận diện lời thoại |
| **TTS (Text-to-Speech)** | Microsoft Edge-TTS, ElevenLabs, Google TTS, OpenAI TTS, Mock | Edge-TTS miễn phí, tốc độ cao, hỗ trợ tiếng Việt mượt mà |
| **Vision (Phân tích cảnh)** | Google Gemini Vision, Mock | Phân tích thị giác cho chế độ tóm tắt video (SUMMARY) |
| **Translate** | Google Translate (Web/Script), LLM-based Direct Translation | Dịch câu ngắn và chuyển ngữ kịch bản |

---

## 5. Cấu trúc thư mục

```
Video_AI/
├── backend/                  # Máy chủ Node.js (Express ESM)
│   ├── scripts/              # Script kiểm tra redis (check-redis.mjs), test runner (run-tests.mjs)
│   ├── src/
│   │   ├── db/               # PostgreSQL pool, schema migration, seed, query layer
│   │   ├── lib/              # Tiện ích HTTP error, cache key, path validation, crypto
│   │   ├── media/            # FFmpeg wrapper (render, probe, concat, scene detection)
│   │   ├── middleware/       # JWT auth, project access, error handler, safe static media
│   │   ├── pipeline/         # Quản lý vòng đời pipeline, context, forced alignment
│   │   │   └── stages/       # Các công đoạn dub* và summary*
│   │   ├── providers/        # Triển khai Provider Pattern (Gemini, OpenAI, Edge-TTS, Tesseract)
│   │   ├── queue/            # BullMQ connection, queues và workers (drain, notify, cleanup)
│   │   ├── routes/v1/        # Các endpoints API REST v1
│   │   ├── services/         # Dịch vụ upload, admission, mutation, quota guard, output
│   │   ├── usecases/         # Luồng nghiệp vụ đặc thù (hủy project, v.v.)
│   │   ├── config.js         # Quản lý biến môi trường tập trung
│   │   └── server.js         # Điểm khởi chạy backend & worker
  │   ├── tests/                # Bộ kiểm thử tích hợp & hồi quy
│   └── package.json
├── frontend/                 # Giao diện người dùng (React 18 + Vite 6)
│   ├── src/
│   │   ├── api/              # Axios client, auth, upload, project api hooks
│   │   ├── components/       # UI components (timeline, player, wizard, modals, shadcn/ui)
│   │   ├── hooks/            # Custom React hooks (auth, SSE events, queries)
│   │   ├── lib/              # Hằng số, helper, cấu hình React Query, theme
│   │   ├── pages/            # Các trang chức năng (Dashboard, Projects, Detail, Settings...)
│   │   ├── App.jsx           # Routing & Router Guard
│   │   └── main.jsx
│   ├── vite.config.js        # Cấu hình proxy /api và /storage sang port 3001
│   └── package.json
├── docker/                   # Dockerfiles cho backend (api) và frontend (web Nginx)
├── Video_AI_docs/            # Tài liệu thiết kế hệ thống chi tiết từ đội ngũ kiến trúc
├── docker-compose.yml        # Điều phối các container (Redis, API, Web)
├── AGENTS.md                 # Hướng dẫn kiến trúc, kiểm thử & quy tắc mã nguồn cho AI Agents
└── README.md                 # Tài liệu hướng dẫn dự án (file này)
```

---

## 6. Hướng dẫn cài đặt & Khởi chạy

### 6.1. Yêu cầu môi trường

- **Node.js**: Phiên bản `18.x` hoặc `20.x` trở lên (khuyến nghị Node 20 LTS hoặc 22 LTS).
- **Redis**: Phiên bản `7.x` (cần thiết cho hàng đợi BullMQ).
- **FFmpeg**: Đã được cài đặt và có trong biến môi trường `PATH` (hoặc cấu hình đường dẫn qua `FFMPEG_PATH` trong file `.env`).
- **npm**: Phiên bản `9.x` trở lên.

### 6.2. Chạy phát triển nội bộ (Local Development)

#### Bước 1: Khởi động Redis
Cách thuận tiện nhất là khởi động dịch vụ Redis thông qua Docker:
```bash
docker compose up -d redis
```

#### Bước 2: Cấu hình và khởi chạy Backend
Di chuyển vào thư mục `backend`:
```bash
cd backend
npm install
```

Tạo file `backend/.env` dựa theo mẫu `backend/.env.example`:

> Lưu ý: `backend/.env.example` chỉ là mẫu rút gọn cho Whisper/Google Cloud TTS/rate-limit (không đủ để chạy production). Copy để chạy production dùng file mẫu đầy đủ ở root `.env.production.example` (xem §6.3).
```env
PORT=3001
NODE_ENV=development
STORAGE_DIR=./storage
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
COOKIE_SECURE=false

# Production bắt buộc (mỗi giá trị ≥32 ký tự — không dùng placeholder dưới đây):
# JWT_ACCESS_SECRET=...
# JWT_REFRESH_SECRET=...
# MASTER_KEY=...

# Cấu hình AI Provider Keys (điền key bạn có hoặc sử dụng mock)
GEMINI_API_KEY=your_gemini_api_key
OPENAI_API_KEY=your_openai_api_key
# Google Cloud TTS (tuỳ chọn — free tier 4M ký tự/tháng, cần billing):
GOOGLE_CLOUD_TTS_API_KEY=your_google_cloud_api_key

# Tùy chọn dịch thuật Google Apps Script (nếu có)
GOOGLE_TRANSLATE_SCRIPT_URL=
```

> Cấu hình YouTube OAuth cho local dev: xem [`docs/YOUTUBE_LOCAL_SETUP.md`](docs/YOUTUBE_LOCAL_SETUP.md).

#### Biến môi trường bắt buộc (production)

| Biến | Mô tả |
|---|---|
| `JWT_ACCESS_SECRET` | Bí mật JWT access token (≥32 ký tự) |
| `JWT_REFRESH_SECRET` | Bí mật JWT refresh token (≥32 ký tự) |
| `MASTER_KEY` | Khối master cho dữ liệu nhạy cảm (≥32 ký tự) |
| `REDIS_HOST` / `REDIS_PORT` | Redis cho BullMQ (bắt buộc ở production — server exit(1) nếu không kết nối được) |
| `STORAGE_DIR` | Gốc storage (mọi path cleanup bị khoá trong đây) |
| `DATABASE_URL` | Chuỗi kết nối PostgreSQL (vd: `postgresql://video_ai_user:pass@localhost:5433/video_ai`) |
| `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` | Cấu hình kết nối PostgreSQL riêng lẻ |
| `COOKIE_SECURE` | Tuỳ chọn: `true|false`, mặc định `true` khi `NODE_ENV=production` |

> Production fail-fast khi thiếu secret (`assertProductionSecrets` trong `backend/src/config.js` từ chối boot với secret thiếu/ngắn/dạng placeholder). Không ghi secret thật vào README hay git.

Kiểm tra kết nối Redis:
```bash
npm run check:redis
```

Khởi chạy backend server:
```bash
npm run dev
```
> `npm run dev` chạy `scripts/dev.mjs`: chỉ khởi động API trong **1 terminal**.
> `npm start` / `node server.js` là đường production (không spawn tiến trình phụ).
>
> Giọng đọc mặc định là **Edge TTS** (miễn phí, không cần key). Khi có
> `GOOGLE_CLOUD_TTS_API_KEY`, **Google Cloud TTS** là failover tiếp theo
> (free tier 4 triệu ký tự/tháng cho giọng Standard/WaveNet — cần bật billing
> trong Google Cloud Console). ElevenLabs / OpenAI TTS đã bị gỡ khỏi luồng TTS;
> ZeroTTS đã bị gỡ hoàn toàn (không còn Python sidecar, Docker service hay CI job).
>
> | Lệnh | Khi nào dùng |
> |------|---------------|
> | `npm run dev` | Khởi động API (khuyên dùng dev local) |
> | `npm run dev:api-only` | Alias tương thích — hiện cũng chỉ chạy API |
>
> FFmpeg/ffprobe bắt buộc để probe audio: kiểm tra `ffmpeg -version` và
> `ffprobe -version` (hoặc `FFMPEG_PATH` trong `backend/.env`).
>
> Biến môi trường TTS (`backend/.env.example`): `GOOGLE_CLOUD_TTS_API_KEY`,
> `GOOGLE_CLOUD_TTS_VOICE` (mặc định `vi-VN-Wavenet-A`),
> `GOOGLE_CLOUD_TTS_LANGUAGE_CODE`, `GOOGLE_CLOUD_TTS_TIMEOUT_MS`.
>
> Server sẽ khởi chạy tại `http://localhost:3001`. Cơ sở dữ liệu PostgreSQL sẽ tự động kiểm tra schema và nạp dữ liệu mẫu ban đầu:
> - **Tài khoản Admin mặc định (CHỈ development/test)**: `admin@asf.local` / `admin1234` — production KHÔNG bao giờ seed credential này (thiếu `ADMIN_PASSWORD` → bỏ qua seed + warn, vẫn boot; `ADMIN_PASSWORD` yếu → fail-fast). Bootstrap admin production bằng `ADMIN_EMAIL`/`ADMIN_PASSWORD` (≥12 ký tự) — `docker-compose.yml` đã pass-through 2 biến này từ `.env`, nên muốn login lần đầu ở prod phải set trong `.env` **trước** `docker compose up -d --build`.
> - **Dữ liệu**: Khởi tạo 13 phong cách dịch thuật `StylePreset`

#### Bước 3: Cấu hình và khởi chạy Frontend
Mở một cửa sổ dòng lệnh mới và di chuyển vào thư mục `frontend`:
```bash
cd frontend
npm install
npm run dev
```
> Giao diện người dùng sẽ chạy tại `http://localhost:5173`. Các yêu cầu đến `/api` và `/storage` được Vite tự động chuyển tiếp về backend port 3001.

---

### 6.3. Khởi chạy bằng Docker Compose

Dự án cung cấp sẵn cấu hình Docker Compose chuẩn hóa cho môi trường container:

> **Bắt buộc trước lần up đầu tiên (production fail-fast):**
> 1. `cp .env.production.example .env` (Windows: `copy .env.production.example .env`)
> 2. Sinh 3 secrets ≥32 chars (chạy 3 lần, mỗi biến 1 giá trị): `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
> 3. Điền vào `.env`: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `MASTER_KEY`
> 4. `node scripts/docker-stack.mjs dev`
> Thiếu/yếu → container `api` exit(1) kèm log tiếng Việt hướng dẫn (xem `assertProductionSecrets` trong `backend/src/config.js`). Không commit file `.env`.

```bash
node scripts/docker-stack.mjs dev
```

> **Chỉ một stack chạy tại một thời điểm:** `dev` / `trial` / `prod` / `local` dùng chung project `video_ai` (tên suy ra từ thư mục repo, và được ép qua `-p` nên không bị `COMPOSE_PROJECT_NAME` ghi đè). Script kiểm tra cấu hình, `down --remove-orphans`, rồi `up`; volume dữ liệu giữ nguyên (không dùng `-v`), riêng `local` có volume tên `video_ai_local_*` để không ghi đè dữ liệu prod. Lệnh cũ `docker compose up -d --build` vẫn dùng được nhưng **không dọn container thừa** của chế độ trước. Các lệnh hỗ trợ: `node scripts/docker-stack.mjs ps|logs [service]|down`.
>
> **Lưu ý:** chuyển chế độ dừng API và ngắt các pipeline đang chạy — không đổi chế độ giữa lúc render. Nếu thiếu biến bắt buộc của `prod`/`local`, script thoát trước khi `down`, stack hiện tại vẫn giữ nguyên.

Dịch vụ bao gồm:
- **`postgres`**: PostgreSQL 16 Alpine (cổng nội bộ `5432`, map ra `5433` cho host, volume `postgres_data`, healthcheck qua `pg_isready`)
- **`redis`**: internal Docker network only (không publish port công khai; API dùng `REDIS_HOST=redis`. Dev cần host access: `docker compose -f docker-compose.yml -f docker-compose.redis-host.yml up` — bind `127.0.0.1` only)
- **`api`**: Cổng `3001:3001` (đã tích hợp sẵn FFmpeg trong container, kết nối `postgres` và `redis`)
- **`web`**: Cổng `80:80` (Nginx phục vụ Frontend SPA và đóng vai trò Reverse Proxy)

Truy cập ứng dụng tại `http://localhost`.

> Topology same-origin: browser chỉ gọi cùng origin (`/`); nginx `:80` proxy `/api` → `api:3001` (và Vite dev proxy `/api` → `localhost:3001`). Nhờ đó cookie `refresh_token` (`SameSite=Lax`) luôn là first-party — không cần cross-origin cookie hay fallback body/header ngoài giai đoạn chuyển đổi.
>
> **CORS & cookie theo topology (production):**
> - **Same-origin (khuyên dùng)**: browser `http://localhost` (hoặc domain prod) → nginx `:80` proxy `/api` → `api:3001`. Không cần set `CORS_ORIGINS`.
> - **Cross-origin** (gọi trực tiếp `:3001`, hoặc frontend/API khác domain): bắt buộc `CORS_ORIGINS=https://app.example.com` (comma-separated, khớp `Origin` header chính xác scheme+host+port). Để rỗng = fail-closed: mọi browser cross-origin bị `CORS: origin not allowed` (server log warn 1 lần lúc boot).
> - **HTTP LAN** (`http://<LAN-IP>`): prod mặc định `COOKIE_SECURE=true` → browser drop cookie `Secure` trên HTTP → login loop (đăng nhập xong văng ra). Fix: `COOKIE_SECURE=false` trong `.env` khi còn HTTP nội bộ (`docker-compose.yml` đã pass-through biến này); prod public chỉ dùng HTTP là downgrade bảo mật — nên terminate TLS (https) rồi giữ `true`.
> - Lỗi `403 CSRF_ORIGIN_MISMATCH` dùng chung allowlist `CORS_ORIGINS` (xem §8.1).

---

### 6.4. Chạy thử local bằng Docker (Demo mode)

Dành cho người muốn xem/dùng thử sản phẩm mà **không có API key**. Khác với §6.3 (production cần secrets), bản trial dùng secret dev có sẵn và bật `DEFAULT_PROVIDER_MODE=mock`:

```bash
git clone <URL_REPO> Video_AI
cd Video_AI
node scripts/docker-stack.mjs trial
# mở http://localhost
# đăng nhập: demo@local.test / demo12345678
```

- **Demo mode**: provider mô phỏng thay thế khi thiếu key → chạy được toàn bộ pipeline, nhưng **nội dung sinh ra là giả lập**, không phải dịch/tóm tắt thật.
- **Không nhúng key**: mock chỉ là fallback cuối; thêm Gemini/Groq key qua trang API Keys (BYOK) là pipeline tự dùng AI thật.
- **Không .exe, không deploy**: compose này chỉ bind `127.0.0.1`.
- Chi tiết (port tuỳ chỉnh, BYOK, troubleshoot, dọn dẹp): [`docs/LOCAL_TRIAL_SETUP.md`](docs/LOCAL_TRIAL_SETUP.md).

---

## 7. Kiểm thử & Chất lượng mã nguồn

Hệ thống tuân thủ nghiêm ngặt quy trình kiểm thử trước khi bàn giao:

### Backend Tests (Regression Gate)
Chạy toàn bộ bộ kiểm thử tích hợp (bao gồm kiểm tra upload resumable, tính toàn vẹn database, SSE, pipeline admission, logic kiểm tra ngôn ngữ, bảo mật đường dẫn và khôi phục lỗi):
```bash
cd backend
npm test
```
Kiểm tra code formatting & linting:
```bash
cd backend
npm run lint
```

### Frontend Checks
Kiểm tra cú pháp, lỗi lint và build hoàn chỉnh giao diện:
```bash
cd frontend
npm run lint
npm run build
npm run typecheck
```

---

## 8. Bản đồ API (API Reference)

Toàn bộ các API được định tuyến dưới tiền tố `/api/v1`:

### 8.1. Xác thực & Tài khoản (`/auth`)
- `POST /auth/register`: Đăng ký tài khoản người dùng mới.
- `POST /auth/login`: Đăng nhập, nhận Access Token (15m) & Refresh Token (7d).
- `POST /auth/refresh`: Cấp mới token khi hết hạn.
- `POST /auth/logout`: Hủy phiên đăng nhập.
- `GET /auth/me`: Lấy thông tin tài khoản hiện tại.
- `POST /auth/forgot-password` & `POST /auth/reset-password`: Quy trình khôi phục mật khẩu qua email token.

#### Xác thực
- Access token (JWT 15 phút): client giữ **trong bộ nhớ RAM** (không localStorage).
- Refresh token (7 ngày): **HttpOnly cookie** `refresh_token` là nguồn chính, `Path=/api/v1/auth`, `SameSite=Lax`, `Secure` khi production (`COOKIE_SECURE`, mặc định `true` khi `NODE_ENV=production`). Rotation nguyên tử: mỗi `POST /auth/refresh` chỉ thành công đúng 1 lần cho mỗi token cũ (CAS).
- `POST /auth/refresh` vẫn nhận `refreshToken` trong body / header `x-refresh-token` như **fallback deprecated** — sẽ bị gỡ ở **v2** (mức dùng fallback được đếm trong `GET /health` → `auth.refreshFallback`). Deploy production đi qua **same-origin** (nginx `:80` proxy `/api` → api, Vite dev proxy `/api` → `localhost:3001`) nên cookie Lax đủ dùng, không cần cross-origin.
- Cookie refresh/logout có lớp CSRF nhẹ theo Origin/Referer: request mang cookie kèm `Origin`/`Referer` cross-origin (ngoài `CORS_ORIGINS`) → `403 CSRF_ORIGIN_MISMATCH`.
- `POST /auth/logout` không yêu cầu access token còn hạn (xác thực bằng Bearer hoặc chính refresh cookie) — luôn xóa được cookie.
- `POST /auth/reset-password`: token một lần nguyên tử (claim trong transaction); đổi mật khẩu đồng thời thu hồi refresh token hiện tại.

### 8.2. Quản lý Dự án (`/projects`)
- `POST /projects`: Khởi tạo dự án mới (`SUMMARY` hoặc `TRANSLATE_DUB`).
- `GET /projects`: Danh sách dự án kèm trạng thái, tiến độ và phân trang.
- `GET /projects/:id`: Chi tiết dự án, tham số và kết quả từng công đoạn.
- `GET /projects/:id/timeline`: Dữ liệu timeline, transcript và cảnh quay.
- `POST /projects/:id/cancel`: Hủy thực thi pipeline đang chạy.
- `POST /projects/:id/regenerate`: Chạy lại dự án từ công đoạn lỗi sớm nhất.
- `DELETE /projects/:id`: Xóa dự án và các tệp tin lưu trữ liên quan.
- `POST /api/v1/projects`: header tùy chọn `Idempotency-Key` (1-128 ký tự, unique per user — key độc lập theo từng user, TTL 7 ngày) — retry cùng body không tạo duplicate project, lần retry trả `idempotentReplay: true` cùng project id. Body khác với cùng key → `409 IDEMPOTENCY_KEY_REUSE` (so bằng `request_fingerprint` hash chuẩn của body; row legacy fingerprint NULL vẫn replay tương thích). Lỗi copy transcript cache → **202** với `transcriptCopyFailed: true` (project đã tồn tại, chạy `queued`).
- `DELETE /api/v1/projects/:id`: DB xóa nguyên tử + ghi task `project_cleanup_tasks` trong cùng transaction; file được dọn post-commit, thất bại → sweep mỗi 60s (backoff mũ, tối đa 10 lần, sau đó `failed` + log ALERT). Không phụ thuộc Redis. Task dọn có `operation`/`operation_key` (`project-delete:<id>`) + partial unique index giữ đúng 1 task `pending` cho mỗi project. Admin xem/sửa tay qua `GET /api/v1/admin/cleanup-tasks` và `POST /api/v1/admin/cleanup-tasks/:id/retry`.
- `POST /api/v1/projects/:id/cancel`: cooperative — commit `cancelled` + hủy job trong 1 transaction, pipeline dừng ở ranh giới stage (không giết giữa chừng); gọi lại trên project đã xong là idempotent. `DELETE` khi pipeline đang chạy → `409`.
- Retention cleanup (hourly sweep): chỉ dọn project hết `expires_at` có status `completed`/`failed` (legacy `success` tương thích → `completed`); `running/pending/queued` không bao giờ bị dọn; `cancelled` dọn ngay khi cancel. Filesystem hỏng → **giữ `expires_at`** + backoff 1h retry, không đánh dấu xong.
- `GET /projects/:id/events?ticket=...`: ticket SSE single-use nguyên tử (claim `DELETE ... WHERE ticket_hash AND used=0 AND expires_at>now AND project_id AND user_id` — 100 request đồng thời → đúng 1 success); sai project → 403 không đốt ticket.
- `GET /health` (liveness) → `{ status: ok|degraded|unavailable, redis: connected|disconnected, bullmq: available|unavailable, queue: { status: HEALTHY|DEGRADED|UNAVAILABLE, required: boolean }, durableCleanup: available, cleanup: { pending, failed, oldestPendingAgeMs, lastFailureAt }, database: { persistenceState: HEALTHY|DEGRADED|WRITE_BLOCKED, consecutiveSaveFailures, lastSuccessfulSaveAt, ... }, writes, auth: { refreshFallback: { count, lastAt, deprecated, removalTarget: 'v2' } } }`.
- `GET /ready` (readiness) → `200 { ready:true }` khi database an toàn và queue sẵn sàng; `503 { ready:false }` khi database rơi vào trạng thái `WRITE_BLOCKED` hoặc khi `queue.status` là `UNAVAILABLE` và queue là bắt buộc (`QUEUE_REQUIRED` mặc định là `true` trong môi trường production `NODE_ENV=production`, `false` trong local development).

### 8.3. Thực thi Pipeline (`/projects`)
- `POST /projects/:id/summary/start`: Kích hoạt pipeline cho dự án Review phim.
- `POST /projects/:id/translate-dub/start`: Kích hoạt pipeline Dịch thuật & Lồng tiếng.
- `POST /projects/:id/translate-dub/redub`: Lồng tiếng lại sau khi chỉnh sửa transcript.
- `GET /projects/:id/jobs`: Danh sách các job sinh dữ liệu (`generation_jobs`).
- `POST /projects/:id/jobs/:type/retry`: Thử lại một job cụ thể bị lỗi.

### 8.4. Dữ liệu Transcript & Tinh chỉnh dịch thuật
- `GET /projects/:id/transcript`: Lấy danh sách phân đoạn phụ đề và dịch thuật.
- `PUT /projects/:id/transcript`: Cập nhật hàng loạt transcript.
- `PATCH /projects/:id/segments/:segmentId/translation`: Chỉnh sửa câu dịch cụ thể (kèm cơ chế xác thực tránh mất nội dung).
- `GET /style-presets`: Danh sách 13 phong cách dịch thuật được hỗ trợ.

### 8.5. Tải lên video phân đoạn (Resumable Upload - TUS-like)
- `POST /uploads/init`: Khởi tạo phiên upload (`filename`, `fileSize`, `totalChunks`).
- `PUT /uploads/:id/chunk`: Tải lên một chunk nhị phân (gửi kèm header `X-Chunk-Index`).
- `POST /uploads/:id/complete`: Ghép nối các chunk, kiểm tra SHA-256 và sinh `storageKey`.

### 8.6. Che phủ phụ đề (Masks) & Sự kiện thời gian thực (SSE)
- `GET /projects/:id/masks`: Lấy danh sách vùng che watermark / subtitle.
- `POST /projects/:id/masks`: Thêm vùng che mới.
- `PATCH /projects/:id/masks/:maskId`: Cập nhật tọa độ vùng che.
- `DELETE /projects/:id/masks/:maskId`: Xóa vùng che.
- `POST /projects/:id/sse-ticket`: Tạo vé truy cập SSE ngắn hạn.
- `GET /projects/:id/events?ticket=...`: Kết nối Server-Sent Events nhận cập nhật tiến độ.

---

## 9. Hệ thống tài liệu chi tiết

Tài liệu đặc tả kiến trúc chuyên sâu được tổ chức trong thư mục `Video_AI_docs/docs/`:

| Tài liệu | Nội dung chi tiết |
| :--- | :--- |
| [`00_TAM_NHIN_VA_YEU_CAU.md`](Video_AI_docs/docs/00_TAM_NHIN_VA_YEU_CAU.md) | Tầm nhìn sản phẩm, yêu cầu chức năng & phi chức năng |
| [`01_KIEN_TRUC_TONG_THE.md`](Video_AI_docs/docs/01_KIEN_TRUC_TONG_THE.md) | Kiến trúc tổng thể, luồng dữ liệu 2 pipeline, Clean Architecture |
| [`02_THIET_KE_CO_SO_DU_LIEU.md`](Video_AI_docs/docs/02_THIET_KE_CO_SO_DU_LIEU.md) | Sơ đồ thực thể quan hệ (ERD), thiết kế bảng và ràng buộc |
| [`03_THIET_KE_BACKEND.md`](Video_AI_docs/docs/03_THIET_KE_BACKEND.md) | Kiến trúc tầng dịch vụ backend, bảo mật, quản lý phiên |
| [`04_THIET_KE_FRONTEND.md`](Video_AI_docs/docs/04_THIET_KE_FRONTEND.md) | Thiết kế giao diện người dùng, wizard tạo dự án, trình xem timeline |
| [`05_THIET_KE_PIPELINE_CHI_TIET.md`](Video_AI_docs/docs/05_THIET_KE_PIPELINE_CHI_TIET.md) | Thuật toán Align đồng bộ âm thanh, Forced Alignment, 13 phong cách dịch |
| [`06_API.md`](Video_AI_docs/docs/06_API.md) | Quy chuẩn REST API và hợp đồng request/response |
| [`07_MODULE_FFMPEG.md`](Video_AI_docs/docs/07_MODULE_FFMPEG.md) | Thiết kế module xử lý âm thanh/hình ảnh FFmpeg |
| [`08_TRIEN_KHAI_VA_VAN_HANH.md`](Video_AI_docs/docs/08_TRIEN_KHAI_VA_VAN_HANH.md) | Hướng dẫn triển khai Docker, giám sát, cấu hình môi trường |
| [`11_RATE_LIMIT_VA_FREE_TIER.md`](Video_AI_docs/docs/11_RATE_LIMIT_VA_FREE_TIER.md) | Cơ chế điều phối giới hạn tần suất gọi API (Rate Limit) cho Free Tier |

---

## 10. Nguyên tắc phát triển (Guidelines)

Dự án áp dụng triệt để **4 nguyên tắc lập trình của Andrej Karpathy** (quy định tại `AGENTS.md`):
1. **Think Before Coding**: Xác định rõ ràng các giả định, làm rõ các phương án đánh đổi trước khi viết mã.
2. **Simplicity First**: Giải pháp tối giản, không viết tính năng suy đoán ngoài yêu cầu, không trừu tượng hóa quá mức.
3. **Surgical Changes**: Chỉnh sửa chính xác phạm vi được yêu cầu, giữ nguyên phong cách mã nguồn hiện có, không refactor lan man.
4. **Goal-Driven Execution**: Luôn xác định tiêu chí thành công và kiểm chứng bằng bằng chứng thực tế từ test suite (`npm test`).
