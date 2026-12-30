import type { eventWithTime } from "@rrweb/types";
import type { RecordingList, RecordingManifest } from "../../types/recordings.js";

/** The statistics key, remembered on this device only. */
const STORAGE_KEY = "recordings.key";

export class KeyRefused extends Error {}

export function readRecordingsKey(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveRecordingsKey(key: string): void {
  try {
    if (key) localStorage.setItem(STORAGE_KEY, key);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is blocked: the key lasts until the page closes.
  }
}

async function get<T>(path: string, query: Record<string, string>, key: string): Promise<T> {
  const response = await fetch(`/api/recordings${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (response.status === 401) throw new KeyRefused();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

export function fetchRecordings(day: string, onlySignals: boolean, key: string): Promise<RecordingList> {
  return get("", { day, ...(onlySignals ? { signals: "1" } : {}) }, key);
}

export function fetchManifest(id: string, day: string, key: string): Promise<RecordingManifest> {
  return get("/visit", { id, day }, key);
}

/** One page load's events. A chunk that fails to load leaves a gap; the rest still plays. */
export async function fetchSegment(manifest: RecordingManifest, index: number, key: string): Promise<eventWithTime[]> {
  const segment = manifest.segments[index];
  if (!segment) return [];
  const chunks = segment.chunks.map(({ file }) =>
    get<{ events?: eventWithTime[] }>("/chunk", { id: manifest.sessionId, day: manifest.day, seg: segment.segmentId, file }, key).then(
      (body) => body.events ?? [],
      () => [],
    ),
  );
  return (await Promise.all(chunks)).flat().sort((a, b) => a.timestamp - b.timestamp);
}
