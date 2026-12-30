import { useEffect, useMemo, useRef, useState } from "react";
import { useRecording } from "../../hooks/useRecording.js";
import { useReplayer } from "../../hooks/useReplayer.js";
import { clock, markersOf } from "../../utils/recordings.js";
import { Moments } from "./Moments.js";
import { Timeline } from "./Timeline.js";

const SPEEDS = [1, 2, 4, 8];
const SKIP_MS = 5000;
const PILL = "h-9 cursor-pointer rounded-full px-4 text-sm ring-1 ring-black/15 dark:ring-white/20";
const CONTROLS = ["INPUT", "SELECT", "TEXTAREA", "BUTTON", "A"];

type Props = { sessionId: string; day: string; accessKey: string; onClose: () => void };

/** Plays one recorded visit, page load by page load. Space plays and pauses, the arrow keys skip 5 seconds. */
export function RecordingPlayer({ sessionId, day, accessKey, onClose }: Props) {
  const { manifest, index, setIndex, events, error, setError } = useRecording(sessionId, day, accessKey);
  const [speed, setSpeed] = useState(1);
  const [skipIdle, setSkipIdle] = useState(true);
  const segments = manifest?.segments ?? [];
  const player = useReplayer({
    events,
    speed,
    skipIdle,
    onError: () => setError("The player could not load."),
    onFinish: () => {
      const more = index < segments.length - 1;
      if (more) setIndex(index + 1);
      return more;
    },
  });
  const markers = useMemo(() => (events?.[0] ? markersOf(events, events[0].timestamp) : []), [events]);

  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  onKey.current = (event) => {
    const target = event.target as HTMLElement | null;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || CONTROLS.includes(target?.tagName ?? "")) return;
    if (event.key === " ") player.toggle();
    else if (event.key === "ArrowRight") player.seek(player.current + SKIP_MS);
    else if (event.key === "ArrowLeft") player.seek(player.current - SKIP_MS);
    else return;
    event.preventDefault();
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  return (
    <section aria-label="Recording" className="flex flex-col gap-4 rounded-[28px] bg-white p-5 ring-1 ring-black/5 dark:bg-tile-dark dark:ring-white/10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-medium">Visit {sessionId.slice(0, 8)}</h2>
          <p className="text-sm opacity-60">Everything typed is hidden. Times are UTC.</p>
        </div>
        <button type="button" className={PILL} onClick={onClose}>Close</button>
      </div>
      {error ? <p role="alert" className="text-sm text-coral-dark dark:text-coral">{error}</p> : null}
      {manifest && segments.length === 0 ? (
        <p className="text-sm">This visit has no recording: it was not allowed, or it is older than 30 days.</p>
      ) : (
        <>
          {segments.length > 1 ? (
            <div role="group" aria-label="Page loads" className="flex flex-wrap gap-2">
              {segments.map((segment, i) => (
                <button
                  key={segment.segmentId}
                  type="button"
                  aria-pressed={i === index}
                  className={`${PILL} ${i === index ? "bg-ink text-paper dark:bg-paper dark:text-ink" : ""}`}
                  onClick={() => {
                    if (i === index) return;
                    player.keepPlaying();
                    setIndex(i);
                  }}
                >
                  {segment.chunks[0]?.template ?? "page"} {segment.startedAt.slice(11, 16)}
                </button>
              ))}
            </div>
          ) : null}
          <div ref={player.stage} style={{ height: player.height }} className="relative flex justify-center overflow-hidden rounded-xl bg-black/5 dark:bg-white/5">
            <div ref={player.root} className="overflow-hidden" />
            {!events && !error ? <p role="status" className="absolute inset-0 grid place-items-center text-sm opacity-60">Loading…</p> : null}
          </div>
          <Timeline current={player.current} total={player.total} markers={markers} onSeek={player.seek} />
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <button type="button" disabled={!events} onClick={player.toggle} className="h-9 min-w-20 cursor-pointer rounded-full bg-ink px-4 text-paper disabled:opacity-40 dark:bg-paper dark:text-ink">
              {player.playing ? "Pause" : "Play"}
            </button>
            <span className="tabular-nums opacity-60">{clock(player.current)} / {clock(player.total)}</span>
            <label className="flex items-center gap-2">
              Speed
              <select value={speed} onChange={(event) => setSpeed(Number(event.target.value))} className="h-9 rounded-lg bg-transparent px-2 ring-1 ring-black/15 dark:ring-white/20">
                {SPEEDS.map((option) => <option key={option} value={option}>{option}×</option>)}
              </select>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={skipIdle} onChange={(event) => setSkipIdle(event.target.checked)} /> Skip idle time
            </label>
          </div>
          <Moments markers={markers} onSeek={player.seek} />
        </>
      )}
    </section>
  );
}
