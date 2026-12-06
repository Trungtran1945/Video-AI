import fs from 'node:fs'
import path from 'node:path'
import { v4 as uuidv4 } from 'uuid'
import { queryOne, withTransaction } from '../db/query.js'
import { storageService } from './storage/index.js'
import { resolveStorageKey } from '../pipeline/context.js'

export class OutputRunConflict extends Error {
  constructor() {
    super('Pipeline no longer owns this output run')
    this.name = 'OutputRunConflict'
    this.code = 'RUN_ABORTED'
    this.statusCode = 409
  }
}

function normalizeVersion(value) {
  if (value === null || value === undefined) return null
  const version = Number(value)
  return Number.isInteger(version) && version >= 0 ? version : null
}

// Provenance contract: outputs.transcript_version is the revision the
// GENERATION used (captured at dub.ttsAlign and persisted in its job result),
// never the current project revision at insertion time. When the generation
// recorded a snapshot, publishing anything else is rejected.
async function assertOutputProvenance(tx, project, version, input = {}) {
  const projectId = project.id || input.projectId

  // Check whether ttsAlign is active for this project/generation
  let isTtsActive = input.isTtsActive
  if (isTtsActive === undefined) {
    let params = project.params
    if (typeof params === 'string') {
      try { params = JSON.parse(params) } catch (_) { params = {} }
    }
    params = params || {}
    const rawEnable = params.enableDubbing ?? params.enable_dubbing
    const enableDubbing = rawEnable !== undefined ? Boolean(rawEnable && rawEnable !== 'false') : true
    const audioMode = params.audioMode || params.audio_mode || (enableDubbing ? 'DUB_MIX' : 'ORIGINAL_ONLY')
    isTtsActive = Boolean(enableDubbing) && audioMode !== 'ORIGINAL_ONLY'
  }

  // If ttsAlign is not active for this generation -> skip guard instead of comparing with stale job
  if (!isTtsActive) {
    return
  }

  const job = await tx.queryOne(
    `SELECT status, result FROM generation_jobs WHERE project_id = ? AND type = 'dub.ttsAlign'`,
    [projectId]
  )
  if (!job || job.status !== 'success') {
    console.warn(
      `[OutputProvenance] project=${projectId}: provenanceRelaxed=true state=absent ` +
      `outputVersion=${version} reason="NO_FROZEN_SNAPSHOT: dub.ttsAlign job missing or not success"`
    )
    return
  }
  let snapshot = null
  let hasDeclaredSnapshot = false
  try {
    const parsed = JSON.parse(job.result || '{}')
    if (parsed && parsed.transcriptVersionSnapshot !== null && parsed.transcriptVersionSnapshot !== undefined) {
      hasDeclaredSnapshot = true
      snapshot = normalizeVersion(parsed.transcriptVersionSnapshot)
    }
  } catch (_) {
    throw new Error('Output provenance check failed: corrupt dub.ttsAlign job result JSON')
  }
  if (hasDeclaredSnapshot && snapshot === null) {
    throw new Error('Output provenance check failed: corrupt dub.ttsAlign transcriptVersionSnapshot')
  }
  if (snapshot === null) {
    console.warn(
      `[OutputProvenance] project=${projectId}: provenanceRelaxed=true state=legacy ` +
      `outputVersion=${version} reason="LEGACY_GENERATION: dub.ttsAlign result has no transcriptVersionSnapshot"`
    )
    return // legacy generation without a persisted snapshot
  }
  if (snapshot !== version) {
    throw new Error(
      `Output transcript version ${version} does not match the generation snapshot ${snapshot}`
    )
  }
}

export function outputIsStale(mode, currentVersion, output) {
  if (!output) return false
  const normalized = String(mode).toUpperCase().replace('-', '_')
  if (normalized === 'TRANSLATE_DUB') {
    const outputVersion = normalizeVersion(output.transcript_version)
    return outputVersion === null || outputVersion !== Number(currentVersion ?? 0)
  }
  if (normalized === 'SCRIPT_TO_VIDEO') {
    const outputVersion = normalizeVersion(output.script_version)
    return outputVersion === null || outputVersion !== Number(currentVersion ?? 0)
  }
  return false
}

