import fs from 'node:fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { query, run } from '../../db/query.js'
import { projectDir, ensureDir, toStorageKey, dimsForAspect, parseParams } from '../context.js'
import { buildCuesFromWindows, toSrt } from './summarySubtitle.js'
import { buildCuesAss } from '../../lib/subtitleAss.js'
import { resolveProjectSubtitleStyle } from '../../services/subtitleStyleService.js'

// script.subtitle ASS: cùng một builder với SUMMARY/DUB để style người dùng
// (màu chữ + nền ôm theo chữ) được áp giống nhau ở mọi mode.
export function toAss(cues, { width = 1920, height = 1080, style, title } = {}) {
  return buildCuesAss(cues, { width, height, style, title })
}

// script.subtitle — SRT for download plus ASS for burned-in render. Cue timing
// comes from the same segment windows used by align, so text, audio and
// picture share one timeline.
export async function scriptSubtitle(ctx) {
  const { project, setProgress } = ctx
  const segments = await query(
    'SELECT id, index_num, narration, voice_audio_id FROM script_segments WHERE project_id = ? ORDER BY index_num ASC',
    [project.id]
  )
  if (!segments.length) throw new Error('Chưa có đoạn kịch bản — hãy retry từ stage script.analyze')

  const clips = await query(
    'SELECT voice_audio_id, start_at_sec, out_sec, in_sec FROM timeline_clips WHERE project_id = ? ORDER BY order_index ASC',
    [project.id]
  )
  if (!clips.length) throw new Error('Chưa có timeline — hãy retry từ stage script.align')
  const startByAudio = new Map(clips.map((c) => [c.voice_audio_id, Number(c.start_at_sec) || 0]))
  const durByAudio = new Map(clips.map((c) => [c.voice_audio_id, Math.max(0, Number(c.out_sec) - Number(c.in_sec || 0))]))

  const windows = []
  for (const seg of segments) {
    if (!seg.voice_audio_id) continue
    const startSec = startByAudio.get(seg.voice_audio_id)
    if (startSec == null) continue
    windows.push({
      text: seg.narration,
      startSec,
      durationSec: durByAudio.get(seg.voice_audio_id) || 0,
    })
  }
  if (!windows.length) throw new Error('Chưa có timeline/giọng đọc — hãy retry từ stage script.align')

  const cues = buildCuesFromWindows(windows)
  if (!cues.length) throw new Error('Không sinh được cue phụ đề nào')
  setProgress(40)

  const dir = ensureDir(projectDir(project.id))
  const srtPath = path.join(dir, 'subtitles.srt')
  const assPath = path.join(dir, 'subtitles.ass')
  fs.writeFileSync(srtPath, '\uFEFF' + toSrt(cues), 'utf8')
  const { width, height } = dimsForAspect(project.aspect_ratio)
  const style = await resolveProjectSubtitleStyle(project.id, parseParams(project.params))
  fs.writeFileSync(assPath, toAss(cues, { width, height, style, title: project.title }), 'utf8')

  await run('DELETE FROM subtitles WHERE project_id = ?', [project.id])
  const now = new Date().toISOString()
  const language = project.language || 'vi'
  const srtKey = toStorageKey(srtPath)
  const assKey = toStorageKey(assPath)
  await run(
    `INSERT INTO subtitles (id, project_id, format, language, storage_key, cues) VALUES (?, ?, 'srt', ?, ?, ?)`,
    [uuidv4(), project.id, language, srtKey, JSON.stringify(cues)]
  )
  await run(
    `INSERT INTO subtitles (id, project_id, format, language, storage_key, cues) VALUES (?, ?, 'ass', ?, ?, ?)`,
    [uuidv4(), project.id, language, assKey, JSON.stringify(cues)]
  )
  await run(
    `UPDATE script_segments SET subtitle_id = (SELECT id FROM subtitles WHERE project_id = ? AND format = 'srt' LIMIT 1), updated_at = ? WHERE project_id = ? AND voice_audio_id IS NOT NULL`,
    [project.id, now, project.id]
  )

  setProgress(98)
  return { cueCount: cues.length, srtKey, assKey }
}

export default scriptSubtitle
