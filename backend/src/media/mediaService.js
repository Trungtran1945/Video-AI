import path from 'path'
import fs from 'node:fs'
import { v4 as uuidv4 } from 'uuid'
import { ffmpeg, probe, probeEncoder } from './ffmpeg.js'

export { probe }

const round2 = (n) => Math.round(n * 100) / 100
const round3 = (n) => Math.round(n * 1000) / 1000

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
}

async function durationOf(file) {
  const info = await probe(file)
  return info.durationSec
}

export async function extractAudio(src, out) {
  ensureDir(out)
  await ffmpeg(['-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', out])
  return out
}

export async function sliceAudio(src, out, startSec, durSec) {
  ensureDir(out)
  await ffmpeg([
    '-y', '-ss', String(startSec), '-i', src, '-t', String(durSec),
    '-vn', '-ac', '1', '-ar', '16000', out,
  ])
  return out
}

export async function detectScenes(src, { threshold = 0.4, minSceneSec = 2 } = {}) {
  const info = await probe(src)
  if (!info.durationSec) return []
  const { stderr } = await ffmpeg([
    '-y', '-i', src,
    '-vf', `select='gt(scene,${threshold})',showinfo`,
    '-an', '-f', 'null', '-',
  ])
  const cuts = []
  const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g
  let match
  while ((match = re.exec(stderr)) !== null) {
    const t = parseFloat(match[1])
    if (t > 0.5 && t < info.durationSec - 0.5 && (cuts.length === 0 || t - cuts[cuts.length - 1] >= minSceneSec * 0.5)) {
      cuts.push(t)
    }
  }
  const bounds = [0, ...cuts, info.durationSec]
  const scenes = []
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i]
    const end = bounds[i + 1]
    if (end - start >= minSceneSec) {
      scenes.push({ startSec: round2(start), endSec: round2(end) })
    }
  }
  if (scenes.length === 0 && info.durationSec >= minSceneSec) {
    scenes.push({ startSec: 0, endSec: round2(info.durationSec) })
  }
  for (let i = 0; i < scenes.length; i++) {
    if (i < scenes.length - 1) scenes[i].endSec = scenes[i + 1].startSec
  }
  return scenes
}

export async function makeThumbnail(src, atSec, out, { signal } = {}) {
  ensureDir(out)
  await ffmpeg(['-y', '-ss', String(Math.max(0, atSec)), '-i', src, '-frames:v', '1', '-q:v', '3', out], { signal })
  return out
}

export async function transcodeToMezzanine(src, out, { withAudio = false } = {}) {
  ensureDir(out)
  const args = [
    '-y', '-i', src,
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1',
    '-r', '30',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
  ]
  if (withAudio) args.push('-c:a', 'aac', '-b:a', '128k')
  else args.push('-an')
  args.push('-movflags', '+faststart', out)
  await ffmpeg(args)
  return out
}

export async function clipSlice({ src, inSec, outSec, speed = 1, out }) {
  ensureDir(out)
  const rawDur = Math.max(0.1, outSec - inSec)
  const targetDur = rawDur / speed
  await ffmpeg([
    '-y', '-ss', String(inSec), '-i', src, '-t', String(round3(targetDur)),
    '-vf', `setpts=${(1 / speed).toFixed(6)}*PTS,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1`,
    '-an', '-r', '30',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ])
  return { file: out, durationSec: round3(await durationOf(out)) }
}

const XFADE_MAP = {
  cross: 'fade',
  fade: 'fade',
  slide: 'slideleft',
  wipe: 'wipeleft',
}

