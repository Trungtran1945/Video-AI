import path from 'path'
import fs from 'node:fs'
import { v4 as uuidv4 } from 'uuid'
import { query } from '../../db/query.js'
import { createOutput } from '../../services/outputService.js'
import { assertRunOwner } from '../../services/projectAdmission.js'
import {
  burnSubtitlesStyled,
  buildDubTrack,
  muxStream,
  verifyDubbedOutput,
  makeThumbnail,
  probe,
} from '../../media/mediaService.js'
import { ffmpeg } from '../../media/ffmpeg.js'
import { maybeApplyWatermark } from '../../media/watermark.js'
import {
  projectDir, ensureDir, stageSourceMedia, toStorageKey, round3, parseParams,
} from '../context.js'
import { assertTranslateComplete } from './dubTranslate.js'
import { refineSubtitleCues } from '../speechRegions.js'
import { subtitleStyleToAss } from '../../lib/subtitleStyle.js'
import { renderTimeoutMs, STALL_TIMEOUT_MS } from '../../lib/renderBudget.js'
import { resolveProjectSubtitleStyle } from '../../services/subtitleStyleService.js'

// dub.render (docs/05 §B.7, transflow doc 15 §5): mask/blur hardsub gốc → burn-in ASS → audio mix → mux NVENC.
// BLOCK_RENDER: segment thiếu TTS audio khi dubbing bật → throw, không dùng giọng gốc,
// không mượn file segment khác.
const DUB_TRACK_TIMEOUT_MIN_MS = 15 * 60 * 1000

