import { config } from '../config.js'
import { query, queryOne } from '../db/query.js'
import { decrypt } from '../lib/crypto.js'
import GeminiLlm from './llm/gemini.js'
import OpenAiLlm from './llm/openai.js'
import MockLlm from './llm/mockLlm.js'
import OpenAiWhisperAsr from './asr/openaiWhisper.js'
import MockAsr from './asr/mockAsr.js'
import EdgeTts from './tts/edgeTts.js'
import GoogleCloudTts from './tts/googleCloudTts.js'
import GoogleTts from './tts/googleTts.js'
import MockTts from './tts/mockTts.js'
import VoiceStudio from './tts/voiceStudio.js'
import VieNeuTts from './tts/vieneuTts.js'
import GeminiVision from './vision/geminiVision.js'
import MockVision from './vision/mockVision.js'
import GoogleTranslate from './translate/googleTranslate.js'
import MockTranslate from './translate/mockTranslate.js'
import SlideImage from './image/slideImage.js'

export class ProviderError extends Error {
  constructor(message, code = 'PROV_001') {
    super(message)
    this.code = code
  }
}

export const ERROR_CODES = {
  PROV_001: 'PROV_001', // Missing API key
  PROV_002: 'PROV_002', // All keys for provider exhausted
}

export const PROVIDER_LABELS = {
  gemini: 'Google Gemini',
  openai: 'OpenAI',
  mock: 'Mock (dev/CI)',
  anthropic: 'Anthropic',
  huggingface: 'HuggingFace',
  whisper: 'OpenAI Whisper',
  faster_whisper: 'Faster Whisper (local)',
  openai_whisper: 'OpenAI Whisper API',
  voicestudio: 'VoiceStudio (Local)',
  vieneu: 'VieNeu-TTS (Local, tiếng Việt)',
  edge_tts: 'Edge TTS (miễn phí)',
  google_cloud_tts: 'Google Cloud TTS (4M ký tự/tháng miễn phí)',
  google_tts: 'Google TTS (miễn phí)',
  azure_speech: 'Azure Speech',
  clip: 'CLIP (local)',
  google_translate: 'Google Translate (Apps Script)',
  slide: 'Slide nội bộ (MVP)',
}

