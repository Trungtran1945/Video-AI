# VieNeu-TTS trong Video_AI — hướng dẫn khởi động

VieNeu-TTS ([pnnbao97/VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS), v3 Turbo, Apache-2.0)
là engine giọng đọc tiếng Việt **chạy local** dưới dạng sidecar Python riêng, phục vụ API
tương thích OpenAI (`POST /v1/audio/speech`, cổng 8000). Backend Video_AI gọi sidecar này
qua provider `vieneu` (`backend/src/providers/tts/vieneuTts.js`) — giống cách đã gọi VoiceStudio,
chỉ khác cổng và hợp đồng `wav` (VieNeu không nhận `response_format: mp3`).

```
Frontend (5173) ──► Backend Node (3001) ──► VieNeu sidecar Python (8000) ──► file .mp3
                                              model tải về lần đầu từ Hugging Face, giữ trong RAM
```

Mặc định project vẫn dùng `edge_tts` (không cần sidecar). VieNeu chỉ chạy khi bạn chọn
**"VieNeu-TTS (Local, tiếng Việt)"** làm nhà cung cấp giọng đọc cho project. Nếu sidecar tắt,
pipeline tự failover sang provider kế tiếp (edge_tts…) như với VoiceStudio.

## 1. Yêu cầu

- Windows + PowerShell 7 (`pwsh`), Python ≥ 3.11, [uv](https://docs.astral.sh/uv/) (`uv --version`),
  FFmpeg trong PATH (`ffmpeg -version`). Đã kiểm chứng trên máy này: Python 3.12, uv 0.13,
  FFmpeg 9.1, RTX 3050 Laptop 4GB.
- Mạng lần đầu để tải dependency + model từ Hugging Face (vài trăm MB); các lần sau chạy offline.

## 2. Khởi động (3 terminal, theo thứ tự)

### Terminal 1 — VieNeu sidecar (chạy nền suốt quá trình dùng)

```powershell
pwsh -File services/start-vieneu.ps1
```

Script tự clone repo vào `services/vieneu-tts/` (đã có sẵn trong `.gitignore`) và cài môi trường
bằng `uv sync` (bản CPU tối thiểu — ONNX Runtime, không cần torch) nếu chưa có. Chờ log:

```
✅ ready in ...s: backend=onnx max_streams=1 ...
```

Lần đầu model chưa có trong cache nên khởi động lâu hơn (tải + nạp); các lần sau nhanh hơn nhiều.
Muốn chạy GPU NVIDIA (nhanh hơn ~25 lần khi render hàng loạt): `pwsh -File services/start-vieneu.ps1 -Gpu`
(cài thêm torch 2.8 CUDA 12.8 theo `pyproject.toml` của VieNeu).

Kiểm tra nhanh ở terminal khác:

```powershell
curl http://127.0.0.1:8000/health
curl http://127.0.0.1:8000/v1/voices   # danh sách 25 giọng preset
```

### Terminal 2 — Backend

```powershell
cd backend; npm run dev     # API http://localhost:3001
```

### Terminal 3 — Frontend

```powershell
cd frontend; npm run dev    # UI http://localhost:5173
```

## 3. Dùng trong project

1. Tạo project (SUMMARY / TRANSLATE_DUB) hoặc mở project có sẵn → chỉnh cấu hình lồng tiếng.
2. Nhà cung cấp giọng đọc: **VieNeu-TTS (Local, tiếng Việt)**.
3. Tên giọng: để trống = **Hải Đăng** (mặc định), hoặc bấm/chọn một trong 25 giọng preset
   (Adam bựa, Mai Anh, Trúc Ly, …) — backend cũng tự điền khi cần qua `voiceName`.
4. Chạy pipeline: các stage `summary.tts` / `dub.ttsAlign` / `script.tts` / composer TTS đều
   đi qua provider `vieneu`; file `.mp3` được tạo bằng cách xin `wav` từ sidecar rồi chuyển đổi
   bằng FFmpeg ngay trong backend.

Lưu ý tốc độ giọng: server VieNeu **bỏ qua** tham số `speed`; nếu pipeline yêu cầu tốc độ ≠ 1.0,
backend áp filter `atempo` khi chuyển đổi (riêng stage lồng tiếng đã có cơ chế tempo-fitting riêng
ở bước render). Giới hạn đồng thời: CPU = 1 stream (fp32) / 2 stream (int8), GPU mặc định 16 —
yêu cầu vượt quá sẽ xếp hàng ngắn rồi nhận 429 và failover.

Trang **Cài đặt Provider** có sẵn nút "Kiểm tra kết nối (Health Check)" cho VieNeu-TTS
(`GET /api/v1/providers/vieneu/health` trên backend).

## 4. Biến môi trường (backend `.env`, đều có mặc định)

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `VIENEU_URL` | `http://127.0.0.1:8000` | URL sidecar (ghi đè host/port) |
| `VIENEU_HOST` / `VIENEU_PORT` | `127.0.0.1` / `8000` | Khi không dùng `VIENEU_URL` |
| `VIENEU_VOICE` | `Hải Đăng` | Giọng preset mặc định |
| `VIENEU_MODEL` | `vieneu-v3-turbo` | Tên model báo cho server |
| `VIENEU_API_KEY` | (trống) | Bearer token nếu sidecar đặt `VIENEU_API_KEY` |
| `VIENEU_TIMEOUT_MS` | `180000` | Timeout một lần tổng hợp (CPU chậm hơn real-time) |

Ở phía sidecar (`services/vieneu-tts`), các biến hay dùng: `VIENEU_BACKEND=auto|onnx|pytorch`,
`VIENEU_PRECISION=int8` (CPU nhanh hơn ~1.6×, cần CPU có VNNI), `HOST`/`PORT` (mặc định
`127.0.0.1:8000` — chỉ mở `0.0.0.0` kèm `VIENEU_API_KEY` khi cần truy cập từ máy khác).

## 5. Khắc phục sự cố

- **Windows bật Smart App Control (On) → chạy native bằng `uv` lỗi ngay**:
  `ImportError: DLL load failed while importing sea_g2p_rs: An Application Control policy has blocked this file.`
  Smart App Control chặn DLL Rust chưa ký số của `sea-g2p` trong tiến trình Windows gốc.
  Đừng tắt Smart App Control (không bật lại được) — hãy chạy sidecar bằng Docker, backend
  không phải đổi cấu hình vì Docker vẫn mở `127.0.0.1:8000`:

  ```powershell
  # Mở Docker Desktop trước, rồi:
  pwsh -File services/start-vieneu.ps1 -Docker          # hồ sơ api-cpu
  pwsh -File services/start-vieneu.ps1 -Docker -Precision int8   # Docker VM RAM nhỏ (~4GB): tránh OOM
  pwsh -File services/start-vieneu.ps1 -Docker -Gpu     # hồ sơ api-gpu (GPU NVIDIA)
  # tương đương thủ công:
  # docker compose -f services/vieneu-tts/docker/docker-compose.yml --profile api-cpu up -d --build
  ```

  Dừng: `docker compose -f services/vieneu-tts/docker/docker-compose.yml --profile api-cpu down`.
- **Container Docker chết lặng khi nạp model (exit 137/OOM)**: Docker VM ít RAM (mặc định ~4GB) không đủ
  nạp model fp32. Dùng `-Precision int8` như trên (nhỏ hơn ~4 lần, cần CPU có VNNI — Intel thế hệ 12+
  có AVX-VNNI) hoặc tăng Memory trong Docker Desktop Settings → Resources rồi chạy lại fp32.
- **Container báo `Permission denied: /home/app/.cache/huggingface/hub`** (volume mới tạo do root sở hữu):
  `docker run --rm -v docker_huggingface_cache:/hf alpine chown -R 1000:1000 /hf` rồi
  `docker compose -f services/vieneu-tts/docker/docker-compose.yml --profile api-cpu up -d --force-recreate`
  (tên volume đúng tìm bằng `docker volume ls | Select-String huggingface`).
- **"ECONNREFUSED … 8000"**: sidecar chưa chạy — mở Terminal 1 ở mục 2 và chờ log `ready`.
  Kiểm tra cổng có bị chiếm: `Get-NetTCPConnection -LocalPort 8000`.
- **Lần đầu treo lâu ở "loading"**: đang tải model từ Hugging Face; backend khi lồng tiếng sẽ
  tự chờ sidecar sẵn sàng tối đa 120s (`VIENEU_READY_WAIT_MS`) trước khi failover.
- **400 unknown voice**: tên giọng không khớp preset (phải đúng dấu, đúng khoảng trắng).
  Chạy `curl http://127.0.0.1:8000/v1/voices` để đối chiếu, hoặc để trống để dùng giọng mặc định.
- **429 server busy**: CPU chỉ phục vụ 1–2 stream; giảm tải song song hoặc chuyển sidecar sang GPU.
- **Cập nhật VieNeu**: `cd services/vieneu-tts; git pull; uv sync` rồi khởi động lại script.

## 6. Ngoài phạm vi lần này

Voice cloning (tải clip mẫu 3–8s qua `POST /v1/voices` của sidecar) chưa được nối vào UI —
provider hiện tại chỉ dùng 25 giọng preset. Nối cloning là một lát việc riêng sau khi phần
preset chạy ổn định.
