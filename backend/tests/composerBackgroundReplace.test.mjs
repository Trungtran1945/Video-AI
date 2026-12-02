import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-composer-bg-replace-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.NODE_ENV = 'test'

const { initSchema } = await import('../src/db/schema.js')
const { insert, query, queryOne, withTransaction } = await import('../src/db/query.js')
const { ensureDefaultTracks, saveUploadedAsset, saveTimeline } = (await import('../src/services/composerService.js')).default
const { composerIngest } = await import('../src/pipeline/stages/composerIngest.js')
const { composerRender } = await import('../src/pipeline/stages/composerRender.js')
const { resolveStorageKey } = await import('../src/pipeline/context.js')
const { connection } = await import('../src/queue/connection.js')

await initSchema()
try { connection.disconnect() } catch (_) {}

// Regression: after the old background asset is deleted (which cascades its
// timeline clip away), re-running the pipeline must adopt the new background
// asset so it actually appears in the rendered video.
const testUser = { id: 'user-bg-replace-1', email: 'bg-replace@test.local', role: 'user' }
await query('DELETE FROM projects WHERE user_id = ?', [testUser.id])
await query('DELETE FROM users WHERE id = ?', [testUser.id])
await insert('users', { id: testUser.id, email: testUser.email, role: 'user', password: 'hash' })

const pId = 'proj-composer-bg-replace-1'
const assetsDir = path.join(tmpRoot, 'storage', 'projects', pId, 'assets')
fs.mkdirSync(assetsDir, { recursive: true })

function cornerPixel(videoAbs) {
  const ppm = execFileSync('ffmpeg', [
    '-v', 'error', '-i', videoAbs, '-frames:v', '1',
    '-f', 'image2pipe', '-vcodec', 'ppm', '-',
  ], { maxBuffer: 4 * 1024 * 1024 })
  const header = ppm.subarray(0, 100).toString('latin1')
  const match = header.match(/^P6\s+(\d+)\s+(\d+)\s+255\s/)
  if (!match) throw new Error(`unexpected PPM header: ${header.slice(0, 40)}`)
  const width = Number(match[1])
  const offset = Buffer.byteLength(match[0], 'latin1') + (8 * width + 8) * 3
  return Array.from(ppm.subarray(offset, offset + 3))
}

try {
  await insert('projects', {
    id: pId,
    user_id: testUser.id,
    title: 'Background replace regression',
    mode: 'MEDIA_COMPOSER',
    status: 'queued',
    aspect_ratio: '16:9',
    params: JSON.stringify({ width: 640, height: 360, fps: 30, defaultBackground: '#0F1117' }),
  })
  const tracks = await ensureDefaultTracks(pId)
  const trackMap = new Map(tracks.map((t) => [t.track_type, t]))

  const oldBgPath = path.join(assetsDir, 'old-bg.png')
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=1', '-update', '1', '-frames:v', '1', oldBgPath])
  const newBgPath = path.join(assetsDir, 'new-bg.png')
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=green:s=640x360:d=1', '-update', '1', '-frames:v', '1', newBgPath])
  const contentPath = path.join(assetsDir, 'content.png')
  execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=1', '-update', '1', '-frames:v', '1', contentPath])

  const saveAsset = (filePath, name, kind) => saveUploadedAsset({
    projectId: pId,
    userId: testUser.id,
    file: { path: filePath, originalname: name, mimetype: 'image/png' },
    kind,
  })
  const oldBg = await saveAsset(oldBgPath, 'old-bg.png', 'background')
  const newBg = await saveAsset(newBgPath, 'new-bg.png', 'background')
  const content = await saveAsset(contentPath, 'content.png', 'image')

  await saveTimeline({
    projectId: pId,
    tracks,
    clips: [
      { id: 'bg-old', track_id: trackMap.get('background').id, clip_type: 'background', asset_id: oldBg.id, start_at_sec: 0, duration: 3, meta: { fit: 'cover' } },
      { id: 'content-1', track_id: trackMap.get('image').id, clip_type: 'image', asset_id: content.id, start_at_sec: 0, duration: 3, meta: { fit: 'contain' } },
    ],
  })

  // Same cascade as DELETE /projects/:id/assets/:assetId.
  await withTransaction(async (tx) => {
    await tx.run('DELETE FROM timeline_clips WHERE (asset_id = ? OR voice_audio_id = ?) AND project_id = ?', [oldBg.id, oldBg.id, pId])
    await tx.run('DELETE FROM audios WHERE id = ? AND project_id = ?', [oldBg.id, pId])
    await tx.run('DELETE FROM assets WHERE id = ? AND project_id = ?', [oldBg.id, pId])
  })
  assert.equal((await query('SELECT id FROM timeline_clips WHERE project_id = ? AND clip_type = ?', [pId, 'background'])).length, 0)

  const projectRow = await queryOne('SELECT * FROM projects WHERE id = ?', [pId])
  await composerIngest({ project: projectRow })

  const bgClips = await query('SELECT * FROM timeline_clips WHERE project_id = ? AND clip_type = ?', [pId, 'background'])
  assert.equal(bgClips.length, 1, 'ingest restores a background clip after the old asset is deleted')
  assert.equal(bgClips[0].asset_id, newBg.id, 'restored clip references the newly added background asset')

  const render = await composerRender({ project: await queryOne('SELECT * FROM projects WHERE id = ?', [pId]) })
  const rendered = resolveStorageKey(render.storageKey)
  assert.ok(fs.existsSync(rendered), 'rendered output exists')
  const pixel = cornerPixel(rendered)
  assert.ok(pixel[1] > 120 && pixel[0] < 80 && pixel[2] < 80, `new background pixels appear in output (got rgb=${pixel.join(',')})`)

  console.log('PASS: deleted background is replaced on re-run and reaches rendered output')
} finally {
  await query('DELETE FROM projects WHERE id = ?', [pId])
  await query('DELETE FROM users WHERE id = ?', [testUser.id])
  try { connection.disconnect() } catch (_) {}
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch (_) {}
}
