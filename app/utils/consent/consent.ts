/**
 * The analytics cookie choice, in the `as_consent` cookie. Same shape and rules as jobcrawls'
 * `jc_consent_v1` (web-app/utils/cookie-consent/), cut down to the one category ashtonspina needs:
 * progress and settings in localStorage are strictly necessary, so the only optional category is
 * first-party analytics (product events, page views, web vitals, error reports with a session id).
 *
 * Shared by the browser (the banner, the trackers) and the server (/api/track-event and
 * /api/client-error re-check the cookie they receive).
 */

import {
  CONSENT_POLICY_VERSION,
  CONSENT_COOKIE_NAME,
  CONSENT_MAX_AGE_SECONDS,
  buildConsent,
  hasAnalyticsConsent,
  isConsentChoiceCurrent,
  isProductionHostname,
  parseConsentFromCookieString,
  type Consent,
} from './consent-choice'

// The choice itself (shape, parsing, policy version) is shared with the server.
export {
  CONSENT_COOKIE_NAME,
  CONSENT_SCHEMA_VERSION,
  CONSENT_POLICY_VERSION,
  CONSENT_MAX_AGE_SECONDS,
  readCookieValue,
  parseConsentJson,
  parseConsentFromCookieString,
  hasAnalyticsConsent,
  isConsentChoiceCurrent,
  buildConsent,
  PRODUCTION_HOSTNAMES,
  isProductionHostname,
  type Consent,
} from './consent-choice'

/**
 * A yes given under the policy that names session recordings. An older yes still covers events,
 * never a recording. The browser checks it before recording and the server before storing.
 */
export function allowsSessionRecording(consent: Consent | null | undefined): boolean {
  return hasAnalyticsConsent(consent) && isConsentChoiceCurrent(consent, CONSENT_POLICY_VERSION)
}

/** Dispatched on document after a choice is saved; `detail` is the new Consent. */
export const CONSENT_CHANGED_EVENT = 'as:consent-changed'
/** Dispatched on document to reopen the banner (the footer's "Cookie settings" link). */
export const CONSENT_OPEN_EVENT = 'as:consent-open'

// ── Browser ─────────────────────────────────────────────────────────────────

/**
 * Local switch for testing the pipeline against `vike dev`: `document.cookie = "as_analytics_dev=1"`.
 * Events then go to the dev server, which keeps them in memory (no AWS without OBSERVABILITY_PREFIX).
 */
function devOverride(): boolean {
  try {
    return /(?:^|;\s*)as_analytics_dev=1/.test(document.cookie)
  } catch {
    return false
  }
}

/** The production host (or the local dev switch). Error reports need only this, not consent. */
export function trackableEnvironment(): boolean {
  if (typeof window === 'undefined') return false
  return isProductionHostname(window.location.hostname) || devOverride()
}

export function readConsentFromBrowser(): Consent | null {
  if (typeof document === 'undefined') return null
  return parseConsentFromCookieString(document.cookie)
}

/** Analytics may be sent now: a trackable host and a yes in the cookie. */
export function isClientAnalyticsAllowed(): boolean {
  return trackableEnvironment() && hasAnalyticsConsent(readConsentFromBrowser())
}

/** The only thing missing is an answer: no choice stored yet. A "no" is not pending. */
export function isClientAnalyticsPendingConsent(): boolean {
  return trackableEnvironment() && readConsentFromBrowser() === null
}

export function saveConsentInBrowser(analytics: boolean): Consent {
  const previous = readConsentFromBrowser()
  const id = previous?.id ?? (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : fallbackUuid())
  const consent = buildConsent(analytics, id, new Date(), CONSENT_POLICY_VERSION)
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${CONSENT_COOKIE_NAME}=${encodeURIComponent(JSON.stringify(consent))}; Path=/; Max-Age=${CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secure}`
  document.dispatchEvent(new CustomEvent(CONSENT_CHANGED_EVENT, { detail: consent }))
  return consent
}

export function openConsentBanner(): void {
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent(CONSENT_OPEN_EVENT))
}

function fallbackUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}
