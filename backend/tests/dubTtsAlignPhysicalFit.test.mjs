// Regression: physical TTS wav must never overlap the next segment's start.
// Bug: fit slot floors at 0.2s while placeSegments clamps the *metadata* to the
// next start; the physical file stayed 0.2s and buildDubTrack threw
// "BLOCK_RENDER: overlapping voice segments" on a 0.08s overlap.
import fs from 'node:fs'
import path from 'node:path'
import { v4 as uuidv4 } from 'uuid'

process.env.NODE_ENV = 'test'

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const { initSchema } = await import('../src/db/schema.js')
const { queryOne, run, insert } = await import('../src/db/query.js')
const { default: dubTtsAlign } = await import('../src/pipeline/stages/dubTtsAlign.js')
const { projectDir } = await import('../src/pipeline/context.js')
const { probe } = await import('../src/media/mediaService.js')

await initSchema()

const testUserId = uuidv4()
const testProjectId = uuidv4()
const seg0Id = uuidv4()
const seg1Id = uuidv4()

try {
  await insert('users', {
    id: testUserId,
    email: `tts_physical_${Date.now()}@test.local`,
    password: 'hash',
    role: 'user',
    created_date: new Date().toISOString(),
  })
  await insert('settings', { user_id: testUserId, active_llm_provider: 'mock', active_voice_provider: 'mock' })
  await insert('projects', {
    id: testProjectId,
    user_id: testUserId,
    mode: 'TRANSLATE_DUB',
    title: 'TTS physical fit test',
    status: 'running',
    transcript_version: 1,
    params: JSON.stringify({ enableDubbing: true, targetLanguage: 'vi', voiceProvider: 'mock' }),
  })
  // Tiny 0.12s slot for seg0 (0.2s slot floor) then seg1 starts at 0.12s.
  await insert('transcript_segments', {
    id: seg0Id, project_id: testProjectId, index_num: 0, start_sec: 0, end_sec: 0.12,
    text: 'Tiny slot', translation: 'Khe hở nhỏ',
  })
  await insert('transcript_segments', {
    id: seg1Id, project_id: testProjectId, index_num: 1, start_sec: 0.12, end_sec: 4,
    text: 'Second one', translation: 'Đoạn thứ hai',
  })

  const projectRow = await queryOne('SELECT * FROM projects WHERE id = ?', [testProjectId])
  const res = await dubTtsAlign({
    project: projectRow,
    job: { id: uuidv4() },
    setProgress: () => {},
    signal: undefined,
    transcriptVersionSnapshot: 1,
  })

  assert(res.dubbedCount === 2, `both segments dubbed (got ${res.dubbedCount})`)

  const segDir = path.join(projectDir(testProjectId), 'audio_segments')
  const file0 = path.join(segDir, `seg_fit_${seg0Id.replace(/[^a-zA-Z0-9_-]/g, '_')}.wav`)
  const file1 = path.join(segDir, `seg_fit_${seg1Id.replace(/[^a-zA-Z0-9_-]/g, '_')}.wav`)
  assert(fs.existsSync(file0) && fs.existsSync(file1), 'fitted wav files exist on disk')

  const dur0 = (await probe(file0)).durationSec
  const dur1 = (await probe(file1)).durationSec
  // Physical end of seg0 (0 + dur0) must not overlap seg1 start (0.12s) beyond
  // the documented 0.05s tolerance that buildDubTrack accepts.
  assert(dur0 <= 0.12 + 0.05, `seg0 physical wav (${dur0}s) does not overlap seg1 start 0.12s (+0.05 tolerance)`)
  assert(dur0 > 0.05, `seg0 still contains audible audio (${dur0}s)`)
  assert(dur1 > 0.1, `seg1 normal segment keeps its audio (${dur1}s)`)

  const dil = res.alignments || []
  assert(dil[0] && dil[0].endAtSec <= dil[1].startAtSec + 0.05, `alignment timeline has no overlap (${dil[0]?.endAtSec} <= ${dil[1]?.startAtSec} + 0.05)`)
} finally {
  try { fs.rmSync(path.join(projectDir(testProjectId), 'audio_segments'), { recursive: true, force: true }) } catch (_) {}
  try { await run('DELETE FROM transcript_segments WHERE project_id = ?', [testProjectId]) } catch (_) {}
  try { await run('DELETE FROM audios WHERE project_id = ?', [testProjectId]) } catch (_) {}
  try { await run('DELETE FROM generation_jobs WHERE project_id = ?', [testProjectId]) } catch (_) {}
  try { await run('DELETE FROM projects WHERE id = ?', [testProjectId]) } catch (_) {}
  try { await run('DELETE FROM settings WHERE user_id = ?', [testUserId]) } catch (_) {}
  try { await run('DELETE FROM users WHERE id = ?', [testUserId]) } catch (_) {}
}

console.log(failures === 0 ? '\nALL PASS: dubTtsAlign physical fit suite passed!' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
