/**
 * The session recorder (spec 18), loaded lazily by init-replay.ts once replay-gate.ts says yes.
 * Records the DOM with rrweb and uploads gzipped chunks to POST /api/replay.
 *
 * Modes, decided once per session (as_sid) and kept in sessionStorage:
 *   - full: every page of the session is uploaded as it is recorded (REPLAY_SESSION_SAMPLE_RATE of
 *     sessions, or every session with the staff flag).
 *   - buffer: events stay in memory, trimmed to the last REPLAY_BUFFER_MS with rrweb checkouts, and
 *     nothing is sent. The first frustration signal or error uploads the buffer and switches the
 *     session to full.
 *   - off: the session reached REPLAY_MAX_SESSION_MS or REPLAY_MAX_SESSION_BYTES.
 *
 * A segment is one stretch of recording on one page load; navigating to a template that is never
 * recorded (profile, account, backoffice, ...) ends it, and coming back starts a new one, as does a
 * page the browser restores from its back/forward cache. Within a segment, SPA navigations
 * (including a query-string change such as the next results page) are marked with a `as:nav`
 * custom event so the player can show the path.
 *
 * Page transitions are where recordings used to lose time (2026-11-03 audit), so:
 *   - the first full snapshot is uploaded as soon as it is taken, so the page-leave upload only
 *     carries what happened since and fits the browser's 64 kB keepalive budget;
 *   - the page-leave upload is gzipped synchronously (fflate) and handed to sendBeacon in the same
 *     tick: an async CompressionStream never finished once the browser tore the page down;
 *   - an SPA navigation to a never-recorded template stops the recorder from Vike's
 *     onPageTransitionStart (REPLAY_PAGE_TRANSITION_EVENT), before that page renders.
 */
import { record } from '@rrweb/record';
import { gzipSync } from 'fflate';
import type { eventWithTime } from '@rrweb/types';
import { getOrCreateSessionId } from '../analytics/ids';
import type { ReplayAccess } from './replay-gate';
import {
  ERROR_REPORTED_EVENT,
  FRUSTRATION_EVENT,
  REPLAY_BLOCK_SELECTOR,
  REPLAY_BUFFER_MS,
  REPLAY_ENDPOINT,
  REPLAY_FLUSH_INTERVAL_MS,
  REPLAY_FLUSH_MAX_EVENTS,
  REPLAY_MASK_SELECTOR,
  REPLAY_MAX_CHUNK_BYTES,
  REPLAY_MAX_SESSION_BYTES,
  REPLAY_MAX_SESSION_MS,
  REPLAY_PAGE_TRANSITION_EVENT,
  isReplayRecordedPath,
  REPLAY_SESSION_SAMPLE_RATE,
  REPLAY_TAG_ERROR,
  REPLAY_TAG_NAV,
  REPLAY_TAG_FRUSTRATION,
} from './replay-config';
import type { FrustrationSignal } from './frustration-detector';

type Mode = 'full' | 'buffer' | 'off';

interface SessionBudget {
  mode: Mode;
  bytes: number;
  startedAt: number;
}

/** rrweb EventType.Meta: the first event of every full snapshot (and of every checkout). */
const META_EVENT_TYPE = 4;
/** rrweb EventType.FullSnapshot: the serialized page, the largest event by far. */
const FULL_SNAPSHOT_EVENT_TYPE = 2;
/** rrweb EventType.IncrementalSnapshot and its Mutation source. */
const INCREMENTAL_EVENT_TYPE = 3;
const MUTATION_SOURCE = 0;
/** rrweb EventType.Custom. */
const CUSTOM_EVENT_TYPE = 5;
/**
 * A custom event sent only to make rrweb write out the DOM changes it holds (see deferMutations);
 * dropped before it is stored.
 */
