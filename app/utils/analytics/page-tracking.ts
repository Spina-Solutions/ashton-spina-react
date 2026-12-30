/**
 * Visits and page views, after jobcrawls' session-attribution.ts and page-dwell-tracker.ts:
 *
 *   session_started  once per visit (no as_sid cookie at load): landing page, referrer host, UTM
 *                    tags, in-app browser and click-id names. The channel is worked out when it is
 *                    read (utils/analytics/traffic-source.ts), so the rules can change later.
 *   page_view        every page, the first one and each client-side navigation.
 *   page_dwell       when the visitor leaves a page (navigation, tab hidden, closed): how long it
 *                    was visible. Hidden time does not count.
 *
 * Paths are sent without query string or hash. Everything goes through track(), so it is held
 * until the banner is answered and sent only with consent. Private pages send nothing.
 */
import { track } from './track'
import { getOrCreateSessionId, isNewSession } from './ids'
import { detectClickIdParam, detectInAppBrowser, isSignInOrOwnHost } from './traffic-source'
import { isPrivatePath, pageTemplateForPath } from './page-template'

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const
/** Shorter visible time than this is a bounce through the page, not a view worth a dwell row. */
const MIN_DWELL_MS = 1000
/** A tab left open overnight is not 14 hours of reading. */
const MAX_DWELL_MS = 30 * 60 * 1000

let started = false
let current: { path: string; visibleMs: number; visibleSince: number | null } | null = null

function referrerHost(): string | undefined {
  if (!document.referrer) return undefined
  try {
    const host = new URL(document.referrer).hostname
    return host === location.hostname || isSignInOrOwnHost(host) ? undefined : host
  } catch {
    return undefined
  }
}

function pageParams(path: string) {
  return { path, template: pageTemplateForPath(path) }
}

function flushDwell(reason: string): void {
  if (!current) return
  const now = performance.now()
  const visible = current.visibleMs + (current.visibleSince !== null ? now - current.visibleSince : 0)
  current.visibleMs = 0
  current.visibleSince = document.visibilityState === 'visible' ? now : null
  if (visible < MIN_DWELL_MS || isPrivatePath(current.path)) return
  track('page_dwell', { ...pageParams(current.path), visible_ms: Math.round(Math.min(visible, MAX_DWELL_MS)), reason })
}

function startPage(path: string): void {
  current = { path, visibleMs: 0, visibleSince: document.visibilityState === 'visible' ? performance.now() : null }
  if (!isPrivatePath(path)) track('page_view', pageParams(path))
}

/** Call once from pages/+client.ts. */
export function initPageTracking(): void {
  if (typeof window === 'undefined' || started) return
  started = true
  getOrCreateSessionId()
  if (isNewSession() && !isPrivatePath(location.pathname)) {
    const search = new URLSearchParams(location.search)
    const params: Record<string, string | undefined> = {
      ...pageParams(location.pathname),
      landing_path: location.pathname,
      referrer_host: referrerHost(),
      locale: document.documentElement.lang || undefined,
      in_app_browser: detectInAppBrowser(navigator.userAgent) ?? undefined,
      click_id_param: detectClickIdParam(search) ?? undefined,
    }
    for (const name of UTM) params[name] = search.get(name)?.slice(0, 100) || undefined
    track('session_started', params)
  }
  startPage(location.pathname)

  document.addEventListener('visibilitychange', () => {
    if (!current) return
    if (document.visibilityState === 'hidden') {
      // The last moment a closing tab is guaranteed to run code: send what this page has so far.
      flushDwell('hidden')
    } else if (current.visibleSince === null) {
      current.visibleSince = performance.now()
    }
  })
}

/** Call from pages/+onPageTransitionEnd.ts after a client-side navigation. */
export function trackClientNavigation(): void {
  if (!started || !current) return
  const path = location.pathname
  if (path === current.path) return
  flushDwell('navigation')
  startPage(path)
}
