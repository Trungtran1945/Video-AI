import fs from 'node:fs'
import path from 'path'
import { probe, ffmpeg } from '../../media/ffmpeg.js'
import { ERROR_CODES } from '../../lib/providerErrors.js'

/**
 * VieNeu-TTS — Local Vietnamese Text-To-Speech provider (pnnbao97/VieNeu-TTS v3 Turbo).
 *
 * Runs as a separate Python sidecar serving an OpenAI-compatible speech API:
 *   uv run python -m apps.openai_speech   →   http://127.0.0.1:8000
 *   POST /v1/audio/speech, GET /v1/voices, GET /v1/models, GET /health
 *
 * Contract differences vs VoiceStudio (verified in apps/openai_speech.py):
 * - response_format only accepts "pcm" | "wav" — "mp3" is rejected with 400,
 *   so this provider always requests wav and converts to .mp3 itself (FFmpeg).
 * - "speed" is accepted by the server but ignored (X-VieNeu-Ignored header);
 *   when the pipeline asks for speed ≠ 1 we apply an atempo filter locally.
 * - Cold start: the model loads before the port opens (no 503 health), so
 *   waitForReady retries connection errors until the deadline.
 *
 * Preset voices are Vietnamese names, e.g. "Hải Đăng" (default), "Mai Anh".
 */
export class VieNeuTts {
  constructor(apiKey) {
    this.id = 'vieneu'
    this.model = process.env.VIENEU_MODEL || 'vieneu-v3-turbo'
    this.voice = process.env.VIENEU_VOICE || 'Hải Đăng'
    this.apiKey = apiKey || process.env.VIENEU_API_KEY || null

    const host = process.env.VIENEU_HOST || '127.0.0.1'
    const port = process.env.VIENEU_PORT || 8000
    const rawUrl = process.env.VIENEU_URL || `http://${host}:${port}`
    this.baseUrl = rawUrl.replace(/\/+$/, '')
    // CPU inference is ~2x real-time — long segments need more than the 60s
    // VoiceStudio default.
    this.timeoutMs = Number(process.env.VIENEU_TIMEOUT_MS) || 180000
    const readyWait = Number(process.env.VIENEU_READY_WAIT_MS)
    this.readyWaitMs = Number.isFinite(readyWait) && readyWait > 0 ? readyWait : 120000
  }

