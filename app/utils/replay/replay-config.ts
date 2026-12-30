/**
 * Session replay and frustration signals, ported from jobcrawls (its spec 18): the one place that
 * decides who is recorded, how much, and what is never recorded. See docs/observability.md.
 */
import { pageTemplateForPath } from '../analytics/page-template'

/** The privacy page and the cookie banner name session recordings since CONSENT_POLICY_VERSION. */
export const REPLAY_PUBLIC_ENABLED = true;

/** Set to 1 to record this browser on any host, local dev included (consent is still needed). */
export const REPLAY_FORCE_COOKIE = 'as_replay_dev';

/** Share of consented visits recorded from their first page. */
export const REPLAY_SESSION_SAMPLE_RATE = 1;

/**
 * Below a rate of 1, every other consented session records into a memory buffer only (never sent), and uploads the last
 * REPLAY_BUFFER_MS once a frustration signal or an error happens, then records the rest of the
 * session in full. This is Sentry's "replays on error" mode, extended to frustration.
 */
export const REPLAY_BUFFER_MS = 60_000;

/**
 * Page kinds that are recorded. An allow-list, so a new page is not recorded until it is added.
 * The private pages (/ledger, /recordings) are never on it.
 */
export const REPLAY_RECORDED_TEMPLATES: ReadonlySet<string> = new Set([
  'home',
  'consulting',
  'case-study',
  'travel',
  'languages',
  'recommendations',
  'writing',
  'article',
  'archive',
  'privacy',
]);

/** The recorder, the click labels and the server all ask this, so they cannot disagree. */
export function isReplayRecordedPath(path: string): boolean {
  return REPLAY_RECORDED_TEMPLATES.has(pageTemplateForPath(path));
}

/**
 * Privacy attributes, applied by rrweb in the browser so nothing they cover leaves it:
 *   - every input, textarea and select value is masked (maskAllInputs);
 *   - text inside [data-replay-mask] is replaced by asterisks (anything personal);
 *   - [data-replay-block] elements are recorded as an empty box of the same size (maps, embeds).
 * The frustration detector uses the same mask attribute for its element labels.
 */
export const REPLAY_MASK_SELECTOR = '[data-replay-mask]';
export const REPLAY_BLOCK_SELECTOR = '[data-replay-block]';

/** Upload cadence and caps, per page load. */
export const REPLAY_FLUSH_INTERVAL_MS = 10_000;
export const REPLAY_FLUSH_MAX_EVENTS = 400;
/** A session stops recording after this long, or after this many compressed bytes. */
export const REPLAY_MAX_SESSION_MS = 30 * 60_000;
export const REPLAY_MAX_SESSION_BYTES = 8 * 1024 * 1024;

/** One chunk as POSTed (gzip) and as stored. */
export const REPLAY_MAX_CHUNK_BYTES = 1024 * 1024;
export const REPLAY_MAX_CHUNK_INFLATED_BYTES = 12 * 1024 * 1024;

/** rrweb custom-event tags the recorder adds, which the player and the store count as markers. */
export const REPLAY_TAG_FRUSTRATION = 'as:frustration';
export const REPLAY_TAG_ERROR = 'as:error';
/** An in-app page change. */
export const REPLAY_TAG_NAV = 'as:nav';

/** window events: a frustration signal was detected; an error report passed the noise filters. */
export const FRUSTRATION_EVENT = 'as:frustration';
export const ERROR_REPORTED_EVENT = 'as:error-reported';
/**
 * window event from pages/+onPageTransitionStart.ts, `detail.url` the page being opened: lets the
 * recorder stop before a never-recorded page renders (its 1s URL poll alone let up to a second of
 * a private page into the recording).
 */
export const REPLAY_PAGE_TRANSITION_EVENT = 'as:page-transition-start';

/** Stored replays expire with this (an S3 lifecycle rule on `replays/`, cdk/lib/observability.ts). */
export const REPLAY_RETENTION_DAYS = 30;

export const REPLAY_ENDPOINT = '/api/replay';

/** Ids the endpoint accepts in its query string. */
export const REPLAY_SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const REPLAY_SEGMENT_ID_RE = /^[0-9]{13}-[a-z0-9]{6}$/;
