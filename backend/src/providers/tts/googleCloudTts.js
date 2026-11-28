import fs from 'node:fs'
import path from 'node:path'
import { probe } from '../../media/ffmpeg.js'
import { ERROR_CODES } from '../../lib/providerErrors.js'

// Google Cloud Text-to-Speech (REST v1) — dùng API key (x-goog-api-key), không cần SDK.
// Free tier: 4 triệu ký tự/tháng cho giọng Standard/WaveNet (cần bật billing).
const API_URL = process.env.GOOGLE_CLOUD_TTS_URL || 'https://texttospeech.googleapis.com/v1/text:synthesize'

export class GoogleCloudTts {
  constructor(apiKey) {
    this.id = 'google_cloud_tts'
    this.apiKey = apiKey || process.env.GOOGLE_CLOUD_TTS_API_KEY || ''
    this.voice = process.env.GOOGLE_CLOUD_TTS_VOICE || 'vi-VN-Wavenet-A'
    this.languageCode = process.env.GOOGLE_CLOUD_TTS_LANGUAGE_CODE || 'vi-VN'
    this.model = this.voice
    this.timeoutMs = Number(process.env.GOOGLE_CLOUD_TTS_TIMEOUT_MS) || 30000
  }

  /**
   * @param {{text: string, outPath: string, speed?: number, voice?: string, languageCode?: string}} params
   * @returns {Promise<{audioPath: string, durationSec: number, provider: string, model: string, usage: object}>}
   */
  async synthesize({ text, outPath, speed = 1, voice, languageCode }) {
    const cleanText = String(text || '').trim()
    if (!cleanText) {
      const err = new Error('TTS text rỗng')
      err.code = ERROR_CODES.PROVIDER_INVALID_REQUEST
      throw err
    }
    if (!this.apiKey) {
      const err = new Error('Google Cloud TTS chưa có API key — thêm key tại trang API Keys (provider: google_cloud_tts)')
      err.code = ERROR_CODES.PROVIDER_AUTH_FAILED
      throw err
    }

    const selectedVoice = voice || this.voice
    const targetPath = path.resolve(outPath)
    const rate = Math.min(4, Math.max(0.25, Number(speed) || 1))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    let res
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          input: { text: cleanText },
          voice: { languageCode: languageCode || this.languageCode, name: selectedVoice },
          audioConfig: { audioEncoding: 'MP3', speakingRate: rate },
        }),
        signal: controller.signal,
      })
    } catch (err) {
      const cause = err.cause
      const code = err.code || cause?.code
      const full = `${err.message} ${cause?.message || ''}`
      if (err.name === 'AbortError' || code === 'ETIMEDOUT' || /timeout|abort/i.test(full)) {
        const timeoutErr = new Error(`Google Cloud TTS timeout sau ${Math.round(this.timeoutMs / 1000)}s`)
        timeoutErr.code = ERROR_CODES.PROVIDER_TIMEOUT
        throw timeoutErr
      }
      const netErr = new Error(`Google Cloud TTS network error: ${err.message}`)
      netErr.code = ERROR_CODES.PROVIDER_NETWORK_ERROR
      throw netErr
    } finally {
      clearTimeout(timer)
    }

    if (!res.ok) {
      const body = await res.json().catch(() => null)
      const detail = body?.error?.message || body?.error?.status || `Google Cloud TTS HTTP ${res.status}`
      const err = new Error(`TTS (Google Cloud) lỗi: ${detail}`)
      err.status = res.status
      throw err
    }

    const data = await res.json().catch(() => null)
    const buffer = Buffer.from(data?.audioContent || '', 'base64')
    if (!buffer.length) {
      const err = new Error('Google Cloud TTS trả về audio rỗng')
      err.code = ERROR_CODES.PROVIDER_RESPONSE_MALFORMED
      throw err
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    fs.writeFileSync(targetPath, buffer)
    const durationSec = (await probe(targetPath)).durationSec
    return {
      audioPath: targetPath,
      durationSec,
      provider: this.id,
      model: selectedVoice,
      usage: { durationSec, chars: cleanText.length },
    }
  }
}

export default GoogleCloudTts
