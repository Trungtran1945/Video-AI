// Render-time BLOCK_RENDER message: giữ prefix machine-readable, nhét CODE để
// FE friendly-error khớp, bỏ hint unresolvedDetails (stale, thuộc dub.translate).
// Run: node backend/tests/blockRenderMessage.test.mjs
const runner = await import('../src/pipeline/runner.js')
const { buildBlockRenderErrorMessage } = runner

let failures = 0
function assert(cond, msg) {
  if (cond) {
    console.log('PASS:', msg)
  } else {
    failures++
    console.error('FAIL:', msg)
  }
}

const validation = {
  errors: [{
    code: 'SEMANTIC_BLOCK',
    message: '1 bản dịch lỗi nặng (hard): segment #268 (id=seg267) [number mismatch (8→)] — gốc: "... 8 ..." → dịch: "...".',
    segmentIds: ['seg267'],
  }],
}
const msg = buildBlockRenderErrorMessage(validation)

assert(msg.startsWith('BLOCK_RENDER:'), 'giữ prefix BLOCK_RENDER để isValidationError/describeFailure nhận diện')
assert(msg.includes('[SEMANTIC_BLOCK]'), 'message kèm error CODE để friendlyJobError khớp nhánh')
assert(msg.includes('number mismatch (8→)'), 'message giữ chi tiết lỗi + snippet')
assert(!msg.includes('unresolvedDetails'), 'không còn hint stale unresolvedDetails')
assert(msg.includes('tab Transcript'), 'hint chỉ actions có thật (Transcript / PATCH)')
assert(runner.isValidationError(new Error(msg)) === true, 'vẫn là validation error, không retry mù')

const dup = buildBlockRenderErrorMessage({ errors: [{ code: 'DUPLICATE_SUBTITLE', message: '2 subtitle trùng' }] })
assert(dup.includes('[DUPLICATE_SUBTITLE]'), 'DUPLICATE_SUBTITLE cũng có CODE')
assert(dup.includes('đã tự gộp'), 'giữ hint tự gộp subtitle')

// process.exit né Redis connection từ runner import giữ event-loop sống.
process.exit(failures ? 1 : 0)
