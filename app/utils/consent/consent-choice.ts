/**
 * The analytics consent choice and the product-event vocabulary, read by the browser and
 * the server. Kept in the `as_consent` cookie. Same shape and rules as jobcrawls' `jc_consent_v1`,
 * cut down to one optional category: this site's own statistics (page views, clicks, page speed,
 * session recordings, and error reports with a session id).
 *
 * The server (/api/track-event and /api/client-error) re-checks the cookie it receives.
 */

export const CONSENT_COOKIE_NAME = 'as_consent'
export const CONSENT_SCHEMA_VERSION = 1 as const

/**
 * The cookie policy a choice was made under (the day it took effect). Bump it when what the
 * analytics category covers changes: visitors whose choice is older are asked again, with
 * their earlier choice in force until they answer.
 */
export const CONSENT_POLICY_VERSION = '2026-12-30'

/** About 180 days. */
export const CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60

/** The two analytics ids (cookies): this visit, and this browser. */
export const SESSION_ID_COOKIE = 'as_sid'
export const VISITOR_ID_COOKIE = 'as_aid'

export const TRACK_EVENT_ENDPOINT = '/api/track-event'
export const CLIENT_ERROR_ENDPOINT = '/api/client-error'

/**
 * The anonymous count of first-time banner asks (server/analytics/consent-tally.ts): how often
 * the question was shown and which answer was given, whatever the answer. No cookie, no id, no
 * params: one of these words and where it was asked, added to that day's totals. It is what tells
 * low traffic apart from a low opt-in rate.
 */
export const CONSENT_TALLY_ENDPOINT = '/api/consent-tally'
export const CONSENT_TALLY_OUTCOMES = ['shown', 'allow', 'decline'] as const
export type ConsentTallyOutcome = (typeof CONSENT_TALLY_OUTCOMES)[number]
export const CONSENT_TALLY_SURFACES = ['web'] as const
export type ConsentTallySurface = (typeof CONSENT_TALLY_SURFACES)[number]

export type Consent = {
  v: typeof CONSENT_SCHEMA_VERSION
  /** Random id of this choice, logged with it so a choice can be found again on request. */
  id: string
  analytics: boolean
  updatedAt: string
  /** CONSENT_POLICY_VERSION the choice was made under. */
  p: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const POLICY = /^\d{4}-\d{2}-\d{2}$/

export function readCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0 || part.slice(0, eq).trim() !== name) continue
    const value = part.slice(eq + 1).trim()
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }
  return null
}

export function parseConsentJson(raw: string | null | undefined): Consent | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const c = parsed as Record<string, unknown>
  if (c.v !== CONSENT_SCHEMA_VERSION || typeof c.analytics !== 'boolean') return null
  if (typeof c.id !== 'string' || !UUID.test(c.id)) return null
  if (typeof c.updatedAt !== 'string' || !c.updatedAt) return null
  if (typeof c.p !== 'string' || !POLICY.test(c.p)) return null
  return { v: CONSENT_SCHEMA_VERSION, id: c.id, analytics: c.analytics, updatedAt: c.updatedAt, p: c.p }
}

/** From a Cookie header or document.cookie. */
export function parseConsentFromCookieString(cookieHeader: string | null | undefined): Consent | null {
  return parseConsentJson(readCookieValue(cookieHeader, CONSENT_COOKIE_NAME))
}

export function hasAnalyticsConsent(consent: Consent | null | undefined): boolean {
  return consent?.analytics === true
}

/** A choice made under the current policy. Older choices still apply but the visitor is asked again. */
export function isConsentChoiceCurrent(consent: Consent | null | undefined, policy: string = CONSENT_POLICY_VERSION): boolean {
  return !!consent && consent.p >= policy
}

export function buildConsent(analytics: boolean, id: string, now: Date = new Date(), policy: string = CONSENT_POLICY_VERSION): Consent {
  return { v: CONSENT_SCHEMA_VERSION, id, analytics, updatedAt: now.toISOString(), p: policy }
}

/**
 * The only hosts analytics may go to. A local dev server or a preview elsewhere would otherwise
 * write into the production event log (there is no separate one).
 */
export const PRODUCTION_HOSTNAMES = ['www.ashtonspina.com', 'ashtonspina.com'] as const

export function isProductionHostname(hostname: string): boolean {
  return (PRODUCTION_HOSTNAMES as readonly string[]).includes(hostname)
}

/** A random v4 UUID (crypto.randomUUID where there is one). */
export function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

export type EventParams = Record<string, string | number | boolean | null | undefined>

/** Every event name the site sends. Add new ones here so the read tools see one vocabulary. */
export type ProductEventName =
  | 'session_started'
  | 'page_view'
  | 'page_dwell'
  | 'web_vitals'
  | 'consent_choice'
  /** A rage, dead or error click (utils/replay/frustration-detector.ts). */
  | 'frustration'
  | 'consulting_enquiry_click'
  | 'linkedin_click'
