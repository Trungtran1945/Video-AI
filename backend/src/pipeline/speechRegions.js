// Speech-region helpers shared by STT chunking, transcript filtering and
// subtitle timing. Pure functions (no I/O) so they are cheap to unit test.
//
// A "speech region" is [{ startSec, endSec }] of audio that contains voice.
// They come from silence detection (mediaService.detectSpeechRegions) and are
// persisted per project so later stages (render) reuse the same timeline.

const round2 = (n) => Math.round(n * 100) / 100
const round3 = (n) => Math.round(n * 1000) / 1000

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

export function normalizeRegions(regions) {
  const list = (Array.isArray(regions) ? regions : [])
    .map((r) => ({
      startSec: Number(r?.startSec ?? r?.start ?? 0),
      endSec: Number(r?.endSec ?? r?.end ?? 0),
    }))
    .filter((r) => Number.isFinite(r.startSec) && Number.isFinite(r.endSec) && r.endSec > r.startSec)
    .sort((a, b) => a.startSec - b.startSec)
  const merged = []
  for (const r of list) {
    const prev = merged[merged.length - 1]
    if (prev && r.startSec <= prev.endSec + 1e-6) {
      prev.endSec = Math.max(prev.endSec, r.endSec)
    } else {
      merged.push({ ...r })
    }
  }
  return merged
}

function overlapDuration(start, end, regions) {
  let total = 0
  for (const r of regions) {
    const from = Math.max(start, r.startSec)
    const to = Math.min(end, r.endSec)
    if (to > from) total += to - from
  }
  return total
}

// Complement of silence intervals within [0, duration], padded and merged.
// Short blips (< minSpeechSec) are dropped as noise.
export function speechRegionsFromSilence(silences, durationSec, { paddingSec = 0.25, minSpeechSec = 0.3 } = {}) {
  const total = Number(durationSec) || 0
  if (!(total > 0)) return []
  const list = (Array.isArray(silences) ? silences : [])
    .map((s) => ({
      startSec: clamp(Number(s?.startSec ?? 0), 0, total),
      endSec: clamp(Number(s?.endSec ?? 0), 0, total),
    }))
    .filter((s) => s.endSec > s.startSec)
    .sort((a, b) => a.startSec - b.startSec)

  const raw = []
  let cursor = 0
  for (const s of list) {
    if (s.startSec > cursor + 1e-6) raw.push({ startSec: cursor, endSec: s.startSec })
    cursor = Math.max(cursor, s.endSec)
  }
  if (cursor < total - 1e-6) raw.push({ startSec: cursor, endSec: total })

  const pad = Math.max(0, Number(paddingSec) || 0)
  const padded = raw.map((r) => ({
    startSec: Math.max(0, r.startSec - pad),
    endSec: Math.min(total, r.endSec + pad),
  }))
  const merged = []
  for (const r of padded) {
    const prev = merged[merged.length - 1]
    if (prev && r.startSec <= prev.endSec + 1e-6) prev.endSec = Math.max(prev.endSec, r.endSec)
    else merged.push({ ...r })
  }
  const minSpeech = Math.max(0, Number(minSpeechSec) || 0)
  return merged.filter((r) => r.endSec - r.startSec >= minSpeech)
}

// Plan STT chunks that cut at silence instead of fixed 300s boundaries:
// consecutive speech regions are joined only across short pauses (joinGapSec),
// long silences/music are never uploaded to the ASR provider.
export function buildSttChunksFromSpeech(regions, { chunkSec = 300, overlapSec = 15, joinGapSec = 2, minChunkSec = 1 } = {}) {
  const list = normalizeRegions(regions)
  if (!list.length) return []
  const cs = Math.max(30, Number(chunkSec) || 300)
  const ov = Math.min(Math.max(0, Number(overlapSec) || 0), Math.floor(cs / 2))
  const joinGap = Math.max(0, Number(joinGapSec) || 0)
  const minChunk = Math.max(0, Number(minChunkSec) || 0)

  const groups = []
  let cur = null
  for (const r of list) {
    if (!cur) { cur = { start: r.startSec, end: r.endSec }; continue }
    const gap = r.startSec - cur.end
    if (gap <= joinGap && r.endSec - cur.start <= cs) {
      cur.end = r.endSec
      continue
    }
    groups.push(cur)
    cur = { start: r.startSec, end: r.endSec }
  }
  if (cur) groups.push(cur)

  const out = []
  for (const g of groups) {
    let start = g.start
    while (g.end - start > cs) {
      out.push({ start, dur: cs })
      start += cs - ov
    }
    const tail = g.end - start
    if (tail > 0) {
      if (tail < minChunk && out.length) out[out.length - 1].dur = g.end - out[out.length - 1].start
      else out.push({ start, dur: tail })
    }
  }
  return out.map((c, i) => ({ index: i, start: round2(c.start), dur: round2(c.dur) }))
}

