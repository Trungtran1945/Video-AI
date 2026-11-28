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
  clampBox,
} from '@/lib/subtitleStyle';

const pct = (n) => Math.round(Number(n || 0) * 1000) / 10;

const SWATCHES = ['#FFFFFF', '#000000', '#FFD400', '#FF3B30', '#34C759', '#0A84FF'];

function NumberField({ label, value, onChange, suffix = '%', min = 0, max = 100, step = 0.5 }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={pct(value)}
          onChange={(e) => onChange(Number(e.target.value))}
          className="min-h-[36px] w-full px-2.5 rounded-lg bg-background border border-border text-foreground text-xs"
        />
        <span className="text-[11px] text-muted-foreground">{suffix}</span>
      </div>
    </label>
  );
}

function ColorField({ label, value, onChange }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="min-h-[36px] w-9 rounded-lg border border-border cursor-pointer bg-transparent"
          aria-label={label}
        />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="min-h-[36px] flex-1 px-2.5 rounded-lg bg-background border border-border text-foreground font-mono text-xs uppercase"
          placeholder="#RRGGBB"
        />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onChange(c)}
            style={{ backgroundColor: c }}
            className="h-6 w-6 rounded-md border border-border"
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
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const gestureRef = useRef(null);

  useEffect(() => {
    if (open) setStyle(normalizeSubtitleStyle(initialStyle));
  }, [open, initialStyle]);

  const measure = useCallback(() => {
    const video = videoRef.current;
    const box = containerRef.current;
    if (!video || !box || !video.videoWidth) return;
    const cw = box.clientWidth;
    const ch = box.clientHeight;
    const scale = Math.min(cw / video.videoWidth, ch / video.videoHeight);
    const w = video.videoWidth * scale;
    const h = video.videoHeight * scale;
    setContentBox({ x: (cw - w) / 2, y: (ch - h) / 2, w, h });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, measure]);

  const setBox = (patch) => setStyle((prev) => ({ ...prev, box: clampBox({ ...prev.box, ...patch }) }));

  const onPointerDown = (e, mode) => {
    if (disabled || saving || !contentBox) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    gestureRef.current = {
      mode,
      clientX: e.clientX,
      clientY: e.clientY,
      box: { ...style.box },
    };
  };

  const onPointerMove = (e) => {
    const g = gestureRef.current;
    if (!g || !contentBox) return;
    const dx = (e.clientX - g.clientX) / contentBox.w;
    const dy = (e.clientY - g.clientY) / contentBox.h;
    const b = { ...g.box };
    if (g.mode === 'move') {
      b.x += dx;
      b.y += dy;
    } else {
      if (g.mode.includes('w')) { b.x += dx; b.w -= dx; }
      if (g.mode.includes('e')) { b.w += dx; }
      if (g.mode.includes('n')) { b.y += dy; b.h -= dy; }
      if (g.mode.includes('s')) { b.h += dy; }
    }
    setBox(b);
  };

  const endGesture = () => { gestureRef.current = null; };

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
  } : { position: 'absolute', left: '7.5%', top: '83%', width: '85%', height: '14%' };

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
              ref={containerRef}
              className="relative w-full aspect-video rounded-xl overflow-hidden border border-border bg-black"
            >
              {sourceUrl ? (
                <video
                  ref={videoRef}
                  src={sourceUrl}
                  className="w-full h-full object-contain"
                  muted
                  playsInline
                  onLoadedMetadata={measure}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
                  Không có video để xem trước
                </div>
              )}
              <div
                style={{
                  ...overlayStyle,
                  border: '2px solid #60a5fa',
                  borderRadius: 6,
                  cursor: disabled ? 'default' : 'move',
                  touchAction: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  padding: 6,
                  zIndex: 5,
                }}
                onPointerDown={(e) => onPointerDown(e, 'move')}
                onPointerMove={onPointerMove}
                onPointerUp={endGesture}
                onPointerCancel={endGesture}
              >
                <span
                  style={{
                    color: style.fontColor,
                    backgroundColor: style.backgroundColor,
                    fontFamily: `"${style.fontFamily}", sans-serif`,
                    fontWeight: style.bold ? 700 : 400,
                    fontStyle: style.italic ? 'italic' : 'normal',
                    fontSize: `${Math.max(11, Math.min(48, style.fontSize * contentBox?.h / 720 || style.fontSize * 0.4))}px`,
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
                    className="p-2 -m-2 flex items-center justify-center"
                    style={{
                      position: 'absolute',
                      [h.includes('n') ? 'top' : 'bottom']: -8,
                      [h.includes('w') ? 'left' : 'right']: -8,
                      width: 28,
                      height: 28,
                      cursor: h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize',
                      touchAction: 'none',
                      zIndex: 6,
                    }}
                    onPointerDown={(e) => onPointerDown(e, h)}
                    onPointerMove={onPointerMove}
                    onPointerUp={endGesture}
                    onPointerCancel={endGesture}
                  >
                    <span className="h-3 w-3 rounded-sm bg-blue-400 border border-white" />
                  </div>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <NumberField label="Trái" value={ratioX} onChange={(v) => setBox({ x: v / 100 })} />
              <NumberField label="Trên" value={ratioY} onChange={(v) => setBox({ y: v / 100 })} />
              <NumberField label="Rộng" value={ratioW} onChange={(v) => setBox({ w: v / 100 })} min={1} />
              <NumberField label="Cao" value={ratioH} onChange={(v) => setBox({ h: v / 100 })} min={1} />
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
                  onChange={(e) => setStyle((s) => ({ ...s, fontFamily: e.target.value }))}
                  className="min-h-[36px] w-full px-2.5 rounded-lg bg-background border border-border text-foreground text-xs"
                >
                  {FONT_OPTIONS.map((f) => (
                    <option key={f.value} value={f.value}>{f.label}</option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={style.bold} onChange={(e) => setStyle((s) => ({ ...s, bold: e.target.checked }))} className="h-4 w-4 accent-primary" />
                  Đậm
                </label>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={style.italic} onChange={(e) => setStyle((s) => ({ ...s, italic: e.target.checked }))} className="h-4 w-4 accent-primary" />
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
                    value={style.fontSize}
                    onChange={(e) => setStyle((s) => ({ ...s, fontSize: Number(e.target.value) }))}
                    className="flex-1 accent-primary"
                  />
                  <input
                    type="number"
                    min={12}
                    max={120}
                    value={style.fontSize}
                    onChange={(e) => setStyle((s) => ({ ...s, fontSize: Number(e.target.value) }))}
                    className="min-h-[36px] w-16 px-2 rounded-lg bg-background border border-border text-foreground text-xs"
                  />
                </div>
              </label>
            </div>

            <div className="rounded-xl border border-border p-3 space-y-3">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-primary" /> Màu sắc
              </div>
              <ColorField label="Màu chữ" value={style.fontColor} onChange={(v) => setStyle((s) => ({ ...s, fontColor: v }))} />
              <ColorField label="Màu nền" value={style.backgroundColor} onChange={(v) => setStyle((s) => ({ ...s, backgroundColor: v }))} />
              <p className="text-[11px] text-muted-foreground">Nền luôn đặc 100%; không có tùy chọn độ mờ.</p>
            </div>

            <button
              type="button"
              onClick={() => setStyle({ ...DEFAULT_SUBTITLE_STYLE, box: { ...DEFAULT_SUBTITLE_STYLE.box } })}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-border text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50"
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
