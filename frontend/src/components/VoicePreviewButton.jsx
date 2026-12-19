import { useEffect, useRef, useState } from 'react';
import { Loader2, Play, Square } from 'lucide-react';
import { providersApi } from '@/api/extra';
import { resolveStorageUrl } from '@/lib/apiBase';
import { friendlyJobError } from '@/lib/providerErrorMessage';
import { useToast } from '@/components/ui/use-toast';

/**
 * Nút "Nghe thử" cho một giọng TTS: gọi POST /providers/tts/preview rồi phát
 * audio trả về. Bấm lần nữa để dừng. Lỗi (sidecar chưa chạy, thiếu key...)
 * hiện toast thân thiện qua friendlyJobError. Đổi provider/giọng giữa lúc
 * đang phát sẽ tự dừng để không nghe nhầm giọng cũ.
 */
export default function VoicePreviewButton({
  provider,
  voiceId,
  voiceName,
  text,
  label = 'Nghe thử',
  className = '',
}) {
  const { toast } = useToast();
  const audioRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);

  const selectedVoice = String(voiceId || voiceName || '').trim();

  const stop = () => {
    const audio = audioRef.current;
    if (audio) {
      try { audio.pause(); audio.currentTime = 0; } catch (_) { /* ignore */ }
    }
    setPlaying(false);
  };

  // Đổi giọng/provider hoặc unmount → dừng phát.
  useEffect(() => { stop(); }, [provider, selectedVoice]);
  useEffect(() => () => {
    const audio = audioRef.current;
    if (audio) { try { audio.pause(); } catch (_) { /* ignore */ } }
  }, []);

  const handleToggle = async () => {
    if (loading) return;
    if (playing) { stop(); return; }
    if (!audioRef.current) audioRef.current = new Audio();
    const audio = audioRef.current;
    audio.onended = () => setPlaying(false);
    setLoading(true);
    try {
      const res = await providersApi.previewTts({
        voiceProvider: provider,
        voiceId: selectedVoice || undefined,
        voiceName: selectedVoice || undefined,
        text: text || undefined,
      });
      audio.src = resolveStorageUrl(res?.audioUrl);
      await audio.play();
      setPlaying(true);
    } catch (err) {
      const rawMessage = err?.response?.data?.message || err?.message || '';
      toast({
        variant: 'destructive',
        title: 'Không nghe thử được giọng này',
        description: friendlyJobError(rawMessage) || rawMessage || 'Không thể tạo bản nghe thử. Hãy thử lại sau.',
      });
      setPlaying(false);
    } finally {
      setLoading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      disabled={loading || !provider}
      aria-label={selectedVoice ? `Nghe thử giọng ${selectedVoice}` : 'Nghe thử giọng mặc định'}
      aria-pressed={playing}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-input bg-muted/40 px-2.5 py-1.5 text-xs font-medium text-foreground transition-all hover:bg-muted focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      ) : playing ? (
        <Square className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Play className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span>{loading ? 'Đang tạo...' : playing ? 'Dừng' : label}</span>
    </button>
  );
}
