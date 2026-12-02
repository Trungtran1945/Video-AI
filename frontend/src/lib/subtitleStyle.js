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
const num = (v, fallback) => (
  (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v))
    ? Number(v)
    : fallback
)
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

export function computeContentBox(containerSize, videoSize) {
  const cw = num(containerSize?.width, 0)
  const ch = num(containerSize?.height, 0)
  if (cw <= 0 || ch <= 0) return null
  const vw = num(videoSize?.width, 0)
  const vh = num(videoSize?.height, 0)
  if (vw > 0 && vh > 0) {
    const scale = Math.min(cw / vw, ch / vh)
    const w = vw * scale
    const h = vh * scale
    return { x: (cw - w) / 2, y: (ch - h) / 2, w, h }
  }
  return { x: 0, y: 0, w: cw, h: ch }
}

export function applyBoxDrag(startBox, mode, dx, dy) {
  const s = clampBox(startBox)
  const safeDx = Number.isFinite(dx) ? dx : 0
  const safeDy = Number.isFinite(dy) ? dy : 0
  if (mode === 'move') {
    return clampBox({ ...s, x: s.x + safeDx, y: s.y + safeDy })
  }
  const MIN = 0.01
  const right = s.x + s.w
  const bottom = s.y + s.h
  let { x, y, w, h } = s
  const m = String(mode || '')
  if (m.includes('w')) {
    const nx = clamp(s.x + safeDx, 0, right - MIN)
    x = nx
    w = right - nx
  }
  if (m.includes('e')) {
    w = clamp(s.w + safeDx, MIN, 1 - s.x)
  }
  if (m.includes('n')) {
    const ny = clamp(s.y + safeDy, 0, bottom - MIN)
    y = ny
    h = bottom - ny
  }
  if (m.includes('s')) {
    h = clamp(s.h + safeDy, MIN, 1 - s.y)
  }
  return clampBox({ x, y, w, h })
}

export function updateBoxField(box, field, rawRatio) {
  const cur = clampBox(box)
  const val = num(rawRatio, null)
  if (val === null) return cur
  if (field === 'x') {
    const x = clamp(val, 0, 0.99)
    return clampBox({ ...cur, x, w: clamp(cur.w, 0.01, 1 - x) })
  }
  if (field === 'y') {
    const y = clamp(val, 0, 0.99)
    return clampBox({ ...cur, y, h: clamp(cur.h, 0.01, 1 - y) })
  }
  if (field === 'w') {
    const w = clamp(val, 0.01, 1)
    return clampBox({ ...cur, w, x: clamp(cur.x, 0, 1 - w) })
  }
  if (field === 'h') {
    const h = clamp(val, 0.01, 1)
    return clampBox({ ...cur, h, y: clamp(cur.y, 0, 1 - h) })
  }
  return cur
}

export function computePreviewFontSize(fontSize, previewHeight) {
  const base = clamp(num(fontSize, DEFAULT_SUBTITLE_STYLE.fontSize), 12, 120)
  const hRaw = num(previewHeight, 0)
  const h = hRaw > 0 ? hRaw : 288
  const scaled = clamp((base * h) / 720, 3, 120)
  return Math.round(scaled * 10) / 10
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
