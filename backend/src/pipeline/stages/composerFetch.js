import fs from 'node:fs'
import path from 'node:path'
import { queryOne } from '../../db/query.js'
import { runProjectOwned, assertRunOwner } from '../../services/projectAdmission.js'
import { projectDir, ensureDir, parseJsonSafe } from '../context.js'
import { probe } from '../../media/ffmpeg.js'
import { saveUploadedAsset } from '../../services/composerService.js'
import { config } from '../../config.js'
import {
  normalizeThreadsUrl, extractThreadsPost, pickHighlightThread, buildCardStates,
  renderCardImages, renderSheetImage, fetchAvatarDataUri,
  resolveTemplateDir, listTemplateLibrary, chooseMeme,
} from '../../services/threadsService.js'

async function registerFile({ project, sourcePath, name, kind, orderIndex = 0, mimeType = null }) {
  // File mẫu ngoài storageDir (vd docs/.../templates) phải sao vào thư viện của project trước,
  // vì saveUploadedAsset chỉ chấp nhận đường dẫn trong storage root.
  let effectivePath = sourcePath
  const abs = path.resolve(sourcePath)
  const storageRoot = path.resolve(config.storageDir)
  if (!abs.startsWith(storageRoot + path.sep)) {
    const dest = path.join(ensureDir(path.join(projectDir(project.id), 'assets')), `tpl_${path.basename(abs)}`)
    fs.copyFileSync(abs, dest)
    effectivePath = dest
  }
  const res = await saveUploadedAsset({
    projectId: project.id, userId: project.user_id, file: null, sourcePath: effectivePath, name, mimeType, kind, orderIndex,
  })
  return res.id
}

