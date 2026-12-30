// @vitest-environment jsdom
/**
 * Page transitions in the session recorder (2026-11-03 audit): the snapshot goes up at once, the
 * page-leave upload is synchronous, a back/forward-cache restore starts a new segment, a query
 * change is a navigation, and an SPA move to a never-recorded page stops recording first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Blob as NodeBlob } from 'node:buffer';
import { gunzipSync } from 'fflate';

type Emit = (event: { type: number; timestamp: number; data: unknown }, isCheckout?: boolean) => void;

const rr = vi.hoisted(() => ({
  emits: [] as Emit[],
  stops: 0,
  freezes: 0,
  custom: [] as Array<{ tag: string; payload: Record<string, unknown> }>,
}));

vi.mock('@rrweb/record', () => {
  const record = (opts: { emit: Emit }) => {
    rr.emits.push(opts.emit);
    opts.emit({ type: 4, timestamp: Date.now(), data: { href: window.location.href, width: 1, height: 1 } });
    opts.emit({ type: 2, timestamp: Date.now(), data: { node: {} } });
    return () => {
      rr.stops += 1;
    };
  };
  record.addCustomEvent = (tag: string, payload: Record<string, unknown>) => rr.custom.push({ tag, payload });
  record.freezePage = () => {
    rr.freezes += 1;
  };
  return { record };
});

const beacons: Array<{ url: string; blob: Blob }> = [];
const fetches: string[] = [];

function emit(type = 3): void {
  rr.emits.at(-1)!({ type, timestamp: Date.now(), data: { source: 2 } });
}

async function beaconEvents(i: number): Promise<Array<{ type: number }>> {
  const bytes = new Uint8Array(await beacons[i].blob.arrayBuffer());
  return JSON.parse(new TextDecoder().decode(gunzipSync(bytes))).events;
}

let reset: () => void = () => {};

const seg = (url: string) => new URL(url, 'https://www.ashtonspina.com').searchParams.get('seg');

describe('session recorder page transitions', () => {
  beforeEach(async () => {
    vi.resetModules();
    rr.emits.length = 0;
    rr.stops = 0;
    rr.freezes = 0;
    rr.custom.length = 0;
    beacons.length = 0;
    fetches.length = 0;
    sessionStorage.clear();
    window.history.replaceState(null, '', '/archive');
    // jsdom's Blob has no stream(), which the recorder's CompressionStream gzip needs.
    vi.stubGlobal('Blob', NodeBlob);
    // Only the 1s URL poll and the 10s flush timer; the snapshot upload's setTimeout stays real.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      fetches.push(url);
      return new Response(null, { status: 204 });
    }));
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: (url: string, blob: Blob) => {
        beacons.push({ url, blob });
        return true;
      },
    });
    const mod = await import('../../utils/replay/replay-recorder');
    reset = mod.resetSessionReplayForTests;
    mod.startSessionReplay('forced');
  });

  afterEach(() => {
    reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('uploads the first snapshot right away instead of waiting for the 10s timer', async () => {
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    expect(fetches[0]).toContain('seq=0');
  });

  it('sends what is pending on pagehide in the same tick, gzipped, by beacon', async () => {
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    emit();
    emit();
    window.dispatchEvent(new Event('pagehide'));
    expect(beacons).toHaveLength(1);
    expect(beacons[0].url).toContain('seq=1');
    expect(await beaconEvents(0)).toHaveLength(2);
  });

  it('starts a new segment with a fresh snapshot when the page comes back from the bfcache', async () => {
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    const first = seg(fetches[0]);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(rr.stops).toBe(1);
    expect(rr.emits).toHaveLength(2);
    await vi.waitFor(() => expect(fetches).toHaveLength(2));
    expect(seg(fetches[1])).not.toBe(first);
    expect(fetches[1]).toContain('seq=0');
  });

  it('ignores a pageshow that is not a cache restore', () => {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(rr.stops).toBe(0);
    expect(rr.emits).toHaveLength(1);
  });

  it('marks a query-string change (the next results page) as a navigation', () => {
    window.history.pushState(null, '', '/archive?page=2');
    vi.advanceTimersByTime(1100);
    expect(rr.custom).toContainEqual({ tag: 'as:nav', payload: { path: '/archive', search: '?page=2' } });
  });

  it('stops before a never-recorded page renders when Vike starts the transition', async () => {
    await vi.waitFor(() => expect(fetches).toHaveLength(1));
    emit();
    window.dispatchEvent(new CustomEvent('as:page-transition-start', { detail: { url: '/profile' } }));
    expect(rr.stops).toBe(1);
    // What was recorded on the search page still goes up.
    await vi.waitFor(() => expect(fetches).toHaveLength(2));
  });

  it('keeps recording through a transition to another recorded page', () => {
    window.dispatchEvent(new CustomEvent('as:page-transition-start', { detail: { url: '/travel' } }));
    expect(rr.stops).toBe(0);
  });

  describe('DOM changes are written out at idle, not inside a render or a tap (TEC-855)', () => {
    const FLUSH = 'as:flush-mutations';

    it('freezes rrweb as soon as it starts recording', () => {
      expect(rr.freezes).toBeGreaterThanOrEqual(1);
    });

    it('asks rrweb to write out held changes at the next idle moment after the DOM changes', async () => {
      const idle: Array<() => void> = [];
      vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
        idle.push(cb);
        return idle.length;
      });
      document.body.appendChild(document.createElement('div'));
      document.body.appendChild(document.createElement('span'));
      await Promise.resolve();
      expect(idle).toHaveLength(1);
      expect(rr.custom.filter((c) => c.tag === FLUSH)).toHaveLength(0);
      idle[0]();
      expect(rr.custom.filter((c) => c.tag === FLUSH)).toHaveLength(1);
    });

    it('drops the flush marker and freezes again after any event that is not a mutation', async () => {
      await vi.waitFor(() => expect(fetches).toHaveLength(1));
      const before = rr.freezes;
      rr.emits.at(-1)!({ type: 3, timestamp: Date.now(), data: { source: 0 } });
      expect(rr.freezes).toBe(before);
      rr.emits.at(-1)!({ type: 5, timestamp: Date.now(), data: { tag: FLUSH, payload: {} } });
      expect(rr.freezes).toBe(before + 1);
      emit();
      expect(rr.freezes).toBe(before + 2);
      window.dispatchEvent(new Event('pagehide'));
      const types = (await beaconEvents(0)).map((e) => e.type);
      expect(types).toEqual([3, 3]);
    });

    it('writes out held changes before the page-leave upload', () => {
      window.dispatchEvent(new Event('pagehide'));
      expect(rr.custom.map((c) => c.tag)).toContain(FLUSH);
    });
  });
});
