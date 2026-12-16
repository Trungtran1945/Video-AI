// PATCH /projects/:id/segments/:segmentId/translation — sửa tay bản dịch khi
// dub.translate quarantine. Incident 2026-12-15: user không thể lưu bản sửa
// đúng cho câu số/mã ("A3", "556") vì gate coi nguyên văn là untranslated copy,
// và câu fragment ngắn dịch tự nhiên dài bị length implausible.
// Test này khoá hợp đồng HTTP: các bản sửa ĐÚNG phải lưu được (200), bản sửa
// sai nghĩa/sai số vẫn bị 422.
// Run: node backend/tests/translationManualEdit.test.mjs
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import express from 'express'
import { once } from 'node:events'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-manual-translation-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')

const { initSchema } = await import('../src/db/schema.js')
const { insert, queryOne } = await import('../src/db/query.js')
const { generateAccessToken } = await import('../src/middleware/auth.js')
const projectsRouter = (await import('../src/routes/v1/projects.js')).default

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const user = { id: 'manual-edit-user', email: 'manual-edit@test.local', role: 'user', password: 'test' }
await insert('users', user)
const token = generateAccessToken(user)

const projectId = 'manual-edit-project'
await insert('projects', {
  id: projectId,
  user_id: user.id,
  mode: 'TRANSLATE_DUB',
  title: 'Manual translation edit',
  status: 'failed',
  language: 'vi',
  params: JSON.stringify({ targetLanguage: 'vi', sourceLanguage: 'zh', stylePreset: 'sat-nghia' }),
  transcript_version: 0,
})

const sources = [
  ['seg-a3', 'A3'],
  ['seg-556', '556'],
  ['seg-words', 'hai nghìn ba trăm'],
  ['seg-short-cjk', '好補深了'],
  ['seg-copy', 'hello world test case'],
  ['seg-number', 'I have 2 apples'],
]
for (let i = 0; i < sources.length; i++) {
  await insert('transcript_segments', {
    id: sources[i][0],
    project_id: projectId,
    index_num: i,
    start_sec: i * 2,
    end_sec: i * 2 + 1.8,
    text: sources[i][1],
  })
}

const app = express()
app.use(express.json())
app.use('/api/v1/projects', projectsRouter)
const server = app.listen(0)
await once(server, 'listening')
const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/projects`

let revision = 0
async function patchTranslation(segmentId, translation) {
  const res = await fetch(`${baseUrl}/${projectId}/segments/${segmentId}/translation`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ translation, revision }),
  })
  const body = await res.json().catch(() => null)
  if (res.status === 200) revision = body.revision
  return { status: res.status, body }
}

try {
  // ── Các bản sửa ĐÚNG phải lưu được ──────────────────────────────────
  const a3 = await patchTranslation('seg-a3', 'A3')
  assert(a3.status === 200, `RC1 "A3" -> "A3" saves (got ${a3.status}: ${a3.body?.message || ''})`)
  const a3Row = await queryOne('SELECT translation, is_translation_manually_edited FROM transcript_segments WHERE id = ?', ['seg-a3'])
  assert(a3Row?.translation === 'A3' && Number(a3Row?.is_translation_manually_edited) === 1, 'RC1 A3 persisted as manual translation')

  const num = await patchTranslation('seg-556', 'năm trăm năm mươi sáu')
  assert(num.status === 200, `RC2 "556" -> spelled number saves (got ${num.status}: ${num.body?.message || ''})`)

  const spelled = await patchTranslation('seg-words', '2300')
  assert(spelled.status === 200, `RC2 spelled number -> digits saves (got ${spelled.status}: ${spelled.body?.message || ''})`)

  const natural = await patchTranslation('seg-short-cjk', 'Việc bổ sung những thông tin còn thiếu là điều tốt.')
  assert(natural.status === 200, `RC3 natural short-fragment translation saves (got ${natural.status}: ${natural.body?.message || ''})`)

  // ── Bản sửa SAI vẫn phải bị chặn 422 ────────────────────────────────
  const copy = await patchTranslation('seg-copy', 'hello world test case')
  assert(copy.status === 422, `RC1 natural-language copy still rejected (got ${copy.status})`)

  const wrongNumber = await patchTranslation('seg-number', 'Tôi có 3 quả táo')
  assert(wrongNumber.status === 422, `RC2 wrong number still rejected (got ${wrongNumber.status})`)
  const failed = await queryOne('SELECT translation FROM transcript_segments WHERE id = ?', ['seg-number'])
  assert(!failed?.translation, 'RC2 rejected edit did not persist')
} finally {
  server.close()
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
