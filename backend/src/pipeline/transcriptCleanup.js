// Structural transcript cleanup after ASR. Only merges/splits/clamps timing:
// it never rewrites, removes or "improves" words, so the translation input stays
// faithful to what was said.
//
// - Split segments longer than maxDurSec at sentence boundaries (proportional
//   to character count), falling back to word groups when there is no punctuation.
// - Merge fragments shorter than minDurSec into the next segment across small gaps.
// - Clamp overlaps so downstream cues can never overlap.

const round3 = (n) => Math.round(n * 1000) / 1000
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/

function readStart(s) {
  const v = s?.start !== undefined ? s.start : s?.start_sec
  return Number(v)
}

function readEnd(s) {
  const v = s?.end !== undefined ? s.end : s?.end_sec
  return Number(v)
}

function withTimes(source, start, end) {
  const out = { ...source }
  if (source?.start === undefined && source?.start_sec !== undefined) {
    out.start_sec = start
    out.end_sec = end
  } else {
    out.start = start
    out.end = end
  }
  return out
}

export function splitSentences(text) {
  const s = String(text || '').trim()
  if (!s) return []
  const out = []
  const re = /[.!?。！？]+(?=\s|$)/g
  let last = 0
  let m
  while ((m = re.exec(s)) !== null) {
    const end = m.index + m[0].length
    const piece = s.slice(last, end).trim()
    if (piece) out.push(piece)
    last = end
  }
  const tail = s.slice(last).trim()
  if (tail) out.push(tail)
  return out.length ? out : [s]
}

function splitWordsIntoGroups(text, targetGroups) {
  const words = String(text || '').split(/\s+/).filter(Boolean)
  if (words.length <= 1) return [String(text || '').trim()]
  const groups = Math.max(1, Math.min(words.length, targetGroups))
  const perGroup = Math.ceil(words.length / groups)
  const out = []
  for (let i = 0; i < words.length; i += perGroup) {
    out.push(words.slice(i, i + perGroup).join(' '))
  }
  return out
}

function splitLongSegment(seg, maxDurSec, minDurSec) {
  const start = readStart(seg)
  const end = readEnd(seg)
  const dur = end - start
  const text = String(seg?.text || '').trim()
  if (!(dur > maxDurSec) || !text) return [seg]

  let pieces = splitSentences(text)
  if (pieces.length <= 1) pieces = splitWordsIntoGroups(text, Math.ceil(dur / maxDurSec))
  if (pieces.length <= 1) return [seg]

  const totalChars = pieces.reduce((n, p) => n + p.length, 0) || 1
  const raw = []
  let consumed = 0
  for (let i = 0; i < pieces.length; i++) {
    const from = start + (dur * consumed) / totalChars
    consumed += pieces[i].length
    const to = i === pieces.length - 1 ? end : start + (dur * consumed) / totalChars
    raw.push({ ...seg, start: round3(from), end: round3(to), text: pieces[i] })
  }

  // Fold pieces that are too short into the next one (or the previous for the tail).
  const out = []
  for (const piece of raw) {
    const prev = out[out.length - 1]
    if (prev && prev.end - prev.start < minDurSec) {
      prev.end = Math.max(prev.end, piece.end)
      prev.text = joinText(prev.text, piece.text)
      continue
    }
    out.push({ ...piece })
  }
  if (out.length > 1 && out[0].end - out[0].start < minDurSec) {
    out[1] = { ...out[1], start: out[0].start, text: joinText(out[0].text, out[1].text) }
    out.shift()
  }
  if (out.length) out[out.length - 1].end = end
  return out
}

export function joinText(a, b) {
  const left = String(a || '').trim()
  const right = String(b || '').trim()
  if (!left) return right
  if (!right) return left
  const last = left[left.length - 1]
  const first = right[0]
  if (CJK_RE.test(last) || CJK_RE.test(first)) return left + right
  return `${left} ${right}`
}

function mergeTiny(segments, minDurSec, maxMergeGapSec) {
  const out = []
  for (const seg of segments) {
    const prev = out[out.length - 1]
    const prevDur = prev ? prev.end - prev.start : 0
    const gap = prev ? seg.start - prev.end : Infinity
    if (prev && prevDur < minDurSec && gap <= maxMergeGapSec + 1e-6) {
      prev.end = Math.max(prev.end, seg.end)
      prev.text = joinText(prev.text, seg.text)
      if (prev.speaker === undefined && seg.speaker !== undefined) prev.speaker = seg.speaker
      if (prev.language === undefined && seg.language !== undefined) prev.language = seg.language
      continue
    }
    out.push({ ...seg })
  }
  return out
}

export function cleanupSttSegments(segments, { maxDurSec = 12, minDurSec = 0.8, maxMergeGapSec = 0.4 } = {}) {
  const maxDur = Math.max(1, Number(maxDurSec) || 12)
  const minDur = Math.max(0, Number(minDurSec) || 0)
  const maxGap = Math.max(0, Number(maxMergeGapSec) || 0)

  const valid = (Array.isArray(segments) ? segments : [])
    .map((s) => {
      const start = Math.max(0, readStart(s))
      const end = readEnd(s)
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null
      if (!String(s?.text || '').trim()) return null
      return withTimes(s, round3(start), round3(end))
    })
    .filter(Boolean)
    .sort((a, b) => readStart(a) - readStart(b))

  const split = []
  for (const seg of valid) split.push(...splitLongSegment(seg, maxDur, minDur))

  const merged = mergeTiny(split, minDur, maxGap)

  const clamped = []
  for (const seg of merged) {
    const prev = clamped[clamped.length - 1]
    let start = readStart(seg)
    let end = readEnd(seg)
    if (prev && start < readEnd(prev)) start = readEnd(prev)
    if (end <= start + 1e-6) end = start + 0.05
    clamped.push(withTimes(seg, round3(start), round3(end)))
  }
  return clamped
}

export default { cleanupSttSegments, splitSentences, joinText }
