import { Worker } from 'bullmq'
import fs from 'node:fs'
import path from 'path'
import { connection, createRedisConnection, createThrottledLogger, isRedisReady, isConnectionReady, waitForConnection, attachDedicatedLogging } from '../connection.js'
import { query, run } from '../../db/query.js'
import { projectDir } from '../../pipeline/context.js'
import { config } from '../../config.js'
import { isPathInside } from '../../lib/safePath.js'
import { PROJECT_RETAINABLE_STATUSES, normalizeProjectStatus } from '../../lib/projectStatus.js'
import { resumableUploadService } from '../../services/resumableUploadService.js'
import { cleanupLegacyUploads } from '../../services/legacyUploadRegistry.js'

// Throttled: a dead Redis stream emits errors continuously — log without spam.
const logWorkerError = createThrottledLogger(30000)

function retentionBackoffMs() {
  // Retention sweep runs hourly — a failed project retries on the next sweep.
  return 60 * 60 * 1000
}

function toStorageKey(abs) {
  return path.relative(config.storageDir, abs).split(path.sep).join('/')
}

// Mọi storage_key của project này (mirror REF_COLUMNS trong projectCleanup.js
// + script_key). Chỉ dùng để KHÔNG xóa file trung gian còn được tham chiếu.
async function collectReferencedKeys(projectId) {
  const keys = new Set()
  const scopes = [
    ['projects', 'source_video_key', 'id'],
    ['projects', 'template_video_key', 'id'],
    ['projects', 'script_key', 'id'],
    ['assets', 'storage_key', 'project_id'],
    ['scenes', 'thumbnail_key', 'project_id'],
    ['audios', 'storage_key', 'project_id'],
    ['subtitles', 'storage_key', 'project_id'],
    ['outputs', 'storage_key', 'project_id'],
    ['outputs', 'thumbnail_key', 'project_id'],
  ]
  for (const [table, col, scopeCol] of scopes) {
    try {
      const rows = await query(`SELECT ${col} AS k FROM ${table} WHERE ${scopeCol} = ? AND ${col} IS NOT NULL`, [projectId])
      for (const r of rows || []) {
        if (!r.k) continue
        let k = String(r.k).trim().replace(/\\/g, '/')
        if (k.startsWith('/storage/')) k = k.slice('/storage/'.length)
        else if (k.startsWith('storage/')) k = k.slice('storage/'.length)
        if (k) keys.add(k)
      }
    } catch (_) {}
  }
  return keys
}

// Canonical terminal states eligible for retention cleanup.
// CANCELLED is excluded by policy (cancel path cleans immediately in
// cancelProjectUseCase). 'success' is a legacy job-status leak kept in the
// WHERE clause for DBs that predate the success→completed migration; rows are
// normalized per-row and only retainable statuses are cleaned.
const RETENTION_WHERE_STATUSES = [...PROJECT_RETAINABLE_STATUSES, 'success']

/**
 * CleanupWorker — Cron repeatable job: cleanup.sweep
 * Quét projects hết hạn lưu trữ AND status IN ('completed', 'failed')
 * (+ legacy 'success' compat). Hết hạn tính theo expires_at < cutoff; khi
 * expires_at NULL (app không đặt cột này khi kết thúc) fallback theo
 * COALESCE(updated_at, created_date) < cutoff. Xóa file trung gian trong
 * storage/projects/{id} (tmp/frames/thumbs/audios + source_norm.wav,
 * voice_vol_test.wav, audio_segments/, mask_frames/ chưa được DB tham chiếu),
 * giữ lại Output, final.mp4 và assets/.
 * Projects CANCELLED: dọn ngay lập tức (trong cancelProjectUseCase), không quét ở đây.
 *
 * Failure semantics: filesystem cleanup bắt buộc fail → GIỮ expires_at
 * (retry ở sweep sau qua next_cleanup_attempt_at), KHÔNG tăng cleaned.
 * Chỉ success mới SET expires_at=NULL.
 */
