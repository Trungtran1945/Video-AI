// Speech-region helpers: turn silence intervals into speech regions, plan STT
// chunks that cut at silence, drop ASR segments that live entirely in
// non-speech, and snap subtitle cues to actual speech boundaries.
// Pure logic, no I/O.
// Run: node backend/tests/speechRegions.test.mjs

const {
  speechRegionsFromSilence,
  buildSttChunksFromSpeech,
  filterSegmentsBySpeech,
  snapSegmentsToSpeech,
  refineSubtitleCues,
} = await import('../src/pipeline/speechRegions.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('PASS:', msg)
  else { failures++; console.error('FAIL:', msg) }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── 1. speechRegionsFromSilence ─────────────────────────────────────
{
  const r = speechRegionsFromSilence([], 30, { paddingSec: 0 })
  assert(eq(r, [{ startSec: 0, endSec: 30 }]), `no silence → full region (got ${JSON.stringify(r)})`)
}
{
  const r = speechRegionsFromSilence([{ startSec: 10, endSec: 20 }], 30, { paddingSec: 0 })
  assert(eq(r, [{ startSec: 0, endSec: 10 }, { startSec: 20, endSec: 30 }]), `middle silence splits in two (got ${JSON.stringify(r)})`)
}
{
  const r = speechRegionsFromSilence([{ startSec: 0, endSec: 5 }, { startSec: 25, endSec: 30 }], 30, { paddingSec: 0 })
  assert(eq(r, [{ startSec: 5, endSec: 25 }]), `leading+trailing silence trimmed (got ${JSON.stringify(r)})`)
}
{
  const r = speechRegionsFromSilence([{ startSec: 0, endSec: 2 }, { startSec: 2.2, endSec: 10 }], 10, { paddingSec: 0 })
  assert(r.length === 0, `0.2s speech dropped by minSpeechSec (got ${JSON.stringify(r)})`)
}
{
  const r = speechRegionsFromSilence([{ startSec: 15, endSec: 20 }, { startSec: 5, endSec: 10 }], 30, { paddingSec: 0 })
  assert(eq(r, [{ startSec: 0, endSec: 5 }, { startSec: 10, endSec: 15 }, { startSec: 20, endSec: 30 }]), `unsorted silences normalized (got ${JSON.stringify(r)})`)
}
{
  // Padding 0.25 merges the two speech regions across a small 0.2s pause.
  const r = speechRegionsFromSilence([{ startSec: 5, endSec: 5.2 }], 10, { paddingSec: 0.25 })
  assert(eq(r, [{ startSec: 0, endSec: 10 }]), `padding merges tiny pause (got ${JSON.stringify(r)})`)
}
{
  const r = speechRegionsFromSilence([{ startSec: 5, endSec: 5.2 }], 10, { paddingSec: 0 })
  assert(r.length === 2, `no padding keeps 2 regions around 0.2s pause (got ${JSON.stringify(r)})`)
}

// ── 2. buildSttChunksFromSpeech ─────────────────────────────────────
{
  const c = buildSttChunksFromSpeech([{ startSec: 0, endSec: 100 }], { chunkSec: 300 })
  assert(eq(c, [{ index: 0, start: 0, dur: 100 }]), `single short region → one chunk (got ${JSON.stringify(c)})`)
}
{
  const c = buildSttChunksFromSpeech([{ startSec: 0, endSec: 100 }, { startSec: 200, endSec: 250 }], { chunkSec: 300 })
  assert(c.length === 2, `long silence gap starts a new chunk (got ${JSON.stringify(c)})`)
  assert(c[0].start === 0 && c[0].dur === 100, 'first chunk covers first region')
  assert(c[1].start === 200 && c[1].dur === 50, 'second chunk covers second region')
}
{
  const c = buildSttChunksFromSpeech([{ startSec: 0, endSec: 100 }, { startSec: 101, endSec: 150 }], { chunkSec: 300 })
  assert(c.length === 1 && c[0].start === 0 && c[0].dur === 150, `small pause joins one chunk (got ${JSON.stringify(c)})`)
}
{
  const c = buildSttChunksFromSpeech([{ startSec: 0, endSec: 650 }], { chunkSec: 300, overlapSec: 15 })
  assert(c.length === 3, `650s continuous speech → 3 chunks (got ${JSON.stringify(c)})`)
  assert(c[0].start === 0 && c[0].dur === 300, 'chunk 0 [0,300]')
  assert(c[1].start === 285 && c[1].dur === 300, `chunk 1 starts with overlap (got ${JSON.stringify(c[1])})`)
  assert(c[2].start === 570 && c[2].dur === 80, `last chunk covers tail (got ${JSON.stringify(c[2])})`)
}
{
  const c = buildSttChunksFromSpeech([], { chunkSec: 300 })
  assert(eq(c, []), 'no speech regions → no chunks')
}

// ── 3. filterSegmentsBySpeech ───────────────────────────────────────
{
  const regions = [{ startSec: 10, endSec: 20 }]
  const segs = [
    { start: 0, end: 5, text: 'a' },
    { start: 11, end: 15, text: 'b' },
    { start: 18, end: 25, text: 'c' },
  ]
  const out = filterSegmentsBySpeech(segs, regions, { durationSec: 30 })
  assert(out.length === 2 && out[0].text === 'b' && out[1].text === 'c', `segment fully in silence dropped (got ${JSON.stringify(out.map((s) => s.text))})`)
}
{
  const regions = [{ startSec: 10, endSec: 10.5 }]
  const segs = [{ start: 0, end: 5, text: 'a' }]
  const out = filterSegmentsBySpeech(segs, regions, { durationSec: 100 })
  assert(out.length === 1, 'unreliable VAD (tiny speech coverage) never drops segments')
}
{
  const segs = [{ start: 0, end: 5, text: 'a' }]
  const out = filterSegmentsBySpeech(segs, [], { durationSec: 30 })
  assert(out.length === 1, 'no regions → unchanged')
}

// ── 4. snapSegmentsToSpeech ─────────────────────────────────────────
{
  const regions = [{ startSec: 10, endSec: 20 }]
  const out = snapSegmentsToSpeech([{ start: 9.8, end: 20.3, text: 'x' }], regions, { toleranceSec: 0.35 })
  assert(out[0].start === 10 && out[0].end === 20, `edges snapped into speech (got ${JSON.stringify(out[0])})`)
}
{
  const regions = [{ startSec: 10, endSec: 20 }]
  const out = snapSegmentsToSpeech([{ start: 0, end: 5, text: 'x' }], regions, { toleranceSec: 0.35 })
  assert(out[0].start === 0 && out[0].end === 5, 'no-overlap segment untouched')
}
{
  const regions = [{ startSec: 10, endSec: 20 }]
  const out = snapSegmentsToSpeech([{ start: 10.1, end: 19.7, text: 'x' }], regions, { toleranceSec: 0.35 })
  assert(out[0].start === 10.1 && out[0].end === 19.7, 'already inside speech untouched')
}

// ── 5. refineSubtitleCues ───────────────────────────────────────────
{
  const regions = [{ startSec: 10, endSec: 20 }]
  const out = refineSubtitleCues([{ start_sec: 9.9, end_sec: 20.3, translation: 'xin chào' }], regions, { minDurSec: 0.6 })
  assert(out.length === 1 && out[0].start_sec === 9.95 && out[0].end_sec === 20.05, `cue snapped to region edges (got ${JSON.stringify(out[0])})`)
  assert(out[0].translation === 'xin chào', 'translation preserved')
}
{
  const regions = [{ startSec: 0, endSec: 8 }]
  const out = refineSubtitleCues([
    { start_sec: 0, end_sec: 5, translation: 'a' },
    { start_sec: 4.9, end_sec: 8, translation: 'b' },
  ], regions, { minDurSec: 0.6, gapSec: 0.02 })
  assert(out[1].start_sec >= out[0].end_sec, `overlap clamped (${out[0].end_sec} → ${out[1].start_sec})`)
}
{
  const regions = [{ startSec: 10, endSec: 12 }]
  const out = refineSubtitleCues([{ start_sec: 10, end_sec: 10.2, translation: 'a' }], regions, { minDurSec: 0.6 })
  assert(out[0].end_sec - out[0].start_sec >= 0.6 - 1e-6, `min duration enforced (got ${out[0].end_sec - out[0].start_sec})`)
}
{
  const segs = [{ start_sec: 0, end_sec: 5, translation: 'a' }]
  const out = refineSubtitleCues(segs, [], {})
  assert(eq(out, segs), 'no regions → unchanged')
}

if (failures > 0) process.exit(1)
console.log('ALL PASS')
