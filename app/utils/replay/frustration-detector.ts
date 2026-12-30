/**
 * Frustration signals (spec 18, docs/specs/features/18-session-replay-and-frustration-signals.md), our version of Datadog RUM's frustration signals. Three kinds:
 *
 *   - rage_click: 3+ clicks within RAGE_GAP_MS of each other, within RAGE_RADIUS_PX of the first.
 *     Reported once per burst, when it ends, with the click count.
 *   - dead_click: a click on something that looks clickable (a link, a button, an ARIA widget role,
 *     or `cursor: pointer`) after which nothing happens for DEAD_WINDOW_MS: no DOM mutation, no URL
 *     change, no scroll, no network request, no copy, no page leave.
 *   - error_click: a reported error within ERROR_WINDOW_MS after a click.
 *
 * A signal goes to the product-event beacon as `frustration` (consent-gated, like hover), so it
 * lands in the lake and the Traffic page's Frustration view, and is dispatched on window as
 * FRUSTRATION_EVENT so the replay recorder can mark it on the recording.
 *
 * Element labels are the visible text or aria-label of the clicked control, cut to 60 characters,
 * and never anything typed: inputs are labelled by their type only, and text inside
 * [data-replay-mask] or anything that looks like an email address is replaced by "***". On pages
 * that are never recorded (profile, account, ...) every label is "***": those pages show the
 * visitor's own data, and a rage click on the profile heading sent their name (2026-11-06). There
 * the label instead names where the click was, from the ids we write in the markup
 * (`*** (profile-panel-cv > section-experience)`, see describeArea), never from page text: without
 * it, 36 dead clicks on the profile in a month were just "button" (2026-11-25).
 */
import { ERROR_REPORTED_EVENT, REPLAY_MASK_SELECTOR, isReplayRecordedPath } from './replay-config';

export type FrustrationKind = 'rage_click' | 'dead_click' | 'error_click';

export interface FrustrationSignal {
  kind: FrustrationKind;
  /** Stable-ish element key: landmark plus tag plus the most specific attribute, e.g. `header button[aria-label]`. */
  selector: string;
  /** Visible text or aria-label, masked where needed, at most 60 characters. */
  label: string;
  /** Rage clicks only: clicks in the burst. */
  clicks?: number;
  path: string;
  at: number;
}


export const RAGE_MIN_CLICKS = 3;
export const RAGE_GAP_MS = 700;
export const RAGE_RADIUS_PX = 40;
export const DEAD_WINDOW_MS = 1000;
export const ERROR_WINDOW_MS = 1000;

/** React's hydration-mismatch errors (#418, #423, #425), minified or not. Pure, exported for tests. */
export function isHydrationError(message: string): boolean {
  return /Minified React error #(418|423|425)\b/.test(message) || /hydrat/i.test(message);
}
/** At most this many signals per page load, and one per kind and element per DEDUPE_MS. */
export const MAX_SIGNALS_PER_PAGE = 20;
export const DEDUPE_MS = 10_000;

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'summary',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[onclick]',
].join(',');

/** Clicks that cannot be dead: they focus a field, or their effect happens outside this page. */
const NEVER_DEAD_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable]',
  'label',
  'a[target="_blank"]',
  'a[download]',
  'a[href^="mailto:"]',
  'a[href^="tel:"]',
  '[disabled]',
  '[aria-disabled="true"]',
  // The option already chosen: tapping it again rightly changes nothing.
  '[aria-selected="true"]',
  '[aria-checked="true"]',
  '[aria-current="page"]',
  'video',
  'audio',
  'canvas',
  'iframe',
  // A control whose effect lands outside the page, which the DOM never shows: the system share
  // sheet (navigator.share). The job page's Share button read as the top dead click (Nov 2026).
  '[data-effect-outside-page]',
].join(',');

/** Block elements holding prose: repeated clicks on one that is not clickable are not rage. */
const PROSE_BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'DL', 'DD', 'DT', 'SECTION', 'ARTICLE', 'MAIN', 'BLOCKQUOTE', 'TD', 'PRE']);

const LANDMARK_SELECTOR = 'header, nav, main, footer, aside, dialog, [role="dialog"], form';

