// Dọn storage an toàn theo đối chiếu DB <-> đĩa (dry-run mặc định).
// Run (from backend/):
//   node scripts/cleanup-storage-orphans.mjs [--report <path>] [--min-age-days 7] [--retention-days 30]
//   node scripts/cleanup-storage-orphans.mjs --apply --quarantine <dir>
// --apply BẮT BUỘC kèm --quarantine: chỉ DI CHUYỂN file vào khu cách ly, không xóa thẳng.
import fs from 'node:fs'
import path from 'node:path'
import { config } from '../src/config.js'
import { query } from '../src/db/query.js'
import { normalizeProjectStatus } from '../src/lib/projectStatus.js'
import { isPathInside } from '../src/lib/safePath.js'

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const flagVal = (name, dflt) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const APPLY = flag('apply')
const QUARANTINE = flagVal('quarantine', null)
const REPORT = flagVal('report', null)
const MIN_AGE_DAYS = Number(flagVal('min-age-days', 7))
const RETENTION_DAYS = Number(flagVal('retention-days', config.projectRetentionDays || 30))
if (APPLY && !QUARANTINE) {
  console.error('[cleanup-storage] --apply bắt buộc kèm --quarantine <dir> (chỉ di chuyển, không xóa thẳng).')
  process.exit(2)
}

const storageDir = config.storageDir
const now = Date.now()
const minAgeMs = MIN_AGE_DAYS * 86400000
const retentionMs = RETENTION_DAYS * 86400000
const toPosix = (p) => p.split(path.sep).join('/')
const relOf = (abs) => toPosix(path.relative(storageDir, abs))

function normalizeKey(raw) {
  if (!raw || typeof raw !== 'string') return null
  let k = raw.trim().replace(/\\/g, '/')
  if (!k || /^https?:\/\//i.test(k) || k.startsWith('cloudinary:')) return null
  if (k.startsWith('/storage/')) k = k.slice('/storage/'.length)
  else if (k.startsWith('storage/')) k = k.slice('storage/'.length)
  return k.replace(/^\.\//, '')
}

function walkFiles(rootDir) {
  const out = []
  const stack = [rootDir]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (_) { continue }
    for (const e of entries) {
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) stack.push(abs)
      else if (e.isFile()) {
        try {
          const st = fs.statSync(abs)
          out.push({ abs, rel: relOf(abs), size: st.size, mtimeMs: st.mtimeMs })
        } catch (_) {}
      }
    }
  }
  return out
}

async function safeQuery(sql, params = []) {
  try { return await query(sql, params) } catch (_) { return null }
}

// --- Tập hợp khóa đang được DB tham chiếu (mirror REF_COLUMNS trong projectCleanup.js + các nguồn chuẩn khác) ---
const REF_COLUMNS = [
  ['projects', 'source_video_key'],
  ['projects', 'template_video_key'],
  ['projects', 'script_key'],
  ['assets', 'storage_key'],
  ['scenes', 'thumbnail_key'],
  ['audios', 'storage_key'],
  ['subtitles', 'storage_key'],
  ['outputs', 'storage_key'],
  ['outputs', 'thumbnail_key'],
  ['upload_sessions', 'storage_key'],
  ['script_uploads', 'storage_key'],
]
const referenced = new Set()
for (const [table, col] of REF_COLUMNS) {
  const rows = await safeQuery(`SELECT ${col} AS k FROM ${table} WHERE ${col} IS NOT NULL`)
  for (const r of rows || []) { const k = normalizeKey(r.k); if (k) referenced.add(k) }
}
// assets.meta có thể chứa previewKey (tham chiếu phụ, xem runner.js)
{
  const rows = await safeQuery(`SELECT meta FROM assets WHERE meta IS NOT NULL`)
  for (const r of rows || []) {
    let meta = r.meta
    if (typeof meta === 'string') { try { meta = JSON.parse(meta) } catch (_) { meta = null } }
    for (const field of ['previewKey', 'storageKey', 'storage_key', 'thumbnailKey']) {
      const k = normalizeKey(meta?.[field]); if (k) referenced.add(k)
    }
  }
}

