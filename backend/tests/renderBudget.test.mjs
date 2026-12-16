// Render budget + encoder selection + FFmpeg progress parsing.
// A fixed 20-minute burn cap killed a healthy 36-minute 1080p render, and the
// old NVENC detection read stderr while FFmpeg lists encoders on stdout.
// Run: node backend/tests/renderBudget.test.mjs
let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)})`)

// 1. Timeout budget scales with source length.
{
  const {
    renderTimeoutMs, MIN_RENDER_TIMEOUT_MS, RENDER_TIMEOUT_PER_SEC_MS, RENDER_TIMEOUT_CUSHION_MS, STALL_TIMEOUT_MS,
  } = await import('../src/lib/renderBudget.js')

  assert(MIN_RENDER_TIMEOUT_MS >= 30 * 60 * 1000, 'minimum render budget is at least 30 minutes')
  assert(STALL_TIMEOUT_MS > 0 && STALL_TIMEOUT_MS <= 10 * 60 * 1000, 'stall watchdog is bounded and enabled')

  eq(renderTimeoutMs(2189), 2189 * RENDER_TIMEOUT_PER_SEC_MS + RENDER_TIMEOUT_CUSHION_MS,
    '36-minute source gets a scaled budget (no fixed 20-minute cap)')
  assert(renderTimeoutMs(2189) > 60 * 60 * 1000, '36-minute source budget exceeds one hour')
  eq(renderTimeoutMs(0), MIN_RENDER_TIMEOUT_MS, 'unknown duration falls back to the minimum budget')
  eq(renderTimeoutMs(NaN), MIN_RENDER_TIMEOUT_MS, 'invalid duration falls back to the minimum budget')
  eq(renderTimeoutMs(10), MIN_RENDER_TIMEOUT_MS, 'short sources still get the minimum budget')
}

// 2. FFmpeg progress parsing (used for progress % and stall diagnostics).
{
  const { parseFfmpegProgressSec } = await import('../src/media/ffmpeg.js')
  eq(parseFfmpegProgressSec('frame= 10 time=00:01:02.50 bitrate=1.2kbits/s'), 62.5, 'parses time=00:01:02.50')
  eq(parseFfmpegProgressSec('time=00:00:01.00\ntime=01:02:03.25\n'), 3723.25, 'returns the last progress line')
  eq(parseFfmpegProgressSec('no progress here'), null, 'returns null when no progress is logged')
}

// 3. Encoder selection: real probe wins, explicit env overrides, false probe falls back.
{
  const { selectVideoEncoder, encoderArgs, resetEncoderProbeCache } = await import('../src/media/mediaService.js')

  const probedNvenc = await selectVideoEncoder({ probe: async () => true, env: {} })
  assert(probedNvenc === 'h264_nvenc', 'working NVENC probe selects h264_nvenc')

  const probedCpu = await selectVideoEncoder({ probe: async () => false, env: {} })
  assert(probedCpu === 'libx264', 'failed NVENC probe falls back to libx264')

  const forcedCpu = await selectVideoEncoder({ probe: async () => true, env: { VIDEO_ENCODER: 'x264' } })
  assert(forcedCpu === 'libx264', 'VIDEO_ENCODER=x264 forces libx264')

  const forcedGpu = await selectVideoEncoder({ probe: async () => false, env: { VIDEO_ENCODER: 'nvenc' } })
  assert(forcedGpu === 'h264_nvenc', 'VIDEO_ENCODER=nvenc forces h264_nvenc')

  const gpuArgs = encoderArgs('h264_nvenc')
  assert(gpuArgs.includes('h264_nvenc') && gpuArgs.includes('-cq') && gpuArgs.includes('23'),
    'NVENC args keep the quality settings')
  const cpuArgs = encoderArgs('libx264')
  assert(cpuArgs.includes('libx264') && cpuArgs.includes('veryfast') && cpuArgs.includes('20'),
    'libx264 args keep the fallback quality settings')
  resetEncoderProbeCache()
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
