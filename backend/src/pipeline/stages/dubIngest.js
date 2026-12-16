import path from 'path'
import fs from 'node:fs'
import { updateById } from '../../db/query.js'
import { updateProjectOwned, assertRunOwner } from '../../services/projectAdmission.js'
import { probe, extractAudio, normalizeLoudness, detectSilenceIntervals } from '../../media/mediaService.js'
import { projectDir, tmpDirOf, ensureDir, stageSourceMedia, toStorageKey, writeJson } from '../context.js'
import { speechRegionsFromSilence } from '../speechRegions.js'

// dub.ingest (docs/05 §B.1): demux + chuẩn hoá LUFS cho STT.
export async function dubIngest(ctx) {
  const { project, setProgress, signal, runToken } = ctx
  await assertRunOwner(project.id, runToken)
  const src = await stageSourceMedia(project, ctx)
  const tmp = ensureDir(tmpDirOf(project.id))
  const dir = ensureDir(projectDir(project.id))
  setProgress(5)

  // Check abort signal
  if (signal?.aborted) throw new Error('Cancelled')

  const info = await probe(src)
  if (!info.durationSec) throw new Error('Không đọc được thời lượng video nguồn')

  // Cập nhật duration thật của dự án (docs/02: TRANSLATE_DUB target = duration nguồn)
  if (runToken) {
    const updated = await updateProjectOwned(project.id, runToken, { target_duration_sec: Math.round(info.durationSec) })
    if (!updated) throw Object.assign(new Error('RUN_ABORTED'), { code: 'RUN_ABORTED' })
  } else {
    await updateById('projects', project.id, { target_duration_sec: Math.round(info.durationSec) })
  }
  setProgress(15)

  // Tách audio 16kHz mono cho ASR
  const rawWav = path.join(tmp, `dub_raw_${project.id}.wav`)
  await assertRunOwner(project.id, runToken)
  await extractAudio(src, rawWav)
  setProgress(45)

  // Chuẩn hoá −16 LUFS (docs/07 §2.12) → STT chính xác hơn.
  // Lưu ở project dir để các stage sau resolve được qua storage key.
  const normWav = path.join(dir, 'source_norm.wav')
  await assertRunOwner(project.id, runToken)
  try {
    await normalizeLoudness(rawWav, normWav)
  } catch (err) {
    console.warn('[dubIngest] loudnorm thất bại, dùng audio thô:', err.message.slice(0, 160))
    fs.copyFileSync(rawWav, normWav)
  }
  try { fs.unlinkSync(rawWav) } catch (_) {}
  await assertRunOwner(project.id, runToken)
  setProgress(90)

  // Vùng có tiếng nói (VAD bằng silencedetect): cắt chunk STT tại khoảng lặng,
  // bỏ đoạn nhạc/im lặng khỏi Whisper và căn phụ đề khớp thời điểm người nói.
  // Best-effort: lỗi thì các stage sau quay về hành vi cũ. Xóa file cũ trước để
  // ingest lại nguồn khác không dùng nhầm vùng nói của nguồn trước.
  const speechRegionsPath = path.join(dir, 'speech_regions.json')
  try { fs.unlinkSync(speechRegionsPath) } catch (_) {}
  let speechRegions = []
  try {
    const { durationSec, silences } = await detectSilenceIntervals(normWav)
    speechRegions = speechRegionsFromSilence(silences, durationSec)
    if (speechRegions.length) {
      writeJson(speechRegionsPath, { durationSec, regions: speechRegions })
    }
  } catch (err) {
    console.warn('[dubIngest] speech region detection bỏ qua:', String(err?.message || err).slice(0, 160))
  }

  return {
    durationSec: Math.round(info.durationSec * 100) / 100,
    width: info.width,
    height: info.height,
    hasAudio: info.hasAudio,
    normalizedAudioKey: toStorageKey(normWav),
    language: paramsLanguage(project),
    speechRegionCount: speechRegions.length,
  }
}

function paramsLanguage(project) {
  let p = {}
  try { p = project.params ? JSON.parse(project.params) : {} } catch (_) {}
  return p.sourceLanguage && p.sourceLanguage !== 'auto' ? p.sourceLanguage : undefined
}

export default dubIngest
