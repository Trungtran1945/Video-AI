import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Stamp, Upload, Trash2, RotateCcw, Move, ImageIcon } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/components/ui/use-toast';
import { projectsApi } from '@/api/projects';
import { resolveStorageUrl } from '@/lib/apiBase';
import { computeContentBox } from '@/lib/subtitleStyle';
import {
  DEFAULT_WATERMARK_CONFIG,
  WATERMARK_LIMITS,
  normalizeWatermarkConfig,
  computeWatermarkHeightRatio,
  applyWatermarkDrag,
  updateWatermarkField,
  presetWatermarkPosition,
} from '@/lib/watermark';

const pct = (n) => Math.round(Number(n || 0) * 1000) / 10;

function NumberField({ label, value, onChange, disabled = false, min = 0, max = 100 }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => String(pct(value)));
  const formatted = String(pct(value));

  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          min={min}
          max={max}
          step={0.5}
          disabled={disabled}
          value={editing && !disabled ? draft : formatted}
          onFocus={() => { setDraft(formatted); setEditing(true); }}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            if (next.trim() === '') return;
            const parsed = Number(next);
            if (Number.isFinite(parsed)) onChange(parsed);
          }}
          onBlur={() => {
            setEditing(false);
            if (draft.trim() !== '') {
              const parsed = Number(draft);
              if (Number.isFinite(parsed)) onChange(parsed);
            }
          }}
          className="min-h-[36px] w-full px-2.5 rounded-lg bg-background border border-border text-foreground text-xs disabled:cursor-not-allowed"
        />
        <span className="text-[11px] text-muted-foreground">%</span>
      </div>
    </label>
  );
}

