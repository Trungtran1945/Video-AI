// PATCH /projects/:id/subtitle-style: persist, validation, stale marking.
// Run: node backend/tests/subtitleStyleEndpoint.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { once } from 'node:events'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-substyle-http-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')

const { initSchema } = await import('../src/db/schema.js')
const { insert, queryOne } = await import('../src/db/query.js')
const { generateAccessToken } = await import('../src/middleware/auth.js')
const projectsRouter = (await import('../src/routes/v1/projects.js')).default

await initSchema()

const user = { id: 'substyle-user', email: 'substyle@test.local', role: 'user', password: 'test' }
await insert('users', user)
const token = generateAccessToken(user)

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const app = express()
app.use(express.json())
app.use('/api/v1/projects', projectsRouter)
const server = app.listen(0)
await once(server, 'listening')
const port = server.address().port
const base = `http://127.0.0.1:${port}/api/v1/projects`

async function makeProject(id) {
  await insert('projects', {
    id, user_id: user.id, mode: 'TRANSLATE_DUB', title: 'Subtitle style',
    status: 'completed', language: 'vi', params: '{}', transcript_version: 2,
  })
  await insert('outputs', {
    id: `${id}-out`, project_id: id, storage_key: `${id}/final.mp4`,
    status: 'success', transcript_version: 2,
  })
}
async function patch(id, body) {
  const res = await fetch(`${base}/${id}/subtitle-style`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  let json = null
  try { json = await res.json() } catch (_) {}
  return { status: res.status, body: json }
}

const valid = {
  fontFamily: 'DejaVu Sans', bold: false, italic: true, fontSize: 30,
  fontColor: '#12abcd', backgroundColor: '#102030',
  box: { x: 0.1, y: 0.2, w: 0.6, h: 0.3 },
}

// 1. Valid payload persists normalized style and marks output stale by bumping revision.
await makeProject('substyle-ok')
const ok = await patch('substyle-ok', valid)
assert(ok.status === 200, `valid style returns 200 (got ${ok.status})`)
assert(ok.body?.params?.subtitleStyle?.fontColor === '#12ABCD', 'style is normalised before persistence')
assert(ok.body?.outputStale === true, 'output is marked stale after style change')
const row = await queryOne('SELECT params, transcript_version FROM projects WHERE id = ?', ['substyle-ok'])
assert(JSON.parse(row.params).subtitleStyle.box.w === 0.6, 'style persisted in projects.params')
assert(Number(row.transcript_version) === 3, 'transcript_version bumped once')

// 2. Bad fields are rejected without writing.
await makeProject('substyle-bad')
const cases = [
  [{ fontFamily: 'Comic Sans' }, 'fontFamily'],
  [{ fontColor: 'red' }, 'fontColor'],
  [{ backgroundColor: '#GGGGGG' }, 'backgroundColor'],
  [{ fontSize: 999 }, 'fontSize'],
  [{ box: { x: 0.8, y: 0.1, w: 0.5, h: 0.2 } }, 'box'],
  [{ opacity: 0.5 }, 'opacity'],
]
for (const [payload, field] of cases) {
  const r = await patch('substyle-bad', payload)
  assert(r.status === 400 && r.body?.field === field, `rejects invalid ${field} (got ${r.status}/${r.body?.field})`)
}
const untouched = await queryOne('SELECT params, transcript_version FROM projects WHERE id = ?', ['substyle-bad'])
assert(untouched.params === '{}' && Number(untouched.transcript_version) === 2, 'rejected payload writes nothing')

server.closeAllConnections?.()
await new Promise((resolve) => server.close(resolve))
console.log('\nALL PASS')
// Redis reconnect handles from the imported router keep the loop alive on Windows.
setTimeout(() => process.exit(failures > 0 ? 1 : 0), 250)
