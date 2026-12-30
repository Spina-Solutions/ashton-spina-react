import { useRef } from "react";
import type { PointerEvent } from "react";
import type { Marker } from "../../types/recordings.js";
import { MARKER_LABELS, clock } from "../../utils/recordings.js";

type Props = { current: number; total: number; markers: Marker[]; onSeek: (ms: number) => void };

/** The playback position, with a tick for every signal and page change. */
export function Timeline({ current, total, markers, onSeek }: Props) {
  const scrubbing = useRef(false);
  const progress = total ? Math.min(100, (current / total) * 100) : 0;

  const seekTo = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(((event.clientX - box.left) / box.width) * total);
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Playback position"
      aria-valuemin={0}
      aria-valuemax={Math.round(total / 1000)}
      aria-valuenow={Math.round(current / 1000)}
      aria-valuetext={`${clock(current)} of ${clock(total)}`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        scrubbing.current = true;
        seekTo(event);
      }}
      onPointerMove={(event) => {
        if (scrubbing.current) seekTo(event);
      }}
      onPointerUp={() => {
        scrubbing.current = false;
      }}
      onPointerCancel={() => {
        scrubbing.current = false;
      }}
      className="relative h-6 cursor-pointer touch-none rounded-full bg-black/5 dark:bg-white/10"
    >
      <div className="absolute inset-y-0 left-0 rounded-full bg-coral/30" style={{ width: `${progress}%` }} />
      {markers.map((marker, i) => (
        <span
          key={i}
          title={`${MARKER_LABELS[marker.kind]} at ${clock(marker.offset)}: ${marker.label}`}
          className={`absolute top-1 h-4 w-1 rounded-sm ${marker.kind === "page" ? "bg-ink/40 dark:bg-paper/50" : "bg-coral"}`}
          style={{ left: total ? `${Math.min(99, (marker.offset / total) * 100)}%` : 0 }}
        />
      ))}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0.5 -ml-2.5 h-5 w-5 rounded-full border-2 border-paper bg-coral dark:border-tile-dark"
        style={{ left: `${progress}%` }}
      />
    </div>
  );
}
