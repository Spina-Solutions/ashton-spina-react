/**
 * Session replay chunks (spec 18): validation of what a browser uploads, and the S3 key layout.
 *
 * Key: `replays/{day}/{sessionId}/{segmentId}/{file}`, where day is the UTC day the segment
 * started (from the segment id's timestamp) and file is
 * `{seq:4}.{template}.r{rage}d{dead}e{errors}.json.gz`. The counts and the template are computed
 * here from the chunk itself, so the Replays list (one ListObjectsV2 per day) can show page kinds
 * and frustration counts without reading a single chunk.
 */
import { gunzipSync } from 'node:zlib';
import { pageTemplateForPath } from '../../utils/analytics/page-template';
import {
  REPLAY_MAX_CHUNK_INFLATED_BYTES,
  isReplayRecordedPath,
  REPLAY_SEGMENT_ID_RE,
  REPLAY_SESSION_ID_RE,
  REPLAY_TAG_ERROR,
  REPLAY_TAG_FRUSTRATION,
} from '../../utils/replay/replay-config';

export const REPLAY_PREFIX = 'replays/';
export const MAX_EVENTS_PER_CHUNK = 20_000;
export const MAX_SEQ = 9999;

/** rrweb EventType values 0 to 7 (DomContentLoaded ... Plugin). */
const MAX_RRWEB_EVENT_TYPE = 7;
const RRWEB_CUSTOM_EVENT = 5;

export interface ReplayChunkMarkers {
  rage: number;
  dead: number;
  errors: number;
}

export interface ParsedReplayChunk {
  path: string;
  template: string;
  width: number | null;
  height: number | null;
  eventCount: number;
  firstTs: number;
  lastTs: number;
  markers: ReplayChunkMarkers;
}

export type ParseResult = { ok: true; chunk: ParsedReplayChunk } | { ok: false; reason: string };

export function countMarkers(events: Array<{ type?: unknown; data?: unknown }>): ReplayChunkMarkers {
  const markers: ReplayChunkMarkers = { rage: 0, dead: 0, errors: 0 };
  for (const e of events) {
    if (e.type !== RRWEB_CUSTOM_EVENT || !e.data || typeof e.data !== 'object') continue;
    const { tag, payload } = e.data as { tag?: unknown; payload?: { kind?: unknown } };
    if (tag === REPLAY_TAG_ERROR) markers.errors += 1;
    else if (tag === REPLAY_TAG_FRUSTRATION) {
      if (payload?.kind === 'rage_click') markers.rage += 1;
      else if (payload?.kind === 'dead_click') markers.dead += 1;
      else if (payload?.kind === 'error_click') markers.errors += 1;
    }
  }
  return markers;
}

/** Decompresses (bounded) and validates an uploaded chunk. The stored bytes stay the uploaded gzip. */
export function parseReplayChunk(gzipped: Uint8Array): ParseResult {
  let text: string;
  try {
    text = gunzipSync(gzipped, { maxOutputLength: REPLAY_MAX_CHUNK_INFLATED_BYTES }).toString('utf8');
  } catch {
    return { ok: false, reason: 'not_gzip_or_too_large' };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (!body || typeof body !== 'object') return { ok: false, reason: 'not_object' };
  const { v, meta, events } = body as { v?: unknown; meta?: { path?: unknown; width?: unknown; height?: unknown }; events?: unknown };
  if (v !== 1) return { ok: false, reason: 'version' };
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS_PER_CHUNK) return { ok: false, reason: 'events' };
  let firstTs = Infinity;
  let lastTs = 0;
  for (const e of events) {
    if (!e || typeof e !== 'object') return { ok: false, reason: 'event_shape' };
    const { type, timestamp } = e as { type?: unknown; timestamp?: unknown };
    if (typeof type !== 'number' || type < 0 || type > MAX_RRWEB_EVENT_TYPE) return { ok: false, reason: 'event_type' };
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return { ok: false, reason: 'event_timestamp' };
    if (timestamp < firstTs) firstTs = timestamp;
    if (timestamp > lastTs) lastTs = timestamp;
  }
  const path = typeof meta?.path === 'string' ? meta.path.split(/[?#]/)[0].slice(0, 300) : '';
  const template = pageTemplateForPath(path);
  // Defence in depth: the recorder never records these templates; never store them either.
  if (!isReplayRecordedPath(path)) return { ok: false, reason: 'template_not_recorded' };
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : null);
  return {
    ok: true,
    chunk: {
      path,
      template,
      width: num(meta?.width),
      height: num(meta?.height),
      eventCount: events.length,
      firstTs,
      lastTs,
      markers: countMarkers(events as Array<{ type?: unknown; data?: unknown }>),
    },
  };
}

/** `1761134400000-abc123` -> `2025-10-22`, or null for a malformed id. */
export function segmentDay(segmentId: string): string | null {
  if (!REPLAY_SEGMENT_ID_RE.test(segmentId)) return null;
  const ms = Number(segmentId.slice(0, 13));
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

export function chunkFileName(seq: number, template: string, markers: ReplayChunkMarkers): string {
  return `${String(seq).padStart(4, '0')}.${template}.r${markers.rage}d${markers.dead}e${markers.errors}.json.gz`;
}

export const CHUNK_FILE_RE = /^(\d{4})\.([a-z][a-z-]*)\.r(\d+)d(\d+)e(\d+)\.json\.gz$/;

export function parseChunkFileName(file: string): { seq: number; template: string; markers: ReplayChunkMarkers } | null {
  const m = CHUNK_FILE_RE.exec(file);
  if (!m) return null;
  return { seq: Number(m[1]), template: m[2], markers: { rage: Number(m[3]), dead: Number(m[4]), errors: Number(m[5]) } };
}

export function chunkKey(day: string, sessionId: string, segmentId: string, file: string): string {
  return `${REPLAY_PREFIX}${day}/${sessionId}/${segmentId}/${file}`;
}

export interface ParsedChunkKey {
  day: string;
  sessionId: string;
  segmentId: string;
  file: string;
  seq: number;
  template: string;
  markers: ReplayChunkMarkers;
}

export function parseChunkKey(key: string): ParsedChunkKey | null {
  if (!key.startsWith(REPLAY_PREFIX)) return null;
  const [day, sessionId, segmentId, file, ...rest] = key.slice(REPLAY_PREFIX.length).split('/');
  if (rest.length || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  if (!REPLAY_SESSION_ID_RE.test(sessionId ?? '') || !REPLAY_SEGMENT_ID_RE.test(segmentId ?? '')) return null;
  const parsed = parseChunkFileName(file ?? '');
  if (!parsed) return null;
  return { day, sessionId, segmentId, file, ...parsed };
}
