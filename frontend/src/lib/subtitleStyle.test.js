import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SUBTITLE_STYLE,
  FONT_OPTIONS,
  normalizeSubtitleStyle,
  hexToAssColor,
  clampBox,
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
