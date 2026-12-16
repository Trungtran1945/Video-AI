// Watermark config contract shared by the editor dialog and the API client.
// Mirrors backend/src/lib/watermark.js: frame-relative ratios, height derived
// from the image/video aspects so a placement scales to any output size.

export const WATERMARK_LIMITS = {
  minWidthRatio: 0.03,
  maxWidthRatio: 0.9,
  minOpacity: 0.05,
  maxOpacity: 1,
  maxImageBytes: 10 * 1024 * 1024,
}

export const DEFAULT_WATERMARK_CONFIG = {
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
}

export const WATERMARK_PRESET_MARGIN = 0.04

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

function ctxAspects(input, ctx) {
  const s = input && typeof input === 'object' ? input : {}
  const imageAspect = num(ctx?.imageAspect, null)
    || (posInt(s.imageWidth) && posInt(s.imageHeight) ? s.imageWidth / s.imageHeight : null)
  const videoAspect = num(ctx?.videoAspect, null)
  return { imageAspect, videoAspect }
}

export function computeWatermarkHeightRatio(config, ctx = {}) {
  const { imageAspect, videoAspect } = ctxAspects(config, ctx)
  const w = num(config?.widthRatio, null)
  if (w === null || !imageAspect || !videoAspect) return null
  return (w * videoAspect) / imageAspect
}

export function normalizeWatermarkConfig(input, ctx = {}) {
  const s = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const d = DEFAULT_WATERMARK_CONFIG
  const widthRatio = round3(clamp(num(s.widthRatio, d.widthRatio), WATERMARK_LIMITS.minWidthRatio, WATERMARK_LIMITS.maxWidthRatio))
  const opacity = round3(clamp(num(s.opacity, d.opacity), WATERMARK_LIMITS.minOpacity, WATERMARK_LIMITS.maxOpacity))
  const hRatio = computeWatermarkHeightRatio({ ...s, widthRatio }, ctx)
  const maxY = hRatio === null ? 0.98 : Math.max(0, 1 - hRatio)
  return {
    enabled: Boolean(s.enabled ?? d.enabled),
    imageKey: typeof s.imageKey === 'string' && s.imageKey.trim() ? s.imageKey.trim() : null,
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

// 'se' resize changes width only (height follows the image aspect); the
// top-left corner never moves during a resize.
export function applyWatermarkDrag(input, mode, dx, dy, ctx = {}) {
  const s = normalizeWatermarkConfig(input, ctx)
  const safeDx = Number.isFinite(dx) ? dx : 0
  const safeDy = Number.isFinite(dy) ? dy : 0
  if (mode === 'se') {
    const widthRatio = clamp(s.widthRatio + safeDx, WATERMARK_LIMITS.minWidthRatio, Math.min(WATERMARK_LIMITS.maxWidthRatio, 1 - s.x))
    return normalizeWatermarkConfig({ ...s, widthRatio }, ctx)
  }
  return normalizeWatermarkConfig({ ...s, x: s.x + safeDx, y: s.y + safeDy }, ctx)
}

export function updateWatermarkField(input, field, value, ctx = {}) {
  const s = normalizeWatermarkConfig(input, ctx)
  if (!['x', 'y', 'widthRatio', 'opacity'].includes(field)) return s
  return normalizeWatermarkConfig({ ...s, [field]: value }, ctx)
}

export function presetWatermarkPosition(input, preset, ctx = {}) {
  const s = normalizeWatermarkConfig(input, ctx)
  const m = WATERMARK_PRESET_MARGIN
  const hRatio = computeWatermarkHeightRatio(s, ctx) ?? 0
  const spots = {
    'top-left': { x: m, y: m },
    'top-right': { x: 1 - m - s.widthRatio, y: m },
    center: { x: (1 - s.widthRatio) / 2, y: Math.max(0, (1 - hRatio) / 2) },
    'bottom-left': { x: m, y: 1 - m - hRatio },
    'bottom-right': { x: 1 - m - s.widthRatio, y: 1 - m - hRatio },
  }
  const spot = spots[preset] || spots['bottom-right']
  return normalizeWatermarkConfig({ ...s, ...spot }, ctx)
}
