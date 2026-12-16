import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_WATERMARK_CONFIG,
  WATERMARK_LIMITS,
  normalizeWatermarkConfig,
  computeWatermarkHeightRatio,
  applyWatermarkDrag,
  updateWatermarkField,
  presetWatermarkPosition,
} from './watermark.js'

// 16:9 video + 2:1 image => heightRatio = widthRatio * (16/9) / 2
const CTX = { imageAspect: 2, videoAspect: 16 / 9 }

test('normalizeWatermarkConfig fills the complete default config', () => {
  assert.deepEqual(normalizeWatermarkConfig(null), { ...DEFAULT_WATERMARK_CONFIG })
  assert.equal(DEFAULT_WATERMARK_CONFIG.enabled, false)
  assert.equal(DEFAULT_WATERMARK_CONFIG.opacity, 0.6)
  assert.equal(DEFAULT_WATERMARK_CONFIG.widthRatio, 0.18)
})

test('normalizeWatermarkConfig clamps ranges and keeps the box in frame', () => {
  const c = normalizeWatermarkConfig({ widthRatio: 2, opacity: 0, x: -1, y: 5 })
  assert.equal(c.widthRatio, WATERMARK_LIMITS.maxWidthRatio)
  assert.equal(c.opacity, WATERMARK_LIMITS.minOpacity)
  assert.equal(c.x, 0)
  const right = normalizeWatermarkConfig({ x: 0.95, widthRatio: 0.18 })
  assert.ok(Math.abs(right.x + right.widthRatio - 1) < 1e-9)
})

test('height ratio follows image and video aspects; y clamps against it', () => {
  const cfg = normalizeWatermarkConfig({ widthRatio: 0.18, y: 0.99 }, CTX)
  assert.ok(Math.abs(computeWatermarkHeightRatio(cfg, CTX) - 0.16) < 0.001)
  assert.ok(Math.abs(cfg.y - 0.84) < 0.001, `y=${cfg.y}`)
})

test('applyWatermarkDrag moves within the frame', () => {
  const next = applyWatermarkDrag({ x: 0.1, y: 0.1, widthRatio: 0.2 }, 'move', 0.05, -0.3, CTX)
  assert.equal(next.x, 0.15)
  assert.equal(next.y, 0)
})

test('applyWatermarkDrag se-resizes width only and clamps at the right edge', () => {
  const grown = applyWatermarkDrag({ x: 0.1, y: 0.1, widthRatio: 0.2 }, 'se', 0.1, 0.5, CTX)
  assert.equal(grown.widthRatio, 0.3)
  assert.equal(grown.y, 0.1, 'resize never moves the top edge')
  const clamped = applyWatermarkDrag({ x: 0.85, y: 0.1, widthRatio: 0.1 }, 'se', 0.2, 0, CTX)
  assert.equal(clamped.widthRatio, 0.15)
})

test('updateWatermarkField clamps x against the current width', () => {
  const next = updateWatermarkField({ x: 0.1, y: 0.1, widthRatio: 0.25 }, 'x', 0.9)
  assert.equal(next.x, 0.75)
})

test('presetWatermarkPosition places corners and centre with a 4% margin', () => {
  const br = presetWatermarkPosition({ widthRatio: 0.18 }, 'bottom-right', CTX)
  assert.ok(Math.abs(br.x - 0.78) < 0.001, `x=${br.x}`)
  assert.ok(Math.abs(br.y - 0.8) < 0.001, `y=${br.y}`)
  const center = presetWatermarkPosition({ widthRatio: 0.18 }, 'center', CTX)
  assert.ok(Math.abs(center.x - 0.41) < 0.001)
  assert.ok(Math.abs(center.y - 0.42) < 0.001)
  const tl = presetWatermarkPosition({ widthRatio: 0.18 }, 'top-left', CTX)
  assert.equal(tl.x, 0.04)
  assert.equal(tl.y, 0.04)
})
