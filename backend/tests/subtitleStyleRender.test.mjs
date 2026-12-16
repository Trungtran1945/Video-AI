// Render-level regression: background colour must actually appear in burned video.
// String-level assertions missed this bug (BackColour vs OutlineColour with Outline=0).
// Run: node backend/tests/subtitleStyleRender.test.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'

const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
if (probe.error || probe.status !== 0) {
  console.log('SKIP subtitleStyleRender: ffmpeg unavailable')
  process.exit(0)
}

const { DEFAULT_SUBTITLE_STYLE } = await import('../src/lib/subtitleStyle.js')
const { buildCuesAss } = await import('../src/lib/subtitleAss.js')

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-substyle-render-'))

function writeAss(name, styleLine) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 320',
    'PlayResY: 180',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:00.00,0:00:01.00,Dub,,0,0,0,,{\\pos(160,90)\\an5}NHẠC NỀN',
    '',
  ].join('\n'), 'utf8')
  return file
}

function renderYellowPixels(file) {
  const r = spawnSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'color=c=white:s=320x180:d=1',
    '-vf', `ass=${path.basename(file)}`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { cwd: dir, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' })
  if (r.status !== 0 || !r.stdout || r.stdout.length < 320 * 180 * 3) {
    throw new Error(`ffmpeg render failed: ${(r.stderr || '').toString().slice(-600)}`)
  }
  let count = 0
  let minX = 320
  let maxX = -1
  let minY = 180
  let maxY = -1
  for (let i = 0; i < r.stdout.length; i += 3) {
    const red = r.stdout[i]
    const green = r.stdout[i + 1]
    const blue = r.stdout[i + 2]
    if (red > 150 && green > 100 && blue < 90) {
      const px = (i / 3) % 320
      const py = Math.floor((i / 3) / 320)
      count++
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  return { count, width: maxX - minX + 1, height: maxY - minY + 1 }
}

// Control A: Outline=0 draws no box even when OutlineColour is yellow.
const controlA = writeAss('control-a.ass',
  'Style: Dub,Arial,24,&H00000000,&H000000FF,&H0000D4FF,&H0000D4FF,-1,0,0,0,100,100,0,0,3,0,0,5,0,0,0,1')
const nA = renderYellowPixels(controlA)
assert(nA.count === 0, `control Outline=0 draws no box (got ${nA.count} yellow pixels)`)

// Control B: Outline=2 draws the yellow box.
const controlB = writeAss('control-b.ass',
  'Style: Dub,Arial,24,&H00000000,&H000000FF,&H0000D4FF,&H0000D4FF,-1,0,0,0,100,100,0,0,3,2,0,5,0,0,0,1')
const nB = renderYellowPixels(controlB)
assert(nB.count > 200, `control Outline=2 draws a visible box (got ${nB.count} yellow pixels)`)

// Production path: the background colour must reach the pixels around the
// text, without painting the whole layout box (the bug the user reported).
const prodAss = path.join(dir, 'production.ass')
fs.writeFileSync(prodAss, buildCuesAss(
  [{ start: 0, end: 1, text: 'NHẠC NỀN' }],
  {
    width: 320, height: 180,
    style: { ...DEFAULT_SUBTITLE_STYLE, fontColor: '#000000', backgroundColor: '#FFD400' },
    title: 't',
  }
), 'utf8')
const nProd = renderYellowPixels(prodAss)
assert(nProd.count > 200, `production background reaches the rendered video (got ${nProd.count} yellow pixels)`)
const boxArea = Math.round(0.85 * 320) * Math.round(0.14 * 180)
assert(nProd.count < boxArea * 0.6,
  `background hugs the text instead of filling the box (got ${nProd.count}px of ${boxArea}px box)`)
assert(nProd.width < 272 * 0.7,
  `background width follows the glyphs, not the box width (got ${nProd.width}px of 272px)`)
assert(nProd.height < 20, `background height follows the glyphs, not the box height (got ${nProd.height}px of 25px)`)
console.log(`INFO production box: ${nProd.count}px, ${nProd.width}x${nProd.height}`)

// Text colour: black glyphs must be visible on top of the yellow rectangle.
function renderDarkPixels(file) {
  const r = spawnSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'color=c=white:s=320x180:d=1',
    '-vf', `ass=${path.basename(file)}`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { cwd: dir, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' })
  if (r.status !== 0 || !r.stdout || r.stdout.length < 320 * 180 * 3) {
    throw new Error(`ffmpeg render failed: ${(r.stderr || '').toString().slice(-600)}`)
  }
  let n = 0
  for (let i = 0; i < r.stdout.length; i += 3) {
    if (r.stdout[i] + r.stdout[i + 1] + r.stdout[i + 2] < 300) n++
  }
  return n
}
const nDark = renderDarkPixels(prodAss)
assert(nDark > 20, `production text colour is visible on the background (got ${nDark} dark pixels)`)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
