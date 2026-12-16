import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'

const sanitizeBin = (value) => String(value || '').trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')

// Resolve a media binary path, with graceful fallback:
// 1. explicit env path if the file actually exists
// 2. explicit env path with `.exe` auto-appended (Windows typo safeguard)
// 3. resolve `<name>` from PATH (ffmpeg/ffprobe installed via WinGet on PATH)
// 4. finally fall back to the bare `name` and let spawn report the error.
function resolveBin(envName, name) {
  const raw = sanitizeBin(process.env[envName])
  if (raw) {
    if (fs.existsSync(raw)) return raw
    if (process.platform === 'win32' && !/\.(exe|cmd|bat|ps1)$/i.test(raw)) {
      const withExe = raw + '.exe'
      if (fs.existsSync(withExe)) return withExe
    }
  }
  const fromPath = resolveFromPath(name)
  if (fromPath) return fromPath
  // Common install locations, in case FFMPEG_PATH is wrong/missing and the
  // binary isn't on PATH (e.g. user dropped it in C:\ffmpeg\bin).
  for (const dir of COMMON_BIN_DIRS) {
    const candidate = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name)
    try { if (fs.existsSync(candidate)) return candidate } catch (_) {}
  }
  return name
}

const COMMON_BIN_DIRS = (process.platform === 'win32')
  ? ['C:\\ffmpeg\\bin', 'C:\\Program Files\\ffmpeg\\bin', 'C:\\ffmpeg']
  : ['/usr/local/bin', '/usr/bin', '/opt/ffmpeg/bin']

function resolveFromPath(name) {
  try {
    const cmd = process.platform === 'win32' ? `where ${name}` : `command -v ${name}`
    const out = execSync(cmd, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)[0]
    return out || null
  } catch (_) {
    return null
  }
}

export const FFMPEG_BIN = resolveBin('FFMPEG_PATH', 'ffmpeg')
export const FFPROBE_BIN = resolveBin('FFPROBE_PATH', 'ffprobe')

const PROGRESS_RE = /time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g

// FFmpeg prints its encode progress ("time=00:12:34.56") on stderr. Parsing it
// lets callers report real progress and lets the stall watchdog distinguish a
// slow-but-healthy encode from a genuinely hung process.
export function parseFfmpegProgressSec(text) {
  let last = null
  for (const m of String(text || '').matchAll(PROGRESS_RE)) {
    last = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  }
  return last
}

function runBin(bin, args, { captureStdout = false, cwd, timeout = 0, stallTimeout = 0, signal, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer = null
    let stallTimer = null
    let lastActivity = Date.now()
    let lastProgressSec = null

    const killChild = () => {
      try { child.kill('SIGTERM') } catch (_) {}
      setTimeout(() => { try { child.kill('SIGKILL') } catch (_) {} }, 5000)
    }
    const clearTimers = () => {
      if (timer) { clearTimeout(timer); timer = null }
      if (stallTimer) { clearInterval(stallTimer); stallTimer = null }
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      clearTimers()
      reject(err)
    }

    // AbortSignal support: kill process on cancel
    if (signal) {
      if (signal.aborted) {
        killChild()
        fail(new Error('Cancelled'))
        return
      }
      signal.addEventListener('abort', () => {
        killChild()
        fail(new Error('Cancelled'))
      }, { once: true })
    }

    if (timeout > 0) {
      timer = setTimeout(() => {
        if (settled) return
        killChild()
        fail(new Error(`"${bin}" bị timeout sau ${Math.round(timeout / 1000)}s – có thể FFmpeg đang treo.`))
      }, timeout)
    }

    // Stall watchdog: no visible progress for stallTimeout means a hang, even
    // if the absolute budget has not run out yet.
    if (stallTimeout > 0) {
      const tickMs = Math.min(5000, Math.max(1000, Math.round(stallTimeout / 4)))
      stallTimer = setInterval(() => {
        if (settled) return
        if (Date.now() - lastActivity > stallTimeout) {
          killChild()
          const where = lastProgressSec == null
            ? 'chưa có tiến triển nào'
            : `dừng ở ${lastProgressSec.toFixed(1)}s video`
          fail(new Error(`"${bin}" không có tiến triển trong ${Math.round(stallTimeout / 1000)}s (${where}) – FFmpeg có thể đã treo.`))
        }
      }, tickMs)
    }

    child.stdout.on('data', (d) => {
      if (captureStdout) stdout += d
    })
    child.stderr.on('data', (d) => {
      lastActivity = Date.now()
      stderr += d
      if (stderr.length > 128 * 1024) stderr = stderr.slice(-64 * 1024)
      if (onProgress) {
        const sec = parseFfmpegProgressSec(stderr.slice(-8192))
        if (sec !== null && sec !== lastProgressSec) {
          lastProgressSec = sec
          try { onProgress(sec) } catch (_) {}
        }
      }
    })
    child.on('error', (err) => {
      fail(new Error(`Không chạy được "${bin}". Hãy cài FFmpeg hoặc đặt FFMPEG_PATH trong .env. Chi tiết: ${err.message}`))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimers()
      if (code === 0) resolve({ stdout, stderr })
      else {
        // Ưu tiên dòng chứa "Error" để dễ chẩn đoán, thay vì chỉ lấy đuôi bị cắt ngắn.
        const errLine = stderr
          .split(/\r?\n/)
          .find((l) => /\berror\b/i.test(l) && l.trim().length > 0)
        const detail = (errLine ? errLine.trim() + '\n' : '') + stderr.slice(-1000)
        reject(new Error(`${bin} thoát với mã ${code}. ${detail}`))
      }
    })
  })
}

