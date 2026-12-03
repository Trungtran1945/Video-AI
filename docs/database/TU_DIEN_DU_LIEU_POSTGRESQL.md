# Từ điển dữ liệu PostgreSQL của Video_AI

Ngày đối chiếu **02/12/2026** (cập nhật sau migration `005_schema_slim`). Cơ sở dữ liệu `video_ai`, schema `public`, chạy trên **PostgreSQL 16.15**. Catalog ghi nhận **31 bảng, 404 cột, 31 khóa chính, 24 khóa ngoại và 82 chỉ mục**. `users` quản lý người sở hữu. `projects` kết nối dữ liệu đầu vào, các bước xử lý và bản video xuất. Các báo cáo migration lịch sử trong thư mục này mô tả trạng thái **trước** `005_schema_slim`.

Đã đối chiếu tên bảng, tên và kiểu cột, khả năng nhận `NULL`, giá trị mặc định, các khóa và chỉ mục với mã nguồn sau migration `005_schema_slim`. Bảng `schema_migrations` ghi nhận đủ các phiên bản `001_initial_postgres_schema`, `002_rls_tenant_isolation`, `003_cloudinary_metadata`, `004_subtitle_style` và `005_schema_slim`. [DDL PostgreSQL](../../backend/src/db/postgresSchema.sql) · [Khởi tạo schema và áp dụng migration](../../backend/src/db/schema.js) · [Migration Cloudinary](../../backend/src/db/migrations/003_cloudinary_metadata.sql) · [Migration phụ đề](../../backend/src/db/migrations/004_subtitle_style.sql) · [Migration tinh gọn](../../backend/src/db/migrations/005_schema_slim.sql) · [Rollback tinh gọn](../../backend/src/db/migrations/005_schema_slim_rollback.sql)

## Danh mục bảng