export async function processCleanup(_job) {
  const startedAt = Date.now()
  const uploadRecovery = await resumableUploadService.recoverUploadSessions()
  const uploads = await resumableUploadService.cleanupExpiredUploadSessions()
  const legacyUploads = await cleanupLegacyUploads({ root: path.join(config.storageDir, 'tmp', 'legacy_uploads'), trustedRoot: config.storageDir })
  const retentionDays = config.projectRetentionDays
  const cutoffDate = new Date()
  cutoffDate.setDate(cutoffDate.getDate() - retentionDays)
  const cutoffISO = cutoffDate.toISOString()
  const nowISO = new Date().toISOString()

  let cleaned = 0
  const failed = []

  // Find expired projects with intermediate files.
  // next_cleanup_attempt_at gates poison-FS retries (backoff 1h); NULL = due.
  const placeholders = RETENTION_WHERE_STATUSES.map(() => '?').join(', ')
  let expiredProjects = []
  try {
    // expires_at là đường chính; app hiện không đặt expires_at khi project kết thúc
    // nên fallback theo COALESCE(updated_at, created_date) cho project terminal quá hạn lưu trữ.
    expiredProjects = await query(
      `SELECT id, status, user_id, expires_at FROM projects
       WHERE status IN (${placeholders})
       AND (next_cleanup_attempt_at IS NULL OR next_cleanup_attempt_at <= ?)
       AND ((expires_at IS NOT NULL AND expires_at < ?)
         OR (expires_at IS NULL AND COALESCE(updated_at, created_date) < ?))`,
      [...RETENTION_WHERE_STATUSES, nowISO, cutoffISO, cutoffISO]
    )
  } catch (err) {
    // DB cũ thiếu cột (SQLite: 'no such column'; PostgreSQL: 42703) → fallback expires_at thuần.
    if (err?.message?.includes('no such column') || err?.code === '42703') {
      expiredProjects = await query(
        `SELECT id, status, user_id, expires_at FROM projects
         WHERE expires_at IS NOT NULL AND expires_at < ? AND status IN (${placeholders})`,
        [cutoffISO, ...RETENTION_WHERE_STATUSES]
      )
    } else {
      throw err
    }
  }

  for (const project of expiredProjects) {
    // Normalize legacy rows; skip non-retainable if any slipped through.
    const canonical = normalizeProjectStatus(project.status)
    if (!PROJECT_RETAINABLE_STATUSES.includes(canonical)) continue
    const dir = projectDir(project.id)
    // Trusted-root invariant: recursive deletes may only touch storage/projects/.
    const trusted = isPathInside(path.join(config.storageDir, 'projects'), dir)

    // Clean up intermediate files (keep outputs and DB-referenced files)
    let fsFailed = false
    let fsError = null
    let didClean = false
    try {
      if (trusted && fs.existsSync(dir)) {
        const rmPath = (abs) => { fs.rmSync(abs, { recursive: true, force: true }); didClean = true }
        // Thư mục trung gian thuần (giữ nguyên hành vi cũ)
        for (const sub of ['tmp', 'frames', 'thumbs', 'audios']) {
          const subDir = path.join(dir, sub)
          if (fs.existsSync(subDir)) rmPath(subDir)
        }
        // File/thư mục trung gian thực tế trong storage/projects/<id>: chỉ xóa
        // khi KHÔNG còn được DB tham chiếu. final.mp4 và assets/ luôn giữ nguyên.
        const referencedKeys = await collectReferencedKeys(project.id)
        for (const name of ['source_norm.wav', 'voice_vol_test.wav']) {
          const abs = path.join(dir, name)
          if (fs.existsSync(abs) && !referencedKeys.has(toStorageKey(abs))) rmPath(abs)
        }
        for (const sub of ['audio_segments', 'mask_frames']) {
          const subDir = path.join(dir, sub)
          if (!fs.existsSync(subDir)) continue
          const stack = [subDir]
          while (stack.length) {
            const cur = stack.pop()
            for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
              const abs = path.join(cur, e.name)
              if (e.isDirectory()) stack.push(abs)
              else if (e.isFile() && !referencedKeys.has(toStorageKey(abs))) {
                fs.unlinkSync(abs)
                didClean = true
              }
            }
          }
          try { fs.rmdirSync(subDir) } catch (_) {}
        }
      }
    } catch (err) {
      fsFailed = true
      fsError = err
    }

    if (fsFailed) {
      // Failure keeps the retry signal: expires_at is RETAINED, backoff gates
      // the next attempt. cleaned is NOT incremented. No secrets logged.
      const nextRetryAt = new Date(Date.now() + retentionBackoffMs()).toISOString()
      try {
        await run(
          `UPDATE projects SET next_cleanup_attempt_at = ? WHERE id = ?`,
          [nextRetryAt, project.id]
        )
      } catch (backoffErr) {
        if (!backoffErr?.message?.includes('no such column')) throw backoffErr
        // Old DB without the column: expires_at alone still retains the signal.
      }
      failed.push(project.id)
      console.error(JSON.stringify({
        event: 'cleanup_project_failed',
        projectId: project.id,
        operation: 'cleanup.retention.sweep',
        error: fsError?.message || 'filesystem cleanup failed',
        nextRetryAt,
      }))
      continue
    }

    // Đường fallback (expires_at NULL): không còn gì để dọn thì bỏ qua, tránh
    // đếm trùng ở mọi sweep sau. Đường expires_at giữ hành vi cũ (clear dấu hiệu).
    if (!didClean && !project.expires_at) continue

    // Success: clear both expires_at (done marker) and backoff gate.
    try {
      await run(
        `UPDATE projects SET expires_at = NULL, next_cleanup_attempt_at = NULL WHERE id = ?`,
        [project.id]
      )
    } catch (err) {
      if (err?.message?.includes('no such column')) {
        await run(`UPDATE projects SET expires_at = NULL WHERE id = ?`, [project.id])
      } else {
        throw err
      }
    }
    cleaned++
  }

  // Also clean up storage/tmp directory for very old files
  const tmpRoot = path.join(config.storageDir, 'tmp')
  try {
    if (fs.existsSync(tmpRoot)) {
      const entries = fs.readdirSync(tmpRoot, { withFileTypes: true })
      const now = Date.now()
      const maxAge = 7 * 24 * 60 * 60 * 1000 // 7 days

      for (const entry of entries) {
        if (entry.name === 'upload_sessions' || entry.name === 'legacy_uploads') continue
        if (entry.isDirectory()) {
          const dirPath = path.join(tmpRoot, entry.name)
          if (!isPathInside(tmpRoot, dirPath)) continue
          try {
            const stat = fs.statSync(dirPath)
            if (now - stat.mtimeMs > maxAge) {
              fs.rmSync(dirPath, { recursive: true, force: true })
              cleaned++
            }
          } catch (_) {}
        }
      }
    }
  } catch (err) {
    console.error('[Cleanup] Error cleaning tmp directory:', err.message)
  }

  // Also sweep stale files (>24h) in storage/tmp_uploads (interrupted MEDIA_COMPOSER uploads)
  const tmpUploadsRoot = path.join(config.storageDir, 'tmp_uploads')
  let tmpUploadsCleaned = 0
  try {
    if (isPathInside(config.storageDir, tmpUploadsRoot) && fs.existsSync(tmpUploadsRoot)) {
      const entries = fs.readdirSync(tmpUploadsRoot, { withFileTypes: true })
      const now = Date.now()
      const maxUploadAge = 24 * 60 * 60 * 1000 // 24 hours

      for (const entry of entries) {
        const entryPath = path.join(tmpUploadsRoot, entry.name)
        if (!isPathInside(tmpUploadsRoot, entryPath)) continue
        try {
          const stat = fs.lstatSync(entryPath)
          if (now - stat.mtimeMs > maxUploadAge) {
            if (entry.isDirectory()) {
              fs.rmSync(entryPath, { recursive: true, force: true })
            } else {
              fs.unlinkSync(entryPath)
            }
            tmpUploadsCleaned++
            cleaned++
          }
        } catch (_) {}
      }
    }
  } catch (err) {
    console.error('[Cleanup] Error cleaning tmp_uploads directory:', err.message)
  }

  return {
    cleaned,
    tmpUploadsCleaned,
    failed,
    failedCount: failed.length,
    uploads,
    uploadRecovery,
    legacyUploads,
    durationMs: Date.now() - startedAt,
  }
}

