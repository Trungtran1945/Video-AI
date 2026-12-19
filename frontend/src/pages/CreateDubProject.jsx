import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronRight, Film, Mic, Wand2, Loader2, Languages, AlertCircle,
  AudioLines, Search, Globe,
} from 'lucide-react';
import {
  VOICE_PROVIDER_LABELS, SOURCE_LANGUAGES, TARGET_LANGUAGES,
  STYLE_PRESETS_FALLBACK, MODE_LABELS,
} from '@/lib/constants';
import { projectsApi } from '@/api/projects';
import { uploadApi } from '@/api/upload';
import { VIDEO_ACCEPT, canonicalVideoMimeType, videoExtension } from '@/lib/videoFiles';
import Layout from '@/components/Layout';
import PageHeader from '@/components/PageHeader';
import {
  FreeTierWarning, UploadStatus, OptionCard, UploadBlock, VoiceStep,
} from '@/components/create-project';

const PRESET_CATEGORIES = {
  all: 'Tất cả',
  drama: 'Phim & Kịch tính',
  trend: 'Xu hướng & Meme',
  formal: 'Chuẩn mực & Tin tức',
};

const PRESET_CATEGORY_MAP = {
  'co-trang': 'drama',
  'tinh-cam': 'drama',
  'review-phim': 'drama',
  'kinh-di': 'drama',
  'tre-em': 'drama',
  'bat-trend': 'trend',
  'hai-huoc': 'trend',
  'gaming': 'trend',
  'the-thao': 'trend',
  'sat-nghia': 'formal',
  'tai-lieu': 'formal',
  'chinh-luan': 'formal',
  'cong-nghe': 'formal',
};

const SectionCard = ({ step, icon: Icon, title, desc, children }) => (
  <section className="rounded-2xl bg-card border border-border p-5 sm:p-6">
    <div className="flex items-start gap-3 mb-4">
      <span className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
        <Icon className="w-4 h-4" />
      </span>
      <div>
        <h2 className="text-sm sm:text-base font-semibold text-foreground">
          {step}. {title}
        </h2>
        {desc && <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>}
      </div>
    </div>
    {children}
  </section>
);

