// Global default subtitle style: settings persistence + inheritance on new projects.
// Run: node backend/tests/subtitleStyleDefaults.test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import { once } from 'node:events'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-substyle-defaults-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.NODE_ENV = 'test'
process.env.MAX_CONCURRENT_PROJECTS_PER_USER = '10'

const { initSchema } = await import('../src/db/schema.js')
const { insert, query, queryOne } = await import('../src/db/query.js')
const { generateAccessToken } = await import('../src/middleware/auth.js')
const projectsMod = await import('../src/routes/v1/projects.js')
const settingsRouter = (await import('../src/routes/v1/settings.js')).default

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const deps = projectsMod.createProjectPostDeps || {}
if (typeof deps.runPipeline === 'function') deps.runPipeline = () => Promise.resolve()
if (typeof deps.copyTranscript === 'function') deps.copyTranscript = () => Promise.resolve()

const user = { id: 'substyle-default-user', email: 'substyle-default@test.local', role: 'user', password: 'x' }
await query('DELETE FROM projects WHERE user_id = ?', [user.id])
await query('DELETE FROM settings WHERE user_id = ?', [user.id])
await query('DELETE FROM users WHERE id = ?', [user.id])
await insert('users', user)
const token = generateAccessToken(user)
const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` }

const preset = await queryOne('SELECT id FROM style_presets WHERE slug = ?', ['sat-nghia'])
if (!preset) {
  await query('INSERT INTO style_presets (id, slug, name, description, system_prompt, is_system) VALUES (?, ?, ?, ?, ?, ?)',
    ['preset-defaults', 'sat-nghia', 'Sat nghia', 'seed', 'seed', true])
}

const app = express()
app.use(express.json())
app.use('/projects', projectsMod.default)
app.use('/settings', settingsRouter)
const server = app.listen(0)
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}`

const globalStyle = {
  fontFamily: 'DejaVu Sans', bold: false, italic: true, fontSize: 30,
  fontColor: '#FFD400', backgroundColor: '#00FF00',
  box: { x: 0.1, y: 0.7, w: 0.7, h: 0.2 },
}

const putRes = await fetch(`${base}/settings`, { method: 'PUT', headers, body: JSON.stringify({ default_subtitle_style: globalStyle }) })
const putBody = await putRes.json()
assert(putRes.status === 200, `PUT settings returns 200 (got ${putRes.status})`)
assert(putBody.default_subtitle_style?.fontColor === '#FFD400', `global style persisted as a JSON object (got ${JSON.stringify(putBody.default_subtitle_style)})`)
assert(putBody.default_subtitle_style?.box?.w === 0.7, `global box geometry persisted (got ${JSON.stringify(putBody.default_subtitle_style?.box)})`)

const getBody = await (await fetch(`${base}/settings`, { headers })).json()
assert(getBody.default_subtitle_style?.fontFamily === 'DejaVu Sans', `GET settings returns the global style object (got ${JSON.stringify(getBody.default_subtitle_style)})`)

const dubBody = (title, subtitleStyle) => ({
  mode: 'TRANSLATE_DUB', title, sourceVideoKey: 'uploads/x.mp4',
  copyrightAcknowledged: true, stylePreset: 'sat-nghia', videoHash: 'vh-default',
  ...(subtitleStyle ? { params: { subtitleStyle } } : {}),
})

const inherited = await fetch(`${base}/projects`, { method: 'POST', headers, body: JSON.stringify(dubBody('inherits-default')) })
const inheritedBody = await inherited.json()
assert(inherited.status === 202, `new dub project created (got ${inherited.status})`)
const inheritedRow = await queryOne('SELECT params FROM projects WHERE id = ?', [inheritedBody.id])
assert(JSON.parse(inheritedRow.params).subtitleStyle?.fontColor === '#FFD400', 'new project inherits global subtitle style')