// Mỗi provider có thể có nhiều biến môi trường fallback (thử theo thứ tự).
const ENV_KEYS = {
  gemini: ['GEMINI_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  huggingface: ['HUGGINGFACE_TOKEN'],
  // Whisper tương thích OpenAI — Groq free dùng key riêng, OpenAI là fallback cuối
  whisper: ['WHISPER_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY'],
  openai_whisper: ['WHISPER_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY'],
  voicestudio: ['VOICESTUDIO_API_KEY'],
  vieneu: ['VIENEU_API_KEY'],
  google_cloud_tts: ['GOOGLE_CLOUD_TTS_API_KEY'],
  translate: ['GOOGLE_TRANSLATE_SCRIPT_URL'],
}

// Provider chạy không cần API key (VoiceStudio local, Edge-TTS của Microsoft, Google Translate via Apps Script, Mock providers).
export const KEYLESS = new Set(['voicestudio', 'vieneu', 'edge_tts', 'google_tts', 'google_translate', 'mock', 'slide'])

// Demo mode (DEFAULT_PROVIDER_MODE=mock): người dùng clone repo chạy local
// không cần API key. Provider thật vẫn đứng đầu khi có key/env, mock chỉ là
// phương án cuối cùng (xem listProvidersForCapability/getProvider bên dưới).
function isDemoMode() {
  // Demo mock là tiện ích cho trial (development), không dành cho test —
  // test cần đi đường provider thật để kiểm chứng fallback/error semantics.
  return config.defaultProviderMode === 'mock' && process.env.NODE_ENV !== 'test'
}

function mockCandidate(type, factories) {
  if (!isDemoMode() || typeof factories.mock !== 'function') return null
  try {
    return { id: 'mock', provider: factories.mock(null), apiKeyId: null, demoFallback: true }
  } catch (_) {
    return null
  }
}

const REGISTRY = {
  llm: {
    gemini: (key) => new GeminiLlm(key),
    openai: (key) => new OpenAiLlm(key),
    mock: (key) => new MockLlm(key),
    anthropic: null,
    huggingface: null,
  },
  asr: {
    whisper: (key) => new OpenAiWhisperAsr(key),
    openai_whisper: (key) => new OpenAiWhisperAsr(key),
    mock: (key) => new MockAsr(key),
    faster_whisper: null,
  },
  tts: {
    voicestudio: (key) => new VoiceStudio(key),
    vieneu: (key) => new VieNeuTts(key),
    edge_tts: (key) => new EdgeTts(key),
    google_cloud_tts: (key) => new GoogleCloudTts(key),
    google_tts: (key) => new GoogleTts(key),
    mock: (key) => new MockTts(key),
    azure_speech: null,
  },
  vision: {
    gemini: (key) => new GeminiVision(key),
    mock: (key) => new MockVision(key),
    clip: null,
  },
  translate: {
    google_translate: (key) => new GoogleTranslate(key || process.env.GOOGLE_TRANSLATE_SCRIPT_URL),
    mock: (key) => new MockTranslate(key),
  },
  image: {
    slide: () => new SlideImage(),
    mock: () => new SlideImage({ mock: true }),
  },
}

const DEFAULTS = { llm: 'gemini', asr: 'whisper', tts: 'edge_tts', vision: 'gemini', translate: 'google_translate', image: 'slide' }

const SETTINGS_COLUMN = {
  llm: ['active_llm_provider'],
  asr: ['active_subtitle_provider'],
  tts: ['active_voice_provider', 'voice_provider'],
  vision: [],
  translate: ['active_translate_provider'],
  image: ['active_image_provider'],
}

async function resolveApiKey(userId, providerId) {
  const rows = await query(
    `SELECT id, encrypted_key FROM api_keys WHERE user_id = ? AND provider = ? AND is_active = TRUE ORDER BY priority ASC, created_date ASC`,
    [userId, providerId]
  )
  for (const row of rows) {
    if (!row.encrypted_key) continue
    try {
      const key = decrypt(row.encrypted_key)
      if (key) return { key, apiKeyId: row.id }
    } catch (_) {}
  }
  for (const envName of ENV_KEYS[providerId] || []) {
    if (process.env[envName]) return { key: process.env[envName], apiKeyId: null }
  }
  return { key: null, apiKeyId: null }
}

async function getUserChoice(userId, type) {
  const settings = await queryOne('SELECT * FROM settings WHERE user_id = ?', [userId])
  for (const column of SETTINGS_COLUMN[type]) {
    const value = settings?.[column]
    if (value && REGISTRY[type][value] !== undefined) return value
  }
  return DEFAULTS[type]
}

async function resolveApiKeyRow(userId, providerId) {
  const rows = await query(
    `SELECT id, encrypted_key, priority FROM api_keys WHERE user_id = ? AND provider = ? AND is_active = TRUE ORDER BY priority ASC, created_date ASC`,
    [userId, providerId]
  )
  const out = []
  for (const row of rows) {
    if (!row.encrypted_key) continue
    try {
      const key = decrypt(row.encrypted_key)
      if (key) out.push({ key, apiKeyId: row.id })
    } catch (_) {}
  }
  return out
}

// Ordered candidates for failover (minimal pool): user keys by priority →
// env fallback → keyless. Never throws for missing keys; caller decides.
export async function listProvidersForCapability(userId, type, { id } = {}) {
  const factories = REGISTRY[type] || {}
  const preferred = id || (await getUserChoice(userId, type))
  const order = preferred === 'mock'
    ? ['mock']
    : [preferred, ...Object.keys(factories).filter((k) => k !== preferred && k !== 'mock')]
  const candidates = []
  for (const providerId of order) {
    const factory = factories[providerId]
    if (factory === undefined || factory === null) continue
    if (KEYLESS.has(providerId)) {
      candidates.push({ id: providerId, provider: factory(null), apiKeyId: null })
      continue
    }
    let rows = []
    try {
      rows = await resolveApiKeyRow(userId, providerId)
    } catch (_) {
      rows = []
    }
    for (const r of rows) {
      try {
        candidates.push({ id: providerId, provider: factory(r.key), apiKeyId: r.apiKeyId })
      } catch (_) {}
    }
    // Env fallback as one candidate when no DB keys.
    if (!rows.length) {
      for (const envName of ENV_KEYS[providerId] || []) {
        if (process.env[envName]) {
          try {
            candidates.push({ id: providerId, provider: factory(process.env[envName]), apiKeyId: null })
          } catch (_) {}
          break
        }
      }
    }
  }
  // Demo mode: chỉ dùng mock khi KHÔNG có provider thật nào. Mock không được
  // tham gia failover của provider thật (sẽ làm sai base/styled fallback semantics).
  if (candidates.length === 0) {
    const fallback = mockCandidate(type, factories)
    if (fallback) candidates.push(fallback)
  }
  return candidates
}

export async function getProvider(userId, type, { id } = {}) {
  const providerId = id || (await getUserChoice(userId, type))
  const factory = REGISTRY[type]?.[providerId]
  if (factory === undefined) {
    throw new ProviderError(
      `Không có nhà cung cấp '${type}' với id '${providerId}'. Các lựa chọn hợp lệ: ${Object.keys(REGISTRY[type] || {}).join(', ')}`
    )
  }
  if (factory === null) {
    throw new ProviderError(
      `${PROVIDER_LABELS[providerId] || providerId} chưa được hỗ trợ trên máy chủ này. Hãy chọn nhà cung cấp khác trong Cài đặt.`
    )
  }
  // Google Translate là keyless nhưng cần Apps Script URL. Demo mode không có
  // URL → dùng mock để pipeline không bắn CONFIGURATION khi gọi translate.
  if (providerId === 'google_translate' && isDemoMode() && !String(process.env.GOOGLE_TRANSLATE_SCRIPT_URL || '').trim()) {
    const fallback = mockCandidate(type, REGISTRY[type])
    if (fallback) return fallback
  }
  if (KEYLESS.has(providerId)) {
    return { id: providerId, provider: factory(null), apiKeyId: null }
  }
  const { key: apiKey, apiKeyId } = await resolveApiKey(userId, providerId)
  if (!apiKey) {
    const fallback = mockCandidate(type, REGISTRY[type])
    if (fallback) return fallback
    throw new ProviderError(
      `Chưa cấu hình API key cho ${PROVIDER_LABELS[providerId] || providerId}. Thêm key tại trang API Keys (provider: ${providerId}) hoặc đặt biến môi trường ${(ENV_KEYS[providerId] || []).join(' / ')}`,
      'PROV_001'
    )
  }
  return { id: providerId, provider: factory(apiKey), apiKeyId }
}

export default { getProvider, listProvidersForCapability, PROVIDER_LABELS, ProviderError }
