import { gzipSync } from 'node:zlib';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replayRouter, resetReplayRateLimitsForTests } from '../../server/replay/replay-route';
import { memoryReplayStore, setReplayStoreForTests } from '../../server/replay/replay-store';
import { getReplayChunk, getReplayManifest, listReplays, summarizeReplay } from '../../server/replay/replays';
import { parseChunkKey } from '../../server/replay/replay-chunk';
import { CONSENT_POLICY_VERSION } from '../../utils/consent/consent';

const app = new Hono().route('/api/replay', replayRouter);
const CONSENT_ID = "0b5f0d1e-8c2a-4c3e-9a51-6f4d2b7e9c10";
const consentCookie = (analytics: boolean, p = CONSENT_POLICY_VERSION) => `as_consent=${encodeURIComponent(JSON.stringify({ v: 1, id: CONSENT_ID, analytics, updatedAt: '2026-12-30T00:00:00Z', p }))}`;
const CONSENT = consentCookie(true);
const DECLINED = consentCookie(false);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const SID = 'sess-0000-1111-2222';

function segmentId(ms = Date.now()) {
  return `${ms}-abc123`;
}

function chunk(path: string, extra: unknown[] = []) {
  const t = Date.now();
  return gzipSync(
    JSON.stringify({
      v: 1,
      meta: { path, width: 1280, height: 800 },
      events: [
        { type: 4, timestamp: t, data: { href: `https://www.ashtonspina.com${path}`, width: 1280, height: 800 } },
        { type: 2, timestamp: t + 1, data: { node: {}, initialOffset: { top: 0, left: 0 } } },
        { type: 3, timestamp: t + 500, data: { source: 2, type: 2, id: 5, x: 10, y: 10 } },
        ...extra,
      ],
    }),
  );
}

function post(body: Uint8Array, opts: { sid?: string; seg?: string; seq?: number; cookie?: string; ua?: string } = {}) {
  const q = new URLSearchParams({ sid: opts.sid ?? SID, seg: opts.seg ?? segmentId(), seq: String(opts.seq ?? 0) });
  return app.request(`/api/replay?${q}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', cookie: opts.cookie ?? CONSENT, 'user-agent': opts.ua ?? UA },
    body: body as BodyInit,
  });
}

describe('POST /api/replay', () => {
  let store: ReturnType<typeof memoryReplayStore>;

  beforeEach(() => {
    store = memoryReplayStore();
    setReplayStoreForTests(store);
    resetReplayRateLimitsForTests();
  });

  afterEach(() => setReplayStoreForTests(null));

  it('stores a valid chunk under the day, session and segment, with template and marker counts in the name', async () => {
    const seg = segmentId();
    const res = await post(
      chunk('/archive', [
        { type: 5, timestamp: Date.now() + 900, data: { tag: 'as:frustration', payload: { kind: 'rage_click', label: 'Hae' } } },
        { type: 5, timestamp: Date.now() + 950, data: { tag: 'as:frustration', payload: { kind: 'dead_click', label: 'Kortti' } } },
        { type: 5, timestamp: Date.now() + 990, data: { tag: 'as:error', payload: { name: 'TypeError' } } },
      ]),
      { seg, seq: 3 },
    );
    expect(res.status).toBe(204);
    const [key] = [...store.objects.keys()];
    const parsed = parseChunkKey(key);
    expect(parsed).toMatchObject({ sessionId: SID, segmentId: seg, seq: 3, template: 'archive', markers: { rage: 1, dead: 1, errors: 1 } });
    expect(parsed?.day).toBe(new Date().toISOString().slice(0, 10));
  });

  it('stores nothing without analytics consent, with declined consent, or for a bot', async () => {
    expect((await post(chunk('/'), { cookie: '' })).status).toBe(204);
    expect((await post(chunk('/'), { cookie: DECLINED })).status).toBe(204);
    // A yes from before the policy named recordings.
    expect((await post(chunk('/'), { cookie: consentCookie(true, '2026-11-25') })).status).toBe(204);
    expect((await post(chunk('/'), { ua: 'Googlebot/2.1 (+http://www.google.com/bot.html)' })).status).toBe(204);
    expect(store.objects.size).toBe(0);
  });

  it('refuses pages that are never recorded, malformed ids, stale segments and non-gzip bodies', async () => {
    expect((await post(chunk('/profile'))).status).toBe(400);
    expect((await post(chunk('/recordings'))).status).toBe(400);
    for (const path of ['/ledger', '/ledger/x', '/something-new']) expect((await post(chunk(path))).status).toBe(400);
    expect((await post(chunk('/'), { sid: 'bad id!' })).status).toBe(400);
    expect((await post(chunk('/'), { seg: 'nope' })).status).toBe(400);
    expect((await post(chunk('/'), { seg: segmentId(Date.now() - 5 * 86_400_000) })).status).toBe(400);
    expect((await post(new TextEncoder().encode('{"v":1}'))).status).toBe(400);
    expect(store.objects.size).toBe(0);
  });

  it('rate limits one address', async () => {
    let last = 0;
    for (let i = 0; i < 45; i++) last = (await post(chunk('/'), { seq: i })).status;
    expect(last).toBe(429);
  });
});

describe('reading replays', () => {
  it('lists sessions of a day with markers, builds the manifest and summarises the timeline', async () => {
    const store = memoryReplayStore();
    setReplayStoreForTests(store);
    resetReplayRateLimitsForTests();
    const seg = segmentId();
    await post(chunk('/archive'), { seg, seq: 0 });
    await post(chunk('/archive', [{ type: 5, timestamp: Date.now() + 2000, data: { tag: 'as:frustration', payload: { kind: 'dead_click', label: 'Apply', selector: 'main button' } } }]), { seg, seq: 1 });
    await post(chunk('/media'), { sid: 'other-session-1', seg, seq: 0 });
    const day = new Date().toISOString().slice(0, 10);

    const list = await listReplays({ day }, store);
    expect(list.total).toBe(2);
    const row = list.sessions.find((s) => s.sessionId === SID)!;
    expect(row).toMatchObject({ chunks: 2, segments: 1, templates: ['archive'], markers: { rage: 0, dead: 1, errors: 0 } });
    expect((await listReplays({ day, onlyWithSignals: true }, store)).sessions.map((s) => s.sessionId)).toEqual([SID]);
    expect((await listReplays({ day, template: 'writing' }, store)).sessions.map((s) => s.sessionId)).toEqual(['other-session-1']);

    const manifest = await getReplayManifest({ sessionId: SID, day }, store);
    expect(manifest.segments).toHaveLength(1);
    expect(manifest.segments[0].chunks.map((c) => c.seq)).toEqual([0, 1]);
    const gz = await getReplayChunk({ sessionId: SID, day, segmentId: seg, file: manifest.segments[0].chunks[1].file }, store);
    expect(gz).not.toBeNull();

    const summary = await summarizeReplay({ sessionId: SID, day }, store);
    expect(summary.stats.signals).toEqual({ dead_click: 1 });
    expect(summary.narrative.some((line) => line.includes('DEAD CLICK') && line.includes('"Apply"'))).toBe(true);
    expect(summary.playerUrl).toContain(`replay=${SID}`);
    setReplayStoreForTests(null);
  });

  it('rejects path traversal in the chunk file name', async () => {
    await expect(getReplayChunk({ sessionId: SID, day: '2026-10-22', segmentId: segmentId(), file: '../../secret' }, memoryReplayStore())).rejects.toThrow(/Invalid/);
  });
});