  async checkHealth() {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), Math.min(5000, this.timeoutMs))
      const headers = { Accept: 'application/json' }
      if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`

      const res = await fetch(`${this.baseUrl}/health`, {
        headers,
        signal: controller.signal,
      }).finally(() => clearTimeout(timer))

      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        return {
          ok: false,
          status: res.status,
          error: body.error?.message || body.error || body.message || `HTTP ${res.status}`,
        }
      }
      const data = await res.json().catch(() => ({ status: 'ok' }))
      return { ok: true, status: res.status, ...data }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  }

  /**
   * Bounded readiness wait. Unlike VoiceStudio there is no 503-while-loading
   * state: uvicorn only binds the port after the model finishes loading, so
   * keep retrying connection errors until the deadline.
   */
  async waitForReady(timeoutMs = this.readyWaitMs, signal = null) {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0)
    let logged = false
    for (;;) {
      if (signal?.aborted) return false
      const health = await this.checkHealth()
      if (health.ok) return true
      if (Date.now() >= deadline) return false
      if (!logged) {
        logged = true
        console.log(`[VieNeu] sidecar chưa sẵn sàng tại ${this.baseUrl} — chờ tối đa ${Math.max(0, Number(timeoutMs) || 0)}ms (model đang tải?)`)
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }

  /**
   * Synthesize text to speech via the VieNeu OpenAI-compatible endpoint.
   * Always requests wav (mp3 → 400 on this server) and converts locally.
   *
   * @param {object} params
   * @param {string} params.text
   * @param {string} params.outPath - Destination path (.mp3 or .wav)
   * @param {number} [params.speed=1] - Applied locally via atempo (server ignores it)
   * @param {string} [params.voice] - Preset voice name override
   * @param {string} [params.voiceId] - Alias used by composerService
   * @param {string} [params.model] - Model override
   * @param {AbortSignal} [params.signal] - Pipeline cancellation signal
   */
  async synthesize({ text, outPath, speed = 1, voice, voiceId, model, signal }) {
    const cleanText = String(text || '').trim()
    if (!cleanText) {
      const err = new Error('TTS text rỗng')
      err.code = ERROR_CODES.PROVIDER_INVALID_REQUEST
      throw err
    }
    if (signal?.aborted) {
      const err = new Error('Cancelled')
      err.code = ERROR_CODES.PROVIDER_TIMEOUT
      throw err
    }

    const selectedVoice = voice || voiceId || this.voice || 'Hải Đăng'
    const selectedModel = model || this.model || 'vieneu-v3-turbo'
    const targetPath = path.resolve(outPath)
    fs.mkdirSync(path.dirname(targetPath), { recursive: true })

    const isMp3 = targetPath.toLowerCase().endsWith('.mp3')
    const tempo = Number(speed) || 1
    const needsTempo = Math.abs(tempo - 1) > 0.01

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const onAbort = () => controller.abort()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'audio/wav, application/json',
    }
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`

    let res
    try {
      res = await fetch(`${this.baseUrl}/v1/audio/speech`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: selectedModel,
          input: cleanText,
          voice: selectedVoice,
          response_format: 'wav',
        }),
        signal: controller.signal,
      })
    } catch (err) {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      const cause = err.cause
      const causeCode = err.code || cause?.code
      const fullMsg = `${err.message} ${cause?.message || ''}`

      if (signal?.aborted) {
        const cancelErr = new Error('VieNeu synthesis bị huỷ (pipeline abort)')
        cancelErr.code = ERROR_CODES.PROVIDER_TIMEOUT
        throw cancelErr
      }
      if (err.name === 'AbortError' || causeCode === 'ETIMEDOUT' || /timeout|abort/i.test(fullMsg)) {
        const timeoutErr = new Error(
          `VieNeu timeout: không nhận được phản hồi sau ${Math.round(this.timeoutMs / 1000)}s`
        )
        timeoutErr.code = ERROR_CODES.PROVIDER_TIMEOUT
        timeoutErr.status = 504
        throw timeoutErr
      }
      if (causeCode === 'ECONNREFUSED' || /econnrefused/i.test(fullMsg)) {
        const connErr = new Error(
          `VieNeu local service không phản hồi (ECONNREFUSED tại ${this.baseUrl}). Hãy khởi chạy sidecar VieNeu-TTS (services/vieneu-tts: uv run python -m apps.openai_speech, cổng 8000) hoặc kiểm tra biến VIENEU_URL.`
        )
        connErr.code = ERROR_CODES.PROVIDER_UNAVAILABLE
        connErr.status = 503
        throw connErr
      }
      const netErr = new Error(`VieNeu network error: ${err.message}`)
      netErr.code = ERROR_CODES.PROVIDER_NETWORK_ERROR
      throw netErr
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }

    if (!res.ok) {
      const detail = await res.json().catch(() => null)
      const message = detail?.error?.message || detail?.detail || detail?.error || `VieNeu HTTP ${res.status}`
      const err = new Error(`TTS (VieNeu) lỗi: ${message}`)
      err.status = res.status
      if (res.status === 400 || res.status === 422) {
        err.code = ERROR_CODES.PROVIDER_INVALID_REQUEST
      } else if (res.status === 404) {
        err.code = ERROR_CODES.PROVIDER_MODEL_NOT_FOUND
      } else if (res.status === 429) {
        // VieNeu queue full (CPU serves 1-2 streams) — failover/retry upstream.
        err.code = ERROR_CODES.PROVIDER_RATE_LIMITED
      } else if (res.status >= 500) {
        err.code = ERROR_CODES.PROVIDER_UNAVAILABLE
      }
      throw err
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    if (contentType.includes('application/json')) {
      const malformed = new Error('VieNeu trả về JSON thay vì audio nhị phân')
      malformed.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
      throw malformed
    }

    const buffer = Buffer.from(await res.arrayBuffer())
    if (!buffer.length) {
      const emptyErr = new Error('VieNeu trả về audio buffer rỗng')
      emptyErr.code = ERROR_CODES.PROVIDER_UNAVAILABLE
      throw emptyErr
    }
    if (buffer.toString('ascii', 0, 4) !== 'RIFF') {
      const malformed = new Error('VieNeu trả về dữ liệu không phải WAV (thiếu header RIFF)')
      malformed.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
      throw malformed
    }

    if (isMp3 || needsTempo) {
      const tmpWav = targetPath + '.vieneu-tmp.wav'
      fs.writeFileSync(tmpWav, buffer)
      const filters = needsTempo ? ['-af', atempoChain(tempo)] : []
      const codecArgs = isMp3
        ? ['-c:a', 'libmp3lame', '-q:a', '2']
        : ['-c:a', 'pcm_s16le']
      try {
        await ffmpeg(['-y', '-i', tmpWav, ...filters, ...codecArgs, targetPath])
      } catch (convErr) {
        try { fs.unlinkSync(targetPath) } catch (_) {}
        const failErr = new Error(`VieNeu ${isMp3 ? 'MP3' : 'tempo'} convert thất bại: ${convErr.message}`)
        failErr.code = ERROR_CODES.PROVIDER_UNAVAILABLE
        throw failErr
      } finally {
        try { fs.unlinkSync(tmpWav) } catch (_) {}
      }
      if (isMp3) await assertRealMp3(targetPath)
    } else {
      fs.writeFileSync(targetPath, buffer)
    }

    const durationSec = (await probe(targetPath)).durationSec
    return {
      audioPath: targetPath,
      durationSec,
      provider: this.id,
      model: selectedModel,
      usage: { durationSec, chars: cleanText.length },
    }
  }
}

