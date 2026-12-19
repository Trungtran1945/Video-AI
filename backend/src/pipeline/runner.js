import fs from 'node:fs'
import path from 'path'
import { v4 as uuidv4 } from 'uuid'
import { query, queryOne, run } from '../db/query.js'
import { config } from '../config.js'
import { isPathInside } from '../lib/safePath.js'
import { logProviderCall } from '../providers/tracked.js'
import {
  projectDir,
  resolveStorageKey,
  parseJsonSafe,
  getUserSettings,
  createJobStagingContext,
} from './context.js'
import eventBus from './eventBus.js'
import { safeAddNotify } from '../queue/notifyQueue.js'
import { classifyProviderError, ERROR_KINDS, ERROR_CODES, cooldownMsForCode } from '../lib/providerErrors.js'
import { classifyAggregateFailover, aggregateRetryAfterMs } from '../lib/providerFailover.js'
import { renderTimeoutMs } from '../lib/renderBudget.js'
import { firstRunnableStage } from './context.js'
import { clearTranscript, clearTtsLinks } from '../services/transcriptMutationService.js'
import { listProvidersForCapability } from '../providers/registry.js'
import { precheckStage } from '../services/quotaGuardService.js'
import {
  acquireProjectRun,
  markProjectRunning,
  updateProjectOwned,
  updateGenerationJobOwned,
  insertProjectOwned,
  runProjectOwned,
  touchProjectLease,
  isProjectRunOwned,
  assertRunOwner,
} from '../services/projectAdmission.js'

function isRateLimitError(err) {
  if (err?.name === 'RateLimitExhaustedError') return true
  if (err?.code === 'NO_PROVIDER_AVAILABLE') return false
  try {
    return classifyProviderError(err).code === ERROR_CODES.PROVIDER_RATE_LIMITED
  } catch (_) {
    const msg = (err?.message || '').toLowerCase()
    if (/quota|insufficient_quota|quota exceeded|billing quota|free tier/.test(msg)) return false
    return msg.includes('429') || msg.includes('rate limit') || msg.includes('retry-after')
  }
}

function isQuotaError(err) {
  if (err?.code === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED) return true
  if (err?.errorCode === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED) return true
  if (err?.code === 'NO_PROVIDER_AVAILABLE' && err?.errorCode === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED) return true
  try {
    return classifyProviderError(err).code === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED
  } catch (_) {
    return false
  }
}

function errorCodeOf(err) {
  if (err?.errorCode) return err.errorCode
  if (err?.code === 'NO_PROVIDER_AVAILABLE' && err?.errorCode) return err.errorCode
  if (err?.code) return err.code
  try {
    return classifyProviderError(err).code || null
  } catch (_) {
    return null
  }
}

// Exported for quota tests. Prefers structured Retry-After (err.retryAfter /
// headers) over message parsing; message fallback kept for provider clients
// that only embed it in text (geminiClient "retry in Xs" handled upstream).
export function parseRetryAfter(err) {
  const headerSec = Number(err?.retryAfter ?? err?.headers?.['retry-after'])
  if (Number.isFinite(headerSec) && headerSec > 0) return Math.floor(headerSec)
  const msg = err?.message || ''
  const match = msg.match(/retry[_-]?after[:\s]*(\d+)/i)
  if (match) return parseInt(match[1], 10)
  return null
}

// Lỗi validation (TRANSLATE_NEEDS_REVIEW / BLOCK_RENDER) là lỗi dữ liệu, KHÔNG
// phải transient — fail fast 1 lần, không retry/backoff/park-queued. User sửa
// tay (PATCH .../segments/:id/translation, xem job.result.unresolvedDetails)
// rồi Regenerate/Retry (tự resume từ stage lỗi earliest qua firstRunnableStage).
export function isValidationError(err) {
  const msg = String(err?.message || '')
  return msg.startsWith('TRANSLATE_NEEDS_REVIEW:') || msg.startsWith('BLOCK_RENDER:')
}

// Render-time validation gate. Keeps the machine-readable BLOCK_RENDER prefix,
// includes each error CODE so the FE friendly-error branches actually match,
// and drops the stale "unresolvedDetails" hint (that payload belongs to the
// dub.translate quarantine, not to a BLOCK_RENDER raised at render).
export function buildBlockRenderErrorMessage(validation) {
  const errors = Array.isArray(validation?.errors) ? validation.errors : []
  const hasDupSubtitle = errors.some((e) => e.code === 'DUPLICATE_SUBTITLE')
  const dupHint = hasDupSubtitle
    ? ' (đã tự gộp các câu STT lặp nguyên văn; các câu còn lại khác nhau dấu câu/chữ — kiểm tra transcript, sửa timing/text rồi Chạy lại)'
    : ''
  return `BLOCK_RENDER: ${errors.map((e) => `[${e.code}] ${e.message}`).join('; ')}${dupHint}` +
    ` — sửa segment lỗi rồi Chạy lại (tự resume từ stage chưa hoàn tất; sửa bản dịch trong tab Transcript hoặc PATCH /projects/:id/segments/:segmentId/translation)`
}

export async function getNextRetryAt(provider) {
  await queryOne(
    `SELECT requests_per_minute FROM provider_rate_limits WHERE provider = ? AND tier = 'free' LIMIT 1`,
    [provider]
  )
  // Next RPM reset = now + 60s (conservative)
  return new Date(Date.now() + 60 * 1000).toISOString()
}

import summaryTranscribe from './stages/summaryTranscribe.js'
import summarySceneDetect from './stages/summarySceneDetect.js'
import summaryAnalyze from './stages/summaryAnalyze.js'
import summaryScript from './stages/summaryScript.js'
import summaryAlign from './stages/summaryAlign.js'
import summaryTts from './stages/summaryTts.js'
import summarySubtitle from './stages/summarySubtitle.js'
import summaryRender from './stages/summaryRender.js'

import dubIngest from './stages/dubIngest.js'
import dubStt from './stages/dubStt.js'

import dubMerge from './stages/dubMerge.js'
import { validateForRender, dedupeTranscriptSegments, sanitizeTranscriptOverlaps } from './stages/dubMerge.js'
import dubTranslate from './stages/dubTranslate.js'
import dubTtsAlign from './stages/dubTtsAlign.js'
import dubRender from './stages/dubRender.js'

import scriptIngest from './stages/scriptIngest.js'
import scriptAnalyze from './stages/scriptAnalyze.js'
import scriptTts from './stages/scriptTts.js'
import scriptImage from './stages/scriptImage.js'
import scriptAlign from './stages/scriptAlign.js'
import scriptSubtitle from './stages/scriptSubtitle.js'
import scriptRender from './stages/scriptRender.js'

import composerIngest from './stages/composerIngest.js'
import composerPrepare from './stages/composerPrepare.js'
import composerRender from './stages/composerRender.js'
import composerFetch from './stages/composerFetch.js'
import composerTts from './stages/composerTts.js'

function isDubProject(project) {
  return String(project?.mode || '').toUpperCase().replace('-', '_') === 'TRANSLATE_DUB'
}

function isScriptProject(project) {
  return String(project?.mode || '').toUpperCase().replace('-', '_') === 'SCRIPT_TO_VIDEO'
}

// Stages that (re)produce the transcript. The generation snapshot follows their
// output, but only BEFORE the consumption side (dub.ttsAlign/dub.render) runs.
const DUB_TRANSCRIPT_PRODUCERS = new Set(['dub.ingest', 'dub.stt', 'dub.merge', 'dub.translate'])

async function readCurrentTranscriptVersion(projectId) {
  const row = await queryOne('SELECT transcript_version FROM projects WHERE id = ?', [projectId])
  const value = Number(row?.transcript_version ?? 0)
  return Number.isInteger(value) && value >= 0 ? value : 0
}

