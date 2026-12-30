/**
 * First-party product events: POST /api/track-event (server/analytics/track-event-route.ts), one
 * beacon per event, the way jobcrawls does it (utils/analytics/track-event-beacon.ts and
 * pending-product-events.ts). Replaces the old Google Analytics `track()`.
 *
 * Consent: sent only with analytics consent on the production host. While the visitor has not
 * answered the banner, events wait in memory (never storage) and go out if they say yes, tagged
 * with `pre_consent_delay_ms`; a "no" or leaving the page drops them. Nothing at all goes out
 * without consent (jobcrawls' rule since its spec 18).
 *
 * Never put personal data in params: no emails, names, free text a visitor typed.
 */
import { isClientAnalyticsAllowed, isClientAnalyticsPendingConsent } from '../consent/consent'

import type { EventParams, ProductEventName } from '../consent/consent-choice'
// The event vocabulary lives in ../consent/consent-choice.ts.
export type { EventParams, ProductEventName }

export const TRACK_EVENT_ENDPOINT = '/api/track-event'

const MAX_QUEUED = 25
const MAX_QUEUE_AGE_MS = 5 * 60 * 1000
type Queued = { eventName: ProductEventName; params: EventParams; at: number }
let queue: Queued[] = []

function clean(params: EventParams): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {}
  for (const [k, v] of Object.entries(params)) if (v !== undefined) out[k] = v
  return out
}

export function sendBeacon(eventName: ProductEventName, params: EventParams): void {
  if (typeof window === 'undefined') return
  try {
    const body = JSON.stringify({ eventName, params: clean(params) })
    if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon(TRACK_EVENT_ENDPOINT, new Blob([body], { type: 'application/json' }))) return
    void fetch(TRACK_EVENT_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {})
  } catch {
    // Analytics must never break the app.
  }
}

/** Record a product event. Fire and forget. */
export function track(eventName: ProductEventName, params: EventParams = {}): void {
  try {
    if (isClientAnalyticsAllowed()) {
      sendBeacon(eventName, params)
      return
    }
    if (isClientAnalyticsPendingConsent()) {
      if (queue.length >= MAX_QUEUED) queue.shift()
      queue.push({ eventName, params, at: Date.now() })
      return
    }
    queue = []
  } catch {
    // Analytics must never break the app.
  }
}

/** After the visitor says yes: send what was held. */
export function flushPendingEvents(): void {
  const pending = queue
  queue = []
  if (!isClientAnalyticsAllowed()) return
  const now = Date.now()
  for (const item of pending) {
    const delay = now - item.at
    if (delay <= MAX_QUEUE_AGE_MS) sendBeacon(item.eventName, { ...item.params, pre_consent_delay_ms: delay })
  }
}

/** After the visitor says no. */
export function discardPendingEvents(): void {
  queue = []
}

export function pendingEventCountForTests(): number {
  return queue.length
}
