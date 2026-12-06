import { v4 as uuidv4 } from 'uuid'
import { config } from '../config.js'
import { withTransaction, queryOne, updateById, insert, run } from '../db/query.js'
import { PROJECT_ACTIVE_STATUSES, PROJECT_STATUS } from '../lib/projectStatus.js'
import { evaluateStoredProjectCap } from '../lib/storagePolicy.js'

// Active execution slots (pending + running); queued is waiting, not consuming capacity
const EXECUTION_STATUSES = PROJECT_ACTIVE_STATUSES.filter((s) => s !== PROJECT_STATUS.QUEUED)
const EXECUTION_IN_LIST = EXECUTION_STATUSES.map((s) => `'${s}'`).join(', ')
const DEFAULT_LEASE_SECONDS = 1800

function limitFrom(options) {
  const value = Number(options?.maxConcurrent ?? config.maxConcurrentProjectsPerUser)
  return Number.isInteger(value) && value > 0 ? value : 2
}

function globalLimitFrom(options) {
  const raw = options?.maxGlobalConcurrent ?? config.maxGlobalConcurrentPipelines
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : 0
}

async function hasRunSlot(tx, userId, maxConcurrent, maxGlobalConcurrent) {
  const active = await tx.queryOne(
    `SELECT COUNT(*) AS count FROM projects WHERE user_id = ? AND status IN (${EXECUTION_IN_LIST})`,
    [userId]
  )
  if (Number(active?.count || 0) >= maxConcurrent) {
    return false
  }
  if (maxGlobalConcurrent > 0) {
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['global:pipeline_admission'])
    const globalActive = await tx.queryOne(
      `SELECT COUNT(*) AS count FROM projects WHERE status IN (${EXECUTION_IN_LIST})`
    )
    if (Number(globalActive?.count || 0) >= maxGlobalConcurrent) {
      return false
    }
  }
  return true
}

function leaseExpiry(now = Date.now()) {
  return new Date(now + (Number(config.projectLeaseSeconds) || DEFAULT_LEASE_SECONDS) * 1000).toISOString()
}

function projectValues(data, status, runToken) {
  const now = new Date().toISOString()
  const expiresAt = new Date()
  expiresAt.setDate(expiresAt.getDate() + Number(config.projectRetentionDays || 30))
  return {
    id: data.id || uuidv4(),
    user_id: data.userId || data.user_id,
    mode: data.mode,
    title: data.title,
    status,
    language: data.language || 'vi',
    style: data.style || null,
    target_duration_sec: Number(data.targetDurationSec ?? data.target_duration_sec ?? 60),
    aspect_ratio: data.aspectRatio || data.aspect_ratio || '16:9',
    params: typeof data.params === 'string' ? data.params : JSON.stringify(data.params || {}),
    source_video_key: data.sourceVideoKey || data.source_video_key || null,
    source_storage_provider: data.sourceStorageProvider || data.source_storage_provider || 'local',
    source_cloudinary_public_id: data.sourceCloudinaryPublicId || data.source_cloudinary_public_id || null,
    source_secure_url: data.sourceSecureUrl || data.source_secure_url || null,
    template_video_key: null,
    copyright_acknowledged: data.copyrightAcknowledged === false ? 0 : 1,
    copyright_ack_at: now,
    expires_at: expiresAt.toISOString(),
    video_hash: data.videoHash || data.video_hash || null,
    script_upload_id: data.scriptUploadId || data.script_upload_id || null,
    script_key: data.scriptKey || data.script_key || null,
    script_hash: data.scriptHash || data.script_hash || null,
    script_version: Number.isInteger(Number(data.scriptVersion ?? data.script_version)) ? Number(data.scriptVersion ?? data.script_version) : 0,
    script_review_required: data.scriptReviewRequired ? 1 : 0,
    run_token: runToken,
    lease_expires_at: runToken ? leaseExpiry() : null,
    started_at: null,
    last_heartbeat_at: runToken ? now : null,
  }
}

