import fs from 'node:fs'
import { query, queryOne, run } from '../../db/query.js'
import { updateProjectOwned, assertRunOwner } from '../../services/projectAdmission.js'
import { parseJsonSafe, round2, resolveStorageKey, projectDir } from '../context.js'
import { isPathInside } from '../../lib/safePath.js'
import { ensureDefaultTracks, generateVoiceoverTts, saveTimeline } from '../../services/composerService.js'
import { buildSpeechUnits, normalizeTtsText } from '../../services/threadsService.js'

// Xếp các unit đọc nối tiếp nhau với khoảng nghỉ cố định (mẫu: 0,4-0,9s).
export function layoutUnits(units, gapSec = 0.45) {
  const gap = Math.max(0, Math.min(2, Number(gapSec) || 0))
  let cursor = 0
  return (units || []).map((u) => {
    const durationSec = Math.max(0.1, Number(u.durationSec) || 0)
    const startAtSec = round2(cursor)
    cursor = round2(startAtSec + durationSec + gap)
    return { ...u, startAtSec, endAtSec: round2(startAtSec + durationSec) }
  })
}

export async function composerTts(ctx = {}) {
  const { project, setProgress = () => {}, signal, runToken } = ctx
  if (runToken) await assertRunOwner(project.id, runToken)
  if (signal?.aborted) throw new Error('Cancelled')

  const fresh = await queryOne('SELECT params FROM projects WHERE id = ?', [project.id])
  const params = parseJsonSafe(fresh?.params ?? project.params, {})
  const plan = params.threadsPlan
  if (!plan || !Array.isArray(plan.cardAssetIds) || !plan.cardAssetIds.length) {
    throw new Error('Thiếu kế hoạch Threads (composer.fetch chưa chạy hoặc chưa lưu plan). Hãy chạy lại từ đầu.')
  }

  const tracks = await ensureDefaultTracks(project.id)
  const trackByType = new Map(tracks.map((t) => [t.track_type || t.type, t]))
  const trackId = (type) => trackByType.get(type)?.id || null

  // Dọn giọng đọc cũ (RESETS không xoá audios để tránh xoá nhạc nền/SFX mẫu dùng chung bảng).
  const staleVoices = await query("SELECT id, storage_key FROM audios WHERE project_id = ? AND kind = 'voiceover'", [project.id])
  for (const row of staleVoices) {
    const abs = resolveStorageKey(row.storage_key)
    if (abs && isPathInside(projectDir(project.id), abs)) {
      try { fs.unlinkSync(abs) } catch (_) {}
    }
    await run("DELETE FROM audios WHERE id = ? AND kind = 'voiceover'", [row.id])
  }

  const gapSec = Number(params.gapSec) || 0.45
  const units = buildSpeechUnits(plan)
  if (!units.length) throw new Error('Kế hoạch Threads không có nội dung để đọc')

  const voiceProvider = params.voiceProvider || 'edge_tts'
  const prepared = []
  for (let i = 0; i < units.length; i++) {
    if (signal?.aborted) throw new Error('Cancelled')
    await assertRunOwner(project.id, runToken)
    const u = units[i]
    const voice = await generateVoiceoverTts({
      projectId: project.id,
      userId: project.user_id,
      text: normalizeTtsText(u.text),
      voiceProvider,
      voiceId: params.voiceId || null,
    })
    prepared.push({ ...u, audioId: voice.audioId, durationSec: voice.durationSec })
    setProgress(Math.round(10 + (60 * (i + 1)) / units.length))
  }

  const laid = layoutUnits(prepared, gapSec)
  const last = laid[laid.length - 1]
  const byVisual = {}
  for (const u of laid) {
    if (u.visual?.type === 'card') byVisual[`card-${u.visual.stateIndex}`] = u
    else byVisual[u.visual?.type] = u
  }

  const reactionStart = round2(last.endAtSec + gapSec)
  // shortcut: cắt đuôi reaction tối đa 8s để video không dài vô hạn, nâng cap khi cần đuôi dài hơn.
  const reactionDur = plan.reaction?.assetId
    ? Math.max(0.5, Math.min(Number(plan.reaction.durationSec) || 3, 8))
    : 0
  const totalDuration = round2((plan.reaction?.assetId ? reactionStart + reactionDur : last.endAtSec + 0.5))
  const memeStart = byVisual.meme?.startAtSec ?? null
  const sheetStart = byVisual.sheet?.startAtSec ?? null
  const tailStart = memeStart ?? sheetStart ?? reactionStart

  const clips = []
  let order = 0
  const push = (c) => clips.push({
    track_id: null, text_content: null, style_json: null, speed: 1.0, fade_in_sec: 0, fade_out_sec: 0,
    ...c, order_index: order++,
  })

  push({
    clip_type: 'background', track_id: trackId('background'), asset_id: plan.backgroundAssetId,
    start_at_sec: 0, in_sec: 0, out_sec: totalDuration, volume: 1.0,
    meta: { fit: 'cover', loop: true, muted: true, name: 'Nền Threads' },
  })

  plan.cardAssetIds.forEach((assetId, i) => {
    const unit = byVisual[`card-${i}`]
    if (!unit) return
    const startAt = unit.startAtSec
    const endAt = byVisual[`card-${i + 1}`]?.startAtSec ?? tailStart
    push({
      clip_type: 'image', track_id: trackId('image'), asset_id: assetId,
      // out_sec là mốc trong nguồn (in + thời lượng), KHÔNG phải mốc tuyệt đối trên timeline.
      start_at_sec: startAt, in_sec: 0, out_sec: round2(Math.max(0.5, endAt - startAt)), volume: 1.0,
      meta: { name: `Thẻ Threads ${i + 1}`, align: 'top-center', posY: 0.26 },
    })
  })

  if (plan.meme?.imageAssetId) {
    const startAt = tailStart
    push({
      clip_type: 'image', track_id: trackId('image'), asset_id: plan.meme.imageAssetId,
      start_at_sec: startAt, in_sec: 0, out_sec: round2(Math.max(0.5, totalDuration - startAt)), volume: 1.0,
      meta: { name: 'Meme', align: 'top-center', posY: 0.28 },
    })
  }
  if (plan.meme?.sheetAssetId) {
    const startAt = sheetStart ?? reactionStart
    push({
      clip_type: 'image', track_id: trackId('image'), asset_id: plan.meme.sheetAssetId,
      start_at_sec: startAt, in_sec: 0, out_sec: round2(Math.max(0.5, totalDuration - startAt)), volume: 1.0,
      meta: { name: 'Bình luận meme', align: 'top-center', posY: 0.51 },
    })
  }
  if (plan.reaction?.assetId) {
    push({
      clip_type: 'video', track_id: trackId('video'), asset_id: plan.reaction.assetId,
      start_at_sec: reactionStart, in_sec: 0, out_sec: round2(reactionDur), volume: 1.0,
      meta: { name: 'Reaction', align: 'bottom-center', scale: Number(plan.reaction.scale) || 0.85 },
    })
  }

  for (const u of laid) {
    push({
      clip_type: 'voiceover', track_id: trackId('voiceover'), voice_audio_id: u.audioId, asset_id: u.audioId,
      start_at_sec: u.startAtSec, in_sec: 0, out_sec: round2(u.durationSec), volume: 1.0,
      meta: { name: u.kind },
    })
  }

  if (plan.bgmAssetId) {
    push({
      clip_type: 'music', track_id: trackId('music'), asset_id: plan.bgmAssetId, voice_audio_id: plan.bgmAssetId,
      start_at_sec: 0, in_sec: 0, out_sec: totalDuration, volume: 0.25, fade_in_sec: 1.0, fade_out_sec: 2.0,
      meta: { ducking: true, loop: true, name: 'Nhạc nền Threads' },
    })
  }

  if (plan.sfxAssetId) {
    const sfxDur = Math.max(0.1, Number(plan.sfxDurationSec) || 0.4)
    for (const u of laid) {
      push({
        clip_type: 'sfx', track_id: trackId('sfx'), audio_id: plan.sfxAssetId, voice_audio_id: plan.sfxAssetId,
        start_at_sec: u.startAtSec, in_sec: 0, out_sec: round2(sfxDur), volume: 0.6,
        meta: { name: 'SFX pop' },
      })
    }
  }

  setProgress(85)
  await assertRunOwner(project.id, runToken)
  await saveTimeline({ projectId: project.id, tracks: [], clips })

  if (runToken) {
    await updateProjectOwned(project.id, runToken, { target_duration_sec: Math.round(totalDuration) })
  } else {
    await run('UPDATE projects SET target_duration_sec = ? WHERE id = ?', [Math.round(totalDuration), project.id])
  }

  setProgress(100)
  return { units: laid.length, totalDuration, reactionTailSec: round2(reactionDur) }
}

export default composerTts