// Serialize ffmpeg trên Windows: build ffmpeg 9.0 trên Windows crash
// (exit -22 / 4294967294) khi 2 tiến trình ghi file chạy đồng thời
// (vd: dub.stt ‖ dub.ocr đều spawn ffmpeg ghi file cùng lúc).
// Trên Linux/macOS cho phép concurrency có giới hạn (FFMPEG_CONCURRENCY, mặc định 2).
// ffprobe (chỉ đọc) luôn được chạy song song không phải chờ behind ffmpeg encode.
export function getFfmpegConcurrency(platform = process.platform, envVal = process.env.FFMPEG_CONCURRENCY) {
  if (platform === 'win32') return 1
  const parsed = Number.parseInt(String(envVal ?? ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2
}

export function createConcurrencyQueue(getLimit) {
  let active = 0
  const waiters = []

  const release = () => {
    active = Math.max(0, active - 1)
    while (waiters.length > 0 && active < Math.max(1, getLimit())) {
      const next = waiters.shift()
      active++
      next()
    }
  }

  return async function runQueued(task) {
    const limit = Math.max(1, getLimit())
    if (active >= limit) {
      await new Promise((resolve) => waiters.push(resolve))
    } else {
      active++
    }
    try {
      return await task()
    } finally {
      release()
    }
  }
}

const enqueueFfmpeg = createConcurrencyQueue(() => getFfmpegConcurrency())

export function ffmpeg(args, opts = {}) {
  const { timeout, signal, ...spawnOpts } = opts
  return enqueueFfmpeg(() => runBin(FFMPEG_BIN, args, { ...spawnOpts, timeout, signal }))
}

export async function ffmpegAvailable() {
  try {
    const { stdout } = await runBin(FFMPEG_BIN, ['-version'], { captureStdout: true, timeout: 10_000 })
    return { ok: true, version: stdout.split('\n')[0].trim() }
  } catch (err) {
    return { ok: false, error: err.message }
  }
}

// `ffmpeg -encoders` LISTING is not proof an encoder works: a build compiled
// with --enable-nvenc advertises h264_nvenc on machines with no compatible GPU
// or driver, and the listing goes to stdout (reading stderr always returned
// false). Probe by actually encoding one frame.
export async function probeEncoder(name, { timeout = 15_000 } = {}) {
  try {
    await runBin(FFMPEG_BIN, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'nullsrc=s=256x144:r=1',
      '-frames:v', '1', '-c:v', name, '-f', 'null', '-',
    ], { timeout })
    return true
  } catch (_) {
    return false
  }
}

const DEFAULT_PROBE_TIMEOUT_MS = 30_000

export async function probe(file, opts = {}) {
  const { timeout, signal, ...spawnOpts } = opts
  const effectiveTimeout = timeout !== undefined ? timeout : DEFAULT_PROBE_TIMEOUT_MS
  const { stdout } = await runBin(FFPROBE_BIN, [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    file,
  ], { captureStdout: true, timeout: effectiveTimeout, signal, ...spawnOpts })
  let info
  try {
    info = JSON.parse(stdout)
  } catch (_) {
    throw new Error(`ffprobe không đọc được tệp: ${file}`)
  }
  const streams = info.streams || []
  const video = streams.find((s) => s.codec_type === 'video')
  const audio = streams.find((s) => s.codec_type === 'audio')
  const fpsRaw = video?.avg_frame_rate || video?.r_frame_rate || '0/1'
  const [num, den] = fpsRaw.split('/').map(Number)
  return {
    durationSec: Number(info.format?.duration) || Number(audio?.duration) || 0,
    width: video?.width || 0,
    height: video?.height || 0,
    aspectRatio: (video?.width && video?.height) ? Math.round((video.width / video.height) * 1000) / 1000 : null,
    fps: den ? num / den : 0,
    sizeBytes: Number(info.format?.size) || 0,
    hasAudio: Boolean(audio),
    codec: video?.codec_name || null,
    pixFmt: video?.pix_fmt || null,
    formatName: info.format?.format_name || null,
  }
}