// Snapshot persisted by dub.ttsAlign in its job result when it succeeded.
// Generation identity (§4.11): generation_jobs has UNIQUE(project_id, type)
// (idx_generation_jobs_project_type in db/schema.js), i.e. exactly ONE current
// job per project+stage — so this (project, type) lookup IS the identity of the
// current generation's ttsAlign job. There is no run history table, hence no
// extra generation/run column is needed today.
//
// state:
//   'frozen'  → current generation recorded a usable transcriptVersionSnapshot
//   'legacy'  → successful job from before provenance tracking (no snapshot
//               key at all) — the ONLY case allowed to fall back
//   'corrupt' → snapshot key present but unusable — never substitute silently
//   'absent'  → no successful ttsAlign (job missing or not success)
export async function readFrozenTtsSnapshot(projectId) {
  const job = await queryOne(
    `SELECT status, result FROM generation_jobs WHERE project_id = ? AND type = 'dub.ttsAlign'`,
    [projectId]
  )
  if (!job || job.status !== 'success') return { state: 'absent', snapshot: null }
  const parsed = parseJsonSafe(job.result)
  if (!parsed || parsed.transcriptVersionSnapshot === null || parsed.transcriptVersionSnapshot === undefined) {
    return { state: 'legacy', snapshot: null }
  }
  const snapshot = Number(parsed.transcriptVersionSnapshot)
  if (!Number.isInteger(snapshot) || snapshot < 0) return { state: 'corrupt', snapshot: null }
  return { state: 'frozen', snapshot }
}

// Helper to determine the active generation snapshot and provenance state.
// Handles 4 states (frozen, legacy, corrupt, absent) and properly respects when
// ttsAlign is not in stage list (ttsIndex < 0).
export async function getActiveGenerationProvenance(projectId, effectiveFrom, project, currentVersion = null) {
  const stageOrder = stagesForProject(project)
  const ttsIndex = stageOrder.indexOf('dub.ttsAlign')
  const fromIndex = effectiveFrom ? Math.max(0, stageOrder.indexOf(effectiveFrom)) : 0
  const current = currentVersion !== null ? currentVersion : await readCurrentTranscriptVersion(projectId)

  // When ttsAlign is not active for this project (e.g. enableDubbing is false or audioMode is ORIGINAL_ONLY)
  if (ttsIndex < 0) {
    return {
      state: 'absent',
      snapshot: current,
      isTtsActive: false,
      ttsWillRun: false,
      provenanceRelaxed: false,
      provenanceRelaxedReason: null,
    }
  }

  // When starting from or before ttsAlign, ttsAlign will run in this generation
  if (fromIndex <= ttsIndex) {
    return {
      state: 'absent',
      snapshot: current,
      isTtsActive: true,
      ttsWillRun: true,
      provenanceRelaxed: false,
      provenanceRelaxedReason: null,
    }
  }

  // When resuming downstream after ttsAlign
  const frozen = await readFrozenTtsSnapshot(projectId)
  if (frozen.state === 'frozen') {
    return {
      state: 'frozen',
      snapshot: frozen.snapshot,
      isTtsActive: true,
      ttsWillRun: false,
      provenanceRelaxed: false,
      provenanceRelaxedReason: null,
    }
  }
  if (frozen.state === 'corrupt') {
    return {
      state: 'corrupt',
      snapshot: current,
      isTtsActive: true,
      ttsWillRun: false,
      provenanceRelaxed: false,
      provenanceRelaxedReason: null,
    }
  }
  const provenanceRelaxedReason = frozen.state === 'legacy'
    ? `LEGACY_GENERATION: dub.ttsAlign result predates transcriptVersionSnapshot tracking; fell back to current transcript revision ${current}`
    : `NO_FROZEN_SNAPSHOT: dub.ttsAlign has no frozen transcriptVersionSnapshot (state=${frozen.state}); fell back to current transcript revision ${current}`
  return {
    state: frozen.state,
    snapshot: current,
    isTtsActive: true,
    ttsWillRun: false,
    provenanceRelaxed: true,
    provenanceRelaxedReason,
  }
}

// Resolve the transcript revision + provenance metadata for this generation.
// - When dub.ttsAlign re-runs in this generation → capture the current revision
//   at the generation boundary (producers below may still refresh it).
// - When only dub.render re-runs (resume after a successful ttsAlign) → reuse
//   the snapshot ttsAlign actually synthesized audio from, so audio and output
//   provenance can never reference two different revisions.
// The frozen snapshot is mandatory for a current generation: a missing-but-
// declared snapshot is provenance corruption and fails the run instead of
// silently relabeling the output. When resuming downstream without a frozen
// snapshot ('absent' or 'legacy'), provenance falls back to current and
// records provenanceRelaxed=true + reason.
export async function resolveGenerationProvenance(projectId, effectiveFrom, project) {
  const current = await readCurrentTranscriptVersion(projectId)
  const prov = await getActiveGenerationProvenance(projectId, effectiveFrom, project, current)
  if (prov.state === 'frozen') return prov
  if (prov.state === 'corrupt') {
    throw new Error(
      `[GenerationProvenance] project=${projectId}: dub.ttsAlign persisted an unusable transcriptVersionSnapshot — ` +
      'the current generation has no usable transcript provenance. Re-run the generation from dub.ttsAlign to freeze a new snapshot.'
    )
  }
  if (prov.provenanceRelaxed) {
    console.warn(
      `[GenerationProvenance] project=${projectId}: provenanceRelaxed=true state=${prov.state} ` +
      `snapshot=${prov.snapshot} reason="${prov.provenanceRelaxedReason}"`
    )
  }
  return prov
}

// Exported for provenance tests.
export async function resolveGenerationSnapshot(projectId, effectiveFrom, project) {
  const prov = await resolveGenerationProvenance(projectId, effectiveFrom, project)
  return prov.snapshot
}

async function startDubSequential(project, _setProgress, results, signal, runToken = null, forceTranscript = false, generation = { transcriptVersionSnapshot: null }) {
  const projectId = project.id
  const firstStage = 'dub.stt'

  await ensureStageJob(projectId, firstStage, runToken)
  await ensureStageJob(projectId, 'dub.merge', runToken)

  const firstJob = await loadJob(projectId, firstStage)
  const firstOk = await executeStage(
    project, firstJob, {},
    (pct) => {
      const p = Math.max(0, Math.min(99, Math.round(pct)))
      updateGenerationJobOwned(projectId, firstJob.id, { progress: p }, runToken).catch(() => {})
      eventBus.publish(projectId, { stage: firstStage, status: 'running', percent: p })
    },
    results,
    false,
    signal,
    runToken,
    forceTranscript,
    generation
  )

  if (firstOk === 'waiting') return { status: 'waiting', stage: firstStage }
  if (!firstOk) return false

  const mergeJob = await loadJob(projectId, 'dub.merge')
  const mergeOk = await executeStage(
    project, mergeJob, {},
    (pct) => {
      const p = Math.max(0, Math.min(99, Math.round(pct)))
      updateGenerationJobOwned(projectId, mergeJob.id, { progress: p }, runToken).catch(() => {})
      eventBus.publish(projectId, { stage: 'dub.merge', status: 'running', percent: p })
    },
    results,
    false,
    signal,
    runToken,
    forceTranscript,
    generation
  )
  if (mergeOk === 'waiting') return { status: 'waiting', stage: 'dub.merge' }
  return mergeOk
}

// Stage lists mirror docs/01 §3 + docs/05 §B.
export const STAGES = {
  SUMMARY: [
    'summary.transcribe',
    'summary.sceneDetect',
    'summary.analyze',
    'summary.script',
    'summary.align',
    'summary.tts',
    'summary.subtitle',
    'summary.render',
  ],
  TRANSLATE_DUB: [
    'dub.ingest',
    'dub.stt',
    'dub.merge',
    'dub.translate',
    'dub.ttsAlign',
    'dub.render',
  ],
  SCRIPT_TO_VIDEO: [
    'script.ingest',
    'script.analyze',
    'script.tts',
    'script.image',
    'script.align',
    'script.subtitle',
    'script.render',
  ],
  MEDIA_COMPOSER: [
    'composer.ingest',
    'composer.prepare',
    'composer.render',
  ],
}

export function stagesForProject(projectOrMode) {
  const project = typeof projectOrMode === 'string' ? { mode: projectOrMode, params: '{}' } : (projectOrMode || {})
  const mode = String(project.mode || '').toUpperCase().replace('-', '_')
  if (mode === 'MEDIA_COMPOSER') {
    // Bản Threads tự động (params.threadsUrl): lấy bài + tạo giọng đọc trước khi dựng timeline thủ công.
    const cp = typeof project.params === 'string' ? parseJsonSafe(project.params, {}) : (project.params || {})
    if (cp.threadsUrl) return ['composer.fetch', 'composer.tts', ...STAGES.MEDIA_COMPOSER]
    return [...STAGES.MEDIA_COMPOSER]
  }
  if (mode !== 'TRANSLATE_DUB') return (STAGES[mode] || []).flat()

  const params = typeof project.params === 'string' ? parseJsonSafe(project.params, {}) : (project.params || {})
  const rawEnable = params.enableDubbing ?? params.enable_dubbing
  const enableDubbing = rawEnable !== undefined ? Boolean(rawEnable && rawEnable !== 'false') : true
  const audioMode = params.audioMode || params.audio_mode || (enableDubbing ? 'DUB_MIX' : 'ORIGINAL_ONLY')
  const shouldDub = Boolean(enableDubbing) && audioMode !== 'ORIGINAL_ONLY'

  const stages = [
    'dub.ingest',
    'dub.stt',
    'dub.merge',
    'dub.translate',
  ]
  if (shouldDub) {
    stages.push('dub.ttsAlign')
  }
  stages.push('dub.render')
  return stages
}

