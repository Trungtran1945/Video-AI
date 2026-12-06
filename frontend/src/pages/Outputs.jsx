import { useState, useEffect } from 'react';
import { outputsApi } from '@/api/outputs';
import { youtubeApi } from '@/api/extra';
import { projectsApi } from '@/api/projects';
import Layout from '@/components/Layout';
import PageHeader from '@/components/PageHeader';
import Loading from '@/components/Loading';
import EmptyState from '@/components/EmptyState';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Film, Play, Youtube, Search, ArrowRight, AlertTriangle, Loader2, ExternalLink, AlertCircle, Download } from 'lucide-react';
import { formatDate, MODE_LABELS, isCompletedStatus, YOUTUBE_UNVERIFIED_MAX_DURATION_SEC } from '@/lib/constants';
import { resolveStorageUrl, getMediaThumbnailUrl, getMediaDownloadUrl, downloadMedia } from '@/lib/apiBase';
import { useToast } from '@/components/ui/use-toast';

export default function Outputs() {
  const [loading, setLoading] = useState(true);
  const [outputs, setOutputs] = useState([]);
  const [search, setSearch] = useState('');
  const [youtubeStatusById, setYoutubeStatusById] = useState({});
  const [publishTarget, setPublishTarget] = useState(null);
  const [publishing, setPublishing] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    (async () => {
      try {
        const outData = await outputsApi.list().catch(() => []);
        if (Array.isArray(outData) && outData.length > 0) {
          const enriched = outData.map((o) => {
            const rawUrl = o.secure_url || o.url || (o.storage_key ? resolveStorageUrl(o.storage_key) : null);
            const thumbUrl = o.thumbnail_url || getMediaThumbnailUrl(o) || (rawUrl ? getMediaThumbnailUrl(rawUrl) : null);
            return {
              ...o,
              url: rawUrl,
              thumbnail_url: thumbUrl,
            };
          });
          setOutputs(enriched);
        } else {
          // Fallback to completed projects if outputs table is empty.
          // :id của POST .../youtube PHẢI là outputs.id — row thiếu output.id
          // (chỉ có project-id) bị loại để tránh 404 OUTPUT_NOT_FOUND khó hiểu.
          const pData = await projectsApi.list().catch(() => []);
          const completed = (pData || [])
            .filter((p) => isCompletedStatus(p.status) && (p.output?.storage_key || p.output?.secure_url || p.output?.url) && p.output?.id)
            .map((p) => {
              const rawUrl = p.output?.secure_url || p.output?.url || (p.output?.storage_key ? resolveStorageUrl(p.output.storage_key) : null);
              const thumbUrl = p.output?.thumbnail_url || getMediaThumbnailUrl(p.output) || (rawUrl ? getMediaThumbnailUrl(rawUrl) : null);
              return {
                id: p.output.id,
                project_id: p.id,
                project_title: p.title,
                title: p.title,
                language: p.language,
                mode: p.mode,
                storage_key: p.output?.storage_key,
                secure_url: p.output?.secure_url,
                url: rawUrl,
                thumbnail_url: thumbUrl,
                duration_sec: p.target_duration_sec,
                outputStale: p.outputStale,
                created_date: p.output?.created_date || p.created_date,
              };
            });
          setOutputs(completed);
        }
      } catch (e) {
        console.error(e);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleUploadYoutube = async (output) => {
    setPublishTarget(output);
  };

  const handleExecutePublish = async ({ title, description, tags, privacy }) => {
    if (!publishTarget || publishing) return;
    setPublishing(true);
    const outputId = publishTarget.id;
    try {
      await youtubeApi.publishOutput(outputId, {
        title,
        description,
        tags,
        categoryId: '22',
        privacy,
        confirmed: true,
      });
      toast({ title: 'Đã gửi yêu cầu xuất bản', description: 'Video đã được xếp hàng tải lên YouTube.' });
      setPublishTarget(null);
      setOutputs((prev) => prev.map((item) => (
        item.id === outputId
          ? { ...item, youtubeUpload: { ...(item.youtubeUpload || {}), status: 'queued', progress: 0 } }
          : item
      )));
      // Poll publish status
      const deadline = Date.now() + 120000;
      const poll = async () => {
        try {
          const st = await youtubeApi.getPublishStatus(outputId);
          setYoutubeStatusById((prev) => ({ ...prev, [outputId]: st?.status || 'unknown' }));
          if (st) {
            setOutputs((prev) => prev.map((item) => (
              item.id === outputId
                ? {
                    ...item,
                    youtubeUpload: {
                      ...(item.youtubeUpload || {}),
                      status: st.status,
                      progress: st.progress,
                      youtubeVideoId: st.youtubeVideoId,
                      youtubeVideoUrl: st.youtubeVideoUrl,
                      errorMessage: st.errorMessage,
                    },
                  }
                : item
            )));
          }
          const done = ['completed', 'failed', 'cancelled'].includes(st?.status);
          if (!done && Date.now() < deadline) setTimeout(poll, 3000);
        } catch {}
      };
      poll();
    } catch (err) {
      toast({ variant: 'destructive', title: 'Lỗi xuất bản YouTube', description: err?.response?.data?.message || err.message });
    } finally {
      setPublishing(false);
    }
  };

  const filtered = (outputs || []).filter(o => {
    const title = o.project_title || o.title || '';
    return title.toLowerCase().includes(search.toLowerCase());
  });

  return (
    <Layout>
      <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
        <PageHeader
          title="Đầu ra video"
          subtitle={`${outputs.length} video đã hoàn thành và sẵn sàng xuất bản`}
        />

        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Tìm kiếm video thành phẩm..."
            className="w-full pl-9 pr-4 py-2 rounded-lg bg-card border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-2 focus:ring-ring"
          />
        </div>

        {loading ? (
          <Loading />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Film}
            title={search ? 'Không tìm thấy video nào' : 'Chưa có video thành phẩm'}
            description={
              search
                ? 'Thử tìm với tên hoặc tiêu đề khác.'
                : 'Các video tạo hoàn tất từ các dự án sẽ được lưu trữ và hiển thị tại đây.'
            }
          />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {filtered.map((o, i) => {
              const projectId = o.project_id || o.id;
              const title = o.project_title || o.title;
              const isUploading = publishing && publishTarget?.id === o.id;
              const isStale = Boolean(o.outputStale);

              return (
                <motion.div
                  key={o.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.03, duration: 0.2 }}
                  className="rounded-xl bg-card border border-border overflow-hidden group hover:border-border/90 hover:shadow-xs transition-colors flex flex-col justify-between"
                >
                  <div>
                    <div className="relative aspect-video bg-muted flex items-center justify-center overflow-hidden">
                      {o.thumbnail_url ? (
                        <img
                          src={o.thumbnail_url}
                          alt={title}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                          loading="lazy"
                          onError={(e) => { e.currentTarget.style.display = 'none'; }}
                        />
                      ) : (
                        <Film className="w-8 h-8 text-muted-foreground/50 group-hover:scale-105 transition-transform duration-200" />
                      )}
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <Link
                          to={`/projects/${projectId}`}
                          className="w-10 h-10 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-md transform scale-90 group-hover:scale-100 transition-transform focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                          aria-label={`Mở video ${title}`}
                        >
                          <Play className="w-4 h-4 fill-current ml-0.5" />
                        </Link>
                      </div>

                      {/* Stale Badge */}
                      {isStale && (
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-amber-500/90 text-[10px] font-semibold text-white shadow-xs flex items-center gap-1">
                          <AlertTriangle className="w-3 h-3" /> Cần xuất lại
                        </span>
                      )}

                      {/* YouTube Published Ribbon / Badge */}
                      {o.youtubeUpload?.status === 'completed' && (
                        <span className="absolute top-2 right-2 px-2 py-0.5 rounded bg-red-600/90 text-[10px] font-semibold text-white shadow-xs flex items-center gap-1">
                          <Youtube className="w-3 h-3" /> YouTube
                        </span>
                      )}

                      {o.duration_sec && (
                        <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-mono font-semibold text-white tracking-wide">
                          {Math.round(o.duration_sec)}s
                        </span>
                      )}
                    </div>

                    <div className="p-4">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="px-2 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-semibold">
                          {MODE_LABELS[o.mode] || o.mode || 'Video'}
                        </span>
                      </div>
                      <h3 className="font-semibold text-foreground text-sm sm:text-base truncate group-hover:text-primary transition-colors">
                        {title}
                      </h3>
                      <p className="text-xs text-muted-foreground mt-1 font-medium">
                        <span className="font-mono">{formatDate(o.created_date)}</span>
                      </p>
                    </div>
                  </div>

                  <div className="px-4 pb-3.5 pt-2 flex items-center justify-between gap-2 border-t border-border/50">
                    <div className="flex items-center gap-3">
                      <Link
                        to={`/projects/${projectId}`}
                        className="text-xs font-semibold text-primary hover:underline flex items-center gap-1 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring rounded shrink-0"
                      >
                        <span>Chi tiết</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                      {o.url && (
                        <a
                          href={getMediaDownloadUrl(o.url, `${title || 'video'}.mp4`)}
                          download={`${title || 'video'}.mp4`}
                          onClick={(e) => {
                            if (/^https?:\/\//i.test(o.url) && !o.url.startsWith(window.location.origin)) {
                              downloadMedia(o.url, `${title || 'video'}.mp4`);
                              e.preventDefault();
                            }
                          }}
                          className="text-xs font-semibold text-muted-foreground hover:text-foreground flex items-center gap-1 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring rounded px-1 py-0.5 cursor-pointer transition-colors"
                          title="Tải video thành phẩm"
                        >
                          <Download className="w-3 h-3" />
                          <span>Tải</span>
                        </a>
                      )}
                    </div>

                    {/* YouTube State & Action */}
                    {o.youtubeUpload?.status === 'completed' && o.youtubeUpload?.youtubeVideoUrl ? (
                      <a
                        href={o.youtubeUpload.youtubeVideoUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-500 hover:text-red-600 transition-colors px-2.5 py-1 rounded-md bg-red-500/10 hover:bg-red-500/15"
                        title="Xem video trên YouTube"
                      >
                        <Youtube className="w-3.5 h-3.5 text-red-500" />
                        <span>Xem trên YouTube</span>
                        <ExternalLink className="w-3 h-3 opacity-70" />
                      </a>
                    ) : ['queued', 'uploading', 'processing'].includes(o.youtubeUpload?.status) ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-500 bg-amber-500/10 px-2 py-1 rounded-md">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
                        <span>Đang tải lên... {o.youtubeUpload.progress ? `${o.youtubeUpload.progress}%` : ''}</span>
                      </span>
                    ) : o.youtubeUpload?.status === 'failed' ? (
                      <button
                        type="button"
                        onClick={() => handleUploadYoutube(o)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 px-2 py-1 rounded-md transition-colors"
                        title={o.youtubeUpload.errorMessage || 'Tải lên YouTube thất bại — bấm để thử lại'}
                      >
                        <AlertCircle className="w-3.5 h-3.5" />
                        <span>Thử lại YouTube</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isUploading}
                        onClick={() => handleUploadYoutube(o)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-red-500 transition-colors rounded px-1.5 py-0.5 disabled:opacity-50"
                        title={youtubeStatusById[o.id] ? `Trạng thái YouTube: ${youtubeStatusById[o.id]}` : 'Tải lên YouTube (riêng tư)'}
                      >
                        {isUploading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-red-500" />
                        ) : (
                          <Youtube className="w-3.5 h-3.5 text-red-500" />
                        )}
                        <span>{isUploading ? 'Đang gửi...' : youtubeStatusById[o.id] ? `YouTube: ${youtubeStatusById[o.id]}` : 'Tải lên YouTube'}</span>
                      </button>
                    )}
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
              {/* YouTube Publish Dialog */}
        {publishTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
            <div className="bg-card border border-border rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl text-left">
              <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <Youtube className="w-5 h-5 text-red-500" />
                Xuất bản video lên YouTube
              </h3>
              {(publishTarget?.duration_sec || 0) > YOUTUBE_UNVERIFIED_MAX_DURATION_SEC && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
                  Video &gt;15 phút cần kênh YouTube đã xác minh:{' '}
                  <a className="underline" href="https://www.youtube.com/verify" target="_blank" rel="noreferrer">youtube.com/verify</a>.
                </p>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.target);
                  const title = fd.get('title');
                  const description = fd.get('description');
                  const tags = fd.get('tags')?.split(',').map((t) => t.trim()).filter(Boolean) || [];
                  const privacy = fd.get('privacy') || 'private';
                  const confirmed = fd.get('confirmed') === 'on';
                  handleExecutePublish({ title, description, tags, privacy, confirmed });
                }}
                className="space-y-4"
              >
                <div>
                  <label className="text-xs font-semibold text-foreground block mb-1">Tiêu đề video</label>
                  <input
                    type="text"
                    name="title"
                    required
                    maxLength={100}
                    defaultValue={publishTarget.project_title || publishTarget.title || 'Video AI'}
                    className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground block mb-1">Mô tả video</label>
                  <textarea
                    name="description"
                    rows={3}
                    maxLength={5000}
                    placeholder="Mô tả nội dung video..."
                    className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground block mb-1">Tags (ngăn cách bằng dấu phẩy)</label>
                  <input
                    type="text"
                    name="tags"
                    placeholder="video ai, review, lồng tiếng"
                    className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-foreground block mb-1">Quyền riêng tư</label>
                  <select
                    name="privacy"
                    defaultValue="private"
                    className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    <option value="private">Riêng tư (Private)</option>
                    <option value="unlisted">Không công khai (Unlisted)</option>
                    <option value="public">Công khai (Public)</option>
                  </select>
                </div>
                <div className="flex items-start gap-2 pt-1">
                  <input
                    type="checkbox"
                    name="confirmed"
                    id="yt-confirm"
                    required
                    className="mt-0.5 w-4 h-4 rounded text-primary focus:ring-primary"
                  />
                  <label htmlFor="yt-confirm" className="text-xs text-muted-foreground cursor-pointer">
                    Tôi xác nhận video tuân thủ chính sách bản quyền và nguyên tắc cộng đồng của YouTube.
                  </label>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setPublishTarget(null)}
                    className="px-4 py-2 rounded-lg border border-border text-xs font-medium hover:bg-muted transition"
                  >
                    Huỷ
                  </button>
                  <button
                    type="submit"
                    disabled={publishing}
                    className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition flex items-center gap-2"
                  >
                    {publishing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{publishing ? 'Đang gửi...' : 'Xuất bản ngay'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}