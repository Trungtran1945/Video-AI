import path from 'path'
import fs from 'node:fs'
import { v4 as uuidv4 } from 'uuid'
import { query, queryOne } from '../../db/query.js'
import { replaceTranscript } from '../../services/transcriptMutationService.js'
import { extractAudio, sliceAudio, probe, compressAudioForUpload } from '../../media/mediaService.js'
import { listProvidersForCapability } from '../../providers/registry.js'
import { callProvider } from '../../lib/callProvider.js'
import { classifyProviderError } from '../../lib/providerErrors.js'
import { runWithProviderScope } from '../../lib/providerScope.js'
import { withProviderFailover } from '../../lib/providerFailover.js'
import { projectDir, tmpDirOf, ensureDir, stageSourceMedia, round2 } from '../context.js'
import {
  STT_CHUNK_SEC,
  STT_OVERLAP_SEC,
  getSttConcurrency,
  normalizeSttLanguage,
  resolveSttSourceLanguage,
  buildSttChunks,
  filterHallucinatedSegments,
  dedupeOverlapSegments,
  validateSttTiming,
  hashFileContent,
} from '../sttUtils.js'
import { buildAsrCacheInput } from '../../lib/asrCacheKey.js'
import { mapWithConcurrency } from '../../lib/asyncPool.js'
import { buildSttChunksFromSpeech, filterSegmentsBySpeech, snapSegmentsToSpeech } from '../speechRegions.js'
import { cleanupSttSegments } from '../transcriptCleanup.js'
import { getWhisperEffectiveConfig } from '../../providers/asr/openaiWhisper.js'