export function groupedStagesForProject(project) {
  const order = stagesForProject(project)
  if (String(project?.mode || '').toUpperCase().replace('-', '_') !== 'TRANSLATE_DUB') return order.map((stage) => [stage])
  const groups = [
    ['dub.ingest'],
    ['dub.stt', 'dub.merge'],
    ['dub.translate'],
  ]
  if (order.includes('dub.ttsAlign')) {
    groups.push(['dub.ttsAlign'])
  }
  groups.push(['dub.render'])
  return groups
}

export function flatStages(projectOrMode) {
  return stagesForProject(projectOrMode)
}

export function isComposerMode(mode) {
  const m = String(typeof mode === 'object' ? mode?.mode : mode || '').toUpperCase().replace('-', '_')
  return m === 'MEDIA_COMPOSER'
}

const STAGE_IMPL = {
  'summary.transcribe': summaryTranscribe,
  'summary.sceneDetect': summarySceneDetect,
  'summary.analyze': summaryAnalyze,
  'summary.script': summaryScript,
  'summary.align': summaryAlign,
  'summary.tts': summaryTts,
  'summary.subtitle': summarySubtitle,
  'summary.render': summaryRender,
  'dub.ingest': dubIngest,
  'dub.stt': dubStt,

  'dub.merge': dubMerge,
  'dub.translate': dubTranslate,
  'dub.ttsAlign': dubTtsAlign,
  'dub.render': dubRender,
  'script.ingest': scriptIngest,
  'script.analyze': scriptAnalyze,
  'script.tts': scriptTts,
  'script.image': scriptImage,
  'script.align': scriptAlign,
  'script.subtitle': scriptSubtitle,
  'script.render': scriptRender,
  'composer.ingest': composerIngest,
  'composer.prepare': composerPrepare,
  'composer.render': composerRender,
  'composer.fetch': composerFetch,
  'composer.tts': composerTts,
}

// Test seam: regression test thay stage impl bằng fake (không chạy provider/
// FFmpeg thật). Production không gọi; tests set/clear tường minh.
const stageImplOverrides = new Map()
export function setStageImplOverride(type, impl) { stageImplOverrides.set(type, impl) }
export function clearStageImplOverrides() { stageImplOverrides.clear() }

const STAGE_PROVIDER = {
  'summary.transcribe': 'asr',
  'summary.sceneDetect': 'ffmpeg',
  'summary.analyze': 'vision',
  'summary.script': 'llm',
  'summary.align': 'core',
  'summary.tts': 'core',
  'summary.subtitle': 'core',
  'summary.render': 'ffmpeg',
  'dub.ingest': 'ffmpeg',
  'dub.stt': 'asr',

  'dub.merge': 'core',
  'dub.translate': 'llm',
  'dub.ttsAlign': 'tts',
  'dub.render': 'ffmpeg',
  'script.ingest': 'core',
  'script.analyze': 'llm',
  'script.tts': 'tts',
  'script.image': 'core',
  'script.align': 'core',
  'script.subtitle': 'core',
  'script.render': 'ffmpeg',
  'composer.ingest': 'core',
  'composer.prepare': 'ffmpeg',
  'composer.render': 'ffmpeg',
  'composer.fetch': 'core',
  'composer.tts': 'tts',
}

const RESETS = {
  'summary.transcribe': ['transcript', 'transcriptSegments', 'scenes', 'segments', 'clips', 'audios', 'subtitles', 'outputs'],
  'summary.sceneDetect': ['scenes', 'segments', 'clips', 'audios', 'subtitles', 'outputs'],
  'summary.analyze': ['segments', 'clips', 'audios', 'subtitles', 'outputs'],
  'summary.script': ['segments', 'clips', 'audios', 'subtitles', 'outputs'],
  'summary.align': ['clips', 'audios', 'subtitles', 'outputs'],
  'summary.tts': ['subtitles', 'outputs'],
  'summary.subtitle': ['outputs'],
  'summary.render': ['outputs'],
  // TRANSLATE_DUB (docs/02: TranscriptSegment riêng cho từng mode)
  'dub.ingest': ['audios', 'subtitles', 'outputs'],
  'dub.stt': ['transcriptSegments', 'audios', 'subtitles', 'outputs'],

  'dub.merge': [], // dub.merge chỉ kiểm tra DB, không tạo artifacts
  'dub.translate': ['audios', 'subtitles', 'outputs'],
  'dub.ttsAlign': ['outputs'],
  'dub.render': ['outputs'],
  // SCRIPT_TO_VIDEO: ingest/analyze rebuild the whole script-derived graph.
  // tts/image self-reconcile per segment (no blanket delete).
  'script.ingest': ['segments', 'assets', 'clips', 'audios', 'subtitles', 'outputs'],
  'script.analyze': ['segments', 'assets', 'clips', 'audios', 'subtitles', 'outputs'],
  'script.tts': [],
  'script.image': [],
  'script.align': ['clips', 'subtitles', 'outputs'],
  'script.subtitle': ['subtitles', 'outputs'],
  'script.render': ['outputs'],
  'composer.ingest': ['outputs'],
  'composer.prepare': ['outputs'],
  'composer.render': ['outputs'],
  'composer.fetch': ['assets', 'clips', 'audios', 'outputs'],
  // Không xoá 'audios': nhạc nền/SFX mẫu cũng nằm trong bảng audios và bị xoá nhầm.
  // composerTts tự dọn riêng các audio kind='voiceover' cũ.
  'composer.tts': ['clips', 'outputs'],
}

// Stages whose impl calls an AI provider (registry capability names).
// QuotaGuard pre-check (docs/11 §4.1) only runs for these; ffmpeg/core skip.
const AI_CAPABILITIES = new Set(['asr', 'vision', 'llm', 'tts'])

// Heuristic request estimate for the quota pre-check: batch stages scale with
// segment count, single-call stages default to 10. Fail-open (returns 10).
async function estimateStageRequests(project, stageType) {
  try {
    if (isDubProject(project) && (stageType === 'dub.ttsAlign' || stageType === 'dub.translate')) {
      const row = await queryOne('SELECT COUNT(*) as c FROM transcript_segments WHERE project_id = ?', [project.id])
      const n = Number(row?.c || 0)
      if (n > 0) return n
    }
  } catch (_) {}
  return 10
}

async function runOwnedSql(projectId, runToken, sql, params = []) {
  const updated = await runProjectOwned(projectId, runToken, sql, params)
  if (runToken && !updated) {
    const error = new Error('RUN_ABORTED')
    error.code = 'RUN_ABORTED'
    throw error
  }
  return updated
}