export async function concatClips(clips, out, { transitionDuration = 0.3 } = {}) {
  ensureDir(out)
  if (!clips.length) throw new Error('Không có clip nào để ghép')
  if (clips.length === 1) {
    await ffmpeg(['-y', '-i', clips[0].file, '-c', 'copy', '-movflags', '+faststart', out])
    return out
  }
  const hasTransition = clips.some((c, i) => i < clips.length - 1 && c.transitionOut)
  if (!hasTransition) {
    const tmpList = path.join(path.dirname(out), `concat_${uuidv4()}.txt`)
    const body = clips.map((c) => `file '${c.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n')
    fs.writeFileSync(tmpList, body + '\n')
    try {
      await ffmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', tmpList, '-c', 'copy', '-movflags', '+faststart', out])
    } finally {
      try { fs.unlinkSync(tmpList) } catch (_) {}
    }
    return out
  }

  const inputs = []
  for (const c of clips) inputs.push('-i', c.file)
  const parts = []
  let prevLabel = '[0:v]'
  let running = clips[0].durationSec
  for (let i = 1; i < clips.length; i++) {
    const name = XFADE_MAP[clips[i - 1].transitionOut] || 'fade'
    const tDur = transitionDuration
    const offset = Math.max(0, round3(running - tDur))
    const label = `[v${i}]`
    parts.push(`${prevLabel}[${i}:v]xfade=transition=${name}:duration=${tDur}:offset=${offset}${label}`)
    prevLabel = label
    running = offset + clips[i].durationSec
  }
  await ffmpeg([
    ...inputs,
    '-filter_complex', parts.join(';'),
    '-map', `[v${clips.length - 1}]`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ])
  return out
}

export async function buildVoiceTrack(entries, totalSec, out, { signal } = {}) {
  ensureDir(out)
  if (!entries.length) throw new Error('Không có âm thanh giọng đọc để dựng track')
  const inputs = []
  for (const e of entries) inputs.push('-i', e.file)
  const filters = []
  const labels = []
  entries.forEach((e, i) => {
    const delayMs = Math.max(0, Math.round((e.offsetSec || 0) * 1000))
    const volFilter = Number.isFinite(e.volume) ? `,volume=${e.volume}` : ''
    filters.push(`[${i}:a]aresample=48000${volFilter},adelay=${delayMs}:all=1[a${i}]`)
    labels.push(`[a${i}]`)
  })
  filters.push(`${labels.join('')}amix=inputs=${entries.length}:duration=longest:normalize=0,apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[out]`)
  await ffmpeg([
    '-y',
    ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[out]',
    '-ac', '2', '-ar', '48000',
    '-c:a', 'pcm_s16le',
    out,
  ], { signal })
  return out
}

export async function mixAudio(videoFile, voiceFile, musicFile, out, { videoDurationSec } = {}) {
  ensureDir(out)
  const duration = videoDurationSec || (await probe(videoFile)).durationSec
  const tail = `apad,atrim=0:${round3(duration)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`
  let args
  let filter
  if (musicFile) {
    filter = `[1:a]aresample=48000[v];[2:a]aresample=48000,volume=0.25[m];[m][v]amix=inputs=2:duration=longest:normalize=0,${tail}`
    args = ['-i', videoFile, '-i', voiceFile, '-i', musicFile]
  } else {
    filter = `[1:a]${tail}`
    args = ['-i', videoFile, '-i', voiceFile]
  }
  await ffmpeg([
    ...args,
    '-filter_complex', filter,
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-shortest', '-movflags', '+faststart',
    out,
  ])
  return out
}

export async function addSubtitles(inFile, srtPath, out) {
  ensureDir(out)
  const cwd = path.dirname(srtPath)
  const base = path.basename(srtPath)
  await ffmpeg(
    [
      '-y', '-i', inFile,
      '-vf', `subtitles=${base}`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'copy',
      '-movflags', '+faststart',
      out,
    ],
    { cwd }
  )
  return out
}

export async function applyGrade(inFile, out, grade = {}) {
  ensureDir(out)
  const contrast = Number.isFinite(grade.contrast) ? grade.contrast : 1.05
  const saturation = Number.isFinite(grade.saturation) ? grade.saturation : 1.08
  const brightness = Number.isFinite(grade.brightness) ? grade.brightness : 0
  await ffmpeg([
    '-y', '-i', inFile,
    '-vf', `eq=contrast=${contrast}:saturation=${saturation}:brightness=${brightness}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-an', '-movflags', '+faststart',
    out,
  ])
  return out
}

export async function conformVideo({ src, inSec = 0, outSec, speed = 1, width, height, grade, out }) {
  ensureDir(out)
  const rawDur = Math.max(0.1, (outSec ?? (await probe(src)).durationSec) - inSec)
  const targetDur = rawDur / speed
  const chain = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase`,
    `crop=${width}:${height}`,
    'setsar=1',
  ]
  if (speed !== 1) chain.splice(3, 0, `setpts=${(1 / speed).toFixed(6)}*PTS`)
  if (grade?.contrast || grade?.saturation) {
    chain.push(`eq=contrast=${grade.contrast ?? 1}:saturation=${grade.saturation ?? 1}`)
  }
  await ffmpeg([
    '-y', '-ss', String(inSec), '-i', src, '-t', String(round3(targetDur)),
    '-vf', chain.join(','),
    '-an', '-r', '30',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ])
  return { file: out, durationSec: round3(await durationOf(out)) }
}

export async function applyMotionImage({ src, out, durationSec, width = 1080, height = 1920, zoomMax = 1.12, grade, signal }) {
  ensureDir(out)
  const fps = 30
  const frames = Math.max(1, Math.round(durationSec * fps))
  const step = (zoomMax - 1) / frames
  const chain = [
    `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase`,
    `crop=${width * 2}:${height * 2}`,
    `zoompan=z='min(zoom+${step.toFixed(6)},${zoomMax})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${width}x${height}:fps=${fps}`,
    'setsar=1',
  ]
  if (grade?.contrast || grade?.saturation) {
    chain.push(`eq=contrast=${grade.contrast ?? 1}:saturation=${grade.saturation ?? 1}`)
  }
  await ffmpeg([
    '-y', '-loop', '1', '-t', String(round3(durationSec)), '-i', src,
    '-vf', chain.join(','),
    '-frames:v', String(frames),
    '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    out,
  ], { signal })
  return { file: out, durationSec: round3(await durationOf(out)) }
}