Chọn tên bảng để xem từng cột, kiểu SQL, giá trị mặc định, khóa và chỉ mục. [Toàn bộ 24 khóa ngoại](#fk) · [Các liên kết do ứng dụng xử lý](#app-links) · [Ràng buộc duy nhất và quyền truy cập](#rules)

| Nhóm chức năng | Các bảng |
|---|---|
| Tài khoản và xác thực | [`users`](#users), [`settings`](#settings), [`api_keys`](#api_keys), [`email_otps`](#email_otps), [`reset_tokens`](#reset_tokens) |
| Dự án, tệp và thực thi pipeline | [`projects`](#projects), [`upload_sessions`](#upload_sessions), [`script_uploads`](#script_uploads), [`assets`](#assets), [`generation_jobs`](#generation_jobs), [`project_idempotency`](#project_idempotency), [`sse_tickets`](#sse_tickets) |
| Kịch bản, dịch và dựng timeline | [`scenes`](#scenes), [`script_segments`](#script_segments), [`transcript_segments`](#transcript_segments), [`style_presets`](#style_presets), [`project_glossaries`](#project_glossaries), [`timeline_tracks`](#timeline_tracks), [`timeline_clips`](#timeline_clips) |
| Đầu ra và YouTube | [`audios`](#audios), [`subtitles`](#subtitles), [`outputs`](#outputs), [`youtube_accounts`](#youtube_accounts), [`youtube_oauth_states`](#youtube_oauth_states), [`youtube_uploads`](#youtube_uploads) |
| Nhà cung cấp, lưu trữ và vận hành | [`provider_logs`](#provider_logs), [`provider_rate_limits`](#provider_rate_limits), [`provider_cache`](#provider_cache), [`cloudinary_assets`](#cloudinary_assets), [`project_cleanup_tasks`](#project_cleanup_tasks), [`schema_migrations`](#schema_migrations) |

<a id="fk"></a>

## Quan hệ có khóa ngoại trong PostgreSQL

Sơ đồ rút gọn cho luồng từ tài khoản đến bản xuất video. Mỗi nhánh có thể chưa có dòng con.

```mermaid
erDiagram
    users ||..o{ projects : "sở hữu"
    users ||--o| settings : "cấu hình"
    projects ||..o{ assets : "chứa"
    projects ||..o{ timeline_tracks : "chứa"
    projects ||..o{ timeline_clips : "chứa"
    timeline_tracks |o..o{ timeline_clips : "xếp clip"
    projects ||..o{ outputs : "tạo"
    outputs ||..o| youtube_uploads : "xuất bản"
```

Mỗi dòng bên dưới là một FK. Cột “Số dòng con / một cha” nhìn từ bảng cha. Cột “Cho phép con thiếu cha” cho biết FK phía bảng con có nhận `NULL` hay không. Tất cả 24 FK dùng `ON UPDATE NO ACTION`.

| Khóa được tham chiếu (bảng cha) | Khóa ngoại (bảng con) | Số dòng con / một cha | Cho phép con thiếu cha | Khi xóa cha |
|---|---|---|---|---|
| `outputs.id` | `youtube_uploads.output_id` | 0 hoặc 1 | Không | `CASCADE` |
| `projects.id` | `assets.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `audios.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `generation_jobs.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `outputs.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `project_glossaries.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `provider_logs.project_id` | 0 đến nhiều | Có | `SET NULL` |
| `projects.id` | `scenes.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `script_segments.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `sse_tickets.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `subtitles.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `timeline_clips.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `timeline_tracks.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `projects.id` | `transcript_segments.project_id` | 0 đến nhiều | Không | `CASCADE` |
| `timeline_tracks.id` | `timeline_clips.track_id` | 0 đến nhiều | Có | `SET NULL` |
| `users.id` | `api_keys.user_id` | 0 đến nhiều | Không | `CASCADE` |
| `users.id` | `project_idempotency.user_id` | 0 đến nhiều | Không | `CASCADE` |
| `users.id` | `projects.user_id` | 0 đến nhiều | Không | `CASCADE` |
| `users.id` | `script_uploads.user_id` | 0 đến nhiều | Không | `CASCADE` |
| `users.id` | `settings.user_id` | 0 hoặc 1 | Không | `CASCADE` |
| `users.id` | `sse_tickets.user_id` | 0 đến nhiều | Không | `CASCADE` |
| `users.id` | `upload_sessions.user_id` | 0 đến nhiều | Không | `CASCADE` |
| `users.id` | `youtube_accounts.user_id` | 0 hoặc 1 | Không | `CASCADE` |
| `users.id` | `youtube_oauth_states.user_id` | 0 đến nhiều | Không | `CASCADE` |

`CASCADE` xóa dòng con khi xóa dòng cha. `SET NULL` giữ dòng con và xóa giá trị ở cột FK. Khi xóa một dự án, FK trực tiếp từ `timeline_clips.project_id` xóa clip của dự án đó. Khi chỉ xóa một track, FK `timeline_clips.track_id` cho phép clip tồn tại với `track_id = NULL`.

Ví dụ, một người dùng có thể có nhiều dự án, một dự án có thể sinh nhiều bản xuất, còn mỗi bản xuất có tối đa một bản ghi xuất bản lên YouTube. `settings.user_id` đồng thời là PK và FK. Hai quan hệ tối đa một dòng khác được thực thi bởi unique index trên `youtube_accounts.user_id` và `youtube_uploads.output_id`.

<a id="app-links"></a>

## Các liên kết do ứng dụng xử lý

Những cột dưới đây có ý nghĩa khi đọc hoặc nối dữ liệu. PostgreSQL không khai báo FK cho các liên kết trong mục này.

| Bảng và thuộc tính | Cách backend sử dụng | Mã đối chiếu |
|---|---|---|
| `projects.source_video_key` | Kiểm tra video đã tải lên theo `upload_sessions.storage_key` và người sở hữu. `scenes.source_video_id` có thể nhận bản sao của `projects.source_video_id`. | [Tạo dự án](../../backend/src/routes/v1/projects.js) · [Phát hiện cảnh](../../backend/src/pipeline/stages/summarySceneDetect.js) |
| `projects.script_upload_id` và `script_uploads.project_id` | Dự án lưu ID tệp kịch bản. Tệp đã dùng ghi ID dự án. Unique index chỉ cho phép một tệp kịch bản mang cùng một `project_id` khác `NULL`. | [Tiếp nhận dự án](../../backend/src/services/projectAdmission.js) · [Gắn tệp kịch bản](../../backend/src/services/scriptUploadService.js) |
| `projects.params.stylePreset` | Ở chế độ dịch, API tìm phong cách qua `style_presets.slug` rồi lưu slug vào JSON của dự án. | [API dự án](../../backend/src/routes/v1/projects.js) |
| `script_segments.scene_refs` | Mỗi đoạn lời dẫn có thể tham chiếu nhiều `scenes.id` qua các phần tử `{sceneId, weight}`. Một cảnh có thể xuất hiện ở nhiều đoạn. | [Căn cảnh với lời dẫn](../../backend/src/pipeline/stages/summaryAlign.js) |
| `script_segments.voice_audio_id`, `image_asset_id`, `subtitle_id` | Định danh ở `audios`, `assets` và `subtitles`. Nhiều đoạn kịch bản có thể cùng dùng một bản phụ đề. | [Đọc đoạn kịch bản](../../backend/src/routes/v1/projects.js) · [Tạo phụ đề](../../backend/src/pipeline/stages/scriptSubtitle.js) |
| `transcript_segments.tts_audio_id` | Tra `audios.id` để lấy âm thanh lồng tiếng của đoạn lời thoại. | [Dựng video lồng tiếng](../../backend/src/pipeline/stages/dubRender.js) |
| `timeline_clips.ref_id`, `asset_id`, `voice_audio_id` | `ref_id` có thể là `scenes.id` trong SUMMARY hoặc `assets.id` trong SCRIPT_TO_VIDEO. Media Composer dùng `asset_id` và `voice_audio_id` để tra tài nguyên và âm thanh. | [Căn cảnh](../../backend/src/pipeline/alignService.js) · [Căn ảnh](../../backend/src/pipeline/stages/scriptAlign.js) · [Đọc timeline](../../backend/src/pipeline/stages/composerIngest.js) |
| `youtube_uploads.project_id`, `account_id` | Lấy lần lượt từ dự án của bản xuất và tài khoản `youtube_accounts` được chọn. FK của bảng này nằm ở `output_id`. | [Xuất bản YouTube](../../backend/src/services/youtubePublishService.js) |
| `provider_logs.job_id`, `provider_rate_limits.user_id`, `assets.user_id` | Nhật ký nối đến `generation_jobs.id`. Hạn mức có thể áp dụng cho người dùng hoặc dùng chung khi `user_id` là `NULL`. Tài nguyên có thể ghi nhận người dùng qua `assets.user_id`. | [Nhật ký pipeline](../../backend/src/routes/v1/generation.js) · [Hạn mức](../../backend/src/services/quotaGuardService.js) · [Tài nguyên](../../backend/src/services/composerService.js) |
| `reset_tokens.email`, `email_otps.email` | Backend tra yêu cầu xác thực theo email. Địa chỉ trong bảng OTP có thể được dùng trong quá trình tạo tài khoản. | [Xác thực và đặt lại mật khẩu](../../backend/src/routes/v1/auth.js) |
| `project_idempotency.project_id`, `project_cleanup_tasks.project_id` | Bảng thứ nhất lưu dự án đã tạo cho một yêu cầu. Bảng thứ hai có thể giữ ID sau khi dự án bị xóa để worker tiếp tục dọn tệp. | [Tiếp nhận dự án](../../backend/src/services/projectAdmission.js) · [Xóa dự án](../../backend/src/routes/v1/projects.js) |
| `cloudinary_assets.(entity_type, entity_id)` | Xác định bản ghi gắn với tệp theo loại thực thể và ID. `project_id` cũng là tham chiếu do ứng dụng quản lý. Script migration một lần (đã lưu trữ) từng dùng thêm `media_migration_manifest`; bảng đó đã bị xóa ở `005_schema_slim`. | [Script migration đã lưu trữ](../../backend/scripts/archive/migrate-media-to-cloudinary.js) |

<a id="rules"></a>

## Ràng buộc duy nhất và quyền truy cập

Ngoài 31 PK, PostgreSQL ghi nhận 5 ràng buộc `UNIQUE` trên `users.email`, `style_presets.slug`, `youtube_oauth_states.state_hash`, `sse_tickets.ticket_hash` và `cloudinary_assets.storage_key`. Khóa lưu trữ duy nhất có hiệu lực riêng trong bảng `cloudinary_assets`.

Có thêm 6 unique index do ứng dụng khai báo.

| Bảng | Cột duy nhất | Phạm vi |
|---|---|---|
| `generation_jobs` | `(project_id, type)` | Mỗi dự án có tối đa một công việc cho từng loại. |
| `youtube_accounts` | `user_id` | Mỗi người dùng liên kết tối đa một tài khoản. |
| `youtube_uploads` | `output_id` | Mỗi bản xuất có tối đa một bản ghi tải lên. |
| `provider_cache` | `(provider, type, input_hash)` | Mỗi bộ ba có tối đa một kết quả đã lưu. |
| `script_uploads` | `project_id` | Chỉ áp dụng khi `project_id IS NOT NULL`. Nhiều tệp có thể đang chờ gắn dự án. |
| `project_cleanup_tasks` | `operation_key` | Chỉ áp dụng khi `status = 'pending'`. Nhiều dòng có thể có `operation_key = NULL`. |

Trong 82 chỉ mục có 31 chỉ mục cho PK, 5 cho ràng buộc `UNIQUE`, 6 unique index ở trên và 40 chỉ mục thường. Hai chỉ mục GIN hỗ trợ truy vấn nội dung JSONB trên `projects.params` và `assets.meta`. Catalog không có ràng buộc `CHECK` cấp bảng. Các cột như `mode` và `status` dùng kiểu chuỗi.

PostgreSQL bật và ép áp dụng bảo mật theo dòng (`ENABLE` và `FORCE ROW LEVEL SECURITY`) trên `projects`, `settings`, `api_keys`, `assets`, `outputs` và `upload_sessions`. Điều kiện truy cập cụ thể phụ thuộc vào policy của bảng và ngữ cảnh người dùng của giao dịch. [Chính sách RLS](../../backend/src/db/rlsPolicies.sql) · [Ngữ cảnh giao dịch trong backend](../../backend/src/db/query.js)

## Thuộc tính và chỉ mục theo từng bảng

**Cách đọc.** `PK` là khóa chính, `FK` là khóa ngoại, `UQ` là ràng buộc duy nhất. Cột “Cho phép NULL” phản ánh trực tiếp `NOT NULL` của PostgreSQL. Dấu `—` ở cột mặc định nghĩa là catalog không có biểu thức mặc định. `CURRENT_TIMESTAMP` là thời điểm của giao dịch khi chèn dòng. `TIMESTAMPTZ` là kiểu thời điểm có múi giờ. Tên cột đi theo thứ tự trong database.

### users

Tài khoản người dùng, thông tin đăng nhập, vai trò và số dư credit.

**13 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh người dùng. |
| `email` | `VARCHAR(255)` | Không | — | UQ | Địa chỉ email. |
| `password` | `TEXT` | Không | — | — | Giá trị băm bcrypt của mật khẩu. |
| `role` | `VARCHAR(32)` | Không | `'user'` | — | Vai trò của người dùng. |
| `name` | `VARCHAR(255)` | Có | `''` | — | Tên hiển thị của người dùng. |
| `credits` | `INTEGER` | Có | `0` | — | Số credit của tài khoản. |
| `email_verified` | `BOOLEAN` | Có | `false` | — | Trạng thái xác minh địa chỉ email. |
| `refresh_token` | `TEXT` | Có | — | — | Dấu băm SHA-256 của refresh token hiện hành. |
| `refresh_expires` | `TIMESTAMPTZ` | Có | — | — | Hạn hiệu lực của refresh token đang lưu. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `updated_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm cập nhật. |
| `google_id` | `VARCHAR(128)` | Có | — | — | Định danh người dùng từ Google. |
| `avatar` | `TEXT` | Có | — | — | Ảnh đại diện của người dùng. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `users_email_key` | Ràng buộc UNIQUE · BTREE | `email` | — |
| `users_pkey` | PK · BTREE | `id` | — |

### settings

Cấu hình tạo video và lựa chọn nhà cung cấp theo người dùng.

**16 cột.** Khóa chính `(user_id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `user_id` | `VARCHAR(64)` | Không | — | PK, FK → `users.id` | Định danh người dùng liên quan. |
| `default_language` | `VARCHAR(16)` | Có | `'vi'` | — | Ngôn ngữ mặc định. |
| `default_style` | `VARCHAR(64)` | Có | `'cinematic'` | — | Phong cách mặc định. |
| `default_duration` | `INTEGER` | Có | `60` | — | Thời lượng video mặc định, theo giây. |
| `max_retries` | `INTEGER` | Có | `3` | — | Số lần thử lại tối đa theo cấu hình người dùng. |
| `auto_upload_youtube` | `BOOLEAN` | Có | `false` | — | Tùy chọn tự động tải bản xuất lên YouTube. |
| `notify_on_complete` | `BOOLEAN` | Có | `true` | — | Tùy chọn thông báo khi hoàn thành. |
| `active_llm_provider` | `VARCHAR(64)` | Có | `'gemini'` | — | Nhà cung cấp mô hình ngôn ngữ được chọn. |
| `active_image_provider` | `VARCHAR(64)` | Có | `'slide'` | — | Nhà cung cấp ảnh được chọn. |
| `active_video_provider` | `VARCHAR(64)` | Có | `''` | — | Nhà cung cấp video được chọn. |
| `active_voice_provider` | `VARCHAR(64)` | Có | `'edge_tts'` | — | Nhà cung cấp giọng nói được chọn. |
| `active_subtitle_provider` | `VARCHAR(64)` | Có | `'whisper'` | — | Nhà cung cấp phụ đề được chọn. |
| `active_translate_provider` | `VARCHAR(64)` | Có | `'google_translate'` | — | Nhà cung cấp dịch được chọn. |
| `voice_provider` | `VARCHAR(64)` | Có | `'edge_tts'` | — | Nhà cung cấp giọng nói trong cấu hình người dùng. |
| `aspect_ratio` | `VARCHAR(16)` | Có | `'16:9'` | — | Tỷ lệ khung hình video. |
| `default_subtitle_style` | `JSONB` | Có | — | — | Cấu hình hiển thị phụ đề mặc định. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `settings_pkey` | PK · BTREE | `user_id` | — |

### api_keys

Khóa API của người dùng theo nhà cung cấp, hạng dịch vụ và thứ tự ưu tiên.

**10 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Định danh người dùng liên quan. |
| `provider` | `VARCHAR(64)` | Không | — | — | Nhà cung cấp dịch vụ. |
| `label` | `VARCHAR(128)` | Có | — | — | Nhãn hiển thị của khóa API. |
| `encrypted_key` | `TEXT` | Có | — | — | Giá trị khóa API đã mã hóa. |
| `is_active` | `BOOLEAN` | Có | `true` | — | Trạng thái kích hoạt khóa API. |
| `tier` | `VARCHAR(32)` | Có | `'free'` | — | Hạng dịch vụ của nhà cung cấp. |
| `priority` | `INTEGER` | Có | `0` | — | Thứ tự dùng khóa API. Số nhỏ hơn được xét trước. |
| `last_used_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm sử dụng khóa gần nhất. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `api_keys_pkey` | PK · BTREE | `id` | — |
| `idx_api_keys_user` | Chỉ mục thường · BTREE | `user_id` | — |

### email_otps

Mã xác thực qua email, mục đích, hạn dùng và số lần thử.

**9 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `email` | `VARCHAR(255)` | Không | — | — | Địa chỉ email. |
| `otp_hash` | `TEXT` | Không | — | — | Dấu băm của mã OTP. |
| `purpose` | `VARCHAR(64)` | Có | `'login'` | — | Mục đích xác minh email. |
| `expires_at` | `TIMESTAMPTZ` | Không | — | — | Thời điểm hết hạn. |
| `attempts` | `INTEGER` | Có | `0` | — | Số lần đã thử. |
| `max_attempts` | `INTEGER` | Có | `5` | — | Số lần thử tối đa của mã OTP. |
| `used` | `BOOLEAN` | Có | `false` | — | Trạng thái đã sử dụng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `email_otps_pkey` | PK · BTREE | `id` | — |
| `idx_email_otps_email_used` | Chỉ mục thường · BTREE | `email, used` | — |

### reset_tokens

Yêu cầu đặt lại mật khẩu qua email và hạn hiệu lực của token.

**6 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `BIGINT` | Không | `nextval('reset_tokens_id_seq'::regclass)` | PK | Số thứ tự tự tăng của yêu cầu đặt lại mật khẩu. |
| `email` | `VARCHAR(255)` | Không | — | — | Địa chỉ email. |
| `token` | `TEXT` | Không | — | — | Dấu băm SHA-256 của token đặt lại mật khẩu. |
| `expires_at` | `TIMESTAMPTZ` | Không | — | — | Thời điểm hết hạn. |
| `used` | `BOOLEAN` | Có | `false` | — | Trạng thái đã sử dụng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_reset_tokens_email` | Chỉ mục thường · BTREE | `email` | — |
| `reset_tokens_pkey` | PK · BTREE | `id` | — |

### projects

Dự án video, người sở hữu, nguồn đầu vào, tham số và trạng thái thực thi.

**36 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh dự án. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Định danh người dùng liên quan. |
| `mode` | `VARCHAR(32)` | Không | — | — | Chế độ SUMMARY, TRANSLATE_DUB, SCRIPT_TO_VIDEO hoặc MEDIA_COMPOSER. |
| `title` | `VARCHAR(255)` | Không | — | — | Tiêu đề. |
| `status` | `VARCHAR(32)` | Không | `'pending'` | — | Trạng thái của dự án. Backend sử dụng pending, queued, running, completed, failed và cancelled. |
| `language` | `VARCHAR(16)` | Có | `'vi'` | — | Ngôn ngữ. |
| `style` | `VARCHAR(64)` | Có | `'cinematic'` | — | Phong cách của dự án. |
| `target_duration_sec` | `INTEGER` | Có | `60` | — | Thời lượng mục tiêu, theo giây. |
| `aspect_ratio` | `VARCHAR(16)` | Có | `'16:9'` | — | Tỷ lệ khung hình video. |
| `params` | `JSONB` | Có | `'{}'::jsonb` | — | Tham số xử lý riêng của dự án và chế độ video. |
| `source_video_id` | `VARCHAR(64)` | Có | — | — | Định danh video nguồn nếu có. |
| `source_video_key` | `TEXT` | Có | — | — | Khóa lưu trữ của video nguồn. |
| `template_video_key` | `TEXT` | Có | — | — | Khóa lưu trữ của video mẫu. |
| `progress` | `INTEGER` | Có | `0` | — | Phần trăm tiến độ xử lý của dự án. |
| `transcript_version` | `INTEGER` | Có | `0` | — | Số phiên bản bản chép lời. |
| `run_token` | `TEXT` | Có | — | — | Mã nhận diện lượt chạy pipeline. |
| `lease_expires_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hết hạn giữ quyền xử lý của worker. |
| `copyright_acknowledged` | `BOOLEAN` | Có | `false` | — | Trạng thái xác nhận về bản quyền. |
| `copyright_ack_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm người dùng xác nhận về bản quyền. |
| `cancelled_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hủy. |
| `expires_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hết hạn. |
| `video_hash` | `VARCHAR(128)` | Có | — | — | Dấu băm nội dung video. |
| `started_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm bắt đầu xử lý dự án. |
| `last_heartbeat_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm worker báo còn hoạt động gần nhất. |
| `recovery_reason` | `TEXT` | Có | — | — | Lý do khôi phục tiến trình của dự án. |
| `next_cleanup_attempt_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm dự kiến thử dọn tệp tiếp theo. |
| `script_upload_id` | `VARCHAR(64)` | Có | — | — | Định danh tệp kịch bản được gắn với dự án. |
| `script_key` | `TEXT` | Có | — | — | Khóa lưu trữ tệp kịch bản. |
| `script_hash` | `VARCHAR(128)` | Có | — | — | Dấu băm kịch bản. |
| `script_version` | `INTEGER` | Có | `0` | — | Số phiên bản kịch bản. |
| `script_review_required` | `BOOLEAN` | Có | `false` | — | Đánh dấu kịch bản cần duyệt. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `updated_at` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm cập nhật. |
| `source_storage_provider` | `VARCHAR(32)` | Có | `'local'` | — | Dịch vụ lưu trữ video nguồn. |
| `source_cloudinary_public_id` | `TEXT` | Có | — | — | Public ID trên Cloudinary của video nguồn. |
| `source_secure_url` | `TEXT` | Có | — | — | URL HTTPS của video nguồn. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_projects_expires_at` | Chỉ mục thường · BTREE | `expires_at` | — |
| `idx_projects_params_gin` | Chỉ mục thường · GIN | `params` | — |
| `idx_projects_status_heartbeat` | Chỉ mục thường · BTREE | `status, last_heartbeat_at` | — |
| `idx_projects_user` | Chỉ mục thường · BTREE | `user_id` | — |
| `idx_projects_user_status` | Chỉ mục thường · BTREE | `user_id, status` | — |
| `idx_projects_video_hash` | Chỉ mục thường · BTREE | `video_hash` | — |
| `projects_pkey` | PK · BTREE | `id` | — |

### upload_sessions

Phiên tải tệp có thể tiếp tục, lượng dữ liệu đã nhận và vị trí lưu.

**17 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Định danh người dùng liên quan. |
| `filename` | `VARCHAR(255)` | Có | — | — | Tên tệp tải lên. |
| `size` | `BIGINT` | Có | `0` | — | Kích thước dự kiến của tệp tải lên, theo byte. |
| `mime` | `VARCHAR(128)` | Có | — | — | Loại nội dung MIME của tệp. |
| `tmp_path` | `TEXT` | Có | — | — | Đường dẫn tạm trong quá trình tải tệp. |
| `bytes_received` | `BIGINT` | Có | `0` | — | Số byte đã nhận trong phiên tải lên. |
| `status` | `VARCHAR(32)` | Có | `'pending'` | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `storage_key` | `TEXT` | Có | — | — | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `video_hash` | `VARCHAR(128)` | Có | — | — | Dấu băm nội dung video. |
| `last_activity_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hoạt động gần nhất của phiên tải lên. |
| `expires_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hết hạn. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `storage_provider` | `VARCHAR(32)` | Có | `'local'` | — | Dịch vụ lưu trữ tệp. |
| `cloudinary_asset_id` | `VARCHAR(128)` | Có | — | — | Định danh asset do Cloudinary cấp. |
| `cloudinary_public_id` | `TEXT` | Có | — | — | Định danh public ID của tài nguyên trên Cloudinary. |
| `secure_url` | `TEXT` | Có | — | — | URL HTTPS của tài nguyên. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_upload_sessions_status_expires` | Chỉ mục thường · BTREE | `status, expires_at` | — |
| `upload_sessions_pkey` | PK · BTREE | `id` | — |

### script_uploads

Tệp kịch bản do người dùng tải lên, dấu băm và thời điểm gắn vào dự án.

**12 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Định danh người dùng liên quan. |
| `project_id` | `VARCHAR(64)` | Có | — | — | Định danh dự án liên quan. |
| `filename` | `VARCHAR(255)` | Không | — | — | Tên tệp tải lên. |
| `mime` | `VARCHAR(128)` | Có | — | — | Loại nội dung MIME của tệp. |
| `byte_size` | `BIGINT` | Không | — | — | Kích thước tệp gốc khi tải lên, theo byte. |
| `char_count` | `INTEGER` | Không | — | — | Số điểm mã Unicode trong văn bản kịch bản đã chuẩn hóa. |
| `sha256` | `VARCHAR(128)` | Không | — | — | Dấu băm SHA-256 của văn bản kịch bản đã chuẩn hóa. |
| `storage_key` | `TEXT` | Không | — | — | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `status` | `VARCHAR(32)` | Có | `'ready'` | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `consumed_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm tệp kịch bản được sử dụng cho dự án. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_script_uploads_project` | Unique index · BTREE | `project_id` | `project_id IS NOT NULL` |
| `idx_script_uploads_user_status` | Chỉ mục thường · BTREE | `user_id, status` | — |
| `script_uploads_pkey` | PK · BTREE | `id` | — |

### assets

Tài nguyên của dự án như ảnh, video hoặc tệp media, kèm vị trí lưu, OCR và bản dịch.

**24 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `kind` | `VARCHAR(32)` | Không | — | — | Phân loại tài nguyên. |
| `storage_key` | `TEXT` | Không | — | — | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `meta` | `JSONB` | Có | `'{}'::jsonb` | — | Siêu dữ liệu bổ sung. |
| `duration_sec` | `DOUBLE PRECISION` | Có | — | — | Thời lượng, theo giây. |
| `user_id` | `VARCHAR(64)` | Có | — | — | Người dùng gắn với tài nguyên. Cột có thể để trống. |
| `name` | `VARCHAR(255)` | Có | — | — | Tên hiển thị. |
| `mime_type` | `VARCHAR(128)` | Có | — | — | Loại nội dung MIME của tệp. |
| `byte_size` | `BIGINT` | Có | — | — | Kích thước tệp theo byte. |
| `thumbnail_key` | `TEXT` | Có | — | — | Khóa lưu trữ ảnh thu nhỏ. |
| `ocr_text` | `TEXT` | Có | — | — | Văn bản nhận dạng từ hình ảnh. |
| `ocr_data` | `JSONB` | Có | — | — | Kết quả nhận dạng chữ có cấu trúc. |
| `translation_text` | `TEXT` | Có | — | — | Văn bản đã dịch. |
| `translation_target_lang` | `VARCHAR(16)` | Có | — | — | Ngôn ngữ đích của bản dịch. |
| `order_index` | `INTEGER` | Có | `0` | — | Thứ tự tài nguyên trong dự án. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `storage_provider` | `VARCHAR(32)` | Không | `'local'` | — | Dịch vụ lưu trữ tệp. |
| `cloudinary_asset_id` | `VARCHAR(128)` | Có | — | — | Định danh asset do Cloudinary cấp. |
| `cloudinary_public_id` | `TEXT` | Có | — | — | Định danh public ID của tài nguyên trên Cloudinary. |
| `secure_url` | `TEXT` | Có | — | — | URL HTTPS của tài nguyên. |
| `resource_type` | `VARCHAR(32)` | Có | — | — | Loại tài nguyên lưu trên Cloudinary. |
| `format` | `VARCHAR(32)` | Có | — | — | Định dạng tệp hoặc tài nguyên. |
| `bytes` | `BIGINT` | Có | — | — | Kích thước do dịch vụ lưu trữ trả về, theo byte. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `assets_pkey` | PK · BTREE | `id` | — |
| `idx_assets_cloudinary_public_id` | Chỉ mục thường · BTREE | `cloudinary_public_id` | — |
| `idx_assets_meta_gin` | Chỉ mục thường · GIN | `meta` | — |
| `idx_assets_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `idx_assets_storage_provider` | Chỉ mục thường · BTREE | `storage_provider` | — |

### generation_jobs

Công việc sinh nội dung của pipeline, tiến độ từng loại việc và kết quả.

**13 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh công việc pipeline. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `type` | `VARCHAR(64)` | Không | — | — | Loại công việc trong pipeline. |
| `status` | `VARCHAR(32)` | Không | `'pending'` | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `step` | `VARCHAR(64)` | Có | — | — | Bước xử lý của công việc. |
| `payload` | `JSONB` | Có | — | — | Dữ liệu đầu vào của công việc. |
| `result` | `JSONB` | Có | — | — | Kết quả xử lý đã lưu. |
| `attempts` | `INTEGER` | Có | `0` | — | Số lần đã thử. |
| `progress` | `INTEGER` | Có | `0` | — | Tiến độ thực hiện. |
| `error_message` | `TEXT` | Có | — | — | Thông tin lỗi. |
| `cancelled_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hủy. |
| `next_retry_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm dự kiến thử lại. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `generation_jobs_pkey` | PK · BTREE | `id` | — |
| `idx_generation_jobs_project_type` | Unique index · BTREE | `project_id, type` | — |

### project_idempotency

Ghi nhận yêu cầu tạo dự án theo người dùng và khóa chống tạo trùng.

**6 cột.** Khóa chính `(user_id, idem_key)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `user_id` | `VARCHAR(64)` | Không | — | PK (1/2), FK → `users.id` | Định danh người dùng liên quan. |
| `idem_key` | `VARCHAR(128)` | Không | — | PK (2/2) | Khóa chống tạo trùng do bên gửi yêu cầu cung cấp. |
| `project_id` | `VARCHAR(64)` | Không | — | — | ID của dự án đã tạo cho khóa chống tạo trùng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `expires_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hết hạn. |
| `request_fingerprint` | `VARCHAR(128)` | Có | — | — | Dấu băm của nội dung yêu cầu tạo dự án, dùng so khớp khi gửi lại. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `project_idempotency_pkey` | PK · BTREE | `user_id, idem_key` | — |

### sse_tickets

Vé một lần cho phép người dùng đăng ký luồng sự kiện của một dự án.

**7 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Người dùng được cấp vé. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Dự án có luồng sự kiện tương ứng với vé. |
| `ticket_hash` | `VARCHAR(128)` | Không | — | UQ | Dấu băm của vé đăng ký luồng sự kiện. |
| `expires_at` | `TIMESTAMPTZ` | Không | — | — | Thời điểm hết hạn. |
| `used` | `BOOLEAN` | Có | `false` | — | Trạng thái đã sử dụng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_sse_tickets_expires` | Chỉ mục thường · BTREE | `expires_at` | — |
| `sse_tickets_pkey` | PK · BTREE | `id` | — |
| `sse_tickets_ticket_hash_key` | Ràng buộc UNIQUE · BTREE | `ticket_hash` | — |

### scenes

Các cảnh được phát hiện trong video nguồn, mốc thời gian và ảnh thu nhỏ.

**8 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `source_video_id` | `VARCHAR(64)` | Có | — | — | ID video nguồn được sao chép từ dự án khi phát hiện cảnh. |
| `start_sec` | `DOUBLE PRECISION` | Có | — | — | Thời điểm cảnh bắt đầu trong video nguồn, theo giây. |
| `end_sec` | `DOUBLE PRECISION` | Có | — | — | Thời điểm cảnh kết thúc trong video nguồn, theo giây. |
| `thumbnail_key` | `TEXT` | Có | — | — | Khóa lưu trữ ảnh thu nhỏ. |
| `description` | `TEXT` | Có | — | — | Mô tả. |
| `embedding` | `JSONB` | Có | — | — | Biểu diễn vector của cảnh. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_scenes_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `scenes_pkey` | PK · BTREE | `id` | — |

### script_segments

Các đoạn lời dẫn trong kịch bản cùng cảnh, ảnh, giọng đọc và phụ đề liên quan.

**15 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `index_num` | `INTEGER` | Có | `0` | — | Vị trí của đoạn trong trình tự của dự án. |
| `narration` | `TEXT` | Có | — | — | Nội dung lời dẫn của một đoạn kịch bản. |
| `target_duration_sec` | `DOUBLE PRECISION` | Có | — | — | Thời lượng mục tiêu, theo giây. |
| `scene_refs` | `JSONB` | Có | — | — | Mảng tham chiếu đến cảnh. Phần tử có sceneId và trọng số weight. |
| `voice_audio_id` | `VARCHAR(64)` | Có | — | — | Định danh bản âm thanh lời dẫn. |
| `subtitle_id` | `VARCHAR(64)` | Có | — | — | Định danh phụ đề liên quan. |
| `visual_prompt` | `TEXT` | Có | — | — | Chỉ dẫn tạo ảnh cho đoạn kịch bản. |
| `image_asset_id` | `VARCHAR(64)` | Có | — | — | Định danh ảnh minh họa của đoạn kịch bản. |
| `duration_sec` | `DOUBLE PRECISION` | Có | — | — | Thời lượng, theo giây. |
| `status` | `VARCHAR(32)` | Có | `'pending'` | — | Trạng thái xử lý đoạn kịch bản. |
| `content_hash` | `VARCHAR(128)` | Có | — | — | Dấu băm nội dung đoạn kịch bản. |
| `tts_clip_key` | `VARCHAR(64)` | Có | — | — | Dấu băm của đầu vào TTS dùng để nhận biết clip giọng nói có thể sử dụng lại. |
| `updated_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm cập nhật. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_script_segments_project_order` | Chỉ mục thường · BTREE | `project_id, index_num` | — |
| `script_segments_pkey` | PK · BTREE | `id` | — |

### transcript_segments

Các đoạn lời thoại gốc, bản dịch, mốc thời gian và thông tin chỉnh sửa.

**22 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `index_num` | `INTEGER` | Có | `0` | — | Vị trí của đoạn trong trình tự của dự án. |
| `start_sec` | `DOUBLE PRECISION` | Có | `0` | — | Mốc bắt đầu, theo giây. |
| `end_sec` | `DOUBLE PRECISION` | Có | `0` | — | Mốc kết thúc, theo giây. |
| `text` | `TEXT` | Có | — | — | Lời thoại gốc của đoạn. |
| `speaker` | `VARCHAR(64)` | Có | — | — | Nhãn người nói trong đoạn lời thoại. |
| `language` | `VARCHAR(16)` | Có | — | — | Ngôn ngữ. |
| `translation` | `TEXT` | Có | — | — | Bản dịch của đoạn lời thoại. |
| `tts_audio_id` | `VARCHAR(64)` | Có | — | — | Định danh âm thanh tổng hợp cho đoạn lời thoại. |
| `subtitle_id` | `VARCHAR(64)` | Có | — | — | Định danh phụ đề liên quan. |
| `source` | `VARCHAR(32)` | Có | — | — | Nguồn tạo đoạn lời thoại. |
| `confidence` | `DOUBLE PRECISION` | Có | — | — | Điểm tin cậy của kết quả nhận dạng. |
| `ratio_x` | `DOUBLE PRECISION` | Có | — | — | Tọa độ ngang tương đối trong khung hình. |
| `ratio_y` | `DOUBLE PRECISION` | Có | — | — | Tọa độ dọc tương đối trong khung hình. |
| `ratio_w` | `DOUBLE PRECISION` | Có | — | — | Chiều rộng tương đối của vùng trong khung hình. |
| `ratio_h` | `DOUBLE PRECISION` | Có | — | — | Chiều cao tương đối của vùng trong khung hình. |
| `is_time_manually_adjusted` | `BOOLEAN` | Có | `false` | — | Đánh dấu mốc thời gian đã được chỉnh thủ công. |
| `is_text_manually_edited` | `BOOLEAN` | Có | `false` | — | Đánh dấu lời thoại gốc đã được chỉnh thủ công. |
| `is_translation_manually_edited` | `BOOLEAN` | Có | `false` | — | Đánh dấu bản dịch đã được chỉnh thủ công. |
| `wpm_warning` | `TEXT` | Có | — | — | Cảnh báo tốc độ đọc tính theo số từ mỗi phút. |
| `tts_clip_key` | `VARCHAR(64)` | Có | — | — | Dấu băm của đầu vào TTS dùng để nhận biết clip giọng nói có thể sử dụng lại. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_transcript_segments_project` | Chỉ mục thường · BTREE | `project_id, index_num` | — |
| `transcript_segments_pkey` | PK · BTREE | `id` | — |

### style_presets

Các phong cách dịch, mã tra cứu và chỉ dẫn cho mô hình.

**6 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `slug` | `VARCHAR(64)` | Không | — | UQ | Mã phong cách dùng để tra cứu. |
| `name` | `VARCHAR(255)` | Không | — | — | Tên hiển thị. |
| `description` | `TEXT` | Có | — | — | Mô tả. |
| `system_prompt` | `TEXT` | Có | — | — | Chỉ dẫn hệ thống cho mô hình dịch. |
| `is_system` | `BOOLEAN` | Có | `true` | — | Đánh dấu phong cách do hệ thống cung cấp. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `style_presets_pkey` | PK · BTREE | `id` | — |
| `style_presets_slug_key` | Ràng buộc UNIQUE · BTREE | `slug` | — |

### project_glossaries

Các cặp thuật ngữ nguồn và đích của từng dự án.

**7 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `source_term` | `VARCHAR(255)` | Không | — | — | Thuật ngữ trong ngôn ngữ nguồn. |
| `target_term` | `VARCHAR(255)` | Không | — | — | Thuật ngữ trong ngôn ngữ đích. |
| `case_sensitive` | `BOOLEAN` | Có | `false` | — | Có phân biệt chữ hoa và chữ thường khi đối chiếu thuật ngữ. |
| `note` | `TEXT` | Có | — | — | Ghi chú về cặp thuật ngữ. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_glossaries_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `project_glossaries_pkey` | PK · BTREE | `id` | — |

### timeline_tracks

Các track của timeline cùng thứ tự, trạng thái khóa và âm lượng.

**9 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `track_type` | `VARCHAR(32)` | Không | — | — | Loại track trên timeline. |
| `name` | `VARCHAR(255)` | Không | — | — | Tên hiển thị. |
| `order_index` | `INTEGER` | Có | `0` | — | Thứ tự sắp xếp trong dự án. |
| `muted` | `BOOLEAN` | Có | `false` | — | Trạng thái tắt tiếng của track. |
| `volume` | `DOUBLE PRECISION` | Có | `1.0` | — | Hệ số âm lượng. |
| `locked` | `BOOLEAN` | Có | `false` | — | Trạng thái khóa track. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_timeline_tracks_project` | Chỉ mục thường · BTREE | `project_id, order_index` | — |
| `timeline_tracks_pkey` | PK · BTREE | `id` | — |

### timeline_clips

Các clip đặt trên timeline cùng vị trí, khoảng cắt nguồn, tốc độ và chuyển cảnh.

**21 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `order_index` | `INTEGER` | Có | `0` | — | Thứ tự sắp xếp trong dự án. |
| `source_type` | `VARCHAR(32)` | Có | — | — | Loại nguồn mà clip sử dụng. |
| `ref_id` | `VARCHAR(64)` | Có | — | — | Định danh nguồn của clip, tùy theo luồng dựng. |
| `in_sec` | `DOUBLE PRECISION` | Có | — | — | Điểm bắt đầu lấy nội dung trong tệp nguồn, theo giây. |
| `out_sec` | `DOUBLE PRECISION` | Có | — | — | Điểm kết thúc lấy nội dung trong tệp nguồn, theo giây. |
| `speed` | `DOUBLE PRECISION` | Có | `1.0` | — | Hệ số tốc độ phát của clip. |
| `transition_in` | `VARCHAR(64)` | Có | — | — | Kiểu chuyển cảnh ở đầu clip. |
| `transition_out` | `VARCHAR(64)` | Có | — | — | Kiểu chuyển cảnh ở cuối clip. |
| `voice_audio_id` | `VARCHAR(64)` | Có | — | — | Định danh bản âm thanh lời dẫn. |
| `start_at_sec` | `DOUBLE PRECISION` | Có | — | — | Thời điểm clip bắt đầu trên timeline đầu ra, theo giây. |
| `track_id` | `VARCHAR(64)` | Có | — | FK → `timeline_tracks.id` | Định danh track chứa clip. |
| `clip_type` | `VARCHAR(32)` | Có | — | — | Loại clip trong timeline. |
| `asset_id` | `VARCHAR(64)` | Có | — | — | Định danh tài nguyên media của clip. |
| `text_content` | `TEXT` | Có | — | — | Văn bản hiển thị của clip. |
| `style_json` | `JSONB` | Có | — | — | Cấu hình trình bày clip. |
| `volume` | `DOUBLE PRECISION` | Có | `1.0` | — | Hệ số âm lượng. |
| `fade_in_sec` | `DOUBLE PRECISION` | Có | `0` | — | Thời lượng hiệu ứng tăng dần ở đầu clip, theo giây. |
| `fade_out_sec` | `DOUBLE PRECISION` | Có | `0` | — | Thời lượng hiệu ứng giảm dần ở cuối clip, theo giây. |
| `meta` | `JSONB` | Có | — | — | Siêu dữ liệu bổ sung. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_timeline_clips_project_order` | Chỉ mục thường · BTREE | `project_id, order_index` | — |
| `timeline_clips_pkey` | PK · BTREE | `id` | — |

### audios

Các tệp âm thanh của dự án, thời lượng và nhà cung cấp tạo âm thanh.

**13 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `kind` | `VARCHAR(32)` | Có | — | — | Phân loại tài nguyên. |
| `storage_key` | `TEXT` | Có | — | — | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `duration_sec` | `DOUBLE PRECISION` | Có | — | — | Thời lượng, theo giây. |
| `provider` | `VARCHAR(64)` | Có | — | — | Nhà cung cấp dịch vụ. |
| `storage_provider` | `VARCHAR(32)` | Không | `'local'` | — | Dịch vụ lưu trữ tệp. |
| `cloudinary_asset_id` | `VARCHAR(128)` | Có | — | — | Định danh asset do Cloudinary cấp. |
| `cloudinary_public_id` | `TEXT` | Có | — | — | Định danh public ID của tài nguyên trên Cloudinary. |
| `secure_url` | `TEXT` | Có | — | — | URL HTTPS của tài nguyên. |
| `resource_type` | `VARCHAR(32)` | Có | — | — | Loại tài nguyên lưu trên Cloudinary. |
| `format` | `VARCHAR(32)` | Có | — | — | Định dạng tệp hoặc tài nguyên. |
| `bytes` | `BIGINT` | Có | — | — | Kích thước tài nguyên trong siêu dữ liệu lưu trữ, theo byte. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `audios_pkey` | PK · BTREE | `id` | — |
| `idx_audios_cloudinary_public_id` | Chỉ mục thường · BTREE | `cloudinary_public_id` | — |
| `idx_audios_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `idx_audios_storage_provider` | Chỉ mục thường · BTREE | `storage_provider` | — |

### subtitles

Bộ phụ đề của dự án, nội dung cue theo thời gian và vị trí tệp phụ đề.

**13 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `format` | `VARCHAR(16)` | Có | `'srt'` | — | Định dạng phụ đề. DDL ban đầu đã tạo cột VARCHAR(16). |
| `language` | `VARCHAR(16)` | Có | `'vi'` | — | Ngôn ngữ. |
| `storage_key` | `TEXT` | Có | — | — | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `cues` | `JSONB` | Có | — | — | Danh sách mục phụ đề cùng mốc thời gian và nội dung. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `storage_provider` | `VARCHAR(32)` | Không | `'local'` | — | Dịch vụ lưu trữ tệp. |
| `cloudinary_asset_id` | `VARCHAR(128)` | Có | — | — | Định danh asset do Cloudinary cấp. |
| `cloudinary_public_id` | `TEXT` | Có | — | — | Định danh public ID của tài nguyên trên Cloudinary. |
| `secure_url` | `TEXT` | Có | — | — | URL HTTPS của tài nguyên. |
| `resource_type` | `VARCHAR(32)` | Có | — | — | Loại tài nguyên lưu trên Cloudinary. |
| `bytes` | `BIGINT` | Có | — | — | Kích thước tài nguyên trong siêu dữ liệu lưu trữ, theo byte. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_subtitles_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `idx_subtitles_storage_provider` | Chỉ mục thường · BTREE | `storage_provider` | — |
| `subtitles_pkey` | PK · BTREE | `id` | — |

### outputs

Các bản xuất video của dự án cùng phiên bản nội dung, vị trí tệp và ảnh thu nhỏ.

**19 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | FK → `projects.id` | Định danh dự án liên quan. |
| `storage_key` | `TEXT` | Có | — | — | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `status` | `VARCHAR(32)` | Có | `'success'` | — | Trạng thái của bản xuất video. |
| `duration_sec` | `DOUBLE PRECISION` | Có | — | — | Thời lượng, theo giây. |
| `thumbnail_key` | `TEXT` | Có | — | — | Khóa lưu trữ ảnh thu nhỏ. |
| `transcript_version` | `INTEGER` | Có | — | — | Phiên bản bản chép lời tại thời điểm tạo bản xuất. |
| `script_version` | `INTEGER` | Có | — | — | Phiên bản kịch bản tại thời điểm tạo bản xuất. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `storage_provider` | `VARCHAR(32)` | Không | `'local'` | — | Dịch vụ lưu trữ tệp. |
| `cloudinary_asset_id` | `VARCHAR(128)` | Có | — | — | Định danh asset do Cloudinary cấp. |
| `cloudinary_public_id` | `TEXT` | Có | — | — | Định danh public ID của tài nguyên trên Cloudinary. |
| `secure_url` | `TEXT` | Có | — | — | URL HTTPS của tài nguyên. |
| `resource_type` | `VARCHAR(32)` | Có | — | — | Loại tài nguyên lưu trên Cloudinary. |
| `format` | `VARCHAR(32)` | Có | — | — | Định dạng tệp hoặc tài nguyên. |
| `bytes` | `BIGINT` | Có | — | — | Kích thước tài nguyên trong siêu dữ liệu lưu trữ, theo byte. |
| `thumbnail_storage_provider` | `VARCHAR(32)` | Có | `'local'` | — | Dịch vụ lưu trữ ảnh thu nhỏ. |
| `thumbnail_cloudinary_public_id` | `TEXT` | Có | — | — | Public ID trên Cloudinary của ảnh thu nhỏ. |
| `thumbnail_secure_url` | `TEXT` | Có | — | — | URL HTTPS của ảnh thu nhỏ. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_outputs_cloudinary_public_id` | Chỉ mục thường · BTREE | `cloudinary_public_id` | — |
| `idx_outputs_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `idx_outputs_script_version` | Chỉ mục thường · BTREE | `project_id, script_version` | — |
| `idx_outputs_storage_provider` | Chỉ mục thường · BTREE | `storage_provider` | — |
| `outputs_pkey` | PK · BTREE | `id` | — |

### youtube_accounts

Tài khoản YouTube liên kết với người dùng và thông tin cấp quyền.

**11 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Định danh người dùng liên quan. |
| `channel_id` | `VARCHAR(128)` | Có | — | — | Mã kênh YouTube. |
| `channel_title` | `VARCHAR(255)` | Có | — | — | Tên kênh YouTube. |
| `access_token_enc` | `TEXT` | Có | — | — | Access token YouTube đã mã hóa. |
| `refresh_token_enc` | `TEXT` | Có | — | — | Refresh token YouTube đã mã hóa. |
| `token_expires_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm access token hết hạn. |
| `scopes` | `TEXT` | Có | — | — | Các phạm vi quyền OAuth. |
| `status` | `VARCHAR(32)` | Có | `'connected'` | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `connected_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm kết nối tài khoản YouTube. |
| `updated_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm cập nhật. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_youtube_accounts_user` | Unique index · BTREE | `user_id` | — |
| `youtube_accounts_pkey` | PK · BTREE | `id` | — |

### youtube_oauth_states

Trạng thái tạm thời của quy trình OAuth khi kết nối tài khoản YouTube.

**8 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `state_hash` | `VARCHAR(128)` | Không | — | UQ | Dấu băm của tham số state trong luồng OAuth. |
| `user_id` | `VARCHAR(64)` | Không | — | FK → `users.id` | Định danh người dùng liên quan. |
| `code_verifier_enc` | `TEXT` | Không | — | — | Giá trị xác minh PKCE đã mã hóa trong luồng OAuth. |
| `redirect_to` | `TEXT` | Không | — | — | Đích chuyển hướng sau quy trình cấp quyền. |
| `expires_at` | `TIMESTAMPTZ` | Không | — | — | Thời điểm hết hạn. |
| `used_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm sử dụng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_youtube_oauth_states_expiry` | Chỉ mục thường · BTREE | `expires_at` | — |
| `youtube_oauth_states_pkey` | PK · BTREE | `id` | — |
| `youtube_oauth_states_state_hash_key` | Ràng buộc UNIQUE · BTREE | `state_hash` | — |

### youtube_uploads

Lần xuất bản một bản video lên YouTube, thông tin video, tiến độ và trạng thái xử lý.

**27 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `output_id` | `VARCHAR(64)` | Không | — | FK → `outputs.id` | Định danh bản video xuất được đăng lên YouTube. |
| `project_id` | `VARCHAR(64)` | Có | — | — | ID dự án lấy từ bản xuất khi tạo lần tải lên. |
| `account_id` | `VARCHAR(64)` | Có | — | — | ID tài khoản YouTube được chọn khi xuất bản. |
| `status` | `VARCHAR(32)` | Có | `'pending'` | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `youtube_video_id` | `VARCHAR(64)` | Có | — | — | Mã video do YouTube cấp. |
| `privacy` | `VARCHAR(32)` | Có | `'private'` | — | Chế độ hiển thị của video YouTube. |
| `error_message` | `TEXT` | Có | — | — | Thông tin lỗi. |
| `title` | `VARCHAR(255)` | Có | — | — | Tiêu đề. |
| `description` | `TEXT` | Có | — | — | Mô tả. |
| `tags` | `TEXT` | Có | — | — | Các thẻ gắn với video YouTube. |
| `category_id` | `VARCHAR(32)` | Có | — | — | Mã danh mục video trên YouTube. |
| `progress` | `INTEGER` | Có | `0` | — | Phần trăm tiến độ xuất bản, bao gồm bước tải lên và xử lý phía YouTube. |
| `youtube_url` | `TEXT` | Có | — | — | URL xem video trên YouTube. |
| `processing_status` | `VARCHAR(64)` | Có | — | — | Trạng thái xử lý video phía YouTube. |
| `error_code` | `VARCHAR(64)` | Có | — | — | Mã lỗi. |
| `attempts` | `INTEGER` | Có | `0` | — | Số lần đã thử. |
| `next_retry_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm dự kiến thử lại. |
| `lease_expires_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hết hạn giữ quyền xử lý của worker. |
| `claimed_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm worker nhận xử lý tác vụ. |
| `upload_session_uri` | `TEXT` | Có | — | — | URI của phiên tải lên YouTube có thể tiếp tục. |
| `bytes_sent` | `BIGINT` | Có | `0` | — | Số byte đã gửi tới YouTube. |
| `processing_attempts` | `INTEGER` | Có | `0` | — | Số lần theo dõi xử lý video phía YouTube. |
| `cancelled_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hủy. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `updated_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm cập nhật. |
| `completed_at` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hoàn thành. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_youtube_uploads_due` | Chỉ mục thường · BTREE | `status, next_retry_at` | — |
| `idx_youtube_uploads_output` | Unique index · BTREE | `output_id` | — |
| `idx_youtube_uploads_project` | Chỉ mục thường · BTREE | `project_id, created_date` | — |
| `youtube_uploads_pkey` | PK · BTREE | `id` | — |

### provider_logs

Nhật ký gọi dịch vụ bên ngoài, số token, chi phí, thời gian và kết quả.

**13 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Có | — | FK → `projects.id` | Định danh dự án liên quan. |
| `job_id` | `VARCHAR(64)` | Có | — | — | Định danh công việc pipeline gắn với lần gọi dịch vụ. |
| `provider` | `VARCHAR(64)` | Có | — | — | Nhà cung cấp dịch vụ. |
| `type` | `VARCHAR(64)` | Có | — | — | Loại dịch vụ được gọi. |
| `model` | `VARCHAR(64)` | Có | — | — | Tên mô hình xử lý. |
| `tokens_in` | `INTEGER` | Có | — | — | Số token đầu vào. |
| `tokens_out` | `INTEGER` | Có | — | — | Số token đầu ra. |
| `cost_usd` | `DOUBLE PRECISION` | Có | — | — | Chi phí của lần gọi, tính bằng USD. |
| `duration_ms` | `INTEGER` | Có | — | — | Thời gian gọi dịch vụ, theo mili giây. |
| `status` | `VARCHAR(32)` | Có | — | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `error_message` | `TEXT` | Có | — | — | Thông tin lỗi. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_provider_logs_created_date` | Chỉ mục thường · BTREE | `created_date` | — |
| `idx_provider_logs_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `provider_logs_pkey` | PK · BTREE | `id` | — |

### provider_rate_limits

Hạn mức gọi dịch vụ theo nhà cung cấp, hạng và người dùng khi áp dụng.

**7 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `provider` | `VARCHAR(64)` | Không | — | — | Nhà cung cấp dịch vụ. |
| `tier` | `VARCHAR(32)` | Có | `'free'` | — | Hạng dịch vụ của nhà cung cấp. |
| `requests_per_minute` | `INTEGER` | Có | `10` | — | Hạn mức số yêu cầu mỗi phút. |
| `requests_per_day` | `INTEGER` | Có | — | — | Hạn mức số yêu cầu mỗi ngày. |
| `concurrency` | `INTEGER` | Có | `1` | — | Số yêu cầu đồng thời theo cấu hình hạn mức. |
| `user_id` | `VARCHAR(64)` | Có | — | — | Người dùng áp dụng hạn mức. NULL được dùng cho cấu hình chung. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `provider_rate_limits_pkey` | PK · BTREE | `id` | — |

### provider_cache

Kết quả dịch vụ được lưu lại theo nhà cung cấp, loại yêu cầu và dấu băm đầu vào.

**7 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `provider` | `VARCHAR(64)` | Không | — | — | Nhà cung cấp dịch vụ. |
| `type` | `VARCHAR(64)` | Không | — | — | Loại kết quả dịch vụ cần lưu lại. |
| `input_hash` | `VARCHAR(128)` | Không | — | — | Dấu băm đầu vào dùng tra cứu kết quả đã lưu. |
| `result` | `JSONB` | Có | — | — | Kết quả xử lý đã lưu. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `expires_date` | `TIMESTAMPTZ` | Có | — | — | Thời điểm hết hạn của bản ghi cache. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_provider_cache_hash` | Unique index · BTREE | `provider, type, input_hash` | — |
| `idx_provider_cache_input` | Chỉ mục thường · BTREE | `input_hash` | — |
| `provider_cache_pkey` | PK · BTREE | `id` | — |

### cloudinary_assets

Danh mục ánh xạ khóa lưu trữ của ứng dụng sang tài nguyên Cloudinary.

**16 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `storage_key` | `TEXT` | Không | — | UQ | Khóa mà ứng dụng dùng để tìm tệp trong hệ thống lưu trữ. |
| `storage_provider` | `VARCHAR(32)` | Không | `'cloudinary'` | — | Dịch vụ lưu trữ tệp. |
| `cloudinary_asset_id` | `VARCHAR(128)` | Có | — | — | Định danh asset do Cloudinary cấp. |
| `cloudinary_public_id` | `TEXT` | Không | — | — | Định danh public ID của tài nguyên trên Cloudinary. |
| `secure_url` | `TEXT` | Không | — | — | URL HTTPS của tài nguyên. |
| `resource_type` | `VARCHAR(32)` | Không | — | — | Loại tài nguyên lưu trên Cloudinary. |
| `format` | `VARCHAR(32)` | Có | — | — | Định dạng tệp hoặc tài nguyên. |
| `bytes` | `BIGINT` | Có | — | — | Kích thước tài nguyên trong siêu dữ liệu lưu trữ, theo byte. |
| `checksum_sha256` | `VARCHAR(64)` | Có | — | — | Dấu băm SHA-256 dùng để đối chiếu nội dung tệp. |
| `entity_type` | `VARCHAR(64)` | Có | — | — | Loại thực thể ứng dụng gắn với tệp. |
| `entity_id` | `VARCHAR(64)` | Có | — | — | Định danh bản ghi ứng dụng gắn với tệp. |
| `project_id` | `VARCHAR(64)` | Có | — | — | Định danh dự án liên quan. |
| `metadata` | `JSONB` | Có | `'{}'::jsonb` | — | Siêu dữ liệu bổ sung của tài nguyên. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `updated_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm cập nhật. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `cloudinary_assets_pkey` | PK · BTREE | `id` | — |
| `cloudinary_assets_storage_key_key` | Ràng buộc UNIQUE · BTREE | `storage_key` | — |
| `idx_cloudinary_assets_project` | Chỉ mục thường · BTREE | `project_id` | — |
| `idx_cloudinary_assets_public_id` | Chỉ mục thường · BTREE | `cloudinary_public_id` | — |

### project_cleanup_tasks

Hàng đợi dọn tệp, giữ các khóa lưu trữ sau khi dự án bị xóa.

**11 cột.** Khóa chính `(id)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `id` | `VARCHAR(64)` | Không | — | PK | Định danh bản ghi. |
| `project_id` | `VARCHAR(64)` | Không | — | — | ID dự án cần dọn tệp, có thể vẫn còn sau khi dự án đã bị xóa. |
| `keys_json` | `JSONB` | Không | — | — | Danh sách khóa lưu trữ cần dọn. |
| `status` | `VARCHAR(32)` | Không | `'pending'` | — | Trạng thái của bản ghi trong quy trình tương ứng. |
| `attempts` | `INTEGER` | Không | `0` | — | Số lần đã thử. |
| `next_attempt_at` | `TIMESTAMPTZ` | Không | — | — | Thời điểm được phép thực hiện tác vụ tiếp theo. |
| `last_error` | `TEXT` | Có | — | — | Lỗi gần nhất được ghi nhận. |
| `operation` | `VARCHAR(64)` | Có | `'PROJECT_DELETE'` | — | Loại thao tác tạo yêu cầu dọn tệp. |
| `operation_key` | `VARCHAR(128)` | Có | — | — | Khóa nhận diện thao tác dọn tệp để tránh lên lịch trùng. |
| `created_date` | `TIMESTAMPTZ` | Có | `CURRENT_TIMESTAMP` | — | Thời điểm tạo bản ghi. |
| `updated_date` | `TIMESTAMPTZ` | Có | — | — | Thời điểm cập nhật. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `idx_cleanup_tasks_active_unique` | Unique index · BTREE | `operation_key` | `status = 'pending'` |
| `idx_cleanup_tasks_due` | Chỉ mục thường · BTREE | `status, next_attempt_at` | — |
| `project_cleanup_tasks_pkey` | PK · BTREE | `id` | — |

### schema_migrations

Các phiên bản thay đổi schema mà backend đã áp dụng.

**2 cột.** Khóa chính `(version)`.

| Thuộc tính | Kiểu PostgreSQL | Cho phép NULL | Mặc định | Khóa | Ý nghĩa |
|---|---|---|---|---|---|
| `version` | `VARCHAR(255)` | Không | — | PK | Mã phiên bản migration. |
| `applied_at` | `TIMESTAMPTZ` | Không | `CURRENT_TIMESTAMP` | — | Thời điểm áp dụng migration. |

**Chỉ mục**

| Tên | Loại | Cột theo thứ tự | Điều kiện |
|---|---|---|---|
| `schema_migrations_pkey` | PK · BTREE | `version` | — |
