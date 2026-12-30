import type { Marker } from "../../types/recordings.js";
import { MARKER_LABELS, clock } from "../../utils/recordings.js";

/** Playback starts this long before a moment, so what led to it is seen. */
const LEAD_IN_MS = 3000;

export function Moments({ markers, onSeek }: { markers: Marker[]; onSeek: (ms: number) => void }) {
  if (markers.length === 0) return null;
  return (
    <ol aria-label="Moments" className="max-h-44 overflow-y-auto text-sm">
      {markers.map((marker, i) => (
        <li key={i}>
          <button
            type="button"
            onClick={() => onSeek(marker.offset - LEAD_IN_MS)}
            className="flex w-full cursor-pointer gap-3 rounded-lg px-2 py-1 text-left hover:bg-black/5 dark:hover:bg-white/10"
          >
            <span className="tabular-nums opacity-60">{clock(marker.offset)}</span>
            <span className="shrink-0 font-medium">{MARKER_LABELS[marker.kind]}</span>
            <span className="truncate">{marker.label}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