// --- Projects trong DB ---
const projColsRes = await safeQuery(
  `SELECT column_name FROM information_schema.columns WHERE table_name = 'projects' AND table_schema = 'public'`
)
const projCols = new Set((projColsRes || []).map((r) => r.column_name))
const dateColCandidates = ['expires_at', 'completed_at', 'finished_at', 'updated_date', 'created_date', 'updated_at', 'created_at']
const dateCols = dateColCandidates.filter((c) => projCols.has(c))
const projRows = await safeQuery(`SELECT id, status${dateCols.length ? ', ' + dateCols.join(', ') : ''} FROM projects`) || []
const projects = new Map()
const statusCounts = {}
for (const r of projRows) {
  const status = normalizeProjectStatus(String(r.status || ''))
  statusCounts[status] = (statusCounts[status] || 0) + 1
  let refMs = 0
  for (const c of dateCols) {
    const t = r[c] ? new Date(r[c]).getTime() : NaN
    if (!Number.isNaN(t)) refMs = Math.max(refMs, t)
  }
  projects.set(String(r.id), { status, refMs, expiresMs: r.expires_at ? new Date(r.expires_at).getTime() : NaN })
}
const TERMINAL = new Set(['completed', 'failed', 'cancelled'])

// --- Quét đĩa ---
const candidates = [] // {category, abs, rel, size, mtimeMs}
const skippedRecent = { count: 0, size: 0 }
function consider(entry, category) {
  if (now - entry.mtimeMs < minAgeMs) { skippedRecent.count++; skippedRecent.size += entry.size; return }
  candidates.push({ category, abs: entry.abs, rel: entry.rel, size: entry.size, mtimeMs: entry.mtimeMs })
}

// 1) uploads/ + outputs/: file không được tham chiếu
for (const sub of ['uploads', 'outputs']) {
  const root = path.join(storageDir, sub)
  if (!fs.existsSync(root)) continue
  for (const f of walkFiles(root)) {
    if (referenced.has(f.rel)) continue
    consider(f, `orphan-${sub}`)
  }
}

// 2) projects/<id>/: thư mục không có trong DB (rác test) -> nguyên thư mục; project trong DB -> file trung gian không tham chiếu
const INTERMEDIATE_BASENAMES = new Set(['source_norm.wav', 'voice_vol_test.wav', 'final.mp4', 'final.mkv', 'masked.mp4', 'burned.mp4', 'dub_track.wav'])
const INTERMEDIATE_DIRS = new Set(['audio_segments', 'mask_frames', 'tmp', 'frames', 'thumbs', 'audios'])
const projectsRoot = path.join(storageDir, 'projects')
if (fs.existsSync(projectsRoot)) {
  for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dirAbs = path.join(projectsRoot, entry.name)
    const files = walkFiles(dirAbs)
    const prefix = `projects/${entry.name}/`
    if (!projects.has(entry.name)) {
      // Mồ côi toàn thư mục: vẫn giữ nếu bất kỳ file nào bên trong đang được tham chiếu
      if (files.some((f) => referenced.has(f.rel))) continue
      const maxMtime = files.reduce((m, f) => Math.max(m, f.mtimeMs), 0)
      const totalSize = files.reduce((s, f) => s + f.size, 0)
      if (now - maxMtime < minAgeMs) { skippedRecent.count += files.length; skippedRecent.size += totalSize; continue }
      candidates.push({ category: 'orphan-project-dir', abs: dirAbs, rel: toPosix(`projects/${entry.name}`), size: totalSize, mtimeMs: maxMtime, files: files.length })
      continue
    }
    const proj = projects.get(entry.name)
    if (!TERMINAL.has(proj.status)) continue
    if (!(proj.refMs > 0 && now - proj.refMs > retentionMs)) continue
    for (const f of files) {
      if (referenced.has(f.rel)) continue
      const parts = f.rel.split('/')
      const base = parts[parts.length - 1]
      const isIntermediate = (parts.length === 3 && INTERMEDIATE_BASENAMES.has(base)) || (parts.length >= 4 && INTERMEDIATE_DIRS.has(parts[2]))
      if (!isIntermediate) continue
      consider(f, 'intermediate-terminal-project')
    }
  }
}

