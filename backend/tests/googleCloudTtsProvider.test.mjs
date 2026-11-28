import assert from 'node:assert/strict'
import { GoogleCloudTts } from '../src/providers/tts/googleCloudTts.js'
import { PROVIDER_LABELS, getProvider, listProvidersForCapability } from '../src/providers/registry.js'
import { buildTtsCacheInput, ttsClipKey } from '../src/lib/ttsCacheKey.js'
import { classifyProviderError, ERROR_CODES } from '../src/lib/providerErrors.js'

async function runTests() {
  console.log('[test] 1. Constructor defaults')
  const p = new GoogleCloudTts('test-key')
  assert.equal(p.id, 'google_cloud_tts')
  assert.equal(p.voice, 'vi-VN-Wavenet-A')
  assert.equal(p.languageCode, 'vi-VN')

  console.log('[test] 2. Registry label & candidate order')
  assert.equal(PROVIDER_LABELS.google_cloud_tts, 'Google Cloud TTS (4M ký tự/tháng miễn phí)')
  const savedKey = process.env.GOOGLE_CLOUD_TTS_API_KEY
  process.env.GOOGLE_CLOUD_TTS_API_KEY = 'test-key-not-a-secret'
  try {
    const resolved = await getProvider('test-user', 'tts', { id: 'google_cloud_tts' })
    assert.equal(resolved.id, 'google_cloud_tts')
    const candidates = await listProvidersForCapability('test-user', 'tts', { id: 'edge_tts' })
    const ids = candidates.map((c) => c.id)
    assert.equal(ids[0], 'edge_tts', 'edge_tts là provider mặc định đứng đầu')
    assert.ok(ids.indexOf('google_cloud_tts') > -1, 'google_cloud_tts có trong failover pool')
    assert.ok(ids.indexOf('google_cloud_tts') < ids.indexOf('google_tts'), 'Google Cloud TTS đứng trước gTTS fallback')
  } finally {
    if (savedKey === undefined) delete process.env.GOOGLE_CLOUD_TTS_API_KEY
    else process.env.GOOGLE_CLOUD_TTS_API_KEY = savedKey
  }

  console.log('[test] 3. Cache key identity')
  const a = ttsClipKey(buildTtsCacheInput({ provider: 'google_cloud_tts', voice: 'vi-VN-Wavenet-A', model: 'vi-VN-Wavenet-A', text: 'Xin chào', speed: 1 }))
  const b = ttsClipKey(buildTtsCacheInput({ provider: 'google_cloud_tts', voice: 'vi-VN-Wavenet-B', model: 'vi-VN-Wavenet-B', text: 'Xin chào', speed: 1 }))
  assert.equal(a.length, 64)
  assert.notEqual(a, b, 'voice khác nhau → cache key khác nhau')

  console.log('[test] 4. Error paths')
  const noKey = new GoogleCloudTts()
  await assert.rejects(
    () => noKey.synthesize({ text: 'Xin chào', outPath: 'storage/tmp/gcts_no_key.mp3' }),
    (err) => err.code === ERROR_CODES.PROVIDER_AUTH_FAILED
  )
  await assert.rejects(
    () => p.synthesize({ text: '   ', outPath: 'storage/tmp/gcts_empty.mp3' }),
    (err) => err.code === ERROR_CODES.PROVIDER_INVALID_REQUEST
  )
  const rateErr = new Error('TTS (Google Cloud) lỗi: quota exceeded for project')
  rateErr.status = 429
  assert.equal(classifyProviderError(rateErr).code, ERROR_CODES.PROVIDER_QUOTA_EXCEEDED)

  console.log('\nALL PASS')
}

runTests().catch((err) => {
  console.error(err)
  process.exit(1)
})