async function clearArtifacts(projectId, kinds, runToken = null) {
  const dir = projectDir(projectId)
  for (const kind of kinds) {
    await assertRunOwner(projectId, runToken)
    if (kind === 'transcript') {
      try { fs.unlinkSync(path.join(dir, 'transcript.json')) } catch (_) {}
    } else if (kind === 'transcriptSegments') {
      await clearTranscript(projectId, null, { runToken })
    } else if (kind === 'scenes') {
      await runOwnedSql(projectId, runToken, `DELETE FROM scenes WHERE project_id = ?`, [projectId])
      await assertRunOwner(projectId, runToken)
      fs.rmSync(path.join(dir, 'thumbs'), { recursive: true, force: true })
    } else if (kind === 'segments') {
      await runOwnedSql(projectId, runToken, `DELETE FROM script_segments WHERE project_id = ?`, [projectId])
    } else if (kind === 'assets') {
      const rows = await query(`SELECT storage_key, meta FROM assets WHERE project_id = ?`, [projectId])
      for (const r of rows) {
        await assertRunOwner(projectId, runToken)
        const meta = parseJsonSafe(r.meta, {}) || {}
        for (const key of [r.storage_key, meta.previewKey]) {
          const abs = resolveStorageKey(key)
          if (abs && isPathInside(dir, abs)) {
            try { fs.unlinkSync(abs) } catch (_) {}
          }
        }
      }
      await runOwnedSql(projectId, runToken, `DELETE FROM assets WHERE project_id = ?`, [projectId])
    } else if (kind === 'clips') {
      await runOwnedSql(projectId, runToken, `DELETE FROM timeline_clips WHERE project_id = ?`, [projectId])
    } else if (kind === 'audios') {
      const rows = await query(`SELECT storage_key FROM audios WHERE project_id = ?`, [projectId])
      for (const r of rows) {
        await assertRunOwner(projectId, runToken)
        const abs = resolveStorageKey(r.storage_key)
        // Only files inside THIS project's directory are ours to delete —
        // canonical containment, so project 'abc' never touches sibling 'abc2'.
        if (abs && isPathInside(dir, abs)) {
          try { fs.unlinkSync(abs) } catch (_) {}
        }
      }
      await runOwnedSql(projectId, runToken, `DELETE FROM audios WHERE project_id = ?`, [projectId])
      await clearTtsLinks(projectId, null, { runToken })
      // Detach script segment audio links; the audio rows/files are gone, so a
      // retry must synthesize again instead of skipping on a dangling id.
      await runOwnedSql(
        projectId,
        runToken,
        `UPDATE script_segments SET voice_audio_id = NULL, tts_clip_key = NULL, duration_sec = NULL, status = 'pending' WHERE project_id = ?`,
        [projectId]
      )
    } else if (kind === 'subtitles') {
      await runOwnedSql(projectId, runToken, `DELETE FROM subtitles WHERE project_id = ?`, [projectId])
      await assertRunOwner(projectId, runToken)
      try { fs.unlinkSync(path.join(dir, 'subtitles.srt')) } catch (_) {}
      try { fs.unlinkSync(path.join(dir, 'subtitles.ass')) } catch (_) {}
    } else if (kind === 'outputs') {
      for (const tempName of ['masked.mp4', 'burned.mp4', 'final.mp4', 'final.mkv', 'final_watermarked.mp4', 'final_watermarked.mkv', 'dub_track.wav', 'thumb.jpg']) {
        try { fs.unlinkSync(path.join(dir, tempName)) } catch (_) {}
      }
      await runOwnedSql(
        projectId,
        runToken,
        `DELETE FROM youtube_uploads WHERE output_id IN (SELECT id FROM outputs WHERE project_id = ?)`,
        [projectId]
      )
      const outputsRoot = path.join(config.storageDir, 'outputs')
      const rows = await query(
        `SELECT storage_key FROM outputs WHERE project_id = ? AND storage_key IS NOT NULL`,
        [projectId]
      )
      for (const r of rows) {
        await assertRunOwner(projectId, runToken)
        const abs = resolveStorageKey(r.storage_key)
        // Output files live either in storage/outputs/ (deleted here) or in the
        // project directory (kept until the project itself is cleaned up).
        // A key pointing at another project's directory is never ours to delete.
        if (abs && !isPathInside(dir, abs) && isPathInside(outputsRoot, abs)) {
          try { fs.unlinkSync(abs) } catch (_) {}
        }
      }
      await runOwnedSql(projectId, runToken, `DELETE FROM outputs WHERE project_id = ?`, [projectId])
    }
  }
}

function checkInputs(project) {
  // MEDIA_COMPOSER has no source video — its inputs are timeline clips and uploaded media assets.
  if (isComposerMode(project.mode)) {
    return
  }
  // SCRIPT_TO_VIDEO has no source video — its input is the normalized script.
  if (isScriptProject(project)) {
    const scriptAbs = resolveStorageKey(project.script_key)
    if (!scriptAbs || !fs.existsSync(scriptAbs)) {
      throw new Error(`Tệp kịch bản không tồn tại trong kho lưu trữ: ${project.script_key || '(trống)'}. Hãy upload lại kịch bản rồi tạo project.`)
    }
    return
  }
  // Cả hai mode đều dùng 1 video nguồn duy nhất (docs/01 §3).
  const keys = [project.source_video_key]
  for (const k of keys.filter(Boolean)) {
    const abs = resolveStorageKey(k)
    const existsLocally = abs && fs.existsSync(abs)
    const hasRemoteSource = Boolean(
      project.source_secure_url ||
      project.source_cloudinary_public_id ||
      project.source_storage_provider === 'cloudinary' ||
      /^https?:\/\//i.test(k)
    )
    if (!existsLocally && !hasRemoteSource) {
      throw new Error(`Tệp nguồn không tồn tại trong kho lưu trữ: ${k}. Hãy upload lại tệp rồi Regenerate.`)
    }
  }
}

// P0: quyết định retry/fail cho NO_PROVIDER_AVAILABLE theo aggregate mà
// failover đã tính (BE-F02) thay vì fail-fast mù. ALL_TRANSIENT (429/timeout/
// mạng/503) tự khỏi theo thời gian → runner park tới mốc Retry-After;
// ALL_QUOTA/AUTH/PERMISSION/CONFIGURATION không tự khỏi → fail với nhãn đúng.
// delayMs: hint của provider (err.retryAfterMs / attempted) nếu có, ngược lại
// cooldown mặc định của mã lỗi đầu tiên.
export function noProviderFailurePlan(err) {
  const attempted = Array.isArray(err?.details?.attempted) ? err.details.attempted : []
  const aggregate = err?.aggregate || classifyAggregateFailover(attempted)
  const code = errorCodeOf(err) || attempted[0]?.code || ERROR_CODES.PROVIDER_QUOTA_EXCEEDED
  const retryable = err?.retryable === true || aggregate === 'ALL_TRANSIENT'
  let delayMs = null
  if (retryable) {
    const hinted = Number(err?.retryAfterMs)
    const fromAttempts = aggregateRetryAfterMs(attempted)
    delayMs = (Number.isFinite(hinted) && hinted > 0 ? hinted : fromAttempts) ?? cooldownMsForCode(code)
  }
  return { aggregate, code, retryable, delayMs, attempted }
}

function noProviderFailureMessage(err, plan) {
  const attempted = plan?.attempted || []
  const detail = attempted.length
    ? ` (đã thử ${attempted.length} provider: ${attempted.map((a) => `${a.provider}:${a.code}`).join(', ')})`
    : ''
  const root = String(err?.message || '').slice(0, 300)
  const code = plan?.code || ERROR_CODES.PROVIDER_QUOTA_EXCEEDED
  const aggregate = plan?.aggregate
  if (aggregate === 'ALL_TRANSIENT' || plan?.retryable) {
    return `[${code}] Các nhà cung cấp AI đang bận hoặc gặp lỗi tạm thời (giới hạn tần suất/timeout/mạng).${detail} Gốc: ${root}`
  }
  if (aggregate === 'ALL_QUOTA' || code === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED) {
    return `[${code}] AI provider đã hết quota. Hệ thống đã thử provider dự phòng nếu có. Vui lòng thử lại sau hoặc cấu hình provider khác.${detail} Gốc: ${root}`
  }
  if (aggregate === 'ALL_AUTH' || code === ERROR_CODES.PROVIDER_AUTH_FAILED) {
    return `[${code}] Xác thực API thất bại trên tất cả nhà cung cấp AI. Vui lòng kiểm tra API Key trong trang Cài đặt.${detail} Gốc: ${root}`
  }
  if (aggregate === 'ALL_PERMISSION' || code === ERROR_CODES.PROVIDER_PERMISSION_DENIED) {
    return `[${code}] Không có quyền truy cập mô hình AI trên các nhà cung cấp. Vui lòng kiểm tra quyền tài khoản API.${detail} Gốc: ${root}`
  }
  if (aggregate === 'ALL_CONFIGURATION' || code === ERROR_CODES.PROVIDER_MODEL_NOT_FOUND || code === ERROR_CODES.PROVIDER_INVALID_REQUEST) {
    return `[${code}] Cấu hình yêu cầu AI không hợp lệ hoặc mô hình không tồn tại trên các nhà cung cấp.${detail} Gốc: ${root}`
  }
  return `[${code}] Tất cả nhà cung cấp AI đều thất bại.${detail} Gốc: ${root}`
}