export async function createProjectWithAdmission(data, options = {}) {
  const maxConcurrent = limitFrom(options)
  const idemKey = options.idempotencyKey || null
  const requestFingerprint = options.requestFingerprint ?? null
  if (idemKey && !data.id) data.id = uuidv4()
  return withTransaction(async (tx) => {
    // Idempotency claim: INSERT OR IGNORE cùng transaction với project insert.
    // Request song song cùng key: người thắng commit cả 2; người thua affected=0
    // → rollback (project chưa kịp insert) → IDEMPOTENT_REPLAY.
    // TTL 7 ngày: key hết hạn được reclaim (DELETE rồi INSERT lại) như request mới.
    // Task 2: fingerprint phát hiện tái dùng key sai body → 409
    // IDEMPOTENCY_KEY_REUSE; legacy row fingerprint NULL → replay (compat).
    if (idemKey) {
      const nowISO = new Date().toISOString()
      const ttlISO = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
      await tx.run(
        `DELETE FROM project_idempotency
         WHERE user_id = ? AND idem_key = ? AND expires_at IS NOT NULL AND expires_at < ?`,
        [data.userId || data.user_id, idemKey, nowISO]
      )
      let claimed
      try {
        claimed = await tx.runAffected(
          `INSERT OR IGNORE INTO project_idempotency (user_id, idem_key, project_id, expires_at, request_fingerprint) VALUES (?, ?, ?, ?, ?)`,
          [data.userId || data.user_id, idemKey, data.id, ttlISO, requestFingerprint]
        )
      } catch (insertErr) {
        if (!String(insertErr?.message || '').includes('no such column')) throw insertErr
        claimed = await tx.runAffected(
          `INSERT OR IGNORE INTO project_idempotency (user_id, idem_key, project_id, expires_at) VALUES (?, ?, ?, ?)`,
          [data.userId || data.user_id, idemKey, data.id, ttlISO]
        )
      }
      if (claimed !== 1) {
        let dup = null
        try {
          dup = await tx.queryOne(
            `SELECT project_id, request_fingerprint FROM project_idempotency WHERE user_id = ? AND idem_key = ?`,
            [data.userId || data.user_id, idemKey]
          )
        } catch (selectErr) {
          if (!String(selectErr?.message || '').includes('no such column')) throw selectErr
          dup = await tx.queryOne(
            `SELECT project_id FROM project_idempotency WHERE user_id = ? AND idem_key = ?`,
            [data.userId || data.user_id, idemKey]
          )
        }
        const storedFp = dup?.request_fingerprint ?? null
        if (storedFp != null && requestFingerprint != null && storedFp !== requestFingerprint) {
          const err = new Error('Idempotency key reused with different request body')
          err.code = 'IDEMPOTENCY_KEY_REUSE'
          err.projectId = dup?.project_id || null
          throw err
        }
        const err = new Error('Idempotency key already used')
        err.code = 'IDEMPOTENT_REPLAY'
        err.projectId = dup?.project_id || null
        throw err
      }
    }
    const userId = data.userId || data.user_id
    if (userId) {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['user:' + userId])
    }
    const maxStored = options.maxStoredProjects ?? config.maxStoredProjectsPerUser
    if (userId && Number(maxStored) > 0) {
      const storedRow = await tx.queryOne(
        'SELECT COUNT(*) AS count FROM projects WHERE user_id = ?',
        [userId]
      )
      const cap = evaluateStoredProjectCap({
        storedCount: Number(storedRow?.count || 0),
        maxStored,
      })
      if (!cap.ok) {
        const err = new Error('Stored project limit reached')
        err.code = 'PROJECT_LIMIT_REACHED'
        err.limit = cap.maxStored
        err.stored = cap.storedCount
        throw err
      }
    }
    const maxGlobalConcurrent = globalLimitFrom(options)
    const hasSlot = await hasRunSlot(tx, userId, maxConcurrent, maxGlobalConcurrent)
    const runToken = hasSlot ? uuidv4() : null
    const status = runToken ? 'pending' : 'queued'
    const project = await tx.insert('projects', projectValues(data, status, runToken))
    return { project, admitted: Boolean(runToken), runToken }
  }, { op: 'project.admit.create' })
}

export async function claimQueuedProject(projectId, options = {}) {
  const maxConcurrent = limitFrom(options)
  const maxGlobalConcurrent = globalLimitFrom(options)
  return withTransaction(async (tx) => {
    let project = await tx.queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
    if (!project || project.status !== 'queued') return { claimed: false, reason: 'not-queued' }
    if (project.user_id) {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['user:' + project.user_id])
      project = await tx.queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
      if (!project || project.status !== 'queued') return { claimed: false, reason: 'not-queued' }
    }
    if (Number(project.script_review_required || 0) === 1) return { claimed: false, reason: 'review-required' }
    if (!(await hasRunSlot(tx, project.user_id, maxConcurrent, maxGlobalConcurrent))) {
      return { claimed: false, reason: 'concurrency' }
    }
    const token = uuidv4()
    const now = new Date().toISOString()
    const changed = await tx.runAffected(
      `UPDATE projects SET status = 'pending', run_token = ?, lease_expires_at = ?,
       started_at = NULL, last_heartbeat_at = ?, recovery_reason = NULL
       WHERE id = ? AND status = 'queued' AND COALESCE(script_review_required, FALSE) = FALSE`,
      [token, leaseExpiry(), now, projectId]
    )
    if (changed !== 1) return { claimed: false, reason: 'race-lost' }
    const claimed = await tx.queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
    return { claimed: true, project: claimed, runToken: token, userId: project.user_id }
  }, { op: 'project.admit.claim' })
}

