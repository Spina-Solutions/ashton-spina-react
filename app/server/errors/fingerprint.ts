/**
 * Grouping key for an error report (spec 14, B2): a hash of the error name, the message with its
 * variable parts replaced by placeholders, and the file + function of the top three in-app frames.
 * Two reports that differ only by an id, a number, a URL or a quoted value land in the same group.
 * Frames in the page document count as one file whatever the page, and a stack overflow is keyed
 * by its recursion loop rather than its top frames.
 */
import { createHash } from "node:crypto";
import type { StackFrameRecord } from "./types";

const MAX_NORMALISED_CHARS = 300;
const FRAMES_IN_FINGERPRINT = 3;

export function normaliseMessage(message: string): string {
  return (
    message
      // URLs first, so their ids and numbers are not replaced one by one.
      .replace(/\b(?:https?|wss?):\/\/[^\s"'`)>\]]+/gi, "<url>")
      // An apostrophe inside a word ("Can't read") is not a quote.
      .replace(/(?<!\w)(["'`])(?:(?!\1).)*\1/g, "<str>")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
      .replace(/\b[0-9a-f]{12,}\b/gi, "<id>")
      // Short ids such as nanoids: 8+ chars mixing letters and digits.
      .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,}\b/g, "<id>")
      .replace(/\b\d+(?:\.\d+)?\b/g, "<n>")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_NORMALISED_CHARS)
  );
}

/**
 * Code that runs in the page document (inline scripts, or a script a browser or in-app browser
 * injects) reports the page's own URL as its file. Every job page has its own URL, so keyed by path
 * one cause made a group per page: 30+ groups for one injected iOS script, 2026-11. Any http(s)
 * frame whose path is not a script file is the document, whichever page it was.
 */
export const DOCUMENT_FRAME_FILE = "<document>";
const SCRIPT_PATH = /\.(?:m?js|cjs|jsx?|tsx?|wasm)$/i;

/** `https://www.jobcrawls.com/assets/chunks/Page-Ab12Cd34.js?v=1` becomes `assets/chunks/Page.js`. */
export function normaliseFrameFile(file: string): string {
  let path = file;
  try {
    const url = new URL(file);
    path = url.pathname;
    if ((url.protocol === "http:" || url.protocol === "https:") && !SCRIPT_PATH.test(path)) return DOCUMENT_FRAME_FILE;
  } catch {
    path = file;
  }
  return path
    .split(/[?#]/)[0]!
    .replace(/^\/+/, "")
    .replace(/[-.][A-Za-z0-9_]{8,}(?=\.(?:m?js|css|map)$)/, "");
}

export function topInAppFrames(frames: StackFrameRecord[], count = FRAMES_IN_FINGERPRINT): StackFrameRecord[] {
  return frames.filter((f) => f.inApp).slice(0, count);
}

export interface Fingerprint {
  groupId: string;
  normalisedMessage: string;
  /** "file:function" of the top in-app frame, or empty. */
  culpritFrame: string;
}

const STACK_OVERFLOW = /^(?:Maximum call stack size exceeded|too much recursion)\.?$/i;
/** A frame has to repeat this often to count as part of the recursion loop. */
const LOOP_MIN_REPEATS = 3;

function frameKeyOf(f: StackFrameRecord): string {
  return `${normaliseFrameFile(f.file)}:${f.fn ?? "<anonymous>"}`;
}

/**
 * A stack overflow's top frames are wherever the stack happened to run out, so the same recursion
 * gives different top three frames from one report to the next. Its stable part is the loop: the
 * in-app frames that repeat. Sorted, so where the loop was cut does not matter. Empty when nothing
 * repeats, and the top frames are used as for any other error.
 *
 * Inside the loop a frame in the page document is keyed by the document alone: minified code
 * there (an injected script) renamed its looping pair between versions (Gk/Ek, xk/vk, Jk/Hk on
 * 2026-11-12 to 11-19), which would otherwise be a group per version.
 */
function loopKeyOf(f: StackFrameRecord): { key: string; named: boolean } {
  const file = normaliseFrameFile(f.file);
  if (file === DOCUMENT_FRAME_FILE) return { key: file, named: true };
  return { key: `${file}:${f.fn ?? "<anonymous>"}`, named: !!f.fn };
}

function recursionLoopFrames(frames: StackFrameRecord[]): { keys: string[]; first: StackFrameRecord | undefined } {
  const counts = new Map<string, { frame: StackFrameRecord; n: number; named: boolean }>();
  for (const f of frames) {
    if (!f.inApp) continue;
    const { key, named } = loopKeyOf(f);
    const entry = counts.get(key);
    if (entry) {
      entry.n += 1;
      if (!entry.frame.fn && f.fn) entry.frame = f;
    } else counts.set(key, { frame: f, n: 1, named });
  }
  const repeating = [...counts.entries()].filter(([, v]) => v.n >= LOOP_MIN_REPEATS);
  // Every unnamed frame in a file shares one key, so a few distinct anonymous functions above the
  // loop can look like a repeat depending on where the stack was cut. Named frames, when any
  // repeat, are the loop.
  const named = repeating.filter(([, v]) => v.named);
  const loop = (named.length > 0 ? named : repeating).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { keys: loop.map(([k]) => k), first: loop[0]?.[1].frame };
}

export function fingerprintError(name: string, message: string, frames: StackFrameRecord[]): Fingerprint {
  const normalisedMessage = normaliseMessage(message);
  const loop = STACK_OVERFLOW.test(message.trim()) ? recursionLoopFrames(frames) : { keys: [], first: undefined };
  const top = topInAppFrames(frames);
  const frameKey = loop.keys.length > 0 ? `loop|${loop.keys.join("|")}` : top.map(frameKeyOf).join("|");
  const groupId = createHash("sha256").update(`${name}\n${normalisedMessage}\n${frameKey}`).digest("hex").slice(0, 16);
  const first = loop.keys.length > 0 ? loop.first : top[0];
  return {
    groupId,
    normalisedMessage,
    culpritFrame: first ? `${normaliseFrameFile(first.file)}${first.fn ? ` in ${first.fn}` : ""}` : "",
  };
}