export default function CreateDubProject() {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  // R1: resume-session khi rớt mạng — giữ File + controller + sessionId để Hủy/Thử lại.
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadController, setUploadController] = useState(null);
  const [uploadSession, setUploadSession] = useState(null); // { uploadId, fingerprint }
  const [error, setError] = useState('');
  const [presets, setPresets] = useState(STYLE_PRESETS_FALLBACK);
  const [presetCategory, setPresetCategory] = useState('all');
  const [presetSearch, setPresetSearch] = useState('');
  const [copyrightAck, setCopyrightAck] = useState(false);
  // F6: duration video thật cho nhánh dub (probe sau upload). null → FreeTierWarning ẩn.
  const [videoDurationSec, setVideoDurationSec] = useState(null);
  const [form, setForm] = useState({
    title: '',
    sourceVideoKey: null,
    sourceFileName: '',
    videoHash: null,
    sourceLanguage: 'auto',
    targetLanguage: 'vi',
    stylePreset: null,
    enableDubbing: false,
    audioMode: 'DUB_MIX',
    voiceProvider: 'edge_tts',
    voiceName: '',
  });

  const update = (key, val) => setForm((f) => ({ ...f, [key]: val }));

  useEffect(() => {
    let alive = true;
    projectsApi.stylePresets().then((data) => {
      if (!alive || !data) return;
      const list = Array.isArray(data) ? data : data?.items || data?.data;
      if (Array.isArray(list) && list.length) {
        setPresets(list.map((p) => ({ slug: p.slug, name: p.name, description: p.description })));
      }
    });
    return () => { alive = false; };
  }, []);

  // R1: fingerprint session = name+size+mime — reload trang chọn lại cùng file
  // thì resume đúng session cũ; file khác thì init mới (không resume nhầm).
  const uploadSessionKey = (file) => {
    if (!file) return null;
    try {
      return `upload-session:${file.name}|${file.size}|${canonicalVideoMimeType(videoExtension(file.name))}`;
    } catch {
      return null;
    }
  };

  const clearStaleVideo = () => {
    // Clear stale key — key cũ không dùng được nữa, tránh tạo project với file lỗi.
    setForm((f) => ({ ...f, sourceVideoKey: null, sourceFileName: '', videoHash: null }));
    setVideoDurationSec(null);
  };

  const startUpload = async (file, { initialUploadId } = {}) => {
    if (!file || uploading) return;
    setError('');
    setUploading(true);
    setUploadPercent(0);
    setVideoDurationSec(null);
    // Probe duration thật từ File (best-effort, không chặn upload nếu lỗi).
    try {
      const objectUrl = URL.createObjectURL(file);
      const probe = document.createElement('video');
      probe.preload = 'metadata';
      probe.src = objectUrl;
      probe.onloadedmetadata = () => {
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          setVideoDurationSec(Math.round(probe.duration));
        }
        URL.revokeObjectURL(objectUrl);
      };
      probe.onerror = () => URL.revokeObjectURL(objectUrl);
    } catch {
      /* best-effort — giữ null → warning ẩn */
    }
    // Controller mới cho lần upload này; controller cũ đã settle nên không abort
    // (abort sẽ kích hoạt DELETE session đang muốn resume).
    const controller = new AbortController();
    setUploadController(controller);
    const key = uploadSessionKey(file);
    let storedId = initialUploadId || null;
    if (!storedId && key) {
      try {
        const raw = sessionStorage.getItem(key);
        storedId = raw ? JSON.parse(raw)?.uploadId || null : null;
      } catch {
        storedId = null;
      }
    }
    try {
      const res = await uploadApi.upload(file, {
        onProgress: setUploadPercent,
        signal: controller.signal,
        initialUploadId: storedId || undefined,
        onUploadId: (id) => {
          setUploadSession({ uploadId: id, fingerprint: key });
          if (key) {
            try { sessionStorage.setItem(key, JSON.stringify({ uploadId: id })); } catch { /* private mode */ }
          }
        },
      });
      setForm((f) => ({
        ...f,
        sourceVideoKey: res.key ?? res.storageKey ?? res.secure_url ?? res.url ?? null,
        sourceVideoUrl: res.secure_url ?? res.url ?? null,
        sourceFileName: file.name,
        videoHash: res.videoHash || null,
      }));
      if (key) {
        try { sessionStorage.removeItem(key); } catch { /* ignore */ }
      }
      setUploadSession(null);
    } catch (err) {
      const aborted = err?.name === 'AbortError' || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError';
      if (aborted) {
        // DELETE session best-effort đã bắn — giữ file + session để Thử lại resume.
        setError('Đã hủy tải lên — bấm Thử lại để tiếp tục từ chỗ đã dừng.');
      } else if (err?.fatalUpload) {
        if (key) {
          try { sessionStorage.removeItem(key); } catch { /* ignore */ }
        }
        setUploadSession(null);
        clearStaleVideo();
        setUploadPercent(0);
        setError('Phiên tải đã hết hạn — bấm Thử lại để tải mới từ đầu.');
      } else {
        clearStaleVideo();
        setError('Tải phim thất bại: ' + (err?.response?.data?.message || err?.response?.data?.error?.message || err.message));
        setUploadPercent(0);
        // Giữ uploadSession (nếu có) để nút Thử lại resume cùng session.
      }
    } finally {
      setUploading(false);
      setUploadController(null);
    }
  };

  const handleMovie = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    setUploadSession(null);
    await startUpload(file);
  };

  const handleCancelUpload = () => {
    uploadController?.abort?.();
  };

  const handleRetryUpload = () => {
    if (!selectedFile || uploading) return;
    setError('');
    startUpload(selectedFile, { initialUploadId: uploadSession?.uploadId || undefined });
  };

  const handleCreate = async () => {
    if (creating || uploading) return;
    if (!form.stylePreset) {
      setError('Vui lòng chọn phong cách dịch thuật (Style Preset) trước khi tạo dự án.');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const isDub = Boolean(form.enableDubbing);
      const payload = {
        mode: 'TRANSLATE_DUB',
        title: form.title.trim() || 'Video Việt hoá mới',
        sourceLanguage: form.sourceLanguage || 'auto',
        targetLanguage: form.targetLanguage || 'vi',
        stylePreset: form.stylePreset,
        enableDubbing: isDub,
        audioMode: isDub ? (form.audioMode || 'DUB_MIX') : 'ORIGINAL_ONLY',
        sourceVideoKey: form.sourceVideoKey,
        videoHash: form.videoHash,
        copyrightAcknowledged: copyrightAck,
        params: isDub
          ? {
              stylePreset: form.stylePreset,
              sourceLanguage: form.sourceLanguage || 'auto',
              targetLanguage: form.targetLanguage || 'vi',
              enableDubbing: true,
              audioMode: form.audioMode || 'DUB_MIX',
              voiceProvider: form.voiceProvider,
              voiceName: form.voiceName,
            }
          : {
              stylePreset: form.stylePreset,
              sourceLanguage: form.sourceLanguage || 'auto',
              targetLanguage: form.targetLanguage || 'vi',
              enableDubbing: false,
              audioMode: 'ORIGINAL_ONLY',
            },
      };
      const project = await projectsApi.create(payload);
      navigate(`/projects/${project.id}`);
    } catch (err) {
      const respData = err?.response?.data;
      const field = respData?.field || respData?.error?.field;
      const errMsg = respData?.message || respData?.error?.message || err.message;
      setError('Không thể tạo dự án: ' + (field ? `[Trường ${field}] ${errMsg}` : errMsg));
      setCreating(false);
    }
  };

  const selectedPreset = presets.find((p) => p.slug === form.stylePreset);
  const filteredPresets = presets.filter((p) => {
    if (presetCategory !== 'all') {
      const cat = PRESET_CATEGORY_MAP[p.slug];
      if (cat !== presetCategory) return false;
    }
    if (presetSearch.trim()) {
      const q = presetSearch.toLowerCase().trim();
      const n = (p.name || '').toLowerCase();
      const d = (p.description || '').toLowerCase();
      if (!n.includes(q) && !d.includes(q)) return false;
    }
    return true;
  });

  const canSubmit = !!form.sourceVideoKey && !!form.stylePreset && !uploading && !creating && copyrightAck;

  const summaryRows = [
    ['Chế độ', MODE_LABELS.TRANSLATE_DUB],
    ['Video nguồn', form.sourceFileName || 'Chưa tải video'],
    ['Ngôn ngữ', `${SOURCE_LANGUAGES[form.sourceLanguage]} → ${TARGET_LANGUAGES[form.targetLanguage]}`],
    ['Phong cách dịch', selectedPreset ? selectedPreset.name : form.stylePreset || 'Chưa chọn'],
    ['Lồng tiếng AI', form.enableDubbing ? `Bật (${VOICE_PROVIDER_LABELS[form.voiceProvider] || form.voiceProvider})` : 'Tắt'],
    ...(form.enableDubbing ? [['Chế độ âm thanh', form.audioMode === 'DUB_REPLACE' ? 'Thay thế hoàn toàn' : 'Lồng tiếng + nền gốc']] : []),
  ];

  return (
    <Layout>
      <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
        <PageHeader
          title="Dịch thuật & lồng tiếng"
          subtitle="Tất cả thiết lập trên một trang: tải video, chọn ngôn ngữ, phong cách dịch và tuỳ chọn lồng tiếng AI."
        />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          {/* Cột trái: toàn bộ thiết lập đầu vào */}
          <div className="lg:col-span-2 space-y-6">
            <SectionCard step="1" icon={Film} title="Video nguồn" desc="Tải video cần Việt hoá (tối đa 2GB).">
              <div className="space-y-4">
                <UploadBlock
                  label=""
                  fileName={form.sourceFileName}
                  onChange={handleMovie}
                  accept={VIDEO_ACCEPT}
                  uploading={uploading}
                  hint="MP4, MOV, M4V, MKV, WebM · tự tiếp tục khi mất mạng"
                />
                <UploadStatus
                  uploading={uploading}
                  uploadPercent={uploadPercent}
                  canRetry={!uploading && !!selectedFile && !form.sourceVideoKey}
                  onCancel={handleCancelUpload}
                  onRetry={handleRetryUpload}
                />
              </div>
            </SectionCard>

            <SectionCard step="2" icon={Globe} title="Ngôn ngữ" desc="Ngôn ngữ gốc trong video và ngôn ngữ bản dịch mong muốn.">
              <div className="space-y-5">
                {/* Language Flow Preview */}
                <div className="flex items-center justify-between p-3.5 rounded-xl bg-muted/40 border border-border">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-primary" />
                    <span className="text-xs text-muted-foreground">Video nguồn:</span>
                    <span className="text-xs font-semibold text-foreground">
                      {SOURCE_LANGUAGES[form.sourceLanguage] || form.sourceLanguage}
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Dịch sang:</span>
                    <span className="text-xs font-semibold text-primary">
                      {TARGET_LANGUAGES[form.targetLanguage] || form.targetLanguage}
                    </span>
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div>
                    <label className="text-sm font-semibold text-foreground mb-2 block">Ngôn ngữ gốc trong video</label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {Object.entries(SOURCE_LANGUAGES).map(([code, label]) => (
                        <OptionCard key={code} selected={form.sourceLanguage === code} onClick={() => update('sourceLanguage', code)} title={label} />
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="text-sm font-semibold text-foreground mb-2 block">Ngôn ngữ bản dịch mong muốn</label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {Object.entries(TARGET_LANGUAGES).map(([code, label]) => (
                        <OptionCard key={code} selected={form.targetLanguage === code} onClick={() => update('targetLanguage', code)} title={label} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </SectionCard>

            <SectionCard step="3" icon={Languages} title="Phong cách dịch" desc="13 phong cách chuyên nghiệp — chọn câu từ phù hợp thể loại video.">
              <div className="space-y-3">
                {form.stylePreset && (
                  <span className="inline-block text-[11px] font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded">
                    Đã chọn: {selectedPreset?.name || form.stylePreset}
                  </span>
                )}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    placeholder="Tìm phong cách (cổ trang, meme, tài liệu, phim...)..."
                    className="w-full pl-8 pr-7 py-1.5 text-xs rounded-xl bg-background border border-input text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                  {presetSearch && (
                    <button
                      type="button"
                      onClick={() => setPresetSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground text-xs"
                    >
                      ✕
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
                  {Object.entries(PRESET_CATEGORIES).map(([catKey, catLabel]) => (
                    <button
                      key={catKey}
                      type="button"
                      onClick={() => setPresetCategory(catKey)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                        presetCategory === catKey
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'bg-muted/60 text-muted-foreground hover:text-foreground hover:bg-muted'
                      }`}
                    >
                      {catLabel}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[340px] overflow-y-auto pr-1">
                  {filteredPresets.map((p) => (
                    <OptionCard
                      key={p.slug}
                      selected={form.stylePreset === p.slug}
                      onClick={() => update('stylePreset', p.slug)}
                      title={p.name}
                      desc={p.description}
                    />
                  ))}
                  {filteredPresets.length === 0 && (
                    <p className="col-span-full text-xs text-muted-foreground text-center py-6">
                      Không có phong cách phù hợp từ khoá tìm kiếm.
                    </p>
                  )}
                </div>
              </div>
            </SectionCard>

            <SectionCard step="4" icon={Mic} title="Lồng tiếng AI" desc="Tuỳ chọn âm thanh: giữ tiếng gốc + phụ đề, hoặc thay bằng giọng AI khớp nhịp.">
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => update('enableDubbing', false)}
                    className={`p-4 rounded-xl border text-left transition-all ${
                      !form.enableDubbing
                        ? 'border-primary bg-primary/10 shadow-xs ring-1 ring-primary/30'
                        : 'border-border bg-card hover:bg-muted/40'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-foreground">Chỉ dịch phụ đề</span>
                      <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                        !form.enableDubbing ? 'border-primary bg-primary' : 'border-muted-foreground'
                      }`}>
                        {!form.enableDubbing && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Giữ nguyên âm thanh và giọng nói gốc của video, chỉ tạo và ép phụ đề tiếng Việt.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => update('enableDubbing', true)}
                    className={`p-4 rounded-xl border text-left transition-all ${
                      form.enableDubbing
                        ? 'border-primary bg-primary/10 shadow-xs ring-1 ring-primary/30'
                        : 'border-border bg-card hover:bg-muted/40'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-primary flex items-center gap-1.5">
                        <AudioLines className="w-3.5 h-3.5" /> Lồng tiếng AI khớp nhịp
                      </span>
                      <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                        form.enableDubbing ? 'border-primary bg-primary' : 'border-muted-foreground'
                      }`}>
                        {form.enableDubbing && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      Giọng đọc AI thay thế âm thanh thoại gốc, tự động co giãn tốc độ để khớp chính xác nhịp điệu.
                    </p>
                  </button>
                </div>

                {form.enableDubbing && (
                  <div className="pt-3 border-t border-border space-y-4">
                    <div>
                      <label className="text-xs font-bold text-foreground block mb-2">Chế độ âm thanh</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {[
                          { value: 'DUB_MIX', title: 'Lồng tiếng + nền gốc', desc: 'Giọng AI nổi trên nhạc/tiếng động gốc (tự ducking khi nói).' },
                          { value: 'DUB_REPLACE', title: 'Thay thế hoàn toàn', desc: 'Bỏ tiếng gốc, chỉ giữ giọng AI trên nền im lặng.' },
                        ].map((m) => (
                          <button
                            key={m.value}
                            type="button"
                            onClick={() => update('audioMode', m.value)}
                            className={`p-3 rounded-xl border text-left transition-all ${
                              (form.audioMode || 'DUB_MIX') === m.value
                                ? 'border-primary bg-primary/10 ring-1 ring-primary/30'
                                : 'border-border bg-card hover:bg-muted/40'
                            }`}
                          >
                            <div className="text-xs font-bold text-foreground">{m.title}</div>
                            <p className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{m.desc}</p>
                          </button>
                        ))}
                      </div>
                    </div>
                    <VoiceStep form={form} update={update} />
                  </div>
                )}
              </div>
            </SectionCard>
          </div>

          {/* Cột phải: tổng kết + tạo dự án */}
          <aside className="lg:col-span-1 lg:sticky lg:top-6">
            <section className="rounded-2xl bg-card border border-border p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-3">
                <span className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                  <Wand2 className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="text-sm sm:text-base font-semibold text-foreground">Tổng kết & tạo dự án</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">Kiểm tra lại thông số trước khi đưa vào hàng đợi.</p>
                </div>
              </div>

              <input
                value={form.title}
                onChange={(e) => update('title', e.target.value)}
                placeholder="Tên dự án (tùy chọn)"
                className="w-full px-4 py-2.5 rounded-xl bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />

              <div className="rounded-xl bg-muted/40 border border-border p-4 space-y-2.5 text-xs sm:text-sm">
                {summaryRows.map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <span className="text-muted-foreground shrink-0">{k}</span>
                    <span className="text-foreground font-semibold text-right truncate">{v}</span>
                  </div>
                ))}
              </div>

              <FreeTierWarning mode="TRANSLATE_DUB" estimatedDuration={videoDurationSec} />

              <label className="flex items-start gap-3 p-3.5 rounded-xl bg-muted/50 border border-border cursor-pointer hover:border-primary/40 transition-colors">
                <input
                  type="checkbox"
                  checked={copyrightAck}
                  onChange={(e) => setCopyrightAck(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-input text-primary focus:ring-primary accent-primary"
                />
                <span className="text-xs text-foreground leading-relaxed">
                  Tôi xác nhận quyền sở hữu hoặc quyền sử dụng hợp pháp đối với video nguồn và chịu trách nhiệm pháp lý với nội dung thành phẩm.
                </span>
              </label>

              {error && (
                <div className="flex items-center gap-2 text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-xl px-4 py-3">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleCreate}
                title={!form.sourceVideoKey ? 'Tải video nguồn để tiếp tục' : !form.stylePreset ? 'Chọn phong cách dịch để tiếp tục' : !copyrightAck ? 'Xác nhận quyền sử dụng nội dung nguồn để tiếp tục' : 'Bắt đầu tạo dự án'}
                disabled={!canSubmit}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-sm font-semibold transition-colors shadow-xs disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {creating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang khởi tạo...</span>
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    <span>Bắt đầu tạo</span>
                  </>
                )}
              </button>
            </section>
          </aside>
        </div>
      </div>
    </Layout>
  );
}
