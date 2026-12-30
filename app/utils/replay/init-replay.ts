/**
 * Client entry, called once from pages/+client.ts: installs the frustration detector on every page
 * and starts the session recorder (a lazy chunk) when replay-gate.ts allows it, now or when the
 * visitor says yes later on this page. A withdrawn yes stops it at once.
 */
import { CONSENT_CHANGED_EVENT, isClientAnalyticsAllowed, type Consent } from '../consent/consent'
import { sendBeacon } from '../analytics/track'
import { isPrivatePath } from '../analytics/page-template'
import { installFrustrationDetector } from './frustration-detector'
import { replayAccess } from './replay-gate'
import { FRUSTRATION_EVENT } from './replay-config'

let initialized = false
let replayStarted = false

const decodePath = (path: string): string => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

function whenIdle(task: () => void, timeout: number): void {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(task, { timeout })
  else setTimeout(task, 200)
}

function maybeStartReplay(): void {
  if (replayStarted || !replayAccess()) return
  replayStarted = true
  // The chunk is fetched at once; only the first snapshot waits, for a short idle moment, or
  // visits of a few seconds would never be recorded.
  import('./replay-recorder')
    .then(m => whenIdle(() => {
      // Asked again: the answer may have changed while the chunk loaded.
      const access = replayAccess()
      if (access) m.startSessionReplay(access)
      else replayStarted = false
    }, 500))
    .catch(() => {
      // The chunk failed to load (offline, blocked): no recording of this page.
    })
}

function stopReplay(): void {
  if (!replayStarted) return
  replayStarted = false
  import('./replay-recorder').then(m => m.stopSessionReplay()).catch(() => {})
}

export function initFrustrationAndReplay(): void {
  if (initialized || typeof window === 'undefined') return
  initialized = true
  installFrustrationDetector({
    onSignal: signal => {
      if (isPrivatePath(signal.path)) return
      try {
        window.dispatchEvent(new CustomEvent(FRUSTRATION_EVENT, { detail: signal }))
      } catch {
        // Markers are optional.
      }
      if (!isClientAnalyticsAllowed()) return
      sendBeacon('frustration', { kind: signal.kind, selector: signal.selector, label: signal.label, clicks: signal.clicks, path: decodePath(signal.path) })
    },
  })
  maybeStartReplay()
  document.addEventListener(CONSENT_CHANGED_EVENT, event => {
    // At idle, not in the frame after the tap on "Allow statistics".
    if ((event as CustomEvent<Consent>).detail.analytics) whenIdle(maybeStartReplay, 2000)
    else stopReplay()
  })
}
