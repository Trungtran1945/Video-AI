import fs from 'node:fs'
import { ffmpeg, probe } from './ffmpeg.js'
import {
  parseWatermarkConfig,
  watermarkToPixels,
  buildWatermarkFilter,
} from '../lib/watermark.js'
import { projectDir, resolveStorageKey } from '../pipeline/context.js'
import { isPathInside } from '../lib/safePath.js'

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000

function watermarkError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

// Burn a still watermark image onto a finished video (video re-encoded,
// audio copied). Throws WATERMARK_IMAGE_* — callers must not silently
// fall back to a clean render when the user asked for protection.
export async function applyWatermark({ input, watermarkPath, config, output, videoInfo, imageInfo, signal, timeout = DEFAULT_TIMEOUT_MS } = {}) {
  if (!watermarkPath || !fs.existsSync(watermarkPath)) {
    throw watermarkError(
      'WATERMARK_IMAGE_MISSING',
      `WATERMARK_IMAGE_MISSING: Ảnh watermark không tồn tại (${watermarkPath || 'trống'}). Hãy tải lại ảnh ở mục Watermark rồi render lại.`,
    )
  }
  if (!input || !fs.existsSync(input)) {
    throw watermarkError('WATERMARK_INPUT_MISSING', `WATERMARK_INPUT_MISSING: Video đầu vào không tồn tại: ${input || 'trống'}`)
  }

  const vInfo = videoInfo && Number(videoInfo.width) > 0 && Number(videoInfo.height) > 0
    ? videoInfo
    : await probe(input)

  let iw = Number(imageInfo?.width) || Number(config?.imageWidth) || 0
  let ih = Number(imageInfo?.height) || Number(config?.imageHeight) || 0
  if (!(iw > 0) || !(ih > 0)) {
    const probed = await probe(watermarkPath).catch(() => null)
    if (probed && probed.width > 0 && probed.height > 0) {
      iw = probed.width
      ih = probed.height
    }
  }
  if (!(iw > 0) || !(ih > 0)) {
    throw watermarkError('WATERMARK_IMAGE_INVALID', 'WATERMARK_IMAGE_INVALID: Không đọc được kích thước ảnh watermark. Hãy tải lại ảnh PNG/JPG/WebP khác.')
  }

  const pixels = watermarkToPixels(config, {
    videoWidth: vInfo.width,
    videoHeight: vInfo.height,
    imageWidth: iw,
    imageHeight: ih,
  })
  const filter = buildWatermarkFilter(pixels, pixels.opacity)

  try {
    await ffmpeg([
      '-y',
      '-i', input,
      '-loop', '1', '-i', watermarkPath,
      '-filter_complex', filter,
      '-map', '[vout]',
      '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-c:a', 'copy',
      ...(String(output || '').toLowerCase().endsWith('.mp4') ? ['-movflags', '+faststart'] : []),
      '-shortest',
      output,
    ], { signal, timeout })
  } catch (err) {
    try { if (output && fs.existsSync(output)) fs.unlinkSync(output) } catch (_) {}
    throw err
  }
  return { pixels, output }
}

// Render-stage entry point: applies the project's watermark config (from
// parsed project params) onto `input`, writing to `output`. Returns false
// when watermarking is disabled; throws when enabled but unusable.
export async function maybeApplyWatermark({ project, params, input, output, videoInfo, signal, timeout } = {}) {
  const cfg = parseWatermarkConfig(params?.watermark)
  if (!cfg?.enabled) return false

  const dir = projectDir(project.id)
  const abs = cfg.imageKey ? resolveStorageKey(cfg.imageKey) : null
  const expectedPrefix = `projects/${project.id}/watermark/`
  if (!cfg.imageKey || !abs || !cfg.imageKey.startsWith(expectedPrefix) || !isPathInside(dir, abs)) {
    throw watermarkError(
      'WATERMARK_IMAGE_INVALID',
      'WATERMARK_IMAGE_INVALID: Đường dẫn ảnh watermark không hợp lệ cho dự án này. Hãy tải lại ảnh ở mục Watermark.',
    )
  }
  if (!fs.existsSync(abs)) {
    throw watermarkError(
      'WATERMARK_IMAGE_MISSING',
      'WATERMARK_IMAGE_MISSING: Ảnh watermark đã bị mất khỏi kho lưu trữ. Hãy tải lại ảnh ở mục Watermark rồi render lại.',
    )
  }

  await applyWatermark({ input, watermarkPath: abs, config: cfg, output, videoInfo, signal, timeout })
  return true
}
