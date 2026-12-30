// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeArea, describeLabel, describeSelector, installFrustrationDetector, type FrustrationSignal } from '../../utils/replay/frustration-detector';
import { ERROR_REPORTED_EVENT } from '../../utils/replay/replay-config';

function click(el: Element, x = 10, y = 10, extra: MouseEventInit = {}) {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y, button: 0, ...extra }));
}

describe('frustration detector', () => {
  let signals: FrustrationSignal[];
  let teardown: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    signals = [];
    document.body.innerHTML = `
      <header><button id="menu" aria-label="Open menu">Menu</button></header>
      <main>
        <div class="card" style="cursor: pointer">Job card</div>
        <p id="plain">Just text</p>
        <a href="https://example.com" target="_blank">External</a>
        <input id="q" type="text" />
        <div data-replay-mask><button id="account">Pat Example</button></div>
        <button id="mail">pat@example.com</button>
      </main>`;
    teardown = installFrustrationDetector({ onSignal: (s) => signals.push(s), acceptUntrustedClicks: true });
  });

  it('sends no page text from a page that is never recorded', () => {
    window.history.pushState({}, '', '/profile');
    const heading = document.createElement('h1');
    heading.textContent = 'Pat Example';
    document.body.appendChild(heading);
    click(heading);
    click(heading);
    click(heading);
    vi.advanceTimersByTime(2000);
    window.history.pushState({}, '', '/');
    expect(signals.map((s) => s.kind)).toContain('rage_click');
    expect(signals.every((s) => s.label === '***')).toBe(true);
  });

  it('on a page that is never recorded, says where the click was from our own ids, still no page text', () => {
    window.history.pushState({}, '', '/profile');
    document.body.innerHTML = `
      <div role="tabpanel" id="profile-panel-cv">
        <section id="section-experience"><div id="r123"><h2>Pat Example</h2><button type="button">Pat Example's job</button></div></section>
      </div>`;
    const button = document.querySelector('button')!;
    click(button);
    click(button);
    click(button);
    vi.advanceTimersByTime(2000);
    window.history.pushState({}, '', '/');
    const rage = signals.find((s) => s.kind === 'rage_click')!;
    expect(rage.label).toBe('*** (profile-panel-cv > section-experience)');
    expect(signals.every((s) => !s.label.includes('Pat'))).toBe(true);
  });

  afterEach(() => {
    teardown();
    vi.useRealTimers();
  });

  it('reports a dead click on a clickable element when nothing happens for a second', async () => {
    click(document.querySelector('.card')!);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals.map((s) => s.kind)).toEqual(['dead_click']);
    expect(signals[0].selector).toBe('main div');
    expect(signals[0].label).toBe('Job card');
  });

  it('does not report a dead click when the DOM changes after the click', async () => {
    const btn = document.querySelector('#menu')!;
    btn.addEventListener('click', () => btn.setAttribute('aria-expanded', 'true'));
    click(btn);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toEqual([]);
  });

  it('does not report a dead click on a button that opens the file picker', async () => {
    document.body.insertAdjacentHTML('beforeend', '<button id="import">Import CV (PDF)</button><input id="cv" type="file" class="hidden" />');
    const input = document.querySelector<HTMLInputElement>('#cv')!;
    const btn = document.querySelector('#import')!;
    btn.addEventListener('click', () => input.click());
    await vi.advanceTimersByTimeAsync(10);
    click(btn);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toEqual([]);
  });

  it('sees a change made by a capture listener on document (the app banner close)', async () => {
    document.body.insertAdjacentHTML('beforeend', '<button id="close" data-app-banner="dismiss">x</button>');
    // Registered before the detector, as the banner's inline script is; a slower listener after it
    // lets the clock move on before the detector would have seen the click.
    teardown();
    // A browser delivers the mutation record between listeners; jsdom only after the whole
    // dispatch, so the handler's immediate effect is a scroll (also activity) here.
    const onBannerClick = () => window.dispatchEvent(new Event('scroll'));
    const slowListener = () => vi.setSystemTime(Date.now() + 5);
    document.addEventListener('click', onBannerClick, true);
    document.addEventListener('click', slowListener, true);
    teardown = installFrustrationDetector({ onSignal: (s) => signals.push(s), acceptUntrustedClicks: true });
    await vi.advanceTimersByTimeAsync(10);
    click(document.querySelector('#close')!);
    await vi.advanceTimersByTimeAsync(1100);
    document.removeEventListener('click', onBannerClick, true);
    document.removeEventListener('click', slowListener, true);
    expect(signals).toEqual([]);
  });

  it('does not report a dead click on the option that is already selected', async () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="radiogroup"><button id="cards" role="radio" aria-checked="true">Cards</button></div><button id="cv" role="tab" aria-selected="true">CV</button>',
    );
    await vi.advanceTimersByTimeAsync(10);
    click(document.querySelector('#cards')!);
    click(document.querySelector('#cv')!, 300, 300);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toEqual([]);
  });

  it('does not report a dead click on a control whose effect lands outside the page (Share)', async () => {
    document.body.insertAdjacentHTML('beforeend', '<button id="share" type="button" aria-label="Share" data-effect-outside-page="">S</button>');
    await vi.advanceTimersByTimeAsync(10);
    click(document.querySelector('#share')!);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toEqual([]);
  });

  it('ignores plain text, inputs, new-tab links and modified clicks', async () => {
    click(document.querySelector('#plain')!);
    click(document.querySelector('#q')!, 200, 200);
    click(document.querySelector('a')!, 400, 400);
    click(document.querySelector('.card')!, 600, 600, { metaKey: true });
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toEqual([]);
  });

  it('reports one rage click per burst, with the count, instead of dead clicks', async () => {
    const card = document.querySelector('.card')!;
    for (let i = 0; i < 5; i++) {
      click(card, 10 + i, 10);
      await vi.advanceTimersByTimeAsync(150);
    }
    await vi.advanceTimersByTimeAsync(1500);
    expect(signals.filter((s) => s.kind === 'rage_click')).toHaveLength(1);
    expect(signals.find((s) => s.kind === 'rage_click')?.clicks).toBe(5);
    expect(signals.some((s) => s.kind === 'dead_click')).toBe(false);
  });

  it('does not treat a triple click in a text field as rage', async () => {
    const input = document.querySelector('#q')!;
    for (let i = 0; i < 3; i++) click(input, 50, 50);
    await vi.advanceTimersByTimeAsync(1500);
    expect(signals).toEqual([]);
  });

  it('does not treat clicks placing the cursor in a field inside a button as rage', async () => {
    document.body.innerHTML = `<nav><button aria-label="Search jobs"><input id="nav-q" type="text" /></button></nav>`;
    const input = document.querySelector('#nav-q')!;
    for (let i = 0; i < 3; i++) click(input, 50, 50);
    await vi.advanceTimersByTimeAsync(1500);
    expect(signals.some((s) => s.kind === 'rage_click')).toBe(false);
  });

  it('does not treat clicks on a paragraph of text as rage, but does on short inline text', async () => {
    document.body.innerHTML = `<main><div id="ad">A long job ad paragraph that someone clicks while reading</div><span id="place">Kairo</span></main>`;
    const ad = document.querySelector('#ad')!;
    for (let i = 0; i < 6; i++) click(ad, 50, 50);
    await vi.advanceTimersByTimeAsync(1500);
    expect(signals.some((s) => s.kind === 'rage_click')).toBe(false);
    const place = document.querySelector('#place')!;
    for (let i = 0; i < 4; i++) click(place, 200, 200);
    await vi.advanceTimersByTimeAsync(1500);
    expect(signals.filter((s) => s.kind === 'rage_click').map((s) => s.label)).toEqual(['Kairo']);
  });

  it('does not count clicks far apart in space as one burst', async () => {
    const card = document.querySelector('.card')!;
    click(card, 0, 0);
    click(card, 300, 0);
    click(card, 600, 0);
    await vi.advanceTimersByTimeAsync(1500);
    expect(signals.some((s) => s.kind === 'rage_click')).toBe(false);
  });

  it('reports an error click when an error follows a click within a second', async () => {
    const btn = document.querySelector('#menu')!;
    btn.addEventListener('click', () => btn.setAttribute('data-x', '1'));
    click(btn);
    window.dispatchEvent(new CustomEvent(ERROR_REPORTED_EVENT));
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals.map((s) => s.kind)).toEqual(['error_click']);
    expect(signals[0].selector).toBe('header button#menu');
  });

  it('does not blame a click for a hydration error', async () => {
    const btn = document.querySelector('#menu')!;
    btn.addEventListener('click', () => btn.setAttribute('data-x', '1'));
    click(btn);
    window.dispatchEvent(
      new CustomEvent(ERROR_REPORTED_EVENT, { detail: { name: 'Error', message: 'Minified React error #418; visit https://react.dev/errors/418' } }),
    );
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals.some((s) => s.kind === 'error_click')).toBe(false);
  });

  it('dedupes the same signal on the same element for ten seconds', async () => {
    const card = document.querySelector('.card')!;
    click(card);
    await vi.advanceTimersByTimeAsync(1100);
    click(card);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    click(card);
    await vi.advanceTimersByTimeAsync(1100);
    expect(signals).toHaveLength(2);
  });
});

