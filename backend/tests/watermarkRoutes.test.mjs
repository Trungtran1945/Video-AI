import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-watermark-http-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.NODE_ENV = 'test'

const { initSchema } = await import('../src/db/schema.js')
const { insert, queryOne } = await import('../src/db/query.js')
const { generateAccessToken } = await import('../src/middleware/auth.js')
const projectsRouter = (await import('../src/routes/v1/projects.js')).default
const { ffmpeg } = await import('../src/media/ffmpeg.js')
const { connection } = await import('../src/queue/connection.js')

await initSchema()
try { connection.disconnect() } catch (_) {}

console.log('=== Watermark HTTP route contract ===')

const owner = { id: 'user-watermark-1', email: 'watermark-1@test.local', role: 'user' }
const stranger = { id: 'user-watermark-2', email: 'watermark-2@test.local', role: 'user' }
await insert('users', { id: owner.id, email: owner.email, role: 'user', password: 'hash' })
await insert('users', { id: stranger.id, email: stranger.email, role: 'user', password: 'hash' })
const ownerToken = generateAccessToken(owner)
const strangerToken = generateAccessToken(stranger)

const projectId = 'proj-watermark-1'
await insert('projects', {
  id: projectId,
  user_id: owner.id,
  title: 'Watermark route test',
  mode: 'TRANSLATE_DUB',
  params: JSON.stringify({}),
  status: 'completed',
})

const app = express()
app.use(express.json())
app.use('/api/v1/projects', projectsRouter)
const server = app.listen(0)
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}/api/v1/projects/${projectId}/watermark`
const auth = (token) => ({ Authorization: `Bearer ${token}` })
const patch = (token, body) => fetch(base, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', ...auth(token) },
  body: JSON.stringify(body),
})

try {
  // 1. Cannot enable before an image exists
  let res = await patch(ownerToken, { enabled: true })
  assert.equal(res.status, 400, 'enable without image -> 400')

  // 2. Validation: unknown fields and out-of-range values rejected
  res = await patch(ownerToken, { imageKey: 'projects/elsewhere/logo.png' })
  assert.equal(res.status, 400, 'client-supplied imageKey -> 400')
  res = await patch(ownerToken, { opacity: 2 })
  assert.equal(res.status, 400, 'opacity > 1 -> 400')
  res = await patch(ownerToken, { widthRatio: 0.01 })
  assert.equal(res.status, 400, 'widthRatio below minimum -> 400')
  res = await patch(ownerToken, { x: 1.5 })
  assert.equal(res.status, 400, 'x > 1 -> 400')

  // 3. Foreign user cannot touch the config
  res = await patch(strangerToken, { opacity: 0.5 })
  assert.equal(res.status, 403, 'foreign user -> 403')

  // 4. Upload a real PNG logo
  const pngPath = path.join(tmpRoot, 'logo.png')
  await ffmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=white:s=200x100:d=1', '-frames:v', '1', pngPath])
  const form = new FormData()
  form.append('file', new Blob([fs.readFileSync(pngPath)], { type: 'image/png' }), 'logo.png')
  res = await fetch(`${base}/image`, {
    method: 'POST',
    headers: auth(ownerToken),
    body: form,
  })
  assert.equal(res.status, 200, `upload png -> 200 (got ${res.status})`)
  const uploaded = await res.json()
  assert.ok(uploaded.watermark.imageKey.startsWith(`projects/${projectId}/watermark/`), uploaded.watermark.imageKey)
  assert.equal(uploaded.watermark.imageWidth, 200)
  assert.equal(uploaded.watermark.imageHeight, 100)
  assert.equal(uploaded.watermark.enabled, false, 'upload alone does not enable')
  const savedAbs = path.join(process.env.STORAGE_DIR, uploaded.watermark.imageKey)
  assert.ok(fs.existsSync(savedAbs), 'logo file stored under storage')

  // 5. SVG and fake images are rejected
  const svgForm = new FormData()
  svgForm.append('file', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'], { type: 'image/svg+xml' }), 'logo.svg')
  res = await fetch(`${base}/image`, { method: 'POST', headers: auth(ownerToken), body: svgForm })
  assert.equal(res.status, 400, 'svg -> 400')

  const fakeForm = new FormData()
  fakeForm.append('file', new Blob(['not an image'], { type: 'image/png' }), 'logo.png')
  res = await fetch(`${base}/image`, { method: 'POST', headers: auth(ownerToken), body: fakeForm })
  assert.equal(res.status, 400, 'fake png -> 400')

  // 6. Enable + position, persisted to params
  res = await patch(ownerToken, { enabled: true, x: 0.95, y: 0.7, widthRatio: 0.25, opacity: 0.5 })
  assert.equal(res.status, 200, `patch ok (got ${res.status})`)
  const patched = await res.json()
  assert.equal(patched.watermark.enabled, true)
  assert.equal(patched.watermark.opacity, 0.5)
  assert.ok(Math.abs(patched.watermark.x + patched.watermark.widthRatio - 1) < 1e-9, 'x clamped inside frame')
  const row = await queryOne('SELECT params FROM projects WHERE id = ?', [projectId])
  const stored = JSON.parse(row.params)
  assert.equal(stored.watermark.enabled, true, 'config persisted in params')
  assert.equal(stored.watermark.imageKey, uploaded.watermark.imageKey)

  // 7. Delete clears image + disables; enabling afterwards fails again
  res = await fetch(`${base}/image`, { method: 'DELETE', headers: auth(ownerToken) })
  assert.equal(res.status, 200, 'delete -> 200')
  const deleted = await res.json()
  assert.equal(deleted.watermark.enabled, false)
  assert.equal(deleted.watermark.imageKey, null)
  assert.equal(fs.existsSync(savedAbs), false, 'logo file removed from storage')

  res = await patch(ownerToken, { enabled: true })
  assert.equal(res.status, 400, 'enable after delete -> 400')

  console.log('watermark route contract ok')
} finally {
  server.close()
  try { connection.disconnect() } catch (_) {}
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

// Force exit like composerHttpRoutes: queue/redis handles outlive the test.
process.exit(0)