export async function colorStats(src, sampleEverySec = 5) {
  const { stdout, stderr } = await ffmpeg(
    ['-y', '-i', src, '-vf', `fps=1/${sampleEverySec},signalstats,metadata=print:file=-`, '-an', '-f', 'null', '-'],
    { captureStdout: true }
  )
  const text = stdout || stderr
  const yAvg = []
  const satAvg = []
  const re = /lavfi\.signalstats\.(YAVG|SATAVG)=([0-9]+(?:\.[0-9]+)?)/g
  let m
  while ((m = re.exec(text)) !== null) {
    if (m[1] === 'YAVG') yAvg.push(parseFloat(m[2]))
    else satAvg.push(parseFloat(m[2]))
  }
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null)
  return { brightAvg: mean(yAvg), saturationAvg: mean(satAvg) }
}

// ── TRANSLATE_DUB helpers (docs/07 §2.11–2.15) ───────────────────────────

// Nén audio sang MP3 16kHz mono trước khi upload STT (Groq/Whisper giới hạn ~25MB/file,
// chunk WAV 600s dễ vượt quá → bản nén chỉ ~5MB).
export async function compressAudioForUpload(src, out) {
  ensureDir(out)
  await ffmpeg(['-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', out])
  return out
}

// Trích frame theo tần suất fps cho OCR (cap số lượng để tiết kiệm GPU/chi phí).
export async function sampleFrames(src, outDir, { fps = 2, cap = 600 } = {}) {
  fs.mkdirSync(outDir, { recursive: true })
  const info = await probe(src)
  if (!info.durationSec) return []
  let effFps = fps
  let count = Math.ceil(info.durationSec * effFps)
  if (count > cap) {
    effFps = Math.max(0.2, cap / info.durationSec)
    count = cap
  }
  await ffmpeg([
    '-y', '-i', src,
    '-vf', `fps=${round3(effFps)},scale='min(1280,iw)':-2`,
    '-q:v', '3',
    path.join(outDir, 'frame_%05d.jpg'),
  ])
  const times = []
  for (let i = 0; i < count; i++) times.push(round2(i / effFps))
  const files = fs.readdirSync(outDir).filter((f) => f.startsWith('frame_') && f.endsWith('.jpg')).sort()
  return files.map((f, i) => ({ file: path.join(outDir, f), t: times[i] ?? round2(i / effFps) }))
}

// Chuẩn hoá âm lượng EBU R128 (docs/07 §2.12) — mặc định −16 LUFS.
export async function normalizeLoudness(inFile, out, targetLufs = -16) {
  ensureDir(out)
  // Pass 1: đo loudness
  const { stderr } = await ffmpeg(['-y', '-i', inFile, '-af', `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:print_format=json`, '-f', 'null', '-'])
  let measured = ''
  const jsonMatch = stderr.match(/\{[\s\S]*"input_i"[\s\S]*\}/)
  if (jsonMatch) measured = jsonMatch[0].replace(/\n/g, '').trim()
  // Pass 2: áp dụng (linear=true khi đã biết thông số đo được)
  const args = ['-y', '-i', inFile]
  if (measured) {
    try {
      const stats = JSON.parse(measured)
      args.push('-af', `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true`)
    } catch (_) {
      args.push('-af', `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`)
    }
  } else {
    args.push('-af', `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`)
  }
  args.push('-ar', '48000', '-ac', '2', out)
  await ffmpeg(args)
  return out
}

