/**
 * Parses a JS stack string (V8 "at fn (file:line:col)" and Firefox/Safari "fn@file:line:col") into
 * frames, top of the stack first. Does not resolve anything: symbolicate.ts maps minified frames to
 * source, fingerprint.ts picks the in-app ones.
 */
import type { StackFrameRecord } from "./types";

const V8_FRAME = /^\s*at\s+(?:(.+?)\s+\()?((?:[A-Za-z][\w+.-]*:\/\/|\/|[A-Za-z]:\\|node:|webpack|[\w.-]+\/)[^\s)]*?)(?::(\d+))?(?::(\d+))?\)?\s*$/;
const GECKO_FRAME = /^\s*(?:(.*?)@)?((?:[A-Za-z][\w+.-]*:\/\/|\/|[\w.-]+\/)[^\s]*?)(?::(\d+))?(?::(\d+))?\s*$/;
const MAX_FRAMES = 50;

const EXTENSION_URL = /(chrome|moz|safari|safari-web)-extension:\/\//i;

export function parseStack(stack: string | undefined): StackFrameRecord[] {
  if (!stack) return [];
  const frames: StackFrameRecord[] = [];
  for (const rawLine of stack.split("\n")) {
    if (frames.length >= MAX_FRAMES) break;
    const line = rawLine.trim();
    if (!line) continue;
    const match = V8_FRAME.exec(line) ?? (line.includes("@") || /^https?:/.test(line) ? GECKO_FRAME.exec(line) : null);
    if (!match) continue;
    const [, fn, file, lineNo, colNo] = match;
    if (!file) continue;
    frames.push({
      fn: fn && fn !== "<anonymous>" ? fn.replace(/^async\s+/, "") : undefined,
      file,
      line: lineNo ? Number(lineNo) : undefined,
      column: colNo ? Number(colNo) : undefined,
      inApp: isInAppFile(file),
    });
  }
  return frames;
}

/** Not extension code, not a dependency, not a runtime internal. */
export function isInAppFile(file: string): boolean {
  if (EXTENSION_URL.test(file)) return false;
  if (file.startsWith("node:") || file.includes("/node_modules/") || file.startsWith("node_modules/")) return false;
  return true;
}