export function describeFailure(errOrMessage, stage) {
  const err = typeof errOrMessage === 'string' ? { message: errOrMessage } : (errOrMessage || {})
  const message = String(err?.message || errOrMessage || '')
  if (message.startsWith('TRANSLATE_NEEDS_REVIEW:') || message.startsWith('BLOCK_RENDER:')) {
    return { category: 'VALIDATION', retryable: false, provider: STAGE_PROVIDER[stage] || 'core', errorCode: null }
  }
  if (err?.code === 'NO_PROVIDER_AVAILABLE' || isQuotaError(err)) {
    const plan = noProviderFailurePlan(err)
    if (plan.retryable) {
      return { category: 'TRANSIENT', retryable: true, provider: STAGE_PROVIDER[stage] || 'core', errorCode: plan.code }
    }
    const category = plan.aggregate === 'ALL_AUTH' || plan.aggregate === 'ALL_PERMISSION'
      ? 'PERMANENT'
      : plan.aggregate === 'ALL_CONFIGURATION'
        ? 'CONFIGURATION'
        : 'QUOTA_EXCEEDED'
    return { category, retryable: false, provider: STAGE_PROVIDER[stage] || 'core', errorCode: plan.code }
  }
  if (isRateLimitError(err)) {
    return { category: 'RATE_LIMIT', retryable: true, provider: STAGE_PROVIDER[stage] || 'core', errorCode: ERROR_CODES.PROVIDER_RATE_LIMITED }
  }
  if (message === 'Cancelled') {
    return { category: 'CANCELLED', retryable: false, provider: STAGE_PROVIDER[stage] || 'core' }
  }
  try {
    const cls = classifyProviderError(err)
    return { category: cls.kind, retryable: cls.retryable === true, provider: STAGE_PROVIDER[stage] || 'core' }
  } catch (_) {
    return { category: 'UNKNOWN', retryable: false, provider: STAGE_PROVIDER[stage] || 'core', errorCode: null }
  }
}

// BE-E01: truncate ở giữa để giữ prefix mã máy-đọc được
// (TRANSLATE_NEEDS_REVIEW: / BLOCK_RENDER: / [PROVIDER_*] / PROV_001/002)
// ở đầu + đoạn action cuối (PATCH path + regenerate hint) ở đuôi.
// DB column giới hạn 500 ký tự nên cắt middle, không cắt đuôi.
export function truncateErrorMessage(message, maxLen = 500) {
  const s = String(message ?? '')
  if (s.length <= maxLen) return s
  const marker = '\n…[truncated]…\n'
  const keepTail = 130
  const keepHead = Math.max(0, maxLen - marker.length - keepTail)
  return s.slice(0, keepHead) + marker + s.slice(s.length - keepTail)
}

function logStageFailure({ projectId, stage, errOrMessage, attempt, nextRetryAt = null }) {
  const { category, retryable, provider, errorCode } = describeFailure(errOrMessage, stage)
  const msg = String((errOrMessage && errOrMessage.message) || errOrMessage || '').slice(0, 2000)
  const cd = errorCode ? cooldownMsForCode(errorCode) : null
  console.error(
    `[Pipeline] project=${projectId} stage=${stage} category=${category} attempt=${attempt} ` +
    `provider=${provider} retryable=${retryable} errorCode=${errorCode || '-'} ` +
    `cooldownMs=${cd ?? '-'} nextRetryAt=${nextRetryAt || '-'} error=${msg}`
  )
}

async function failJob(job, projectId, message, runToken = null) {
  const attempt = (job.attempts || 0) + 1
  const truncated = truncateErrorMessage(message, 500)
  const updated = await updateGenerationJobOwned(projectId, job.id, {
    status: 'failed',
    step: 'error',
    progress: 0,
    error_message: truncated,
  }, runToken)
  if (!updated) return false
  logStageFailure({ projectId, stage: job.type, errOrMessage: message, attempt })
  eventBus.publish(projectId, { stage: job.type, status: 'failed', percent: 0 })
  await logProviderCall({
    projectId,
    jobId: job.id,
    provider: STAGE_PROVIDER[job.type] || 'core',
    type: 'media',
    status: 'error',
    error: truncated,
  })
  return true
}

// Park a run halted by a rate-limit cooldown: mark the project queued so
// drainQueued (or a manual retry after next_retry_at) resumes from the
// earliest incomplete stage. Marking it failed would mislead; advancing
// would BLOCK_RENDER-fail downstream stages on missing artifacts.
async function parkProjectForRetry(projectId, stageType, runToken) {
  if (runToken) {
    const parked = await updateProjectOwned(projectId, runToken, {
      status: 'queued',
      run_token: null,
      lease_expires_at: null,
    })
    if (!parked) return false
  }
  eventBus.publish(projectId, { stage: stageType, status: 'retry', percent: 0 })
  return true
}

async function ensureStageJob(projectId, type, runToken = null) {
  await assertRunOwner(projectId, runToken)
  const existing = await queryOne(
    'SELECT id, payload FROM generation_jobs WHERE project_id = ? AND type = ?',
    [projectId, type]
  )
  const payload = runToken ? JSON.stringify({ runToken }) : null
  if (!existing) {
    const created = await insertProjectOwned(projectId, runToken, 'generation_jobs', {
      id: uuidv4(),
      project_id: projectId,
      type,
      status: 'pending',
      attempts: 0,
      payload,
    })
    if (runToken && !created) {
      const error = new Error('RUN_ABORTED')
      error.code = 'RUN_ABORTED'
      throw error
    }
  } else if (runToken && existing.payload !== payload) {
    await updateGenerationJobOwned(projectId, existing.id, { payload }, runToken)
  }
}

async function loadJob(projectId, type) {
  return queryOne(
    'SELECT * FROM generation_jobs WHERE project_id = ? AND type = ?',
    [projectId, type]
  )
}

function withTimeout(promise, ms, label = 'Stage', stageAc = null) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { stageAc?.abort() } catch (_) {}
      const err = new Error(`${label} bị timeout sau ${Math.round(ms / 1000)}s – stage chưa hoàn tất (provider chậm/treo hoặc FFmpeg treo).`)
      err.code = 'STAGE_TIMEOUT'
      err.retryable = false
      reject(err)
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// Retry policy (transflow doc 15 §7): backoff theo từng nhóm stage
export const RETRY_POLICY = {
  'dub.ttsAlign': { maxRetries: 3, backoffMs: [10_000, 30_000, 60_000] }, // 10s, 30s, 60s
  'dub.render': { maxRetries: 2, backoffMs: [30_000, 120_000] },           // 30s, 120s
  'dub.stt': { maxRetries: 3, backoffMs: [10_000, 30_000, 60_000] },
  'dub.translate': { maxRetries: 3, backoffMs: [5_000, 15_000, 30_000] },
}

const STAGE_TIMEOUTS = {
  'summary.render': 30 * 60 * 1000,
  'dub.render': 30 * 60 * 1000,
  'script.render': 30 * 60 * 1000,
  'script.tts': 30 * 60 * 1000,
  'script.analyze': 20 * 60 * 1000,
  'summary.align': 15 * 60 * 1000,
  'dub.ttsAlign': 15 * 60 * 1000,
  // Video dài 30-40 phút (~400 segment) cần nhiều lượt LLM; 15 phút cũ quá thấp
  // và từng làm stage bị timeout oan. Quota/provider-down giờ fail-fast riêng.
  'dub.translate': 30 * 60 * 1000,
  'composer.fetch': 10 * 60 * 1000,
  'composer.tts': 30 * 60 * 1000,
}
const DEFAULT_STAGE_TIMEOUT = 15 * 60 * 1000
// Encode stages scale with the source length: a 36-minute 1080p burn is ~11
// minutes on NVENC and ~28 on libx264, so a flat 30-minute cap kills healthy runs.
const RENDER_STAGES = new Set(['summary.render', 'dub.render', 'script.render'])
function stageTimeoutFor(jobType, project) {
  const base = STAGE_TIMEOUTS[jobType] || DEFAULT_STAGE_TIMEOUT
  if (!RENDER_STAGES.has(jobType)) return base
  // Burn budget + headroom for mux/thumbnail/watermark. The burn has its own
  // timeout+stall watchdog, so it must fire before this outer stage timeout.
  return Math.max(base, renderTimeoutMs(project?.target_duration_sec) + 10 * 60 * 1000)
}