export async function composerFetch(ctx = {}) {
  const { project, setProgress = () => {}, signal, runToken } = ctx
  if (runToken) await assertRunOwner(project.id, runToken)
  if (signal?.aborted) throw new Error('Cancelled')

  const fresh = await queryOne('SELECT params FROM projects WHERE id = ?', [project.id])
  const params = parseJsonSafe(fresh?.params ?? project.params, {})
  const url = normalizeThreadsUrl(params.threadsUrl)

  setProgress(10)
  const library = listTemplateLibrary(resolveTemplateDir())
  if (!library.background || !library.bgm) {
    throw new Error(
      `Thiếu thư viện mẫu Threads trong ${library.dir}: cần background/<video parkour> và bgm/<nhạc nền>. `
      + 'Hãy đặt file mẫu vào các thư mục tương ứng (hoặc biến môi trường THREADS_TEMPLATE_DIR) rồi chạy lại.'
    )
  }

  setProgress(25)
  const { post, replies } = await extractThreadsPost(url, { signal })
  await assertRunOwner(project.id, runToken)

  setProgress(50)
  const highlight = pickHighlightThread(post, replies)
  const { sentences, states, sentenceStateCount } = buildCardStates(post, highlight)

  const avatars = {
    post: await fetchAvatarDataUri(post.avatarUrl),
    comment: await fetchAvatarDataUri(highlight.comment?.avatarUrl),
    reply: await fetchAvatarDataUri(highlight.reply?.avatarUrl),
  }
  if (highlight.reply && !highlight.replyIsNested) avatars.extra = avatars.reply

  const assetsDir = ensureDir(path.join(projectDir(project.id), 'assets'))
  const cardBuffers = await renderCardImages(states, post, avatars)
  const cardAssetIds = []
  for (let i = 0; i < cardBuffers.length; i++) {
    if (signal?.aborted) throw new Error('Cancelled')
    const file = path.join(assetsDir, `threads_card_${i}.png`)
    fs.writeFileSync(file, cardBuffers[i])
    cardAssetIds.push(await registerFile({
      project, sourcePath: file, name: `Thẻ Threads ${i + 1}`, kind: 'image', orderIndex: i, mimeType: 'image/png',
    }))
  }

  setProgress(70)
  const backgroundAssetId = await registerFile({ project, sourcePath: library.background, name: 'Nền parkour mẫu', kind: 'background' })
  const bgmAssetId = await registerFile({ project, sourcePath: library.bgm, name: 'Nhạc nền mẫu', kind: 'music' })
  const sfxAssetId = library.sfx
    ? await registerFile({ project, sourcePath: library.sfx, name: 'SFX pop mẫu', kind: 'sfx' })
    : null
  const sfxDurationSec = sfxAssetId
    ? Math.max(0.1, (await probe(library.sfx).catch(() => ({}))).durationSec || 0.4)
    : 0

  const meme = chooseMeme(library.memes, project.id)
  let memePlan = null
  if (meme) {
    const imageAssetId = await registerFile({
      project, sourcePath: meme.imagePath, name: `Meme ${path.basename(meme.imagePath)}`, kind: 'image',
    })
    let sheetAssetId = null
    if (meme.commentText) {
      const sheetBuf = await renderSheetImage({
        commentAuthor: meme.commentAuthor, commentText: meme.commentText,
        commentLikes: meme.commentLikes ?? null, commentCount: meme.commentCount ?? null,
        avatarDataUri: null,
      })
      const sheetFile = path.join(assetsDir, 'threads_sheet.png')
      fs.writeFileSync(sheetFile, sheetBuf)
      sheetAssetId = await registerFile({
        project, sourcePath: sheetFile, name: 'Sheet bình luận meme', kind: 'image', mimeType: 'image/png',
      })
    }
    memePlan = {
      imageAssetId,
      caption: meme.caption || '',
      commentAuthor: meme.commentAuthor || '',
      commentText: meme.commentText || '',
      commentLikes: meme.commentLikes ?? null,
      commentCount: meme.commentCount ?? null,
      sheetAssetId,
    }
  }

  let reactionPlan = null
  if (library.reactions.length) {
    const reactionPath = library.reactions[0]
    const assetId = await registerFile({
      project, sourcePath: reactionPath, name: `Reaction ${path.basename(reactionPath)}`, kind: 'video',
    })
    const info = await probe(reactionPath).catch(() => ({}))
    const durationSec = info.durationSec || 0
    // Scale để chiều cao hiển thị ~34% khung 1080x1920 như video mẫu (fit contain trong renderer).
    let scale = 0.85
    if (info.width > 0 && info.height > 0) {
      const fit = Math.min(1080 / info.width, 1920 / info.height, 1)
      scale = Math.max(0.05, Math.min(1, (0.34 * 1920) / (info.height * fit)))
    }
    reactionPlan = { assetId, durationSec, scale: Math.round(scale * 100) / 100 }
  }

  await assertRunOwner(project.id, runToken)
  setProgress(85)
  const plan = {
    source: 'threads',
    url,
    fetchedAt: new Date().toISOString(),
    sentences,
    sentenceCount: sentenceStateCount,
    post: {
      author: post.author, timeText: post.timeText || '', text: post.text,
      likes: post.likes, commentCount: post.commentCount, repostCount: post.repostCount, shareCount: post.shareCount,
    },
    comment: highlight.comment,
    reply: highlight.reply,
    cardAssetIds,
    backgroundAssetId,
    bgmAssetId,
    sfxAssetId,
    sfxDurationSec,
    meme: memePlan,
    reaction: reactionPlan,
  }
  const merged = { ...params, threadsPlan: plan }
  // params nằm ngoài whitelist của updateProjectOwned nên dùng runProjectOwned (vẫn chốt chủ run).
  const updated = await runProjectOwned(project.id, runToken, 'UPDATE projects SET params = ? WHERE id = ?', [JSON.stringify(merged), project.id])
  if (!updated) throw new Error('RUN_ABORTED')

  setProgress(100)
  return {
    postAuthor: post.author,
    sentences: sentences.length,
    hasComment: Boolean(highlight.comment),
    hasReply: Boolean(highlight.reply),
    cardStates: cardAssetIds.length,
    memeCaption: memePlan?.caption || null,
    reactionDurationSec: reactionPlan?.durationSec || 0,
  }
}

export default composerFetch
