// Render budgets for FFmpeg encode stages.
//
// A fixed 20-minute cap killed a legitimate 36-minute 1080p60 render: libx264
// on a laptop CPU runs at ~0.75x realtime, and even NVENC only reaches ~3x, so
// the budget must scale with the source length. A stall watchdog (see
// media/ffmpeg.js) catches real hangs; the absolute cap only has to be
// generous enough to never interrupt a healthy encode.
export const MIN_RENDER_TIMEOUT_MS = 30 * 60 * 1000
export const RENDER_TIMEOUT_PER_SEC_MS = 1500 // 1.5x realtime headroom
export const RENDER_TIMEOUT_CUSHION_MS = 10 * 60 * 1000
// No progress at all for this long means FFmpeg is genuinely stuck.
export const STALL_TIMEOUT_MS = 5 * 60 * 1000

export function renderTimeoutMs(durationSec, {
  minMs = MIN_RENDER_TIMEOUT_MS,
  perSecondMs = RENDER_TIMEOUT_PER_SEC_MS,
  cushionMs = RENDER_TIMEOUT_CUSHION_MS,
} = {}) {
  const dur = Number(durationSec)
  if (!Number.isFinite(dur) || dur <= 0) return minMs
  return Math.max(minMs, Math.round(dur * perSecondMs) + cushionMs)
}

export default { renderTimeoutMs, STALL_TIMEOUT_MS, MIN_RENDER_TIMEOUT_MS }
