// Tính toán căn chỉnh giọng đọc / âm thanh cho ảnh trên timeline Media Composer.
// Các hàm thuần túy để có thể kiểm chứng độc lập với UI.

const num = (value, fallback) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/**
 * Đặt giọng đọc đúng vào khoảnh khắc ảnh xuất hiện.
 * Nếu giọng dài hơn cửa sổ ảnh, kéo dài cửa sổ ảnh để lời không bị cắt
 * ("tự căn chỉnh"). Không đẩy/clip khác — hai ảnh vẫn có thể chồng lên nhau.
 */
export function computeNarrationAlignment({ imageStart, imageDuration, audioDuration }) {
  const start = Math.max(0, num(imageStart, 0))
  const imageDur = Math.max(0.1, num(imageDuration, 0.1))
  const audioDur = Math.max(0.1, num(audioDuration, 0.1))

  const imageEnd = start + imageDur
  const voiceEnd = start + audioDur
  const nextImageEnd = Math.max(imageEnd, voiceEnd)

  return {
    voiceStart: start,
    voiceDuration: audioDur,
    voiceEnd,
    imageStart: start,
    imageDuration: Number((nextImageEnd - start).toFixed(3)),
    imageEnd: Number(nextImageEnd.toFixed(3)),
    extended: nextImageEnd > imageEnd + 1e-6,
  }
}

/** Đặt âm thanh "khi ảnh xuất hiện" ngay tại mốc ảnh, không làm đổi cửa sổ ảnh. */
export function computeAppearanceSoundPlacement({ imageStart, audioDuration }) {
  const start = Math.max(0, num(imageStart, 0))
  const duration = Math.max(0.1, num(audioDuration, 0.1))
  return { start, duration, end: Number((start + duration).toFixed(3)) }
}
