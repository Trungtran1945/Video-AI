import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  ZoomIn,
  ZoomOut,
  Magnet,
  Scissors,
  SkipBack,
  SkipForward,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useTimelineStore } from './timelineStore';
import { formatTimeCode } from './timelineUtils';
import TrackSidebar from './TrackSidebar';
import TimeRuler from './TimeRuler';
import TimelineClip from './TimelineClip';
import Playhead from './Playhead';

export default function VideoTimeline({
  currentTime: propCurrentTime,
  duration: propDuration = 0,
  fps: propFps,
  isPlaying: propIsPlaying,
  playbackSpeed: propPlaybackSpeed,
  volume: propVolume,
  muted: propMuted,
  onSeek,
  onPlayPause,
  onSpeedChange,
  onVolumeChange,
  onMuteToggle,
  onSegmentClick,
  activeSegmentId = null,
  onClipsChange,
  transcript = null,
  project = null,
  outputUrl = null,
  className = '',
  minimized: propMinimized,
  onToggleMinimize: propOnToggleMinimize,
  // F2 Option B (view-only): timeline drag/trim chỉ xem thử, không persist.
  // Sửa timing thật ở TranscriptEditor → Lưu (PUT /projects/:id/transcript).
  readOnly = false,
  customTracks = null,
  customClips = null,
}) {
  const {
    currentTime: storeCurrentTime,
    setCurrentTime: setStoreCurrentTime,
    zoomLevel,
    setZoomLevel,
    tracks,
    setTracks,
    clips,
    setClips,
    selectedClipId,
    setSelectedClipId,
    isPlaying: storeIsPlaying,
    togglePlayPause: toggleStorePlayPause,
    setIsPlaying: setStoreIsPlaying,
    snappingEnabled,
    toggleSnapping,
    splitClip,
  } = useTimelineStore();

  const scrollContainerRef = useRef(null);

  // Timeline vertical resize
  const [timelineHeight, setTimelineHeight] = useState(() => {
    try {
      const saved = localStorage.getItem('timeline-height');
      return saved ? Math.max(120, Math.min(400, Number(saved))) : 180;
    } catch { return 180; }
  });
  const [isResizing, setIsResizing] = useState(false);
  const resizeStartRef = useRef({ y: 0, height: 0 });

  // Minimized state (persisted in localStorage)
  const [internalMinimized, setInternalMinimized] = useState(() => {
    try {
      return localStorage.getItem('timeline-minimized') === 'true';
    } catch {
      return false;
    }
  });

  const isMinimized = propMinimized !== undefined ? propMinimized : internalMinimized;

  const toggleMinimize = useCallback(() => {
    if (propOnToggleMinimize) {
      propOnToggleMinimize(!isMinimized);
    } else {
      setInternalMinimized((prev) => {
        const next = !prev;
        try {
          localStorage.setItem('timeline-minimized', String(next));
        } catch {}
        return next;
      });
    }
  }, [propOnToggleMinimize, isMinimized]);

  const handleResizePointerDown = useCallback((e) => {
    e.preventDefault();
    setIsResizing(true);
    resizeStartRef.current = { y: e.clientY, height: timelineHeight };

    const onMove = (moveEvt) => {
      const delta = moveEvt.clientY - resizeStartRef.current.y;
      const newHeight = Math.max(120, Math.min(400, resizeStartRef.current.height + delta));
      setTimelineHeight(newHeight);
    };

    const onUp = () => {
      setIsResizing(false);
      try { localStorage.setItem('timeline-height', String(timelineHeight)); } catch {}
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [timelineHeight]);

  const isControlledPlayback = propIsPlaying !== undefined;

  // Use propCurrentTime directly as the single source of truth when controlled,
  // falling back to Zustand storeCurrentTime when uncontrolled.
  const activeCurrentTime = propCurrentTime !== undefined ? propCurrentTime : (storeCurrentTime ?? 0);
  const activeIsPlaying = isControlledPlayback ? propIsPlaying : storeIsPlaying;
  const fps = Math.max(1, Math.round(Number(propFps ?? project?.params?.fps ?? project?.fps ?? 30)));

  // Calculate total timeline duration (placed before internal ticker to avoid TDZ)
  const totalDuration = useMemo(() => {
    let maxTime = propDuration > 0 ? propDuration : 35;
    (clips || []).forEach((c) => {
      const end = (c.start || 0) + (c.duration || 0);
      if (end + 10 > maxTime) {
        maxTime = end + 10;
      }
    });
    return Math.max(maxTime, activeCurrentTime + 5, 20);
  }, [clips, activeCurrentTime, propDuration]);

  // Internal playback ticker when uncontrolled (no propIsPlaying / no parent RAF loop)
  useEffect(() => {
    if (isControlledPlayback || !activeIsPlaying) return;
    let lastTime = performance.now();
    let rafId;
    const tick = (now) => {
      const deltaSec = (now - lastTime) / 1000;
      lastTime = now;
      const speed = Number(propPlaybackSpeed ?? 1);
      const current = useTimelineStore.getState().currentTime;
      const maxDuration = propDuration > 0 ? propDuration : totalDuration;
      const next = current + deltaSec * speed;
      if (next >= maxDuration) {
        setStoreIsPlaying(false);
        setStoreCurrentTime(maxDuration);
        return;
      }
      setStoreCurrentTime(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isControlledPlayback, activeIsPlaying, propDuration, totalDuration, propPlaybackSpeed, setStoreIsPlaying, setStoreCurrentTime]);

  // Sync custom tracks for MEDIA_COMPOSER (only when IDs or count change)
  useEffect(() => {
    if (customTracks && Array.isArray(customTracks) && customTracks.length > 0) {
      const currentTrackIds = (tracks || []).map((t) => t.id).join(',');
      const newTrackIds = customTracks.map((t) => t.id).join(',');
      if (currentTrackIds !== newTrackIds) {
        setTracks(customTracks);
      }
    }
  }, [customTracks, tracks, setTracks]);

  // Sync transcript and video duration into clips (for TRANSLATE_DUB / SUMMARY)
  useEffect(() => {
    if (project?.mode === 'MEDIA_COMPOSER' || customTracks !== null || customClips !== null) return;
    if (transcript === null && !outputUrl && propDuration === 0) return;

    const newClips = [];

    // Video reference layer
    if (propDuration > 0) {
      newClips.push({
        id: 'clip-video-main',
        trackId: 'track-video-1',
        start: 0,
        duration: Number(propDuration.toFixed(2)),
        type: 'video',
        content: project?.title || 'Video Output',
        color: '#27272a',
      });
    }

      // Original language layer (read-only timing from transcript)
      if (Array.isArray(transcript) && transcript.length > 0) {
        transcript.forEach((seg, idx) => {
          const startSec = Number(seg.startSec ?? seg.start_sec) || 0;
          const endSec = Number(seg.endSec ?? seg.end_sec) || startSec + 1;
          const dur = Math.max(0.1, Number((endSec - startSec).toFixed(2)));
          const rawStatus = seg.status || (seg.cached ? 'cached' : seg.repaired ? 'repaired' : (seg.warning || seg.hasWarning) ? 'warning' : seg.processing ? 'processing' : 'idle');

          newClips.push({
            id: `orig-${seg.id || idx}`,
            segmentId: seg.id,
            trackId: 'track-original-1',
            start: startSec,
            duration: dur,
            type: 'original',
            content: seg.text || '',
            color: '#78350f',
            speaker: seg.speaker,
            status: rawStatus,
            cached: Boolean(seg.cached || rawStatus === 'cached'),
            repaired: Boolean(seg.repaired || rawStatus === 'repaired'),
            warning: Boolean(seg.warning || seg.hasWarning || rawStatus === 'warning'),
            processing: Boolean(seg.processing || rawStatus === 'processing'),
          });
        });

        // Translated language layer (independent, user-editable timing)
        transcript.forEach((seg, idx) => {
          const startSec = Number(seg.startSec ?? seg.start_sec) || 0;
          const endSec = Number(seg.endSec ?? seg.end_sec) || startSec + 1;
          const dur = Math.max(0.1, Number((endSec - startSec).toFixed(2)));
          const rawStatus = seg.status || (seg.cached ? 'cached' : seg.repaired ? 'repaired' : (seg.warning || seg.hasWarning) ? 'warning' : seg.processing ? 'processing' : 'idle');

          newClips.push({
            id: `trans-${seg.id || idx}`,
            segmentId: seg.id,
            trackId: 'track-translated-1',
            start: startSec,
            duration: dur,
            type: 'translated',
            content: seg.translation || seg.text || '',
            color: '#064e3b',
            speaker: seg.speaker,
            status: rawStatus,
            cached: Boolean(seg.cached || rawStatus === 'cached'),
            repaired: Boolean(seg.repaired || rawStatus === 'repaired'),
            warning: Boolean(seg.warning || seg.hasWarning || rawStatus === 'warning'),
            processing: Boolean(seg.processing || rawStatus === 'processing'),
          });
        });
      }

    setClips(newClips);
  }, [transcript, propDuration, outputUrl, project?.title, setClips]);

  // Notify parent on clips update
  useEffect(() => {
    onClipsChange?.(clips);
  }, [clips, onClipsChange]);

  const handleSeek = (newTime) => {
    const clamped = Math.max(0, Number(newTime.toFixed(3)));
    setStoreCurrentTime(clamped);
    onSeek?.(clamped);
  };

  const handleTogglePlay = () => {
    if (onPlayPause) {
      onPlayPause();
    } else {
      toggleStorePlayPause();
    }
  };

  const totalContentWidth = Math.max(1200, Math.ceil(totalDuration * zoomLevel));
  const tracksHeight = tracks.length * 56;
  const totalRulerAndTracksHeight = tracksHeight + 36;

  const handleSplit = useCallback(() => {
    if (readOnly) return;
    const currentClips = clips || [];
    let target = currentClips.find((c) => c.id === selectedClipId);
    if (!target) {
      // Find clip under playhead
      target = currentClips.find((c) => {
        const start = Number(c.start ?? c.start_at_sec ?? 0);
        const inSec = Number(c.in_sec ?? 0);
        const dur = Number(c.duration ?? (c.out_sec != null ? c.out_sec - inSec : 4));
        return activeCurrentTime > start + 0.15 && activeCurrentTime < start + dur - 0.15;
      });
    }
    if (target) {
      const start = Number(target.start ?? target.start_at_sec ?? 0);
      const inSec = Number(target.in_sec ?? 0);
      const dur = Number(target.duration ?? (target.out_sec != null ? target.out_sec - inSec : 4));
      const splitTime =
        activeCurrentTime > start + 0.15 && activeCurrentTime < start + dur - 0.15
          ? activeCurrentTime
          : start + dur / 2;
      splitClip(target.id, splitTime);
    }
  }, [readOnly, clips, selectedClipId, activeCurrentTime, splitClip]);

  // Global Keyboard Shortcuts (Space: Play/Pause, Arrow: scrub, S: Split)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleSeek(Math.max(0, activeCurrentTime - (e.shiftKey ? 1 : 0.1)));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleSeek(activeCurrentTime + (e.shiftKey ? 1 : 0.1));
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        handleSplit();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeCurrentTime, handleSeek, handleTogglePlay, handleSplit]);

  // Auto-scroll timeline to keep playhead visible during playback
  useEffect(() => {
    if (!activeIsPlaying || !scrollContainerRef.current) return;
    const container = scrollContainerRef.current;
    const playheadPx = activeCurrentTime * zoomLevel;
    const scrollLeft = container.scrollLeft;
    const clientWidth = container.clientWidth;

    // Follow playhead if it approaches the right edge (within 80px) or scrolls behind
    if (playheadPx > scrollLeft + clientWidth - 80) {
      container.scrollLeft = playheadPx - 80;
    } else if (playheadPx < scrollLeft) {
      container.scrollLeft = Math.max(0, playheadPx - 40);
    }
  }, [activeCurrentTime, activeIsPlaying, zoomLevel]);

  const handleTimelineBackgroundClick = (e) => {
    if (e.target.classList.contains('track-row') || e.target.classList.contains('tracks-canvas')) {
      setSelectedClipId(null);
    }
  };

  return (
    <div
      className={`flex flex-col bg-card text-foreground rounded-xl border border-border shadow-2xl overflow-hidden select-none font-sans ${className}`}
    >
      {/* Timeline Header & Controls — R2: wrap + scroll ngang trên mobile */}
      <div
        className={`px-4 bg-muted/40 dark:bg-card flex items-center justify-between flex-wrap gap-y-2 z-30 transition-all ${
          isMinimized ? 'h-10' : 'min-h-12 py-1 border-b border-border'
        }`}
      >
        {/* Left: Timecode + Play Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2 max-w-full">
          <div className="flex items-center gap-1.5 bg-background border border-border px-2.5 py-1 rounded-lg shadow-inner">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
            <span className="font-mono text-xs font-semibold tracking-wider text-foreground">
              {formatTimeCode(activeCurrentTime, fps)}
            </span>
            <span className="text-muted-foreground text-[10px]">/</span>
            <span className="font-mono text-xs text-muted-foreground">
              {formatTimeCode(propDuration > 0 ? propDuration : totalDuration, fps)}
            </span>
          </div>

          <button
            type="button"
            onClick={() => handleSeek(0)}
            title="Jump to Start"
            aria-label="Về đầu video"
            className="p-2.5 sm:p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg bg-background hover:bg-muted text-muted-foreground hover:text-foreground border border-border/60 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <RotateCcw size={13} />
          </button>

          <button
            type="button"
            onClick={() => handleSeek(Math.max(0, activeCurrentTime - 5))}
            title="Seek Backward 5s"
            aria-label="Lùi lại 5 giây"
            className="p-2.5 sm:p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg bg-background hover:bg-muted text-muted-foreground hover:text-foreground border border-border/60 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <SkipBack size={13} />
          </button>

          <button
            type="button"
            onClick={handleTogglePlay}
            title={activeIsPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={activeIsPlaying ? 'Tạm dừng video' : 'Phát video'}
            className={`px-3 py-2 sm:py-1 min-h-[36px] rounded-lg flex items-center gap-1 font-semibold text-xs transition-all shadow-xs active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              activeIsPlaying
                ? 'bg-amber-500 hover:bg-amber-400 text-black'
                : 'bg-primary hover:bg-primary/90 text-primary-foreground'
            }`}
          >
            {activeIsPlaying ? <Pause size={12} /> : <Play size={12} className="fill-current" />}
            <span>{activeIsPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleSeek(Math.min(activeCurrentTime + 5, propDuration || totalDuration))}
            title="Seek Forward 5s"
            aria-label="Tiến tới 5 giây"
            className="p-2.5 sm:p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg bg-background hover:bg-muted text-muted-foreground hover:text-foreground border border-border/60 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <SkipForward size={13} />
          </button>
        </div>

        {/* Center: Playback controls + Snapping Toggle (only shown when expanded) */}
        {!isMinimized && (
          <div className="flex items-center gap-1 overflow-x-auto sm:overflow-visible max-w-full">
            {typeof onSpeedChange === 'function' && (
              <select
                value={String(propPlaybackSpeed ?? 1)}
                onChange={(e) => onSpeedChange(Number(e.target.value))}
                title="Tốc độ phát"
                aria-label="Tốc độ phát video"
                className="px-1.5 py-2 sm:py-1 min-h-[36px] rounded-lg bg-background border border-border/60 text-xs font-mono text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {[0.5, 1, 1.5, 2].map((s) => (
                  <option key={s} value={s}>{s}x</option>
                ))}
              </select>
            )}
            {typeof onVolumeChange === 'function' && (
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={Number(propVolume ?? 1)}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                title={propMuted ? 'Đang tắt tiếng' : 'Âm lượng'}
                aria-label="Âm lượng video"
                className="w-24 sm:w-16 h-2.5 sm:h-1.5 bg-muted rounded-lg appearance-none cursor-pointer accent-primary"
              />
            )}
            {typeof onMuteToggle === 'function' && (
              <button
                type="button"
                onClick={onMuteToggle}
                title={propMuted ? 'Bật tiếng' : 'Tắt tiếng'}
                aria-label={propMuted ? 'Bật tiếng video' : 'Tắt tiếng video'}
                className="px-1.5 py-2 sm:py-1 min-h-[36px] rounded-lg bg-background border border-border/60 text-xs text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {propMuted ? 'Tắt tiếng' : 'Tiếng'}
              </button>
            )}
            <button
              type="button"
              onClick={handleSplit}
              title="Tách clip tại vị trí con trỏ (S)"
              aria-label="Tách clip tại vị trí con trỏ"
              className="flex items-center gap-1.5 px-2.5 py-2 sm:py-1 min-h-[36px] rounded-lg text-xs font-semibold border transition-colors bg-background hover:bg-muted border-border/60 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer"
            >
              <Scissors size={12} />
              <span className="hidden sm:inline">Tách clip (S)</span>
            </button>
            <button
              type="button"
              onClick={toggleSnapping}
              title="Toggle snapping to time anchors"
              aria-label="Bật tắt tính năng hít dính mốc thời gian"
              className={`flex items-center gap-1.5 px-2.5 py-2 sm:py-1 min-h-[36px] rounded-lg text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                snappingEnabled
                  ? 'bg-primary/10 border-primary/40 text-primary shadow-xs'
                  : 'bg-background hover:bg-muted border-border/60 text-muted-foreground hover:text-foreground'
              }`}
            >
              <Magnet size={12} className={snappingEnabled ? 'text-primary' : ''} />
              <span className="hidden sm:inline">Snapping: {snappingEnabled ? 'ON' : 'OFF'}</span>
            </button>
          </div>
        )}

        {/* Right: Zoom + Minimize Button (expanded) OR Expand Button (minimized) */}
        <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto sm:overflow-visible max-w-full">
          {!isMinimized ? (
            <>
              <button
                type="button"
                onClick={() => setZoomLevel(zoomLevel - 10)}
                title="Zoom Out"
                aria-label="Thu nhỏ timeline"
                className="text-muted-foreground hover:text-foreground transition-colors p-2 sm:p-1 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ZoomOut size={14} />
              </button>

              <input
                type="range"
                min={20}
                max={150}
                value={zoomLevel}
                onChange={(e) => setZoomLevel(Number(e.target.value))}
                aria-label="Mức độ thu phóng timeline"
                className="w-28 sm:w-20 h-2.5 sm:h-1.5 bg-muted dark:bg-zinc-700 rounded-lg appearance-none cursor-pointer accent-primary"
                title={`Zoom: ${zoomLevel}px/sec`}
              />

              <button
                type="button"
                onClick={() => setZoomLevel(zoomLevel + 10)}
                title="Zoom In"
                aria-label="Phóng to timeline"
                className="text-muted-foreground hover:text-foreground transition-colors p-2 sm:p-1 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ZoomIn size={14} />
              </button>

              <span className="font-mono text-[10px] text-muted-foreground w-10 text-right">
                {Math.round((zoomLevel / 50) * 100)}%
              </span>

              <div className="h-4 w-px bg-border mx-1" />

              <button
                type="button"
                onClick={toggleMinimize}
                title="Thu gọn Timeline (ẩn track dựng)"
                aria-label="Thu gọn timeline"
                className="p-2 sm:p-1.5 min-h-[36px] rounded-lg bg-background hover:bg-muted text-muted-foreground hover:text-foreground border border-border/60 transition-colors flex items-center gap-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ChevronDown size={14} />
                <span className="text-[11px] font-medium hidden sm:inline">Thu gọn</span>
              </button>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground hidden sm:inline">Bản dựng đang thu gọn</span>
              <button
                type="button"
                onClick={toggleMinimize}
                title="Mở rộng Timeline"
                aria-label="Mở rộng timeline"
                className="px-2.5 py-1 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary border border-primary/30 transition-colors flex items-center gap-1.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ChevronUp size={14} />
                <span>Mở rộng Timeline</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {!isMinimized && (
        <>
          {/* Main Timeline Body */}
          <div
            className="flex flex-1 overflow-hidden relative bg-muted/20 dark:bg-[#0c0c0e]"
            style={{ height: `${timelineHeight}px` }}
          >
            <TrackSidebar />

            <div
              ref={scrollContainerRef}
              className="timeline-scroll-container flex-1 overflow-x-auto overflow-y-hidden relative bg-background dark:bg-[#0f0f12] cursor-default"
              style={{ height: `${totalRulerAndTracksHeight}px` }}
              onClick={handleTimelineBackgroundClick}
            >
              <div
                className="tracks-canvas relative"
                style={{
                  width: `${totalContentWidth}px`,
                  height: `${totalRulerAndTracksHeight}px`,
                }}
              >
                <TimeRuler totalDuration={totalDuration} onSeek={handleSeek} fps={fps} />
                <Playhead height={totalRulerAndTracksHeight} onSeek={handleSeek} currentTime={activeCurrentTime} fps={fps} />

                <div className="relative flex flex-col">
                  {tracks.map((track) => {
                    const trackClips = clips.filter((c) => c.trackId === track.id);

                    return (
                      <div
                        key={track.id}
                        className="track-row relative h-14 border-b border-border/50 bg-card/60 hover:bg-muted/30 dark:bg-[#121216]/50 dark:hover:bg-[#14141a]/60 transition-colors"
                        onClick={handleTimelineBackgroundClick}
                      >
                        <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(0,0,0,0.03)_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,rgba(255,255,255,0.03)_1px,transparent_1px)] bg-[size:50px_100%] pointer-events-none" />

                        {trackClips.map((clip) => (
                          <TimelineClip
                            key={clip.id}
                            clip={clip}
                            isTrackLocked={track.isLocked || readOnly}
                            onSegmentClick={onSegmentClick}
                            isActive={clip.segmentId === activeSegmentId || clip.id === activeSegmentId}
                          />
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Vertical Resize Handle */}
          <div
            onPointerDown={handleResizePointerDown}
            className={`h-1.5 cursor-ns-resize flex items-center justify-center group/resizet transition-colors border-t border-border/40 ${
              isResizing ? 'bg-primary/30' : 'bg-transparent hover:bg-primary/10'
            }`}
            title="Drag to resize timeline"
          >
            <div className={`w-8 h-0.5 rounded-full transition-colors ${
              isResizing ? 'bg-primary' : 'bg-muted-foreground/40 group-hover/resizet:bg-muted-foreground'
            }`} />
          </div>

          {/* Footer — R2: ẩn gợi ý phím desktop trên mobile */}
          <div className="h-7 px-4 bg-muted/40 dark:bg-card/90 border-t border-border hidden sm:flex items-center justify-between text-[10px] text-muted-foreground">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <kbd className="px-1 py-0.2 bg-background border border-border rounded text-[9px] font-mono text-foreground">
                  Space
                </kbd>
                <span>Play/Pause</span>
              </span>

              <span className="flex items-center gap-1">
                <kbd className="px-1 py-0.2 bg-background border border-border rounded text-[9px] font-mono text-foreground">
                  ←/→
                </kbd>
                <span>Scrub</span>
              </span>

              <span className="flex items-center gap-1">
                <kbd className="px-1 py-0.2 bg-background border border-border rounded text-[9px] font-mono text-foreground">
                  S
                </kbd>
                <span>Tách clip</span>
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span>{readOnly ? 'Xem thử — sửa timing ở TranscriptEditor → Lưu' : 'Subtitle Sync'}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