// Execute ONE stage end-to-end (reset → running → impl → success/fail).
// Trả về true nếu thành công/skip, false nếu thất bại.
export async function executeStage(project, job, settings, setProgress, results, isFirstExecutedStage, signal, runToken = null, forceTranscript = false, generation = { transcriptVersionSnapshot: null }) {
  const projectId = project.id
  try {
    if (runToken && !(await isProjectRunOwned(projectId, runToken))) return false
    // Check if this is a retry-stage waiting for cooldown.
    // Return the 'waiting' sentinel (NOT true): the caller must halt the run,
    // otherwise it would advance to downstream stages that BLOCK_RENDER-fail
    // on the missing artifacts of this stage.
    if (job.status === 'retry' && job.next_retry_at) {
      const retryAt = new Date(job.next_retry_at)
      if (Date.now() < retryAt.getTime()) {
        return 'waiting'
      }
    }

    if (job.status !== 'pending' && job.status !== 'retry') {
      const resetUpdated = await updateGenerationJobOwned(projectId, job.id, { status: 'pending', error_message: null }, runToken)
      if (!resetUpdated) return false
    }
    const startedUpdated = await updateGenerationJobOwned(projectId, job.id, {
      status: 'running',
      step: 'processing',
      attempts: (job.attempts || 0) + 1,
      progress: 0,
    }, runToken)
    if (!startedUpdated) return false
    await clearArtifacts(projectId, RESETS[job.type] || [], runToken)
    eventBus.publish(projectId, { stage: job.type, status: 'running', percent: 0 })

    if (isFirstExecutedStage) {
      checkInputs(project)
    }

    // Check if already cancelled
    if (signal && signal.aborted) {
      throw new Error('Cancelled')
    }

    // BLOCK_RENDER validation trước khi render (transflow doc 15 §5.0)
    if (job.type === 'dub.render') {
      // Auto-merge câu STT lặp nguyên văn trước khi validate để gỡ BLOCK
      // DUPLICATE_SUBTITLE cho project đang kẹt (dub.merge đã success nên
      // Regenerate từ dub.render sẽ không chạy lại stage đó). Best-effort.
      // Fenced with the GENERATION snapshot: if the transcript moved on since
      // the audio was synthesized, the conflict is surfaced instead of merging
      // rows this generation never produced audio for.
      let revisionChanged = false
      try {
        const dedupeRes = await dedupeTranscriptSegments(projectId, generation.transcriptVersionSnapshot, { runToken })
        if (dedupeRes?.changed && Number.isInteger(dedupeRes.revision)) {
          generation.transcriptVersionSnapshot = dedupeRes.revision
          revisionChanged = true
        }
        const sanitizeRes = await sanitizeTranscriptOverlaps(projectId, generation.transcriptVersionSnapshot, { runToken })
        if (sanitizeRes?.changed && Number.isInteger(sanitizeRes.revision)) {
          generation.transcriptVersionSnapshot = sanitizeRes.revision
          revisionChanged = true
        }
      } catch (e) {
        console.warn(`[RenderValidation] auto-merge bỏ qua: ${String(e?.message || e).slice(0, 160)}`)
      }

      // ĐỒNG BỘ PROVENANCE: Nếu auto-sanitize cập nhật transcript_version mới,
      // đồng thời cập nhật transcriptVersionSnapshot trong job dub.ttsAlign để assertOutputProvenance không bị lỗi mismatch.
      if (revisionChanged && generation.transcriptVersionSnapshot !== null) {
        const ttsJob = await queryOne(
          "SELECT id, result FROM generation_jobs WHERE project_id = ? AND type = 'dub.ttsAlign'",
          [projectId]
        )
        if (ttsJob && ttsJob.result) {
          const parsed = parseJsonSafe(ttsJob.result, {})
          parsed.transcriptVersionSnapshot = generation.transcriptVersionSnapshot
          await runProjectOwned(
            projectId,
            runToken,
            "UPDATE generation_jobs SET result = ? WHERE id = ?",
            [JSON.stringify(parsed), ttsJob.id]
          )
        }
      }
      const validation = await validateForRender(projectId)
      for (const w of validation.warnings || []) {
        console.warn(`[RenderValidation] warning ${w.code}: ${w.message}`)
      }
      if (!validation.valid) {
        // Persist the blocking details so the FE can highlight the exact
        // segment (by index_num) instead of relying on stale dub.translate
        // quarantine payload.
        await updateGenerationJobOwned(projectId, job.id, {
          result: JSON.stringify({ blockRender: validation }),
        }, runToken)
        await failJob(job, projectId, buildBlockRenderErrorMessage(validation), runToken)
        return false
      }
    }

    // QuotaGuard pre-check (docs/11 §4.1): warn-only, never blocks. Fail-open:
    // resolution/snapshot errors skip the check, the stage still runs.
    let quotaWarning = null
    if (AI_CAPABILITIES.has(STAGE_PROVIDER[job.type])) {
      try {
        const cands = await listProvidersForCapability(project.user_id, STAGE_PROVIDER[job.type])
        const providerId = cands[0]?.id || null
        if (providerId && providerId !== 'mock') {
          const pre = await precheckStage(project.user_id, providerId, await estimateStageRequests(project, job.type))
          quotaWarning = pre?.warning || null
        }
      } catch (_) {}
    }

    const impl = stageImplOverrides.get(job.type) || STAGE_IMPL[job.type]
    if (!impl) throw new Error(`Stage không được hỗ trợ: ${job.type}`)
    const stageTimeout = stageTimeoutFor(job.type, project)
    if (job.type === 'dub.render') {
      // Diagnostic payload: the generation snapshot the output is attributed to
      // (never a re-read of the current project revision).
      await updateGenerationJobOwned(projectId, job.id, {
        payload: JSON.stringify({
          runToken,
          transcriptVersion: generation.transcriptVersionSnapshot,
          ...(generation.provenanceRelaxed ? {
            provenanceRelaxed: true,
            provenanceRelaxedReason: generation.provenanceRelaxedReason,
            provenanceState: generation.provenanceState || null,
          } : {}),
        }),
      }, runToken)
    }
    const stagingContext = createJobStagingContext(projectId, job.type)
    const stageAc = new AbortController()
    if (signal) {
      if (signal.aborted) stageAc.abort()
      else signal.addEventListener('abort', () => stageAc.abort(), { once: true })
    }
    const effectiveSignal = stageAc.signal
    effectiveSignal.addEventListener('abort', () => stagingContext.cleanup(), { once: true })

    let result
    try {
      result = await withTimeout(
        impl({
          project,
          job,
          settings,
          setProgress,
          results,
          signal: effectiveSignal,
          runToken,
          transcriptVersionSnapshot: generation.transcriptVersionSnapshot,
          scriptVersionSnapshot: generation.scriptVersionSnapshot,
          provenanceRelaxed: Boolean(generation.provenanceRelaxed),
          provenanceRelaxedReason: generation.provenanceRelaxedReason || null,
          provenanceState: generation.provenanceState || null,
          forceTranscript,
          stagingContext,
        }),
        stageTimeout,
        job.type,
        stageAc
      )
    } finally {
      await stagingContext.cleanup()
    }

    const provenanceMeta = (job.type === 'dub.render' && generation.provenanceRelaxed)
      ? {
          provenanceRelaxed: true,
          provenanceRelaxedReason: generation.provenanceRelaxedReason || 'NO_FROZEN_SNAPSHOT: fell back to current transcript revision',
          ...(generation.provenanceState ? { provenanceState: generation.provenanceState } : {}),
        }
      : null
    // Merge quota_risk warning (if any) + provenance relaxation metadata so FE/QA can inspect it.
    const persistedResult = {
      ...(result || {}),
      ...(provenanceMeta || {}),
      ...(quotaWarning ? { warnings: [...((result && result.warnings) || []), quotaWarning] } : {}),
    }
    results[job.type] = persistedResult
    const updated = await updateGenerationJobOwned(projectId, job.id, {
      status: 'success',
      step: 'done',
      progress: 100,
      result: JSON.stringify(persistedResult),
    }, runToken)
    if (!updated) return false
    // Transcript-producing stages may bump projects.transcript_version — keep
    // the generation snapshot tracking their output until dub.ttsAlign freezes it.
    if (DUB_TRANSCRIPT_PRODUCERS.has(job.type) && isDubProject(project)) {
      generation.transcriptVersionSnapshot = await readCurrentTranscriptVersion(projectId)
    }
    eventBus.publish(projectId, { stage: job.type, status: 'success', percent: 100 })
    return true
  } catch (err) {
    if (err?.code === 'RUN_ABORTED') return false
    // Stage timeout: retrying the same slow/hung stage would double the wait.
    if (err?.code === 'STAGE_TIMEOUT') {
      await failJob(job, projectId, err.message, runToken)
      return false
    }
    // Validation fail fast trước mọi xử lý retry: lỗi dữ liệu không tự khỏi
    // theo thời gian, retry cùng input chỉ spam log (từng lặp 5x BLOCK_RENDER).
    if (isValidationError(err)) {
      await failJob(job, projectId, err.message, runToken)
      return false
    }
    // No-provider: failover đã thử mọi key. Phân nhánh theo aggregate (P0):
    // ALL_TRANSIENT tự khỏi theo thời gian → park/retry tới mốc Retry-After
    // (bounded theo RETRY_POLICY của stage) thay vì fail ngay — vụ Groq 429
    // 2026-12-15 bị gán nhãn "hết quota" và fail cứng ở đây. Quota/auth/
    // permission/configuration không tự khỏi → fail fast với nhãn đúng loại.
    if (err?.code === 'NO_PROVIDER_AVAILABLE' || isQuotaError(err) || err?.code === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED || err?.errorCode === ERROR_CODES.PROVIDER_QUOTA_EXCEEDED) {
      const plan = noProviderFailurePlan(err)
      if (plan.retryable) {
        const policy = RETRY_POLICY[job.type] || { maxRetries: 5 }
        const attempts = (job.attempts || 0) + 1
        if (attempts > policy.maxRetries) {
          await failJob(job, projectId, `${noProviderFailureMessage(err, plan)} Đã thử lại ${attempts - 1} lần vẫn gặp lỗi tạm thời.`, runToken)
          return false
        }
        const delayMs = plan.delayMs ?? 60_000
        const nextRetryAt = new Date(Date.now() + delayMs).toISOString()
        const detail = plan.attempted.length
          ? ` (đã thử ${plan.attempted.length} provider: ${plan.attempted.map((a) => `${a.provider}:${a.code}`).join(', ')})`
          : ''
        const retryUpdated = await updateGenerationJobOwned(projectId, job.id, {
          status: 'retry',
          step: 'transient',
          attempts,
          next_retry_at: nextRetryAt,
          error_message: `Transient [${plan.code}/${plan.aggregate}]: ${String(err.message || '').slice(0, 300)}${detail}`,
        }, runToken)
        if (!retryUpdated) return false
        eventBus.publish(projectId, {
          stage: job.type,
          status: 'retry',
          nextRetryAt,
          percent: 0,
        })
        logStageFailure({ projectId, stage: job.type, errOrMessage: err, attempt: attempts, nextRetryAt })
        return 'waiting'
      }
      await failJob(job, projectId, noProviderFailureMessage(err, plan), runToken)
      return false
    }
    if (isRateLimitError(err)) {
      // Rate-limited: retry with scheduled nextRetryAt (docs/11 §4.2)
      const MAX_RATE_LIMIT_RETRIES = 5
      const attempts = (job.attempts || 0) + 1

      if (attempts >= MAX_RATE_LIMIT_RETRIES) {
        await failJob(job, projectId, `PROV_002: Tất cả key cho provider đã hết quota sau ${attempts} lần retry`, runToken)
        return false
      }

      const retryAfter = parseRetryAfter(err)
      const nextRetryAt = retryAfter
        ? new Date(Date.now() + retryAfter * 1000).toISOString()
        : await getNextRetryAt(STAGE_PROVIDER[job.type] || 'unknown')

      const retryUpdated = await updateGenerationJobOwned(projectId, job.id, {
        status: 'retry',
        step: 'rate_limited',
        attempts,
        next_retry_at: nextRetryAt,
        error_message: `Rate limited: ${err.message}`,
      }, runToken)
      if (!retryUpdated) return false
      eventBus.publish(projectId, {
        stage: job.type,
        status: 'retry',
        nextRetryAt,
        percent: 0,
      })
      // Halt (don't advance): downstream stages would fail on this stage's
      // missing artifacts. runPipeline parks the project as queued for resume.
      return 'waiting'
    }

    // Transient provider failure (503/timeout/network blip) → bounded retry
    // with stage backoff (RETRY_POLICY). Permanent/Configuration/Invalid/Quota →
    // fail fast (retrying cannot help). Validation already handled above.
    // 'Cancelled' never retries. Note: QUOTA has kind TRANSIENT for backward
    // compat but retryable=false — must check the flag, not just the kind.
    if (String(err?.message || '') !== 'Cancelled') {
      let cls = null
      let kind = err?.transient || err?.code === 'DB_WRITE_QUEUE_FULL' || err?.code === 'DB_PERSISTENCE_BLOCKED' ? ERROR_KINDS.TRANSIENT : null
      if (!kind) {
        try {
          cls = classifyProviderError(err)
          kind = cls.kind
        } catch (_) {}
      } else {
        try { cls = classifyProviderError(err) } catch (_) {}
      }
      if (kind === ERROR_KINDS.TRANSIENT && (!cls || cls.retryable === true)) {
        const policy = RETRY_POLICY[job.type] || { maxRetries: 2, backoffMs: [10_000, 30_000] }
        const attempts = (job.attempts || 0) + 1
        if (attempts <= policy.maxRetries) {
          const delayMs = policy.backoffMs[Math.min(attempts - 1, policy.backoffMs.length - 1)]
          const nextRetryAt = new Date(Date.now() + delayMs).toISOString()
          const retryUpdated = await updateGenerationJobOwned(projectId, job.id, {
            status: 'retry',
            step: 'transient',
            attempts,
            next_retry_at: nextRetryAt,
            error_message: `Transient: ${String(err.message).slice(0, 400)}`,
          }, runToken)
          if (!retryUpdated) return false
          eventBus.publish(projectId, {
            stage: job.type,
            status: 'retry',
            nextRetryAt,
            percent: 0,
          })
          logStageFailure({ projectId, stage: job.type, errOrMessage: err, attempt: attempts, nextRetryAt })
          return 'waiting'
        }
      }
    }

    await failJob(job, projectId, err.message, runToken)
    return false
  }
}

