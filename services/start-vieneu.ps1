<#
.SYNOPSIS
  Khởi động VieNeu-TTS sidecar (OpenAI-compatible speech API, cổng 8000) cho Video_AI.

.DESCRIPTION
  Script này (PowerShell 7 / pwsh):
  1. Clone pnnbao97/VieNeu-TTS vào services/vieneu-tts nếu chưa có (thư mục này đã gitignore).
  2. Cài môi trường bằng uv nếu chưa có .venv:
       - Mặc định: CPU tối thiểu (ONNX Runtime, không cần torch).
       - -Gpu: cài thêm extra cuda (PyTorch) cho máy có GPU NVIDIA.
  3. Chạy: uv run python -m apps.openai_speech  →  http://127.0.0.1:8000
     (lần đầu tải model từ Hugging Face và nạp vào RAM — chờ log "ready" trước khi gọi).

.EXAMPLE
  pwsh -File services/start-vieneu.ps1
  pwsh -File services/start-vieneu.ps1 -Gpu
  pwsh -File services/start-vieneu.ps1 -Backend onnx -Port 8000
  pwsh -File services/start-vieneu.ps1 -Docker          # chạy bằng Docker (khi Windows bật Smart App Control)
  pwsh -File services/start-vieneu.ps1 -Docker -Gpu     # Docker hồ sơ api-gpu
  pwsh -File services/start-vieneu.ps1 -Docker -Precision int8   # Docker VM RAM nhỏ (tránh OOM khi nạp model fp32)

.NOTES
  Giữ nguyên cửa sổ này khi chạy Video_AI (backend gọi tới sidecar).
  Kiểm tra nhanh ở cửa sổ khác:  curl http://127.0.0.1:8000/health
#>
param(
  [switch]$Docker,
  [switch]$Gpu,
  [ValidateSet('auto', 'onnx', 'pytorch')]
  [string]$Backend = 'auto',
  [string]$HostAddress = '127.0.0.1',
  [int]$Port = 8000,
  [ValidateSet('', 'fp32', 'int8')]
  [string]$Precision = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot          # D:\E\Video_AI
$cloneDir = Join-Path $PSScriptRoot 'vieneu-tts'      # services/vieneu-tts
$repoUrl  = 'https://github.com/pnnbao97/VieNeu-TTS.git'

if (-not (Test-Path (Join-Path $cloneDir 'pyproject.toml'))) {
  Write-Host "[VieNeu] Chưa có sidecar — đang clone $repoUrl vào $cloneDir ..."
  git clone --depth 1 $repoUrl $cloneDir
  if ($LASTEXITCODE -ne 0) { throw "git clone thất bại (exit $LASTEXITCODE)" }
}

if ($Docker) {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Chưa có docker trong PATH. Hãy cài Docker Desktop rồi chạy lại.'
  }
  $profile = if ($Gpu) { 'api-gpu' } else { 'api-cpu' }
  if ($Precision) { $env:VIENEU_PRECISION = $Precision }
  Write-Host "[VieNeu] Chạy sidecar bằng Docker (hồ sơ $profile$(if ($Precision) { ", precision=$Precision" })) — build lần đầu có thể mất vài phút..."
  Push-Location $cloneDir
  try {
    docker compose -f docker/docker-compose.yml --profile $profile up -d --build
    if ($LASTEXITCODE -ne 0) { throw "docker compose up thất bại (exit $LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
  Write-Host "[VieNeu] Sidecar đang chạy nền tại http://127.0.0.1:$Port (kiểm tra: curl http://127.0.0.1:$Port/health)"
  Write-Host '[VieNeu] Xem log: docker logs -f vieneu-tts-api-cpu | Dừng: docker compose -f services/vieneu-tts/docker/docker-compose.yml --profile api-cpu down'
  return
}

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
  throw 'Chưa có uv. Cài bằng: powershell -c "irm https://astral.sh/uv/install.ps1 | iex"'
}

Push-Location $cloneDir
try {
  $venvPython = Join-Path $cloneDir '.venv\Scripts\python.exe'
  $didSync = $false
  if ($Gpu -and -not (Test-Path $venvPython)) {
    Write-Host '[VieNeu] Cài môi trường GPU (uv sync --extra cuda) — lần đầu có thể mất vài phút...'
    uv sync --extra cuda
    $didSync = $true
  } elseif (-not (Test-Path $venvPython)) {
    Write-Host '[VieNeu] Cài môi trường CPU (uv sync, ONNX torch-free)...'
    uv sync
    $didSync = $true
  }
  if ($didSync -and $LASTEXITCODE -ne 0) { throw "uv sync thất bại (exit $LASTEXITCODE)" }

  if (-not $env:HOST)            { $env:HOST = $HostAddress }
  if (-not $env:PORT)            { $env:PORT = [string]$Port }
  if (-not $env:VIENEU_BACKEND)  { $env:VIENEU_BACKEND = $Backend }

  Write-Host ''
  Write-Host "[VieNeu] Khởi động sidecar tại http://$env:HOST`:$env:PORT — lần đầu sẽ tải model, chờ log 'ready'."
  Write-Host '[VieNeu] Sau khi ready: chạy backend (backend: npm run dev) rồi frontend (frontend: npm run dev),'
  Write-Host '[VieNeu] chọn nhà cung cấp giọng đọc "VieNeu-TTS (Local, tiếng Việt)" khi tạo/chỉnh project.'
  Write-Host ''
  uv run python -m apps.openai_speech
} finally {
  Pop-Location
}