function leaseIsFresh(project, now = Date.now()) {
  if (!project?.lease_expires_at) return false
  return new Date(project.lease_expires_at).getTime() > now
}

export async function acquireProjectRun(projectId, options = {}) {
  const maxConcurrent = limitFrom(options)
  const allowedStatuses = new Set(options.allowedStatuses || ['queued', 'pending', 'completed', 'failed', 'cancelled'])
  return withTransaction(async (tx) => {
    let project = await tx.queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
    if (!project) return { admitted: false, reason: 'not-found' }
    if (project.user_id) {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['user:' + project.user_id])
      project = await tx.queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
      if (!project) return { admitted: false, reason: 'not-found' }
    }
    if (project.status === 'running') {
      if (!options.reclaimExpiredRunning || leaseIsFresh(project)) {
        return { admitted: false, reason: 'running', project }
      }
      const tokenPredicate = project.run_token ? 'AND run_token = ?' : 'AND run_token IS NULL'
      const reclaimed = await tx.runAffected(
        `UPDATE projects SET status = 'queued', run_token = NULL, lease_expires_at = NULL,
         recovery_reason = 'expired running lease reclaimed' WHERE id = ? AND status = 'running' ${tokenPredicate}`,
        [projectId, ...(project.run_token ? [project.run_token] : [])]
      )
      if (reclaimed !== 1) return { admitted: false, reason: 'race-lost' }
      project = { ...project, status: 'queued', run_token: null, lease_expires_at: null }
    }
    if (project.status === 'pending' && leaseIsFresh(project)) {
      if (options.allowReserved) {
        return { admitted: true, existing: true, project, runToken: project.run_token }
      }
      return { admitted: false, reason: 'already-reserved', project, runToken: project.run_token }
    }
    if (project.status !== 'queued' && !allowedStatuses.has(project.status)) {
      return { admitted: false, reason: 'invalid-status', project }
    }
    if (project.status === 'pending' && !leaseIsFresh(project)) {
      const expired = await tx.runAffected(
        `UPDATE projects SET status = 'queued', run_token = NULL, lease_expires_at = NULL WHERE id = ? AND status = 'pending'`,
        [projectId]
      )
      if (expired !== 1) return { admitted: false, reason: 'race-lost' }
    }

    const maxGlobalConcurrent = globalLimitFrom(options)
    if (!(await hasRunSlot(tx, project.user_id, maxConcurrent, maxGlobalConcurrent))) {
      if (project.status !== 'queued') {
        await tx.run(`UPDATE projects SET status = 'queued', run_token = NULL, lease_expires_at = NULL WHERE id = ?`, [projectId])
      }
      return { admitted: false, reason: 'concurrency' }
    }
    const token = uuidv4()
    const now = new Date().toISOString()
    const changed = await tx.runAffected(
      `UPDATE projects SET status = 'pending', run_token = ?, lease_expires_at = ?, started_at = NULL,
       last_heartbeat_at = ?, recovery_reason = NULL WHERE id = ?`,
      [token, leaseExpiry(), now, projectId]
    )
    if (changed !== 1) return { admitted: false, reason: 'race-lost' }
    const admitted = await tx.queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
    return { admitted: true, project: admitted, runToken: token }
  }, { op: 'project.admit.acquire' })
}

export async function markProjectRunning(projectId, runToken) {
  return withTransaction(async (tx) => {
    const now = new Date().toISOString()
    const changed = await tx.runAffected(
      `UPDATE projects SET status = 'running', progress = 0, started_at = ?, last_heartbeat_at = ?, lease_expires_at = ?
       WHERE id = ? AND status = 'pending' AND run_token = ?`,
      [now, now, leaseExpiry(), projectId, runToken]
    )
    if (changed !== 1) return false
    return true
  }, { op: 'project.run.start' })
}