const explicit = await fetch(`${base}/projects`, { method: 'POST', headers, body: JSON.stringify(dubBody('explicit-style', { fontColor: '#123456', fontSize: 55 })) })
const explicitBody = await explicit.json()
const explicitRow = await queryOne('SELECT params FROM projects WHERE id = ?', [explicitBody.id])
assert(JSON.parse(explicitRow.params).subtitleStyle?.fontColor === '#123456', 'explicit per-project style wins over global default')

// SUMMARY used to never inherit the default (only the DUB branch read it).
const summaryRes = await fetch(`${base}/projects`, {
  method: 'POST', headers,
  body: JSON.stringify({
    mode: 'SUMMARY', title: 'summary-inherits', sourceVideoKey: 'uploads/x.mp4',
    copyrightAcknowledged: true, videoHash: 'vh-summary',
  }),
})
const summaryBody = await summaryRes.json()
assert(summaryRes.status === 202, `new summary project created (got ${summaryRes.status})`)
const summaryRow = await queryOne('SELECT params FROM projects WHERE id = ?', [summaryBody.id])
assert(JSON.parse(summaryRow.params).subtitleStyle?.fontColor === '#FFD400', 'SUMMARY project inherits global subtitle style')

// SCRIPT_TO_VIDEO: subtitleStyle must survive the params whitelist and inherit.
async function makeScriptUpload(id) {
  await insert('script_uploads', {
    id, user_id: user.id, filename: `${id}.txt`, mime: 'text/plain', byte_size: 10,
    char_count: 10, sha256: `sha-${id}`, storage_key: `scripts/${id}.txt`, status: 'ready',
  })
}
await makeScriptUpload('su-substyle-1')
const scriptRes = await fetch(`${base}/projects`, {
  method: 'POST', headers,
  body: JSON.stringify({
    mode: 'SCRIPT_TO_VIDEO', title: 'script-inherits', scriptUploadId: 'su-substyle-1',
    copyrightAcknowledged: true, aspectRatio: '16:9',
  }),
})
const scriptBody = await scriptRes.json()
assert(scriptRes.status === 202, `new script project created (got ${scriptRes.status})`)
const scriptRow = await queryOne('SELECT params FROM projects WHERE id = ?', [scriptBody.id])
assert(JSON.parse(scriptRow.params).subtitleStyle?.fontColor === '#FFD400', 'SCRIPT_TO_VIDEO project inherits global subtitle style')

await makeScriptUpload('su-substyle-2')
const scriptExplicitRes = await fetch(`${base}/projects`, {
  method: 'POST', headers,
  body: JSON.stringify({
    mode: 'SCRIPT_TO_VIDEO', title: 'script-explicit', scriptUploadId: 'su-substyle-2',
    copyrightAcknowledged: true, aspectRatio: '16:9',
    params: { subtitleStyle: { fontColor: '#123456' } },
  }),
})
const scriptExplicitBody = await scriptExplicitRes.json()
const scriptExplicitRow = await queryOne('SELECT params FROM projects WHERE id = ?', [scriptExplicitBody.id])
assert(JSON.parse(scriptExplicitRow.params).subtitleStyle?.fontColor === '#123456',
  'SCRIPT_TO_VIDEO keeps an explicit subtitleStyle in params (whitelist)')

// Invalid values are normalised rather than rejected on the settings route.
const badRes = await fetch(`${base}/settings`, {
  method: 'PUT', headers,
  body: JSON.stringify({ default_subtitle_style: { ...globalStyle, fontFamily: 'Comic Sans', fontSize: 999 } }),
})
const badBody = await badRes.json()
assert(badRes.status === 200 && badBody.default_subtitle_style?.fontFamily === 'Arial' && badBody.default_subtitle_style?.fontSize === 120,
  'invalid global style is normalised before persistence')

server.closeAllConnections?.()
await new Promise((resolve) => server.close(resolve))
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
setTimeout(() => process.exit(failures > 0 ? 1 : 0), 250)