export async function dubRender(ctx) {
  const { project, setProgress, signal, runToken } = ctx
  // Generation snapshot MUST arrive from the runner. Reading the current
  // project revision here (or right before createOutput) is what produced
  // audio@vN / metadata@vN+1 provenance races — fail fast instead.
  const rawSnapshot = ctx.transcriptVersionSnapshot
  const transcriptVersion = Number(rawSnapshot)
  if (rawSnapshot === null || rawSnapshot === undefined
    || !Number.isInteger(transcriptVersion) || transcriptVersion < 0) {
    const error = new Error('GENERATION_SNAPSHOT_MISSING: dub.render cần generation transcript snapshot từ pipeline runner')
    error.code = 'GENERATION_SNAPSHOT_MISSING'
    throw error
  }
  const currentProjectVersion = Number(project.transcript_version ?? 0)
  if (transcriptVersion !== currentProjectVersion) {
    console.log(
      `[dub.render] Diagnostic: Generation snapshot (${transcriptVersion}) differs from current project transcript_version (${currentProjectVersion}). Using generation snapshot for output provenance.`
    )
  }
  if (ctx.provenanceRelaxed) {
    console.warn(
      `[dub.render] project=${project.id}: provenanceRelaxed=true state=${ctx.provenanceState || 'absent'} ` +
      `snapshot=${transcriptVersion} reason="${ctx.provenanceRelaxedReason || 'NO_FROZEN_SNAPSHOT'}"`
    )
  }
  await assertRunOwner(project.id, runToken)
  const params = parseParams(project.params)
  const src = await stageSourceMedia(project, ctx)
  const dir = ensureDir(projectDir(project.id))

  // Check abort signal
  if (signal?.aborted) throw new Error('Cancelled')

  const info = await probe(src)
  await assertRunOwner(project.id, runToken)
  const totalSec = round3(info.durationSec || project.target_duration_sec || 0)

  let workingFile = src
  setProgress(30)

  // Không còn lớp che hardsub: phụ đề dịch được đốt trực tiếp lên video nguồn.
  // Giữ lại gate dịch tại đây (trước đây nằm ở dub.mask) để bản dịch sửa tay
  // không tạo ra cue thiếu khi chạy lại từ dub.render.
  const allSegments = await query(
    `SELECT id, text, translation FROM transcript_segments WHERE project_id = ?`,
    [project.id]
  )
  const pool = (allSegments || []).filter((r) => r.text && String(r.text).trim())
  const translations = new Map()
  for (const r of pool) {
    if (r.translation && String(r.translation).trim()) translations.set(r.id, r.translation)
  }
  try {
    assertTranslateComplete(pool, translations, [])
  } catch (_) {
    const error = new Error(`TRANSLATE_NEEDS_REVIEW: dub.render đợi dịch xong (${translations.size}/${pool.length}) — sửa tay qua PATCH /projects/:id/segments/:segmentId/translation rồi chạy lại từ dub.translate`)
    error.code = 'TRANSLATE_NEEDS_REVIEW'
    throw error
  }

  // ── 1. Burn-in phụ đề dịch dạng ASS theo style người dùng ──
  const segments = await query(
    `SELECT * FROM transcript_segments WHERE project_id = ? AND translation IS NOT NULL AND translation != ''
     ORDER BY start_sec ASC`,
    [project.id]
  )
  if (segments.length) {
    await assertRunOwner(project.id, runToken)
    const style = await resolveProjectSubtitleStyle(project.id, params)
    // Căn cue theo vùng có tiếng nói thật (nếu dub.ingest đã phát hiện): phụ đề
    // vào đúng lúc người nói bắt đầu/kết thúc, không tràn vào khoảng lặng.
    let speechRegions = []
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, 'speech_regions.json'), 'utf8'))
      speechRegions = Array.isArray(raw?.regions) ? raw.regions : []
    } catch (_) {}
    const cues = refineSubtitleCues(segments, speechRegions)
    const assPath = buildAss(dir, cues, style, {
      width: info.width || 1280,
      height: info.height || 720,
      title: project.title,
    })
    const burnedFile = path.join(dir, 'burned.mp4')
    await burnSubtitlesStyled(workingFile, assPath, burnedFile, {
      timeout: renderTimeoutMs(totalSec),
      stallTimeout: STALL_TIMEOUT_MS,
      signal,
      // burned.mp4 là file trung gian (mux audio ngay sau đó) → không cần
      // faststart, tránh ffmpeg ghi lại toàn bộ file thêm một lần.
      faststart: false,
      onProgress: (sec) => {
        if (!(totalSec > 0)) return
        setProgress(30 + Math.min(29, Math.floor((Number(sec) / totalSec) * 29)))
      },
    })
    if (workingFile !== src) {
      try { fs.unlinkSync(workingFile) } catch (_) {}
    }
    workingFile = burnedFile
  }
  setProgress(60)

  // ── 3. Audio mix + mux (docs/05 §B.7, transflow doc 15 §5.3) ──────────
  const enableDubbing = !!params.enableDubbing
  // Audio modes: DUB_MIX (voice + gốc ducking) / DUB_REPLACE (silent bed + voice)
  // / ORIGINAL_ONLY (giữ gốc). Mặc định suy từ enableDubbing để tương thích cũ.
  const audioMode = params.audioMode || (enableDubbing ? 'DUB_MIX' : 'ORIGINAL_ONLY')
  await assertRunOwner(project.id, runToken)
  const ext = params.outputFormat === 'mkv' ? '.mkv' : '.mp4'
  const finalFile = path.join(dir, `final${ext}`)
  let fallbackToOriginal = 0
  let dubGate = null

  if (enableDubbing && audioMode !== 'ORIGINAL_ONLY') {
    // Explicit segmentId → audioId → file mapping (NEVER array index).
    const rows = await query(
      `SELECT ts.id, ts.start_sec, ts.end_sec, a.id AS audio_id FROM transcript_segments ts
       LEFT JOIN audios a ON a.id = ts.tts_audio_id
       WHERE ts.project_id = ? AND ts.translation IS NOT NULL AND ts.translation != ''
       ORDER BY ts.start_sec ASC`,
      [project.id]
    )
    const aligns = parseAlignments(ctx.results?.['dub.ttsAlign'])
    const segDir = path.join(dir, 'audio_segments')
    const filesById = new Map()
    if (fs.existsSync(segDir)) {
      for (const f of fs.readdirSync(segDir).filter((x) => x.startsWith('seg_fit_') && x.endsWith('.wav'))) {
        filesById.set(path.join(segDir, f), path.join(segDir, f))
      }
    }
    // Map audioId/segmentId → physical file by scanning for seg_fit_<segmentId> in filename
    const scanForSegment = (segmentId) => {
      const key = String(segmentId || '').replace(/[^A-Za-z0-9_-]/g, '_')
      if (!fs.existsSync(segDir)) return null
      const hit = fs.readdirSync(segDir).find((f) => f.startsWith('seg_fit_') && f.endsWith('.wav') && f.includes(key))
      return hit ? path.join(segDir, hit) : null
    }
    const byAudioOrSegment = new Map()
    for (const [p] of filesById) {
      // index by full path; resolver below matches via scanForSegment + explicit map
      void p
    }
    // Build explicit lookup the resolver understands: audioId→file and segmentId→file
    const lookup = new Map()
    for (const a of aligns) {
      const f = scanForSegment(a.segmentId)
      if (f) {
        if (a.audioId) lookup.set(String(a.audioId), f)
        lookup.set(`seg:${String(a.segmentId)}`, f)
      }
    }
    // Fallback: any seg_fit file containing the segment key (covers retries)
    for (const row of rows) {
      if (!lookup.has(`seg:${String(row.id)}`)) {
        const f = scanForSegment(row.id)
        if (f) lookup.set(`seg:${String(row.id)}`, f)
      }
    }

    const resolved = resolveAudioEntries(rows, aligns, lookup)
    const missing = rows.filter((r) => !resolved.get(String(r.id)))
    if (missing.length > 0) {
      throw new Error(`BLOCK_RENDER: MISSING_TTS_AUDIO — ${missing.length} segment thiếu TTS audio/file riêng (ids: ${missing.map((m) => m.id).join(',')}). Không dùng giọng gốc thay thế, không mượn file segment khác.`)
    }
    const entriesWithTts = [...resolved.values()].map((e) => ({
      file: e.file,
      offsetSec: e.offsetSec,
      segmentId: e.segmentId,
      startAtSec: e.startAtSec,
      endAtSec: e.endAtSec,
    }))
    // Deterministic order + overlap guard before mix (no silent forward-shift)
    entriesWithTts.sort((a, b) => a.offsetSec - b.offsetSec)
    for (let i = 1; i < entriesWithTts.length; i++) {
      if (entriesWithTts[i].offsetSec < entriesWithTts[i - 1].endAtSec - 0.05) {
        throw new Error(`BLOCK_RENDER: OVERLAP — segment ${entriesWithTts[i].segmentId} starts at ${entriesWithTts[i].offsetSec}s before prev ends at ${entriesWithTts[i - 1].endAtSec}s`)
      }
    }
    void byAudioOrSegment
    fallbackToOriginal = 0

    const dubTrackWav = path.join(dir, 'dub_track.wav')
    await buildDubTrack({
      originalMedia: src, // DUB_MIX: audio gốc làm background, duck ×0.25. DUB_REPLACE: bỏ qua, dùng silent bed.
      entries: entriesWithTts,
      totalSec,
      out: dubTrackWav,
      backgroundVolume: 0.25,
      audioMode,
      timeout: Math.max(DUB_TRACK_TIMEOUT_MIN_MS, Math.round(totalSec * 500)),
      signal,
    })
    setProgress(75)
    await muxStream(workingFile, dubTrackWav, finalFile, { format: ext === '.mkv' ? 'mkv' : 'mp4', signal })
    try { fs.unlinkSync(dubTrackWav) } catch (_) {}
    // Post-render gate: giọng lồng phải thật sự có trong file đầu ra. RMS không
    // phân biệt được với giọng gốc đã duck nên gate đo tương quan sóng với bản
    // gốc (output thiếu giọng corr ≈ 1). Trượt gate → BLOCK_RENDER thay vì
    // "completed" với video chỉ có giọng gốc.
    dubGate = await verifyDubbedOutput({ finalFile, originalMedia: src, entries: entriesWithTts, signal })
    if (dubGate.sampledWindows >= 3 && !dubGate.pass) {
      throw new Error(`BLOCK_RENDER: DUB_AUDIO_MISSING_IN_OUTPUT — giọng lồng AI không có trong video đầu ra (tương quan với bản gốc ${dubGate.medianCorrelation} trên ${dubGate.sampledWindows} cửa sổ thoại, ngưỡng pass < 0.9)`)
    }
  } else {
    // Dubbing tắt: giữ nguyên audio gốc (docs/07 §2.15)
    await ffmpeg([
      '-y', '-i', workingFile, '-i', src,
      '-map', '0:v:0', '-map', '1:a:0?',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest',
      ...(ext === '.mp4' ? ['-movflags', '+faststart'] : []),
      finalFile,
    ], { signal })
  }
  if (workingFile !== src) {
    try { fs.unlinkSync(workingFile) } catch (_) {}
  }
  setProgress(85)

  // ── 3b. Watermark (khi bật trong params.watermark) ──
  await assertRunOwner(project.id, runToken)
  const watermarkedFile = path.join(dir, `final_watermarked${ext}`)
  if (await maybeApplyWatermark({ project, params, input: finalFile, output: watermarkedFile, signal })) {
    fs.renameSync(watermarkedFile, finalFile)
  }
  setProgress(88)

  // ── 4. Thumbnail + outputs row ─────────────────────────────────────────
  await assertRunOwner(project.id, runToken)
  const thumbPath = path.join(dir, 'thumb.jpg')
  await makeThumbnail(finalFile, Math.max(0, Math.min(totalSec / 2, totalSec - 0.5)), thumbPath)
  setProgress(90)

  const outputKey = toStorageKey(finalFile)
  const thumbKey = toStorageKey(thumbPath)
  const finalInfo = await probe(finalFile)
  await assertRunOwner(project.id, runToken)
  // §3 verification: final file phải tồn tại với duration hợp lệ — nếu không,
  // BLOCK_RENDER thay vì ghi outputs row giả.
  if (!Number.isFinite(Number(finalInfo?.durationSec)) || Number(finalInfo.durationSec) <= 0) {
    throw new Error(`BLOCK_RENDER: INVALID_FINAL — final video duration không hợp lệ (${finalInfo?.durationSec})`)
  }
  setProgress(95)

  await assertRunOwner(project.id, runToken)
  // Provenance: outputs.transcript_version = the revision this generation
  // synthesized audio from (captured at stage start), never the current one.
  await createOutput({
    id: uuidv4(),
    projectId: project.id,
    storageKey: outputKey,
    status: 'success',
    durationSec: round3(finalInfo.durationSec),
    thumbnailKey: thumbKey,
    transcriptVersion,
    generationSnapshot: transcriptVersion,
    isTtsActive: enableDubbing && audioMode !== 'ORIGINAL_ONLY',
    runToken: ctx.runToken,
  })
  setProgress(100)

  // Trả về thông tin partial success (transflow doc 15 §8.3)
  return {
    outputKey,
    thumbnailKey: thumbKey,
    durationSec: round3(finalInfo.durationSec),
    burnedCues: segments.length,
    dubbedAudio: enableDubbing,
    // Thông tin về segment dùng giọng gốc
    fallbackToOriginal,
    ...(dubGate ? { dubGate } : {}),
    ...(ctx.provenanceRelaxed ? {
      provenanceRelaxed: true,
      provenanceRelaxedReason: ctx.provenanceRelaxedReason || 'NO_FROZEN_SNAPSHOT: fell back to current transcript revision',
      ...(ctx.provenanceState ? { provenanceState: ctx.provenanceState } : {}),
    } : {}),
  }
}

