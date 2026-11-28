// Subtitle style contract shared by the editor dialog and the API client.
// Only fonts shipped in the render container are offered, so the exported ASS
// renders identically locally and in Docker. There is deliberately no opacity
// control: the background box is always opaque.

export const FONT_OPTIONS = [
  { value: 'Arial', label: 'Arial (Liberation Sans)' },
  { value: 'Liberation Sans', label: 'Liberation Sans' },
  { value: 'DejaVu Sans', label: 'DejaVu Sans' },
  { value: 'Times New Roman', label: 'Times New Roman' },
  { value: 'Courier New', label: 'Courier New' },
]

export const DEFAULT_SUBTITLE_STYLE = {
  fontFamily: 'Arial',
  bold: true,
  italic: false,
  fontSize: 42,
  fontColor: '#FFFFFF',
  backgroundColor: '#000000',
  box: { x: 0.075, y: 0.83, w: 0.85, h: 0.14 },
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))
const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback)
const hex = (v, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? String(v).toUpperCase() : fallback)

export function clampBox(box) {
  const b = box && typeof box === 'object' ? box : {}
  const w = clamp(num(b.w, DEFAULT_SUBTITLE_STYLE.box.w), 0.01, 1)
  const h = clamp(num(b.h, DEFAULT_SUBTITLE_STYLE.box.h), 0.01, 1)
  return {
    x: clamp(num(b.x, DEFAULT_SUBTITLE_STYLE.box.x), 0, 1 - w),
    y: clamp(num(b.y, DEFAULT_SUBTITLE_STYLE.box.y), 0, 1 - h),
    w,
    h,
  }
}

export function normalizeSubtitleStyle(input) {
  const s = input && typeof input === 'object' ? input : {}
  const d = DEFAULT_SUBTITLE_STYLE
  return {
    fontFamily: FONT_OPTIONS.some((f) => f.value === s.fontFamily) ? s.fontFamily : d.fontFamily,
    bold: Boolean(s.bold ?? d.bold),
    italic: Boolean(s.italic ?? d.italic),
    fontSize: Math.round(clamp(num(s.fontSize, d.fontSize), 12, 120)),
    fontColor: hex(s.fontColor, d.fontColor),
    backgroundColor: hex(s.backgroundColor, d.backgroundColor),
    box: clampBox(s.box),
  }
}

// ASS colours use &HAABBGGRR, not CSS #RRGGBB.
export function hexToAssColor(value) {
  const m = /^#([0-9a-fA-F]{6})$/.test(String(value || '')) ? String(value).slice(1) : null
  if (!m) return '&H00000000'
  const r = m.slice(0, 2).toUpperCase()
  const g = m.slice(2, 4).toUpperCase()
  const b = m.slice(4, 6).toUpperCase()
  return `&H00${b}${g}${r}`
}
