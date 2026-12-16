import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const { initSchema } = await import('../src/db/schema.js')
const { insert, query, queryOne, run } = await import('../src/db/query.js')
const { projectDir, ensureDir, resolveStorageKey } = await import('../src/pipeline/context.js')
const { config } = await import('../src/config.js')
const { stagesForProject } = await import('../src/pipeline/runner.js')
const {
  parseThreadsCount, splitPostSentences, pickHighlightThread, normalizeTtsText,
  normalizeThreadsUrl, buildCardStates, buildSpeechUnits, renderCardImages,
  renderSheetImage, listTemplateLibrary, chooseMeme,
} = await import('../src/services/threadsService.js')
const { ensureDefaultTracks, saveUploadedAsset } = await import('../src/services/composerService.js')
const { composerTts, layoutUnits } = await import('../src/pipeline/stages/composerTts.js')
const { composerIngest } = await import('../src/pipeline/stages/composerIngest.js')
const { composerPrepare } = await import('../src/pipeline/stages/composerPrepare.js')
const { composerRender } = await import('../src/pipeline/stages/composerRender.js')
const { probe } = await import('../src/media/ffmpeg.js')

const ts = Date.now()
console.log('=== Threads Template (MEDIA_COMPOSER.*) Tests ===\n')

// 1. Pure helpers
{
  console.log('--- 1. Pure helpers ---')
  assert.equal(parseThreadsCount('897'), 897)
  assert.equal(parseThreadsCount('2,3K'), 2300)
  assert.equal(parseThreadsCount('1.234'), 1234)
  assert.equal(parseThreadsCount('6.457'), 6457)
  assert.equal(parseThreadsCount('2K'), 2000)
  assert.equal(parseThreadsCount(null), null)
  assert.equal(parseThreadsCount('abc'), null)

  assert.equal(normalizeThreadsUrl('threads.net/t/AbC'), 'https://threads.net/t/AbC')
  assert.throws(() => normalizeThreadsUrl('https://example.com/t/x'))
  assert.throws(() => normalizeThreadsUrl(''))

  const parts = splitPostSentences('Bài học quý giá nhất khi ta sử dụng mxh là gì?:\nCmt nhớ dùng đúng chính tả')
  assert.equal(parts.length, 2)
  assert.deepEqual(
    splitPostSentences('Đi thi ielts speaking tự tin nói một tràng, giám khảo cười cười. Ra band 5.5'),
    ['Đi thi ielts speaking tự tin nói một tràng, giám khảo cười cười.', 'Ra band 5.5']
  )

  assert.equal(normalizeTtsText('Bài học khi dùng mxh là gì'), 'Bài học khi dùng mạng xã hội là gì.')
  assert.equal(normalizeTtsText('sao gà k cay vậy'), 'sao gà không cay vậy.')

  const post = { author: 'thidiemmuoi', contentX: 40 }
  const replies = [
    { author: 'lucky', text: 'sao gà sốt bay của con jolibe k cay xíu nào vậy', likes: 897, contentX: 40, index: 1 },
    { author: 'fan', text: 'nó bay thì sao cay được bạn', likes: 2184, contentX: 120, index: 2 },
    { author: 'khac', text: 'hay quá', likes: 3000, contentX: 40, index: 3 },
  ]
  const hl = pickHighlightThread(post, replies)
  // Cấp 1 nhiều tim nhất là 'khac' (3000) theo thứ tự DOM trước reply lồng của lucky?
  // Quy tắc: comment = top-level nhiều tim nhất; reply lồng là reply sau comment đó.
  assert.ok(hl.comment, 'has comment')
  if (hl.comment.author === 'lucky') {
    assert.equal(hl.reply?.author, 'fan')
    assert.equal(hl.replyIsNested, true)
  }

  // Trường hợp mẫu gốc: không có top-level nào hơn lucky
  const hl2 = pickHighlightThread(post, replies.slice(0, 2))
  assert.equal(hl2.comment.author, 'lucky')
  assert.equal(hl2.reply.author, 'fan')
  assert.equal(hl2.replyIsNested, true)

  const states = buildCardStates(
    { author: 'a', text: 'Câu một?\nCâu hai', likes: 2300, commentCount: 6, repostCount: 204, shareCount: 151 },
    hl2
  )
  assert.equal(states.sentences.length, 2)
  assert.equal(states.states.length, 4, '2 câu + comment + reply = 4 trạng thái thẻ')
  assert.equal(states.states[3].showFooter, true)

  const laid = layoutUnits([{ durationSec: 2 }, { durationSec: 3 }, { durationSec: 1 }], 0.5)
  assert.deepEqual(laid.map((u) => u.startAtSec), [0, 2.5, 6])
  assert.equal(laid[2].endAtSec, 7)

  const units = buildSpeechUnits({
    sentences: ['A?', 'B'], sentenceCount: 2,
    comment: { text: 'c1' }, reply: { text: 'r1' },
    meme: { caption: 'cap', commentText: 'mc' },
  })
  assert.deepEqual(units.map((u) => u.key), ['post-0', 'post-1', 'comment', 'reply', 'meme-caption', 'meme-comment'])
  assert.equal(units[3].visual.stateIndex, 3)
}

