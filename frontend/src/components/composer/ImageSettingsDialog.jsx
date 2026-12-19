import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Clock,
  Loader2,
  Mic,
  Plus,
  ScanText,
  Sparkles,
  Save,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { projectsApi } from '@/api/projects';
import { resolveStorageUrl, getMediaThumbnailUrl } from '@/lib/apiBase';
import { SAMPLE_VOICES } from './TtsModal';
import { ALIGN_OPTIONS } from './ClipInspector';

// Dialog riêng cho TỪNG ảnh — mở từ nút cài đặt trên card ảnh.
// Gộp cả thông số chi tiết (vị trí, kích thước, opacity) để không cần inspector ngoài trang.
export default function ImageSettingsDialog({
  open,
  onOpenChange,
  clip,
  projectId,
  assets = [],
  audioAssets = [],
  onUpdateClip,
  onApplyNarration,
  onInsertSound,
  onOpenOcr,
  onAssetsRefresh,
  onSave,
  saving = false,
}) {
  const [text, setText] = useState('');
  const [startInput, setStartInput] = useState('0');
  const [endInput, setEndInput] = useState('4');
  const [provider, setProvider] = useState('edge_tts');
  const [voiceId, setVoiceId] = useState(SAMPLE_VOICES.edge_tts[0].id);
  const [generating, setGenerating] = useState(false);
  const [uploadingSound, setUploadingSound] = useState(false);
  const [soundAssetId, setSoundAssetId] = useState('');
  const [error, setError] = useState('');
  const soundFileRef = useRef(null);

  useEffect(() => {
    if (!clip) return;
    const start = Math.max(0, Number(clip.start ?? clip.start_at_sec ?? 0));
    const duration = Math.max(0.1, Number(clip.duration ?? 0.1));
    setText(String(clip.textContent || clip.text_content || clip.content || ''));
    setStartInput(String(Number(start.toFixed(2))));
    setEndInput(String(Number((start + duration).toFixed(2))));
    setError('');
  }, [clip?.id, open]);

  useEffect(() => {
    if (!soundAssetId && audioAssets.length > 0) setSoundAssetId(audioAssets[0].id);
  }, [audioAssets, soundAssetId]);

  if (!clip || !open) return null;

  const imageAsset = assets.find((a) => a.id === (clip.asset_id || clip.assetId));
  const thumbUrl = imageAsset
    ? (imageAsset.thumbnailUrl || getMediaThumbnailUrl(imageAsset) || resolveStorageUrl(imageAsset.secure_url || imageAsset.url))
    : null;

  let meta = {};
  try {
    meta = typeof clip.meta === 'string' ? JSON.parse(clip.meta) : (clip.meta || {});
  } catch { meta = {}; }

  const updateMeta = (key, val) => onUpdateClip?.(clip.id, { meta: { ...meta, [key]: val } });

  const handleTextChange = (val) => {
    setText(val);
    onUpdateClip?.(clip.id, { textContent: val, text_content: val, content: val });
  };

  const commitTiming = () => {
    const start = Math.max(0, parseFloat(startInput) || 0);
    const end = Math.max(start + 0.1, parseFloat(endInput) || start + 0.1);
    const duration = Number((end - start).toFixed(3));
    setStartInput(String(Number(start.toFixed(2))));
    setEndInput(String(Number(end.toFixed(2))));
    if (start !== Number(clip.start ?? clip.start_at_sec ?? 0) || duration !== Number(clip.duration)) {
      onUpdateClip?.(clip.id, {
        start,
        start_at_sec: start,
        duration,
        out_sec: Number((Number(clip.in_sec ?? 0) + duration).toFixed(3)),
      });
    }
  };

  const handleGenerate = async () => {
    const clean = text.trim();
    if (!clean || generating) return;
    setGenerating(true);
    setError('');
    try {
      const result = await projectsApi.generateTts(projectId, {
        text: clean,
        voiceProvider: provider,
        voiceId: voiceId || undefined,
      });
      onApplyNarration?.({ clip, audio: result, text: clean });
    } catch (err) {
      setError(err?.response?.data?.message || 'Không thể tạo giọng đọc AI');
    } finally {
      setGenerating(false);
    }
  };

  const handleInsertSound = () => {
    const asset = audioAssets.find((a) => a.id === soundAssetId) || audioAssets[0];
    if (!asset) {
      setError('Chưa có âm thanh. Hãy tải lên một tệp.');
      return;
    }
    setError('');
    onInsertSound?.({ clip, asset });
  };

  const handleUploadSound = async (e) => {
    const file = Array.from(e.target.files || [])[0];
    if (!file) return;
    setUploadingSound(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('kind', 'voiceover');
      fd.append('files', file);
      const saved = await projectsApi.uploadAssets(projectId, fd);
      const asset = Array.isArray(saved) ? saved[0] : saved?.assets?.[0];
      if (!asset) throw new Error('Không nhận được tệp âm thanh sau khi tải lên');
      setSoundAssetId(asset.id);
      onInsertSound?.({ clip, asset });
      onAssetsRefresh?.();
    } catch (err) {
      setError(err?.response?.data?.message || err.message || 'Tải âm thanh thất bại');
    } finally {
      setUploadingSound(false);
      if (soundFileRef.current) soundFileRef.current.value = '';
    }
  };

  const label = 'text-[11px] text-muted-foreground mb-1 block';
  const input = 'w-full px-2 py-1.5 text-xs rounded-md bg-background border border-border text-foreground font-mono focus:outline-none focus:ring-1 focus:ring-primary/40';
  const select = 'w-full px-2 py-1.5 text-[11px] rounded-md bg-background border border-border text-foreground cursor-pointer';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-5 gap-3">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 text-sm text-left">
            {thumbUrl ? (
              <img src={thumbUrl} alt={imageAsset?.name || ''} className="w-6 h-6 rounded object-cover border border-border" />
            ) : null}
            <span className="truncate">Cài đặt ảnh: {imageAsset?.name || 'Hình ảnh'}</span>
          </DialogTitle>
          <DialogDescription className="text-[11px] text-left">
            Chỉ ảnh này. Các ảnh khác không bị ảnh hưởng.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div className="flex items-start gap-1.5 p-2 rounded-lg bg-destructive/10 border border-destructive/20 text-[11px] text-destructive">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3">
          {/* Cột trái: thời gian + nội dung */}
          <div className="space-y-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold mb-1.5">
                <Clock className="w-3.5 h-3.5 text-primary" /> Thời gian xuất hiện
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={label}>Từ giây (s):</label>
                  <input type="number" step="0.1" min="0" value={startInput}
                    onChange={(e) => setStartInput(e.target.value)} onBlur={commitTiming} className={input} />
                </div>
                <div>
                  <label className={label}>Đến giây (s):</label>
                  <input type="number" step="0.1" min="0" value={endInput}
                    onChange={(e) => setEndInput(e.target.value)} onBlur={commitTiming} className={input} />
                </div>
              </div>
              <p className="text-[10px] text-muted-foreground mt-1">
                Có thể trùng giây với ảnh khác để cùng hiện trong một khung.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold">Nội dung chữ của ảnh</label>
                {onOpenOcr && imageAsset && (
                  <button type="button" onClick={() => onOpenOcr(imageAsset)}
                    className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline cursor-pointer">
                    <ScanText className="w-3.5 h-3.5" /> Quét OCR
                  </button>
                )}
              </div>
              <textarea value={text} onChange={(e) => handleTextChange(e.target.value)} rows={2}
                placeholder="Nội dung cần đọc khi ảnh xuất hiện..."
                className="w-full px-2 py-1.5 text-xs rounded-md bg-background border border-border text-foreground focus:outline-none focus:ring-1 focus:ring-primary/40" />
            </div>
          </div>

          {/* Cột phải: giọng AI + âm thanh */}
          <div className="space-y-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold mb-1.5">
                <Mic className="w-3.5 h-3.5 text-emerald-500" /> Giọng đọc AI & tự căn chỉnh
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select value={provider}
                  onChange={(e) => {
                    const p = e.target.value;
                    setProvider(p);
                    setVoiceId(SAMPLE_VOICES[p]?.[0]?.id || '');
                  }}
                  className={select}>
                  <option value="edge_tts">Edge TTS</option>
                  <option value="google_cloud_tts">Google Cloud TTS</option>
                  <option value="voicestudio">VoiceStudio</option>
                  <option value="vieneu">VieNeu-TTS</option>
                  <option value="google_tts">Google TTS</option>
                </select>
                <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)} className={select}>
                  {(SAMPLE_VOICES[provider] || []).map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
              </div>
              <button type="button" disabled={generating || !text.trim()} onClick={handleGenerate}
                className="mt-2 w-full inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold disabled:opacity-50 cursor-pointer">
                {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {generating ? 'Đang tạo giọng...' : 'Sinh giọng AI & tự căn chỉnh'}
              </button>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold mb-1.5">
                <Volume2 className="w-3.5 h-3.5 text-primary" /> Âm thanh khi ảnh xuất hiện
              </div>
              <div className="flex gap-1.5">
                <select value={soundAssetId} onChange={(e) => setSoundAssetId(e.target.value)} className={`${select} flex-1 min-w-0`}>
                  <option value="">Chọn âm thanh...</option>
                  {audioAssets.map((a) => (
                    <option key={a.id} value={a.id}>{a.name || 'Âm thanh'}</option>
                  ))}
                </select>
                <button type="button" onClick={handleInsertSound} title="Chèn tại mốc ảnh xuất hiện"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-primary/30 bg-primary/10 hover:bg-primary/20 text-primary text-[11px] font-semibold cursor-pointer">
                  <Plus className="w-3.5 h-3.5" /> Chèn
                </button>
              </div>
              <input ref={soundFileRef} type="file" accept="audio/*" onChange={handleUploadSound} className="hidden" />
              <button type="button" disabled={uploadingSound} onClick={() => soundFileRef.current?.click()}
                className="mt-1.5 w-full inline-flex items-center justify-center gap-1 text-[10px] text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50">
                {uploadingSound ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                {uploadingSound ? 'Đang tải...' : 'Tải âm thanh mới'}
              </button>
            </div>
          </div>
        </div>

        {/* Thông số chi tiết — thu gọn mặc định để dialog không bị scroll */}
        <details className="border-t border-border pt-2">
          <summary className="cursor-pointer text-[11px] font-semibold text-muted-foreground hover:text-foreground select-none">
            Thông số chi tiết (vị trí, kích thước, độ mờ) ▾
          </summary>
          <div className="grid grid-cols-2 gap-x-5 gap-y-2 pt-2">
            <div>
              <label className={label}>Chế độ hiển thị:</label>
              <div className="grid grid-cols-3 gap-1">
                {['contain', 'cover', 'fill'].map((fit) => (
                  <button key={fit} type="button" onClick={() => updateMeta('fit', fit)}
                    className={`py-1 text-[10px] rounded border cursor-pointer ${(meta.fit || 'contain') === fit
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background hover:bg-muted text-muted-foreground border-border'}`}>
                    {fit === 'contain' ? 'Vừa' : fit === 'cover' ? 'Đầy' : 'Giãn'}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className={label}>Tỉ lệ (Scale): {Math.round((Number(meta.scale ?? 1)) * 100)}%</label>
              <input type="range" min="10" max="300" step="5"
                value={Math.round((Number(meta.scale ?? 1)) * 100)}
                onChange={(e) => updateMeta('scale', Number(e.target.value) / 100)}
                className="w-full accent-primary cursor-pointer" />
            </div>
            <div>
              <label className={label}>Độ mờ đục: {Math.round((Number(meta.opacity ?? 1)) * 100)}%</label>
              <input type="range" min="10" max="100" step="5"
                value={Math.round((Number(meta.opacity ?? 1)) * 100)}
                onChange={(e) => updateMeta('opacity', Number(e.target.value) / 100)}
                className="w-full accent-primary cursor-pointer" />
            </div>
            <div>
              <label className={label}>Dịch chuyển X / Y: {Number(meta.posX ?? meta.x ?? 0)}% / {Number(meta.posY ?? meta.y ?? 0)}%</label>
              <div className="grid grid-cols-2 gap-2">
                <input type="range" min="-50" max="50" value={Number(meta.posX ?? meta.x ?? 0)}
                  onChange={(e) => updateMeta('posX', Number(e.target.value))} className="w-full accent-primary cursor-pointer" />
                <input type="range" min="-50" max="50" value={Number(meta.posY ?? meta.y ?? 0)}
                  onChange={(e) => updateMeta('posY', Number(e.target.value))} className="w-full accent-primary cursor-pointer" />
              </div>
            </div>
            <div className="col-span-2">
              <label className={label}>Căn lề khung hình:</label>
              <div className="grid grid-cols-9 gap-1">
                {ALIGN_OPTIONS.map((opt) => (
                  <button key={opt.id} type="button" title={opt.title} onClick={() => updateMeta('align', opt.id)}
                    className={`py-1 text-[9px] rounded border cursor-pointer ${(meta.align || 'center') === opt.id
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background hover:bg-muted text-muted-foreground border-border'}`}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </details>

        <DialogFooter className="pt-1">
          <button type="button" onClick={() => onOpenChange?.(false)}
            className="px-3.5 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-foreground text-xs font-semibold cursor-pointer">
            Xong
          </button>
          {onSave && (
            <button type="button" disabled={saving} onClick={async () => {
              try {
                await onSave?.();
                onOpenChange?.(false);
              } catch (_) { /* parent đã hiện toast lỗi */ }
            }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold cursor-pointer disabled:opacity-50">
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
