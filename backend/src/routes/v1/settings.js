import { Router } from 'express'
import { queryOne, runReturningOne } from '../../db/query.js'
import { authMiddleware } from '../../middleware/auth.js'
import { sendError } from '../../lib/httpError.js'
import { validateBody } from '../../middleware/validate.js'
import { updateSettingsSchema } from '../../validation/schemas.js'
import { protectFields } from '../../middleware/massAssignment.js'
import { sensitiveNoCache } from '../../middleware/securityHeaders.js'
import { normalizeSubtitleStyle, parseSubtitleStyle } from '../../lib/subtitleStyle.js'

const router = Router()
router.use(authMiddleware)
router.use(sensitiveNoCache)

// settings PK is user_id (no id column) — always SELECT/UPDATE by user_id.
const ALLOWED = [
  'default_language',
  'default_style',
  'default_duration',
  'max_retries',
  'auto_upload_youtube',
  'notify_on_complete',
  'active_llm_provider',
  'active_image_provider',
  'active_video_provider',
  'active_voice_provider',
  'active_subtitle_provider',
  'voice_provider',
  'aspect_ratio',
  'default_subtitle_style',
]
// Booleans/ints stored in settings
const BOOL_FIELDS = new Set(['auto_upload_youtube', 'notify_on_complete'])
const INT_FIELDS = new Set(['default_duration', 'max_retries'])

function formatSettings(row) {
  if (!row) return row
  return { ...row, default_subtitle_style: parseSubtitleStyle(row.default_subtitle_style) }
}

async function getOrCreateSettings(userId) {
  let s = await queryOne('SELECT * FROM settings WHERE user_id = ?', [userId])
  if (!s) {
    s = await runReturningOne(
      'INSERT INTO settings (user_id) VALUES (?) ON CONFLICT DO NOTHING',
      [userId],
      'SELECT * FROM settings WHERE user_id = ?',
      [userId],
      { op: 'insert.settings' }
    )
  }
  return s
}

const MAX_STRING_LEN = 1024
const ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1', '4:3'])
function normalize(patch) {
  const out = {}
  for (const f of ALLOWED) {
    if (patch[f] === undefined) continue
    if (f === 'default_subtitle_style') {
      if (patch[f] === null || patch[f] === '') {
        out[f] = null
        continue
      }
      let raw = patch[f]
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw) } catch (_) {
          const err = new Error('default_subtitle_style must be a JSON object')
          err.code = 'INVALID_SUBTITLE_STYLE'
          err.field = f
          throw err
        }
      }
      out[f] = normalizeSubtitleStyle(raw)
      continue
    }
    if (BOOL_FIELDS.has(f)) {
      out[f] = Boolean(patch[f])
      continue
    }
    if (INT_FIELDS.has(f)) {
      out[f] = Number(patch[f]) || 0
      continue
    }
    const s = String(patch[f])
    // Không phình database bằng string MBs: mỗi field ≤1KB, quá → 400.
    if (s.length > MAX_STRING_LEN) {
      const err = new Error(`Field '${f}' exceeds ${MAX_STRING_LEN} characters`)
      err.code = 'FIELD_TOO_LONG'
      err.field = f
      throw err
    }
    if (f === 'aspect_ratio' && s && !ASPECT_RATIOS.has(s)) {
      const err = new Error(`aspect_ratio must be one of ${[...ASPECT_RATIOS].join(', ')}`)
      err.code = 'INVALID_ASPECT_RATIO'
      err.field = f
      throw err
    }
    out[f] = s
  }
  return out
}

// GET /api/v1/settings
router.get('/', async (req, res) => {
  try {
    res.json(formatSettings(await getOrCreateSettings(req.user.id)))
  } catch (err) {
    console.error('Get settings error:', err)
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error')
  }
})

// PUT /api/v1/settings
// NOTE: auto_upload_youtube/notify_on_complete được lưu nhưng chưa có consumer
// (gỡ khỏi UI Settings.jsx) — giữ cột để tương thích, không mở rộng thêm flag
// không-consumer mới.
router.put('/', validateBody(updateSettingsSchema), protectFields(['user_id', 'id', 'role']), async (req, res) => {
  try {
    await getOrCreateSettings(req.user.id)
    let patch
    try {
      patch = normalize(req.body || {})
    } catch (validationErr) {
      return sendError(res, 400, 'VALIDATION', validationErr.message, { field: validationErr.field })
    }
    const cols = Object.keys(patch)
    if (!cols.length) return res.json(formatSettings(await getOrCreateSettings(req.user.id)))
    const sql = `UPDATE settings SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE user_id = ?`
    // Response row read in the same write-lock slot BEFORE persisting.
    let s = await runReturningOne(
      sql,
      [...cols.map((c) => patch[c]), req.user.id],
      'SELECT * FROM settings WHERE user_id = ?',
      [req.user.id],
      { op: 'update.settings' }
    )
    if (!s) s = await getOrCreateSettings(req.user.id)
    res.json(formatSettings(s))
  } catch (err) {
    console.error('Update settings error:', err)
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error')
  }
})

export default router