function isTransientUploadError(err) {
  const status = Number(err?.http_code ?? err?.status ?? err?.error?.http_code)
  if ([408, 429, 500, 502, 503, 504].includes(status)) return true
  const code = String(err?.code || '').toUpperCase()
  if (['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ESOCKETTIMEDOUT', 'EPIPE'].includes(code)) return true
  return /timeout|timed out|socket hang up|network|temporar|rate limit/i.test(String(err?.message || ''))
}

async function uploadWithRetry(fn, { maxAttempts = 3, baseDelayMs = 500 } = {}) {
  let lastErr
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (attempt >= maxAttempts || !isTransientUploadError(err)) throw err
      await new Promise((r) => setTimeout(r, baseDelayMs * attempt))
    }
  }
  throw lastErr
}

async function validateOutputPreconditions(dbLike, input) {
  const projectId = input.projectId
  const version = input.transcriptVersion === undefined ? null : normalizeVersion(input.transcriptVersion)
  const scriptVersion = input.scriptVersion === undefined ? null : normalizeVersion(input.scriptVersion)
  const project = await dbLike.queryOne('SELECT id, mode, transcript_version, script_version, params FROM projects WHERE id = ?', [projectId])
  if (!project) throw new Error('Project not found')
  if (input.runToken) {
    const run = await dbLike.queryOne('SELECT status, run_token FROM projects WHERE id = ?', [projectId])
    if (!run || run.status !== 'running' || run.run_token !== input.runToken) throw new OutputRunConflict()
  }
  const mode = String(project.mode).toUpperCase().replace('-', '_')
  if (mode === 'TRANSLATE_DUB' && (input.transcriptVersion === undefined || version === null)) {
    throw new Error('Dub output requires a valid transcript version snapshot')
  }
  if (mode === 'TRANSLATE_DUB' && version !== null) {
    await assertOutputProvenance(dbLike, project, version, input)
  }
  if (mode === 'SCRIPT_TO_VIDEO' && (input.scriptVersion === undefined || scriptVersion === null)) {
    throw new Error('Script output requires a valid script version snapshot')
  }
  return { version, scriptVersion }
}

async function uploadOutputMedia(input, storage = storageService) {
  let uploadRes = null
  let thumbRes = null
  if (input.storageKey) {
    const absPath = resolveStorageKey(input.storageKey)
    if (absPath && fs.existsSync(absPath)) {
      try {
        const uploadVideoFn = typeof storage.uploadLarge === 'function'
          ? () => storage.uploadLarge(absPath, {
            key: input.storageKey,
            resourceType: 'video',
            folder: 'outputs',
          })
          : () => storage.upload(absPath, {
            key: input.storageKey,
            resourceType: 'video',
            folder: 'outputs',
          })
        uploadRes = await uploadWithRetry(uploadVideoFn)
      } catch (err) {
        console.warn(`[outputService] Output video storage upload skipped or failed: ${err.message}`)
      }
    }
  }

  if (input.thumbnailKey) {
    const thumbAbs = resolveStorageKey(input.thumbnailKey)
    if (thumbAbs && fs.existsSync(thumbAbs)) {
      try {
        thumbRes = await uploadWithRetry(() => storage.upload(thumbAbs, {
          key: input.thumbnailKey,
          resourceType: 'image',
          folder: 'outputs/thumbs',
        }))
      } catch (err) {
        console.warn(`[outputService] Output thumbnail storage upload skipped or failed: ${err.message}`)
      }
    }
  }

  return { uploadRes, thumbRes }
}

