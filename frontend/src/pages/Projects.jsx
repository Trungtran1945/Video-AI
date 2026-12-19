import { useState, useEffect, useRef } from 'react';
import { projectsApi } from '@/api/projects';
import Layout from '@/components/Layout';
import PageHeader from '@/components/PageHeader';
import Loading from '@/components/Loading';
import EmptyState from '@/components/EmptyState';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Film, Languages, Plus, Search, Trash2, Pencil, Check, X, Loader2, ChevronLeft, ChevronRight } from 'lucide-react';
import { StatusBadge, formatDate, LANGUAGE_LABELS, STYLE_LABELS, MODE_LABELS, STYLE_PRESETS_FALLBACK } from '@/lib/constants';

const STYLE_PRESET_NAMES = new Map((STYLE_PRESETS_FALLBACK || []).map((p) => [p.slug, p.name]));
const stylePresetName = (slug) => STYLE_PRESET_NAMES.get(slug) || slug || '—';
const dubTargetLanguage = (p) => p?.language || p?.params?.targetLanguage || p?.params?.target_language || 'vi';

const PAGE_SIZE = 15;

// Số trang hiển thị: đủ chỗ thì liệt kê hết, nhiều trang thì giữ trang đầu/cuối + trang hiện tại ±1, còn lại là dấu …
const getPaginationItems = (currentPage, totalPages) => {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
  const pages = [1, totalPages, currentPage - 1, currentPage, currentPage + 1]
    .filter((p, i, arr) => p >= 1 && p <= totalPages && arr.indexOf(p) === i)
    .sort((a, b) => a - b);
  const items = [];
  pages.forEach((page, i) => {
    if (i > 0 && page - pages[i - 1] > 1) items.push(`ellipsis-${pages[i - 1]}`);
    items.push(page);
  });
  return items;
};
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/components/ui/use-toast';
import { useProjectRename } from '@/hooks/useProjectRename';
import ErrorState from '@/components/ErrorState';