const activeRuns = new Set()
const abortControllers = new Map() // projectId → AbortController

export function isPipelineRunning(projectId) {
  return activeRuns.has(projectId)
}

function nowIso() {
  return new Date().toISOString()
}

// Heartbeat: marks a running pipeline as alive so unified recovery never
// mistakes a long-but-healthy run for a stale one. Conditional on
// status='running' so a cancelled/failed project is never resurrected.
export async function touchHeartbeat(projectId, runToken = null) {
  try {
    const token = runToken || (await queryOne('SELECT run_token FROM projects WHERE id = ? AND status = ?', [projectId, 'running']))?.run_token
    if (token) await touchProjectLease(projectId, token)
    else await run(
      `UPDATE projects SET last_heartbeat_at = ? WHERE id = ? AND status = 'running'`,
      [nowIso(), projectId],
      { op: 'project.heartbeat' }
    )
  } catch (_) {}
}

export function abortPipeline(projectId) {
  const ac = abortControllers.get(projectId)
  if (ac) ac.abort()
}

const startingRuns = new Set()

export async function runPipeline(projectId, fromStage = null, admissionToken = null, options = {}) {
  if (activeRuns.has(projectId) || startingRuns.has(projectId)) return
  startingRuns.add(projectId)
  try {
    return await runPipelineOwned(projectId, fromStage, admissionToken, options)
  } finally {
    startingRuns.delete(projectId)
  }
}

