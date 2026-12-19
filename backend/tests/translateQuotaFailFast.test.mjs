// Quota-exhaustion regression: when every LLM key is out of quota the stage
// must fail fast with the quota cause (runner can then label/park it) instead
// of retrying batch after batch until the 900s stage timeout.
// Reproduces project 57e28b94 (393 segments, Gemini quota exhausted).
// Run: node tests/translateQuotaFailFast.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-quota-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.GEMINI_API_KEY = 'test-key'
process.env.GEMINI_RPM = '1000'
delete process.env.GOOGLE_TRANSLATE_SCRIPT_URL

const { initSchema } = await import('../src/db/schema.js')
const { query, run } = await import('../src/db/query.js')
const { default: dubTranslate } = await import('../src/pipeline/stages/dubTranslate.js')

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const realFetch = globalThis.fetch
const mkRes = ({ ok, status, json }) => ({ ok, status, json: async () => json, headers: { get: () => null } })
let geminiCalls = 0

globalThis.fetch = async (url) => {
  const u = String(url)
  if (u.includes('generativelanguage.googleapis.com')) {
    geminiCalls++
    return mkRes({
      ok: false,
      status: 429,
      json: { error: { message: 'You exceeded your current quota. Please check your plan and billing details. Quota: generate_content_free_tier_requests' } },
    })
  }
  return mkRes({ ok: false, status: 404, json: {} })
}

const uniq = `${process.pid}_${Date.now()}`
const userId = `uqf_${uniq}`
const projectId = `pqf_${uniq}`
await run("INSERT INTO users (id, email, password) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [userId, `uqf_${uniq}@example.com`, 'pw'])
await run('INSERT OR IGNORE INTO settings (user_id, active_llm_provider, active_translate_provider) VALUES (?, ?, ?)',
  [userId, 'gemini', 'google_translate'])
await run('INSERT INTO projects (id, user_id, mode, title, params) VALUES (?, ?, ?, ?, ?)',
  [projectId, userId, 'TRANSLATE_DUB', 'Quota', JSON.stringify({ targetLanguage: 'vi', sourceLanguage: 'en', enableDubbing: false })])
const SOURCES = ['hello world', 'good morning', 'see you later', 'have fun']
for (let i = 0; i < SOURCES.length; i++) {
  await run('INSERT INTO transcript_segments (id, project_id, index_num, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?, ?)',
    [`qf_seg_${uniq}_${i}`, projectId, i, i * 2, i * 2 + 1.8, SOURCES[i]])
}

const project = (await query('SELECT * FROM projects WHERE id = ?', [projectId]))[0]
let err = null
try {
  await dubTranslate({ project, job: { id: 'jobqf' }, setProgress: () => {}, signal: undefined })
} catch (e) { err = e }

assert(Boolean(err), 'stage fails instead of hanging')
assert(Boolean(err) && !String(err.message).startsWith('TRANSLATE_NEEDS_REVIEW'), `not masked as NEEDS_REVIEW (got: ${String(err?.message).slice(0, 140)})`)
assert(
  Boolean(err) && (err.errorCode === 'PROVIDER_QUOTA_EXCEEDED' || err.aggregate === 'ALL_QUOTA' || /quota/i.test(String(err.message))),
  `quota cause surfaced (code=${err?.code} errorCode=${err?.errorCode} aggregate=${err?.aggregate})`
)
// One batch attempt only: quota is non-retryable, no round 2/3, no per-line retries.
assert(geminiCalls <= 2, `no retry storm after quota (gemini calls=${geminiCalls})`)

globalThis.fetch = realFetch
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
