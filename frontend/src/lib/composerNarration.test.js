import test from 'node:test'
import assert from 'node:assert/strict'
import { computeNarrationAlignment, computeAppearanceSoundPlacement } from './composerNarration.js'

test('giọng ngắn hơn cửa sổ ảnh: giữ nguyên cửa sổ ảnh', () => {
  const r = computeNarrationAlignment({ imageStart: 5, imageDuration: 8, audioDuration: 3.2 })
  assert.equal(r.voiceStart, 5)
  assert.equal(r.voiceEnd, 8.2)
  assert.equal(r.imageStart, 5)
  assert.equal(r.imageDuration, 8)
  assert.equal(r.extended, false)
})

test('giọng dài hơn cửa sổ ảnh: tự kéo dài ảnh để không cắt lời', () => {
  const r = computeNarrationAlignment({ imageStart: 2, imageDuration: 3, audioDuration: 6.5 })
  assert.equal(r.voiceStart, 2)
  assert.equal(r.voiceEnd, 8.5)
  assert.equal(r.imageEnd, 8.5)
  assert.equal(r.imageDuration, 6.5)
  assert.equal(r.extended, true)
})

test('không đẩy mốc bắt đầu của ảnh (cho phép 2 ảnh cùng khung)', () => {
  const a = computeNarrationAlignment({ imageStart: 1, imageDuration: 2, audioDuration: 8 })
  const b = computeNarrationAlignment({ imageStart: 1, imageDuration: 2, audioDuration: 1 })
  assert.equal(a.imageStart, b.imageStart)
  assert.equal(a.voiceStart, b.voiceStart)
})

test('âm thanh khi ảnh xuất hiện đặt đúng tại mốc ảnh', () => {
  const r = computeAppearanceSoundPlacement({ imageStart: 12.5, audioDuration: 2 })
  assert.equal(r.start, 12.5)
  assert.equal(r.duration, 2)
  assert.equal(r.end, 14.5)
})

test('giá trị âm/NaN được chuẩn hóa an toàn', () => {
  const r = computeNarrationAlignment({ imageStart: -3, imageDuration: NaN, audioDuration: undefined })
  assert.equal(r.voiceStart, 0)
  assert.ok(r.imageDuration >= 0.1)
  assert.ok(r.voiceDuration >= 0.1)
})