async function runPipelineOwned(projectId, fromStage = null, admissionToken = null, options = {}) {
  if (activeRuns.has(projectId)) return
  let runToken = admissionToken
  if (!runToken) {
    const admission = await acquireProjectRun(projectId, { allowReserved: true })
    if (!admission.admitted) return admission
    runToken = admission.runToken
  }
  let project = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
  if (!project || project.run_token !== runToken || project.status !== 'pending') return { admitted: false, reason: 'not-owner' }

  const started = await markProjectRunning(projectId, runToken)
  if (!started) return { admitted: false, reason: 'not-owner' }
  project = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
  if (!project) {
    await updateProjectOwned(projectId, runToken, { status: 'queued', run_token: null, lease_expires_at: null })
    return
  }

  activeRuns.add(projectId)

  // Create AbortController for this pipeline run
  const abortController = new AbortController()
  abortControllers.set(projectId, abortController)
  const { signal } = abortController
  const heartbeatTimer = setInterval(() => {
    touchHeartbeat(projectId, runToken)
  }, 30_000)
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref()

  try {
    const stageGroups = groupedStagesForProject(project)
    for (const group of stageGroups) {
      const list = Array.isArray(group) ? group : [group]
      for (const type of list) await ensureStageJob(projectId, type, runToken)
    }

    // Auto-resume from firstRunnableStage if fromStage is null, or clamp fromStage
    // to the earliest incomplete stage in pipeline order.
    // Never skip an incomplete predecessor (e.g. redub forcing dub.ttsAlign
    // while dub.translate is failed → deterministic BLOCK_RENDER).
    let effectiveFrom = fromStage
    try {
      const allJobs = await query(
        'SELECT type, status, next_retry_at FROM generation_jobs WHERE project_id = ?',
        [projectId]
      )
      const r = firstRunnableStage(stagesForProject(project), allJobs)
      if (r.waiting) {
        await parkProjectForRetry(projectId, r.type, runToken)
        return
      }
      if (!effectiveFrom) {
        if (r.type) {
          effectiveFrom = r.type
        }
      } else if (r.type && r.type !== effectiveFrom) {
        const order = stagesForProject(project)
        const effIdx = order.indexOf(effectiveFrom)
        const rIdx = order.indexOf(r.type)
        if (rIdx < effIdx) {
          console.warn(`[Pipeline] Clamped resume ${effectiveFrom} → ${r.type} (earliest incomplete) for ${projectId}`)
          effectiveFrom = r.type
        }
      }
    } catch (_) {}

    // Generation boundary: ONE transcript revision snapshot per generation.
    // TRANSLATE_DUB: captured here, refreshed only while transcript-producing
    // stages run, frozen once dub.ttsAlign starts — shared by ttsAlign,
    // render and the published output (provenance).
    // SUMMARY: snapshot current transcript_version read-only (parity; summary
    // stages ignore it, render persists it on the output row).
    // Project-done publishes 'completed' (projects.status vocab); job-done rows
    // keep 'success' (generation_jobs.status vocab) — consumers map via
    // normalizeJobStatus(), never literal-compare.
    const dubProvenance = isDubProject(project)
      ? await resolveGenerationProvenance(projectId, effectiveFrom, project)
      : null
    const generation = {
      transcriptVersionSnapshot: dubProvenance
        ? dubProvenance.snapshot
        : Number(project.transcript_version ?? 0),
      provenanceRelaxed: Boolean(dubProvenance?.provenanceRelaxed),
      provenanceRelaxedReason: dubProvenance?.provenanceRelaxedReason || null,
      provenanceState: dubProvenance?.state || null,
      // SCRIPT_TO_VIDEO: the script revision this generation renders. Captured
      // once at the run boundary so retries of render keep the same provenance.
      scriptVersionSnapshot: isScriptProject(project) ? Number(project.script_version ?? 0) : null,
    }

    await updateProjectOwned(projectId, runToken, { progress: 0, last_heartbeat_at: nowIso() })
    eventBus.publish(projectId, { stage: '__project__', status: 'running', percent: 0 })

    let started = !effectiveFrom
    let isFirstExecutedStage = true
    const total = stageGroups.length
    let done = 0

    const priorJobs = await query('SELECT type, result FROM generation_jobs WHERE project_id = ?', [projectId])
    const results = {}
    for (const j of priorJobs) {
      const parsed = parseJsonSafe(j.result)
      if (parsed) results[j.type] = parsed
    }

    const settings = await getUserSettings(project.user_id)
    // Dự án có thể được cập nhật giữa pipeline (vd dub.ingest đo duration)
    let currentProject = project

    for (const group of stageGroups) {
      const types = Array.isArray(group) ? group : [group]

      if (!started) {
        if (types.includes(effectiveFrom)) started = true
        else continue
      }

      // Cancel invariant: reload TRƯỚC MỖI group. cancelProjectUseCase đã
      // commit status='cancelled' + run_token=NULL → dừng graceful ở đây,
      // không gọi executeStage, không ghi thêm job/project nào. (executeStage
      // cũng có fence ownership — đây là lớp bảo vệ tường minh ở ranh giới stage.)
      const latest = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
      if (!latest || latest.status !== 'running' || latest.run_token !== runToken) return
      currentProject = latest

      let groupFailed = false
      if (types.length === 1) {
        const job = await loadJob(projectId, types[0])
        const ok = await executeStage(
          currentProject, job, settings,
          (pct) => {
            const p = Math.max(0, Math.min(99, Math.round(pct)))
            updateGenerationJobOwned(projectId, job.id, { progress: p }, runToken).catch(() => {})
            eventBus.publish(projectId, { stage: job.type, status: 'running', percent: p })
          },
          results,
          isFirstExecutedStage,
          signal,
          runToken,
          options.forceTranscript === true,
          generation
        )
        isFirstExecutedStage = false
        if (ok === 'waiting') {
          await parkProjectForRetry(projectId, types[0], runToken)
          return
        }
        if (!ok) groupFailed = true
      } else {
        // dub.stt followed by dub.merge sequentially
        const ok = await startDubSequential(
          currentProject,
          (pct) => {
            const p = Math.max(0, Math.min(99, Math.round(pct)))
            eventBus.publish(projectId, { stage: '__sequential__', status: 'running', percent: p })
          },
          results,
          signal,
          runToken,
          options.forceTranscript === true,
          generation
        )
        isFirstExecutedStage = false
        if (ok === 'waiting' || ok?.status === 'waiting') {
          await parkProjectForRetry(projectId, ok?.stage || 'dub.stt', runToken)
          return
        }
        if (!ok) groupFailed = true
      }

      if (groupFailed) {
        const failedUpdated = await updateProjectOwned(projectId, runToken, { status: 'failed', run_token: null, lease_expires_at: null })
        if (failedUpdated) eventBus.publish(projectId, { stage: '__project__', status: 'failed', percent: done / total * 100 })
        return
      }

      // Review gate: analysis succeeded, hand control back to the user instead
      // of synthesizing/rendering. The project parks as queued with an explicit
      // review flag; drainQueued skips review-parked rows and Generate clears it.
      if (options.parkAfterAnalysis === true && types.includes('script.analyze')) {
        const percent = Math.round(((done + 1) / total) * 100)
        const parked = await updateProjectOwned(projectId, runToken, {
          status: 'queued',
          run_token: null,
          lease_expires_at: null,
          script_review_required: 1,
          progress: percent,
        })
        if (parked) eventBus.publish(projectId, { stage: '__project__', status: 'queued', percent })
        return
      }

      done++
      const progressed = await updateProjectOwned(projectId, runToken, {
        progress: Math.round((done / total) * 100),
        last_heartbeat_at: nowIso(),
      })
      if (!progressed) return
      eventBus.publish(projectId, {
        stage: '__project__',
        status: done >= total ? 'completed' : 'running',
        percent: Math.round((done / total) * 100),
      })
    }

    const completedUpdated = await updateProjectOwned(projectId, runToken, { status: 'completed', progress: 100, run_token: null, lease_expires_at: null })
    if (!completedUpdated) return
    eventBus.publish(projectId, { stage: '__project__', status: 'completed', percent: 100 })

    // Isolated: queue failure must never fail a successful video pipeline.
    // safeAddNotify skips when any Redis stream is down and converts
    // "Stream isn't writeable" into a skip instead of a throw.
    try {
      const user = await queryOne('SELECT email FROM users WHERE id = ?', [project.user_id])
      if (user?.email) {
        await safeAddNotify('projectDone', {
          projectId,
          projectTitle: project.title,
          userEmail: user.email,
          status: 'success',
          mode: project.mode,
        })
      }
    } catch (notifyErr) {
      console.error('[Pipeline] Notification failed:', notifyErr.message)
    }
  } catch (err) {
    if (err?.code === 'RUN_ABORTED') return
    console.error('[Pipeline] lỗi:', err)
    // While persistence is WRITE_BLOCKED even this final write is rejected —
    // log and exit the run instead of letting the rejection escape.
    try {
      const failedUpdated = await updateProjectOwned(projectId, runToken, { status: 'failed', run_token: null, lease_expires_at: null })
      if (!failedUpdated) return
      eventBus.publish(projectId, { stage: '__project__', status: 'failed', percent: 0 })
    } catch (persistErr) {
      console.error('[Pipeline] Không thể đánh dấu failed (persistence):', persistErr?.code || persistErr?.message)
      return
    }

    // Isolated: queue failure must never corrupt pipeline failure handling.
    try {
      const user = await queryOne('SELECT email FROM users WHERE id = ?', [project.user_id])
      if (user?.email) {
        await safeAddNotify('projectDone', {
          projectId,
          projectTitle: project.title,
          userEmail: user.email,
          status: 'failed',
          mode: project.mode,
        })
      }
    } catch (notifyErr) {
      console.error('[Pipeline] Notification failed:', notifyErr.message)
    }
  } finally {
    clearInterval(heartbeatTimer)
    activeRuns.delete(projectId)
    abortControllers.delete(projectId)
  }
}

export default { runPipeline, executeStage, STAGES, flatStages, stagesForProject, groupedStagesForProject }
