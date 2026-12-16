import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Isolated storage root must be set before importing backend modules
// (config resolves STORAGE_DIR at import time).
const wmStorageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'watermark-storage-'))
process.env.STORAGE_DIR = wmStorageRoot

const {
  DEFAULT_WATERMARK_CONFIG,
  WATERMARK_LIMITS,
  normalizeWatermarkConfig,
  parseWatermarkConfig,
  watermarkToPixels,
  buildWatermarkFilter,
} = await import('../src/lib/watermark.js')
const { applyWatermark, maybeApplyWatermark } = await import('../src/media/watermark.js')
const { ffmpeg, ffmpegAvailable, probe } = await import('../src/media/ffmpeg.js')

console.log('=== Watermark lib + FFmpeg helper ===')

// 1. Defaults: disabled, bottom-right-ish, 18% wide, 60% opaque
assert.deepEqual(normalizeWatermarkConfig(null), { ...DEFAULT_WATERMARK_CONFIG })
assert.equal(DEFAULT_WATERMARK_CONFIG.enabled, false)
assert.equal(DEFAULT_WATERMARK_CONFIG.widthRatio, 0.18)
assert.equal(DEFAULT_WATERMARK_CONFIG.opacity, 0.6)
assert.equal(DEFAULT_WATERMARK_CONFIG.imageKey, null)

// 2. Clamps keep the box inside the frame
const clamped = normalizeWatermarkConfig({ widthRatio: 2, opacity: 0, x: -1, y: 5 })
assert.equal(clamped.widthRatio, WATERMARK_LIMITS.maxWidthRatio)
assert.equal(clamped.opacity, WATERMARK_LIMITS.minOpacity)
assert.equal(clamped.x, 0)
const rightEdge = normalizeWatermarkConfig({ x: 0.95, widthRatio: 0.18, opacity: 7 })
assert.equal(rightEdge.opacity, 1)
assert.ok(Math.abs(rightEdge.x + rightEdge.widthRatio - 1) < 1e-9, 'x clamped so box stays inside')

// 3. Parse accepts JSON strings (params column) and rejects garbage
assert.equal(parseWatermarkConfig(null), null)
assert.equal(parseWatermarkConfig('not-json'), null)
assert.equal(parseWatermarkConfig(JSON.stringify({ opacity: 0.5 })).opacity, 0.5)

// 4. Pixel geometry: ratios -> ints, clamped at frame edges
const px = watermarkToPixels(
  { x: 0.78, y: 0.88, widthRatio: 0.18, opacity: 0.6 },
  { videoWidth: 1280, videoHeight: 720, imageWidth: 600, imageHeight: 200 },
)
assert.equal(px.width, 230)
assert.equal(px.height, 77)
assert.equal(px.x, 998)
assert.equal(px.y, 634)
assert.ok(px.x + px.width <= 1280 && px.y + px.height <= 720)

// Tall image: height would overflow -> shrink width to fit the frame
const tall = watermarkToPixels(
  { x: 0.95, y: 0.99, widthRatio: 0.9, opacity: 1 },
  { videoWidth: 640, videoHeight: 360, imageWidth: 100, imageHeight: 1000 },
)
assert.equal(tall.height, 360)
assert.equal(tall.width, 36)
assert.ok(tall.x + tall.width <= 640 && tall.y + tall.height <= 360)

// 5. Filter string carries opacity + integer overlay position
const filter = buildWatermarkFilter({ x: 10, y: 20, width: 100, height: 50 }, 0.6)
assert.ok(filter.includes('scale=100:50'), filter)
assert.ok(filter.includes('colorchannelmixer=aa=0.60'), filter)
assert.ok(filter.includes('overlay=x=10:y=20'), filter)

