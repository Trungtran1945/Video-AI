// Resolve the subtitle style a render must use.
//
// Precedence: explicit per-project style wins; otherwise the user's current
// "Cài đặt chung" default applies. The second step is what makes the global
// setting effective for projects created before the default was set.
import { queryOne as defaultQueryOne } from '../db/query.js'
import { normalizeSubtitleStyle, parseSubtitleStyle } from '../lib/subtitleStyle.js'

const GLOBAL_STYLE_SQL = `
  SELECT s.default_subtitle_style
  FROM settings s
  JOIN projects p ON p.user_id = s.user_id
  WHERE p.id = ?
`

export async function resolveProjectSubtitleStyle(projectId, params = {}, { queryOne = defaultQueryOne } = {}) {
  const explicit = parseSubtitleStyle(params?.subtitleStyle)
  if (explicit) return explicit
  const row = await queryOne(GLOBAL_STYLE_SQL, [projectId])
  // Always return a complete usable style: renders must never crash or fall
  // back to libass defaults when the settings row is missing/invalid.
  return normalizeSubtitleStyle(parseSubtitleStyle(row?.default_subtitle_style))
}

export default { resolveProjectSubtitleStyle }