// Burn-in phụ đề ASS có \pos định vị theo bbox cũ (docs/07 §2.14).
// faststart mặc định bật cho output cuối; file trung gian (dub.render burn rồi
// mux audio) nên truyền false để tránh ffmpeg ghi lại toàn file lần nữa.
export async function burnSubtitlesStyled(inFile, assPath, out, { timeout = 0, signal, stallTimeout = 0, onProgress, faststart = true } = {}) {
  ensureDir(out)
  const cwd = path.dirname(assPath)
  const base = path.basename(assPath)
  const build = (encoder) => [
    '-y', '-i', inFile, '-vf', `ass=${base}`,
    ...encoderArgs(encoder), ...(faststart ? ['-movflags', '+faststart'] : []), out,
  ]
  const opts = { cwd, timeout, signal, stallTimeout, onProgress }
  const encoder = await selectVideoEncoder()
  try {
    await ffmpeg(build(encoder), opts)
  } catch (err) {
    const msg = String(err?.message || '')
    // Never retry a cancel/timeout/stall — the caller must see the real cause.
    const retryable = encoder === 'h264_nvenc' && msg !== 'Cancelled' && !/timeout|tiến triển/i.test(msg)
    if (!retryable) throw err
    console.warn('[Media] NVENC burn thất bại, fallback libx264:', msg.slice(0, 200))
    await ffmpeg(build('libx264'), opts)
  }
  return out
}

// Áp tempo + chèn im lặng cho 1 segment dub (docs/07 §2.5 applySpeed tương ứng).
export async function applyTempoAudio(inFile, out, { tempo = 1, padBeforeSec = 0, padAfterSec = 0 } = {}) {
  ensureDir(out)
  const filters = []
  if (tempo && tempo !== 1) filters.push(`atempo=${clampNum(tempo, 0.5, 2)}`)
  if (padBeforeSec > 0) filters.push(`adelay=${Math.round(padBeforeSec * 1000)}:all=1`)
  filters.push(`apad=pad_dur=${Math.max(0, round3(padAfterSec))}`)
  filters.push('aresample=48000')
  await ffmpeg(['-y', '-i', inFile, '-af', filters.join(','), '-ac', '2', '-ar', '48000', out])
  return out
}

// Đo mean/max volume của 1 file audio (dBFS) qua volumedetect.
// Trả về {meanDb, maxDb} (null khi không đo được / -inf). Không throw.
export async function measureAudioLevel(file) {
  try {
    const { stderr } = await ffmpeg([
      '-y', '-i', file,
      '-af', 'volumedetect',
      '-f', 'null', '-',
    ])
    const mean = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(stderr || '')
    const max = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(stderr || '')
    return {
      meanDb: mean ? Number(mean[1]) : null,
      maxDb: max ? Number(max[1]) : null,
    }
  } catch (_) {
    return { meanDb: null, maxDb: null }
  }
}

// Chuẩn hoá clip voice về một mức speech chung, peak-limited
// (TransFlow prepare_voice: target −19 dBFS, ceiling −1 dBFS, cap ±20 dB).
// Không đổi duration. Gain < 0.1 dB → copy. Không throw (fallback copy).
export async function normalizeVoiceLevel(inFile, out, { targetDbfs = -19, ceilingDbfs = -1, maxGainDb = 20 } = {}) {
  ensureDir(out)
  try {
    const { meanDb, maxDb } = await measureAudioLevel(inFile)
    if (!Number.isFinite(meanDb) || !Number.isFinite(maxDb)) {
      if (inFile !== out) fs.copyFileSync(inFile, out)
      return out
    }
    let gain = targetDbfs - meanDb
    gain = Math.max(-maxGainDb, Math.min(maxGainDb, gain))
    gain = Math.min(gain, ceilingDbfs - maxDb)
    if (Math.abs(gain) < 0.1) {
      if (inFile !== out) fs.copyFileSync(inFile, out)
      return out
    }
    await ffmpeg(['-y', '-i', inFile, '-af', `volume=${gain.toFixed(2)}dB`, '-ac', '2', '-ar', '48000', out])
    const info = await probe(out).catch(() => null)
    if (info && info.durationSec > 0.05) return out
    fs.copyFileSync(inFile, out)
    return out
  } catch (_) {
    try { fs.copyFileSync(inFile, out) } catch (__) {}
    return out
  }
}

// Cắt khoảng lặng đầu và cuối clip TTS (TransFlow prepare_voice):
// Ngưỡng tương đối theo peak của chính clip (max−35dB, sàn −60dBFS) nên provider
// nhỏ tiếng không bị trim oan, provider lớn tiếng vẫn sạch 100-300ms silence thừa.
// start_duration 0.03s ≈ giữ lại 30ms edge (TransFlow EDGE_KEEP_MS).
// giúp đo đạc duration chính xác, tránh bị ép tốc độ giả.
export async function trimAudioSilence(inFile, out) {
  ensureDir(out)
  let thresholdDb = -45
  try {
    const { maxDb } = await measureAudioLevel(inFile)
    if (Number.isFinite(maxDb)) thresholdDb = Math.max(-60, maxDb - 35)
  } catch (_) {}
  try {
    await ffmpeg([
      '-y', '-i', inFile,
      '-af', `silenceremove=start_periods=1:start_duration=0.03:start_threshold=${thresholdDb}dB:detection=peak,areverse,silenceremove=start_periods=1:start_duration=0.03:start_threshold=${thresholdDb}dB:detection=peak,areverse`,
      '-ac', '2', '-ar', '48000',
      out,
    ])
    const info = await probe(out).catch(() => null)
    if (info && info.durationSec > 0.05) return out
    fs.copyFileSync(inFile, out)
    return out
  } catch (_) {
    try { fs.copyFileSync(inFile, out) } catch (__) {}
    return out
  }
}

