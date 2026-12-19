// AI QA gate flag: deterministic QA always runs, but the extra AI judge only
// runs when explicitly enabled (params.enableAiQa or TRANSLATE_AI_QA=true).
// Default off saves ~20 LLM calls per long video. The hard semantic gate in
// dubTranslate is unchanged either way.
// Run: node tests/translateAiQaFlag.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-aiqa-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.GEMINI_API_KEY = 'test-key'
process.env.GEMINI_RPM = '1000'
delete process.env.GOOGLE_TRANSLATE_SCRIPT_URL
delete process.env.TRANSLATE_AI_QA

const { initSchema } = await import('../src/db/schema.js')
const { query, run } = await import('../src/db/query.js')
const { default: dubTranslate } = await import('../src/pipeline/stages/dubTranslate.js')

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const realFetch = globalThis.fetch
const mkRes = (json) => ({ ok: true, status: 200, json: async () => json, headers: { get: () => null } })

const SETS = [
  {
    sources: ['hello world', 'good morning', 'see you later', 'have fun'],
    bases: ['xin chào thế giới', 'chào buổi sáng', 'hẹn gặp lại', 'chúc vui vẻ'],
    marker: 'hello world',
  },
  {
    sources: ['good evening', 'thank you very much', 'see you tomorrow', 'have a nice day'],
    bases: ['chào buổi tối', 'cảm ơn bạn rất nhiều', 'hẹn gặp lại ngày mai', 'chúc một ngày tốt lành'],
    marker: 'good evening',
  },
]

let qaCalls = 0
let directCalls = 0
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url)
  if (!u.includes('generativelanguage.googleapis.com')) return mkRes({})
  let body = {}
  try { body = JSON.parse(String(opts.body || '{}')) } catch (_) { body = {} }
  const system = String(body?.systemInstruction?.parts?.[0]?.text || '')
  const prompt = String(body?.contents?.[0]?.parts?.[0]?.text || '')
  if (system.includes('meticulous bilingual QA editor')) {
    qaCalls++
    return mkRes({ candidates: [{ content: { parts: [{ text: JSON.stringify({ issues: [], score: 1 }) }] } }], usageMetadata: {} })
  }
  directCalls++
  const set = SETS.find((s) => prompt.includes(s.marker)) || SETS[0]
  const translations = set.bases.map((t, i) => ({ id: String(i + 1), translation: t }))
  return mkRes({ candidates: [{ content: { parts: [{ text: JSON.stringify({ translations }) }] } }], usageMetadata: {} })
}

async function makeProject(tag, set, extraParams) {
  const userId = `uaiqa_${tag}`
  const projectId = `paiqa_${tag}`
  await run("INSERT INTO users (id, email, password) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [userId, `${tag}@example.com`, 'pw'])
  await run('INSERT OR IGNORE INTO settings (user_id, active_llm_provider, active_translate_provider) VALUES (?, ?, ?)',
    [userId, 'gemini', 'google_translate'])
  const params = { targetLanguage: 'vi', sourceLanguage: 'en', enableDubbing: false, ...extraParams }
  await run('INSERT INTO projects (id, user_id, mode, title, params) VALUES (?, ?, ?, ?, ?)',
    [projectId, userId, 'TRANSLATE_DUB', 'AIQA', JSON.stringify(params)])
  for (let i = 0; i < set.sources.length; i++) {
    await run('INSERT INTO transcript_segments (id, project_id, index_num, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?, ?)',
      [`aiqa_${tag}_${i}`, projectId, i, i * 2, i * 2 + 1.8, set.sources[i]])
  }
  const project = (await query('SELECT * FROM projects WHERE id = ?', [projectId]))[0]
  return { project, projectId }
}

// A: no flag → AI QA off by default, stage still completes.
{
  const { project, projectId } = await makeProject('a', SETS[0], {})
  const qaBefore = qaCalls
  const res = await dubTranslate({ project, job: { id: 'job-aiqa-a' }, setProgress: () => {}, signal: undefined })
  assert(res.translatedCount === 4, `default: translated all 4 (got ${res.translatedCount})`)
  assert(qaCalls === qaBefore, `default: AI QA not called (calls=${qaCalls - qaBefore})`)
  assert(res.aiQaEnabled === false, 'default: result reports aiQaEnabled=false')
  const rows = await query('SELECT translation FROM transcript_segments WHERE project_id = ? ORDER BY index_num ASC', [projectId])
  assert(rows[0].translation === SETS[0].bases[0], 'default: translations persisted')
}

// B: enableAiQa=true → AI QA runs.
{
  const { project } = await makeProject('b', SETS[1], { enableAiQa: true })
  const qaBefore = qaCalls
  const res = await dubTranslate({ project, job: { id: 'job-aiqa-b' }, setProgress: () => {}, signal: undefined })
  assert(res.translatedCount === 4, `enabled: translated all 4 (got ${res.translatedCount})`)
  assert(qaCalls > qaBefore, `enabled: AI QA called (calls=${qaCalls - qaBefore})`)
  assert(res.aiQaEnabled === true, 'enabled: result reports aiQaEnabled=true')
}

globalThis.fetch = realFetch
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