// 3) tmp/: mục cũ hơn ngưỡng, trừ upload_sessions/legacy_uploads (do resumable service quản lý)
const tmpRoot = path.join(storageDir, 'tmp')
if (fs.existsSync(tmpRoot)) {
  for (const entry of fs.readdirSync(tmpRoot, { withFileTypes: true })) {
    if (entry.name === 'upload_sessions' || entry.name === 'legacy_uploads') continue
    const abs = path.join(tmpRoot, entry.name)
    const files = entry.isFile()
      ? (() => { try { const st = fs.statSync(abs); return [{ abs, rel: relOf(abs), size: st.size, mtimeMs: st.mtimeMs }] } catch (_) { return [] } })()
      : walkFiles(abs)
    if (!files.length) continue
    const maxMtime = files.reduce((m, f) => Math.max(m, f.mtimeMs), 0)
    if (now - maxMtime < minAgeMs) { skippedRecent.count += files.length; continue }
    const totalSize = files.reduce((s, f) => s + f.size, 0)
    candidates.push({ category: 'tmp-expired', abs, rel: relOf(abs), size: totalSize, mtimeMs: maxMtime, files: files.length })
  }
}

// --- Báo cáo ---
const byCategory = {}
for (const c of candidates) {
  byCategory[c.category] ||= { count: 0, size: 0 }
  byCategory[c.category].count++
  byCategory[c.category].size += c.size
}
const totalSize = candidates.reduce((s, c) => s + c.size, 0)
const mb = (n) => Math.round((n / 1048576) * 10) / 10
let referencedMissing = 0
for (const k of referenced) {
  if (!/^https?:/i.test(k) && !fs.existsSync(path.join(storageDir, k))) referencedMissing++
}
const summary = {
  generatedAt: new Date(now).toISOString(),
  mode: APPLY ? 'apply-quarantine' : 'dry-run',
  storageDir,
  projectsInDb: projects.size,
  projectsByStatus: statusCounts,
  referencedKeys: referenced.size,
  referencedKeysMissingOnDisk: referencedMissing,
  minAgeDays: MIN_AGE_DAYS,
  retentionDays: RETENTION_DAYS,
  candidatesByCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, { count: v.count, sizeMB: mb(v.size) }])),
  candidateTotalMB: mb(totalSize),
  skippedTooRecent: { count: skippedRecent.count, sizeMB: mb(skippedRecent.size) },
}
console.log(JSON.stringify({ event: 'storage_cleanup_inventory', ...summary }, null, 2))
console.log('--- Ứng viên lớn nhất ---')
for (const c of [...candidates].sort((a, b) => b.size - a.size).slice(0, 25)) {
  console.log(`${mb(c.size)} MB\t${c.category}\t${c.rel}`)
}
if (REPORT) {
  fs.writeFileSync(path.resolve(REPORT), JSON.stringify({ summary, candidates }, null, 2))
  console.log(`[cleanup-storage] Đã ghi báo cáo: ${path.resolve(REPORT)}`)
}

// --- Áp dụng: chỉ di chuyển vào quarantine, ghi manifest để quay ngược ---
if (APPLY) {
  const qRoot = path.resolve(QUARANTINE)
  if (isPathInside(storageDir, qRoot)) {
    console.error('[cleanup-storage] Thư mục quarantine không được nằm trong storage.')
    process.exit(2)
  }
  fs.mkdirSync(qRoot, { recursive: true })
  const manifest = []
  let moved = 0
  for (const c of candidates) {
    if (!isPathInside(storageDir, c.abs)) continue
    const dest = path.join(qRoot, c.rel)
    if (!isPathInside(qRoot, dest)) continue
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.renameSync(c.abs, dest)
      manifest.push({ category: c.category, from: c.abs, to: dest, size: c.size })
      moved++
    } catch (err) {
      console.error(`[cleanup-storage] Không di chuyển được ${c.rel}: ${err.message}`)
    }
  }
  const manifestPath = path.join(qRoot, '_manifest.json')
  fs.writeFileSync(manifestPath, JSON.stringify({ movedAt: new Date().toISOString(), entries: manifest }, null, 2))
  console.log(JSON.stringify({ event: 'storage_cleanup_quarantined', moved, manifest: manifestPath }))
}
process.exit(0)