// Audio modes (TransFlow-inspired, đơn giản hoá — không có STUDIO/source-separation):
// - DUB_MIX: giọng AI + audio gốc với ducking (mặc định khi enableDubbing).
// - DUB_REPLACE: silent bed + giọng AI, KHÔNG trộn audio gốc (tránh double-speech).
// - ORIGINAL_ONLY: giữ audio gốc, bỏ voice (xem trước / thuần phụ đề).
// Source separation (Demucs) DEFERRED: extension point là params.sourceSeparationEnabled
// (lưu trong project.params, hiện chưa dùng) — dependency ~GBs + GPU/CPU 15-phút/job
// không phù hợp single-worker hiện tại trong khi ducking đã đủ tốt.
export const AUDIO_MODES = ['ORIGINAL_ONLY', 'DUB_MIX', 'DUB_REPLACE']
// Dòng dub được phép tràn khỏi slot gốc tối đa bấy nhiêu trước khi BLOCK_RENDER
// (TransFlow MAX_LAG_MS=1200: line may run into the pause, truncated + fade only
// as a last resort). Trong khoảng cho phép → warn AUDIO_DELAYED, không throw.
export const DUB_MAX_LAG_SEC = 1.2

// Ghép các segment dub theo offset + trộn với audio gốc làm nền (ducking −12dB ≈ ×0.25).
// Hỗ trợ dynamic sidechain ducking (TransFlow mix_executor): nhạc nền tự động giảm âm lượng khi có tiếng nói
// và hồi phục âm lượng đầy đủ khi nhân vật ngắt nghỉ / im lặng.
// entries: [{file, offsetSec, segmentId?, startAtSec?, endAtSec?}] — timeline xác định, không overlap.
export async function buildDubTrack({ originalMedia, entries = [], totalSec, out, backgroundVolume = 0.25, useSidechainDucking = true, audioMode = 'DUB_MIX', maxLagSec = DUB_MAX_LAG_SEC, timeout = 0, signal = null } = {}) {
  ensureDir(out)
  const mode = AUDIO_MODES.includes(audioMode) ? audioMode : 'DUB_MIX'
  // Deterministic scheduler guard: physical voice timeline must not overlap.
  const sorted = [...entries].sort((a, b) => (a.offsetSec || 0) - (b.offsetSec || 0))
  let prevEnd = -Infinity
  for (const e of sorted) {
    if (!e?.file || !fs.existsSync(e.file)) throw new Error(`BLOCK_RENDER: missing voice file for segment ${e?.segmentId || '?'} (${e?.file || 'null'})`)
    const start = Number(e.offsetSec) || 0
    if (start < prevEnd - 0.05) {
      throw new Error(`BLOCK_RENDER: overlapping voice segments (segment ${e?.segmentId || '?'} starts at ${start}s before prev ends at ${prevEnd}s) — regenerate/shorten instead of mixing`)
    }
    const dur = await durationOf(e.file)
    if (!(dur > 0)) throw new Error(`BLOCK_RENDER: empty voice file for segment ${e?.segmentId || '?'}`)
    const slot = e.endAtSec != null && e.startAtSec != null ? Number(e.endAtSec) - Number(e.startAtSec) : null
    if (slot != null && dur > slot + 0.15 + maxLagSec) {
      throw new Error(`BLOCK_RENDER: physical audio (${dur.toFixed(2)}s) exceeds slot (${slot.toFixed(2)}s) + lag ${(maxLagSec).toFixed(2)}s for segment ${e?.segmentId || '?'}`)
    } else if (slot != null && dur > slot + 0.15) {
      // Trong khoảng lag cho phép: line chạy lấn vào pause — warn để user biết,
      // không throw (TransFlow AUDIO_DELAYED).
      console.warn(`[buildDubTrack] AUDIO_DELAYED: segment ${e?.segmentId || '?'} audio ${dur.toFixed(2)}s exceeds slot ${slot.toFixed(2)}s by ${(dur - slot).toFixed(2)}s (within lag allowance)`)
    }
    prevEnd = Math.max(prevEnd, start + dur)
  }
  const info = await probe(originalMedia)
  // Windows giới hạn command line ~32K ký tự: video dài có thể có hàng trăm
  // segment lồng tiếng → mỗi input path + filter inline sẽ vượt giới hạn
  // (spawn ENAMETOOLONG). Vì vậy: filter graph ghi ra file script, và các input
  // giọng dùng đường dẫn TƯƠNG ĐỐI so với thư mục làm việc của ffmpeg.
  const workDir = entries.length ? path.dirname(path.resolve(entries[0].file)) : path.dirname(path.resolve(out))
  const inputs = ['-i', path.resolve(originalMedia)] // [0] background gốc
  const filters = []
  const labels = []
  entries.forEach((e, i) => {
    inputs.push('-i', path.relative(workDir, path.resolve(e.file)))
    filters.push(`[${i + 1}:a]aresample=48000,adelay=${Math.max(0, Math.round((e.offsetSec || 0) * 1000))}:all=1[d${i}]`)
    labels.push(`[d${i}]`)
  })
  let tail
  if (entries.length > 1) {
    filters.push(`${labels.join('')}amix=inputs=${entries.length}:duration=longest:normalize=0[dub]`)
    tail = '[dub]'
  } else if (entries.length === 1) {
    tail = labels[0]
  } else {
    tail = null
  }

  let mapLabel
  if (mode === 'ORIGINAL_ONLY' || (!tail && mode !== 'DUB_REPLACE')) {
    // ORIGINAL_ONLY (hoặc DUB_MIX không có voice): giữ audio gốc nguyên.
    if (info.hasAudio) {
      filters.push(`[0:a]volume=1.0,apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
      mapLabel = '[aout]'
    } else {
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${round3(totalSec)}[aout]`)
      mapLabel = '[aout]'
    }
  } else if (mode === 'DUB_REPLACE') {
    // DUB_REPLACE: silent bed + voice, KHÔNG trộn audio gốc (tránh double-speech).
    if (tail) {
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${round3(totalSec)}[bed]`)
      filters.push(`${tail}[bed]amix=inputs=2:duration=first:normalize=0,apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
      mapLabel = '[aout]'
    } else {
      filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${round3(totalSec)}[aout]`)
      mapLabel = '[aout]'
    }
  } else if (tail && info.hasAudio) {
    if (useSidechainDucking) {
      // Dynamic sidechain ducking (TransFlow): Speech ducks background music by -12dB (attack 50ms, release 250ms),
      // but background audio breathes back to full volume during pauses between sentences.
      filters.push(`[0:a]aresample=48000,volume=1.0[bg_raw]`)
      // [dub] phải asplit trước: dùng lại một nhãn ở 2 cổng sẽ bị FFmpeg kéo hết
      // tín hiệu vào sidechaincompress (nơi bỏ đi) khiến amix mất giọng.
      filters.push(`${tail}asplit=2[dub_main][dub_sc]`)
      filters.push(`[bg_raw][dub_sc]sidechaincompress=threshold=0.04:ratio=8:attack=50:release=250[bg_ducked]`)
      filters.push(`[dub_main][bg_ducked]amix=inputs=2:duration=first:normalize=0,apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
      mapLabel = '[aout]'
    } else {
      filters.push(`[0:a]aresample=48000,volume=${backgroundVolume}[bg]`)
      filters.push(`${tail}[bg]amix=inputs=2:duration=first:normalize=0,apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
      mapLabel = '[aout]'
    }
  } else if (tail) {
    filters.push(`${tail}apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
    mapLabel = '[aout]'
  } else if (info.hasAudio) {
    filters.push(`[0:a]volume=1.0,apad,atrim=0:${round3(totalSec)},loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[aout]`)
    mapLabel = '[aout]'
  } else {
    filters.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${round3(totalSec)}[aout]`)
    mapLabel = '[aout]'
  }

  const absOut = path.resolve(out)
  const filterScript = path.join(path.dirname(absOut), `dub_filters_${process.pid}_${Date.now()}.txt`)
  fs.writeFileSync(filterScript, filters.join(';\n'), 'utf8')
  try {
    await ffmpeg(
      [...inputs, '-/filter_complex', filterScript, '-map', mapLabel, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', absOut],
      { timeout, cwd: workDir, signal }
    )
  } finally {
    try { fs.unlinkSync(filterScript) } catch (_) {}
  }
  return out
}

// Mux video + audio thành MP4/MKV hoàn chỉnh (docs/07 §2.15).
export async function muxStream(inVideo, inAudio, out, { format = 'mp4', signal = null } = {}) {
  ensureDir(out)
  const args = [
    '-y', '-i', inVideo, '-i', inAudio,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-shortest',
  ]
  if (format === 'mp4') args.push('-movflags', '+faststart')
  args.push(out)
  await ffmpeg(args, { signal })
  return out
}

/**
 * Post-render gate: giọng lồng có THẬT trong file đầu ra không?
 * RMS một mình không phân biệt được "giọng AI đã vào" với "chỉ còn giọng gốc
 * đã duck" (hai bản RMS gần như nhau) — tương quan sóng với bản gốc mới là
 * tín hiệu phân biệt: thiếu giọng corr ≈ 1 ở mọi cửa sổ thoại, có giọng corr
 * tụt rõ rệt. Lấy mẫu tối đa `maxWindows` cửa sổ từ `entries`
 * ([{startAtSec,endAtSec}]); cửa sổ bản gốc lặng (nhạc/khoảng nghỉ) bị bỏ qua,
 * cửa sổ đầu ra lặng trong khi gốc có tiếng tính corr = 1 (thiếu giọng).
 * Trả { sampledWindows, medianCorrelation, pass } — pass khi trung vị < 0.9.
 * sampledWindows < 1 nghĩa là không có gì để kiểm chứng, pass=true.
 */
export async function verifyDubbedOutput({ finalFile, originalMedia, entries = [], maxWindows = 24, signal = null } = {}) {
  const readPcm16Mono = (file) => {
    const buf = fs.readFileSync(file)
    let dataOff = -1, dataSize = 0
    for (let off = 12; off + 8 <= buf.length;) {
      const id = buf.toString('ascii', off, off + 4)
      const size = buf.readUInt32LE(off + 4)
      if (id === 'data') { dataOff = off + 8; dataSize = Math.min(size, buf.length - dataOff); break }
      off += 8 + size + (size % 2)
    }
    if (dataOff < 0) throw new Error(`BLOCK_RENDER: gate không đọc được audio đã giải mã (${path.basename(file)})`)
    const n = Math.floor(dataSize / 2)
    const samples = new Int16Array(n)
    for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(dataOff + i * 2)
    return samples
  }
  const decode16k = async (input, out) => {
    await ffmpeg(['-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out], { signal })
    return readPcm16Mono(out)
  }
  const rmsOf = (seg) => {
    if (!seg.length) return 0
    let sum = 0
    for (let i = 0; i < seg.length; i++) sum += seg[i] * seg[i]
    return Math.sqrt(sum / seg.length) / 32768
  }
  const pearson = (a, b) => {
    const n = Math.min(a.length, b.length)
    if (!n) return 1
    let ma = 0, mb = 0
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i] }
    ma /= n; mb /= n
    let num = 0, da = 0, db = 0
    for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y }
    const den = Math.sqrt(da * db)
    return den ? num / den : 1
  }

  const wins = (entries || [])
    .map((e) => ({ start: Number(e.startAtSec ?? e.offsetSec), end: Number(e.endAtSec) }))
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > w.start)
    .sort((a, b) => a.start - b.start)
  if (!wins.length || !finalFile || !originalMedia) {
    return { sampledWindows: 0, medianCorrelation: null, pass: true }
  }
  const picked = []
  const step = wins.length / Math.max(1, maxWindows)
  for (let i = 0; i < maxWindows; i++) {
    const w = wins[Math.floor(i * step)]
    if (w && w !== picked[picked.length - 1]) picked.push(w)
  }

  const SR = 16000
  const tmpDir = path.dirname(path.resolve(finalFile))
  const stamp = `${process.pid}_${Date.now()}`
  const finalWav = path.join(tmpDir, `.gate_final_${stamp}.wav`)
  const srcWav = path.join(tmpDir, `.gate_src_${stamp}.wav`)
  try {
    const fin = await decode16k(finalFile, finalWav)
    const srcS = await decode16k(originalMedia, srcWav)
    const corrs = []
    for (const w of picked) {
      const i0 = Math.max(0, Math.floor(w.start * SR))
      const i1 = Math.min(fin.length, srcS.length, Math.ceil(w.end * SR))
      if (i1 - i0 < SR * 0.2) continue
      const segF = fin.subarray(i0, i1)
      const segS = srcS.subarray(i0, i1)
      if (rmsOf(segS) < 0.02) continue // gốc lặng (nhạc/khoảng nghỉ): không kết luận được
      if (rmsOf(segF) < 0.005) { corrs.push(1); continue } // đầu ra lặng dù gốc có tiếng: thiếu giọng
      corrs.push(pearson(segF, segS))
    }
    if (!corrs.length) return { sampledWindows: 0, medianCorrelation: null, pass: true }
    corrs.sort((a, b) => a - b)
    const median = corrs[Math.floor(corrs.length / 2)]
    return {
      sampledWindows: corrs.length,
      medianCorrelation: Math.round(median * 10000) / 10000,
      pass: median < 0.9,
    }
  } finally {
    try { fs.unlinkSync(finalWav) } catch (_) {}
    try { fs.unlinkSync(srcWav) } catch (_) {}
  }
}

// ── Hardware encoder (NVENC ưu tiên, fallback libx264 — docs/07 §2.15/§4) ──
// `ffmpeg -encoders` advertises h264_nvenc even without a usable GPU/driver, and
// writes to stdout — the old check read stderr, so every render silently ran on
// CPU libx264 (~0.75x realtime on a laptop). selectVideoEncoder probes the
// encoder by actually encoding a frame. VIDEO_ENCODER=auto|nvenc|x264 overrides.
let nvencAvailable = null // cache kết quả probe

function clampNum(n, min, max) {
  return Math.min(max, Math.max(min, Number(n) || min))
}

function baseQualityArgs() {
  return ['-pix_fmt', 'yuv420p']
}

export function resetEncoderProbeCache() {
  nvencAvailable = null
}

export async function selectVideoEncoder({ probe, env = process.env } = {}) {
  const forced = String(env.VIDEO_ENCODER || '').trim().toLowerCase()
  if (['x264', 'libx264', 'cpu'].includes(forced)) return 'libx264'
  if (['nvenc', 'h264_nvenc', 'gpu'].includes(forced)) return 'h264_nvenc'
  if (probe) return (await probe('h264_nvenc')) ? 'h264_nvenc' : 'libx264'
  if (nvencAvailable === null) nvencAvailable = await probeEncoder('h264_nvenc')
  return nvencAvailable ? 'h264_nvenc' : 'libx264'
}

export function encoderArgs(encoder) {
  if (encoder === 'h264_nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '23', ...baseQualityArgs()]
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', ...baseQualityArgs()]
}

export async function encodeArgs() {
  return encoderArgs(await selectVideoEncoder())
}

// Chạy encode với NVENC; nếu GPU lỗi thật sự khi encode → thử lại libx264.
export async function encodeVideo(argsWithoutEncoderAndOutput, out) {
  ensureDir(out)
  const encoder = await selectVideoEncoder()
  try {
    await ffmpeg([...argsWithoutEncoderAndOutput, ...encoderArgs(encoder), '-movflags', '+faststart', out])
    return out
  } catch (err) {
    if (encoder === 'h264_nvenc') {
      console.warn('[Media] NVENC encode thất bại, fallback libx264:', err.message.slice(0, 200))
      await ffmpeg([...argsWithoutEncoderAndOutput, ...encoderArgs('libx264'), '-movflags', '+faststart', out])
      return out
    }
    throw err
  }
}

// Phát hiện khoảng lặng bằng FFmpeg silencedetect (một lượt decode audio, rẻ).
// Trả về { durationSec, silences: [{startSec,endSec}] } để tầng pipeline tự
// suy ra speech regions. Không throw khi duration không đọc được.
export async function detectSilenceIntervals(file, { noiseDb = -35, minSilenceSec = 0.5, signal } = {}) {
  const info = await probe(file)
  const durationSec = Number(info.durationSec) || 0
  if (!(durationSec > 0)) return { durationSec: 0, silences: [] }
  const { stderr } = await ffmpeg([
    '-hide_banner', '-nostats', '-i', file,
    '-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
    '-f', 'null', '-',
  ], { signal })
  const silences = []
  let open = null
  for (const line of String(stderr || '').split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/)
    if (startMatch) {
      open = Math.max(0, Number(startMatch[1]))
      continue
    }
    const endMatch = line.match(/silence_end:\s*(-?\d+(?:\.\d+)?)/)
    if (endMatch && open !== null) {
      const endSec = Math.min(durationSec, Number(endMatch[1]))
      if (endSec > open) silences.push({ startSec: open, endSec })
      open = null
    }
  }
  if (open !== null && durationSec > open) silences.push({ startSec: open, endSec: durationSec })
  return { durationSec, silences }
}

export default {
  detectSilenceIntervals,
  extractAudio,
  sliceAudio,
  compressAudioForUpload,
  detectScenes,
  makeThumbnail,
  transcodeToMezzanine,
  clipSlice,
  concatClips,
  buildVoiceTrack,
  mixAudio,
  addSubtitles,
  applyGrade,
  conformVideo,
  applyMotionImage,
  colorStats,
  probe,
  sampleFrames,
  normalizeLoudness,
  burnSubtitlesStyled,
  applyTempoAudio,
  trimAudioSilence,
  buildDubTrack,
  muxStream,
  verifyDubbedOutput,
  encodeVideo,
}
