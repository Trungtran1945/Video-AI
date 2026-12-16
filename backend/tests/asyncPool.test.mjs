// Bounded async pool: shared helper for parallel STT chunks, translation
// batches and QA chunks. Pure logic, no I/O.
// Run: node backend/tests/asyncPool.test.mjs

const { mapWithConcurrency } = await import('../src/lib/asyncPool.js')

let failures = 0
function assert(cond, msg) {
  if (cond) console.log('PASS:', msg)
  else { failures++; console.error('FAIL:', msg) }
}

// 1. Empty list resolves to empty array without starting workers.
{
  let calls = 0
  const out = await mapWithConcurrency([], 3, async () => { calls++ })
  assert(Array.isArray(out) && out.length === 0, 'empty list returns []')
  assert(calls === 0, 'empty list starts no worker')
}

// 2. Results keep input order even when tasks finish out of order.
{
  const delays = [30, 5, 15, 1]
  const out = await mapWithConcurrency(delays, 2, async (ms, i) => {
    await new Promise((r) => setTimeout(r, ms))
    return `item-${i}`
  })
  assert(
    JSON.stringify(out) === JSON.stringify(['item-0', 'item-1', 'item-2', 'item-3']),
    `results preserve input order (got ${JSON.stringify(out)})`
  )
}

// 3. Never exceeds the concurrency limit.
{
  let active = 0
  let peak = 0
  await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7, 8], 3, async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise((r) => setTimeout(r, 5))
    active--
  })
  assert(peak === 3, `peak concurrency is 3 (got ${peak})`)
}

// 4. Limit larger than items still runs everything once.
{
  let calls = 0
  const out = await mapWithConcurrency([1, 2], 10, async (n) => { calls++; return n * 2 })
  assert(calls === 2 && JSON.stringify(out) === '[2,4]', 'limit > items runs each item once')
}

// 5. Invalid limit falls back to 1.
{
  let active = 0
  let peak = 0
  await mapWithConcurrency([1, 2, 3], 0, async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise((r) => setTimeout(r, 2))
    active--
  })
  assert(peak === 1, `invalid limit runs sequentially (peak ${peak})`)
}

// 6. Errors propagate to the caller.
{
  let threw = false
  try {
    await mapWithConcurrency([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('boom')
      return n
    })
  } catch (err) {
    threw = err.message === 'boom'
  }
  assert(threw, 'worker error rejects the pool')
}

if (failures > 0) process.exit(1)
console.log('ALL PASS')
