import assert from 'node:assert/strict'
import fs from 'node:fs'

const { YOUTUBE_UPLOAD_LIMITS, runYoutubeUploadTick } = await import('../src/queue/workers/youtubeUploadWorker.js')

console.log('=== youtubeLongUpload.test.mjs ===')
assert.equal(YOUTUBE_UPLOAD_LIMITS.chunkTimeoutMs, 300000, 'chunk timeout default 300s')
assert.equal(YOUTUBE_UPLOAD_LIMITS.maxProcessingPolls, 480, 'processing poll budget 4h')
assert.equal(YOUTUBE_UPLOAD_LIMITS.pollIntervalMs, 30000, 'poll interval unchanged')
console.log('PASS: long-upload limits')

const { initSchema } = await import('../src/db/schema.js')
const { insert, queryOne, run } = await import('../src/db/query.js')
const { encrypt } = await import('../src/lib/crypto.js')
await initSchema()

const user = { id: 'yt-long-user', email: 'yt-long@test.local', role: 'user', password: 'test' }
await run('DELETE FROM youtube_uploads WHERE id = ?', ['yt-long-upload'])
await run('DELETE FROM outputs WHERE id = ?', ['yt-long-output'])
await run('DELETE FROM projects WHERE id = ?', ['yt-long-proj'])
await run('DELETE FROM youtube_accounts WHERE id = ?', ['yt-long-account'])
await run('DELETE FROM users WHERE id = ?', [user.id])

await insert('users', user)
await insert('projects', {
  id: 'yt-long-proj', user_id: user.id, mode: 'TRANSLATE_DUB', title: 'Long upload', transcript_version: 1,
})
await insert('outputs', {
  id: 'yt-long-output', project_id: 'yt-long-proj',
  storage_key: 'projects/yt-long-proj/final.mp4', status: 'success', transcript_version: 1,
})
await insert('youtube_accounts', {
  id: 'yt-long-account', user_id: user.id, channel_id: 'UClong', channel_title: 'Long',
  access_token_enc: encrypt('token'), refresh_token_enc: encrypt('refresh'),
  token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
  scopes: 'https://www.googleapis.com/auth/youtube.upload', status: 'connected',
})
await insert('youtube_uploads', {
  id: 'yt-long-upload', output_id: 'yt-long-output', project_id: 'yt-long-proj',
  account_id: 'yt-long-account', title: 'Long', privacy: 'private', status: 'queued',
  progress: 5, next_retry_at: new Date(Date.now() - 1000).toISOString(),
  created_date: new Date(Date.now() - 60_000).toISOString(),
})

const dir = 'storage/projects/yt-long-proj'
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(`${dir}/final.mp4`, Buffer.alloc(18 * 1024 * 1024, 7))

let clock = Date.now()
let leaseAtLastChunk = null
const fakeClient = {
  initiateResumableUpload: async () => 'https://upload.example/session',
  queryUploadStatus: async () => ({ status: 308, complete: false, video: null, range: 'bytes=0-0' }),
  uploadChunk: async ({ start, end, total }) => {
    clock += 6 * 60 * 1000 // 6 phút/chunk → vượt lease 10 phút sau 2 chunk
    if (end >= total - 1) {
      const snap = await queryOne('SELECT lease_expires_at FROM youtube_uploads WHERE id = ?', ['yt-long-upload'])
      leaseAtLastChunk = snap.lease_expires_at
      return { status: 201, complete: true, video: { id: 'vid-long' }, range: null }
    }
    return { status: 308, complete: false, video: null, range: `bytes=${start}-${end}` }
  },
  fetchVideoStatus: async () => ({ status: { uploadStatus: 'processing' } }),
  setThumbnail: async () => {},
}

await runYoutubeUploadTick({ client: fakeClient, now: () => clock, limit: 1 })
const row = await queryOne('SELECT status, bytes_sent FROM youtube_uploads WHERE id = ?', ['yt-long-upload'])
assert.ok(
  leaseAtLastChunk && new Date(leaseAtLastChunk).getTime() > clock,
  'lease renewed past now during 18MB upload (lease=' + leaseAtLastChunk + ')'
)
assert.equal(row.status, 'processing', 'long upload reaches processing, not stuck uploading')

await run('DELETE FROM youtube_uploads WHERE id = ?', ['yt-long-upload'])
await run('DELETE FROM outputs WHERE id = ?', ['yt-long-output'])
await run('DELETE FROM projects WHERE id = ?', ['yt-long-proj'])
await run('DELETE FROM youtube_accounts WHERE id = ?', ['yt-long-account'])
await run('DELETE FROM users WHERE id = ?', [user.id])
fs.rmSync(dir, { recursive: true, force: true })

console.log('PASS: lease renewed across long upload')
