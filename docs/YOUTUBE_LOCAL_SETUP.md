# Kết nối & xuất bản YouTube (local dev)

Luồng đã triển khai: `Settings` → Google OAuth (PKCE) → `Outputs` / `ProjectDetail` → outbox worker → YouTube. Không cần Redis cho worker này (dùng bảng `youtube_uploads`).

## 1. Google Cloud (làm 1 lần)

1. Tạo project tại https://console.cloud.google.com/projectcreate.
2. APIs & Services → Library → enable **YouTube Data API v3**.
3. OAuth consent screen: User Type **External**, trạng thái **Testing**, thêm chính tài khoản dùng để test vào **Test users**.
4. Scopes: `https://www.googleapis.com/auth/youtube.upload` và `https://www.googleapis.com/auth/youtube.readonly`.
5. Credentials → OAuth client ID → **Web application**. Authorized redirect URI:
   `http://localhost:3001/api/v1/youtube/oauth/callback`
6. Copy Client ID / Client secret — chỉ đưa vào `backend/.env`, không commit.

## 2. Env local (`backend/.env`)

```env
YOUTUBE_CLIENT_ID=...
YOUTUBE_CLIENT_SECRET=...
YOUTUBE_REDIRECT_URI=http://localhost:3001/api/v1/youtube/oauth/callback
FRONTEND_URL=http://localhost:5173
```

Giữ nguyên `MASTER_KEY` (token access/refresh mã hoá AES-256-GCM). Kiểm tra: chạy backend, gọi `POST /api/v1/youtube/oauth/start` với Bearer token → nhận `authorizationUrl`.

## 3. Kiểm chứng end-to-end

| # | Thao tác | Kết quả mong đợi |
|---|---|---|
| 1 | `/settings` → Kết nối kênh YouTube → consent | Trở lại `/settings?youtube=connected`, hiện tên + channel ID |
| 2 | Ngắt kết nối → kết nối lại | Vẫn hiện đúng kênh (upsert `youtube_accounts`) |
| 3 | `/outputs` → chọn output completed → xuất bản `private`, tick xác nhận | 202; badge `queued → uploading → processing → completed`; link YouTube mở được |
| 4 | Xếp hàng rồi bấm huỷ | Trạng thái `cancelled` |
| 5 | `DELETE /youtube/account` lúc còn upload active | 409 `YOUTUBE_UPLOAD_ACTIVE` |

## 4. Troubleshooting

| Triệu chứng | Nguyên nhân / xử lý |
|---|---|
| `YOUTUBE_NOT_CONFIGURED` (503) | Thiếu 3 biến env trong `backend/.env`; restart backend sau khi sửa |
| `YOUTUBE_REAUTH_REQUIRED` | Refresh token bị thu hồi hoặc app Testing quá hạn → ngắt/kết nối lại |
| `invalid_state` | State hết hạn (10 phút), đã dùng, hoặc mở callback 2 lần → bấm kết nối lại |
| `YOUTUBE_QUOTA_EXCEEDED` | Vượt hạn mức 10.000 units/ngày (~1.600 units/lần upload) → đợi reset hoặc xin tăng quota |
| `scope_missing` | Chưa cấp `youtube.upload` trên màn hình consent → reconnect, tick đủ scope |
| Refresh token hết hạn sau ~7 ngày | OAuth app ở chế độ Testing; verify app nếu cần dùng lâu dài |

## 5. Video dài 1-2 tiếng (1080p)

YouTube chỉ cho phép video >15 phút nếu kênh đã xác minh. Mỗi người dùng kết nối kênh của mình cần tự xác minh tại https://www.youtube.com/verify (hoặc YouTube Studio → Check for verification). Nếu chưa xác minh, video có thể bị xoá sau khi upload — giao diện sẽ hiện cảnh báo khi output dài hơn 900 giây.

Worker upload đã được tinh chỉnh cho file 1-4GB:

| Biến env | Mặc định | Ý nghĩa |
|---|---|---|
| `YOUTUBE_UPLOAD_CHUNK_TIMEOUT_MS` | `300000` | Timeout cho mỗi chunk resumable (5 phút) |
| `YOUTUBE_MAX_PROCESSING_POLLS` | `480` | Số lần poll processing (30s/lần ≈ 4 giờ) |

Nếu mạng đứt hoặc server restart, worker đọc `bytes_sent` và tiếp tục từ byte đã gửi; `lease_expires_at` được gia hạn sau mỗi chunk nên upload dài không bị worker khác giành claim. Trạng thái có thể theo dõi qua `GET /api/v1/outputs/:id/youtube`.
