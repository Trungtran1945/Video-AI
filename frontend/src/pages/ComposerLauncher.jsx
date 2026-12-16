import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Clapperboard, Link2, ArrowLeft } from 'lucide-react';
import { projectsApi } from '@/api/projects';

const VOICES = [
  { id: 'vi-VN-NamMinhNeural', label: 'Giọng nam' },
  { id: 'vi-VN-HoaiMyNeural', label: 'Giọng nữ' },
];

export default function ComposerLauncher() {
  const navigate = useNavigate();
  const [url, setUrl] = useState('');
  const [voiceId, setVoiceId] = useState(VOICES[0].id);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e) => {
    e.preventDefault();
    const link = url.trim();
    if (!/threads\.(net|com)\//i.test(link)) {
      setError('Hãy dán link một bài viết Threads (threads.net hoặc threads.com).');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const timeStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      const payload = {
        mode: 'MEDIA_COMPOSER',
        title: `Video Threads (${timeStr})`,
        aspectRatio: '9:16',
        copyrightAcknowledged: true,
        params: {
          threadsUrl: link,
          template: 'threads-parkour',
          voiceProvider: 'edge_tts',
          voiceId,
          width: 1080,
          height: 1920,
          resolution: '1080p',
          fps: 30,
          outputFormat: 'mp4',
        },
      };
      const res = await projectsApi.create(payload);
      const targetId = res?.id || res?.project?.id;
      if (!targetId) throw new Error('Không nhận được ID dự án từ máy chủ');
      navigate(`/projects/${targetId}`);
    } catch (err) {
      setError(err?.response?.data?.message || err.message || 'Lỗi khi tạo dự án');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background p-4">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-lg rounded-3xl border border-border bg-card p-8 shadow-xl"
      >
        <div className="flex flex-col items-center text-center">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary mb-4">
            <Clapperboard className="w-7 h-7" />
          </div>
          <h1 className="text-lg font-bold text-foreground">AI Media Composer — Video Threads tự động</h1>
          <p className="text-sm text-muted-foreground mt-2">
            Dán link một bài viết Threads, hệ thống sẽ tự lấy bài và bình luận nổi bật,
            đọc bằng giọng AI và xuất video dọc 9:16 trên nền parkour.
          </p>
        </div>

        <label htmlFor="threads-url" className="block text-sm font-medium text-foreground mt-6 mb-2">
          Link bài viết Threads
        </label>
        <div className="relative">
          <Link2 className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            id="threads-url"
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.threads.net/t/…"
            className="w-full rounded-xl border border-input bg-background py-2.5 pl-9 pr-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>

        <label htmlFor="composer-voice" className="block text-sm font-medium text-foreground mt-4 mb-2">
          Giọng đọc
        </label>
        <select
          id="composer-voice"
          value={voiceId}
          onChange={(e) => setVoiceId(e.target.value)}
          className="w-full rounded-xl border border-input bg-background py-2.5 px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40"
        >
          {VOICES.map((v) => (
            <option key={v.id} value={v.id}>{v.label}</option>
          ))}
        </select>

        {error && (
          <p role="alert" className="text-sm text-destructive mt-4">{error}</p>
        )}

        <div className="flex items-center gap-3 mt-6">
          <button
            type="button"
            onClick={() => navigate('/projects')}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-border bg-background hover:bg-muted text-foreground text-sm font-semibold transition"
          >
            <ArrowLeft className="w-4 h-4" /> Về danh sách
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary hover:bg-primary/90 disabled:opacity-60 text-white text-sm font-semibold transition"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : null}
            {submitting ? 'Đang tạo…' : 'Tạo video tự động'}
          </button>
        </div>
      </form>
    </div>
  );
}
