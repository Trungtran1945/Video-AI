// Structural transcript cleanup after ASR: split long segments at sentence
// boundaries, merge tiny fragments, clamp overlaps. Never rewrites words.
// Pure logic, no I/O.
// Run: node backend/tests/transcriptCleanup.test.mjs

const { cleanupSttSegments } = await import('../src/pipeline/transcriptCleanup.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('PASS:', msg)
  else { failures++; console.error('FAIL:', msg) }
}

// 1. Tiny fragment merges into the next segment when the gap is small.
{
  const out = cleanupSttSegments([
    { start: 0, end: 0.4, text: 'Hello' },
    { start: 0.5, end: 3, text: 'world' },
  ], { minDurSec: 0.8, maxMergeGapSec: 0.4 })
  assert(out.length === 1, `tiny fragment merged (got ${out.length})`)
  assert(out[0].text === 'Hello world', `merged text (got "${out[0].text}")`)
  assert(out[0].start === 0 && out[0].end === 3, 'merged span covers both')
}

// 2. No merge when the gap is large.
{
  const out = cleanupSttSegments([
    { start: 0, end: 0.4, text: 'Hello' },
    { start: 2, end: 4, text: 'world' },
  ], { minDurSec: 0.8, maxMergeGapSec: 0.4 })
  assert(out.length === 2, `large gap keeps segments separate (got ${out.length})`)
}

// 3. Long multi-sentence segment splits at punctuation, proportionally.
{
  const out = cleanupSttSegments([
    { start: 0, end: 10, text: 'First sentence. Second sentence.' },
  ], { maxDurSec: 6, minDurSec: 0.5 })
  assert(out.length === 2, `2 sentences → 2 cues (got ${out.length})`)
  assert(out[0].text === 'First sentence.' && out[1].text === 'Second sentence.', 'text split at sentence boundary')
  assert(out[0].start === 0 && Math.abs(out[1].end - 10) < 1e-6, 'timeline fully covered')
  const firstDur = out[0].end - out[0].start
  const secondDur = out[1].end - out[1].start
  assert(firstDur < secondDur, `longer sentence gets more time (${firstDur} < ${secondDur})`)
}

// 4. Long segment without punctuation splits at word boundaries, no word lost.
{
  const text = 'one two three four five six seven eight'
  const out = cleanupSttSegments([{ start: 0, end: 10, text }], { maxDurSec: 4, minDurSec: 0.5 })
  assert(out.length === 3, `10s / 4s → 3 cues (got ${out.length})`)
  assert(out.map((s) => s.text).join(' ') === text, 'words preserved exactly')
  assert(out.every((s) => s.end - s.start <= 4 + 1e-6), 'every cue within max duration')
  assert(Math.abs(out[out.length - 1].end - 10) < 1e-6, 'last cue ends at source end')
}

// 5. Overlapping ASR segments are clamped, not dropped.
{
  const out = cleanupSttSegments([
    { start: 0, end: 3, text: 'a' },
    { start: 2.5, end: 5, text: 'b' },
  ], { minDurSec: 0.2 })
  assert(out.length === 2, 'both kept')
  assert(out[1].start >= out[0].end, `overlap clamped (${out[0].end} → ${out[1].start})`)
}

// 6. CJK text merges without inserting a space.
{
  const out = cleanupSttSegments([
    { start: 0, end: 0.3, text: '大家' },
    { start: 0.4, end: 2, text: '欢迎' },
  ], { minDurSec: 0.8, maxMergeGapSec: 0.4 })
  assert(out.length === 1 && out[0].text === '大家欢迎', `CJK merged without space (got "${out[0].text}")`)
}

// 7. Invalid/empty rows are dropped.
{
  const out = cleanupSttSegments([
    { start: 0, end: 0, text: 'x' },
    { start: 1, end: 1.5, text: '   ' },
    { start: 2, end: 4, text: 'ok' },
  ], { minDurSec: 0.2 })
  assert(out.length === 1 && out[0].text === 'ok', `invalid rows dropped (got ${out.length})`)
}

// 8. Short-but-not-tiny fragments are kept.
{
  const out = cleanupSttSegments([{ start: 0, end: 1, text: 'ok' }], { minDurSec: 0.8 })
  assert(out.length === 1, 'normal short cue kept')
}

if (failures > 0) process.exit(1)
console.log('ALL PASS')