async function cleanupOrphanedUploads({ uploadRes, thumbRes }, storage = storageService) {
  if (uploadRes?.provider === 'cloudinary' && uploadRes?.publicId) {
    await storage.delete(uploadRes.publicId, {
      provider: 'cloudinary',
      resourceType: uploadRes.resourceType || 'video',
    }).catch(() => {})
  }
  if (thumbRes?.provider === 'cloudinary' && thumbRes?.publicId) {
    await storage.delete(thumbRes.publicId, {
      provider: 'cloudinary',
      resourceType: thumbRes.resourceType || 'image',
    }).catch(() => {})
  }
}

async function insertOutput(tx, input, uploadedMedia = null, storage = storageService) {
  const projectId = input.projectId
  const { version, scriptVersion } = await validateOutputPreconditions(tx, input)

  const { uploadRes, thumbRes } = uploadedMedia || await uploadOutputMedia(input, storage)

  const outputRow = {
    id: input.id,
    project_id: projectId,
    storage_key: input.storageKey ?? null,
    status: input.status || 'success',
    duration_sec: input.durationSec ?? null,
    thumbnail_key: input.thumbnailKey ?? null,
    transcript_version: version,
    script_version: scriptVersion,
    storage_provider: uploadRes?.provider || 'local',
    cloudinary_asset_id: uploadRes?.assetId || null,
    cloudinary_public_id: uploadRes?.publicId || null,
    secure_url: uploadRes?.secureUrl || null,
    resource_type: uploadRes?.resourceType || 'video',
    format: uploadRes?.format || (input.storageKey ? path.extname(input.storageKey).replace(/^\./, '') : 'mp4'),
    bytes: uploadRes?.bytes || null,
    thumbnail_storage_provider: thumbRes?.provider || 'local',
    thumbnail_cloudinary_public_id: thumbRes?.publicId || null,
    thumbnail_secure_url: thumbRes?.secureUrl || null,
  }

  const created = await tx.insert('outputs', outputRow)

  if (uploadRes?.provider === 'cloudinary' && uploadRes?.publicId) {
    try {
      await tx.insert('cloudinary_assets', {
        id: uuidv4(),
        storage_key: input.storageKey,
        storage_provider: 'cloudinary',
        cloudinary_asset_id: uploadRes.assetId || null,
        cloudinary_public_id: uploadRes.publicId,
        secure_url: uploadRes.secureUrl,
        resource_type: uploadRes.resourceType || 'video',
        format: uploadRes.format || 'mp4',
        bytes: uploadRes.bytes || null,
        entity_type: 'outputs',
        entity_id: input.id,
        project_id: projectId,
      })
    } catch (_) {}
  }

  return created
}

export async function createOutput(input, transaction = null, options = {}) {
  const storage = options.storage || storageService
  const runTx = options.withTransaction || withTransaction
  const readDb = options.db || { queryOne }

  if (transaction) {
    return insertOutput(transaction, input, null, storage)
  }

  // Pre-check provenance & run ownership outside the DB write lock / TX
  await validateOutputPreconditions(readDb, input)

  // Upload rendered media to remote storage BEFORE acquiring DB writeMutex / TX
  const uploadedMedia = await uploadOutputMedia(input, storage)

  try {
    return await runTx((tx) => insertOutput(tx, input, uploadedMedia, storage), { op: 'output.create' })
  } catch (err) {
    await cleanupOrphanedUploads(uploadedMedia, storage)
    throw err
  }
}

