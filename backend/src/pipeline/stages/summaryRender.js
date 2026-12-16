import fs from 'node:fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { query } from '../../db/query.js'
import {
  clipSlice,
  concatClips,
  buildVoiceTrack,
  mixAudio,
  burnSubtitlesStyled,
  addSubtitles,
  makeThumbnail,
  probe,
} from '../../media/mediaService.js'
import { TRANSITION_DURATION } from '../alignService.js'
import { createOutput } from '../../services/outputService.js'
import { maybeApplyWatermark } from '../../media/watermark.js'
import { config } from '../../config.js'
import { assertRunOwner } from '../../services/projectAdmission.js'
import { buildCuesAss } from '../../lib/subtitleAss.js'
import { renderTimeoutMs, STALL_TIMEOUT_MS } from '../../lib/renderBudget.js'
import { resolveProjectSubtitleStyle } from '../../services/subtitleStyleService.js'
// Checks run ownership via isProjectRunOwned (inside assertRunOwner)
import {
  tmpDirOf,
  ensureDir,
  resolveStorageKey,
  parseParams,
  parseJsonSafe,
  stageSourceMedia,
  round2,
  mapWithConcurrency,
} from '../context.js'

export async function summaryRender(ctx) {
  const { project, setProgress, signal, runToken, transcriptVersionSnapshot } = ctx
  await assertRunOwner(project.id, runToken)
  const src = await stageSourceMedia(project, ctx)
  const clips = await query(
    'SELECT * FROM timeline_clips WHERE project_id = ? ORDER BY order_index ASC',
    [project.id]
  )
  if (!clips.length) throw new Error('Chưa có timeline — hãy retry từ stage summary.align')

  // Check abort signal
  if (signal?.aborted) throw new Error('Cancelled')

  const scenes = await query('SELECT id FROM scenes WHERE project_id = ?', [project.id])
  const sceneIds = new Set(scenes.map((s) => s.id))

  const subtitles = await query(
    `SELECT format, storage_key, cues FROM subtitles WHERE project_id = ? ORDER BY created_date DESC`,
    [project.id]
  )
  const srtRow = subtitles.find((s) => String(s.format || '').toLowerCase() === 'srt') || null
  const srtAbs = srtRow ? resolveStorageKey(srtRow.storage_key) : null

  const tmp = ensureDir(tmpDirOf(project.id))
  const mezDir = ensureDir(path.join(tmp, 'mez'))

  setProgress(3)
  const slices = await mapWithConcurrency(clips, 2, async (clip) => {
    if (!sceneIds.has(clip.ref_id)) {
      throw new Error(`Clip tham chiếu cảnh không tồn tại (${clip.ref_id}) — retry từ stage summary.sceneDetect`)
    }
    const out = path.join(mezDir, `clip_${clip.order_index}.mp4`)
    const sliced = await clipSlice({
      src,
      inSec: Number(clip.in_sec),
      outSec: Number(clip.out_sec),
      speed: Number(clip.speed) || 1,
      out,
    })
    return { file: sliced.file, durationSec: sliced.durationSec, transitionOut: clip.transition_out || null }
  })
  setProgress(55)

  const concatFile = path.join(tmp, 'concat.mp4')
  await concatClips(slices, concatFile, { transitionDuration: TRANSITION_DURATION })

  // Recompute real positions from encoded durations so the voice track stays in sync
  const positions = []
  let running = slices[0].durationSec
  positions[0] = 0
  for (let i = 1; i < slices.length; i++) {
    const overlap = slices[i - 1].transitionOut ? TRANSITION_DURATION : 0
    positions[i] = round2(Math.max(0, running - overlap))
    running = positions[i] + slices[i].durationSec
  }
  setProgress(65)

  const firstPosBySegment = new Map()
  clips.forEach((clip, i) => {
    const seg = clip.voice_audio_id || '_none_'
    if (!firstPosBySegment.has(seg)) firstPosBySegment.set(seg, positions[i])
  })
  const audios = await query('SELECT * FROM audios WHERE project_id = ?', [project.id])
  const audioById = new Map(audios.map((a) => [a.id, a]))
  const voiceEntries = []
  for (const [segId, pos] of firstPosBySegment.entries()) {
    if (segId === '_none_') continue
    const a = audioById.get(segId)
    if (!a) continue
    const abs = resolveStorageKey(a.storage_key)
    if (abs && fs.existsSync(abs)) voiceEntries.push({ file: abs, offsetSec: pos })
  }
  if (!voiceEntries.length) throw new Error('Không tìm thấy bản ghi giọng đọc — retry từ stage summary.align')

  const totalDuration = round2(positions[positions.length - 1] + slices[slices.length - 1].durationSec)
  const voiceTrack = path.join(tmp, 'voice.wav')
  await buildVoiceTrack(voiceEntries, totalDuration + 0.5, voiceTrack)
  setProgress(75)

  const mixed = path.join(tmp, 'mixed.mp4')
  await mixAudio(concatFile, voiceTrack, null, mixed, { videoDurationSec: totalDuration })

  setProgress(85)
  const outId = uuidv4()
  const outputsAbs = ensureDir(path.join(config.storageDir, 'outputs'))
  const finalPath = path.join(outputsAbs, `${outId}.mp4`)
  await assertRunOwner(project.id, runToken)
  // Style is resolved at render time, not subtitle time: changing the default
  // in "Cài đặt chung" and re-running must repaint existing projects too.
  let subtitleBurned = false
  const cues = Array.isArray(srtRow?.cues) ? srtRow.cues : (parseJsonSafe(srtRow?.cues, []) || [])
  if (Array.isArray(cues) && cues.length) {
    const style = await resolveProjectSubtitleStyle(project.id, parseParams(project.params))
    // Use the actual rendered frame size: SUMMARY can carry a vertical source
    // even when the project aspect is 16:9, and ASS PlayRes must match it.
    const mixedInfo = await probe(mixed)
    const width = mixedInfo.width || 1920
    const height = mixedInfo.height || 1080
    const assPath = path.join(tmp, 'burn.ass')
    fs.writeFileSync(assPath, buildCuesAss(cues, { width, height, style, title: project.title }), 'utf8')
    await burnSubtitlesStyled(mixed, assPath, finalPath, {
      timeout: renderTimeoutMs(totalDuration),
      stallTimeout: STALL_TIMEOUT_MS,
      signal,
      onProgress: (sec) => {
        if (!(totalDuration > 0)) return
        setProgress(85 + Math.min(13, Math.floor((Number(sec) / totalDuration) * 13)))
      },
    })
    subtitleBurned = true
  } else if (srtAbs && fs.existsSync(srtAbs)) {
    // Legacy rows without stored cues: burn the SRT with libass defaults.
    await addSubtitles(mixed, srtAbs, finalPath)
    subtitleBurned = true
  } else {
    fs.copyFileSync(mixed, finalPath)
  }

  // Watermark (khi bật trong params.watermark) — trước probe/thumbnail/output.
  await assertRunOwner(project.id, runToken)
  const watermarkedPath = path.join(outputsAbs, `${outId}.wm.mp4`)
  if (await maybeApplyWatermark({ project, params: parseParams(project.params), input: finalPath, output: watermarkedPath, signal })) {
    fs.renameSync(watermarkedPath, finalPath)
  }

  const info = await probe(finalPath)
  await assertRunOwner(project.id, runToken)
  // ensureDir(thumbs/) trước makeThumbnail — try/catch câm cũ nuốt lỗi thiếu dir.
  const thumbsAbs = ensureDir(path.join(path.dirname(finalPath), 'thumbs'))
  const thumbRel = `outputs/thumbs/${outId}.jpg`
  try {
    await makeThumbnail(finalPath, Math.min(3, info.durationSec / 2), path.join(thumbsAbs, `${outId}.jpg`))
  } catch (err) {
    console.warn(`[summaryRender] makeThumbnail failed project=${project.id}: ${String(err?.message || err).slice(0, 160)}`)
  }

  await assertRunOwner(project.id, runToken)
  // Provenance parity DUB: snapshot generation (runner capture transcript_version
  // ở boundary), fallback current version — không bao giờ null.
  const { queryOne: qOne } = await import('../../db/query.js')
  const curRow = await qOne('SELECT transcript_version FROM projects WHERE id = ?', [project.id]).catch(() => null)
  const provenanceVersion = Number.isInteger(transcriptVersionSnapshot)
    ? transcriptVersionSnapshot
    : Number(curRow?.transcript_version ?? 0)
  await createOutput({
    id: outId,
    projectId: project.id,
    storageKey: `outputs/${outId}.mp4`,
    status: 'success',
    durationSec: round2(info.durationSec),
    thumbnailKey: thumbRel,
    transcriptVersion: provenanceVersion,
    runToken,
  })

  try {
    fs.rmSync(tmp, { recursive: true, force: true })
  } catch (_) {}
  setProgress(99)

  return {
    outputId: outId,
    outputKey: `outputs/${outId}.mp4`,
    durationSec: round2(info.durationSec),
    subtitleBurned,
  }
}

export default summaryRender
