/**
 * Who may be recorded (docs/observability.md). Small on purpose: +client.ts imports it on every
 * page, and only a yes here loads the recorder chunk (rrweb).
 */
import { allowsSessionRecording, isClientAnalyticsAllowed, readConsentFromBrowser, readCookieValue } from '../consent/consent'
import { REPLAY_FORCE_COOKIE, REPLAY_PUBLIC_ENABLED } from './replay-config'

/**
 * 'forced': this browser has the test cookie; records every session, on any host (local dev too).
 * 'sampled': analytics was allowed on the production site; the recorder samples.
 * null: nothing is recorded.
 * Both need a yes given under the policy that names recordings.
 */
export type ReplayAccess = 'forced' | 'sampled'

export function replayAccess(): ReplayAccess | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  // Chunks are gzipped in the browser; without CompressionStream (old Safari) we do not record.
  if (typeof (globalThis as { CompressionStream?: unknown }).CompressionStream !== 'function') return null
  if (!allowsSessionRecording(readConsentFromBrowser())) return null
  if (readCookieValue(document.cookie, REPLAY_FORCE_COOKIE) === '1') return 'forced'
  if (REPLAY_PUBLIC_ENABLED && isClientAnalyticsAllowed()) return 'sampled'
  return null
}
