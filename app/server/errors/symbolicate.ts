/**
 * Maps minified browser stack frames back to source using the source maps the deploy uploads to
 * s3://<export bucket>/sourcemaps/{release}/<same path as dist/client> (scripts/upload-sourcemaps.mjs).
 * Parsed maps are cached per container. Graceful by design: no release, no map, a parse failure or
 * an S3 error leaves the frame as it was and marks the event `symbolicated: false`; a missing map is
 * remembered for a minute so a burst of events does not hit S3 once each.
 */
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { TraceMap, originalPositionFor, sourceContentFor } from "@jridgewell/trace-mapping";
import type { StackFrameRecord } from "./types";
import { isInAppFile } from "./parse-stack";
import { errorTableNames, errorTrackingPrefix } from "./error-tracking-config";

const MAX_CACHED_MAPS = 20;
const MISSING_TTL_MS = 60_000;
const CONTEXT_LINES = 3;
const CONTEXT_FRAMES = 4;
const MAX_CONTEXT_LINE_CHARS = 200;

type CacheEntry = { map: TraceMap | null; at: number };
const cache = new Map<string, CacheEntry>();
let s3: import("@aws-sdk/client-s3").S3Client | null = null;

export interface SymbolicateDeps {
  /** Raw source map JSON for an S3 key, or null when it does not exist. */
  fetchMap: (key: string) => Promise<string | null>;
}

async function fetchMapFromS3(key: string): Promise<string | null> {
  const prefix = errorTrackingPrefix();
  if (!prefix) return null;
  try {
    const { S3Client } = await import("@aws-sdk/client-s3");
    s3 ??= new S3Client({ region: process.env.AWS_REGION || "eu-central-1" });
    const res = await s3.send(new GetObjectCommand({ Bucket: errorTableNames(prefix).sourceMapBucket, Key: key }));
    return (await res.Body?.transformToString()) ?? null;
  } catch {
    // NoSuchKey, AccessDenied, network: all mean "no usable map".
    return null;
  }
}

const defaultDeps: SymbolicateDeps = { fetchMap: fetchMapFromS3 };

/** `/assets/chunks/x.js` from a frame URL, refusing anything that could climb out of the release prefix. */
export function sourceMapKey(release: string, file: string): string | null {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(release)) return null;
  let path: string;
  if (file.startsWith("/")) {
    path = file.split(/[?#]/)[0]!;
  } else {
    try {
      const url = new URL(file);
      if (url.protocol !== "https:" && url.protocol !== "http:") return null;
      path = url.pathname;
    } catch {
      return null;
    }
  }
  path = path.replace(/^\/+/, "");
  if (!path || path.split("/").some((seg) => seg === ".." || seg === "")) return null;
  return `sourcemaps/${release}/${path}.map`;
}

async function loadMap(key: string, deps: SymbolicateDeps, now: number): Promise<TraceMap | null> {
  const hit = cache.get(key);
  if (hit && (hit.map || now - hit.at < MISSING_TTL_MS)) return hit.map;
  let map: TraceMap | null = null;
  try {
    const raw = await deps.fetchMap(key);
    if (raw) map = new TraceMap(raw);
  } catch {
    map = null;
  }
  if (cache.size >= MAX_CACHED_MAPS) cache.delete(cache.keys().next().value as string);
  cache.set(key, { map, at: now });
  return map;
}

function contextFor(map: TraceMap, source: string, line: number): StackFrameRecord["context"] | undefined {
  const content = sourceContentFor(map, source);
  if (!content) return undefined;
  const lines = content.split("\n");
  const clip = (s: string) => s.slice(0, MAX_CONTEXT_LINE_CHARS);
  const idx = line - 1;
  if (idx < 0 || idx >= lines.length) return undefined;
  return {
    pre: lines.slice(Math.max(0, idx - CONTEXT_LINES), idx).map(clip),
    line: clip(lines[idx]!),
    post: lines.slice(idx + 1, idx + 1 + CONTEXT_LINES).map(clip),
  };
}

/** Cleans a source map `sources` entry such as `../../../src/foo.ts` or `webpack:///./x.ts`. */
function cleanSource(source: string): string {
  return source.replace(/^webpack:\/\/\/?/, "").replace(/^(\.\.\/)+/, "").replace(/^\.\//, "");
}

export async function symbolicateFrames(
  frames: StackFrameRecord[],
  release: string | undefined,
  deps: SymbolicateDeps = defaultDeps,
  now: number = Date.now(),
): Promise<{ frames: StackFrameRecord[]; symbolicated: boolean }> {
  if (!release || frames.length === 0) return { frames, symbolicated: false };
  let any = false;
  let contextBudget = CONTEXT_FRAMES;
  const out: StackFrameRecord[] = [];
  for (const frame of frames) {
    const key = frame.line && /^https?:|^\//.test(frame.file) ? sourceMapKey(release, frame.file) : null;
    const map = key ? await loadMap(key, deps, now) : null;
    if (!map || !frame.line) {
      out.push(frame);
      continue;
    }
    // V8 columns are 1-based, the source map library's are 0-based.
    const pos = originalPositionFor(map, { line: frame.line, column: Math.max(0, (frame.column ?? 1) - 1) });
    if (!pos.source || pos.line == null) {
      out.push(frame);
      continue;
    }
    any = true;
    const file = cleanSource(pos.source);
    const inApp = isInAppFile(file);
    const resolved: StackFrameRecord = { fn: pos.name ?? frame.fn, file, line: pos.line, column: pos.column ?? undefined, inApp };
    if (inApp && contextBudget > 0) {
      const context = contextFor(map, pos.source, pos.line);
      if (context) {
        resolved.context = context;
        contextBudget -= 1;
      }
    }
    out.push(resolved);
  }
  return { frames: out, symbolicated: any };
}

export function clearSourceMapCacheForTests(): void {
  cache.clear();
}