/**
 * Safe Worker factory — dedicated connection created → error listener
 * attached immediately → wait for dedicated READY → create Worker.
 */
export async function startCleanupWorker(opts = {}) {
  const workerConnection = opts.connection || createRedisConnection()
  attachDedicatedLogging(workerConnection, 'Cleanup')
  const waitMs = opts.waitTimeoutMs ?? 5000
  const dedicatedReady = await waitForConnection(workerConnection, waitMs)
  if (!dedicatedReady) {
    console.warn('[Cleanup] Dedicated Redis connection not ready — worker starts paused')
  }

  const worker = new Worker('cleanup', processCleanup, {
    connection: workerConnection,
    concurrency: 1,
    limiter: { max: 1, duration: 300000 }, // Max 1 job per 5 minutes
  })

  // Pause (never close) while Redis is down so no job is lost; resume on ready.
  connection.on('close', () => { worker.pause().catch(() => {}) })
  connection.on('end', () => { worker.pause().catch(() => {}) })
  connection.on('ready', () => { worker.resume() })
  workerConnection.on('close', () => { worker.pause().catch(() => {}) })
  workerConnection.on('end', () => { worker.pause().catch(() => {}) })
  workerConnection.on('ready', () => { worker.resume() })
  if (!isRedisReady()) worker.pause().catch(() => {})
  if (!isConnectionReady(workerConnection)) worker.pause().catch(() => {})

  worker.on('error', (err) => {
    logWorkerError(`[Cleanup] Worker error: ${err.message}`)
  })

  worker.on('failed', (_job, err) => {
    console.error('[Cleanup] Job failed:', err.message)
  })

  worker.on('completed', (_job, result) => {
    console.log(JSON.stringify({ event: 'cleanup_completed', ...result }))
  })

  return worker
}

export default startCleanupWorker