export async function getOutputState(projectId) {
  const row = await queryOne(
    `SELECT p.id AS project_id, p.mode AS project_mode,
            p.transcript_version AS project_transcript_version,
            p.script_version AS project_script_version,
            o.id AS output_id, o.project_id AS output_project_id,
            o.storage_key AS output_storage_key, o.status AS output_status,
            o.duration_sec AS output_duration_sec, o.thumbnail_key AS output_thumbnail_key,
            o.transcript_version AS output_transcript_version,
            o.script_version AS output_script_version,
            o.created_date AS output_created_date,
            o.storage_provider AS output_storage_provider,
            o.cloudinary_public_id AS output_cloudinary_public_id,
            o.secure_url AS output_secure_url,
            o.resource_type AS output_resource_type,
            o.format AS output_format,
            o.bytes AS output_bytes,
            o.thumbnail_storage_provider AS output_thumbnail_storage_provider,
            o.thumbnail_cloudinary_public_id AS output_thumbnail_cloudinary_public_id,
            o.thumbnail_secure_url AS output_thumbnail_secure_url
     FROM projects p
     LEFT JOIN outputs o ON o.rowid = (
       SELECT o2.rowid FROM outputs o2
       WHERE o2.project_id = p.id
       ORDER BY o2.created_date DESC, o2.rowid DESC LIMIT 1
     )
     WHERE p.id = ?`,
    [projectId]
  )
  if (!row) return { output: null, outputStale: false, transcriptVersion: null, youtubeUpload: null }
  const project = {
    id: row.project_id,
    mode: row.project_mode,
    transcript_version: row.project_transcript_version,
    script_version: row.project_script_version,
  }
  let youtubeUpload = null
  if (row.output_id) {
    const ytRow = await queryOne(
      `SELECT id, status, privacy, progress, youtube_video_id, youtube_url, error_message, updated_at, created_date
       FROM youtube_uploads WHERE output_id = ? ORDER BY created_date DESC, rowid DESC LIMIT 1`,
      [row.output_id]
    )
    if (ytRow) {
      const videoUrl = ytRow.youtube_url || (ytRow.youtube_video_id ? `https://youtu.be/${ytRow.youtube_video_id}` : null)
      youtubeUpload = {
        id: ytRow.id,
        status: ytRow.status,
        privacy: ytRow.privacy,
        progress: Number(ytRow.progress || 0),
        youtubeVideoId: ytRow.youtube_video_id || null,
        youtubeVideoUrl: videoUrl,
        youtubeUrl: videoUrl,
        errorMessage: ytRow.error_message || null,
        updatedAt: ytRow.updated_at || ytRow.created_date || null,
        createdAt: ytRow.created_date || null,
      }
    }
  }
  const output = row.output_id ? {
    id: row.output_id,
    project_id: row.output_project_id,
    storage_key: row.output_storage_key,
    status: row.output_status,
    duration_sec: row.output_duration_sec,
    thumbnail_key: row.output_thumbnail_key,
    transcript_version: row.output_transcript_version,
    script_version: row.output_script_version,
    created_date: row.output_created_date,
    storage_provider: row.output_storage_provider || 'local',
    cloudinary_public_id: row.output_cloudinary_public_id || null,
    secure_url: row.output_secure_url || null,
    resource_type: row.output_resource_type || 'video',
    format: row.output_format || null,
    bytes: row.output_bytes != null ? Number(row.output_bytes) : null,
    url: row.output_secure_url || (row.output_storage_key ? `/storage/${row.output_storage_key}` : null),
    thumbnail_storage_provider: row.output_thumbnail_storage_provider || 'local',
    thumbnail_cloudinary_public_id: row.output_thumbnail_cloudinary_public_id || null,
    thumbnail_secure_url: row.output_thumbnail_secure_url || null,
    thumbnailUrl: row.output_thumbnail_secure_url || (row.output_thumbnail_key ? `/storage/${row.output_thumbnail_key}` : null),
    youtubeUpload,
  } : null
  const mode = String(project.mode || '').toUpperCase().replace('-', '_')
  const currentVersion = mode === 'SCRIPT_TO_VIDEO'
    ? project.script_version
    : project.transcript_version
  return {
    project,
    output,
    youtubeUpload,
    transcriptVersion: Number(project.transcript_version ?? 0),
    scriptVersion: Number(project.script_version ?? 0),
    outputStale: outputIsStale(project.mode, currentVersion, output),
  }
}

export async function getLatestOutput(projectId) {
  return queryOne(
    `SELECT * FROM outputs WHERE project_id = ? ORDER BY created_date DESC, rowid DESC LIMIT 1`,
    [projectId]
  )
}

export default { OutputRunConflict, createOutput, getOutputState, getLatestOutput, outputIsStale }