describe('element description', () => {
  it('masks text under data-replay-mask and email-like labels, and never reads input values', () => {
    document.body.innerHTML = `<div data-replay-mask><button id="a">Pat Example</button></div><button id="b">pat@example.com</button><input id="c" type="email" value="pat@example.com" />`;
    expect(describeLabel(document.querySelector('#a')!)).toBe('***');
    expect(describeLabel(document.querySelector('#b')!)).toBe('***');
    expect(describeLabel(document.querySelector('#c')!)).toBe('input:email');
  });

  it('prefers a stable id, then data-testid, then aria-label, and skips generated ids', () => {
    document.body.innerHTML = `<nav><button id=":r1:" data-testid="save">Save</button><a href="/x" aria-label="Home">H</a><button id="job-123456">x</button></nav>`;
    expect(describeSelector(document.querySelector('button')!)).toBe('nav button[data-testid="save"]');
    expect(describeSelector(document.querySelector('a')!)).toBe('nav a[aria-label]');
    expect(describeSelector(document.querySelector('#job-123456')!)).toBe('nav button');
  });
});

describe('describeArea', () => {
  it('takes the tab panel and the nearest authored id, skipping generated and numbered ids', () => {
    document.body.innerHTML = `
      <div role="tabpanel" id="profile-panel-match">
        <div id="section-applying"><div id=":r1f:"><div id="answer-42"><button id="go">x</button></div></div></div>
      </div>`;
    expect(describeArea(document.querySelector('#go')!)).toBe('profile-panel-match > section-applying');
  });

  it('gives the panel once when the control sits right in it, and nothing when there are no ids', () => {
    document.body.innerHTML = '<div role="tabpanel" id="profile-panel-tools"><button id="a">x</button></div><div><button id="b">y</button></div>';
    expect(describeArea(document.querySelector('#a')!)).toBe('profile-panel-tools');
    expect(describeArea(document.querySelector('#b')!)).toBe('');
  });

  it('never uses an id that carries data (capitals, digits, other characters)', () => {
    document.body.innerHTML = '<div id="Pat-Example"><div id="user-12"><div id="pat@example.com"><button id="c">x</button></div></div></div>';
    expect(describeArea(document.querySelector('#c')!)).toBe('');
  });
});
