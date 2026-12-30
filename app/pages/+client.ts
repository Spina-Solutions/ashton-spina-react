// Client entry: first-party error reporting and analytics (ported from jobcrawls).
//   - errors: utils/errors/error-reporter.ts → POST /api/client-error
//   - visits, page views, product events and web vitals: utils/analytics/ → POST /api/track-event,
//     only with analytics consent (components/CookieConsentBanner.tsx)
import { addErrorBreadcrumb, addFetchFailureBreadcrumb, installGlobalErrorHandlers } from '../utils/errors/error-reporter'
import { CONSENT_CHANGED_EVENT, hasAnalyticsConsent, readConsentFromBrowser, type Consent } from '../utils/consent/consent'
import { clearAnalyticsIds, persistAnalyticsIds } from '../utils/analytics/ids'
import { discardPendingEvents, flushPendingEvents } from '../utils/analytics/track'
import { initPageTracking } from '../utils/analytics/page-tracking'
import { initFrustrationAndReplay } from '../utils/replay/init-replay'
import { initWebVitals } from '../utils/analytics/web-vitals'

installGlobalErrorHandlers()

// Failed requests become breadcrumbs (method and path only), so an error report shows what the
// page was waiting for.
const originalFetch = window.fetch.bind(window)
window.fetch = async (input, init) => {
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  try {
    const res = await originalFetch(input, init)
    if (res.status >= 500) addFetchFailureBreadcrumb(method, url, `HTTP ${res.status}`)
    return res
  } catch (err) {
    addFetchFailureBreadcrumb(method, url, err instanceof Error ? err.name : 'error')
    throw err
  }
}

if (hasAnalyticsConsent(readConsentFromBrowser())) persistAnalyticsIds()
document.addEventListener(CONSENT_CHANGED_EVENT, (event) => {
  const consent = (event as CustomEvent<Consent>).detail
  addErrorBreadcrumb({ category: 'consent', message: consent.analytics ? 'analytics accepted' : 'analytics declined' })
  if (consent.analytics) {
    persistAnalyticsIds()
    flushPendingEvents()
  } else {
    discardPendingEvents()
    clearAnalyticsIds()
  }
})

initPageTracking()
initFrustrationAndReplay()
// After first paint: the vitals library is its own chunk.
if (document.readyState === 'complete') initWebVitals()
else window.addEventListener('load', () => initWebVitals(), { once: true })
