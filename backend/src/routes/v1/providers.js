import { Router } from 'express'
import fs from 'node:fs'
import path from 'path'
import crypto from 'node:crypto'
import { query } from '../../db/query.js'
import { authMiddleware } from '../../middleware/auth.js'
import { sendError } from '../../lib/httpError.js'
import { config } from '../../config.js'
import { getQuotaSnapshot } from '../../services/quotaGuardService.js'
import { getProvider } from '../../providers/registry.js'
import { applyVoiceOverride } from '../../pipeline/stages/dubTtsAlign.js'
import { probe } from '../../media/ffmpeg.js'
import VoiceStudio from '../../providers/tts/voiceStudio.js'
import VieNeuTts from '../../providers/tts/vieneuTts.js'

const router = Router()
router.use(authMiddleware)

// GET /api/v1/providers — danh mục provider + health status (docs/06 §5).
// Health = tỉ lệ thành công gần đây từ provider_logs; hasKey = user đã lưu API key.
router.get('/', async (req, res) => {
  try {
    let stats = []
    let keys = []
    try {
      stats = await query(
        `SELECT provider,
                COUNT(*) as calls,
                SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) as ok_calls
         FROM provider_logs
         WHERE created_date >= NOW() - INTERVAL '30 days'
         GROUP BY provider`
      )
    } catch (_) { /* bảng trống/chưa có cột created_date → bỏ qua health */ }
    try {
      keys = await query('SELECT DISTINCT provider FROM api_keys WHERE user_id = ? AND is_active = TRUE', [req.user.id])
    } catch (_) {}
    const statMap = new Map(stats.map((s) => [s.provider, s]))
    const keySet = new Set(keys.map((k) => k.provider))

    const decorate = (id, available) => {
      const s = statMap.get(id)
      const calls = Number(s?.calls || 0)
      const okCalls = Number(s?.ok_calls || 0)
      return {
        id,
        available: available !== false,
        hasKey: keySet.has(id),
        health: calls > 0
          ? { calls, successRate: Math.round((okCalls / calls) * 100), last30d: true }
          : { calls: 0, successRate: null, last30d: false },
      }
    }

    res.json({
      llm: [
        decorate('gemini'),
        decorate('openai'),
        decorate('anthropic'),
        decorate('huggingface'),
      ],
      asr: [
        decorate('whisper'),
        decorate('faster_whisper', false),
        decorate('openai_whisper'),
      ],
      tts: [
        decorate('voicestudio'),
        decorate('vieneu'),
        decorate('edge_tts'),
        decorate('google_cloud_tts'),
        decorate('google_tts'),
        decorate('azure_speech', false),
      ],
      vision: [
        decorate('gemini'),
        decorate('clip', false),
      ],
      image: [
        decorate('slide'),
        decorate('mock'),
      ],
      video: [
        decorate('kling', false),
        decorate('hailuo', false),
        decorate('pixverse', false),
        decorate('runway', false),
        decorate('luma', false),
      ],
    })
  } catch (err) {
    console.error('Providers error:', err)
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error')
  }
})

// BE-Q07/Q08: GET /api/v1/providers/quota-summary — aggregate quota cho Banner.
// Đặt TRƯỚC route /:provider/quota để không bị param-route nuốt. FE (QuotaBanner)
// dùng 1 request này thay cho list() + N quota() (task §4.7/4.8); nếu chưa dùng được
// thì ít nhất cache client-side + chỉ query providers có active key.
// Chỉ query providers user thực sự cần: có active key, hoặc request explicitly qua
// ?providers=a,b (cho keyless providers như edge_tts/google_tts). Không expose keys.
router.get('/quota-summary', async (req, res) => {
  try {
    let keyProviders = []
    try {
      const rows = await query('SELECT DISTINCT provider FROM api_keys WHERE user_id = ? AND is_active = TRUE', [req.user.id])
      keyProviders = rows.map((r) => r.provider).filter(Boolean)
    } catch (_) {}
    const requested = String(req.query.providers || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20)
    const providers = [...new Set([...keyProviders, ...requested])]
    const out = {}
    for (const p of providers) {
      try {
        out[p] = await getQuotaSnapshot(req.user.id, p)
      } catch (_) {
        out[p] = { provider: p, error: 'unavailable' }
      }
    }
    res.json({ providers: out })
  } catch (err) {
    console.error('Quota summary error:', err)
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error')
  }
})

