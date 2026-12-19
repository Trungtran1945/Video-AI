import OptionCard from './OptionCard';
import VoicePreviewButton from '@/components/VoicePreviewButton';
import { VOICE_PROVIDER_LABELS } from '@/lib/constants';

// VieNeu-TTS v3 Turbo: 25 giọng preset (10 giọng editors' picks trước), mặc định "Hải Đăng".
const VIENEU_VOICE_NAMES = [
  'Hải Đăng', 'Adam bựa', 'Trúc Ly', 'Thiện Minh', 'Mai Anh', 'Thùy Dung', 'Thiền Tâm Đức',
  'Ngọc Huyền', 'Quang Sơn', 'Ngọc Trân',
  'Minh Đức', 'Phạm Tuyên', 'Xuân Vĩnh', 'Thanh Bình', 'Ngọc Linh', 'Đoan Trang', 'Quỳnh Anh', 'Quốc Tuấn',
  'Adam', 'Thái Sơn', 'Thục Đoan', 'Minh Triết', 'Mỹ Duyên', 'Đức Trí', 'Kim Thanh',
];

export const SAMPLE_VOICES = {
  vieneu: VIENEU_VOICE_NAMES.map((name) => ({
    id: name,
    label: name === 'Hải Đăng' ? 'Hải Đăng (mặc định)' : name,
  })),
  voicestudio: [
    { id: 'default', label: 'Default (Chuẩn)' },
    { id: 'alloy', label: 'Alloy (Cân bằng)' },
    { id: 'echo', label: 'Echo (Ấm áp)' },
    { id: 'fable', label: 'Fable (Diễn cảm)' },
    { id: 'onyx', label: 'Onyx (Trầm ấm)' },
    { id: 'nova', label: 'Nova (Trẻ trung)' },
    { id: 'shimmer', label: 'Shimmer (Rõ ràng)' },
  ],
  edge_tts: [
    { id: 'vi-VN-HoaiMyNeural', label: 'Hoài My (Nữ)' },
    { id: 'vi-VN-NamMinhNeural', label: 'Nam Minh (Nam)' },
  ],
  google_cloud_tts: [
    { id: 'vi-VN-Wavenet-A', label: 'Wavenet A (Nữ)' },
    { id: 'vi-VN-Wavenet-B', label: 'Wavenet B (Nam)' },
    { id: 'vi-VN-Wavenet-C', label: 'Wavenet C (Nữ)' },
    { id: 'vi-VN-Wavenet-D', label: 'Wavenet D (Nam)' },
  ],
};

export default function VoiceStep({ form, update, optional }) {
  const currentSamples = SAMPLE_VOICES[form.voiceProvider] || [];

  return (
    <div className="space-y-4">
      <div>
        <label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">
          {optional ? 'Giọng đọc (tuỳ chọn)' : 'Nhà cung cấp giọng đọc AI'}
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {Object.entries(VOICE_PROVIDER_LABELS).map(([code, label]) => (
            <OptionCard
              key={code}
              selected={form.voiceProvider === code}
              onClick={() => update('voiceProvider', code)}
              title={label}
            />
          ))}
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between mb-2">
          <label className="text-xs sm:text-sm font-semibold text-foreground">Tên giọng / Voice ID (tuỳ chọn)</label>
          {form.voiceProvider === 'voicestudio' && (
            <span className="text-[11px] text-muted-foreground font-mono">VoiceStudio: http://localhost:3900</span>
          )}
          {form.voiceProvider === 'vieneu' && (
            <span className="text-[11px] text-muted-foreground font-mono">VieNeu-TTS: http://localhost:8000</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <input
            value={form.voiceName}
            onChange={(e) => update('voiceName', e.target.value)}
            placeholder={form.voiceProvider === 'voicestudio' ? 'VD: default, alloy, echo, onyx...' : form.voiceProvider === 'vieneu' ? 'VD: Hải Đăng, Mai Anh, Trúc Ly...' : 'VD: vi-VN-Wavenet-A...'}
            className="flex-1 px-3.5 py-2 rounded-lg bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
          />
          <VoicePreviewButton provider={form.voiceProvider} voiceId={form.voiceName} />
        </div>

        {currentSamples.length > 0 && (
          <div className="mt-2.5">
            <span className="text-xs text-muted-foreground block mb-1.5">Giọng mẫu khả dụng:</span>
            <div className="flex flex-wrap gap-1.5">
              {currentSamples.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => update('voiceName', v.id)}
                  className={`px-2.5 py-1 text-xs rounded-md border transition-all ${
                    form.voiceName === v.id
                      ? 'bg-primary text-primary-foreground border-primary font-medium shadow-xs'
                      : 'bg-muted/40 hover:bg-muted text-muted-foreground hover:text-foreground border-border'
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
