import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SUBTITLE_STYLE,
  FONT_OPTIONS,
  normalizeSubtitleStyle,
  hexToAssColor,
  clampBox,
  computeContentBox,
  applyBoxDrag,
  updateBoxField,
  computePreviewFontSize,
} from './subtitleStyle.js'

test('normalizeSubtitleStyle fills complete defaults for a project with no saved style', () => {
  assert.deepEqual(normalizeSubtitleStyle(null), {
    fontFamily: 'Arial',
    bold: true,
    italic: false,
    fontSize: 42,
    fontColor: '#FFFFFF',
    backgroundColor: '#000000',
    box: { x: 0.075, y: 0.83, w: 0.85, h: 0.14 },
  })
})

test('normalizeSubtitleStyle keeps valid values and rejects unsupported fonts', () => {
  const style = normalizeSubtitleStyle({
    fontFamily: 'DejaVu Sans', bold: false, italic: true, fontSize: 28,
    fontColor: '#12abCD', backgroundColor: '#101010',
    box: { x: 0.1, y: 0.2, w: 0.6, h: 0.3 },
  })
  assert.equal(style.fontFamily, 'DejaVu Sans')
  assert.equal(style.bold, false)
  assert.equal(style.italic, true)
  assert.equal(style.fontSize, 28)
  assert.equal(style.fontColor, '#12ABCD')
  assert.equal(normalizeSubtitleStyle({ fontFamily: 'Comic Sans' }).fontFamily, 'Arial')
})

test('clampBox keeps a resized box inside the video frame', () => {
  assert.deepEqual(clampBox({ x: 0.8, y: 0.95, w: 0.5, h: 0.5 }),
    { x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
  assert.deepEqual(clampBox({ x: -0.2, y: 0.1, w: 0.5, h: 0.2 }),
    { x: 0, y: 0.1, w: 0.5, h: 0.2 })
})

test('FONT_OPTIONS only lists fonts installed in the render container', () => {
  assert.deepEqual(FONT_OPTIONS.map((f) => f.value), [
    'Arial', 'Liberation Sans', 'DejaVu Sans', 'Times New Roman', 'Courier New',
  ])
})

test('hexToAssColor writes ASS AABBGGRR order', () => {
  assert.equal(hexToAssColor('#FF8000'), '&H000080FF')
  assert.equal(hexToAssColor('#000000'), '&H00000000')
})

test('defaults use an opaque background with no opacity field', () => {
  assert.equal('opacity' in DEFAULT_SUBTITLE_STYLE, false)
  assert.equal(DEFAULT_SUBTITLE_STYLE.backgroundColor, '#000000')
})

test('normalizeSubtitleStyle and clampBox reject null, empty string, whitespace, and booleans', () => {
  const s = normalizeSubtitleStyle({
    fontSize: null,
    box: { x: '', y: null, w: false, h: true },
  })
  assert.equal(s.fontSize, 42)
  assert.deepEqual(s.box, { x: 0.075, y: 0.83, w: 0.85, h: 0.14 })

  const s2 = normalizeSubtitleStyle({
    fontSize: '',
    box: { x: 0, y: '   ', w: '0.5', h: undefined },
  })
  assert.equal(s2.fontSize, 42)
  assert.deepEqual(s2.box, { x: 0, y: 0.83, w: 0.5, h: 0.14 })
})

test('computeContentBox handles missing container, no video, 16:9, 9:16 pillarbox, and 21:9 letterbox', () => {
  assert.equal(computeContentBox(null, null), null)
  assert.equal(computeContentBox({ width: 0, height: 270 }, null), null)
  assert.equal(computeContentBox({ width: 480, height: 0 }, { width: 1280, height: 720 }), null)

  assert.deepEqual(computeContentBox({ width: 480, height: 270 }, null), { x: 0, y: 0, w: 480, h: 270 })
  assert.deepEqual(computeContentBox({ width: 480, height: 270 }, { width: 0, height: 0 }), { x: 0, y: 0, w: 480, h: 270 })

  assert.deepEqual(computeContentBox({ width: 480, height: 270 }, { width: 1920, height: 1080 }), {
    x: 0, y: 0, w: 480, h: 270,
  })

  const pillar = computeContentBox({ width: 480, height: 270 }, { width: 1080, height: 1920 })
  assert.equal(pillar.y, 0)
  assert.equal(pillar.h, 270)
  assert.ok(Math.abs(pillar.w - 151.875) < 1e-6)
  assert.ok(Math.abs(pillar.x - (480 - 151.875) / 2) < 1e-6)

  const letter = computeContentBox({ width: 480, height: 270 }, { width: 2520, height: 1080 })
  assert.equal(letter.x, 0)
  assert.equal(letter.w, 480)
  assert.ok(Math.abs(letter.h - (1080 * 480) / 2520) < 1e-6)
  assert.ok(Math.abs(letter.y - (270 - letter.h) / 2) < 1e-6)
})

test('applyBoxDrag clamps move inside frame and anchors opposite edges on all 4 corners', () => {
  const start = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 }
  const right = start.x + start.w
  const bottom = start.y + start.h
  const close = (a, b) => Math.abs(a - b) < 1e-9

  // Move clamping
  assert.deepEqual(applyBoxDrag(start, 'move', -0.5, -0.5), { x: 0, y: 0, w: 0.5, h: 0.5 })
  assert.deepEqual(applyBoxDrag(start, 'move', 0.8, 0.8), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 })

  // NW: past 0 and past opposite corner
  const nwOut = applyBoxDrag(start, 'nw', -0.5, -0.5)
  assert.ok(close(nwOut.x, 0) && close(nwOut.y, 0))
  assert.ok(close(nwOut.x + nwOut.w, right) && close(nwOut.y + nwOut.h, bottom))

  const nwInvert = applyBoxDrag(start, 'nw', 0.9, 0.9)
  assert.ok(nwInvert.w >= 0.01 && nwInvert.w <= 0.011 && nwInvert.h >= 0.01 && nwInvert.h <= 0.011)
  assert.ok(close(nwInvert.x + nwInvert.w, right) && close(nwInvert.y + nwInvert.h, bottom))

  // NE: past top / right and past opposite corner
  const neOut = applyBoxDrag(start, 'ne', 0.8, -0.5)
  assert.ok(close(neOut.x, start.x) && close(neOut.x + neOut.w, 1))
  assert.ok(close(neOut.y, 0) && close(neOut.y + neOut.h, bottom))

  const neInvert = applyBoxDrag(start, 'ne', -0.9, 0.9)
  assert.ok(close(neInvert.x, start.x) && close(neInvert.w, 0.01))
  assert.ok(close(neInvert.y + neInvert.h, bottom) && neInvert.h >= 0.01 && neInvert.h <= 0.011)

  // SW: past left / bottom and past opposite corner
  const swOut = applyBoxDrag(start, 'sw', -0.5, 0.8)
  assert.ok(close(swOut.x, 0) && close(swOut.x + swOut.w, right))
  assert.ok(close(swOut.y, start.y) && close(swOut.y + swOut.h, 1))

  const swInvert = applyBoxDrag(start, 'sw', 0.9, -0.9)
  assert.ok(close(swInvert.x + swInvert.w, right) && swInvert.w >= 0.01 && swInvert.w <= 0.011)
  assert.ok(close(swInvert.y, start.y) && close(swInvert.h, 0.01))

  // SE: past right / bottom and past opposite corner
  const seOut = applyBoxDrag(start, 'se', 0.8, 0.8)
  assert.ok(close(seOut.x, start.x) && close(seOut.y, start.y))
  assert.ok(close(seOut.x + seOut.w, 1) && close(seOut.y + seOut.h, 1))

  const seInvert = applyBoxDrag(start, 'se', -0.9, -0.9)
  assert.ok(close(seInvert.x, start.x) && close(seInvert.y, start.y))
  assert.ok(close(seInvert.w, 0.01) && close(seInvert.h, 0.01))
})