// POST /api/v1/providers/tts/preview — nghe thử giọng đọc trước khi chọn.
// Chỉ gọi ĐÚNG provider người dùng chọn (không failover) để không nghe nhầm
// giọng của provider khác; sidecar chưa chạy → 503 với thông điệp hướng dẫn.
// File lưu storage/tmp/tts-preview/, cache theo provider+giọng+nội dung.
const TTS_PREVIEW_PROVIDERS = new Set(['voicestudio', 'vieneu', 'edge_tts', 'google_cloud_tts', 'google_tts', 'azure_speech', 'mock'])
const TTS_PREVIEW_DEFAULT_TEXT = 'Xin chào! Đây là giọng đọc thử, chúc bạn một ngày tốt lành.'
const TTS_PREVIEW_MAX_CHARS = 120

router.post('/tts/preview', async (req, res) => {
  try {
    const providerId = String(req.body?.voiceProvider || req.body?.provider || '').trim() || 'edge_tts'
    if (!TTS_PREVIEW_PROVIDERS.has(providerId)) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Nhà cung cấp giọng đọc không hợp lệ', { field: 'voiceProvider' })
    }
    const text = String(req.body?.text || '').trim() || TTS_PREVIEW_DEFAULT_TEXT
    if (text.length > TTS_PREVIEW_MAX_CHARS) {
      return sendError(res, 400, 'VALIDATION_ERROR', `Văn bản nghe thử tối đa ${TTS_PREVIEW_MAX_CHARS} ký tự`, { field: 'text' })
    }
    const voiceName = String(req.body?.voiceName || req.body?.voiceId || '').trim().slice(0, 64)

    let resolved
    try {
      resolved = await getProvider(req.user.id, 'tts', { id: providerId })
    } catch (err) {
      // Thiếu API key / provider chưa hỗ trợ trên máy này → lỗi cấu hình, 503.
      return sendError(res, 503, 'PROVIDER_UNAVAILABLE', err.message)
    }
    const candidates = [resolved]
    if (voiceName) applyVoiceOverride(candidates, providerId, voiceName)
    const provider = resolved.provider
    if (typeof provider?.synthesize !== 'function') {
      return sendError(res, 503, 'PROVIDER_UNAVAILABLE', `Nhà cung cấp ${providerId} chưa tổng hợp được giọng đọc trên máy này`)
    }
    const effectiveVoice = voiceName || provider.voice || null

    const hash = crypto.createHash('sha256').update(`${providerId}|${effectiveVoice || ''}|${text}`).digest('hex').slice(0, 24)
    const fileName = `preview-${hash}.mp3`
    const dir = path.join(config.storageDir, 'tmp', 'tts-preview')
    const outPath = path.join(dir, fileName)
    const audioUrl = `/storage/tmp/tts-preview/${fileName}`

    try { fs.mkdirSync(dir, { recursive: true }) } catch (_) {}

    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      const durationSec = (await probe(outPath).catch(() => ({})))?.durationSec || 0
      return res.json({ audioUrl, provider: providerId, voice: effectiveVoice, durationSec, text, cached: true })
    }

    let synth
    try {
      synth = await provider.synthesize({
        text,
        outPath,
        speed: 1,
        voice: effectiveVoice || undefined,
        voiceId: effectiveVoice || undefined,
      })
    } catch (err) {
      const code = String(err.code || '')
      const status = code === 'PROVIDER_INVALID_REQUEST' ? 400
        : code === 'PROVIDER_RATE_LIMITED' ? 429
        : code.startsWith('PROVIDER_') ? 503
        : 502
      return sendError(res, status, code || 'TTS_PREVIEW_FAILED', err.message)
    }

    const durationSec = synth?.durationSec || (await probe(outPath).catch(() => ({})))?.durationSec || 0
    return res.json({ audioUrl, provider: providerId, voice: effectiveVoice, durationSec, text, cached: false })
  } catch (err) {
    console.error('TTS preview error:', err)
    return sendError(res, 500, 'INTERNAL_ERROR', 'Không thể tạo bản nghe thử giọng đọc')
  }
})

// GET /api/v1/providers/:provider/health — probe provider service liveness
router.get('/:provider/health', async (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase()
  if (provider === 'voicestudio' || provider === 'vieneu') {
    const vs = provider === 'vieneu' ? new VieNeuTts() : new VoiceStudio()
    const health = await vs.checkHealth()
    if (!health.ok) {
      return res.status(503).json({ provider, ok: false, ...health })
    }
    return res.json({ provider, ok: true, ...health })
  }
  res.json({ provider, ok: true })
})

// GET /api/v1/providers/:provider/quota — quota usage for current user
// (giữ nguyên backward-compat cho ApiKeys + consumer hiện tại).
router.get('/:provider/quota', async (req, res) => {
  try {
    const snapshot = await getQuotaSnapshot(req.user.id, req.params.provider)
    res.json(snapshot)
  } catch (err) {
    console.error('Quota error:', err)
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error')
  }
})

export default router