function cssEscapeAttr(value: string): string {
  return value.replace(/["\\]/g, '').slice(0, 40);
}

/** The control a click was really aimed at: the nearest interactive ancestor, or the element itself. */
export function actionableElement(target: Element): Element {
  return target.closest(INTERACTIVE_SELECTOR) ?? target;
}

export function describeSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const testId = el.getAttribute('data-testid') || el.getAttribute('data-track-hover');
  let attr = '';
  if (el.id && !/\d{3,}|^:r/.test(el.id)) attr = `#${cssEscapeAttr(el.id)}`;
  else if (testId) attr = `[data-testid="${cssEscapeAttr(testId)}"]`;
  else if (el.getAttribute('aria-label')) attr = '[aria-label]';
  else if (el.getAttribute('role')) attr = `[role="${cssEscapeAttr(el.getAttribute('role')!)}"]`;
  else if (el.getAttribute('type')) attr = `[type="${cssEscapeAttr(el.getAttribute('type')!)}"]`;
  const landmark = el.parentElement?.closest(LANDMARK_SELECTOR);
  const prefix = landmark ? `${landmark.tagName.toLowerCase()} ` : '';
  return `${prefix}${tag}${attr}`;
}

/** An id written in our own markup: lowercase words and hyphens only, so never generated or data-derived. */
const AUTHORED_ID = /^[a-z]+(?:-[a-z]+)*$/;

function authoredId(node: Element | null | undefined): string {
  const id = node?.id ?? '';
  return id && id.length <= 40 && AUTHORED_ID.test(id) ? id : '';
}

/**
 * Where on the page a control sits, from ids written in our own markup: the tab panel it is in
 * (when there is one) and the nearest id around it, e.g. `profile-panel-cv > section-experience`.
 * Only ids that are lowercase words and hyphens count, so React's generated ids, numbered ids and
 * anything built from data are skipped. Empty when there are none.
 */
export function describeArea(el: Element): string {
  let nearest = '';
  for (let node = el.parentElement; node && !nearest; node = node.parentElement) nearest = authoredId(node);
  const panel = authoredId(el.closest('[role="tabpanel"]'));
  return [...new Set([panel, nearest].filter(Boolean))].join(' > ');
}

/** The label on a page that is never recorded: no text from the page, only where the click was. */
export function describeMaskedLabel(el: Element): string {
  const area = describeArea(el);
  return area ? `*** (${area})` : '***';
}

export function describeLabel(el: Element): string {
  if (el.closest(REPLAY_MASK_SELECTOR)) return '***';
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return `${tag.toLowerCase()}:${el.getAttribute('type') ?? 'text'}`;
  const raw = el.getAttribute('aria-label') || el.getAttribute('title') || (el as HTMLElement).innerText || el.textContent || '';
  const text = raw.trim().replace(/\s+/g, ' ').slice(0, 60);
  if (/\S+@\S+\.\S+/.test(text)) return '***';
  return text;
}

function looksClickable(el: Element): boolean {
  if (el.matches(INTERACTIVE_SELECTOR)) return true;
  try {
    return window.getComputedStyle(el).cursor === 'pointer';
  } catch {
    return false;
  }
}

function currentPath(): string {
  return window.location.pathname;
}

interface Burst {
  x: number;
  y: number;
  count: number;
  lastAt: number;
  el: Element;
  /** The element actually clicked: a text field inside a button-like wrapper is not the wrapper. */
  target: Element;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface FrustrationDetectorOptions {
  onSignal: (signal: FrustrationSignal) => void;
  now?: () => number;
  /** Tests dispatch synthetic clicks; in the app, clicks made by code (el.click()) are ignored. */
  acceptUntrustedClicks?: boolean;
}

/** Our own beacons fire on clicks too; a request to one of them is not the page reacting. */
const BEACON_PATHS = ['/api/track-event', '/api/client-error', '/api/replay'];

function isOwnBeacon(url: string): boolean {
  return BEACON_PATHS.some((p) => url.includes(p));
}

/**
 * Installs the listeners and returns a teardown. Safe to call once per page; listeners are passive
 * and capture-phase on window, so nothing the app does with stopPropagation hides a click from them.
 */
export function installFrustrationDetector(options: FrustrationDetectorOptions): () => void {
  const now = options.now ?? (() => Date.now());
  let lastActivityAt = 0;
  let lastClick: { at: number; el: Element; errorReported: boolean } | null = null;
  let burst: Burst | null = null;
  let sent = 0;
  const lastSentByKey = new Map<string, number>();
  const pendingDeadChecks = new Set<ReturnType<typeof setTimeout>>();

  const markActivity = () => {
    lastActivityAt = now();
  };

  const emit = (kind: FrustrationKind, el: Element, extra: Partial<FrustrationSignal> = {}) => {
    if (sent >= MAX_SIGNALS_PER_PAGE) return;
    const selector = describeSelector(el);
    const key = `${kind}|${selector}`;
    const at = now();
    const previous = lastSentByKey.get(key);
    if (previous !== undefined && at - previous < DEDUPE_MS) return;
    lastSentByKey.set(key, at);
    sent += 1;
    const path = currentPath();
    const label = isReplayRecordedPath(path) ? describeLabel(el) : describeMaskedLabel(el);
    options.onSignal({ kind, selector, label, path, at, ...extra });
  };

  const endBurst = () => {
    if (!burst) return;
    const finished = burst;
    burst = null;
    if (finished.timer) clearTimeout(finished.timer);
    if (finished.count < RAGE_MIN_CLICKS) return;
    // A triple click to select a word, a line or a field's text is not rage: skip bursts in text
    // fields, and bursts on plain text that ended with a selection. The field is checked on the
    // element clicked, not the control around it: the header search field sits inside a button,
    // so clicks placing the cursor were 19 "rage clicks" on that button in a week (2026-12-08).
    if (finished.target.closest('input, textarea, [contenteditable]') || finished.el.closest('input, textarea, [contenteditable]')) return;
    // Clicks on a block of prose (an ad's paragraph, a list item) that is not clickable are someone
    // clicking while reading, not a control that failed: one reader made most of a week's rage
    // clicks on job ad text (2026-12-08). Short inline text that looks like a link still counts.
    if (!looksClickable(finished.el) && PROSE_BLOCK_TAGS.has(finished.el.tagName)) return;
    try {
      if (!looksClickable(finished.el) && String(window.getSelection?.() ?? '').trim()) return;
    } catch {
      // No selection API: report it.
    }
    emit('rage_click', finished.el, { clicks: finished.count });
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    // A button that opens the file picker does it with fileInput.click(): the picker is outside
    // the page, so that click (made by code) is the only sign the button worked.
    if (target.matches('input[type="file"]')) {
      markActivity();
      return;
    }
    if (!event.isTrusted && !options.acceptUntrustedClicks) return;
    const el = actionableElement(target);
    const at = now();
    lastClick = { at, el, errorReported: false };

    // Rage: continue the burst if this click is close in time and space, otherwise start a new one.
    if (burst && at - burst.lastAt <= RAGE_GAP_MS && Math.hypot(event.clientX - burst.x, event.clientY - burst.y) <= RAGE_RADIUS_PX) {
      burst.count += 1;
      burst.lastAt = at;
      if (burst.timer) clearTimeout(burst.timer);
    } else {
      endBurst();
      burst = { x: event.clientX, y: event.clientY, count: 1, lastAt: at, el, target, timer: null };
    }
    burst.timer = setTimeout(endBurst, RAGE_GAP_MS + 10);
    const clickBurst = burst;

    // Dead: only for things that look clickable, and never for modified clicks (new tab) or a click
    // that ends a text selection.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (target.closest(NEVER_DEAD_SELECTOR) || !looksClickable(el)) return;
    const hrefAtClick = window.location.href;
    const timer = setTimeout(() => {
      pendingDeadChecks.delete(timer);
      if (lastActivityAt >= at || window.location.href !== hrefAtClick) return;
      try {
        if (String(window.getSelection?.() ?? '').trim()) return;
      } catch {
        // No selection API: carry on.
      }
      // Part of a rage burst: that is the signal, not a dead click per click.
      if (clickBurst.count >= RAGE_MIN_CLICKS) return;
      emit('dead_click', el);
    }, DEAD_WINDOW_MS);
    pendingDeadChecks.add(timer);
  };

  const onError = (e: Event) => {
    // A hydration mismatch fires while the page finishes loading, whatever was clicked: the first
    // click on a fresh page (usually the cookie banner) would take the blame for it.
    const message = (e as CustomEvent<{ message?: string } | undefined>).detail?.message ?? '';
    if (isHydrationError(message)) return;
    const click = lastClick;
    if (!click || click.errorReported || now() - click.at > ERROR_WINDOW_MS) return;
    click.errorReported = true;
    emit('error_click', click.el);
  };

  const observer = typeof MutationObserver !== 'undefined' ? new MutationObserver(markActivity) : null;
  observer?.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });

  let perfObserver: PerformanceObserver | null = null;
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      perfObserver = new PerformanceObserver((list) => {
        if (list.getEntries().some((e) => !isOwnBeacon(e.name))) markActivity();
      });
      perfObserver.observe({ type: 'resource', buffered: false });
    }
  } catch {
    perfObserver = null;
  }

  // Not focus: clicking a button focuses it, which says nothing about whether it worked.
  const activityEvents = ['scroll', 'popstate', 'hashchange', 'copy', 'pagehide', 'beforeunload'] as const;
  // On window, capture phase: this runs before any page listener (even capture ones on document,
  // like the app banner's), so a change a handler makes at once is seen as after the click.
  window.addEventListener('click', onClick, { capture: true, passive: true });
  for (const name of activityEvents) window.addEventListener(name, markActivity, { capture: true, passive: true });
  window.addEventListener(ERROR_REPORTED_EVENT, onError);

  return () => {
    window.removeEventListener('click', onClick, { capture: true });
    for (const name of activityEvents) window.removeEventListener(name, markActivity, { capture: true });
    window.removeEventListener(ERROR_REPORTED_EVENT, onError);
    observer?.disconnect();
    perfObserver?.disconnect();
    for (const t of pendingDeadChecks) clearTimeout(t);
    if (burst?.timer) clearTimeout(burst.timer);
  };
}