// 2. Stage list conditional
{
  console.log('--- 2. Conditional stages ---')
  assert.deepEqual(
    stagesForProject({ mode: 'MEDIA_COMPOSER', params: '{}' }),
    ['composer.ingest', 'composer.prepare', 'composer.render']
  )
  assert.deepEqual(
    stagesForProject({ mode: 'MEDIA_COMPOSER', params: JSON.stringify({ threadsUrl: 'https://www.threads.net/t/x' }) }),
    ['composer.fetch', 'composer.tts', 'composer.ingest', 'composer.prepare', 'composer.render']
  )
  assert.deepEqual(
    stagesForProject({ mode: 'MEDIA_COMPOSER', params: { threadsUrl: 'https://threads.com/@u/post/x' } }),
    ['composer.fetch', 'composer.tts', 'composer.ingest', 'composer.prepare', 'composer.render']
  )
}

// 3. Integration: fake fetch (render thẻ thật) -> tts thật -> ingest/prepare/render
await initSchema()
const libDir = path.join(config.storageDir, 'templates', `threads-test-${ts}`)
const ff = (args) => execFileSync('ffmpeg', ['-y', ...args], { stdio: 'ignore' })
let projectId = null
try {
  console.log('--- 3. Integration pipeline (360x640, edge_tts thật) ---')
  for (const sub of ['background', 'bgm', 'sfx', 'memes', 'reactions']) ensureDir(path.join(libDir, sub))
  ff(['-f', 'lavfi', '-i', 'color=c=orange:s=360x640:d=2', '-r', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', path.join(libDir, 'background', 'parkour.mp4')])
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=30', '-c:a', 'libmp3lame', path.join(libDir, 'bgm', 'music.mp3')])
  ff(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.2', '-c:a', 'pcm_s16le', path.join(libDir, 'sfx', 'pop.wav')])
  ff(['-f', 'lavfi', '-i', 'color=c=yellow:s=800x450:d=0.04', '-frames:v', '1', path.join(libDir, 'memes', 'meme1.png')])
  fs.writeFileSync(path.join(libDir, 'memes', 'manifest.json'), JSON.stringify([
    { image: 'meme1.png', caption: 'Bản lĩnh lớn lắm', commentAuthor: 'lucgayluclet', commentText: 'Rồi tự luận ai làm', commentLikes: 6457, commentCount: 2646 },
  ]))
  ff(['-f', 'lavfi', '-i', 'color=c=red:s=360x360:d=2', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(libDir, 'reactions', 'react.mp4')])

  const userId = `user-threads-tpl-${ts}`
  await insert('users', { id: userId, email: `threads-tpl-${ts}@test.local`, role: 'user', password: 'hash' })
  projectId = `proj-threads-tpl-${ts}`
  await insert('projects', {
    id: projectId, user_id: userId, title: 'Threads Template Test', mode: 'MEDIA_COMPOSER',
    status: 'queued', aspect_ratio: '9:16',
    params: JSON.stringify({
      threadsUrl: 'https://www.threads.net/t/test', template: 'threads-parkour',
      voiceProvider: 'edge_tts', voiceId: 'vi-VN-NamMinhNeural', width: 360, height: 640,
    }),
  })
  await ensureDefaultTracks(projectId)
  const project = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId])
  const assetsDir = ensureDir(path.join(projectDir(projectId), 'assets'))

  // Fake fetch: dùng đúng hàm render thẻ/sheet + đăng ký thư viện như composerFetch,
  // chỉ thay bước trích xuất trình duyệt bằng dữ liệu mẫu của video gốc.
  const library = listTemplateLibrary(libDir)
  assert.ok(library.background && library.bgm && library.sfx, 'library found')
  const meme = chooseMeme(library.memes, projectId)
  assert.ok(meme?.caption, 'meme from manifest')
  const post = {
    author: 'thidiemmuoi', timeText: '1 ngày',
    text: 'Bài học quý giá nhất khi ta sử dụng mxh là gì?:\nCmt nhớ dùng đúng chính tả',
    likes: 2300, commentCount: 6, repostCount: 204, shareCount: 151,
  }
  const hl = pickHighlightThread({ author: post.author, contentX: 40 }, [
    { author: 'lucky', text: 'sao gà sốt bay của con jolibe k cay xíu nào vậy', likes: 897, timeText: '4-9', contentX: 40, index: 1 },
    { author: 'fan', text: 'nó bay thì sao cay được bạn', likes: 2184, timeText: '4-19', contentX: 120, index: 2 },
  ])
  const { sentences, states, sentenceStateCount } = buildCardStates(post, hl)
  console.log('--- media + project created, rendering cards ---')
  const reg = (sourcePath, name, kind, mimeType = null) =>
    saveUploadedAsset({ projectId, userId, file: null, sourcePath, name, kind, mimeType }).then((r) => r.id)
  const cardBuffers = await renderCardImages(states, post, {})
  console.log(`--- cards rendered (${cardBuffers.length}), registering assets ---`)
  const cardAssetIds = []
  for (let i = 0; i < cardBuffers.length; i++) {
    const f = path.join(assetsDir, `threads_card_${i}.png`)
    fs.writeFileSync(f, cardBuffers[i])
    cardAssetIds.push(await reg(f, `Thẻ Threads ${i + 1}`, 'image', 'image/png'))
  }
  const sheetBuf = await renderSheetImage({ commentAuthor: meme.commentAuthor, commentText: meme.commentText, commentLikes: meme.commentLikes, commentCount: meme.commentCount, avatarDataUri: null })
  const sheetFile = path.join(assetsDir, 'threads_sheet.png')
  fs.writeFileSync(sheetFile, sheetBuf)
  const plan = {
    source: 'threads', url: 'https://www.threads.net/t/test', sentences, sentenceCount: sentenceStateCount,
    post, comment: hl.comment, reply: hl.reply, cardAssetIds,
    backgroundAssetId: await reg(library.background, 'Nền parkour mẫu', 'background'),
    bgmAssetId: await reg(library.bgm, 'Nhạc nền mẫu', 'music'),
    sfxAssetId: await reg(library.sfx, 'SFX pop mẫu', 'sfx'),
    sfxDurationSec: 0.2,
    meme: {
      imageAssetId: await reg(meme.imagePath, 'Meme meme1.png', 'image'),
      caption: meme.caption, commentText: meme.commentText,
      sheetAssetId: await reg(sheetFile, 'Sheet bình luận meme', 'image', 'image/png'),
    },
    reaction: { assetId: await reg(library.reactions[0], 'Reaction react.mp4', 'video'), durationSec: 2 },
  }
  const params = { ...JSON.parse(project.params), threadsPlan: plan }
  await run('UPDATE projects SET params = ? WHERE id = ?', [JSON.stringify(params), projectId])

  console.log('--- fake fetch done, running composerTts (edge_tts thật) ---')
  const ttsRes = await composerTts({ project, setProgress: (p) => console.log(`tts progress=${p}`) })
  assert.equal(ttsRes.units, 6, '6 speech units (2 câu + comment + reply + meme caption + meme comment)')
  assert.ok(ttsRes.totalDuration > 8, `total duration ${ttsRes.totalDuration}`)
  console.log(`--- tts done total=${ttsRes.totalDuration}s, running ingest ---`)

  const ingestRes = await composerIngest({ project, setProgress: () => {} })
  assert.ok(ingestRes.clipsCount >= 14, `ingest clips ${ingestRes.clipsCount}`)
  console.log('--- ingest done, running prepare ---')
  await composerPrepare({ project, setProgress: () => {} })
  console.log('--- prepare done, running render ---')
  const renderRes = await composerRender({ project, setProgress: (p) => console.log(`render progress=${p}`) })
  console.log('--- render done ---')
  assert.equal(renderRes.width, 360)
  assert.equal(renderRes.height, 640)
  assert.ok(renderRes.durationSec > 8, `render duration ${renderRes.durationSec}`)
  assert.ok(
    Math.abs(renderRes.durationSec - ttsRes.totalDuration) < 1.5,
    `render duration ${renderRes.durationSec} must match planned total ${ttsRes.totalDuration} (out_sec semantics)`
  )

  const outAbs = resolveStorageKey(renderRes.storageKey)
  const info = await probe(outAbs)
  assert.ok(info.width === 360 && info.height === 640, 'probe output dims')
  assert.ok(info.hasAudio !== false, 'output has audio')

  const clips = await query('SELECT clip_type, COUNT(*)::int AS c FROM timeline_clips WHERE project_id = ? GROUP BY clip_type', [projectId])
  const byType = Object.fromEntries(clips.map((c) => [c.clip_type, c.c]))
  assert.equal(byType.voiceover, 6)
  assert.equal(byType.sfx, 6)
  assert.equal(byType.background, 1)
  assert.equal(byType.music, 1)
  assert.equal(byType.video, 1)
  console.log(`PASS integration: duration=${renderRes.durationSec}s clips=${JSON.stringify(byType)}`)
} finally {
  if (projectId) console.log(`project=${projectId} (giữ lại trong DB test như các test Composer khác)`)
  try { fs.rmSync(libDir, { recursive: true, force: true }) } catch (_) {}
}
console.log('\n=== Threads Template Tests PASSED ===')
// Redis/DB pool giữ event loop mở khiến tiến trình không tự thoát khi chạy trực tiếp.
process.exit(0)
