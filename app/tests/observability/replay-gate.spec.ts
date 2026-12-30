// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONSENT_CHANGED_EVENT, CONSENT_POLICY_VERSION, allowsSessionRecording, buildConsent, hasAnalyticsConsent } from '../../utils/consent/consent'
import { isReplayRecordedPath } from '../../utils/replay/replay-config'
import { replayAccess } from '../../utils/replay/replay-gate'

const recorder = vi.hoisted(() => ({ startSessionReplay: vi.fn(), stopSessionReplay: vi.fn() }))
vi.mock('../../utils/replay/replay-recorder', () => recorder)

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const choice = (analytics: boolean, policy: string = CONSENT_POLICY_VERSION) => buildConsent(analytics, ID, new Date(), policy)
const setConsent = (c: ReturnType<typeof choice>) => { document.cookie = `as_consent=${encodeURIComponent(JSON.stringify(c))}; path=/` }

beforeEach(() => {
  vi.stubGlobal('CompressionStream', class {})
  document.cookie = 'as_replay_dev=1; path=/'
})
afterEach(() => {
  document.cookie = 'as_consent=; max-age=0; path=/'
  document.cookie = 'as_replay_dev=; max-age=0; path=/'
  vi.unstubAllGlobals()
})

describe('who may be recorded', () => {
  it('needs a yes given under the policy that names recordings', () => {
    expect(replayAccess()).toBeNull()
    setConsent(choice(false))
    expect(replayAccess()).toBeNull()
    const older = choice(true, "2026-01-01")
    setConsent(older)
    expect(hasAnalyticsConsent(older)).toBe(true)
    expect(allowsSessionRecording(older)).toBe(false)
    expect(replayAccess()).toBeNull()
    setConsent(choice(true))
    expect(replayAccess()).toBe('forced')
  })

  it('records nothing on another host without the test cookie', () => {
    document.cookie = 'as_replay_dev=; max-age=0; path=/'
    setConsent(choice(true))
    expect(replayAccess()).toBeNull()
  })
})

describe('which pages may be recorded', () => {
  it('records public pages', () => {
    for (const path of ['/', '/consulting', '/consulting/smg-real-estate', '/travel', '/media/some-article', '/privacy']) expect([path, isReplayRecordedPath(path)]).toEqual([path, true])
  })
  it('never records private pages, nor unknown ones', () => {
    for (const path of ['/ledger', '/ledger/x', '/recordings', '/something-new']) expect([path, isReplayRecordedPath(path)]).toEqual([path, false])
  })
})

describe('starting and stopping', () => {
  it('starts when the visitor says yes and stops when the yes is withdrawn', async () => {
    const { initFrustrationAndReplay } = await import('../../utils/replay/init-replay')
    initFrustrationAndReplay()
    expect(recorder.startSessionReplay).not.toHaveBeenCalled()
    const answer = (c: ReturnType<typeof choice>) => { setConsent(c); document.dispatchEvent(new CustomEvent(CONSENT_CHANGED_EVENT, { detail: c })) }
    answer(choice(true))
    await vi.waitFor(() => expect(recorder.startSessionReplay).toHaveBeenCalledTimes(1), 3000)
    answer(choice(false))
    await vi.waitFor(() => expect(recorder.stopSessionReplay).toHaveBeenCalledTimes(1))
  })
})
