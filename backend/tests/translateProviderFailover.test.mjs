// Provider failover (Muc 1): with a Gemini key exhausted (quota) and an
// OpenAI key configured as backup, dub.translate must fail over to OpenAI
// mid-stage instead of dying. Exercises the real registry/env candidate
// ordering and withProviderFailover used by dubTranslate.
// Run: node tests/translateProviderFailover.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-failover-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.GEMINI_API_KEY = 'test-gemini-key'
process.env.OPENAI_API_KEY = 'test-openai-key'
process.env.GEMINI_RPM = '1000'
delete process.env.GOOGLE_TRANSLATE_SCRIPT_URL

const { initSchema } = await import('../src/db/schema.js')
const { query, run } = await import('../src/db/query.js')
const { default: dubTranslate } = await import('../src/pipeline/stages/dubTranslate.js')

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const realFetch = globalThis.fetch
const SOURCES = ['hello world', 'good morning', 'see you later', 'have fun']
const BASES = ['xin chào thế giới', 'chào buổi sáng', 'hẹn gặp lại', 'chúc vui vẻ']
let geminiCalls = 0
let openaiCalls = 0

globalThis.fetch = async (url) => {
  const u = String(url)
  if (u.includes('generativelanguage.googleapis.com')) {
    geminiCalls++
    return {
      ok: false,
      status: 429,
      json: async () => ({ error: { message: 'You exceeded your current quota. Quota: generate_content_free_tier_requests' } }),
      headers: { get: () => null },
    }
  }
  if (u.includes('api.openai.com')) {
    openaiCalls++
    const content = JSON.stringify({
      translations: BASES.map((t, i) => ({ id: String(i + 1), translation: t })),
    })
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }),
      headers: { get: () => null },
    }
  }
  return { ok: false, status: 404, json: async () => ({}), headers: { get: () => null } }
}

const userId = 'ufo1'
const projectId = 'pfo1'
await run("INSERT INTO users (id, email, password) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [userId, 'ufo1@example.com', 'pw'])
await run('INSERT OR IGNORE INTO settings (user_id, active_llm_provider, active_translate_provider) VALUES (?, ?, ?)',
  [userId, 'gemini', 'google_translate'])
await run('INSERT INTO projects (id, user_id, mode, title, params) VALUES (?, ?, ?, ?, ?)',
  [projectId, userId, 'TRANSLATE_DUB', 'Failover', JSON.stringify({ targetLanguage: 'vi', sourceLanguage: 'en', enableDubbing: false })])
for (let i = 0; i < SOURCES.length; i++) {
  await run('INSERT INTO transcript_segments (id, project_id, index_num, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?, ?)',
    [`fo_seg_${i}`, projectId, i, i * 2, i * 2 + 1.8, SOURCES[i]])
}

const project = (await query('SELECT * FROM projects WHERE id = ?', [projectId]))[0]
let res = null
let err = null
try {
  res = await dubTranslate({ project, job: { id: 'job-fo' }, setProgress: () => {}, signal: undefined })
} catch (e) { err = e }

assert(!err, `stage succeeds via failover (err: ${String(err?.message || '').slice(0, 160)})`)
assert(res?.translatedCount === 4, `all 4 translated (got ${res?.translatedCount})`)
assert(geminiCalls >= 1, `gemini attempted first (calls=${geminiCalls})`)
assert(openaiCalls >= 1, `openai used after gemini quota (calls=${openaiCalls})`)
const rows = await query('SELECT translation FROM transcript_segments WHERE project_id = ? ORDER BY index_num ASC', [projectId])
assert(rows[0]?.translation === BASES[0] && rows[3]?.translation === BASES[3], 'openai translations persisted')

globalThis.fetch = realFetch
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