// 6. Real FFmpeg pass (skipped cleanly when ffmpeg is unavailable)
const avail = await ffmpegAvailable()
if (!avail.ok) {
  console.log(`SKIP ffmpeg integration: ${avail.error}`)
} else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'watermark-test-'))
  try {
    const input = path.join(tmp, 'input.mp4')
    const logo = path.join(tmp, 'logo.png')
    const out = path.join(tmp, 'out.mp4')
    await ffmpeg([
      '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:d=2',
      '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      input,
    ])
    await ffmpeg([
      '-y', '-f', 'lavfi', '-i', 'color=c=white:s=200x100:d=1',
      '-frames:v', '1', logo,
    ])

    const cfg = { enabled: true, x: 0.7, y: 0.7, widthRatio: 0.25, opacity: 0.5 }
    await applyWatermark({
      input, watermarkPath: logo, config: cfg, output: out,
      videoInfo: { width: 640, height: 360 },
    })

    const info = await probe(out)
    assert.equal(info.width, 640)
    assert.equal(info.height, 360)
    assert.ok(info.durationSec > 1.5 && info.durationSec < 2.5, `duration ${info.durationSec}`)
    assert.equal(info.hasAudio, true)

    let avgSeq = 0
    const avgLuma = async (crop) => {
      const raw = path.join(tmp, `avg-${avgSeq++}.raw`)
      await ffmpeg([
        '-y', '-i', out,
        '-vf', `select='eq(n,10)',crop=${crop},scale=1:1`,
        '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw,
      ])
      const buf = fs.readFileSync(raw)
      return (buf[0] + buf[1] + buf[2]) / 3
    }
    // Logo occupies x 448..608, y 252..332 at 50% opacity over black -> ~127
    const inside = await avgLuma('120:60:480:260')
    const control = await avgLuma('120:60:10:10')
    assert.ok(inside > 80, `expected bright watermarked region, got ${inside}`)
    assert.ok(control < 30, `expected dark untouched region, got ${control}`)

    // Missing image fails loudly instead of silently producing a clean video
    await assert.rejects(
      () => applyWatermark({
        input, watermarkPath: path.join(tmp, 'missing.png'), config: cfg,
        output: path.join(tmp, 'never.mp4'), videoInfo: { width: 640, height: 360 },
      }),
      /WATERMARK_IMAGE_MISSING/,
    )
    // Stage entry point: enabled applies, disabled no-ops, foreign key rejected
    const wmProjectId = 'proj-wm-unit-test'
    const wmDir = path.join(wmStorageRoot, 'projects', wmProjectId, 'watermark')
    fs.mkdirSync(wmDir, { recursive: true })
    fs.copyFileSync(logo, path.join(wmDir, 'logo.png'))
    const stageOut = path.join(tmp, 'stage-out.mp4')
    const applied = await maybeApplyWatermark({
      project: { id: wmProjectId },
      params: {
        watermark: {
          enabled: true,
          imageKey: `projects/${wmProjectId}/watermark/logo.png`,
          x: 0.7, y: 0.7, widthRatio: 0.25, opacity: 0.5,
          imageWidth: 200, imageHeight: 100,
        },
      },
      input,
      output: stageOut,
      videoInfo: { width: 640, height: 360 },
    })
    assert.equal(applied, true)
    assert.ok(fs.existsSync(stageOut), 'stage watermark output produced')
    assert.equal(await maybeApplyWatermark({
      project: { id: wmProjectId }, params: {}, input,
      output: path.join(tmp, 'never2.mp4'), videoInfo: { width: 640, height: 360 },
    }), false)
    await assert.rejects(
      () => maybeApplyWatermark({
        project: { id: wmProjectId },
        params: { watermark: { enabled: true, imageKey: 'projects/other-proj/watermark/logo.png', x: 0.1, y: 0.1, widthRatio: 0.2, opacity: 0.5 } },
        input,
        output: path.join(tmp, 'never3.mp4'),
      }),
      /WATERMARK_IMAGE_INVALID/,
    )

    console.log(`ffmpeg integration ok (inside=${Math.round(inside)}, control=${Math.round(control)})`)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

fs.rmSync(wmStorageRoot, { recursive: true, force: true })
console.log('\nALL WATERMARK TESTS PASS')