// Sinh file ASS từ style phụ đề người dùng: box (x/y/w/h) quyết định vị trí
// và bề rộng xuống dòng; nền màu chỉ phủ quanh chữ (BorderStyle=3), đúng như
// preview trong dialog. Không còn phụ thuộc mask.
export function buildAss(dir, segments, style, { width, height, title }) {
  const { styleLine, marginL, marginR, cx, cy } = subtitleStyleToAss(style, { width, height })
  const header = [
    '[Script Info]',
    `Title: ${title || 'SubVideo AI dub'}`,
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n')
  const lines = (segments || []).map((seg) => {
    const text = escapeAssText(seg.translation)
    const start = assTime(Number(seg.start_sec))
    const end = assTime(Number(seg.end_sec))
    return `Dialogue: 0,${start},${end},Dub,,${marginL},${marginR},0,,{\\pos(${cx},${cy})\\an5}${text}`
  })
  const filePath = path.join(dir, 'subtitles.ass')
  fs.writeFileSync(filePath, header + '\n' + lines.join('\n') + '\n', 'utf8')
  return filePath
}

function escapeAssText(text) {
  return String(text || '').replace(/\r?\n/g, '\\N').replace(/\{/g, '(').replace(/\}/g, ')')
}

function assTime(sec) {
  const total = Math.max(0, Math.round(sec * 100))
  const cs = total % 100
  const s = Math.floor(total / 100) % 60
  const m = Math.floor(total / 6000) % 60
  const h = Math.floor(total / 360000)
  const p2 = (n) => String(n).padStart(2, '0')
  return `${h}:${p2(m)}:${p2(s)}.${p2(cs)}`
}

function parseAlignments(result) {
  if (!result) return []
  if (Array.isArray(result.alignments)) return result.alignments
  return []
}

/**
 * Explicit segmentId → audio file resolver. NEVER index-based.
 * rows: [{id, start_sec, end_sec, audio_id}], aligns: [{segmentId, audioId, startAtSec, endAtSec}],
 * filesById: Map(audioId→file) and/or Map('seg:<segmentId>'→file) and/or Map(file→file) / plain path values.
 * Returns Map(segmentId→{file, offsetSec, segmentId, audioId, startAtSec, endAtSec}).
 * Missing audio → no entry (caller BLOCK_RENDERs). Never borrows another segment's file.
 */
export function resolveAudioEntries(rows, aligns, filesById) {
  const out = new Map()
  const byAudio = new Map()
  const bySeg = new Map()
  if (filesById instanceof Map) {
    for (const [k, v] of filesById) {
      if (typeof k === 'string' && k.startsWith('seg:')) bySeg.set(k.slice(4), v)
      else if (typeof v === 'string' && v) {
        byAudio.set(String(k), v)
        // Also allow direct segmentId→file entries
        bySeg.set(String(k), v)
      }
    }
  }
  const alignBySeg = new Map((aligns || []).map((a) => [String(a.segmentId), a]))
  // Track used files to enforce 1:1 (no duplicate audio across segments)
  const used = new Set()
  for (const row of rows || []) {
    const sid = String(row.id)
    if (!row.audio_id) continue
    const align = alignBySeg.get(sid)
    if (align && align.audioId && String(align.audioId) !== String(row.audio_id)) continue
    let file = byAudio.get(String(row.audio_id)) || bySeg.get(sid) || bySeg.get(String(row.audio_id)) || null
    // Direct path value support: filesById may be Map(audioId→path)
    if (!file && filesById instanceof Map) {
      for (const [, v] of filesById) {
        if (typeof v === 'string' && v.endsWith('.wav') && v.includes(String(sid).replace(/[^A-Za-z0-9_-]/g, '_'))) { file = v; break }
      }
    }
    if (!file) continue
    if (used.has(file)) continue // duplicate assignment blocked
    try {
      if (!fs.existsSync(file)) continue
    } catch (_) { continue }
    used.add(file)
    out.set(sid, {
      file,
      offsetSec: align ? Number(align.startAtSec) : Number(row.start_sec),
      segmentId: sid,
      audioId: String(row.audio_id),
      startAtSec: align ? Number(align.startAtSec) : Number(row.start_sec),
      endAtSec: align ? Number(align.endAtSec) : Number(row.end_sec),
    })
  }
  return out
}

export default dubRender