export default function Projects() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [projects, setProjects] = useState([]);
  const [search, setSearch] = useState('');
  const [modeFilter, setModeFilter] = useState('ALL'); // 'ALL' | 'SUMMARY' | 'TRANSLATE_DUB'
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const listTopRef = useRef(null);
  const { toast } = useToast();
  const navigate = useNavigate();
  const {
    editingProjectId,
    editingTitle,
    setEditingTitle,
    savingRename,
    handleStartRename,
    handleCancelRename,
    handleSaveRename,
  } = useProjectRename({
    onRenamed: (projectId, cleanTitle) => {
      setProjects((prev) =>
        prev.map((p) => (p.id === projectId ? { ...p, title: cleanTitle } : p))
      );
    },
    toast,
  });

  useEffect(() => {
    (async () => {
      try {
        const data = await projectsApi.list();
        setProjects(data || []);
      } catch (e) {
        setLoadError(e);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await projectsApi.remove(deleteTarget.id);
      setProjects((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      toast({
        title: 'Đã xoá dự án',
        description: `“${deleteTarget.title}” và các tệp liên quan đã được xoá khỏi kho lưu trữ.`,
      });
      setDeleteTarget(null);
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'Không thể xoá dự án',
        description: e?.response?.data?.message || e.message,
      });
    } finally {
      setDeleting(false);
    }
  };

  // Mode backend có thể là chữ hoa hoặc legacy chữ thường (media_composer) → so sánh chuẩn hoá.
  const filtered = (projects || []).filter(p => {
    if (modeFilter !== 'ALL' && String(p.mode || '').toUpperCase() !== modeFilter) return false;
    return p.title?.toLowerCase().includes(search.toLowerCase());
  });

  // Phân trang client-side (API đã trả toàn bộ danh sách). safePage tự kẹp về trang cuối
  // khi trang hiện tại hết phần tử sau khi xoá, nên không cần đồng bộ state bằng effect.
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pagedProjects = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const rangeStart = filtered.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(safePage * PAGE_SIZE, filtered.length);
  const paginationItems = getPaginationItems(safePage, totalPages);

  const handlePageChange = (page) => {
    setCurrentPage(Math.min(Math.max(1, page), totalPages));
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    listTopRef.current?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  };

  const isDubMode = (m) => m === 'TRANSLATE_DUB' || m === 'translate_dub';

  return (
    <Layout>
      <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
        <PageHeader
          title="Danh sách dự án"
          subtitle={`${projects.length} dự án trong kho lưu trữ studio`}
          action={
            <Link
              to="/projects/new/translate-dub"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground text-xs sm:text-sm font-medium transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Tạo dự án mới</span>
            </Link>
          }
        />

        {/* Search & Filters */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
            <input
              value={search}
              onChange={e => { setSearch(e.target.value); setCurrentPage(1); }}
              placeholder="Tìm dự án theo tên hoặc chủ đề..."
              className="w-full pl-9 pr-4 py-2 rounded-lg bg-card border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-muted/50 border border-border p-1 shrink-0">
            {[
              { key: 'ALL', label: 'Tất cả' },
              { key: 'MEDIA_COMPOSER', label: 'Edit threads' },
              { key: 'TRANSLATE_DUB', label: MODE_LABELS.TRANSLATE_DUB },
            ].map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => { setModeFilter(m.key); setCurrentPage(1); }}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                  modeFilter === m.key
                    ? 'bg-card text-foreground font-semibold shadow-xs border border-border/60'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* List / Cards */}
        {loading ? (
          <Loading />
        ) : loadError ? (
          <ErrorState status={loadError?.response?.status ?? 0} onRetry={() => window.location.reload()} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Film}
            title={search ? 'Không tìm thấy dự án phù hợp' : 'Chưa có dự án nào'}
            description={
              search
                ? 'Thử tìm với từ khóa khác hoặc xóa bộ lọc để xem toàn bộ danh sách.'
                : 'Tạo dự án đầu tiên để bắt đầu quy trình biên tập và sản xuất video tự động.'
            }
            action={
              <Link
                to="/projects/new/translate-dub"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-xs sm:text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="w-4 h-4" />
                <span>Tạo Dự Án</span>
              </Link>
            }
          />
        ) : (
          <>
          <div ref={listTopRef} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 scroll-mt-6">
            {pagedProjects.map((p, i) => (
              <motion.div
                key={p.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.03, duration: 0.2 }}
              >
                {/* U4: 1 vùng click/card (không nested Link) + keyboard access */}
                <div
                  role="link"
                  tabIndex={0}
                  aria-label={`Mở dự án ${p.title}`}
                  onClick={() => navigate(`/projects/${p.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      navigate(`/projects/${p.id}`);
                    }
                  }}
                  className="relative rounded-xl bg-card border border-border hover:border-border/90 p-5 transition-colors hover:shadow-xs group flex flex-col justify-between h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <div>
                    <div className="flex items-start justify-between mb-3.5">
                      <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                        {isDubMode(p.mode) ? <Languages className="w-4 h-4" /> : <Film className="w-4 h-4" />}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <StatusBadge status={p.status} />
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setDeleteTarget(p); }}
                          aria-label={`Xoá dự án ${p.title}`}
                          title="Xoá dự án"
                          className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors focus-visible:ring-2 focus-visible:ring-destructive"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {editingProjectId === p.id ? (
                      <div
                        className="flex items-center gap-1.5 my-1"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRename(e, p.id);
                            if (e.key === 'Escape') handleCancelRename(e);
                          }}
                          className="flex-1 px-2.5 py-1 text-xs sm:text-sm rounded-lg bg-background border border-primary text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                          maxLength={200}
                          autoFocus
                          disabled={savingRename}
                        />
                        <button
                          type="button"
                          onClick={(e) => handleSaveRename(e, p.id)}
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
                      <div className="flex items-center justify-between gap-2 group/title">
                        <h3 className="font-semibold text-foreground text-sm sm:text-base truncate group-hover:text-primary transition-colors flex-1">
                          {p.title}
                        </h3>
                        <button
                          type="button"
                          onClick={(e) => handleStartRename(e, p)}
                          aria-label={`Đổi tên dự án ${p.title}`}
                          title="Đổi tên dự án"
                          className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted opacity-80 sm:opacity-0 group-hover:opacity-100 group-hover/title:opacity-100 transition cursor-pointer shrink-0"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                      <span className="px-2 py-0.5 rounded-md bg-muted text-[11px] font-medium text-foreground">
                        {MODE_LABELS[p.mode] || p.mode}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-muted text-[11px] font-medium text-muted-foreground">
                        {LANGUAGE_LABELS[isDubMode(p.mode) ? dubTargetLanguage(p) : p.language] || (isDubMode(p.mode) ? dubTargetLanguage(p) : p.language)}
                      </span>
                      {isDubMode(p.mode) ? (
                        <span className="px-2 py-0.5 rounded-md bg-muted text-[11px] font-medium text-muted-foreground">
                          {stylePresetName(p.params?.stylePreset || p.params?.style_preset)}
                        </span>
                      ) : (
                        <>
                          <span className="px-2 py-0.5 rounded-md bg-muted text-[11px] font-medium text-muted-foreground">
                            {STYLE_LABELS[p.style] || p.style}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-muted text-[11px] font-medium text-muted-foreground">
                            {p.target_duration_sec}s
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="mt-5 pt-3 border-t border-border/60">
                    <div className="flex items-center justify-between text-xs text-muted-foreground mb-1.5 font-medium">
                      <span>Tiến độ hoàn thành</span>
                      <span className="font-mono">{p.progress || 0}%</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full bg-primary rounded-full transition-all"
                        style={{ width: `${p.progress || 0}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-2.5 font-mono">
                      {formatDate(p.created_date)}
                    </div>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>

          {totalPages > 1 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
              <p aria-live="polite" className="text-sm text-muted-foreground">
                Hiển thị{' '}
                <span className="font-medium text-foreground">{rangeStart}–{rangeEnd}</span>{' '}
                trong {filtered.length} dự án
              </p>
              <nav aria-label="Phân trang danh sách dự án" className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handlePageChange(safePage - 1)}
                  disabled={safePage === 1}
                  aria-label="Trang trước"
                  className="inline-flex items-center gap-1 h-9 px-3 rounded-md border border-border bg-card text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:pointer-events-none"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                  <span>Trước</span>
                </button>
                {paginationItems.map((item) =>
                  typeof item === 'string' ? (
                    <span key={item} aria-hidden="true" className="px-1 text-muted-foreground">…</span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => handlePageChange(item)}
                      aria-label={`Đến trang ${item}`}
                      aria-current={item === safePage ? 'page' : undefined}
                      className={`inline-flex items-center justify-center min-w-9 h-9 px-2.5 rounded-md border text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${item === safePage ? 'bg-primary text-primary-foreground border-primary hover:bg-primary/90' : 'bg-card border-border text-foreground hover:bg-muted'}`}
                    >
                      {item}
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={() => handlePageChange(safePage + 1)}
                  disabled={safePage === totalPages}
                  aria-label="Trang sau"
                  className="inline-flex items-center gap-1 h-9 px-3 rounded-md border border-border bg-card text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:pointer-events-none"
                >
                  <span>Sau</span>
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </nav>
            </div>
          )}
          </>
        )}
      </div>

      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent className="bg-card border-border text-foreground">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-foreground text-lg">Xoá dự án này?</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground text-sm">
              Dự án “{deleteTarget?.title}” cùng video nguồn, giọng đọc, phụ đề và video render sẽ bị xoá vĩnh viễn khỏi kho lưu trữ. Hành động này không thể hoàn tác.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-border text-foreground hover:bg-muted">
              Huỷ
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleDelete();
              }}
              disabled={deleting}
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground font-semibold"
            >
              {deleting ? 'Đang xoá...' : 'Xoá vĩnh viễn'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}