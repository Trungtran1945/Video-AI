import api from './client'

const unwrapAssets = (data) => {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.assets)) return data.assets;
  return [];
};

export const projectsApi = {
  list: (params) => api.get('/projects', { params }).then((r) => r.data),
  get: (id) => api.get(`/projects/${id}`).then((r) => r.data),
  create: (body) => api.post('/projects', body).then((r) => r.data),
  rename: (id, title) => api.patch(`/projects/${id}`, { title }).then((r) => r.data),
  update: (id, body) => api.patch(`/projects/${id}`, body).then((r) => r.data),
  // GET /projects/:id đã kèm timeline — endpoint timeline rời không có call-site → gỡ.
  regenerate: (id, fromStage) =>
    api.post(`/projects/${id}/regenerate`, fromStage ? { fromStage } : {}).then((r) => r.data),
  updateDubbing: (id, body) => api.patch(`/projects/${id}/dubbing`, body).then((r) => r.data),
  updateSubtitleStyle: (id, body) => api.patch(`/projects/${id}/subtitle-style`, body).then((r) => r.data),
  uploadWatermarkImage: (id, file) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post(`/projects/${id}/watermark/image`, fd).then((r) => r.data)
  },
  updateWatermark: (id, body) => api.patch(`/projects/${id}/watermark`, body).then((r) => r.data),
  deleteWatermarkImage: (id) => api.delete(`/projects/${id}/watermark/image`).then((r) => r.data),
  remove: (id) => api.delete(`/projects/${id}`).then((r) => r.data),
  // Pipeline tự chạy sau POST /projects; chạy lại dùng regenerate()/retryJob()/redub().
  // Hai endpoint start thủ công của backend không có nút UI nào gọi → gỡ khỏi client.
  // D1 (YAGNI — gỡ dead client): GET jobs 0 call-site (detail dùng p.jobs inline từ
  // GET /projects/:id). BE giữ route generation.js:74 cho backward-compat.
  retryJob: (id, type) => api.post(`/projects/${id}/jobs/${type}/retry`).then((r) => r.data),
  // Group 1: Cancel pipeline
  cancel: (id) => api.post(`/projects/${id}/cancel`).then((r) => r.data),
  transcript: (id) => api.get(`/projects/${id}/transcript`).then((r) => r.data),
  updateTranscript: (id, segments, revision) =>
    api.put(`/projects/${id}/transcript`, { segments, revision }).then((r) => r.data),
  // Selective Re-run for individual segments
  retranslateSegment: (id, segmentId, body = {}) =>
    api.post(`/projects/${id}/segments/${segmentId}/retranslate`, body).then((r) => r.data),
  redubSegment: (id, segmentId, body = {}) =>
    api.post(`/projects/${id}/segments/${segmentId}/redub`, body).then((r) => r.data),
  patchSegmentTranslation: (id, segmentId, translation, revision) =>
    api.patch(`/projects/${id}/segments/${segmentId}/translation`, { translation, revision }).then((r) => r.data),
  redub: (id) => api.post(`/projects/${id}/translate-dub/redub`).then((r) => r.data),
  // Per-project glossary (phase 1: API only, chưa có UI quản lý)
  glossary: (id) => api.get(`/projects/${id}/glossary`).then((r) => r.data),
  addGlossaryTerm: (id, body) => api.post(`/projects/${id}/glossary`, body).then((r) => r.data),
  deleteGlossaryTerm: (id, termId) => api.delete(`/projects/${id}/glossary/${termId}`).then((r) => r.data),
  // SCRIPT_TO_VIDEO APIs
  uploadScript: (file) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post('/script-uploads', fd).then((r) => r.data)
  },
  updateScriptSegment: (id, segmentId, body) =>
    api.patch(`/projects/${id}/script/segments/${segmentId}`, body).then((r) => r.data),
  generateScriptVideo: (id) =>
    api.post(`/projects/${id}/script/generate`).then((r) => r.data),
  getScriptSegmentImageUrl: (id, segmentId, size = 'preview') =>
    `/api/v1/projects/${id}/script/segments/${segmentId}/image?size=${size}`,
  // Group 1: Confirm preview (FR-J2)
  confirmPreview: (id) => api.post(`/projects/${id}/translate-dub/confirm-preview`).then((r) => r.data),
  // MEDIA_COMPOSER APIs
  getAssets: (id) => api.get(`/projects/${id}/assets`).then((r) => unwrapAssets(r.data)),
  uploadAssets: (id, formData, options = {}) =>
    api.post(`/projects/${id}/assets`, formData, {
      timeout: 10 * 60 * 1000,
      ...options,
    }).then((r) => unwrapAssets(r.data)),
  // File lớn (video nền ~3GB) đi qua resumable TUS rồi đăng ký storageKey ở đây.
  registerUploadedAsset: (id, body, options = {}) =>
    api.post(`/projects/${id}/assets/from-upload`, body, options).then((r) => r.data?.asset || r.data),
  deleteAsset: (id, assetId) => api.delete(`/projects/${id}/assets/${assetId}`).then((r) => r.data),
  reorderAssets: (id, assetIds) => api.put(`/projects/${id}/assets/reorder`, { assetIds }).then((r) => unwrapAssets(r.data)),
  runOcr: (id, assetId) => api.post(`/projects/${id}/assets/${assetId}/ocr`).then((r) => r.data),
  runTranslate: (id, assetId, body) => api.post(`/projects/${id}/assets/${assetId}/translate`, body).then((r) => r.data),
  generateTts: (id, body) => api.post(`/projects/${id}/tts`, body).then((r) => r.data),
  autoArrangeTimeline: (id, options = {}) => api.post(`/projects/${id}/auto-arrange`, options).then((r) => r.data),
  saveTimeline: (id, body) => api.put(`/projects/${id}/timeline`, body).then((r) => r.data),
  // SSE ticket single-use TTL 60s (không để JWT dài hạn trong URL)
  sseTicket: (id) => api.post(`/projects/${id}/sse-ticket`).then((r) => r.data),
  stylePresets: () =>
    api
      .get('/style-presets')
      .then((r) => r.data)
      .catch(() => null), // graceful fallback → caller dùng STYLE_PRESETS_FALLBACK
}
