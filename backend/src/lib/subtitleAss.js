// Shared cue → ASS renderer. One file drives every mode that burns subtitles
// (SUMMARY, SCRIPT_TO_VIDEO, TRANSLATE_DUB) so the user's style — font and
// text-hugging background colour — lands in the rendered pixels identically.
import { subtitleStyleToAss } from './subtitleStyle.js'
import { sanitizeSubtitleText } from './xssSanitizer.js'

export const TEXT_STYLE_NAME = 'Dub'

export function assTimestamp(sec) {
  const totalCs = Math.max(0, Math.round(Number(sec) * 100))
  const cs = totalCs % 100
  const totalSec = Math.floor(totalCs / 100)
  const s = totalSec % 60
  const m = Math.floor(totalSec / 60) % 60
  const h = Math.floor(totalSec / 3600)
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`
}

const STYLE_FORMAT = 'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding'

/**
 * Build a complete ASS document from cues ([{ start, end, text }]).
 * The style's box positions and wraps the text; the background colour is
 * painted around the glyphs by BorderStyle=3 (never as a full-box layer).
 */
export function buildCuesAss(cues, { width = 1920, height = 1080, style, title } = {}) {
  const layout = subtitleStyleToAss(style, { width, height })
  const header = [
    '[Script Info]',
    `Title: ${String(title || 'SubVideo AI').replace(/[\r\n]/g, ' ')}`,
    'ScriptType: v4.00+',
    `PlayResX: ${Math.max(1, Math.round(Number(width) || 1920))}`,
    `PlayResY: ${Math.max(1, Math.round(Number(height) || 1080))}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    STYLE_FORMAT,
    layout.styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n')

  const lines = []
  for (const cue of cues || []) {
    const text = sanitizeSubtitleText(cue?.text, 'ass')
    if (!text) continue
    const start = assTimestamp(cue.start)
    const end = assTimestamp(cue.end)
    lines.push(`Dialogue: 0,${start},${end},${TEXT_STYLE_NAME},,${layout.marginL},${layout.marginR},0,,{\\pos(${layout.cx},${layout.cy})\\an5}${text}`)
  }
  return header + '\n' + lines.join('\n') + '\n'
}

export default { buildCuesAss, assTimestamp }
