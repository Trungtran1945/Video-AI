import React, { useState, useRef, useCallback } from 'react';
import { useTimelineStore } from './timelineStore';
import { formatTimeCode } from './timelineUtils';

export default function Playhead({ height, onSeek, currentTime: propCurrentTime, fps = 30 }) {
  const { currentTime: storeCurrentTime, zoomLevel, setCurrentTime, snappingGuide } = useTimelineStore();
  const [isDragging, setIsDragging] = useState(false);
  const [isHovering, setIsHovering] = useState(false);
  const handleRef = useRef(null);

  const currentTime = propCurrentTime !== undefined ? propCurrentTime : storeCurrentTime;
  const leftPx = Math.max(0, (currentTime || 0) * zoomLevel);

  const handlePointerDown = useCallback(
    (e) => {
      e.stopPropagation();
      setIsDragging(true);

      const handleElem = e.currentTarget;
      handleElem.setPointerCapture(e.pointerId);

      const parentScrollContainer = handleElem.closest('.timeline-scroll-container');

      const updatePlayhead = (clientX) => {
        if (!parentScrollContainer) return;
        const currentScrollLeft = parentScrollContainer.scrollLeft;
        const rect = parentScrollContainer.getBoundingClientRect();
        const offsetX = clientX - rect.left + currentScrollLeft;
        const newSec = Math.max(0, offsetX / zoomLevel);
        setCurrentTime(newSec);
        onSeek?.(newSec);
      };

      const onPointerMove = (moveEvt) => {
        updatePlayhead(moveEvt.clientX);
      };

      const onPointerUp = (upEvt) => {
        setIsDragging(false);
        try {
          handleElem.releasePointerCapture(upEvt.pointerId);
        } catch {
          // ignore if already released
        }
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    },
    [zoomLevel, setCurrentTime, onSeek]
  );

  return (
    <>
      {/* Magnetic Snapping Vertical Guide Line */}
      {snappingGuide !== null && (
        <div
          style={{
            left: `${snappingGuide * zoomLevel}px`,
            height: `${height}px`,
          }}
          className="absolute top-0 w-[1px] bg-blue-600 dark:bg-white z-40 pointer-events-none shadow-[0_0_8px_rgba(37,99,235,0.4)] dark:shadow-[0_0_8px_#ffffff]"
        >
          <div className="absolute top-1 left-1 bg-blue-600 dark:bg-white text-white dark:text-zinc-950 font-mono text-[9px] px-1 py-0.2 rounded font-bold shadow-md">
            SNAP
          </div>
        </div>
      )}

      {/* Red Playhead Line & Draggable Handle */}
      <div
        style={{
          transform: `translate3d(${leftPx}px, 0, 0)`,
          height: `${height}px`,
          willChange: 'transform',
        }}
        className="absolute top-0 left-0 z-40 pointer-events-none group"
      >
        {/* Playhead Vertical Red Line */}
        <div className="w-[2px] h-full bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.8)] -translate-x-1/2" />

        {/* Playhead Top Draggable Handle */}
        <div
          ref={handleRef}
          onPointerDown={handlePointerDown}
          onPointerEnter={() => setIsHovering(true)}
          onPointerLeave={() => setIsHovering(false)}
          className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-0.5 cursor-ew-resize pointer-events-auto flex flex-col items-center select-none"
        >
          {/* Tooltip: Small black badge displaying MM:SS:FF while dragging or hovering */}
          <div
            className={`absolute -top-7 left-1/2 -translate-x-1/2 bg-black/95 text-white border border-red-500/40 text-[11px] font-mono px-2 py-0.5 rounded shadow-xl whitespace-nowrap transition-all duration-150 pointer-events-none flex items-center gap-1.5 ${
              isDragging || isHovering
                ? 'opacity-100 scale-100'
                : 'opacity-0 scale-90 pointer-events-none'
            }`}
          >
            <div className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
            <span>{formatTimeCode(currentTime, fps)}</span>
          </div>

          {/* CapCut Style Inverted Pentagon / Marker Handle — R2: hit-area
              24×32px trên mobile, visual giữ nguyên */}
          <div className="w-6 h-8 sm:w-auto sm:h-auto bg-transparent flex flex-col items-center justify-start">
            <div className="w-3.5 h-4 bg-red-500 hover:bg-red-400 active:bg-red-600 rounded-t-sm shadow-md flex items-center justify-center transition-colors">
              <div className="w-1 h-2 bg-white/70 rounded-full" />
            </div>
            {/* Pointed bottom arrow */}
            <div className="w-0 h-0 border-x-[7px] border-x-transparent border-t-[6px] border-t-red-500" />
          </div>
        </div>
      </div>
    </>
  );
}
