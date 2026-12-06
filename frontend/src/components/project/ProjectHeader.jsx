import { useState, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Trash2, XCircle, RotateCcw, Loader2, Play, Download, AlertCircle, ChevronDown, Youtube, AudioLines, Pencil, Check, X } from 'lucide-react';
import { StatusBadge } from '@/lib/constants';
import { projectsApi } from '@/api/projects';
import { useProjectRename } from '@/hooks/useProjectRename';
import { getMediaDownloadUrl, downloadMedia } from '@/lib/apiBase';

export default function ProjectHeader({
  project,
  canCancel,
  canRegenerate,
  regenerating,
  outputUrl,
  error,
  onConfirmDelete,
  onCancel,
  onRegenerate,
  onPublishYoutube,
  onToggleDubConfig = null,
  isDubConfigHidden = false,
  onRename = null,
}) {
  const [showRerunMenu, setShowRerunMenu] = useState(false);
  const [localTitle, setLocalTitle] = useState(project?.title || '');
  const menuRef = useRef(null);

  const {
    editingProjectId,
    editingTitle,
    setEditingTitle,
    savingRename,
    handleStartRename: startRenameHook,
    handleCancelRename,
    handleSaveRename: saveRenameHook,
  } = useProjectRename({
    onRenamed: (_id, cleanTitle) => {
      setLocalTitle(cleanTitle);
    },
  });

  const isEditingTitle = editingProjectId === (project?.id || 'header');

  useEffect(() => {
    setLocalTitle(project?.title || '');
  }, [project?.title]);

  const handleStartRename = () => {
    startRenameHook(null, { id: project?.id || 'header', title: localTitle });
  };

  const handleSaveRename = async () => {
    const cleanTitle = editingTitle.trim();
    if (!cleanTitle || cleanTitle === localTitle) {
      handleCancelRename();
      return;
    }
    await saveRenameHook(null, project?.id, onRename || ((t) => projectsApi.rename(project.id, t)));
  };

  useEffect(() => {
    function handleClickOutside(e) {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setShowRerunMenu(false);
      }
    }
    if (showRerunMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showRerunMenu]);

  const isDubMode = project?.mode === 'TRANSLATE_DUB';
  const isScriptMode = project?.mode === 'SCRIPT_TO_VIDEO';
  const stagePickerEnabled = project?.status !== 'queued';
  const projectParams = typeof project?.params === 'string'
    ? (() => { try { return JSON.parse(project.params) } catch { return {} } })()
    : (project?.params || {});
  const enableDub = projectParams.enableDubbing !== false && projectParams.enable_dubbing !== false;
  const stageOptions = isDubMode ? [
    { label: 'Tự động (tiếp tục theo tiến độ)', stage: null },
    { label: 'Từ bước Dịch thuật', stage: 'dub.translate' },
    ...(enableDub ? [{ label: 'Từ bước Lồng tiếng (TTS)', stage: 'dub.ttsAlign' }] : []),
    { label: 'Từ bước Xuất video & phụ đề (Render)', stage: 'dub.render' },
  ] : isScriptMode ? [
    { label: 'Tự động (tiếp tục theo tiến độ)', stage: null },
    { label: 'Từ bước Tạo ảnh slide', stage: 'script.image' },
    { label: 'Từ bước Tạo giọng (TTS)', stage: 'script.tts' },
    { label: 'Từ bước Render video', stage: 'script.render' },
  ] : [
    { label: 'Tự động (tiếp tục theo tiến độ)', stage: null },
    { label: 'Từ bước Kịch bản', stage: 'summary.script' },
    { label: 'Từ bước Tạo giọng (TTS)', stage: 'summary.tts' },
    { label: 'Từ bước Render video', stage: 'summary.render' },
  ];

  return (
    <div className="shrink-0 px-4 py-3 border-b border-border bg-card">
      <Link to="/projects" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground mb-2 transition">
        <ArrowLeft className="w-3 h-3" /> Quay lại dự án
      </Link>
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {isEditingTitle ? (
            <div className="flex items-center gap-1.5 max-w-md w-full">
              <input
                type="text"
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveRename();
                  if (e.key === 'Escape') handleCancelRename();
                }}
                className="flex-1 px-2.5 py-1 text-sm rounded-lg bg-background border border-primary text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                maxLength={200}
                autoFocus
                disabled={savingRename}
              />
              <button
                type="button"
                onClick={handleSaveRename}
                disabled={savingRename || !editingTitle.trim()}
                className="p-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition disabled:opacity-50 cursor-pointer shrink-0"
                title="Lưu tên dự án"
              >
                {savingRename ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={handleCancelRename}
                disabled={savingRename}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition cursor-pointer shrink-0"
                title="Hủy"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-lg font-bold text-foreground truncate">{localTitle}</h1>
              <button
                type="button"
                onClick={handleStartRename}
                aria-label="Đổi tên dự án"
                title="Đổi tên dự án"
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition cursor-pointer shrink-0"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          <StatusBadge status={project?.status} />
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
          <button
            type="button"
            onClick={onConfirmDelete}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-destructive/30 text-destructive hover:bg-destructive/10 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
          >
            <Trash2 className="w-3.5 h-3.5" /> Xoá
          </button>
          {canCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/30 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            >
              <XCircle className="w-3.5 h-3.5" /> Huỷ
            </button>
          )}
          {isDubMode && onToggleDubConfig && isDubConfigHidden && (
            <button
              type="button"
              onClick={onToggleDubConfig}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              title="Mở cài đặt Lồng tiếng AI"
            >
              <AudioLines className="w-3.5 h-3.5" /> Lồng tiếng AI
            </button>
          )}
          {canRegenerate && (
            <div className="relative inline-flex items-center" ref={menuRef}>
              <button
                type="button"
                onClick={() => onRegenerate()}
                disabled={regenerating}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 ${stagePickerEnabled ? 'rounded-l-lg' : 'rounded-lg'} border border-primary/30 text-primary hover:bg-primary/10 text-xs font-semibold transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`}
              >
                {regenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />} Chạy lại
              </button>
              {stagePickerEnabled && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowRerunMenu((prev) => !prev)}
                    disabled={regenerating}
                    title="Chọn bước chạy lại cụ thể"
                    className="inline-flex items-center px-1.5 py-1.5 rounded-r-lg border-y border-r border-primary/30 text-primary hover:bg-primary/10 text-xs font-semibold transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                  {showRerunMenu && (
                    <div className="absolute top-full right-0 mt-1 w-56 py-1 bg-card border border-border rounded-lg shadow-xl z-50 animate-in fade-in zoom-in-95 duration-100">
                      <div className="px-3 py-1.5 text-xs font-semibold text-muted-foreground border-b border-border/50">
                        Chạy lại theo giai đoạn
                      </div>
                      {stageOptions.map((opt) => (
                        <button
                          key={opt.stage || 'auto'}
                          type="button"
                          onClick={() => {
                            setShowRerunMenu(false);
                            onRegenerate(opt.stage);
                          }}
                          className="w-full text-left px-3 py-2 text-xs text-foreground hover:bg-muted transition flex items-center justify-between"
                        >
                          <span>{opt.label}</span>
                          {opt.stage && <span className="text-[10px] text-muted-foreground font-mono">{opt.stage.split('.')[1]}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {outputUrl && (
            <>
              <a
                href={outputUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Play className="w-3.5 h-3.5" /> Xem
              </a>
              <a
                href={getMediaDownloadUrl(outputUrl, `${project?.title || 'video'}.mp4`)}
                download={`${project?.title || 'video'}.mp4`}
                onClick={(e) => {
                  if (/^https?:\/\//i.test(outputUrl) && !outputUrl.startsWith(window.location.origin)) {
                    downloadMedia(outputUrl, `${project?.title || 'video'}.mp4`);
                    e.preventDefault();
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border hover:bg-muted text-foreground text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Tải
              </a>
              {onPublishYoutube && (
                <button
                  type="button"
                  onClick={onPublishYoutube}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                >
                  <Youtube className="w-3.5 h-3.5" /> Xuất bản YouTube
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {error && (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-lg px-3 py-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" /> {error}
        </div>
      )}
    </div>
  );
}
