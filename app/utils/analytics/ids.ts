/**
 * The two analytics ids, both first-party cookies written only with analytics consent (ported from
 * jobcrawls' jc_sid / jc_aid, utils/analytics/session-id.ts):
 *
 *   as_sid  this visit: a session cookie (no Max-Age), so it ends when the browser closes.
 *   as_aid  this browser: one year, so returning visits and retention can be counted.
 *
 * Without consent the session id lives in memory for the page only (it still stitches one page's
 * error report to its events), and nothing is written. persistAnalyticsIds() writes both when the
 * visitor says yes. The server only ever reads these cookies.
 */
import { readConsentFromBrowser, hasAnalyticsConsent, readCookieValue } from '../consent/consent'

export const SESSION_ID_COOKIE = 'as_sid'
export const VISITOR_ID_COOKIE = 'as_aid'
const VISITOR_MAX_AGE_SECONDS = 365 * 24 * 60 * 60

let sessionId: string | null = null
let sessionIsNew = false

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

function cookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  return readCookieValue(document.cookie, name)
}

function write(name: string, value: string, maxAge?: number): void {
  try {
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax${maxAge ? `; Max-Age=${maxAge}` : ''}${secure}`
  } catch {
    // Cookies blocked: the in-memory id still covers this page.
  }
}

function consented(): boolean {
  return hasAnalyticsConsent(readConsentFromBrowser())
}

export function getOrCreateSessionId(): string {
  if (sessionId) return sessionId
  const existing = cookie(SESSION_ID_COOKIE)
  if (existing) return (sessionId = existing)
  sessionId = newId()
  sessionIsNew = true
  if (consented()) write(SESSION_ID_COOKIE, sessionId)
  return sessionId
}

/** True when this page load started the visit (no as_sid cookie before it). */
export function isNewSession(): boolean {
  getOrCreateSessionId()
  return sessionIsNew
}

/** Called when consent is granted (and on every page load with consent). Idempotent. */
export function persistAnalyticsIds(): void {
  if (typeof document === 'undefined' || !consented()) return
  if (!cookie(SESSION_ID_COOKIE)) write(SESSION_ID_COOKIE, getOrCreateSessionId())
  // Refreshed on every visit, so it expires a year after the last one rather than the first.
  write(VISITOR_ID_COOKIE, cookie(VISITOR_ID_COOKIE) ?? newId(), VISITOR_MAX_AGE_SECONDS)
}

/** When the visitor withdraws consent the ids go with it. */
export function clearAnalyticsIds(): void {
  if (typeof document === 'undefined') return
  for (const name of [SESSION_ID_COOKIE, VISITOR_ID_COOKIE]) document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`
}

export function resetIdsForTests(): void {
  sessionId = null
  sessionIsNew = false
}
