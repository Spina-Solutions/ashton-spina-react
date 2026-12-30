import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { NarrativeBuilder, narrativeStats, renderNarrative, type RrwebEvent } from '../../server/replay/replay-narrative';
import { getReplayNarratives, summarizeReplay, type ReplayEventsLoader } from '../../server/replay/replays';
import { chunkKey } from '../../server/replay/replay-chunk';
import { memoryReplayStore } from '../../server/replay/replay-store';

const T0 = Date.UTC(2026, 9, 26, 12, 0, 0);

const el = (id: number, tagName: string, attributes: Record<string, string> = {}, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes, childNodes });
const text = (id: number, textContent: string) => ({ type: 3, id, textContent });

/**
 * A small page: header with a menu button, an SRP-style scroll container holding <main> with a
 * filter button, a job link, a plain paragraph, a search field and a labelled checkbox.
 */
function page(htmlAttrs: Record<string, string> = { lang: 'en' }) {
  return {
    type: 0,
    id: 1,
    childNodes: [
      el(2, 'html', htmlAttrs, [
        el(3, 'body', {}, [
          el(10, 'header', {}, [el(11, 'button', { 'aria-label': 'Open menu' }, [text(12, '≡')])]),
          el(20, 'div', { class: 'overflow-y-auto' }, [
            el(21, 'main', {}, [
              el(22, 'h1', {}, [text(23, 'Jobs in Helsinki')]),
              el(30, 'button', {}, [el(31, 'span', {}, [text(32, 'Filters')])]),
              el(40, 'a', { href: '/travel' }, [text(41, 'Cook, Acme')]),
              el(50, 'p', {}, [text(51, 'Salary is shown per month')]),
              el(60, 'input', { type: 'search', placeholder: 'Role, skill, or employer' }),
              el(70, 'label', {}, [el(71, 'input', { type: 'checkbox' }), text(72, 'Remote only')]),
              el(80, 'nav', { 'aria-label': 'Pagination' }, [el(81, 'a', { href: 'https://example.com/out' }, [text(82, 'Partner')])]),
            ]),
          ]),
        ]),
      ]),
    ],
  };
}

const meta = (t: number, path: string, width = 390, height = 800): RrwebEvent => ({ type: 4, timestamp: t, data: { href: `https://www.ashtonspina.com${path}`, width, height } });
const snapshot = (t: number, node = page()): RrwebEvent => ({ type: 2, timestamp: t, data: { node, initialOffset: { top: 0, left: 0 } } });
const click = (t: number, id: number): RrwebEvent => ({ type: 3, timestamp: t, data: { source: 2, type: 2, id, x: 1, y: 1 } });
const mutation = (t: number): RrwebEvent => ({ type: 3, timestamp: t, data: { source: 0, adds: [{ parentId: 21, nextId: null, node: el(90, 'div', { role: 'dialog', 'aria-label': 'Filters' }, [text(91, 'Remote')]) }], removes: [], texts: [], attributes: [] } });
const scroll = (t: number, id: number, y: number): RrwebEvent => ({ type: 3, timestamp: t, data: { source: 3, id, x: 0, y } });
const input = (t: number, id: number, value: string, isChecked = false): RrwebEvent => ({ type: 3, timestamp: t, data: { source: 5, id, text: value, isChecked } });
const move = (t: number): RrwebEvent => ({ type: 3, timestamp: t, data: { source: 1, positions: [{ x: 1, y: 1, id: 3, timeOffset: 0 }] } });

function narrate(events: RrwebEvent[]) {
  const b = new NarrativeBuilder();
  b.startSegment();
  for (const e of events) b.push(e);
  const items = b.finish();
  return { items, lines: renderNarrative(items, b.first), stats: narrativeStats(items) };
}

