// TRANSLATE_DUB workflow fix (§1-§11): output gating, mask APPROVED lifecycle,
// manual-edit source of truth, realtime vocabulary, OCR consensus, timing clamp.
// Chạy: node tests/translateDubWorkflow.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'


const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcFile = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8')

const { initSchema } = await import('../src/db/schema.js')
const { query, run } = await import('../src/db/query.js')

await initSchema()

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('PASS:', msg)
  else { failures++; console.error('FAIL:', msg) }
}

async function cols(table) {
  const rows = await query(`PRAGMA table_info(${table})`)
  return rows.map((r) => r.name)
}

// ── 1. Schema: mask status + manual-edit flags ──
{
  const oc = await cols('ocr_regions')
  assert(oc.includes('status'), `ocr_regions có cột status (got: ${oc.join(',')})`)
  const tc = await cols('transcript_segments')
  for (const c of ['is_text_manually_edited', 'is_translation_manually_edited']) {
    assert(tc.includes(c), `transcript_segments có cột ${c}`)
  }
}

// ── 2. Subtitle style validation ──
{
  const { normalizeSubtitleStyle } = await import('../src/lib/subtitleStyle.js')
  const style = normalizeSubtitleStyle({ fontFamily: 'Arial', fontSize: 999, fontColor: 'red' })
  assert(style.fontSize === 120 && style.fontColor === '#FFFFFF', 'invalid style fields are normalised')
  assert(style.box.x + style.box.w <= 1 && style.box.y + style.box.h <= 1, 'box stays inside video frame')
}

// ── 3. Output gating: GET /:id ẩn output khi pipeline active ──
{
  const src = srcFile('routes', 'v1', 'projects.js')
  assert(src.includes('ACTIVE_OUTPUT_HIDDEN'), 'projects.js có active-status output gate')
  assert(/pending.*queued.*running.*generating/s.test(src), 'gate bao phủ pending/queued/running/generating')
  assert(src.includes('? null : latestOutput') || src.includes('? null :latestOutput'), 'active → output null (không delete)')
  assert(!/DELETE FROM outputs/.test(src.split('router.get(\'/:id\'')[1].split('router.get')[0]), 'GET handler không DELETE outputs')
}

// ── 4. Realtime vocabulary: completed thống nhất ──
{
  const runner = srcFile('pipeline', 'runner.js')
  assert(!runner.includes("status: done >= total ? 'success'"), 'runner không còn emit success cho __project__')
  assert(runner.includes("status: 'completed', percent: 100"), 'runner emit completed khi xong')
  const events = srcFile('routes', 'v1', 'events.js')
  assert(events.includes("'completed'"), 'events.js done-condition bao gồm completed')
}

// ── 5. Render: style-driven ASS + final verify ──
{
  const { buildAss } = await import('../src/pipeline/stages/dubRender.js')
  const { DEFAULT_SUBTITLE_STYLE } = await import('../src/lib/subtitleStyle.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-ass-'))
  const p = buildAss(dir, [{ start_sec: 0, end_sec: 1, translation: 'hello' }], DEFAULT_SUBTITLE_STYLE, { width: 1280, height: 720, title: 'wf' })
  const ass = fs.readFileSync(p, 'utf8')
  assert(ass.includes('\\pos(640,648)\\an5'), 'ASS cue uses style box centre')
  assert(!/mask|region/i.test(ass), 'ASS no longer carries mask vocabulary')

  const renderSrc = srcFile('pipeline', 'stages', 'dubRender.js')
  assert(renderSrc.includes('BLOCK_RENDER: INVALID_FINAL'), 'render verify final duration')
}

// ── 6. PUT transcript nhận text + flags; dubTranslate skip bản sửa tay ──
{
  const dubData = srcFile('routes', 'v1', 'dubData.js')
  assert(dubData.includes('is_text_manually_edited'), 'PUT set is_text_manually_edited')
  assert(dubData.includes('is_translation_manually_edited'), 'PUT set is_translation_manually_edited')
  const timing = srcFile('lib', 'transcriptTiming.js')
  assert(timing.includes('newTranslation = null'), 'text đổi không kèm translation → clear để dịch lại')
  const tr = srcFile('pipeline', 'stages', 'dubTranslate.js')
  assert(tr.includes('is_translation_manually_edited'), 'dubTranslate tôn trọng flag sửa tay')
  assert(tr.includes('isManualTranslation'), 'dubTranslate có guard isManualTranslation')
}

// ── 7. STT / Whisper ASR: provider + language hint ──
{
  const stt = srcFile('pipeline', 'stages', 'dubStt.js')
  assert(stt.includes('listProvidersForCapability') || stt.includes('getProvider'), 'dubStt resolves ASR via provider pool (failover)')
  assert(stt.includes('languageHint'), 'dubStt passes languageHint to ASR')
  const gemini = srcFile('providers', 'vision', 'geminiVision.js')
  assert(gemini.includes('sourceLanguage'), 'Gemini detectSubtitle nhận sourceLanguage hint')
}

// ── 8. RESETS không đụng ocr_regions (mask giữ nguyên suốt pipeline §4) ──
{
  const runner = srcFile('pipeline', 'runner.js')
  assert(!runner.includes('ocr_regions'), 'runner RESETS không xoá ocr_regions')
}


console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