/** atempo chỉ nhận 0.5–2.0 mỗi mắt xích — phân rã hệ số ngoài khoảng đó. */
function atempoChain(tempo) {
  const parts = []
  let rest = Math.min(4, Math.max(0.25, tempo))
  while (rest > 2) { parts.push(2); rest /= 2 }
  while (rest < 0.5) { parts.push(0.5); rest /= 0.5 }
  parts.push(rest)
  return parts.map((v) => `atempo=${v.toFixed(4)}`).join(',')
}

/** Validate that MP3 file is genuine (fail-closed, same pattern as VoiceStudio). */
async function assertRealMp3(filePath) {
  let header = Buffer.alloc(3)
  try {
    const fd = fs.openSync(filePath, 'r')
    try { fs.readSync(fd, header, 0, 3, 0) } finally { fs.closeSync(fd) }
  } catch (readErr) {
    const err = new Error(`VieNeu: không đọc được MP3 output: ${readErr.message}`)
    err.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
    throw err
  }
  if (header.toString('ascii', 0, 4) === 'RIFF' || header.toString('ascii', 0, 3) === 'RIF') {
    const err = new Error(`VieNeu MP3 validate thất bại (header RIFF) — từ chối fail-closed`)
    err.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
    throw err
  }
  try {
    const info = await probe(filePath)
    const fmt = String(info?.formatName || '').toLowerCase()
    if (!fmt.includes('mp3')) {
      const err = new Error(`VieNeu MP3 validate thất bại (format=${info?.formatName || 'unknown'})`)
      err.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
      throw err
    }
  } catch (err) {
    if (err?.code && String(err.code).startsWith('PROVIDER_')) throw err
    const wrap = new Error(`VieNeu MP3 validate thất bại: ${err.message}`)
    wrap.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
    throw wrap
  }
}

export default VieNeuTts
