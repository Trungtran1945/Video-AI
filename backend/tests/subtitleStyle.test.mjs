// Subtitle style -> ASS: defaults, validation, colour conversion, box layout, buildAss output.
// Run: node backend/tests/subtitleStyle.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-substyle-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')

const {
  DEFAULT_SUBTITLE_STYLE,
  normalizeSubtitleStyle,
  hexToAssColor,
  subtitleStyleToAss,
} = await import('../src/lib/subtitleStyle.js')

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`)

// 1. Missing/invalid input yields a complete usable style — render must never crash on old projects.
{
  eq(normalizeSubtitleStyle(null), {
    fontFamily: 'Arial', bold: true, italic: false, fontSize: 42,
    fontColor: '#FFFFFF', backgroundColor: '#000000',
    box: { x: 0.075, y: 0.83, w: 0.85, h: 0.14 },
  }, 'null style falls back to complete defaults')

  eq(normalizeSubtitleStyle({
    fontFamily: 'Comic Sans', bold: 'yes', italic: 1, fontSize: 999,
    fontColor: 'red', backgroundColor: '#GGGGGG',
    box: { x: 0.8, y: 0.95, w: 0.5, h: 0.5 },
  }), {
    fontFamily: 'Arial', bold: true, italic: true, fontSize: 120,
    fontColor: '#FFFFFF', backgroundColor: '#000000',
    box: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  }, 'invalid fields are rejected and box is clamped inside frame')

  eq(normalizeSubtitleStyle({
    fontSize: null,
    box: { x: '', y: null, w: false, h: '   ' },
  }), {
    fontFamily: 'Arial', bold: true, italic: false, fontSize: 42,
    fontColor: '#FFFFFF', backgroundColor: '#000000',
    box: { x: 0.075, y: 0.83, w: 0.85, h: 0.14 },
  }, 'null, empty string, whitespace, and boolean numeric fields fallback to defaults')

  eq(normalizeSubtitleStyle({
    fontSize: '',
    box: { x: 0, y: 0.5, w: true, h: 0.25 },
  }), {
    fontFamily: 'Arial', bold: true, italic: false, fontSize: 42,
    fontColor: '#FFFFFF', backgroundColor: '#000000',
    box: { x: 0, y: 0.5, w: 0.85, h: 0.25 },
  }, 'empty fontSize and boolean width fallback cleanly while preserving 0 coordinate')
}

// 2. ASS colours are AABBGGRR — a wrong channel order would swap red and blue.
{
  assert(hexToAssColor('#FFFFFF') === '&H00FFFFFF', 'white -> white')
  assert(hexToAssColor('#FF8000') === '&H000080FF', '#FF8000 -> &H000080FF (BBGGRR)')
  assert(hexToAssColor('#000000') === '&H00000000', 'black -> opaque black')
}

// 3. Box geometry maps to margins + centre point, font scales with frame height.
{
  const layout720 = subtitleStyleToAss(DEFAULT_SUBTITLE_STYLE, { width: 1280, height: 720 })
  eq({ fontSize: layout720.fontSize, marginL: layout720.marginL, marginR: layout720.marginR, cx: layout720.cx, cy: layout720.cy },
    { fontSize: 42, marginL: 96, marginR: 96, cx: 640, cy: 648 },
    '720p default box layout')

  const layout1080 = subtitleStyleToAss(DEFAULT_SUBTITLE_STYLE, { width: 1920, height: 1080 })
  eq({ fontSize: layout1080.fontSize, marginL: layout1080.marginL, marginR: layout1080.marginR, cx: layout1080.cx, cy: layout1080.cy },
    { fontSize: 63, marginL: 144, marginR: 144, cx: 960, cy: 972 },
    '1080p scales font and box together')
  assert(layout720.styleLine === 'Style: Dub,Arial,42,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,9,0,5,96,96,0,1',
    `background is an opaque box hugging the glyphs, not a filled layout slab (got ${layout720.styleLine})`)
  assert(layout720.padding === 9, `padding scales with the font size (got ${layout720.padding})`)
  assert(layout1080.padding === 14, `padding stays proportional at 1080p (got ${layout1080.padding})`)
}

// 4. buildAss consumes style, not mask regions, and escapes cue text.
{
  const { buildAss } = await import('../src/pipeline/stages/dubRender.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ass-'))
  const segs = [{ start_sec: 0.5, end_sec: 1.5, translation: 'xin {chào}' }]
  const file = buildAss(dir, segs, { ...DEFAULT_SUBTITLE_STYLE, fontColor: '#FF8000', backgroundColor: '#FFD400' }, { width: 1280, height: 720, title: 't' })
  const ass = fs.readFileSync(file, 'utf8')
  assert(ass.includes('Style: Dub,Arial,42,&H000080FF,&H000000FF,&H0000D4FF,&H0000D4FF,'),
    'chosen text and background colours reach the ASS style')
  assert(ass.includes('Dialogue: 0,0:00:00.50,0:00:01.50,Dub,,96,96,0,,{\\pos(640,648)\\an5}xin (chào)'),
    'dialogue has box margins, centre anchor and escaped text')
  assert(!/DubBox|\\p1/.test(ass), 'no full-box drawing layer remains')
  assert(!/mask|region|subPosition/i.test(ass), 'no mask/region vocabulary left in generated ASS')
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
