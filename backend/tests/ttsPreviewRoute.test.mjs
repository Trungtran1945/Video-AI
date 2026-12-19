import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import express from 'express'
import { once } from 'node:events'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-tts-preview-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')

const { initSchema } = await import('../src/db/schema.js')
const { insert } = await import('../src/db/query.js')
const { generateAccessToken } = await import('../src/middleware/auth.js')
const providersRouter = (await import('../src/routes/v1/providers.js')).default

await initSchema()

const user = { id: 'tts-preview-user', email: 'tts-preview@test.local', role: 'user', password: 'test' }
await insert('users', user)
const token = generateAccessToken(user)

let failures = 0
function assert(condition, message) {
  if (condition) console.log('PASS:', message)
  else { failures += 1; console.error('FAIL:', message) }
}

const app = express()
app.use(express.json())
app.use('/storage', express.static(process.env.STORAGE_DIR))
app.use('/api/v1/providers', providersRouter)
const server = app.listen(0)
await once(server, 'listening')
const port = server.address().port
const baseUrl = `http://127.0.0.1:${port}`

async function postPreview(body, { auth = true } = {}) {
  const res = await fetch(`${baseUrl}/api/v1/providers/tts/preview`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(auth ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
  let json = null
  try { json = await res.json() } catch (_) {}
  return { status: res.status, body: json }
}

// 1. Chưa đăng nhập → 401
const noAuth = await postPreview({ voiceProvider: 'mock' }, { auth: false })
assert(noAuth.status === 401, `chưa đăng nhập -> 401 (được ${noAuth.status})`)

// 2. Provider không tồn tại → 400
const unknown = await postPreview({ voiceProvider: 'khong-ton-tai' })
assert(unknown.status === 400, `provider lạ -> 400 (được ${unknown.status})`)

// 3. Text quá dài → 400
const tooLong = await postPreview({ voiceProvider: 'mock', text: 'a'.repeat(121) })
assert(tooLong.status === 400, `text > 120 ký tự -> 400 (được ${tooLong.status})`)

// 4. Preview bằng mock provider (text mặc định) → 200 + file nghe được qua /storage
const ok = await postPreview({ voiceProvider: 'mock', voiceId: 'giong-thu' })
assert(ok.status === 200, `mock preview -> 200 (được ${ok.status}: ${JSON.stringify(ok.body)})`)
assert(ok.body?.provider === 'mock', 'body.provider = mock')
assert(ok.body?.voice === 'giong-thu', 'body.voice echo voiceId đã gửi')
assert(String(ok.body?.audioUrl || '').startsWith('/storage/tmp/tts-preview/'), 'audioUrl thuộc /storage/tmp/tts-preview/')
assert(Number(ok.body?.durationSec) > 0, 'durationSec > 0')

const audioRes = await fetch(`${baseUrl}${ok.body.audioUrl}`)
const audioBuf = Buffer.from(await audioRes.arrayBuffer())
assert(audioRes.status === 200 && audioBuf.length > 44, `GET audioUrl -> 200, ${audioBuf.length} bytes`)

// 5. Gọi trùng → cache hit, cùng audioUrl
const cached = await postPreview({ voiceProvider: 'mock', voiceId: 'giong-thu' })
assert(cached.status === 200 && cached.body?.audioUrl === ok.body.audioUrl, 'lần 2 cùng audioUrl (cache)')
assert(cached.body?.cached === true, 'lần 2 cached=true')

server.close()
if (failures) { console.error(`FAILURES: ${failures}`); process.exit(1) }
console.log('ALL PASS')