describe('NarrativeBuilder', () => {
  it('resolves clicks to the control, its landmark and what followed', () => {
    const { lines, items } = narrate([
      meta(T0, '/archive'),
      snapshot(T0 + 1),
      click(T0 + 1000, 32), // span inside the Filters button
      mutation(T0 + 1200),
      click(T0 + 3000, 11), // header menu: nothing follows
      click(T0 + 5000, 41), // job link: navigates
      meta(T0 + 5400, '/travel'),
    ]);
    expect(lines[0]).toBe('00:00  page     /archive (archive, mobile 390x800)');
    expect(lines).toContain('00:01  click    button "Filters" -> page changed');
    expect(lines).toContain('00:03  click    button "Open menu" in header -> no visible change within 1s');
    expect(lines).toContain('00:05  click    link "Cook, Acme" -> /travel');
    expect(items.filter((i) => i.kind === 'page')).toHaveLength(2);
  });

  it('lists a query-string navigation (the next results page) as a page, without tracking params', () => {
    const nav = (t: number, path: string, search?: string): RrwebEvent => ({ type: 5, timestamp: t, data: { tag: 'as:nav', payload: search ? { path, search } : { path } } });
    const { lines, items } = narrate([
      meta(T0, '/archive?utm_source=newsletter'),
      snapshot(T0 + 1),
      nav(T0 + 4000, '/archive', '?page=2'),
      nav(T0 + 8000, '/archive', '?page=2'),
      nav(T0 + 9000, '/travel'),
    ]);
    expect(lines[0]).toBe('00:00  page     /archive (archive, mobile 390x800)');
    expect(lines).toContain('00:04  page     /archive?page=2 (archive, mobile 390x800)');
    expect(items.filter((i) => i.kind === 'page')).toHaveLength(3);
  });

  it('marks clicks on plain content, merges repeats and names external links', () => {
    const { lines, stats } = narrate([
      meta(T0, '/archive'),
      snapshot(T0 + 1),
      click(T0 + 1000, 51),
      click(T0 + 1500, 51),
      click(T0 + 2000, 51),
      click(T0 + 6000, 82),
    ]);
    expect(lines).toContain('00:01  click    non-control p "Salary is shown per month" x3 -> no visible change within 1s');
    expect(lines).toContain('00:06  click    link "Partner" in nav "Pagination" (link to external:example.com) -> left for another site (not in this recording)');
    expect(stats.nonControlClicks).toBe(1);
    expect(stats.clicks).toBe(4);
    expect(stats.clicksWithNoChange).toBe(1);
  });

  it('counts the scroll container holding <main> as the page, in screens', () => {
    const { lines, stats } = narrate([meta(T0, '/archive'), snapshot(T0 + 1), scroll(T0 + 1000, 20, 800), scroll(T0 + 1200, 20, 2400), scroll(T0 + 5000, 20, 0)]);
    expect(lines).toContain('00:01  scroll   to 4 screens (deepest so far 4)');
    expect(lines).toContain('00:05  scroll   back to the top (deepest 4 screens)');
    expect(stats.deepestScreensByTemplate.archive).toBe(4);
  });

  it('keeps only input the user made: typing that holds something, toggles right after a click', () => {
    const { lines } = narrate([
      meta(T0, '/archive'),
      snapshot(T0 + 1),
      input(T0 + 500, 60, ''), // the page clearing the box
      input(T0 + 600, 71, 'on', true), // the page restoring a filter
      input(T0 + 2000, 60, '*****'),
      input(T0 + 2300, 60, '******'),
      click(T0 + 4000, 72),
      input(T0 + 4010, 71, 'on', true),
    ]);
    expect(lines.filter((l) => l.includes('typed'))).toEqual(['00:02  typed    in search input "Role, skill, or employer" (value masked)']);
    expect(lines.filter((l) => l.includes('checked'))).toEqual(['00:04  checked  checkbox input "Remote only"']);
  });

  it('reports idle gaps, browser translation and ignores checkout snapshots of the same page', () => {
    const { lines, stats } = narrate([
      meta(T0, '/archive'),
      snapshot(T0 + 1, page({ lang: 'pt', class: 'translated-ltr' })),
      move(T0 + 1000),
      move(T0 + 16_000),
      meta(T0 + 30_000, '/archive'),
      snapshot(T0 + 30_001, page({ lang: 'pt', class: 'translated-ltr' })),
    ]);
    expect(lines.filter((l) => l.includes('  page     '))).toHaveLength(1);
    expect(lines).toContain('00:01  idle     15s with no mouse, touch, scroll or keys (reading, or the tab was in the background)');
    expect(lines.some((l) => l.includes('machine-translated the page (lang=pt)'))).toBe(true);
    expect(stats.translatedTo).toBe('pt');
  });

  it('credits slow navigations, links out of the tab, the shown half of a toggle and drops recorder noise', () => {
    const toggle = page();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const main = (toggle as any).childNodes[0].childNodes[0].childNodes[1].childNodes[0];
    main.childNodes.push(
      el(100, 'button', { 'aria-expanded': 'false' }, [el(101, 'span', {}, [text(102, 'Show the whole ad')]), el(103, 'span', { class: 'hidden' }, [text(104, 'Show less')])]),
      el(110, 'a', { href: '/api/go/abc/Acme', target: '_blank' }, [text(111, 'Apply')]),
      el(120, 'a', { href: 'https://example.com/x', target: '_blank' }, [text(121, 'Website')]),
    );
    const marker = (t: number, name: string, message: string): RrwebEvent => ({ type: 5, timestamp: t, data: { tag: 'as:error', payload: { name, message } } });
    const b = new NarrativeBuilder();
    b.startSegment();
    for (const e of [
      meta(T0, '/archive'),
      snapshot(T0 + 1, toggle),
      click(T0 + 1000, 102),
      mutation(T0 + 1100),
      click(T0 + 4000, 111),
      click(T0 + 8000, 121),
      marker(T0 + 9000, 'Message', "Couldn't record new node. Couldn't find mirror id for nextSibling: {}"),
      marker(T0 + 9100, 'TypeError', 'x is undefined'),
      click(T0 + 12_000, 41),
      meta(T0 + 14_500, '/travel'),
    ])
      b.push(e);
    b.addEvents([{ eventKey: 'job_view', at: T0 + 15_000, pagePath: null, params: {} }]);
    const items = b.finish();
    const lines = renderNarrative(items, b.first);
    expect(lines).toContain('00:01  click    button "Show the whole ad" -> page changed');
    expect(lines).toContain('00:04  click    link "Apply" (link to /api/go/abc/Acme) -> opened in a new tab (not in this recording)');
    expect(lines).toContain('00:08  click    link "Website" (link to external:example.com) -> opened in a new tab (not in this recording)');
    expect(lines).toContain('00:12  click    link "Cook, Acme" -> /travel after 2.5s (slow)');
    expect(lines.filter((l) => l.includes('error'))).toEqual(['00:09  error    TypeError: "x is undefined"']);
    expect(items.find((i) => i.kind === 'event')?.path).toBe('/travel');
    expect(narrativeStats(items).clicksWithNoChange).toBe(0);
  });

  it('reads a click into a text field as focus, not a dead click, unless it opened something', () => {
    const { lines, stats } = narrate([meta(T0, '/archive'), snapshot(T0 + 1), click(T0 + 1000, 60), click(T0 + 5000, 60), mutation(T0 + 5200)]);
    expect(lines).toContain('00:01  click    search input "Role, skill, or employer" -> focused the field');
    expect(lines).toContain('00:05  click    search input "Role, skill, or employer" -> page changed');
    expect(stats.clicksWithNoChange).toBe(0);
  });

  it('does not credit a later navigation to a click that already changed the page or was followed by a scroll', () => {
    const toggle = page();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (toggle as any).childNodes[0].childNodes[0].childNodes[1].childNodes[0].childNodes.push(el(100, 'button', {}, [text(101, 'Show the whole ad')]));
    const b = new NarrativeBuilder();
    b.startSegment();
    for (const e of [
      meta(T0, '/travel'),
      snapshot(T0 + 1, toggle),
      click(T0 + 1000, 101),
      mutation(T0 + 1100),
      meta(T0 + 4000, '/archive'),
      click(T0 + 6000, 41),
      scroll(T0 + 6500, 20, 2000),
      meta(T0 + 9000, '/travel'),
    ])
      b.push(e);
    const lines = renderNarrative(b.finish(), b.first);
    expect(lines).toContain('00:01  click    button "Show the whole ad" -> page changed');
    expect(lines.some((l) => l.includes('(slow)'))).toBe(false);
  });

  it('adds product events but leaves out the ones the recording already shows', () => {
    const b = new NarrativeBuilder();
    b.startSegment();
    b.push(meta(T0, '/archive'));
    b.push(snapshot(T0 + 1));
    b.addEvents([
      { eventKey: 'srp_view', at: T0 + 2000, pagePath: '/archive', params: { result_count: 0, query_text: 'kokki' } },
      { eventKey: 'web_vitals', at: T0 + 2100, pagePath: '/archive', params: { lcp: 1200 } },
    ]);
    const lines = renderNarrative(b.finish(), b.first);
    expect(lines).toContain('00:02  event    srp_view result_count=0 query_text="kokki"');
    expect(lines.some((l) => l.includes('web_vitals'))).toBe(false);
  });
});