const FLUSH_MUTATIONS_TAG = 'as:flush-mutations';
/** The longest a DOM change waits for an idle moment before rrweb writes it out. */
const MUTATION_FLUSH_TIMEOUT_MS = 1000;
const STORAGE_PREFIX = 'as_replay:';
/** keepalive requests (the page-leave flush) are capped at 64 kB by browsers. */
const KEEPALIVE_MAX_BYTES = 60_000;

function loadBudget(sessionId: string, access: ReplayAccess): SessionBudget {
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + sessionId);
    if (raw) {
      const parsed = JSON.parse(raw) as SessionBudget;
      if (parsed && (parsed.mode === 'full' || parsed.mode === 'buffer' || parsed.mode === 'off')) {
        // The staff flag turned on mid-session: record from here.
        if (access === 'forced' && parsed.mode === 'buffer') parsed.mode = 'full';
        return parsed;
      }
    }
  } catch {
    // sessionStorage blocked: decide afresh for this page.
  }
  const mode: Mode = access === 'forced' || Math.random() < REPLAY_SESSION_SAMPLE_RATE ? 'full' : 'buffer';
  return { mode, bytes: 0, startedAt: Date.now() };
}

function saveBudget(sessionId: string, budget: SessionBudget): void {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + sessionId, JSON.stringify(budget));
  } catch {
    // Best effort.
  }
}