// Drop ASR segments that live entirely in non-speech (hallucinated on silence
// or music). Conservative: a segment is kept when it overlaps speech at all
// by default, and VAD is ignored when it found almost no speech in the media.
export function filterSegmentsBySpeech(segments, regions, { minOverlapRatio = 0.1, durationSec = null } = {}) {
  const list = Array.isArray(segments) ? segments : []
  const rl = normalizeRegions(regions)
  if (!rl.length) return list
  const total = Number(durationSec) || Math.max(0, ...rl.map((r) => r.endSec))
  const speechTotal = rl.reduce((n, r) => n + (r.endSec - r.startSec), 0)
  if (total > 0 && speechTotal / total < 0.01) return list
  const ratio = clamp(Number(minOverlapRatio) || 0, 0, 1)
  return list.filter((s) => {
    const start = Number(s.start)
    const end = Number(s.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return true
    return overlapDuration(start, end, rl) / (end - start) >= ratio
  })
}

// Tighten segment edges that spill into silence by at most toleranceSec.
export function snapSegmentsToSpeech(segments, regions, { toleranceSec = 0.35 } = {}) {
  const list = Array.isArray(segments) ? segments : []
  const rl = normalizeRegions(regions)
  if (!rl.length) return list
  const tol = Math.max(0, Number(toleranceSec) || 0)
  return list.map((s) => {
    const start = Number(s.start)
    const end = Number(s.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return s
    const hit = rl.filter((r) => r.endSec > start && r.startSec < end)
    if (!hit.length) return s
    let nextStart = start
    let nextEnd = end
    const first = hit[0]
    const last = hit[hit.length - 1]
    if (start < first.startSec && first.startSec - start <= tol) nextStart = first.startSec
    if (end > last.endSec && end - last.endSec <= tol) nextEnd = last.endSec
    if (nextEnd - nextStart < 0.2) return s
    if (nextStart === start && nextEnd === end) return s
    return { ...s, start: nextStart, end: nextEnd }
  })
}

// Subtitle cue timing for render: keep each cue inside the speech it covers,
// never overlap the previous cue, and enforce a minimum readable duration.
export function refineSubtitleCues(segments, regions, { minDurSec = 0.6, gapSec = 0.02 } = {}) {
  const rl = normalizeRegions(regions)
  const list = (Array.isArray(segments) ? segments : []).map((s) => ({
    ...s,
    start_sec: Number(s.start_sec) || 0,
    end_sec: Number(s.end_sec) || 0,
  }))
  if (!rl.length) return list
  const minDur = Math.max(0, Number(minDurSec) || 0)
  const gap = Math.max(0, Number(gapSec) || 0)
  list.sort((a, b) => a.start_sec - b.start_sec)
  const out = []
  for (const cue of list) {
    let start = cue.start_sec
    let end = cue.end_sec
    const hit = rl.filter((r) => r.endSec > start && r.startSec < end)
    if (hit.length) {
      const desiredStart = Math.max(start, hit[0].startSec - 0.05)
      const desiredEnd = Math.min(end, hit[hit.length - 1].endSec + 0.05)
      if (desiredEnd - desiredStart >= 0.3) {
        start = desiredStart
        end = desiredEnd
      }
    }
    const prev = out[out.length - 1]
    if (prev && start < prev.end_sec + gap) start = prev.end_sec + gap
    if (end < start + minDur) {
      const regionCap = hit.length ? hit[hit.length - 1].endSec + 0.05 : Infinity
      end = Math.min(start + minDur, Math.max(start + 0.05, regionCap))
    }
    if (end <= start) {
      start = Math.max(0, cue.start_sec)
      end = Math.max(start + 0.05, cue.end_sec)
    }
    out.push({ ...cue, start_sec: round3(start), end_sec: round3(end) })
  }
  return out
}

export default {
  normalizeRegions,
  speechRegionsFromSilence,
  buildSttChunksFromSpeech,
  filterSegmentsBySpeech,
  snapSegmentsToSpeech,
  refineSubtitleCues,
}