// ─── Through the store ───────────────────────────────────────────────────────

const DAY = '2026-10-26';

// The memory store has no upload times, so listed durations are 0: these tests pass minSeconds 0.
async function putSession(store: ReturnType<typeof memoryReplayStore>, sessionId: string, start: number, events: RrwebEvent[], template = 'archive') {
  const seg = `${start}-abc123`;
  const body = gzipSync(JSON.stringify({ v: 1, meta: { path: '/archive' }, events }));
  await store.put(chunkKey(DAY, sessionId, seg, `0000.${template}.r0d0e0.json.gz`), body);
}

function sessionEvents(start: number, width: number, clickId: number): RrwebEvent[] {
  return [meta(start, '/archive', width, 800), snapshot(start + 1), click(start + 2000, clickId), move(start + 20_000)];
}

describe('summarizeReplay and getReplayNarratives', () => {
  it('summarises one recording with its product events', async () => {
    const store = memoryReplayStore();
    await putSession(store, 'session-aaaa-0001', T0, sessionEvents(T0, 390, 11));
    const loader: ReplayEventsLoader = async (ids) => ({
      sessions: new Map(ids.map((id) => [id, { context: { channel: 'search' }, events: [{ eventKey: 'srp_view', at: new Date(T0 + 1500).toISOString(), pagePath: '/archive', params: { result_count: 12 } }] }])),
      caveats: [],
    });
    const s = await summarizeReplay({ sessionId: 'session-aaaa-0001', day: DAY }, store, loader);
    expect(s.context).toEqual({ channel: 'search' });
    expect(s.narrative).toEqual([
      '00:00  page     /archive (archive, mobile 390x800)',
      '00:02  event    srp_view result_count=12',
      '00:02  click    button "Open menu" in header -> no visible change within 1s',
      '00:02  idle     18s with no mouse, touch, scroll or keys (reading, or the tab was in the background)',
    ]);
    expect(s.stats.clicksWithNoChange).toBe(1);
  });

  it('samples many recordings, filters by device and aggregates patterns', async () => {
    const store = memoryReplayStore();
    for (let i = 0; i < 6; i++) await putSession(store, `session-bbbb-000${i}`, T0 + i * 60_000, sessionEvents(T0 + i * 60_000, i < 4 ? 390 : 1400, i % 2 ? 11 : 51));
    const failing: ReplayEventsLoader = async () => {
      throw new Error('Athena down');
    };
    const out = await getReplayNarratives({ day: DAY, device: 'mobile', detail: 'patterns', minSeconds: 0 }, store, failing);
    expect(out.scope.sessions).toBe(4);
    expect(out.scope.skippedOtherDevice).toBe(2);
    expect('sessions' in out).toBe(false);
    expect(out.patterns.devices).toEqual({ mobile: 4 });
    expect(out.patterns.clicksWithNoVisibleChange.map((r) => r.target).sort()).toEqual(['button "Open menu" in header', 'non-control p "Salary is shown per month"']);
    expect(out.patterns.clicksOnNonControls[0]).toMatchObject({ template: 'archive', sessions: 2 });
    expect(out.patterns.pageKinds[0]).toMatchObject({ template: 'archive', sessions: 4, sessionsEndedHere: 4 });
    expect(out.caveats.some((c) => c.includes('Athena down'))).toBe(true);

    const withNarratives = await getReplayNarratives({ day: DAY, limit: 2, sample: 'newest', minSeconds: 0 }, store);
    expect(withNarratives.sessions?.map((s) => s.sessionId)).toEqual(['session-bbbb-0004', 'session-bbbb-0005']);
    expect(withNarratives.sessions?.[0].narrative[0]).toContain('desktop 1400x800');
  });

  it('rejects a bad day', async () => {
    await expect(getReplayNarratives({ day: 'yesterday' }, memoryReplayStore())).rejects.toThrow(/Invalid day/);
  });
});
