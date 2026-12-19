// One-pass styled translation: when params.onePassStyled is on and a style
// preset exists, the direct LLM pass receives the style and its validated
// output skips the restyle pass entirely. Default (flag off) keeps the legacy
// two-pass behavior. Segments the direct pass cannot validate still fall back
// to the restyle path in the caller.
// Run: node tests/translateOnePassStyled.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-onepass-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.GEMINI_API_KEY = 'test-key'
process.env.GEMINI_RPM = '1000'
delete process.env.GOOGLE_TRANSLATE_SCRIPT_URL
delete process.env.TRANSLATE_AI_QA
delete process.env.TRANSLATE_ONE_PASS_STYLE

const { initSchema } = await import('../src/db/schema.js')
const { query, run } = await import('../src/db/query.js')
const { default: dubTranslate } = await import('../src/pipeline/stages/dubTranslate.js')

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const realFetch = globalThis.fetch
const mkRes = (json) => ({ ok: true, status: 200, json: async () => json, headers: { get: () => null } })
const geminiShape = (text) => mkRes({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: {} })

const SETS = [
  {
    sources: ['hello world', 'good morning', 'see you later', 'have fun'],
    bases: ['xin chào thế giới', 'chào buổi sáng', 'hẹn gặp lại', 'chúc vui vẻ'],
    styled: ['Xin chào thế giới!', 'Chào buổi sáng!', 'Hẹn gặp lại!', 'Chúc vui vẻ!'],
    marker: 'hello world',
  },
  {
    sources: ['good evening', 'thank you very much', 'see you tomorrow', 'have a nice day'],
    bases: ['chào buổi tối', 'cảm ơn bạn rất nhiều', 'hẹn gặp lại ngày mai', 'chúc một ngày tốt lành'],
    styled: ['Chào buổi tối!', 'Cảm ơn bạn rất nhiều!', 'Hẹn gặp lại ngày mai!', 'Chúc một ngày tốt lành!'],
    marker: 'good evening',
  },
]

let restyleCalls = 0
let directCalls = 0
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url)
  if (!u.includes('generativelanguage.googleapis.com')) return mkRes({})
  let body = {}
  try { body = JSON.parse(String(opts.body || '{}')) } catch (_) { body = {} }
  const system = String(body?.systemInstruction?.parts?.[0]?.text || '')
  const prompt = String(body?.contents?.[0]?.parts?.[0]?.text || '')
  const set = SETS.find((s) => prompt.includes(s.marker)) || SETS[0]
  if (prompt.includes('Viết lại các câu lồng tiếng')) {
    restyleCalls++
    const segments = set.bases.map((t, i) => ({ index: i, translation: t }))
    return geminiShape(JSON.stringify({ segments }))
  }
  if (system.includes('meticulous bilingual QA editor')) {
    return geminiShape(JSON.stringify({ issues: [], score: 1 }))
  }
  directCalls++
  const translations = set.styled.map((t, i) => ({ id: String(i + 1), translation: t }))
  return geminiShape(JSON.stringify({ translations }))
}

await run(
  "INSERT INTO style_presets (id, slug, name, description, system_prompt, is_system) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (slug) DO NOTHING",
  ['id-preset-op', 'sat-nghia', 'Sát nghĩa (test)', 'test', 'Văn phong ngắn gọn, tự nhiên, giữ nguyên nghĩa.', true]
)

async function makeProject(tag, set, extraParams) {
  const userId = `uop_${tag}`
  const projectId = `pop_${tag}`
  await run("INSERT INTO users (id, email, password) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [userId, `${tag}@example.com`, 'pw'])
  await run('INSERT OR IGNORE INTO settings (user_id, active_llm_provider, active_translate_provider) VALUES (?, ?, ?)',
    [userId, 'gemini', 'google_translate'])
  const params = { targetLanguage: 'vi', sourceLanguage: 'en', enableDubbing: false, stylePreset: 'sat-nghia', ...extraParams }
  await run('INSERT INTO projects (id, user_id, mode, title, params) VALUES (?, ?, ?, ?, ?)',
    [projectId, userId, 'TRANSLATE_DUB', 'OnePass', JSON.stringify(params)])
  for (let i = 0; i < set.sources.length; i++) {
    await run('INSERT INTO transcript_segments (id, project_id, index_num, start_sec, end_sec, text) VALUES (?, ?, ?, ?, ?, ?)',
      [`op_${tag}_${i}`, projectId, i, i * 2, i * 2 + 1.8, set.sources[i]])
  }
  const project = (await query('SELECT * FROM projects WHERE id = ?', [projectId]))[0]
  return { project, projectId }
}

// A: onePassStyled on → no restyle calls, styled direct translations persisted.
{
  const { project, projectId } = await makeProject('a', SETS[0], { onePassStyled: true })
  const before = restyleCalls
  const res = await dubTranslate({ project, job: { id: 'job-op-a' }, setProgress: () => {}, signal: undefined })
  assert(res.translatedCount === 4, `onepass: translated all 4 (got ${res.translatedCount})`)
  assert(restyleCalls === before, `onepass: restyle skipped (calls=${restyleCalls - before})`)
  assert(res.onePassStyled === true && res.styledDirectCount === 4, `onepass: result markers (onePass=${res.onePassStyled} count=${res.styledDirectCount})`)
  const rows = await query('SELECT translation FROM transcript_segments WHERE project_id = ? ORDER BY index_num ASC', [projectId])
  assert(rows[0].translation === SETS[0].styled[0], 'onepass: styled direct text persisted')
}

// B: flag off (default) → legacy restyle still runs.
{
  const { project } = await makeProject('b', SETS[1], {})
  const before = restyleCalls
  const res = await dubTranslate({ project, job: { id: 'job-op-b' }, setProgress: () => {}, signal: undefined })
  assert(res.translatedCount === 4, `legacy: translated all 4 (got ${res.translatedCount})`)
  assert(restyleCalls > before, `legacy: restyle called (calls=${restyleCalls - before})`)
  assert(res.onePassStyled === false, 'legacy: onePassStyled=false in result')
}

globalThis.fetch = realFetch
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
