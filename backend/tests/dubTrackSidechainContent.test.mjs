// Regression: buildDubTrack DUB_MIX dùng nhãn [dub] hai lần trong filter graph
// (vừa làm sidechain cho sidechaincompress, vừa vào amix). FFmpeg kéo toàn bộ
// tín hiệu giọng vào cổng sidechain rồi bỏ đi, nên output chỉ còn giọng gốc đã
// duck — giọng lồng AI biến mất dù buildDubTrack "thành công". Test cũ chỉ dùng
// WAV lặng tiếng nên không bắt được. Ở đây nền = sine 440Hz, giọng = sine 880Hz:
// output đúng phải KHÔNG tương quan gần 1 với nền trong cửa sổ giọng.
import fs from 'node:fs'
import path from 'node:path'
import { v4 as uuidv4 } from 'uuid'

process.env.NODE_ENV = 'test'

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const { buildDubTrack } = await import('../src/media/mediaService.js')

function writeSineWav(file, seconds, freq, { sampleRate = 48000, channels = 2, amp = 0.5 } = {}) {
  const numSamples = Math.ceil(seconds * sampleRate)
  const dataSize = numSamples * channels * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt16LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < numSamples; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * freq * (i / sampleRate)) * amp * 32767)
    for (let ch = 0; ch < channels; ch++) buf.writeInt16LE(v, 44 + (i * channels + ch) * 2)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buf)
}

function readMono(file) {
  const buf = fs.readFileSync(file)
  assert(buf.toString('ascii', 0, 4) === 'RIFF', 'output là WAV (RIFF)')
  const channels = buf.readUInt16LE(22)
  const sampleRate = buf.readUInt32LE(24)
  // Duyệt chunk chuẩn WAV: FFmpeg có thể chèn chunk phụ (LIST...) trước 'data'.
  let dataOff = -1, dataSize = 0
  for (let off = 12; off + 8 <= buf.length;) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    if (id === 'data') { dataOff = off + 8; dataSize = size; break }
    off += 8 + size + (size % 2)
  }
  assert(dataOff > 0, 'tìm thấy chunk data trong WAV output')
  const out = []
  for (let i = 0; i < dataSize / 2; i += channels) out.push(buf.readInt16LE(dataOff + i * 2))
  return { samples: out, sampleRate }
}

function pearson(a, b) {
  const n = Math.min(a.length, b.length)
  const ma = a.slice(0, n).reduce((s, v) => s + v, 0) / n
  const mb = b.slice(0, n).reduce((s, v) => s + v, 0) / n
  let num = 0, da = 0, db = 0
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y }
  const den = Math.sqrt(da * db)
  return den ? num / den : 0
}

const root = path.join(process.cwd(), 'storage', 'tmp', `dubtrack_sc_${uuidv4()}`)
try {
  const original = path.join(root, 'original.wav')
  const voice = path.join(root, 'seg_fit_voice.wav')
  writeSineWav(original, 6, 440)
  writeSineWav(voice, 2, 880)

  const out = path.join(root, 'dub_track.wav')
  await buildDubTrack({
    originalMedia: original,
    entries: [{ file: voice, offsetSec: 2, segmentId: 'seg-test', startAtSec: 2, endAtSec: 4 }],
    totalSec: 6,
    out,
    audioMode: 'DUB_MIX', // sidechain ducking mặc định bật
  })

  const { samples, sampleRate } = readMono(out)
  const win = (s, e) => samples.slice(Math.floor(s * sampleRate), Math.floor(e * sampleRate))
  const bg440 = []
  for (let i = Math.floor(2.5 * sampleRate); i < Math.floor(3.5 * sampleRate); i++) {
    bg440.push(Math.round(Math.sin(2 * Math.PI * 440 * (i / sampleRate)) * 0.5 * 32767))
  }
  const corr = pearson(win(2.5, 3.5), bg440)
  const rmsWin = Math.sqrt(win(2.5, 3.5).reduce((s, v) => s + v * v, 0) / Math.max(1, win(2.5, 3.5).length)) / 32768
  assert(rmsWin > 0.03, `cửa sổ có giọng không lặng (RMS=${rmsWin.toFixed(3)})`)
  assert(corr < 0.85, `output chứa giọng 880Hz trộn cùng nền (corr với nền 440 = ${corr.toFixed(3)} < 0.85; bug cũ ~1.0)`)
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}

console.log(failures === 0 ? '\nALL PASS: dub track sidechain content suite passed!' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
