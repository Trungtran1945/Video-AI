import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { VieNeuTts } from '../src/providers/tts/vieneuTts.js'
import { PROVIDER_LABELS, getProvider, listProvidersForCapability } from '../src/providers/registry.js'
import { buildTtsCacheInput, ttsClipKey } from '../src/lib/ttsCacheKey.js'
import { ERROR_CODES } from '../src/lib/providerErrors.js'
import { probe } from '../src/media/ffmpeg.js'

function makeRealWav(seconds = 1, sampleRate = 24000) {
  // PCM s16 mono silence — đủ thật để FFmpeg decode/convert.
  const dataBytes = seconds * sampleRate * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  return buf
}

async function runTests() {
  const savedEnv = {}
  for (const k of ['VIENEU_URL', 'VIENEU_HOST', 'VIENEU_PORT', 'VIENEU_VOICE', 'VIENEU_MODEL']) {
    savedEnv[k] = process.env[k]
    delete process.env[k]
  }

  try {
    console.log('[test] 1. VieNeu constructor & default config')
    const p = new VieNeuTts()
    assert.equal(p.id, 'vieneu')
    assert.equal(p.model, 'vieneu-v3-turbo')
    assert.equal(p.voice, 'Hải Đăng')
    assert.equal(p.baseUrl, 'http://127.0.0.1:8000')

    console.log('[test] 2. Registry label & keyless resolution')
    assert.equal(PROVIDER_LABELS.vieneu, 'VieNeu-TTS (Local, tiếng Việt)')
    const resolved = await getProvider('test-user', 'tts', { id: 'vieneu' })
    assert.equal(resolved.id, 'vieneu')
    const candidates = await listProvidersForCapability('test-user', 'tts', { id: 'vieneu' })
    assert.equal(candidates[0].id, 'vieneu', 'vieneu đứng đầu khi được chọn')
    assert.equal(candidates[0].apiKeyId, null, 'vieneu keyless → apiKeyId null')
    assert.ok(candidates.some((c) => c.id === 'edge_tts'), 'edge_tts vẫn trong failover pool')

    console.log('[test] 3. Cache key identity theo voice')
    const a = ttsClipKey(buildTtsCacheInput({ provider: 'vieneu', voice: 'Hải Đăng', model: 'vieneu-v3-turbo', text: 'Xin chào', speed: 1 }))
    const b = ttsClipKey(buildTtsCacheInput({ provider: 'vieneu', voice: 'Mai Anh', model: 'vieneu-v3-turbo', text: 'Xin chào', speed: 1 }))
    assert.equal(a.length, 64)
    assert.notEqual(a, b)

    console.log('[test] 4. Mock VieNeu sidecar (health & speech)')
    const realWav = makeRealWav(1)
    let lastBody = null
    let healthCalls = 0
    const server = http.createServer((req, res) => {
      if (req.url === '/health') {
        healthCalls++
        if (healthCalls === 1) {
          res.writeHead(503, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ error: { message: 'loading' } }))
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ status: 'ok', backend: 'onnx', max_streams: 1 }))
      }
      if (req.url === '/v1/audio/speech') {
        let chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', () => {
          try { lastBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (_) { lastBody = null }
          if (lastBody?.voice === 'Giọng Không Có') {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            return res.end(JSON.stringify({ error: { message: "unknown voice 'Giọng Không Có'; see GET /v1/voices" } }))
          }
          if (lastBody?.voice === 'Bận') {
            res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' })
            return res.end(JSON.stringify({ error: { message: 'server busy: queue full' } }))
          }
          res.writeHead(200, { 'Content-Type': 'audio/wav' })
          res.end(realWav)
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const port = server.address().port
    const vn = new VieNeuTts()
    vn.baseUrl = `http://127.0.0.1:${port}`

    try {
      // waitForReady: 503 lần đầu (đang tải model) → retry đến khi ok.
      assert.equal(await vn.waitForReady(10000), true, 'waitForReady true sau khi sidecar sẵn sàng')
      const health = await vn.checkHealth()
      assert.equal(health.ok, true)
      assert.equal(health.backend, 'onnx')

      // Đích .mp3: PHẢI xin response_format=wav (mp3 → VieNeu 400), tự convert.
      const tmpMp3 = path.resolve('storage/tmp/test_vieneu.mp3')
      const synth = await vn.synthesize({ text: 'Xin chào các bạn', outPath: tmpMp3, voice: 'Mai Anh', speed: 1 })
      assert.equal(synth.provider, 'vieneu')
      assert.equal(lastBody.response_format, 'wav', 'luôn xin wav kể cả khi đích là mp3')
      assert.equal(lastBody.voice, 'Mai Anh')
      assert.equal(lastBody.model, 'vieneu-v3-turbo')
      assert.equal(lastBody.input, 'Xin chào các bạn')
      assert.equal(lastBody.speed, undefined, 'không gửi speed (server bỏ qua; xử lý atempo ở client)')
      assert.ok(fs.existsSync(tmpMp3))
      const mp3Info = await probe(tmpMp3)
      assert.ok(String(mp3Info.formatName).includes('mp3'), `output là mp3 thật (format=${mp3Info.formatName})`)
      try { fs.unlinkSync(tmpMp3) } catch (_) {}

      // speed ≠ 1 → atempo tại chỗ: wav 1s ở 1.25x ≈ 0.8s.
      const tmpWav = path.resolve('storage/tmp/test_vieneu_tempo.wav')
      const tempoRes = await vn.synthesize({ text: 'Đọc nhanh hơn', outPath: tmpWav, speed: 1.25 })
      assert.equal(lastBody.voice, 'Hải Đăng', 'không truyền voice → dùng provider.voice mặc định')
      assert.ok(tempoRes.durationSec > 0.6 && tempoRes.durationSec < 1.0, `atempo rút ngắn còn ~0.8s (được ${tempoRes.durationSec}s)`)
      try { fs.unlinkSync(tmpWav) } catch (_) {}

      // Lỗi HTTP ánh xạ đúng mã.
      await assert.rejects(
        () => vn.synthesize({ text: 'Xin chào', outPath: path.resolve('storage/tmp/x.mp3'), voice: 'Giọng Không Có' }),
        (err) => err.code === ERROR_CODES.PROVIDER_INVALID_REQUEST,
        'voice lạ → PROVIDER_INVALID_REQUEST'
      )
      await assert.rejects(
        () => vn.synthesize({ text: 'Xin chào', outPath: path.resolve('storage/tmp/x.mp3'), voice: 'Bận' }),
        (err) => err.code === ERROR_CODES.PROVIDER_RATE_LIMITED,
        '429 queue đầy → PROVIDER_RATE_LIMITED'
      )
      await assert.rejects(
        () => vn.synthesize({ text: '   ', outPath: path.resolve('storage/tmp/x.mp3') }),
        (err) => err.code === ERROR_CODES.PROVIDER_INVALID_REQUEST,
        'text rỗng → PROVIDER_INVALID_REQUEST'
      )
    } finally {
      await new Promise((r) => server.close(r))
    }

    console.log('[test] 5. Sidecar chưa chạy → PROVIDER_UNAVAILABLE có hướng dẫn')
    const dead = new VieNeuTts()
    const probeServer = http.createServer()
    await new Promise((r) => probeServer.listen(0, '127.0.0.1', r))
    const deadPort = probeServer.address().port
    await new Promise((r) => probeServer.close(r))
    dead.baseUrl = `http://127.0.0.1:${deadPort}`
    await assert.rejects(
      () => dead.synthesize({ text: 'Xin chào', outPath: path.resolve('storage/tmp/dead.mp3') }),
      (err) => err.code === ERROR_CODES.PROVIDER_UNAVAILABLE && /8000|VIENEU_URL|openai_speech/.test(err.message),
      'ECONNREFUSED → PROVIDER_UNAVAILABLE kèm hướng dẫn khởi động sidecar'
    )

    console.log('\nALL PASS')
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

runTests().catch((err) => {
  console.error(err)
  process.exit(1)
})
