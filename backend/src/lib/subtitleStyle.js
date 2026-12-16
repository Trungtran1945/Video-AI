// Shared subtitle style helpers — pure functions, no I/O.
// ASS colours are &HAABBGGRR; the box is mapped to wrap margins + a centre anchor.

export const SUBTITLE_FONT_FAMILIES = [
  'Arial',
  'Liberation Sans',
  'DejaVu Sans',
  'Times New Roman',
  'Courier New',
]

export const DEFAULT_SUBTITLE_STYLE = Object.freeze({
  fontFamily: 'Arial',
  bold: true,
  italic: false,
  fontSize: 42,
  fontColor: '#FFFFFF',
  backgroundColor: '#000000',
  box: Object.freeze({ x: 0.075, y: 0.83, w: 0.85, h: 0.14 }),
})

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
const num = (v, fallback) => (
  (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v))
    ? Number(v)
    : fallback
)
const hex = (v, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toUpperCase() : fallback)

export function normalizeSubtitleStyle(input) {
  const s = input && typeof input === 'object' ? input : {}
  const d = DEFAULT_SUBTITLE_STYLE
  const box = s.box && typeof s.box === 'object' ? s.box : {}
  const w = clamp(num(box.w, d.box.w), 0.01, 1)
  const h = clamp(num(box.h, d.box.h), 0.01, 1)
  return {
    fontFamily: SUBTITLE_FONT_FAMILIES.includes(s.fontFamily) ? s.fontFamily : d.fontFamily,
    bold: Boolean(s.bold ?? d.bold),
    italic: Boolean(s.italic ?? d.italic),
    fontSize: Math.round(clamp(num(s.fontSize, d.fontSize), 12, 120)),
    fontColor: hex(s.fontColor, d.fontColor),
    backgroundColor: hex(s.backgroundColor, d.backgroundColor),
    box: {
      x: clamp(num(box.x, d.box.x), 0, 1 - w),
      y: clamp(num(box.y, d.box.y), 0, 1 - h),
      w,
      h,
    },
  }
}

// JSONB columns in this repo are written through sanitizeVal() (JSON.stringify)
// and read back as JSON strings, so callers must parse before normalising.
export function parseSubtitleStyle(value) {
  if (value === null || value === undefined || value === '') return null
  let raw = value
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch (_) { return null }
  }
  return normalizeSubtitleStyle(raw)
}

export function hexToAssColor(value) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(value || ''))
  if (!m) return '&H00000000'
  const [r, g, b] = [0, 2, 4].map((i) => m[1].slice(i, i + 2).toUpperCase())
  return `&H00${b}${g}${r}`
}

// Font size is authored against a 720p baseline; scale it with frame height
// so the box ratios and the glyphs stay proportional at any resolution.
//
// The box the user draws in the dialog (x/y/w/h) is a layout region, not a
// painted slab: it defines the wrap margins and the centre anchor. The
// background colour must only surround the glyphs, exactly like the dialog
// preview — BorderStyle=3 draws that opaque, text-hugging box (libass reads
// its fill from OutlineColour; BackColour is only used for shadows).
export function subtitleStyleToAss(style, { width, height }) {
  const s = normalizeSubtitleStyle(style)
  const W = Math.max(1, Math.round(Number(width) || 1280))
  const H = Math.max(1, Math.round(Number(height) || 720))
  const fontSize = Math.max(1, Math.round(s.fontSize * H / 720))
  const marginL = Math.round(s.box.x * W)
  const marginR = Math.round((1 - s.box.x - s.box.w) * W)
  const cx = Math.round((s.box.x + s.box.w / 2) * W)
  const cy = Math.round((s.box.y + s.box.h / 2) * H)
  const textColour = hexToAssColor(s.fontColor)
  const boxColour = hexToAssColor(s.backgroundColor)
  // Padding around the glyphs. Proportional to the font so the box looks the
  // same at 720p and 1080p (the preview uses ~0.25em of padding).
  const padding = Math.max(1, Math.round(fontSize * 0.22))
  const styleLine = [
    'Style: Dub', s.fontFamily, fontSize,
    textColour, '&H000000FF', boxColour, boxColour,
    s.bold ? -1 : 0, s.italic ? -1 : 0, 0, 0, 100, 100, 0, 0,
    3, padding, 0, 5, marginL, marginR, 0, 1,
  ].join(',')
  return { fontSize, marginL, marginR, cx, cy, padding, styleLine, textColour, boxColour }
}
