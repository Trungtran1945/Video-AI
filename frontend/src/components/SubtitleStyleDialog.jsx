import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Type, Palette, Move, RotateCcw } from 'lucide-react';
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
import {
  DEFAULT_SUBTITLE_STYLE,
  FONT_OPTIONS,
  normalizeSubtitleStyle,
  computeContentBox,
  applyBoxDrag,
  updateBoxField,
  computePreviewFontSize,
} from '@/lib/subtitleStyle';

const pct = (n) => Math.round(Number(n || 0) * 1000) / 10;

const SWATCHES = ['#FFFFFF', '#000000', '#FFD400', '#FF3B30', '#34C759', '#0A84FF'];

function NumberField({ label, value, onChange, disabled = false, suffix = '%', min = 0, max = 100, step = 0.5 }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => String(pct(value)));
  const formatted = String(pct(value));
  const displayValue = editing && !disabled ? draft : formatted;

  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          value={displayValue}
          onFocus={() => {
            setDraft(formatted);
            setEditing(true);
          }}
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
        <span className="text-[11px] text-muted-foreground">{suffix}</span>
      </div>
    </label>
  );
}

function ColorField({ label, value, onChange, disabled = false }) {
  const safePickerValue = /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? value : '#000000';

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={safePickerValue}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="min-h-[36px] w-9 rounded-lg border border-border cursor-pointer bg-transparent disabled:cursor-not-allowed"
          aria-label={label}
        />
        <input
          type="text"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="min-h-[36px] flex-1 px-2.5 rounded-lg bg-background border border-border text-foreground font-mono text-xs uppercase disabled:cursor-not-allowed"
          placeholder="#RRGGBB"
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            disabled={disabled}
            onClick={() => onChange(c)}
            style={{ backgroundColor: c }}
            className="h-6 w-6 rounded-md border border-border disabled:cursor-not-allowed"
            title={c}
            aria-label={`Chọn ${c}`}
          />
        ))}
      </div>
    </div>
  );
}