test('updateBoxField shrinks w/h when x/y moves past remaining space and shifts x/y when w/h grows', () => {
  const def = { x: 0.075, y: 0.83, w: 0.85, h: 0.14 }

  const movedX = updateBoxField(def, 'x', 0.25)
  assert.equal(movedX.x, 0.25)
  assert.ok(Math.abs(movedX.w - 0.75) < 1e-9)

  const movedY = updateBoxField(def, 'y', 0.92)
  assert.equal(movedY.y, 0.92)
  assert.ok(Math.abs(movedY.h - 0.08) < 1e-9)

  const maxX = updateBoxField(def, 'x', 1.5)
  assert.ok(maxX.x >= 0.989 && maxX.x <= 0.991)
  assert.ok(maxX.w >= 0.009 && maxX.w <= 0.011)

  const grownW = updateBoxField({ x: 0.4, y: 0.2, w: 0.5, h: 0.3 }, 'w', 0.8)
  assert.equal(grownW.w, 0.8)
  assert.ok(Math.abs(grownW.x - 0.2) < 1e-9)

  const grownH = updateBoxField({ x: 0.4, y: 0.7, w: 0.5, h: 0.3 }, 'h', 0.6)
  assert.equal(grownH.h, 0.6)
  assert.ok(Math.abs(grownH.y - 0.4) < 1e-9)

  assert.deepEqual(updateBoxField(def, 'x', ''), def)
})

test('computePreviewFontSize scales monotonically across 12..120 without 11px floor freeze or 48px cap', () => {
  const desktop = [12, 20, 30, 42, 90, 120].map((s) => computePreviewFontSize(s, 270))
  assert.deepEqual(desktop, [4.5, 7.5, 11.3, 15.8, 33.8, 45])
  for (let i = 1; i < desktop.length; i++) assert.ok(desktop[i] > desktop[i - 1])

  const mobile = [12, 20, 42, 90, 120].map((s) => computePreviewFontSize(s, 180))
  assert.deepEqual(mobile, [3, 5, 10.5, 22.5, 30])
  for (let i = 1; i < mobile.length; i++) assert.ok(mobile[i] > mobile[i - 1])

  // Tall preview height is not artificially capped at 48px
  assert.ok(computePreviewFontSize(100, 720) === 100)
  // Fallback preview height (288px) when height is missing/zero
  assert.equal(computePreviewFontSize(42, 0), 16.8)
  assert.equal(computePreviewFontSize(20, null), 8)
})