export async function updateProjectOwned(projectId, runToken, fields) {
  const allowed = new Set(['status', 'progress', 'last_heartbeat_at', 'lease_expires_at', 'recovery_reason', 'run_token', 'target_duration_sec', 'script_version', 'script_review_required', 'script_key', 'script_hash'])
  const entries = Object.entries(fields || {}).filter(([key]) => allowed.has(key))
  if (!entries.length) return false
  const assignments = entries.map(([key]) => `${key} = ?`).join(', ')
  const values = entries.map(([, value]) => value)
  return withTransaction(async (tx) => {
    const changed = await tx.runAffected(
      `UPDATE projects SET ${assignments} WHERE id = ? AND run_token = ?`,
      [...values, projectId, runToken]
    )
    return changed === 1
  }, { op: 'project.run.update' })
}

export async function updateGenerationJobOwned(projectId, jobId, fields, runToken) {
  if (!runToken) return updateById('generation_jobs', jobId, fields)
  const allowed = new Set([
    'status', 'step', 'progress', 'error_message', 'next_retry_at', 'attempts', 'result', 'payload', 'cancelled_at',
  ])
  const entries = Object.entries(fields || {}).filter(([key]) => allowed.has(key))
  if (!entries.length) return true
  return withTransaction(async (tx) => {
    const project = await tx.queryOne('SELECT status, run_token FROM projects WHERE id = ?', [projectId])
    if (!project || project.status !== 'running' || project.run_token !== runToken) return false
    const assignments = entries.map(([key]) => `${key} = ?`).join(', ')
    const changed = await tx.runAffected(
      `UPDATE generation_jobs SET ${assignments} WHERE id = ? AND project_id = ?`,
      [...entries.map(([, value]) => value), jobId, projectId]
    )
    return changed === 1
  }, { op: 'generation_job.run.update' })
}

export async function insertProjectOwned(projectId, runToken, table, values) {
  if (!runToken) return insert(table, values)
  return withTransaction(async (tx) => {
    const project = await tx.queryOne('SELECT status, run_token FROM projects WHERE id = ?', [projectId])
    if (!project || project.status !== 'running' || project.run_token !== runToken) return null
    return tx.insert(table, values)
  }, { op: 'project.run.insert' })
}

export async function runProjectOwned(projectId, runToken, sql, params = []) {
  if (!runToken) return run(sql, params)
  return withTransaction(async (tx) => {
    const project = await tx.queryOne('SELECT status, run_token FROM projects WHERE id = ?', [projectId])
    if (!project || project.status !== 'running' || project.run_token !== runToken) return false
    await tx.run(sql, params)
    return true
  }, { op: 'project.run.sql' })
}

export async function touchProjectLease(projectId, runToken) {
  return updateProjectOwned(projectId, runToken, {
    last_heartbeat_at: new Date().toISOString(),
    lease_expires_at: leaseExpiry(),
  })
}

export async function isProjectRunOwned(projectId, runToken) {
  if (!runToken) return false
  const project = await queryOne('SELECT status, run_token FROM projects WHERE id = ?', [projectId])
  return project?.status === 'running' && project.run_token === runToken
}

export async function assertRunOwner(projectId, runToken) {
  if (runToken && !(await isProjectRunOwned(projectId, runToken))) {
    const error = new Error('RUN_ABORTED')
    error.code = 'RUN_ABORTED'
    throw error
  }
}

export async function getProjectRun(projectId) {
  return queryOne('SELECT id, status, run_token, lease_expires_at FROM projects WHERE id = ?', [projectId])
}

// TTL sweep: xóa idempotency key hết hạn (7 ngày). Idempotent, bounded.
export async function pruneExpiredIdempotency({ limit: _limit = 1000 } = {}) {
  try {
    await run(
      `DELETE FROM project_idempotency WHERE expires_at IS NOT NULL AND expires_at < ?`,
      [new Date().toISOString()],
      { op: 'project.idempotency.prune' }
    )
  } catch (err) {
    if (!err?.message?.includes('no such column')) throw err
  }
  return { pruned: true }
}

export { PROJECT_ACTIVE_STATUSES }

export default {
  createProjectWithAdmission,
  claimQueuedProject,
  acquireProjectRun,
  markProjectRunning,
  updateProjectOwned,
  updateGenerationJobOwned,
  insertProjectOwned,
  runProjectOwned,
  touchProjectLease,
  isProjectRunOwned,
  getProjectRun,
  PROJECT_ACTIVE_STATUSES,
}