export default function SubtitleStyleDialog({
  open,
  onOpenChange,
  projectId,
  sourceUrl,
  initialStyle,
  onSaved,
  onSave,
  disabled = false,
}) {
  const { toast } = useToast();
  const [style, setStyle] = useState(() => normalizeSubtitleStyle(initialStyle));
  const [saving, setSaving] = useState(false);
  const [contentBox, setContentBox] = useState(null);
  const [containerEl, setContainerEl] = useState(null);
  const [fontSizeEditing, setFontSizeEditing] = useState(false);
  const [fontSizeDraft, setFontSizeDraft] = useState(() => String(normalizeSubtitleStyle(initialStyle).fontSize));
  const videoRef = useRef(null);
  const contentBoxRef = useRef(null);
  const gestureRef = useRef(null);
  const cleanupWindowListenersRef = useRef(null);
  const prevOpenRef = useRef(false);
  const prevProjectIdRef = useRef(projectId);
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
    const projectChanged = projectId !== prevProjectIdRef.current;
    if (open && (openedNow || projectChanged)) {
      const nextStyle = normalizeSubtitleStyle(initialStyle);
      setStyle(nextStyle);
      setFontSizeEditing(false);
      setFontSizeDraft(String(nextStyle.fontSize));
    }
    if (!open) {
      setFontSizeEditing(false);
    }
    prevOpenRef.current = open;
    prevProjectIdRef.current = projectId;
  }, [open, projectId, initialStyle]);

  const measure = useCallback(() => {
    if (!containerEl) return;
    const video = videoRef.current;
    const videoSize = video && video.videoWidth > 0 && video.videoHeight > 0
      ? { width: video.videoWidth, height: video.videoHeight }
      : null;
    const next = computeContentBox(
      { width: containerEl.clientWidth, height: containerEl.clientHeight },
      videoSize
    );
    contentBoxRef.current = next;
    setContentBox((prev) => (
      prev && next &&
      prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h
        ? prev
        : next
    ));
  }, [containerEl]);

  useEffect(() => {
    if (!open) {
      contentBoxRef.current = null;
      setContentBox(null);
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
  }, [open, containerEl, sourceUrl, measure, endGesture]);

  useEffect(() => () => endGesture(), [endGesture]);

  const setBoxField = (field, rawRatio) => {
    setStyle((prev) => ({ ...prev, box: updateBoxField(prev.box, field, rawRatio) }));
  };

  const onPointerDown = (e, mode) => {
    const boxRect = contentBoxRef.current;
    if (isLocked || !boxRect || boxRect.w <= 0 || boxRect.h <= 0) return;
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();

    endGesture();

    const target = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      target?.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic/headless pointer events can reject setPointerCapture.
    }

    gestureRef.current = {
      mode,
      pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      box: { ...style.box },
    };

    const handleMove = (moveEvent) => {
      const g = gestureRef.current;
      const currentRect = contentBoxRef.current;
      if (!g || !currentRect || currentRect.w <= 0 || currentRect.h <= 0) return;
      if (g.pointerId !== undefined && moveEvent.pointerId !== undefined && moveEvent.pointerId !== g.pointerId) return;
      const dx = (moveEvent.clientX - g.clientX) / currentRect.w;
      const dy = (moveEvent.clientY - g.clientY) / currentRect.h;
      setStyle((prev) => ({ ...prev, box: applyBoxDrag(g.box, g.mode, dx, dy) }));
    };

    const handleUp = (upEvent) => {
      const g = gestureRef.current;
      if (!g) return;
      if (g.pointerId !== undefined && upEvent.pointerId !== undefined && upEvent.pointerId !== g.pointerId) return;
      try {
        if (target?.hasPointerCapture?.(pointerId)) {
          target.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if element unmounted or capture already lost.
      }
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

  // Tọa độ ô lưu dưới dạng tỷ lệ 0..1 để scale-invariant theo mọi độ phân giải.
  const ratioX = style.box.x;
  const ratioY = style.box.y;
  const ratioW = style.box.w;
  const ratioH = style.box.h;
  const overlayStyle = contentBox ? {
    position: 'absolute',
    left: contentBox.x + ratioX * contentBox.w,
    top: contentBox.y + ratioY * contentBox.h,
    width: ratioW * contentBox.w,
    height: ratioH * contentBox.h,
  } : {
    position: 'absolute',
    left: `${ratioX * 100}%`,
    top: `${ratioY * 100}%`,
    width: `${ratioW * 100}%`,
    height: `${ratioH * 100}%`,
  };

  const handleSave = async () => {
    if (saving || disabled) return;
    setSaving(true);
    try {
      const payload = normalizeSubtitleStyle(style);
      if (typeof onSave === 'function') {
        await onSave(payload);
        toast({
          title: 'Đã lưu phụ đề mặc định',
          description: 'Các dự án Dịch & Lồng tiếng mới sẽ dùng kiểu phụ đề này.',
        });
        onOpenChange(false);
        return;
      }
      await projectsApi.updateSubtitleStyle(projectId, payload);
      try {
        await projectsApi.regenerate(projectId, 'dub.render');
      } catch (err) {
        if (err?.response?.status !== 409) throw err;
      }
      toast({
        title: 'Đã lưu kiểu phụ đề',
        description: 'Video đang được render lại với kiểu phụ đề mới.',
      });
      if (typeof onSaved === 'function') await onSaved();
      onOpenChange(false);
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Lỗi lưu phụ đề',
        description: err?.response?.data?.message || err.message,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl w-[95vw] bg-card border-border text-foreground max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Type className="w-5 h-5 text-primary" /> Chỉnh phụ đề
          </DialogTitle>
          <DialogDescription>
            Chọn kiểu chữ, màu chữ, cỡ chữ, màu nền và kéo ô phụ đề để đặt vị trí / kích thước. Mọi thay đổi áp dụng cho video sau khi lưu.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Preview + draggable/resizable box */}
          <div className="flex flex-col gap-2">
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Move className="w-3.5 h-3.5 text-primary" /> Vị trí & kích thước
            </div>
            <div
              ref={setContainerEl}
              className="relative w-full aspect-video rounded-xl overflow-hidden border border-border bg-black"
            >
              {sourceUrl ? (
                <video
                  ref={videoRef}
                  src={sourceUrl}
                  className="w-full h-full object-contain pointer-events-none select-none"
                  muted
                  playsInline
                  onLoadedMetadata={measure}
                  onError={measure}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground pointer-events-none select-none">
                  Không có video để xem trước
                </div>
              )}
              <div
                className="select-none"
                style={{
                  ...overlayStyle,
                  border: '2px solid #60a5fa',
                  borderRadius: 6,
                  cursor: isLocked ? 'default' : 'move',
                  touchAction: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  padding: 6,
                  zIndex: 5,
                }}
                onPointerDown={(e) => onPointerDown(e, 'move')}
                onLostPointerCapture={endGesture}
              >
                <span
                  className="pointer-events-none select-none"
                  style={{
                    color: style.fontColor,
                    backgroundColor: style.backgroundColor,
                    fontFamily: `"${style.fontFamily}", sans-serif`,
                    fontWeight: style.bold ? 700 : 400,
                    fontStyle: style.italic ? 'italic' : 'normal',
                    fontSize: `${computePreviewFontSize(style.fontSize, contentBox?.h ?? containerEl?.clientHeight)}px`,
                    padding: '2px 8px',
                    borderRadius: 3,
                    maxWidth: '100%',
                    overflowWrap: 'anywhere',
                  }}
                >
                  Phụ đề ví dụ
                </span>
                {['nw', 'ne', 'sw', 'se'].map((h) => (
                  <div
                    key={h}
                    role="button"
                    tabIndex={-1}
                    title="Kéo để chỉnh kích thước"
                    className="p-2 -m-2 flex items-center justify-center select-none"
                    style={{
                      position: 'absolute',
                      [h.includes('n') ? 'top' : 'bottom']: -8,
                      [h.includes('w') ? 'left' : 'right']: -8,
                      width: 28,
                      height: 28,
                      cursor: isLocked ? 'default' : (h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize'),
                      touchAction: 'none',
                      zIndex: 6,
                    }}
                    onPointerDown={(e) => onPointerDown(e, h)}
                    onLostPointerCapture={endGesture}
                  >
                    <span className="h-3 w-3 rounded-sm bg-blue-400 border border-white" />
                  </div>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <NumberField label="Trái" value={ratioX} onChange={(v) => setBoxField('x', v / 100)} disabled={isLocked} />
              <NumberField label="Trên" value={ratioY} onChange={(v) => setBoxField('y', v / 100)} disabled={isLocked} />
              <NumberField label="Rộng" value={ratioW} onChange={(v) => setBoxField('w', v / 100)} min={1} disabled={isLocked} />
              <NumberField label="Cao" value={ratioH} onChange={(v) => setBoxField('h', v / 100)} min={1} disabled={isLocked} />
            </div>
          </div>

          {/* Text controls */}
          <div className="space-y-4">
            <div className="rounded-xl border border-border p-3 space-y-3">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Type className="w-3.5 h-3.5 text-primary" /> Kiểu chữ
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">Font</span>
                <select
                  value={style.fontFamily}
                  disabled={isLocked}
                  onChange={(e) => setStyle((s) => ({ ...s, fontFamily: e.target.value }))}
                  className="min-h-[36px] w-full px-2.5 rounded-lg bg-background border border-border text-foreground text-xs disabled:cursor-not-allowed"
                >
                  {FONT_OPTIONS.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={style.bold} disabled={isLocked} onChange={(e) => setStyle((s) => ({ ...s, bold: e.target.checked }))} className="h-4 w-4 accent-primary" />
                  Đậm
                </label>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={style.italic} disabled={isLocked} onChange={(e) => setStyle((s) => ({ ...s, italic: e.target.checked }))} className="h-4 w-4 accent-primary" />
                  Nghiêng
                </label>
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">Cỡ chữ: {style.fontSize}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={12}
                    max={120}
                    disabled={isLocked}
                    value={style.fontSize}
                    onChange={(e) => {
                      const clamped = Math.round(Math.min(120, Math.max(12, Number(e.target.value))));
                      setStyle((s) => ({ ...s, fontSize: clamped }));
                    }}
                    className="flex-1 accent-primary"
                  />
                  <input
                    type="number"
                    min={12}
                    max={120}
                    disabled={isLocked}
                    value={fontSizeEditing && !isLocked ? fontSizeDraft : String(style.fontSize)}
                    onFocus={() => {
                      setFontSizeDraft(String(style.fontSize));
                      setFontSizeEditing(true);
                    }}
                    onChange={(e) => {
                      const next = e.target.value;
                      setFontSizeDraft(next);
                      if (next.trim() === '') return;
                      const parsed = Number(next);
                      if (Number.isFinite(parsed)) {
                        const clamped = Math.round(Math.min(120, Math.max(12, parsed)));
                        setStyle((s) => ({ ...s, fontSize: clamped }));
                      }
                    }}
                    onBlur={() => {
                      setFontSizeEditing(false);
                      if (fontSizeDraft.trim() !== '') {
                        const parsed = Number(fontSizeDraft);
                        if (Number.isFinite(parsed)) {
                          const clamped = Math.round(Math.min(120, Math.max(12, parsed)));
                          setStyle((s) => ({ ...s, fontSize: clamped }));
                        }
                      }
                    }}
                    className="min-h-[36px] w-16 px-2 rounded-lg bg-background border border-border text-foreground text-xs disabled:cursor-not-allowed"
                  />
                </div>
              </label>
            </div>

            <div className="rounded-xl border border-border p-3 space-y-3">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-primary" /> Màu sắc
              </div>
              <ColorField label="Màu chữ" value={style.fontColor} disabled={isLocked} onChange={(v) => setStyle((s) => ({ ...s, fontColor: v }))} />
              <ColorField label="Màu nền" value={style.backgroundColor} disabled={isLocked} onChange={(v) => setStyle((s) => ({ ...s, backgroundColor: v }))} />
              <p className="text-[11px] text-muted-foreground">Nền luôn đặc 100%; không có tùy chọn độ mờ.</p>
            </div>

            <button
              type="button"
              disabled={isLocked}
              onClick={() => {
                setFontSizeEditing(false);
                setFontSizeDraft(String(DEFAULT_SUBTITLE_STYLE.fontSize));
                setStyle({ ...DEFAULT_SUBTITLE_STYLE, box: { ...DEFAULT_SUBTITLE_STYLE.box } });
              }}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 disabled:cursor-not-allowed disabled:brightness-75"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Về mặc định
            </button>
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
            {onSave ? 'Lưu mặc định' : 'Lưu & render lại'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