function newSegmentId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`;
}

export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** What counts as "another page" for the nav marker: the path plus the query (pagination, filters). */
function currentLocationKey(): string {
  return window.location.pathname + window.location.search;
}

class SessionRecorder {
  private readonly sessionId: string;
  private budget: SessionBudget;
  private segmentId = newSegmentId();
  private seq = 0;
  private stopRecording: (() => void) | null = null;
  /** full mode: recorded, not yet sent. */
  private pending: eventWithTime[] = [];
  /** buffer mode: events since the previous checkout, and since the latest one. */
  private windows: [eventWithTime[], eventWithTime[]] = [[], []];
  private lastLocation = currentLocationKey();
  private timers: ReturnType<typeof setInterval>[] = [];
  /** Watches for DOM changes so rrweb's held mutations are written out at the next idle moment. */
  private mutationWatch: MutationObserver | null = null;
  private mutationFlushScheduled = false;

  constructor(access: ReplayAccess) {
    this.sessionId = getOrCreateSessionId();
    this.budget = loadBudget(this.sessionId, access);
    saveBudget(this.sessionId, this.budget);
  }

  start(): void {
    if (this.budget.mode === 'off') return;
    if (isReplayRecordedPath(window.location.pathname)) this.startRecording();
    this.timers.push(setInterval(() => void this.flush(false), REPLAY_FLUSH_INTERVAL_MS));
    this.timers.push(setInterval(() => this.watchPath(), 1000));
    window.addEventListener(FRUSTRATION_EVENT, this.onFrustration);
    window.addEventListener(ERROR_REPORTED_EVENT, this.onError);
    window.addEventListener(REPLAY_PAGE_TRANSITION_EVENT, this.onTransitionStart);
    window.addEventListener('pagehide', this.onLeave);
    window.addEventListener('pageshow', this.onShow);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private startRecording(): void {
    if (this.stopRecording || this.budget.mode === 'off') return;
    const stop = record<eventWithTime>({
      emit: (event, isCheckout) => this.onEvent(event, Boolean(isCheckout)),
      maskAllInputs: true,
      maskTextSelector: REPLAY_MASK_SELECTOR,
      blockSelector: REPLAY_BLOCK_SELECTOR,
      slimDOMOptions: 'all',
      recordCanvas: false,
      collectFonts: false,
      inlineImages: false,
      sampling: { mousemove: 50, scroll: 150, input: 'last', media: 800 },
      checkoutEveryNms: this.budget.mode === 'buffer' ? REPLAY_BUFFER_MS / 2 : undefined,
      // A recorder fault must never surface as an app error.
      errorHandler: () => true,
    });
    this.stopRecording = stop ?? null;
    if (this.stopRecording) this.deferMutations();
  }

  /**
   * rrweb serializes every node a DOM change adds in the MutationObserver callback, which runs in
   * the same task as the change: on a search page that was 65 ms (4x throttled phone) of the
   * results commit, and part of every tap that changes the page (TEC-855, 2026-12-12). With the
   * page frozen, rrweb still notes each change (cheap) but writes them out only when it next
   * emits anything that is not a mutation: our idle flush below, or the visitor's own next event.
   * onEvent freezes the page again after each of those, so serializing never runs inside a render
   * or a tap's own handlers.
   */
  private deferMutations(): void {
    if (typeof record.freezePage !== 'function' || typeof MutationObserver === 'undefined') return;
    this.freezeMutations();
    this.mutationWatch = new MutationObserver(() => this.scheduleMutationFlush());
    this.mutationWatch.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  }

  private freezeMutations(): void {
    if (!this.mutationWatch && !this.stopRecording) return;
    try {
      record.freezePage();
    } catch {
      // Not recording at this instant.
    }
  }

  private scheduleMutationFlush(): void {
    if (this.mutationFlushScheduled) return;
    this.mutationFlushScheduled = true;
    const run = () => {
      this.mutationFlushScheduled = false;
      this.flushMutations();
    };
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: MUTATION_FLUSH_TIMEOUT_MS });
    else setTimeout(run, 200);
  }

  /** Makes rrweb write out the DOM changes it holds (onEvent drops the marker and freezes again). */
  private flushMutations(): void {
    if (!this.stopRecording || !this.mutationWatch) return;
    try {
      record.addCustomEvent(FLUSH_MUTATIONS_TAG, {});
    } catch {
      // Not recording at this instant.
    }
  }

  private haltRecording(): void {
    // Write out held DOM changes first, so the end of the segment is not lost.
    this.flushMutations();
    this.mutationWatch?.disconnect();
    this.mutationWatch = null;
    this.stopRecording?.();
    this.stopRecording = null;
  }

  private onEvent(event: eventWithTime, isCheckout: boolean): void {
    if (this.mutationWatch) {
      const isMutation = event.type === INCREMENTAL_EVENT_TYPE && (event.data as { source?: number }).source === MUTATION_SOURCE;
      // rrweb unfroze the page to emit this event (after writing out the held changes): freeze again.
      if (!isMutation && event.type !== FULL_SNAPSHOT_EVENT_TYPE && event.type !== META_EVENT_TYPE) this.freezeMutations();
      if (event.type === CUSTOM_EVENT_TYPE && (event.data as { tag?: string }).tag === FLUSH_MUTATIONS_TAG) return;
    }
    if (this.budget.mode === 'buffer') {
      if (isCheckout && event.type === META_EVENT_TYPE) this.windows = [this.windows[1], []];
      this.windows[1].push(event);
      return;
    }
    this.pending.push(event);
    // Upload the snapshot now: waiting for the 10s timer left it for the page-leave upload, which
    // a snapshot (often 100 kB+ gzipped) does not fit, so short visits were lost whole.
    if (event.type === FULL_SNAPSHOT_EVENT_TYPE) setTimeout(() => void this.flush(false), 0);
    else if (this.pending.length >= REPLAY_FLUSH_MAX_EVENTS) void this.flush(false);
  }

  private addMarker(tag: string, payload: Record<string, unknown>): void {
    if (!this.stopRecording) return;
    try {
      record.addCustomEvent(tag, payload);
    } catch {
      // Not recording at this instant.
    }
  }

  /** Buffer mode's trigger: keep what the buffer holds and record the rest of the session in full. */
  private promote(reason: string): void {
    if (this.budget.mode !== 'buffer') return;
    this.pending = [...this.windows[0], ...this.windows[1]];
    this.windows = [[], []];
    this.budget.mode = 'full';
    saveBudget(this.sessionId, this.budget);
    // Restart without checkouts (full mode does not need them); the restart takes a fresh snapshot
    // in the same segment, which the player handles.
    if (this.stopRecording) {
      this.haltRecording();
      this.startRecording();
    }
    this.addMarker('as:promoted', { reason });
    void this.flush(false);
  }

  private onFrustration = (event: Event): void => {
    const signal = (event as CustomEvent<FrustrationSignal>).detail;
    if (!signal) return;
    this.addMarker(REPLAY_TAG_FRUSTRATION, { kind: signal.kind, selector: signal.selector, label: signal.label, clicks: signal.clicks });
    this.promote(signal.kind);
  };

  private onError = (event: Event): void => {
    const detail = (event as CustomEvent<{ name?: string; message?: string }>).detail ?? {};
    this.addMarker(REPLAY_TAG_ERROR, { name: String(detail.name ?? 'Error').slice(0, 60), message: String(detail.message ?? '').slice(0, 120) });
    this.promote('error');
  };

  private onLeave = (): void => {
    this.flushMutations();
    this.flushNow();
  };

  private onVisibility = (): void => {
    if (document.visibilityState !== 'hidden') return;
    this.flushMutations();
    this.flushNow();
  };

  /**
   * A page restored from the back/forward cache: its recorder resumes where it stopped, with no
   * new snapshot, so the player would show the old page state. Start a fresh segment instead.
   */
  private onShow = (event: PageTransitionEvent): void => {
    if (!event.persisted || this.budget.mode === 'off') return;
    this.lastLocation = currentLocationKey();
    this.haltRecording();
    if (isReplayRecordedPath(window.location.pathname)) this.startSegment();
  };

  /** Vike is about to render another page: stop before a never-recorded one is in the DOM. */
  private onTransitionStart = (event: Event): void => {
    const url = (event as CustomEvent<{ url?: string }>).detail?.url;
    if (!url || !this.stopRecording) return;
    let path: string;
    try {
      path = new URL(url, window.location.href).pathname;
    } catch {
      return;
    }
    if (isReplayRecordedPath(path)) return;
    this.haltRecording();
    void this.flush(false);
  };

  private startSegment(): void {
    this.segmentId = newSegmentId();
    this.seq = 0;
    this.startRecording();
  }

  private watchPath(): void {
    const location = currentLocationKey();
    if (location === this.lastLocation) return;
    this.lastLocation = location;
    const path = window.location.pathname;
    if (!isReplayRecordedPath(path)) {
      if (this.stopRecording) {
        this.haltRecording();
        void this.flush(false);
      }
      return;
    }
    if (this.stopRecording) {
      const search = window.location.search;
      this.addMarker(REPLAY_TAG_NAV, search ? { path, search } : { path });
      return;
    }
    // Back on a recorded page after an unrecorded one: a new segment.
    this.startSegment();
  }

  /** Stops recording and removes every listener and timer (tests). */
  dispose(): void {
    this.haltRecording();
    this.pending = [];
    for (const t of this.timers) clearInterval(t);
    window.removeEventListener(FRUSTRATION_EVENT, this.onFrustration);
    window.removeEventListener(ERROR_REPORTED_EVENT, this.onError);
    window.removeEventListener(REPLAY_PAGE_TRANSITION_EVENT, this.onTransitionStart);
    window.removeEventListener('pagehide', this.onLeave);
    window.removeEventListener('pageshow', this.onShow);
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private stopForGood(): void {
    this.budget.mode = 'off';
    saveBudget(this.sessionId, this.budget);
    this.haltRecording();
    this.pending = [];
    this.windows = [[], []];
    for (const t of this.timers) clearInterval(t);
  }

  /** Takes what is pending, or null when nothing should be sent. */
  private takePending(): eventWithTime[] | null {
    if (this.budget.mode !== 'full' || !this.pending.length) return null;
    const events = this.pending;
    this.pending = [];
    if (Date.now() - this.budget.startedAt > REPLAY_MAX_SESSION_MS) {
      this.stopForGood();
      return null;
    }
    return events;
  }

  private async flush(leaving: boolean): Promise<void> {
    const events = this.takePending();
    if (events) await this.send(events, leaving);
  }

  /**
   * The page-leave upload, all in this tick: once pagehide returns the browser may discard the
   * page, so nothing may wait on a promise. Each request must fit the keepalive budget; what does
   * not fit after splitting is dropped (the snapshot already went up when it was taken).
   */
  private flushNow(): void {
    const events = this.takePending();
    if (!events) return;
    const segment = this.segmentId;
    const sendPart = (part: eventWithTime[]): boolean => {
      const bytes = gzipSync(new TextEncoder().encode(this.chunkBody(part)));
      if (bytes.byteLength > KEEPALIVE_MAX_BYTES) {
        if (part.length < 2) return true;
        const half = Math.ceil(part.length / 2);
        return sendPart(part.slice(0, half)) && sendPart(part.slice(half));
      }
      if (!this.reserveBytes(bytes.byteLength)) return false;
      const url = this.chunkUrl(segment, this.seq++);
      const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
      try {
        if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(url, blob)) return true;
        void fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob, keepalive: true, credentials: 'same-origin' }).catch(() => {});
        return true;
      } catch {
        // The browser's beacon queue is full: the rest of this upload is lost.
        return false;
      }
    };
    try {
      sendPart(events);
    } catch {
      // gzip or encoding failed: lost chunk, the player skips gaps.
    }
  }

  private chunkBody(events: eventWithTime[]): string {
    return JSON.stringify({
      v: 1,
      meta: { path: window.location.pathname, width: window.innerWidth, height: window.innerHeight },
      events,
    });
  }

  private chunkUrl(segment: string, seq: number): string {
    return `${REPLAY_ENDPOINT}?sid=${encodeURIComponent(this.sessionId)}&seg=${segment}&seq=${seq}`;
  }

  /** Counts a chunk against the session cap; false (and recording stops) when it would pass it. */
  private reserveBytes(bytes: number): boolean {
    if (this.budget.bytes + bytes > REPLAY_MAX_SESSION_BYTES) {
      this.stopForGood();
      return false;
    }
    this.budget.bytes += bytes;
    saveBudget(this.sessionId, this.budget);
    return true;
  }

  private async send(events: eventWithTime[], leaving: boolean): Promise<void> {
    const seq = this.seq++;
    const segment = this.segmentId;
    let bytes: Uint8Array;
    try {
      bytes = await gzipText(this.chunkBody(events));
    } catch {
      return;
    }
    if (bytes.byteLength > REPLAY_MAX_CHUNK_BYTES) {
      // Rare (a huge first snapshot plus a burst): split in two, or give up on a single event.
      if (events.length < 2) return;
      const half = Math.ceil(events.length / 2);
      await this.send(events.slice(0, half), leaving);
      await this.send(events.slice(half), leaving);
      return;
    }
    if (!this.reserveBytes(bytes.byteLength)) return;
    try {
      await fetch(this.chunkUrl(segment, seq), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes as BodyInit,
        keepalive: leaving && bytes.byteLength <= KEEPALIVE_MAX_BYTES,
        credentials: 'same-origin',
      });
    } catch {
      // Lost chunk: the player skips gaps.
    }
  }
}

let recorder: SessionRecorder | null = null;

export function startSessionReplay(access: ReplayAccess): void {
  if (recorder || typeof window === 'undefined') return;
  recorder = new SessionRecorder(access);
  recorder.start();
}

/** The visitor withdrew consent: stop, and drop what was not sent yet. */
export function stopSessionReplay(): void {
  recorder?.dispose();
  recorder = null;
}

export function resetSessionReplayForTests(): void {
  recorder?.dispose();
  recorder = null;
}
