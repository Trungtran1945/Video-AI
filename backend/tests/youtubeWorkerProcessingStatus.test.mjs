import assert from 'node:assert/strict'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-youtube-worker-status'

const { initSchema } = await import('../src/db/schema.js')
const { insert, queryOne, run } = await import('../src/db/query.js')
const { encrypt } = await import('../src/lib/crypto.js')
const { runYoutubeUploadTick } = await import('../src/queue/workers/youtubeUploadWorker.js')

await initSchema()

console.log('=== youtubeWorkerProcessingStatus.test.mjs ===')

const user = { id: 'yt-worker-user', email: 'yt-worker@test.local', role: 'user', password: 'test' }
await run('DELETE FROM youtube_uploads WHERE id = ?', ['yt-worker-upload'])
await run('DELETE FROM outputs WHERE id = ?', ['yt-worker-output'])
await run('DELETE FROM projects WHERE id = ?', ['yt-worker-proj'])
await run('DELETE FROM youtube_accounts WHERE id = ?', ['yt-worker-account'])
await run('DELETE FROM users WHERE id = ?', [user.id])
await insert('users', user)
await insert('projects', {
  id: 'yt-worker-proj',
  user_id: user.id,
  mode: 'TRANSLATE_DUB',
  title: 'Worker status project',
  transcript_version: 1,
})
await insert('outputs', {
  id: 'yt-worker-output',
  project_id: 'yt-worker-proj',
  storage_key: 'projects/yt-worker-proj/final.mp4',
  status: 'success',
  transcript_version: 1,
})
await insert('youtube_accounts', {
  id: 'yt-worker-account',
  user_id: user.id,
  channel_id: 'UCworker',
  channel_title: 'Worker Channel',
  access_token_enc: encrypt('test-access-token'),
  refresh_token_enc: encrypt('test-refresh-token'),
  token_expires_at: new Date(Date.now() + 3600_000).toISOString(),
  scopes: 'https://www.googleapis.com/auth/youtube.upload',
  status: 'connected',
})

const uploadId = 'yt-worker-upload'
await insert('youtube_uploads', {
  id: uploadId,
  output_id: 'yt-worker-output',
  project_id: 'yt-worker-proj',
  account_id: 'yt-worker-account',
  title: 'Worker status test',
  privacy: 'private',
  status: 'processing',
  progress: 85,
  youtube_video_id: 'vid-worker-status',
  youtube_url: 'https://www.youtube.com/watch?v=vid-worker-status',
  processing_status: 'uploaded',
  processing_attempts: 0,
  attempts: 1,
  next_retry_at: new Date(Date.now() - 1000).toISOString(),
  created_date: new Date(Date.now() - 60_000).toISOString(),
})

const fakeClient = {
  fetchVideoStatus: async () => ({ status: { uploadStatus: 'processing' } }),
}

const nowMs = Date.now()
await runYoutubeUploadTick({ client: fakeClient, now: () => nowMs, limit: 1 })

const row = await queryOne('SELECT status, processing_attempts FROM youtube_uploads WHERE id = ?', [uploadId])
assert.equal(row.status, 'processing', 'claimed processing upload keeps status=processing')
assert.equal(row.processing_attempts, 1, 'processing poll counter advances')

await run('DELETE FROM youtube_uploads WHERE id = ?', [uploadId])
await run('DELETE FROM outputs WHERE id = ?', ['yt-worker-output'])
await run('DELETE FROM projects WHERE id = ?', ['yt-worker-proj'])
await run('DELETE FROM youtube_accounts WHERE id = ?', ['yt-worker-account'])
await run('DELETE FROM users WHERE id = ?', [user.id])

console.log('PASS: processing upload survives claim')
