/**
 * The browser side of the anonymous consent tally (server/analytics/consent-tally.ts): when the
 * banner asks and how it was answered, whatever the answer. No cookie goes with it
 * (credentials: 'omit') and nothing is stored on the device: just the word and the surface.
 * Only from the production host (or the local dev switch), like everything else in analytics, and
 * never from a browser that says it is run by a program.
 *
 * An ask counts from the visitor's first scroll, tap or key (since 31 December 2026). Before that
 * every load that showed the banner counted, and most of those were programs that open one page and leave.
 */
import { CONSENT_TALLY_ENDPOINT, type ConsentTallyOutcome } from '../consent/consent-choice'
import { trackableEnvironment } from '../consent/consent'

let shownSent = false

export function sendConsentTally(outcome: ConsentTallyOutcome): void {
  try {
    if (!trackableEnvironment() || isAutomatedBrowser()) return
    // One ask per page load, even when React runs the banner's effect twice (StrictMode in dev).
    if (outcome === 'shown') {
      if (shownSent) return
      shownSent = true
    }
    void fetch(CONSENT_TALLY_ENDPOINT, {
      method: 'POST',
      // text/plain keeps it a simple request; the server parses the JSON itself.
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ outcome, surface: 'web' }),
      credentials: 'omit',
      keepalive: true,
    }).catch(() => {})
  } catch {
    // Analytics must never break the app.
  }
}

/**
 * Whether this page load starts a visit: the banner shows on every full page load until it is
 * answered, and counting each would count one person many times. A load from another site (or
 * none), that is not a reload, is the start of a visit. Client-side navigations never reach here:
 * the banner lives in the layout and stays mounted. Worked out without storing anything.
 */
export function isVisitEntryLoad(): boolean {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (nav?.type === 'reload' || nav?.type === 'back_forward') return false
    if (!document.referrer) return true
    return new URL(document.referrer).hostname !== location.hostname
  } catch {
    return true
  }
}

/** True for a browser that says a program drives it (WebDriver) or that has no window (headless). */
export function isAutomatedBrowser(): boolean {
  try {
    return navigator.webdriver === true || /headless/i.test(navigator.userAgent)
  } catch {
    return false
  }
}

/** `scroll` is left out: the page itself scrolls too, on navigation and to an anchor. */
const ACTIVITY = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

/** Runs `then` once, on the visitor's first own scroll, tap or key. Events made by a script don't count. */
export function onFirstActivity(then: () => void, on: EventTarget = window): () => void {
  const options = { capture: true, passive: true }
  const stop = () => ACTIVITY.forEach((name) => on.removeEventListener(name, hear, options))
  const hear = (event: Event) => {
    if (!event.isTrusted) return
    stop()
    then()
  }
  ACTIVITY.forEach((name) => on.addEventListener(name, hear, options))
  return stop
}
