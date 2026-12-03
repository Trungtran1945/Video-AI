import test from 'node:test'
import assert from 'node:assert/strict'
import { friendlyJobError } from './providerErrorMessage.js'

test('number mismatch under SEMANTIC_BLOCK returns the digit-specific hint', () => {
  const msg = 'BLOCK_RENDER: [SEMANTIC_BLOCK] 1 bản dịch lỗi nặng (hard): segment #268 (id=seg267) [number mismatch (8→)] — gốc: "8" → dịch: "".'
  const out = friendlyJobError(msg)
  assert.match(out, /chữ số \(8→\)/)
  assert.match(out, /digit/)
  assert.match(out, /tab Transcript/)
})

test('SEMANTIC_BLOCK without number mismatch keeps the generic edit hint', () => {
  const out = friendlyJobError('BLOCK_RENDER: [SEMANTIC_BLOCK] 1 bản dịch lỗi nặng (hard): segment #4 [length implausible]')
  assert.match(out, /ngữ nghĩa|lỗi nặng/)
  assert.match(out, /tab Transcript/)
  assert.doesNotMatch(out, /chữ số \(/)
})

test('BLOCK_RENDER fallback no longer promises stale unresolvedDetails', () => {
  const out = friendlyJobError('BLOCK_RENDER: [UNKNOWN_CODE] something blocked')
  assert.match(out, /kiểm định/)
  assert.doesNotMatch(out, /unresolvedDetails/)
})
