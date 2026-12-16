// Retention sweep mở rộng:
// - project terminal cũ (kể cả expires_at NULL, dựa trên updated_at) được dọn file trung gian
//   source_norm.wav / voice_vol_test.wav / audio_segments / mask_frames CHƯA được DB tham chiếu
// - file được DB tham chiếu, final.mp4 và assets/ luôn giữ nguyên
// - project mới hoặc đang chạy không bị đụng tới
// Run: node backend/tests/cleanupRetentionIntermediates.test.mjs (hoặc qua scripts/run-tests.mjs)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-cleanup-retint-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.NODE_ENV = 'test'
process.env.PROJECT_RETENTION_DAYS = '30'

const { initSchema } = await import('../src/db/schema.js')
const { insert, run } = await import('../src/db/query.js')
const { processCleanup } = await import('../src/queue/workers/cleanupWorker.js')
const { connection } = await import('../src/queue/connection.js')
const { config } = await import('../src/config.js')

await initSchema()
try { connection.disconnect() } catch (_) {}

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }
const storageDir = config.storageDir
const p = (...parts) => path.join(storageDir, ...parts)
const write = (abs) => { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, 'x') }

const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
const nowIso = new Date().toISOString()

await insert('users', { id: 'retint-u', email: 'retint@test.local', password: 'x', role: 'user', name: '' })

// Project cũ đã completed, expires_at NULL (đường fallback theo updated_at)
await insert('projects', {
  id: 'retint-old', user_id: 'retint-u', mode: 'SUMMARY', title: 'old',
  status: 'completed', expires_at: null, updated_at: old, created_date: old,
})
write(p('projects', 'retint-old', 'source_norm.wav'))
write(p('projects', 'retint-old', 'voice_vol_test.wav'))
write(p('projects', 'retint-old', 'final.mp4'))
write(p('projects', 'retint-old', 'audio_segments', 'seg_orphan.wav'))
write(p('projects', 'retint-old', 'audio_segments', 'seg_ref.wav'))
write(p('projects', 'retint-old', 'mask_frames', 'm1.png'))
write(p('projects', 'retint-old', 'assets', 'keep.mp3'))
await insert('audios', {
  id: 'retint-audio1', project_id: 'retint-old', kind: 'tts',
  storage_key: 'projects/retint-old/audio_segments/seg_ref.wav',
})

// Project mới completed: không đủ tuổi lưu trữ
await insert('projects', {
  id: 'retint-recent', user_id: 'retint-u', mode: 'SUMMARY', title: 'recent',
  status: 'completed', expires_at: null, updated_at: nowIso, created_date: nowIso,
})
write(p('projects', 'retint-recent', 'source_norm.wav'))

// Project đang chạy dù cũ: không bao giờ đụng
await insert('projects', {
  id: 'retint-running', user_id: 'retint-u', mode: 'SUMMARY', title: 'running',
  status: 'running', expires_at: null, updated_at: old, created_date: old,
})
write(p('projects', 'retint-running', 'source_norm.wav'))

const r1 = await processCleanup({})
assert(r1.cleaned === 1, `chỉ project cũ đã kết thúc được dọn (got ${r1.cleaned})`)
assert(!fs.existsSync(p('projects', 'retint-old', 'source_norm.wav')), 'source_norm.wav của project cũ bị xóa')
assert(!fs.existsSync(p('projects', 'retint-old', 'voice_vol_test.wav')), 'voice_vol_test.wav của project cũ bị xóa')
assert(!fs.existsSync(p('projects', 'retint-old', 'audio_segments', 'seg_orphan.wav')), 'audio_segments chưa tham chiếu bị xóa')
assert(!fs.existsSync(p('projects', 'retint-old', 'mask_frames', 'm1.png')), 'mask_frames chưa tham chiếu bị xóa')
assert(fs.existsSync(p('projects', 'retint-old', 'audio_segments', 'seg_ref.wav')), 'audio_segments ĐANG được DB tham chiếu vẫn giữ')
assert(fs.existsSync(p('projects', 'retint-old', 'final.mp4')), 'final.mp4 (output) vẫn giữ')
assert(fs.existsSync(p('projects', 'retint-old', 'assets', 'keep.mp3')), 'assets/ vẫn giữ')
assert(fs.existsSync(p('projects', 'retint-recent', 'source_norm.wav')), 'project mới không bị đụng')
assert(fs.existsSync(p('projects', 'retint-running', 'source_norm.wav')), 'project đang chạy không bị đụng')

const r2 = await processCleanup({})
assert(r2.cleaned === 0, `sweep lần hai không đếm lại project đã dọn sạch (got ${r2.cleaned})`)

// cleanup
await run(`DELETE FROM audios WHERE project_id = ?`, ['retint-old'])
await run(`DELETE FROM projects WHERE user_id = ?`, ['retint-u'])
await run(`DELETE FROM users WHERE id = ?`, ['retint-u'])
fs.rmSync(tmpRoot, { recursive: true, force: true })
console.log(failures ? `\n${failures} FAILURES` : '\nALL PASS')
process.exit(failures === 0 ? 0 : 1)
