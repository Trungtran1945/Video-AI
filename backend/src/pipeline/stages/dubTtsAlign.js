import path from 'path'
import fs from 'node:fs'
import { v4 as uuidv4 } from 'uuid'
import { query, queryOne } from '../../db/query.js'
import { attachTtsAudio, TranscriptRevisionConflict } from '../../services/transcriptMutationService.js'
import { runProjectOwned, insertProjectOwned, updateGenerationJobOwned, assertRunOwner } from '../../services/projectAdmission.js'
// Fences audio writes and validates run ownership via isProjectRunOwned (inside assertRunOwner)
import {
  applyTempoAudio,
  trimAudioSilence,
  normalizeVoiceLevel,
  probe,
} from '../../media/mediaService.js'
import { ffmpeg } from '../../media/ffmpeg.js'

export function sanitizeSegmentId(id) {
  return String(id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'seg'
}

export function buildAudioFileMap(fitted) {
  const m = new Map()
  for (const f of fitted || []) {
    if (f?.segmentId && f?.file) m.set(String(f.segmentId), f.file)
  }
  return m
}

// Project-level voice (params.voiceProvider/voiceName) wins over user settings.
// Chỉ đổi voice của đúng candidate được chọn; model giữ nguyên để cache identity
// vẫn là provider/model. Provider không có khái niệm chọn giọng → bỏ qua.
const NO_VOICE_SELECTION = new Set(['google_tts', 'azure_speech'])

export function applyVoiceOverride(candidates, providerId, voiceName) {
  const id = String(providerId || '').trim()
  const name = String(voiceName || '').trim().slice(0, 64)
  if (!id || !name) return candidates
  if (NO_VOICE_SELECTION.has(id)) return candidates
  const target = (candidates || []).find((c) => c?.id === id)
  if (!target?.provider) return candidates
  target.provider.voice = name
  return candidates
}

// TransFlow prepare_voice: trim provider silence → normalize về mức speech
// chung (−19 dBFS, peak −1 dBFS). Best-effort: thất bại giữ nguyên clip đầu vào.
async function prepareVoiceClip(inPath, segDir, segKey) {
  try {
    const cleanPath = path.join(segDir, `seg_${segKey}_clean.mp3`)
    await trimAudioSilence(inPath, cleanPath)
    let cur = inPath
    let dur = null
    if (fs.existsSync(cleanPath)) {
      const d = (await probe(cleanPath)).durationSec
      if (d > 0.05) { cur = cleanPath; dur = d }
    }
    try {
      const normPath = path.join(segDir, `seg_${segKey}_norm.mp3`)
      await normalizeVoiceLevel(cur, normPath)
      if (fs.existsSync(normPath)) {
        const d = (await probe(normPath)).durationSec
        if (d > 0.05) return { audioPath: normPath, durationSec: d }
      }
    } catch (_) {}
    return cur === inPath ? null : { audioPath: cur, durationSec: dur }
  } catch (_) {
    return null
  }
}

async function trimWavToDur(inPath, outPath, maxDurSec) {
  const dur = Math.max(0.1, maxDurSec)
  const fadeStart = Math.max(0, dur - 0.12)
  await ffmpeg([
    '-y', '-i', inPath,
    '-t', String(dur),
    '-af', `afade=t=out:st=${fadeStart.toFixed(3)}:d=0.12`,
    '-ac', '2', '-ar', '48000',
    outPath,
  ])
  return outPath
}
import { listProvidersForCapability, KEYLESS } from '../../providers/registry.js'
import { callProvider } from '../../lib/callProvider.js'
import { classifyProviderError, ERROR_CODES } from '../../lib/providerErrors.js'
import { runWithProviderScope } from '../../lib/providerScope.js'
import { withProviderFailover } from '../../lib/providerFailover.js'
import { buildTtsCacheInput, ttsClipKey } from '../../lib/ttsCacheKey.js'
import {
  projectDir, ensureDir, round3, clamp, parseParams, sleepMs,
} from '../context.js'
import { fitSegment, placeSegments } from '../forcedAlignService.js'
import { validateTranslation } from './dubTranslate.js'

// dub.ttsAlign (docs/05 §B.5 — KHÓ NHẤT): TTS + Forced Alignment ép khớp slot gốc.
// Partial success handling (transflow doc 15 §8.3): mỗi segment xử lý độc lập,
// lỗi 1 segment không làm dừng toàn bộ, thu thập partial results.
export async function dubTtsAlign(ctx) {
  const { project, job, setProgress, signal, runToken } = ctx
  const params = parseParams(project.params)
  const targetLanguage = params.targetLanguage || 'vi'

  // Check abort signal
  if (signal?.aborted) throw new Error('Cancelled')
  await assertRunOwner(project.id, runToken)

  // Generation transcript snapshot: the runner captured ONE revision for this
  // whole generation and hands it to ttsAlign, render and createOutput. Never
  // re-read projects.transcript_version here — a user edit mid-generation must
  // not change which revision this audio (and its output) is attributed to.
  const transcriptVersion = Number(ctx.transcriptVersionSnapshot)
  if (ctx.transcriptVersionSnapshot === null || ctx.transcriptVersionSnapshot === undefined
    || !Number.isInteger(transcriptVersion) || transcriptVersion < 0) {
    const error = new Error('TRANSCRIPT_SNAPSHOT_MISSING: dub.ttsAlign cần generation transcript snapshot từ pipeline runner')
    error.code = 'TRANSCRIPT_SNAPSHOT_MISSING'
    throw error
  }

  if (!params.enableDubbing || params.audioMode === 'ORIGINAL_ONLY') {
    return { skipped: true, reason: params.audioMode === 'ORIGINAL_ONLY' ? 'audioMode=ORIGINAL_ONLY' : 'enableDubbing=false', transcriptVersionSnapshot: transcriptVersion }
  }

  const segments = await query(
    `SELECT * FROM transcript_segments WHERE project_id = ? AND translation IS NOT NULL AND translation != ''
     ORDER BY start_sec ASC`,
    [project.id]
  )
  if (!segments.length) throw new Error('Không có câu dịch nào để lồng tiếng — dub.translate chưa chạy?')

  const requestedProvider = String(params.voiceProvider || '').trim()
  const requestedVoiceName = String(params.voiceName || params.voiceId || '').trim()
  const ttsCandidates = await listProvidersForCapability(
    project.user_id,
    'tts',
    requestedProvider ? { id: requestedProvider } : {}
  )
  applyVoiceOverride(ttsCandidates, requestedProvider, requestedVoiceName)
  if (!ttsCandidates.length) throw new Error('Chưa cấu hình TTS provider — kiểm tra trang API Keys / Cài đặt')
  const llmCandidates = await listProvidersForCapability(project.user_id, 'llm').catch(() => [])
  const llm = llmCandidates[0] || null
  const segDir = ensureDir(path.join(projectDir(project.id), 'audio_segments'))

  // VoiceStudio/VieNeu (local sidecar) đang tải model/service → chờ bounded
  // thay vì đánh fail ngay; hết trần thì để failover xử lý (edge_tts/mock).
  const preferred = ttsCandidates[0]
  if (['voicestudio', 'vieneu'].includes(preferred?.id) && typeof preferred.provider?.waitForReady === 'function') {
    setProgress(2)
    const ready = await preferred.provider.waitForReady(undefined, signal)
    if (signal?.aborted) throw new Error('Cancelled')
    if (!ready && requestedProvider) {
      // Project đã chọn cứng provider này → fail-fast thay vì âm thầm đổi giọng
      // khác ở failover. Provider từ mặc định hệ thống mới được failover.
      const base = preferred.provider.baseUrl ? ` tại ${preferred.provider.baseUrl}` : ''
      throw new Error(`TTS_PROVIDER_NOT_READY: ${preferred.id} chưa sẵn sàng${base} — hãy khởi động sidecar rồi chạy lại (VD: services/start-vieneu.ps1 cho VieNeu-TTS cổng 8000, hoặc docker compose dịch vụ VoiceStudio cổng 3900)`)
    }
    if (!ready) console.warn(`[dubTtsAlign] ${preferred.id} chưa ready — tiếp tục với failover`)
  }
  setProgress(3)

  // Resume semantics (TransFlow tts_clip_key): KHÔNG xóa audio_segments.
  // Mỗi segment có fingerprint (provider/voice/text/speed); file còn hợp lệ
  // thì reuse, chỉ synth phần thiếu. Đổi text/voice → fingerprint đổi → synth mới.
  try { fs.mkdirSync(segDir, { recursive: true }) } catch (_) {}

  // Provider hỗ trợ tốc độ native (Edge / Google Cloud TTS) → synthesize đúng tốc độ,
  // tránh méo giọng do filter atempo (docs/05 §B.5).
  // Provider không có tham số speed thì dùng FFmpeg tempo fitting.
  // TransFlow MAX_FIT_TEMPO = 1.35: Chặn tốc độ tối đa ở 1.35x để giữ pitch tự nhiên,
  // không biến giọng đọc thành sóc chuột lách chách.
  const supportsNativeSpeedFor = (cand) => cand?.id === 'edge_tts' || cand?.id === 'google_cloud_tts'
  const SPEED_MIN = 0.5
  const SPEED_MAX = 1.35
  const KEY_LEVEL_CODES = new Set([
    ERROR_CODES.PROVIDER_QUOTA_EXCEEDED,
    ERROR_CODES.PROVIDER_AUTH_FAILED,
    ERROR_CODES.PROVIDER_PERMISSION_DENIED,
    ERROR_CODES.PROVIDER_MODEL_NOT_FOUND,
  ])
  const RATE_LIMIT_STREAK_TO_STOP = 3

  // Partial success tracking (transflow doc 15 §8.3)
  const fitted = []
  const errors = []
  let successCount = 0
  let errorCount = 0
  let cacheHitCount = 0
  let stopError = null
  let rateLimitStreak = 0
  let firstErrorCode = null
  const usedProviderIds = new Map()

  // Clean up orphan voice audios for this project to ensure no dangling rows
  try {
    await runProjectOwned(
      project.id,
      runToken,
      `DELETE FROM audios WHERE project_id = ? AND kind = 'voice' AND id NOT IN (
        SELECT tts_audio_id FROM transcript_segments WHERE project_id = ? AND tts_audio_id IS NOT NULL
      )`,
      [project.id, project.id]
    )
  } catch (_) {}

  await runWithProviderScope(`dub.ttsAlign:${project.id}`, async () => {
  for (let i = 0; i < segments.length; i++) {
    if (signal?.aborted) throw new Error('Cancelled')
    const seg = segments[i]
    if (stopError) {
      errorCount++
      errors.push({
        segmentId: seg.id,
        indexNum: seg.index_num,
        error: stopError.message,
        errorCode: stopError.errorCode || firstErrorCode || null,
      })
      continue
    }

    const segKey = sanitizeSegmentId(seg.id)
    const finalPath = path.join(segDir, `seg_fit_${segKey}.wav`)
    const slotDur = Math.max(0.2, Number(seg.end_sec) - Number(seg.start_sec))
    const nextStart = segments[i + 1] ? Number(segments[i + 1].start_sec) : Infinity
    // TransFlow pause-expansion: Dòng phụ đề sở hữu slot của nó + khoảng lặng (pause)
    // trước câu tiếp theo (chừa buffer 60ms) để không bị ép tốc độ giả hoặc rút gọn oan uổng.
    const roomDur = Math.max(slotDur, nextStart !== Infinity ? Math.max(slotDur, nextStart - 0.06 - Number(seg.start_sec)) : slotDur + 2.0)
    // Trần VẬT LÝ của file wav: placeSegments chỉ kẹp metadata (endAtSec) về mốc câu kế,
    // còn buildDubTrack kiểm tra độ dài file thật → file phải bị cắt theo cùng trần này
    // (chừa 60ms; sàn 0.1s để còn nghe được) nếu không sẽ BLOCK_RENDER overlap.
    const physicalCap = nextStart !== Infinity
      ? Math.max(0.1, nextStart - 0.06 - Number(seg.start_sec))
      : slotDur + 2.0

    // Checkpoint resume: If segment already synthesized & attached in previous run, reuse it
    let reused = false
    if (seg.tts_audio_id) {
      try {
        const existingAudio = await queryOne('SELECT id, duration_sec, provider FROM audios WHERE id = ? AND project_id = ?', [seg.tts_audio_id, project.id])
        if (existingAudio && fs.existsSync(finalPath)) {
          let probeDur = (await probe(finalPath)).durationSec
          // File tái dùng từ run trước có thể dài hơn trần hiện tại (slot hẹp hơn,
          // hoặc được fit theo pause cũ) → cắt về trần để timeline vật lý không chồng.
          if (probeDur > physicalCap + 1e-3) {
            try {
              const capped = path.join(segDir, `seg_fit_${segKey}_cap.wav`)
              await trimWavToDur(finalPath, capped, physicalCap)
              try { fs.unlinkSync(finalPath) } catch (_) {}
              try { fs.renameSync(capped, finalPath) } catch (_) {}
              const cappedDur = (await probe(finalPath)).durationSec
              if (cappedDur > 0.05) probeDur = cappedDur
            } catch (_) {}
          }
          if (probeDur > 0.05) {
            // Verify provider & voice fingerprint
            const cand = ttsCandidates.find((c) => c.id === existingAudio.provider) || ttsCandidates[0]
            const voice = cand?.provider?.voice || cand?.provider?.voiceId || cand?.provider?.model || requestedVoiceName || cand?.id
            const model = cand?.provider?.model || cand?.id
            const canonical = buildTtsCacheInput({
              provider: cand?.id || existingAudio.provider,
              voice,
              model,
              text: seg.translation,
              speed: 1,
            })
            const expectedClip = ttsClipKey(canonical)

            const providerMatches = requestedProvider
              ? existingAudio.provider === requestedProvider
              : (existingAudio.provider === ttsCandidates[0]?.id || ttsCandidates.some((c) => c.id === existingAudio.provider))

            const clipKeyMatches = !seg.tts_clip_key || seg.tts_clip_key === expectedClip

            if (providerMatches && clipKeyMatches) {
              fitted.push({
                segmentId: seg.id,
                indexNum: seg.index_num,
                file: finalPath,
                effectiveDurSec: round3(probeDur),
                action: 'fit',
                tempo: 1,
                providerId: existingAudio.provider || ttsCandidates[0]?.id || 'unknown',
                audioId: existingAudio.id,
              })
              successCount++
              cacheHitCount++
              setProgress(3 + Math.round(((i + 1) / segments.length) * 82))
              reused = true
              continue
            }
          }
        }
      } catch (_) {}

      if (!reused) {
        // Invalid link or fingerprint mismatch: remove old audio row and unlink segment
        try {
          await runProjectOwned(project.id, runToken, 'DELETE FROM audios WHERE id = ? AND project_id = ?', [seg.tts_audio_id, project.id])
          await runProjectOwned(project.id, runToken, 'UPDATE transcript_segments SET tts_audio_id = NULL, tts_clip_key = NULL WHERE id = ? AND project_id = ?', [seg.id, project.id])
        } catch (_) {}
        seg.tts_audio_id = null
        seg.tts_clip_key = null
      }
    }

    let translation = seg.translation

    // Bounded retry cho TTS transient (tối đa 1 retry = 2 attempts).
    // Quota/auth/model → cooldown/exclude + failover provider khác (không retry
    // cùng key). Key-level error → dừng batch, segment còn lại failed không gọi provider.
    let done = false
    for (let ttsAttempt = 0; ttsAttempt <= 1 && !done; ttsAttempt++) {
      if (signal?.aborted) throw new Error('Cancelled')
      try {
        // Sinh audio + căn chỉnh cho 1 bản dịch. Nếu provider hỗ trợ tốc độ native,
        // synthesize lại đúng tốc độ (speed = tempo cần thiết) thay vì dùng atempo.
        const segKey = sanitizeSegmentId(seg.id)
        const makeAudio = async (text) => {
          let audio = await synthWithFailover(ttsCandidates, text, segDir, segKey, job, project.id, 1, project.user_id, signal)
          if (audio.cacheHit) cacheHitCount++
          // Loại bỏ khoảng lặng thừa ở đầu và cuối clip do TTS sinh ra (TransFlow prepare_voice)
          try {
            const prepared = await prepareVoiceClip(audio.audioPath, segDir, segKey)
            if (prepared) audio = { ...audio, ...prepared }
          } catch (_) {}

          let fit = fitSegment(audio.durationSec, slotDur, { roomDur })
          const nativeCapable = supportsNativeSpeedFor(
            ttsCandidates.find((c) => c.id === audio.provider) || ttsCandidates[0]
          )
          if (nativeCapable) {
            let targetSpeed = 1
            if (fit.tempo !== 1) {
              targetSpeed = fit.tempo
            } else if (fit.action === 'shorten' && audio.durationSec > roomDur) {
              targetSpeed = audio.durationSec / roomDur
            }
            if (targetSpeed !== 1) {
              const speed = clamp(targetSpeed, SPEED_MIN, SPEED_MAX)
              const re = await synthWithFailover(ttsCandidates, text, segDir, segKey, job, project.id, speed, project.user_id, signal)
              audio = { ...re, audioPath: re.audioPath }
              if (re.cacheHit) cacheHitCount++
              try {
                const cleanPath = path.join(segDir, `seg_${segKey}_clean.mp3`)
                await trimAudioSilence(audio.audioPath, cleanPath)
                if (fs.existsSync(cleanPath)) {
                  const cleanedDur = (await probe(cleanPath)).durationSec
                  if (cleanedDur > 0.05) {
                    audio = { ...audio, audioPath: cleanPath, durationSec: cleanedDur }
                  }
                }
              } catch (_) {}
              fit = fitSegment(audio.durationSec, slotDur, { roomDur })
            }
          }
          if (audio.providerId) usedProviderIds.set(audio.providerId, (usedProviderIds.get(audio.providerId) || 0) + 1)
          return { audio, fit }
        }

        let { audio, fit } = await makeAudio(translation)

        // Đọc dài hơn cả khi hớt tốc độ tối đa → rút gọn bản dịch rồi TTS lại (tối đa 2 lần).
        // Chỉ chấp nhận bản dịch rút gọn khi VƯỢT QUA semantic gate (validateTranslation).
        let attempt = 0
        while (fit.action === 'shorten' && llm && attempt < 2) {
          const shortened = await shortenTranslation(llm, seg.text, translation, fit.targetCharsRatio, job, project.id, targetLanguage, attempt, project.user_id)
          if (!shortened || shortened === translation) break
          const candidate = await makeAudio(shortened)
          translation = shortened
          audio = candidate.audio
          fit = candidate.fit
          attempt++
        }

        // Áp tempo + padding → file wav chuẩn 48k stereo đặt đúng offset
        // (với provider native speed, tempo thường = 1 nên không bị méo giọng).
        const finalPath = path.join(segDir, `seg_fit_${segKey}.wav`)
        await applyTempoAudio(audio.audioPath, finalPath, {
          tempo: fit.tempo,
          padBeforeSec: fit.padBeforeSec,
          padAfterSec: fit.padAfterSec,
        })

        // Do not unlink clip cache (clip_*.mp3); only clean up temp files created by prepareVoiceClip
        if (audio.audioPath && !path.basename(audio.audioPath).startsWith('clip_')) {
          try { fs.unlinkSync(audio.audioPath) } catch (_) {}
        }
        try { fs.unlinkSync(path.join(segDir, `seg_${segKey}_clean.mp3`)) } catch (_) {}
        try { fs.unlinkSync(path.join(segDir, `seg_${segKey}_norm.mp3`)) } catch (_) {}

        let finalDur = (await probe(finalPath)).durationSec || fit.effectiveDurSec
        // Physical consistency: audio thật không được tràn sang segment kế (chừa 60ms gap)
        const maxAllowed = physicalCap
        if (finalDur > maxAllowed) {
          const trimmed = path.join(segDir, `seg_fit_${segKey}_trim.wav`)
          await trimWavToDur(finalPath, trimmed, maxAllowed)
          try { fs.unlinkSync(finalPath) } catch (_) {}
          try { fs.renameSync(trimmed, finalPath) } catch (_) {}
          finalDur = (await probe(finalPath)).durationSec || maxAllowed
        }
        if (finalDur <= 0) throw new Error(`audio rỗng sau fit (segment ${seg.index_num})`)

        // Checkpoint persistence: Ghi audios row + attachTtsAudio ngay khi từng segment xong
        await assertRunOwner(project.id, runToken)
        const audioRow = await insertProjectOwned(project.id, runToken, 'audios', {
          id: uuidv4(),
          project_id: project.id,
          kind: 'voice',
          storage_key: null,
          duration_sec: round3(Math.min(finalDur, maxAllowed)),
          provider: audio.providerId || ttsCandidates[0]?.id || 'unknown',
        })
        if (!audioRow) {
          const error = new Error('RUN_ABORTED')
          error.code = 'RUN_ABORTED'
          throw error
        }
        try {
          await attachTtsAudio(project.id, seg.id, audioRow.id, transcriptVersion, runToken)
        } catch (error) {
          await runProjectOwned(project.id, runToken, 'DELETE FROM audios WHERE id = ?', [audioRow.id])
          if (error instanceof TranscriptRevisionConflict) {
            const conflict = new Error('TRANSCRIPT_CHANGED_DURING_TTS')
            conflict.transient = true
            throw conflict
          }
          throw error
        }

        // Record tts_clip_key on transcript_segments for fingerprint tracking
        try {
          const cand = ttsCandidates.find((c) => c.id === (audio.providerId || ttsCandidates[0]?.id)) || ttsCandidates[0]
          const voice = cand?.provider?.voice || cand?.provider?.voiceId || cand?.provider?.model || requestedVoiceName || cand?.id
          const model = cand?.provider?.model || cand?.id
          const canonical = buildTtsCacheInput({ provider: cand?.id || audio.providerId || ttsCandidates[0]?.id, voice, model, text: seg.translation, speed: 1 })
          const clipKey = ttsClipKey(canonical)
          await runProjectOwned(project.id, runToken, 'UPDATE transcript_segments SET tts_clip_key = ? WHERE id = ? AND project_id = ?', [clipKey, seg.id, project.id])
        } catch (_) {}

        fitted.push({
          segmentId: seg.id,
          indexNum: seg.index_num,
          file: finalPath,
          effectiveDurSec: round3(Math.min(finalDur, maxAllowed)),
          action: fit.action,
          tempo: fit.tempo,
          providerId: audio.providerId || ttsCandidates[0]?.id || 'unknown',
          audioId: audioRow.id,
        })
        successCount++
        rateLimitStreak = 0
        done = true
      } catch (err) {
        const cls = classifyProviderError(err)
        const code = err?.code === 'NO_PROVIDER_AVAILABLE' ? (err.errorCode || cls.code) : cls.code
        if (!firstErrorCode) firstErrorCode = code
        if (code === ERROR_CODES.PROVIDER_RATE_LIMITED) {
          rateLimitStreak++
          if (rateLimitStreak >= RATE_LIMIT_STREAK_TO_STOP) {
            stopError = err
            stopError.errorCode = code
          } else if (ttsAttempt < 1 && cls.retryable === true) {
            await sleepMs(800 * (ttsAttempt + 1))
            continue
          }
        } else if (KEY_LEVEL_CODES.has(code)) {
          // Quota/auth/model: dừng batch ngay, segment còn lại không gọi provider.
          stopError = err
          stopError.errorCode = code
        } else if (cls.retryable === true && ttsAttempt < 1) {
          // Chỉ retry TRANSIENT retryable (timeout/network/unavailable), bounded 1 lần.
          await sleepMs(800 * (ttsAttempt + 1))
          continue
        }
        // Ghi nhận lỗi, tiếp tục segment tiếp theo để thu thập full diagnostics,
        // nhưng stage sẽ FAILED strict ở cuối nếu có bất kỳ lỗi nào.
        errorCount++
        errors.push({
          segmentId: seg.id,
          indexNum: seg.index_num,
          error: err.message,
          errorCode: code,
        })
        console.warn(`[dubTtsAlign] Segment ${seg.index_num} lỗi [${code}]: ${err.message}`)
        break
      }
    }

    setProgress(3 + Math.round(((i + 1) / segments.length) * 82))
  }
  })

  // Invariant: enableDubbing=true → COMPLETED chỉ khi 100% required TTS hợp lệ.
  // Không success giả partial (render BLOCK_RENDER sẽ chặn, nhưng stage phải fail trước).
  // Partial files được GIỮ (không xóa) để rerun chỉ synth phần thiếu.
  if (errorCount > 0) {
    const missing = errors.map((e) => e.indexNum)
    const err = new Error(
      `dub.ttsAlign incomplete: ${successCount}/${segments.length} audio thành công` +
      ` (${errorCount} lỗi: ${errors.slice(0, 5).map((e) => `#${e.indexNum}:${String(e.error || '').slice(0, 120)}`).join('; ')})` +
      (firstErrorCode ? ` [${firstErrorCode}]` : '') +
      ` — chạy lại từ dub.ttsAlign sau khi fix segment thiếu (chi tiết ở dub.ttsAlign job.result.missingSegments)`
    )
    err.completedSegments = successCount
    err.missingSegments = missing
    err.totalSegments = segments.length
    err.errorCode = firstErrorCode
    if (firstErrorCode === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED || stopError?.errorCode === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED) {
      err.code = ERROR_CODES.PROVIDER_QUOTA_EXCEEDED
    } else if (firstErrorCode === 'NO_PROVIDER_AVAILABLE' || stopError?.code === 'NO_PROVIDER_AVAILABLE') {
      err.code = 'NO_PROVIDER_AVAILABLE'
    } else if (firstErrorCode) {
      err.code = firstErrorCode
    }
    // BE-E02: persist partial diagnostics vào job.result TRƯỚC khi throw để
    // frontend render danh sách segment thiếu mà không parse string.
    // Best-effort, không throw (failJob chỉ giữ error_message 500 ký tự).
    try {
      const partial = JSON.stringify({
        ttsPartial: true,
        completedSegments: successCount,
        missingSegments: missing,
        totalSegments: segments.length,
        errorCode: firstErrorCode || null,
        errors,
      })
      if (job?.project_id) {
        await updateGenerationJobOwned(job.project_id, job.id, { result: partial }, runToken)
      }
    } catch (_) {}
    throw err
  }

  // Không cho chồng tiếng (docs/05 §B.5 invariant) — nhưng QUAN TRỌNG: neo mỗi
  // đoạn giọng vào đúng start_sec gốc (timeline video nguồn), KHÔNG dùng
  // sequenceSegments dịch startAt về sau khi gặp đoạn chồng lấp. Việc dịch này
  // gây lệch (chạy trễ) và cộng dồn theo thời gian trong hội thoại dày đặc.
  // Thay vào đó: startAt = start_sec gốc; effectiveDur bị chặp lại vừa đủ lấp
  // slot [start_sec, end_sec] (hoặc đến start_sec đoạn kế) để không chồng tiếng.
  const sequenced = placeSegments(
    fitted.map((f) => ({
      startSec: Number(segments.find(s => s.id === f.segmentId)?.start_sec) || 0,
      endSec: Number(segments.find(s => s.id === f.segmentId)?.end_sec) || 0,
      effectiveDurSec: f.effectiveDurSec,
    }))
  )

  for (let i = 0; i < fitted.length; i++) {
    fitted[i].startAtSec = sequenced[i]?.startAtSec
    fitted[i].endAtSec = sequenced[i]?.endAtSec
  }

  // Trả về kết quả partial success (transflow doc 15 §8.3)
  const primaryProvider = [...usedProviderIds.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
    || ttsCandidates[0]?.id || 'unknown'
  return {
    dubbedCount: fitted.length,
    skippedCount: (await countAll(project.id)) - fitted.length,
    errorCount,
    cacheHitCount,
    // Persisted with this job's success — the frozen generation revision that
    // dub.render (and output provenance) reuses on resume.
    transcriptVersionSnapshot: transcriptVersion,
    errors: errors.length > 0 ? errors : undefined,
    alignments: fitted.map((f) => ({
      segmentId: f.segmentId,
      audioId: f.audioId,
      startAtSec: f.startAtSec,
      endAtSec: f.endAtSec,
      action: f.action,
      tempo: f.tempo,
    })),
    voiceProvider: primaryProvider,
    // Stage COMPLETED nếu có ít nhất 1 segment thành công
    stageStatus: successCount > 0 ? 'completed' : 'failed',
  }
}

// Canonical TTS synthesis with filesystem resume + provider failover.
// Clip file is content-addressed by (provider/voice/text/speed): same input →
// same file → no provider call. Changed text/voice → new file → new call.
//
// BE-C01/C04 contract "shared computation vs project artifact":
// - provider_cache chỉ là computation cache; ownership artifact thuộc về file dưới
//   segDir của CHÍNH project (`clip_<hash>.mp3`) + `audios` + `transcript_segments`.
// - Filesystem resume (`fs.existsSync(clipPath)` + probe>0.05) là project-local nên
//   đúng ownership và được giữ nguyên. Không dùng filesystem path làm auth proof
//   cross-project; callProvider chặn cross-project cache/single-flight reuse.
// - `audio.cacheHit` đếm cả fs-hit (ở đây) lẫn DB-hit (callProvider trả cacheHit:true).
async function synthWithFailover(candidates, text, segDir, _segKey, job, projectId, speed = 1, userId = null, signal = null) {
  const clean = String(text || '').trim()
  if (!clean) throw new Error('TTS text rỗng')
  if (signal?.aborted) throw new Error('Cancelled')

  // Ensure failover allows at least 1 attempt for keyless/free providers (edge_tts, google_tts, mock)
  // rather than cutting the chain with maxAttempts=4
  const keylessIdx = candidates.findIndex((c) => ['edge_tts', 'google_tts', 'mock', 'voicestudio', 'vieneu'].includes(c.id) || KEYLESS.has(c.id))
  const maxAttempts = keylessIdx >= 0
    ? Math.max(candidates.length, keylessIdx + 1)
    : Math.max(4, candidates.length)

  const out = await withProviderFailover(
    { capability: 'TTS', candidates, maxAttempts },
    async (cand) => {
      if (signal?.aborted) throw new Error('Cancelled')
      const voice = cand.provider.voice || cand.provider.model || cand.id
      const model = cand.provider.model || cand.id
      const canonical = buildTtsCacheInput({ provider: cand.id, voice, model, text: clean, speed })
      const clip = ttsClipKey(canonical)
      const clipPath = path.join(segDir, `clip_${clip.slice(0, 16)}.mp3`)
      // Filesystem resume: valid clip already on disk → reuse without provider call.
      try {
        if (fs.existsSync(clipPath)) {
          const d = (await probe(clipPath)).durationSec
          if (d > 0.05) {
            return { audioPath: clipPath, durationSec: d, provider: cand.id, providerId: cand.id, model, cacheHit: true }
          }
        }
      } catch (_) {}
      const res = await callProvider({
        provider: cand.id,
        type: 'tts',
        model,
        input: canonical,
        fn: () => cand.provider.synthesize({ text: clean, outPath: clipPath, speed, signal }),
        userId,
        apiKeyId: cand.apiKeyId,
        projectId,
        jobId: job.id,
        signal,
      })
      const dur = res?.durationSec || (await probe(res?.audioPath || clipPath)).durationSec
      return { audioPath: res?.audioPath || clipPath, durationSec: dur, provider: cand.id, providerId: cand.id, model, cacheHit: false }
    }
  )
  return out.result
}

export async function shortenTranslation(llm, sourceText, translation, ratio, job, projectId, targetLanguage = 'vi', _attempt = 0, userId = null, signal = null) {
  // Best-effort cosmetic call: fail fast (no retry storm) when the LLM is
  // exhausted — the stage keeps the original translation and fits via tempo.
  try {
    const targetWords = Math.max(2, Math.round((String(translation || '').trim().split(/\s+/).length) * (ratio || 0.7)))
    const prompt =
      `Rút gọn câu lồng tiếng sau còn khoảng ${targetWords} từ nhưng BẮT BUỘC GIỮ NGUYÊN Ý CHÍNH, tên riêng, con số, phủ định, nghi vấn. Tự nhiên như lồng tiếng:\n"${translation}"\n` +
      `Chỉ trả về DUY NHẤT 1 câu rút gọn không giải thích, không tiêu đề, không để trong ngoặc hay dấu nháy.`

    const res = await callProvider({
      provider: llm.id,
      type: 'llm',
      model: llm.provider.model || llm.id,
      input: {
        prompt,
        temperature: 0.2,
        maxOutputTokens: 150,
        maxRetries: 0,
      },
      fn: () => llm.provider.complete({
        prompt,
        temperature: 0.2,
        maxOutputTokens: 150,
        maxRetries: 0,
        signal,
      }),
      userId,
      apiKeyId: llm.apiKeyId,
      projectId,
      jobId: job?.id,
      signal,
    })

    let text = String(res?.text || '').trim()
    text = text.replace(/[*_`]/g, '')
    const lines = text.split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.endsWith(':') && !l.startsWith('#'))
    const candidateLine = lines[0] || ''
    const cleaned = candidateLine
      .replace(/^[\d+.)\-*•\s]+/, '')
      .replace(/^["'“”(\s]+|["'“”)\s]+$/g, '')
      .trim()

    // BẮT BUỘC: Bản dịch rút gọn phải vượt qua semantic gate (số/phủ định/thực thể/ngôn ngữ).
    // Nếu fail gate (ví dụ LLM trả lời giải thích, bịa số, mất phủ định) -> coi như thất bại và giữ bản dịch gốc.
    if (cleaned && validateTranslation(sourceText, cleaned, targetLanguage).ok) {
      return cleaned
    }
    return null
  } catch (_) {
    return null
  }
}

async function countAll(projectId) {
  const row = await queryOne(`SELECT COUNT(*) as c FROM transcript_segments WHERE project_id = ?`, [projectId])
  return row?.c || 0
}

export default dubTtsAlign
