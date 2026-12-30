import type { eventWithTime } from "@rrweb/types";
import type { Marker, MarkerKind, SignalCounts, Size } from "../types/recordings.js";
import { REPLAY_TAG_ERROR, REPLAY_TAG_FRUSTRATION, REPLAY_TAG_NAV } from "./replay/replay-config.js";

export const MARKER_LABELS: Record<MarkerKind, string> = {
  rage_click: "Rage click",
  dead_click: "Dead click",
  error_click: "Error click",
  error: "Error",
  page: "Page",
};

const RRWEB_CUSTOM_EVENT = 5;
const RRWEB_META = 4;
const RRWEB_INCREMENTAL = 3;
const RRWEB_RESIZE = 4;
const DAY_MS = 86_400_000;

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function shiftDay(day: string, by: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
}

export function describeSignals({ rage, dead, errors }: SignalCounts): string {
  const parts = [rage && `${rage} rage`, dead && `${dead} dead`, errors && `${errors} error${errors === 1 ? "" : "s"}`];
  return parts.filter(Boolean).join(", ") || "None";
}

/** The clicks, errors and page changes the recorder marked, placed from the start. */
export function markersOf(events: eventWithTime[], start: number): Marker[] {
  const markers: Marker[] = [];
  for (const event of events) {
    if (event.type !== RRWEB_CUSTOM_EVENT) continue;
    const { tag, payload = {} } = event.data as { tag?: string; payload?: Record<string, unknown> };
    const offset = event.timestamp - start;
    if (tag === REPLAY_TAG_FRUSTRATION) {
      const kind = String(payload.kind) as MarkerKind;
      const clicks = payload.clicks ? ` (${String(payload.clicks)} clicks)` : "";
      if (kind in MARKER_LABELS) markers.push({ offset, kind, label: `${String(payload.label || payload.selector || "")}${clicks}` });
    } else if (tag === REPLAY_TAG_ERROR) {
      markers.push({ offset, kind: "error", label: `${String(payload.name ?? "Error")}: ${String(payload.message ?? "")}` });
    } else if (tag === REPLAY_TAG_NAV) {
      markers.push({ offset, kind: "page", label: `${String(payload.path ?? "")}${typeof payload.search === "string" ? payload.search : ""}` });
    }
  }
  return markers;
}

/** The size first recorded, and the tallest at each width: a phone's address bar comes and goes. */
export function viewportsOf(events: eventWithTime[]): { first: Size; tallest: Map<number, number> } {
  let first: Size | null = null;
  const tallest = new Map<number, number>();
  for (const event of events) {
    const data = event.data as { source?: number; width?: number; height?: number } | undefined;
    if (!data?.width || !data.height) continue;
    const resized = Number(event.type) === RRWEB_INCREMENTAL && data.source === RRWEB_RESIZE;
    if (Number(event.type) !== RRWEB_META && !resized) continue;
    first ??= { width: data.width, height: data.height };
    tallest.set(data.width, Math.max(tallest.get(data.width) ?? 0, data.height));
  }
  return { first: first ?? { width: 1280, height: 800 }, tallest };
}
