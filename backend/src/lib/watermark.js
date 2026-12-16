// Watermark config contract — pure functions, no I/O.
// Positions are frame-relative ratios (0..1) so a placement authored on a
// preview maps to any output resolution; height follows the image aspect.

export const WATERMARK_LIMITS = Object.freeze({
  minWidthRatio: 0.03,
  maxWidthRatio: 0.9,
  minOpacity: 0.05,
  maxOpacity: 1,
  maxImageBytes: 10 * 1024 * 1024,
  maxImageDimension: 8192,
})

export const DEFAULT_WATERMARK_CONFIG = Object.freeze({
  enabled: false,
  imageKey: null,
  imageName: null,
  imageWidth: null,
  imageHeight: null,
  x: 0.78,
  y: 0.88,
  widthRatio: 0.18,
  opacity: 0.6,
  updatedAt: null,
})

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
const num = (v, fallback) => (
  (typeof v === 'number' || (typeof v === 'string' && v.trim() !== ''))
  && Number.isFinite(Number(v))
    ? Number(v)
    : fallback
)
const round3 = (n) => Math.round(n * 1000) / 1000
const posInt = (v) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n > 0 ? n : null
}

// Height as a frame-relative ratio, derivable only with both aspects known.
export function watermarkHeightRatio(config, { imageAspect, videoAspect } = {}) {
  const w = num(config?.widthRatio, null)
  const ia = num(imageAspect, null)
  const va = num(videoAspect, null)
  if (w === null || !ia || ia <= 0 || !va || va <= 0) return null
  return (w * va) / ia
}

export function normalizeWatermarkConfig(input, ctx = {}) {
  const s = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const d = DEFAULT_WATERMARK_CONFIG
  const widthRatio = round3(clamp(num(s.widthRatio, d.widthRatio), WATERMARK_LIMITS.minWidthRatio, WATERMARK_LIMITS.maxWidthRatio))
  const opacity = round3(clamp(num(s.opacity, d.opacity), WATERMARK_LIMITS.minOpacity, WATERMARK_LIMITS.maxOpacity))
  const imageKey = typeof s.imageKey === 'string' && s.imageKey.trim() ? s.imageKey.trim() : null
  const hRatio = watermarkHeightRatio({ widthRatio }, ctx)
  const maxY = hRatio === null ? 0.98 : Math.max(0, 1 - hRatio)
  return {
    // Enabled without an uploaded image can never render — normalise it off.
    enabled: Boolean(s.enabled) && Boolean(imageKey),
    imageKey,
    imageName: typeof s.imageName === 'string' && s.imageName.trim() ? s.imageName.trim() : null,
    imageWidth: posInt(s.imageWidth),
    imageHeight: posInt(s.imageHeight),
    x: round3(clamp(num(s.x, d.x), 0, 1 - widthRatio)),
    y: round3(clamp(num(s.y, d.y), 0, maxY)),
    widthRatio,
    opacity,
    updatedAt: typeof s.updatedAt === 'string' && s.updatedAt ? s.updatedAt : null,
  }
}

// Params are stored as JSON text; accept both parsed and raw values.
export function parseWatermarkConfig(value) {
  if (value === null || value === undefined || value === '') return null
  let raw = value
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch (_) { return null }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return normalizeWatermarkConfig(raw)
}

// Ratios -> integer pixels, clamped so the box always fits the frame.
export function watermarkToPixels(config, { videoWidth, videoHeight, imageWidth, imageHeight } = {}) {
  const cfg = config && typeof config === 'object' ? config : {}
  const vw = Math.max(1, Math.round(num(videoWidth, 1280)))
  const vh = Math.max(1, Math.round(num(videoHeight, 720)))
  const iw = posInt(imageWidth) || posInt(cfg.imageWidth) || 600
  const ih = posInt(imageHeight) || posInt(cfg.imageHeight) || 200

  let width = clamp(Math.round(num(cfg.widthRatio, DEFAULT_WATERMARK_CONFIG.widthRatio) * vw), 1, vw)
  let height = Math.round((width * ih) / iw)
  if (height > vh) {
    height = vh
    width = clamp(Math.round((height * iw) / ih), 1, vw)
  }
  height = clamp(height, 1, vh)

  const x = clamp(Math.round(num(cfg.x, 0) * vw), 0, vw - width)
  const y = clamp(Math.round(num(cfg.y, 0) * vh), 0, vh - height)
  const opacity = clamp(num(cfg.opacity, 1), 0, 1)
  return { x, y, width, height, opacity }
}

export function buildWatermarkFilter(pixels, opacity) {
  const aa = clamp(num(opacity, 1), 0, 1).toFixed(2)
  const { x, y, width, height } = pixels
  return `[1:v]format=rgba,scale=${width}:${height}:flags=lanczos,colorchannelmixer=aa=${aa}[wm];`
    + `[0:v][wm]overlay=x=${x}:y=${y}:format=auto,setsar=1[vout]`
}
