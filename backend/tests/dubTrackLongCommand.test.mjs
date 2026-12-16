// Regression: dubbing a long video has hundreds of voice segments. Passing
// every input path + the whole filter graph on the command line overflows
// Windows' 32K command-line limit (spawn ENAMETOOLONG). The mix must stay
// runnable with a few hundred inputs.
import fs from 'node:fs'
import path from 'node:path'
import { v4 as uuidv4 } from 'uuid'

process.env.NODE_ENV = 'test'

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const { buildDubTrack, probe } = await import('../src/media/mediaService.js')

function writeSilentWav(file, seconds, { sampleRate = 48000, channels = 2 } = {}) {
  const numSamples = Math.ceil(seconds * sampleRate)
  const dataSize = numSamples * channels * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buf)
}

const root = path.join(process.cwd(), 'storage', 'tmp', `dubtrack_long_${uuidv4()}`)
try {
  const original = path.join(root, 'original.wav')
  writeSilentWav(original, 1)

  // 220 voice entries with realistic (long uuid) filenames: pre-fix this is
  // ~35KB of command line (inputs + inline filter graph) > 32K limit.
  const entries = []
  for (let i = 0; i < 220; i++) {
    const file = path.join(root, `seg_fit_${uuidv4()}.wav`)
    writeSilentWav(file, 0.05)
    const start = i * 0.004
    entries.push({ file, offsetSec: start, segmentId: uuidv4(), startAtSec: start, endAtSec: start + 0.05 })
  }

  const out = path.join(root, 'dub_track.wav')
  let error = null
  try {
    await buildDubTrack({ originalMedia: original, entries, totalSec: 1, out, audioMode: 'DUB_MIX' })
  } catch (e) {
    error = e
  }
  assert(error === null, `buildDubTrack with 220 inputs does not fail${error ? ` (got: ${error.message.slice(0, 1200)})` : ''}`)
  assert(fs.existsSync(out), 'mixed dub track file was produced')
  if (fs.existsSync(out)) {
    const dur = (await probe(out)).durationSec
    assert(Math.abs(dur - 1) < 0.5, `mixed track duration follows the source (${dur}s ≈ 1s)`)
  }
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}

console.log(failures === 0 ? '\nALL PASS: dub track long-command suite passed!' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
