// Post-render gate: sau khi mux, giọng lồng phải THẬT SỰ có trong file đầu ra.
// Bug đã xảy ra: buildDubTrack nuốt tín hiệu giọng (sidechain dùng lại nhãn)
// nhưng dub.render vẫn "success" và output chỉ chứa giọng gốc đã duck — RMS
// hai bản gần như nhau nên chỉ tương quan sóng với bản gốc mới phân biệt được:
// bản hỏng corr ≈ 1.0 mọi cửa sổ thoại, bản đúng corr tụt rõ rệt.
import fs from 'node:fs'
import path from 'node:path'
import { v4 as uuidv4 } from 'uuid'

process.env.NODE_ENV = 'test'

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const media = await import('../src/media/mediaService.js')
const verifyDubbedOutput = media.verifyDubbedOutput
assert(typeof verifyDubbedOutput === 'function', 'mediaService export verifyDubbedOutput')

function writeMixWav(file, seconds, tracks, { sampleRate = 48000, channels = 2 } = {}) {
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
    let v = 0
    for (const t of tracks) v += Math.sin(2 * Math.PI * t.freq * (i / sampleRate)) * t.amp
    const s = Math.max(-32767, Math.min(32767, Math.round(v * 32767)))
    for (let ch = 0; ch < channels; ch++) buf.writeInt16LE(s, 44 + (i * channels + ch) * 2)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buf)
}

const root = path.join(process.cwd(), 'storage', 'tmp', `dubgate_${uuidv4()}`)
try {
  if (typeof verifyDubbedOutput === 'function') {
    const original = path.join(root, 'original.wav')
    writeMixWav(original, 6, [{ freq: 440, amp: 0.5 }])

    const entries = [
      { startAtSec: 0.5, endAtSec: 1.5 },
      { startAtSec: 2, endAtSec: 3 },
      { startAtSec: 3.5, endAtSec: 4.5 },
    ]

    // Bản hỏng kiểu cũ: chỉ giọng gốc đã duck (scaled), không có giọng AI.
    const bugFinal = path.join(root, 'final_bug.wav')
    writeMixWav(bugFinal, 6, [{ freq: 440, amp: 0.18 }])
    const bug = await verifyDubbedOutput({ finalFile: bugFinal, originalMedia: original, entries })
    assert(bug.sampledWindows >= 3, `bản hỏng: sampledWindows >= 3 (được ${bug.sampledWindows})`)
    assert(bug.medianCorrelation > 0.9, `bản hỏng: medianCorrelation > 0.9 (được ${bug.medianCorrelation})`)
    assert(bug.pass === false, 'bản hỏng: gate pass=false (phải chặn)')

    // Bản đúng: nền duck + giọng 880Hz trộn vào.
    const goodFinal = path.join(root, 'final_good.wav')
    writeMixWav(goodFinal, 6, [{ freq: 440, amp: 0.12 }, { freq: 880, amp: 0.45 }])
    const good = await verifyDubbedOutput({ finalFile: goodFinal, originalMedia: original, entries })
    assert(good.pass === true, `bản đúng: gate pass=true (corr=${good.medianCorrelation})`)
    assert(good.medianCorrelation < 0.85, `bản đúng: medianCorrelation < 0.85 (được ${good.medianCorrelation})`)

    // Bản lặng tiếng hẳn: cũng phải chặn.
    const silentFinal = path.join(root, 'final_silent.wav')
    writeMixWav(silentFinal, 6, [])
    const silent = await verifyDubbedOutput({ finalFile: silentFinal, originalMedia: original, entries })
    assert(silent.pass === false, 'bản lặng tiếng: gate pass=false (phải chặn)')
  }
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch (_) {}
}

console.log(failures === 0 ? '\nALL PASS: dub render output gate suite passed!' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)
