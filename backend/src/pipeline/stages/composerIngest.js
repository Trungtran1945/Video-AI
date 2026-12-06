import fs from 'node:fs'
import { v4 as uuidv4 } from 'uuid'
import { query, run } from '../../db/query.js'
import { updateProjectOwned, assertRunOwner, insertProjectOwned, runProjectOwned } from '../../services/projectAdmission.js'
import { resolveStorageKey, round2 } from '../context.js'
import composerService from '../../services/composerService.js'

export async function composerIngest(ctx = {}) {
  const { project, setProgress = () => {}, signal, runToken } = ctx
  if (runToken) await assertRunOwner(project.id, runToken)
  if (signal?.aborted) throw new Error('Cancelled')

  setProgress(10)

  // 1. Check if timeline has clips. If not, auto arrange.
  let clips = await query(
    'SELECT * FROM timeline_clips WHERE project_id = ? ORDER BY order_index ASC',
    [project.id]
  )

  if (clips.length === 0) {
    // Attempt auto-arrange
    const arranged = await composerService.autoArrangeTimeline({ projectId: project.id })
    clips = arranged.clips || []
  }

  if (clips.length === 0) {
    throw new Error('Dự án chưa có clips trên timeline và chưa có tư liệu hình ảnh. Hãy tải tư liệu vào Thư viện trước khi xuất video.')
  }

  setProgress(30)
  await assertRunOwner(project.id, runToken)

  // 2. Validate that referenced assets/audios exist
  // Fetch every asset (not only those referenced by clips): a deleted
  // background asset removes its clip, and the replacement asset must be
  // adoptable on the next run.
  const assets = await query('SELECT * FROM assets WHERE project_id = ?', [project.id])
  const assetMap = new Map(assets.map((a) => [a.id, a]))

  const audioIds = [...new Set(clips.map((c) => c.voice_audio_id).filter(Boolean))]
  const audios = audioIds.length
    ? await query('SELECT * FROM audios WHERE project_id = ?', [project.id])
    : []
  const audioMap = new Map(audios.map((a) => [a.id, a]))

  for (const c of clips) {
    if (signal?.aborted) throw new Error('Cancelled')

    if (c.asset_id) {
      const a = assetMap.get(c.asset_id)
      if (a) {
        const abs = resolveStorageKey(a.storage_key)
        if (!abs || !fs.existsSync(abs)) {
          console.warn(`[composerIngest] Asset file missing for clip ${c.id}: ${a.storage_key}`)
        }
      }
    }

    if (c.voice_audio_id) {
      const aud = audioMap.get(c.voice_audio_id)
      if (aud) {
        const abs = resolveStorageKey(aud.storage_key)
        if (!abs || !fs.existsSync(abs)) {
          console.warn(`[composerIngest] Audio file missing for clip ${c.id}: ${aud.storage_key}`)
        }
      }
    }
  }

  setProgress(60)
  await assertRunOwner(project.id, runToken)

  // 3. Compute duration
  let maxEndSec = 0
  for (const c of clips) {
    const end = (Number(c.start_at_sec) || 0) + Math.max(0, Number(c.out_sec) - Number(c.in_sec || 0))
    if (end > maxEndSec) maxEndSec = end
  }
  const totalDuration = round2(Math.max(1, maxEndSec))

  // 3.1 Repair the background layer. DELETE /assets/:id cascades away the clip
  // that referenced it, and auto-arrange only runs when there are zero clips.
  // Without this, a newly uploaded background is never referenced by any clip
  // and render silently falls back to the solid colour.
  const bgClips = clips.filter((c) => c.clip_type === 'background')
  const validBgAssets = assets.filter((a) => {
    if (a.kind !== 'background') return false
    const abs = resolveStorageKey(a.storage_key)
    return Boolean(abs && fs.existsSync(abs))
  })
  const existingBgAsset = bgClips[0] ? assetMap.get(bgClips[0].asset_id) : null
  const existingBgAbs = existingBgAsset ? resolveStorageKey(existingBgAsset.storage_key) : null
  const bgStillValid = Boolean(existingBgAsset && existingBgAbs && fs.existsSync(existingBgAbs))
  if (bgClips.length && !bgStillValid) {
    const replacement = validBgAssets[0] || null
    await runProjectOwned(
      project.id,
      runToken,
      'UPDATE timeline_clips SET asset_id = ?, meta = ? WHERE project_id = ? AND id = ?',
      [
        replacement?.id || null,
        JSON.stringify({ fit: 'cover', loop: true, muted: true, name: replacement?.name || null }),
        project.id,
        bgClips[0].id,
      ]
    )
  } else if (!bgClips.length && validBgAssets.length > 0) {
    const replacement = validBgAssets[0]
    const bgTrack = (
      await query('SELECT id FROM timeline_tracks WHERE project_id = ? AND track_type = ? ORDER BY order_index ASC LIMIT 1', [project.id, 'background'])
    )[0]
    await insertProjectOwned(project.id, runToken, 'timeline_clips', {
      id: uuidv4(),
      project_id: project.id,
      track_id: bgTrack?.id || null,
      clip_type: 'background',
      asset_id: replacement.id,
      order_index: 0,
      start_at_sec: 0,
      in_sec: 0,
      out_sec: totalDuration,
      speed: 1.0,
      volume: 1.0,
      meta: JSON.stringify({ fit: 'cover', loop: true, muted: true, name: replacement.name }),
    })
  }

  // Update target_duration_sec
  if (runToken) {
    await updateProjectOwned(project.id, runToken, { target_duration_sec: Math.round(totalDuration) })
  } else {
    await run('UPDATE projects SET target_duration_sec = ? WHERE id = ?', [Math.round(totalDuration), project.id])
  }

  setProgress(100)
  return {
    clipsCount: clips.length,
    durationSec: totalDuration,
  }
}

export default composerIngest