// dub.stt (docs/05 §B.2): ASR trên audio đã normalize LUFS → transcript_segments.
// Speaker diarization: cột speaker để NULL ở v1 (Whisper API không trả speaker).
export async function dubStt(ctx) {
  const { project, job, setProgress, results, signal, runToken } = ctx
  const ingest = results['dub.ingest'] || {}
  const src = await stageSourceMedia(project, ctx)
  const tmp = ensureDir(tmpDirOf(project.id))
  setProgress(2)

  // Check abort signal
  if (signal?.aborted) throw new Error('Cancelled')

  const current = await queryOne('SELECT transcript_version FROM projects WHERE id = ?', [project.id])
  const transcriptVersion = Number(current?.transcript_version ?? project.transcript_version ?? 0)

  // Skip STT đối xứng SUMMARY: chỉ skip khi COUNT>0 && transcript_version DB khớp
  // output.transcript_version (không stale) && !forceTranscript.
  const existing = await query(
    'SELECT COUNT(*) as cnt FROM transcript_segments WHERE project_id = ?',
    [project.id]
  )
  if (existing[0]?.cnt > 0 && !ctx.forceTranscript) {
    const latestOut = await queryOne(
      'SELECT transcript_version FROM outputs WHERE project_id = ? ORDER BY created_date DESC LIMIT 1',
      [project.id]
    ).catch(() => null)
    if (latestOut && Number(latestOut.transcript_version) !== transcriptVersion) {
      // Stale — transcribe lại, không skip.
    } else {
      return { segmentCount: existing[0].cnt, skipped: true, reason: 'cached' }
    }
  }

  // Ưu tiên audio đã chuẩn hoá ở stage ingest; thiếu → tách lại từ nguồn
  let fullWav
  if (ingest.normalizedAudioKey) {
    const abs = path.join(projectDir(project.id), 'source_norm.wav')
    fullWav = fs.existsSync(abs) ? abs : null
  }
  // Explicit source language wins (languageHint); otherwise auto-detect once
  // and lock it for all chunks (per-chunk auto-detect flips on music/silence).
  const languageHint = normalizeSttLanguage(ingest.language ?? resolveSttSourceLanguage(project))
  if (!fullWav) {
    await probe(src)
    fullWav = path.join(tmp, `dub_raw_${project.id}.wav`)
    await extractAudio(src, fullWav)
    setProgress(6)
  }

  const durationSec = ingest.durationSec || (await probe(fullWav)).durationSec || (await probe(src)).durationSec

  // Vùng tiếng nói do dub.ingest phát hiện (nếu có): cắt chunk tại khoảng lặng
  // thay vì biên 300s cố định, và dùng lại để lọc segment bịa trên nhạc/im lặng.
  let speechRegions = []
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(projectDir(project.id), 'speech_regions.json'), 'utf8'))
    speechRegions = Array.isArray(raw?.regions) ? raw.regions : []
  } catch (_) {}

  let plan = speechRegions.length
    ? buildSttChunksFromSpeech(speechRegions, { chunkSec: STT_CHUNK_SEC, overlapSec: STT_OVERLAP_SEC })
    : []
  if (!plan.length) plan = buildSttChunks(durationSec, { chunkSec: STT_CHUNK_SEC, overlapSec: STT_OVERLAP_SEC })
  const chunks = []
  if (plan.length <= 1) {
    chunks.push({ file: fullWav, offsetSec: 0 })
  } else {
    for (let i = 0; i < plan.length; i++) {
      const f = path.join(tmp, `dub_chunk_${i}.wav`)
      await sliceAudio(fullWav, f, plan[i].start, plan[i].dur)
      chunks.push({ file: f, offsetSec: plan[i].start })
      setProgress(5 + Math.round(((i + 1) / plan.length) * 10))
    }
  }

  const asrCandidates = await listProvidersForCapability(project.user_id, 'asr')
  if (!asrCandidates.length) {
    const e = new Error('Chưa cấu hình API key cho ASR/STT — thêm key tại trang API Keys hoặc đặt WHISPER_API_KEY/GROQ_API_KEY/OPENAI_API_KEY')
    e.code = 'PROV_001'
    throw e
  }
  let language = languageHint || null
  let lockedLanguage = languageHint || null
  // Confidence vote: không chốt từ chunk đầu (dễ dính silence/nhạc) — mỗi chunk
  // detected bỏ phiếu theo số segment, lockedLanguage = argmax hiện tại.
  // Explicit languageHint không bao giờ bị override.
  const langVotes = new Map()
  const voteLanguage = (detected, weight) => {
    if (languageHint || !detected || !(weight > 0)) return
    langVotes.set(detected, (langVotes.get(detected) || 0) + weight)
    let best = null
    let bestVotes = 0
    for (const [lang, votes] of langVotes) {
      if (votes > bestVotes) { best = lang; bestVotes = votes }
    }
    if (best) lockedLanguage = best
  }
  const rawSegments = []
  const chunkResults = new Array(chunks.length)
  let completedChunks = 0
  const sttConcurrency = getSttConcurrency()

  const transcribeChunk = async (i) => {
    const effectiveLang = lockedLanguage || undefined
    // Upload bản MP3 nén thay vì WAV gốc (tránh vượt giới hạn dung lượng của Groq)
    const uploadFile = path.join(tmp, `dub_up_${i}.mp3`)
    await compressAudioForUpload(chunks[i].file, uploadFile)
    const audioContentHash = await hashFileContent(uploadFile)
    const effective = getWhisperEffectiveConfig()
    const canonicalInput = buildAsrCacheInput({
      audioContentHash,
      sourceLanguage: effectiveLang,
      effectiveModel: effective.model,
      temperature: effective.temperature,
      initialPrompt: effective.initialPrompt,
      responseFormat: effective.responseFormat,
      endpoint: effective.endpoint,
    })
    let res
    try {
      const out = await withProviderFailover(
        // P1: ASR thường chỉ có 1 candidate hiệu lực (Groq) — cho retry transient
        // cùng candidate tối đa 2 lần trước khi kết luận NO_PROVIDER.
        { capability: 'STT', candidates: asrCandidates, maxAttempts: Math.min(4, asrCandidates.length), transientSameCandidateRetries: 2 },
        (cand) => callProvider({
          provider: cand.id,
          type: 'asr',
          model: effective.model,
          input: { ...canonicalInput, provider: cand.id },
          fn: () => cand.provider.transcribe(uploadFile, { language: effectiveLang, effectiveConfig: effective }),
          userId: project.user_id,
          apiKeyId: cand.apiKeyId,
          projectId: project.id,
          jobId: job.id,
        })
      )
      res = out.result
    } catch (err) {
      try { fs.unlinkSync(uploadFile) } catch (_) {}
      // Quota/no-provider: never split/retry blindly — surface completed info.
      const cls = classifyProviderError(err)
      err.completedChunks = completedChunks
      err.totalChunks = chunks.length
      err.errorCode = err.code === 'NO_PROVIDER_AVAILABLE' ? (err.errorCode || cls.code) : cls.code
      throw err
    }
    try { fs.unlinkSync(uploadFile) } catch (_) {}
    // Chunk sanity (TransFlow compressed-timeline guard): malformed chunk
    // gets one plain retry via failover, never a blind full-file re-STT.
    const chunkDur = plan.length > 1 ? (plan[i]?.dur || STT_CHUNK_SEC) : durationSec
    const sanity = validateSttTiming(res.segments || [], chunkDur)
    if (!sanity.ok && sanity.reason === 'compressed_timeline' && (res.segments || []).length) {
      console.warn(`[dubStt] chunk ${i} malformed (${sanity.reason} maxEnd=${sanity.maxEndMs}ms) — giữ transcript nhưng đánh dấu recovery`)
    }
    const detected = normalizeSttLanguage(res.language)
    const kept = filterHallucinatedSegments(res.segments || [])
    const segments = kept.map((s) => ({
      start: round2(s.start + chunks[i].offsetSec),
      end: round2(s.end + chunks[i].offsetSec),
      text: String(s.text || '').trim(),
      speaker: s.speaker ?? null,
      language: detected || res.language || lockedLanguage || languageHint || null,
    }))
    completedChunks += 1
    setProgress(15 + Math.round((completedChunks / chunks.length) * 82))
    return { segments, detected, segmentCount: (res.segments || []).length }
  }

  await runWithProviderScope(`dub.stt:${project.id}`, async () => {
    // Chunk đầu chạy riêng để chốt ngôn ngữ (khi user không chỉ định); các chunk
    // còn lại chạy song song có giới hạn để giảm thời gian trên video dài mà
    // không đè rate limit provider.
    let startIndex = 0
    if (!languageHint && chunks.length > 1) {
      chunkResults[0] = await transcribeChunk(0)
      startIndex = 1
      voteLanguage(chunkResults[0].detected, chunkResults[0].segmentCount)
      if (!language || language === 'unknown') language = chunkResults[0].detected || language
    }
    const pending = Array.from({ length: chunks.length - startIndex }, (_, k) => k + startIndex)
    await mapWithConcurrency(pending, sttConcurrency, async (i) => {
      const result = await transcribeChunk(i)
      chunkResults[i] = result
      // Vote theo segment-count (bỏ qua chunk silence/rỗng); explicit hint giữ nguyên.
      voteLanguage(result.detected, result.segmentCount)
      if (!language || language === 'unknown') language = result.detected || language
    })
  })

  for (const result of chunkResults) {
    if (result) rawSegments.push(...result.segments)
  }

  // Stitch overlap window: chunk overlap is STT_OVERLAP_SEC (15s), so allow
  // negative gaps down to -15s; forward discontinuity stays tight (1.0s).
  const stitched = dedupeOverlapSegments(rawSegments, { windowSec: 1.0, overlapSec: STT_OVERLAP_SEC })
  // Cross-check với VAD: bỏ segment nằm hoàn toàn ngoài vùng có tiếng nói
  // (hallucination trên nhạc/im lặng) và kẹp biên tràn vào khoảng lặng.
  const speechFiltered = filterSegmentsBySpeech(stitched, speechRegions, { durationSec })
  const snapped = snapSegmentsToSpeech(speechFiltered, speechRegions)
  // Gộp/tách cấu trúc: câu quá dài → nhiều cue ngắn tại ranh giới câu; mảnh vụn
  // quá ngắn → gộp; không đổi từ ngữ (chỉ timing + gộp chuỗi).
  const cleaned = cleanupSttSegments(snapped, { maxDurSec: 12, minDurSec: 0.8 })
  const segments = cleaned.map((s) => ({
    id: uuidv4(),
    project_id: project.id,
    index_num: 0, // reassigned below to keep ordering deterministic
    start_sec: s.start,
    end_sec: s.end,
    text: s.text,
    speaker: s.speaker ?? null,
    language: s.language,
    source: 'asr',
  }))
  segments.forEach((s, idx) => { s.index_num = idx })

  await replaceTranscript(project.id, segments, {
    expectedRevision: transcriptVersion,
    runToken,
  })

  // Dọn chunk trung gian (giữ lại normalized wav cho TTS mixing nếu cần)
  for (const c of chunks) {
    if (c.file !== fullWav) {
      try { fs.unlinkSync(c.file) } catch (_) {}
    }
  }

  return {
    segmentCount: segments.length,
    language: language || null,
    speakerDiarized: segments.some((s) => s.speaker),
  }
}

export default dubStt