const PRESETS = [
  { key: 'top-left', label: 'Trên-trái' },
  { key: 'top-right', label: 'Trên-phải' },
  { key: 'center', label: 'Giữa' },
  { key: 'bottom-left', label: 'Dưới-trái' },
  { key: 'bottom-right', label: 'Dưới-phải' },
];

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export default function WatermarkDialog({
  open,
  onOpenChange,
  projectId,
  previewUrl,
  initialWatermark,
  renderStage = 'dub.render',
  onSaved,
  disabled = false,
}) {
  const { toast } = useToast();
  const [cfg, setCfg] = useState(() => normalizeWatermarkConfig(initialWatermark));
  const [stagedFile, setStagedFile] = useState(null);
  const [stagedUrl, setStagedUrl] = useState(null);
  const [stagedDims, setStagedDims] = useState(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [contentBox, setContentBox] = useState(null);
  const [containerEl, setContainerEl] = useState(null);
  const [videoSize, setVideoSize] = useState(null);
  const videoRef = useRef(null);
  const contentBoxRef = useRef(null);
  const gestureRef = useRef(null);
  const cleanupWindowListenersRef = useRef(null);
  const fileInputRef = useRef(null);
  const prevOpenRef = useRef(false);
  const ctxRef = useRef({});
  const isLocked = disabled || saving;

  const endGesture = useCallback(() => {
    gestureRef.current = null;
    if (cleanupWindowListenersRef.current) {
      cleanupWindowListenersRef.current();
      cleanupWindowListenersRef.current = null;
    }
  }, []);

  useEffect(() => {
    const openedNow = open && !prevOpenRef.current;
    if (openedNow) {
      setCfg(normalizeWatermarkConfig(initialWatermark));
      setStagedFile(null);
      setStagedUrl(null);
      setStagedDims(null);
      setRemoveImage(false);
    }
    prevOpenRef.current = open;
  }, [open, initialWatermark]);

  useEffect(() => () => {
    if (stagedUrl) URL.revokeObjectURL(stagedUrl);
  }, [stagedUrl]);

  useEffect(() => () => endGesture(), [endGesture]);

  const imageAspect = stagedDims && stagedDims.height > 0
    ? stagedDims.width / stagedDims.height
    : (cfg.imageWidth && cfg.imageHeight ? cfg.imageWidth / cfg.imageHeight : null);
  const videoAspect = videoSize && videoSize.height > 0 ? videoSize.width / videoSize.height : null;
  const ctx = { imageAspect, videoAspect };
  ctxRef.current = ctx;

  const hasImage = Boolean(stagedFile || (cfg.imageKey && !removeImage));
  const displayCfg = normalizeWatermarkConfig(cfg, ctx);
  const heightRatio = computeWatermarkHeightRatio(displayCfg, ctx)
    ?? (imageAspect ? (displayCfg.widthRatio * ((contentBox?.w / contentBox?.h) || 16 / 9)) / imageAspect : displayCfg.widthRatio * 0.5);
  const previewSrc = stagedUrl
    || (!removeImage && cfg.imageKey ? resolveStorageUrl(cfg.imageKey) : null);

  const measure = useCallback(() => {
    if (!containerEl) return;
    const video = videoRef.current;
    const size = video && video.videoWidth > 0 && video.videoHeight > 0
      ? { width: video.videoWidth, height: video.videoHeight }
      : videoSize;
    const next = computeContentBox(
      { width: containerEl.clientWidth, height: containerEl.clientHeight },
      size,
    );
    contentBoxRef.current = next;
    setContentBox((prev) => (
      prev && next && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h
        ? prev
        : next
    ));
  }, [containerEl, videoSize]);

  useEffect(() => {
    if (!open) {
      contentBoxRef.current = null;
      setContentBox(null);
      setVideoSize(null);
      endGesture();
      return undefined;
    }
    if (!containerEl) return undefined;
    measure();
    let ro;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measure());
      ro.observe(containerEl);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [open, containerEl, previewUrl, measure, endGesture]);

  const onPointerDown = (e, mode) => {
    const boxRect = contentBoxRef.current;
    if (isLocked || !hasImage || !boxRect || boxRect.w <= 0 || boxRect.h <= 0) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    endGesture();
    const target = e.currentTarget;
    const pointerId = e.pointerId;
    try { target?.setPointerCapture?.(pointerId); } catch { /* synthetic events may reject */ }

    gestureRef.current = {
      mode,
      pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      startCfg: { ...displayCfg },
    };

    const handleMove = (moveEvent) => {
      const g = gestureRef.current;
      const rect = contentBoxRef.current;
      if (!g || !rect || rect.w <= 0 || rect.h <= 0) return;
      if (g.pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== g.pointerId) return;
      const dx = (moveEvent.clientX - g.clientX) / rect.w;
      const dy = (moveEvent.clientY - g.clientY) / rect.h;
      // Both deltas are already frame ratios: dx over the content-box width,
      // dy over its height (identical aspect to the video itself).
      setCfg(applyWatermarkDrag(g.startCfg, g.mode, dx, dy, ctxRef.current));
    };

    const handleUp = (upEvent) => {
      const g = gestureRef.current;
      if (!g) return;
      if (g.pointerId !== undefined && upEvent.pointerId !== undefined && upEvent.pointerId !== g.pointerId) return;
      try {
        if (target?.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      } catch { /* element may be gone */ }
      endGesture();
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    cleanupWindowListenersRef.current = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  };

  const onOverlayKeyDown = (e) => {
    if (isLocked || !hasImage) return;
    const step = e.shiftKey ? 0.05 : 0.01;
    const moves = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = moves[e.key];
    if (!delta) return;
    e.preventDefault();
    setCfg(applyWatermarkDrag(displayCfg, 'move', delta[0], delta[1], ctx));
  };

  const overlayStyle = contentBox ? {
    position: 'absolute',
    left: contentBox.x + displayCfg.x * contentBox.w,
    top: contentBox.y + displayCfg.y * contentBox.h,
    width: displayCfg.widthRatio * contentBox.w,
    height: heightRatio * contentBox.h,
  } : {
    position: 'absolute',
    left: `${displayCfg.x * 100}%`,
    top: `${displayCfg.y * 100}%`,
    width: `${displayCfg.widthRatio * 100}%`,
    height: `${heightRatio * 100}%`,
  };

  const handlePickFile = (file) => {
    if (!file || isLocked) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      toast({ variant: 'destructive', title: 'Định dạng chưa hỗ trợ', description: 'Chỉ chấp nhận ảnh PNG, JPG hoặc WebP.' });
      return;
    }
    if (file.size > WATERMARK_LIMITS.maxImageBytes) {
      toast({ variant: 'destructive', title: 'Ảnh quá lớn', description: 'Ảnh watermark tối đa 10 MB.' });
      return;
    }
    if (stagedUrl) URL.revokeObjectURL(stagedUrl);
    const url = URL.createObjectURL(file);
    setStagedFile(file);
    setStagedUrl(url);
    setStagedDims(null);
    setRemoveImage(false);
    setCfg((prev) => ({ ...prev, enabled: true }));
    const img = new Image();
    img.onload = () => setStagedDims({ width: img.naturalWidth, height: img.naturalHeight });
    img.src = url;
  };

  const handleClearImage = () => {
    if (isLocked) return;
    if (stagedFile) {
      if (stagedUrl) URL.revokeObjectURL(stagedUrl);
      setStagedFile(null);
      setStagedUrl(null);
      setStagedDims(null);
    }
    if (cfg.imageKey) setRemoveImage(true);
    setCfg((prev) => ({ ...prev, enabled: false }));
  };

  const handleSave = async () => {
    if (saving || disabled) return;
    setSaving(true);
    try {
      let base = { ...displayCfg };
      if (removeImage && base.imageKey) {
        await projectsApi.deleteWatermarkImage(projectId);
        base = { ...base, imageKey: null, imageName: null, imageWidth: null, imageHeight: null, enabled: false };
      }
      let saveCtx = ctx;
      if (stagedFile) {
        const up = await projectsApi.uploadWatermarkImage(projectId, stagedFile);
        base = {
          ...base,
          imageKey: up.imageKey,
          imageName: up.name,
          imageWidth: up.width,
          imageHeight: up.height,
        };
        saveCtx = { imageAspect: up.width && up.height ? up.width / up.height : imageAspect, videoAspect };
      }
      const finalCfg = normalizeWatermarkConfig(base, saveCtx);
      const hasFinalImage = Boolean(stagedFile || finalCfg.imageKey);
      const payload = {
        enabled: hasFinalImage ? finalCfg.enabled : false,
        x: finalCfg.x,
        y: finalCfg.y,
        widthRatio: finalCfg.widthRatio,
        opacity: finalCfg.opacity,
      };
      await projectsApi.updateWatermark(projectId, payload);
      try {
        await projectsApi.regenerate(projectId, renderStage);
      } catch (err) {
        if (err?.response?.status !== 409) throw err;
      }
      toast({
        title: 'Đã lưu watermark',
        description: payload.enabled
          ? 'Video đang được render lại với watermark mới.'
          : 'Video đang được render lại.',
      });
      if (typeof onSaved === 'function') await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Lỗi lưu watermark',
        description: err?.response?.data?.message || err?.response?.data?.error?.message || err.message,
      });
    } finally {
      setSaving(false);
    }
  };

  const controlDisabled = isLocked || !hasImage;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl w-[95vw] bg-card border-border text-foreground max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Stamp className="w-5 h-5 text-primary" /> Watermark
          </DialogTitle>
          <DialogDescription>
            Tải logo và kéo đặt vị trí trên video. Watermark sẽ được gắn mờ lên toàn bộ video sau khi lưu và render lại — giúp bảo vệ bản quyền và nhận diện thương hiệu mà không che mất nội dung chính.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Preview + draggable watermark */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Move className="w-3.5 h-3.5 text-primary" /> Vị trí trên video
            </div>
            <div
              ref={setContainerEl}
              className="relative w-full aspect-video rounded-xl overflow-hidden border border-border bg-black"
            >
              {previewUrl ? (
                <video
                  ref={videoRef}
                  src={previewUrl}
                  className="w-full h-full object-contain pointer-events-none select-none"
                  muted
                  playsInline
                  onLoadedMetadata={(e) => {
                    setVideoSize({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight });
                    measure();
                  }}
                  onError={measure}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground pointer-events-none select-none">
                  Không có video để xem trước
                </div>
              )}
              <div
                className="select-none outline-none"
                role="slider"
                tabIndex={hasImage ? 0 : -1}
                aria-label="Watermark — kéo để di chuyển, dùng phím mũi tên để chỉnh vị trí"
                style={{
                  ...overlayStyle,
                  border: hasImage ? '2px solid #60a5fa' : '2px dashed rgba(255,255,255,0.35)',
                  borderRadius: 6,
                  cursor: controlDisabled ? 'default' : 'move',
                  touchAction: 'none',
                  zIndex: 5,
                }}
                onPointerDown={(e) => onPointerDown(e, 'move')}
                onKeyDown={onOverlayKeyDown}
                onLostPointerCapture={endGesture}
              >
                {previewSrc ? (
                  <img
                    src={previewSrc}
                    alt="Ảnh watermark"
                    draggable={false}
                    className="pointer-events-none h-full w-full select-none"
                    style={{ opacity: displayCfg.opacity, objectFit: 'contain' }}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center gap-1 text-[11px] text-white/70">
                    <ImageIcon className="h-3.5 w-3.5" /> Chưa có ảnh
                  </div>
                )}
                {hasImage && (
                  <div
                    role="button"
                    tabIndex={-1}
                    title="Kéo để chỉnh kích thước"
                    className="p-2 -m-2 flex items-center justify-center select-none"
                    style={{
                      position: 'absolute',
                      bottom: -8,
                      right: -8,
                      width: 28,
                      height: 28,
                      cursor: isLocked ? 'default' : 'nwse-resize',
                      touchAction: 'none',
                      zIndex: 6,
                    }}
                    onPointerDown={(e) => onPointerDown(e, 'se')}
                    onLostPointerCapture={endGesture}
                  >
                    <span className="h-3 w-3 rounded-sm bg-blue-400 border border-white" />
                  </div>
                )}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <NumberField label="Trái" value={displayCfg.x} onChange={(v) => setCfg(updateWatermarkField(displayCfg, 'x', v / 100, ctx))} disabled={controlDisabled} />
              <NumberField label="Trên" value={displayCfg.y} onChange={(v) => setCfg(updateWatermarkField(displayCfg, 'y', v / 100, ctx))} disabled={controlDisabled} />
              <NumberField label="Rộng" value={displayCfg.widthRatio} onChange={(v) => setCfg(updateWatermarkField(displayCfg, 'widthRatio', v / 100, ctx))} disabled={controlDisabled} min={3} />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  disabled={controlDisabled}
                  onClick={() => setCfg(presetWatermarkPosition(displayCfg, p.key, ctx))}
                  className="min-h-[32px] px-2.5 rounded-lg border border-border text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted/50 disabled:cursor-not-allowed"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Image + appearance controls */}
          <div className="space-y-4">
            <div className="rounded-xl border border-border p-3 space-y-3">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <ImageIcon className="w-3.5 h-3.5 text-primary" /> Ảnh logo
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  handlePickFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:brightness-75"
                >
                  <Upload className="w-3.5 h-3.5" /> {hasImage ? 'Thay ảnh' : 'Tải ảnh lên'}
                </button>
                {hasImage && (
                  <button
                    type="button"
                    disabled={isLocked}
                    onClick={handleClearImage}
                    className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-destructive/30 bg-destructive/10 hover:bg-destructive/20 text-destructive text-xs font-semibold disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Xóa ảnh
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {stagedFile
                  ? `${stagedFile.name}${stagedDims ? ` · ${stagedDims.width}×${stagedDims.height}` : ''} (chưa lưu)`
                  : cfg.imageKey
                    ? `${cfg.imageName || 'Logo'}${cfg.imageWidth && cfg.imageHeight ? ` · ${cfg.imageWidth}×${cfg.imageHeight}` : ''}`
                    : 'PNG (nên dùng nền trong suốt), JPG hoặc WebP — tối đa 10 MB.'}
              </p>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={displayCfg.enabled}
                  disabled={isLocked || !hasImage}
                  onChange={(e) => setCfg((prev) => ({ ...prev, enabled: e.target.checked }))}
                  className="h-4 w-4 accent-primary"
                />
                Bật watermark khi render
              </label>
            </div>

            <div className="rounded-xl border border-border p-3 space-y-3">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Stamp className="w-3.5 h-3.5 text-primary" /> Hiển thị
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">Độ mờ: {Math.round(displayCfg.opacity * 100)}%</span>
                <input
                  type="range"
                  min={5}
                  max={100}
                  disabled={controlDisabled}
                  value={Math.round(displayCfg.opacity * 100)}
                  onChange={(e) => setCfg(updateWatermarkField(displayCfg, 'opacity', Number(e.target.value) / 100, ctx))}
                  className="flex-1 accent-primary"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">Bề rộng: {Math.round(displayCfg.widthRatio * 100)}%</span>
                <input
                  type="range"
                  min={3}
                  max={90}
                  disabled={controlDisabled}
                  value={Math.round(displayCfg.widthRatio * 100)}
                  onChange={(e) => setCfg(updateWatermarkField(displayCfg, 'widthRatio', Number(e.target.value) / 100, ctx))}
                  className="flex-1 accent-primary"
                />
              </label>
              <p className="text-[11px] text-muted-foreground">Kéo tay nắm ở góc dưới-phải của ảnh trên khung xem trước để chỉnh bề rộng; chiều cao giữ theo tỷ lệ gốc của ảnh.</p>
              <button
                type="button"
                disabled={isLocked}
                onClick={() => setCfg(normalizeWatermarkConfig({
                  ...displayCfg,
                  x: DEFAULT_WATERMARK_CONFIG.x,
                  y: DEFAULT_WATERMARK_CONFIG.y,
                  widthRatio: DEFAULT_WATERMARK_CONFIG.widthRatio,
                  opacity: DEFAULT_WATERMARK_CONFIG.opacity,
                }, ctx))}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 disabled:cursor-not-allowed disabled:brightness-75"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Về mặc định
              </button>
            </div>
          </div>
        </div>

        <DialogFooter>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="min-h-[36px] px-4 rounded-lg border border-border text-xs font-semibold text-foreground hover:bg-muted"
          >
            Hủy
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || disabled}
            className="min-h-[36px] px-4 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:brightness-75 flex items-center gap-1.5"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
            Lưu &amp; render lại
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
