// Batch caps are env-tunable (LLM_BATCH_MAX_LINES / LLM_BATCH_MAX_CHARS) with
// safe defaults 30 / 2500 and hard clamps, so operators can trade fewer calls
// for larger batches without editing code. Default behavior unchanged.
// Run: node tests/translateBatchCapsEnv.test.mjs
process.env.LLM_BATCH_MAX_LINES = '50'
process.env.LLM_BATCH_MAX_CHARS = '4000'

const {
  LLM_BATCH_MAX_LINES,
  LLM_BATCH_MAX_CHARS,
  splitLlmBatches,
} = await import('../src/pipeline/stages/dubTranslate.js')

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

assert(LLM_BATCH_MAX_LINES === 50, `env lines honored (got ${LLM_BATCH_MAX_LINES})`)
assert(LLM_BATCH_MAX_CHARS === 4000, `env chars honored (got ${LLM_BATCH_MAX_CHARS})`)

const seg = (i, text = 'hello world test') => ({ index_num: i, start_sec: i * 2, end_sec: i * 2 + 1.8, text })
{
  const groups = splitLlmBatches(Array.from({ length: 120 }, (_, i) => seg(i)), 3600)
  const sizes = groups.map((g) => g.length)
  assert(JSON.stringify(sizes) === JSON.stringify([50, 50, 20]), `120 segs -> 50/50/20 (got ${JSON.stringify(sizes)})`)
}
{
  const groups = splitLlmBatches(
    Array.from({ length: 90 }, (_, i) => seg(i, 'x'.repeat(100))),
    3600
  )
  const sizes = groups.map((g) => g.length)
  assert(sizes[0] === 40, `char cap 4000 with 100-char segs -> 40 first (got ${JSON.stringify(sizes)})`)
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
