/**
 * Session replays as text an agent can read (spec 18): the MCP get_replay_summary and
 * get_replay_narratives tools read recordings through this, so agents can study real behaviour
 * across many sessions without watching the player.
 *
 * rrweb records a click as "node 8812 at x,y". To say what was clicked, NarrativeBuilder keeps a
 * small copy of the page's node tree (from each full snapshot, kept current by the mutations) with
 * only the attributes and text a label needs, and resolves every click to the control it hit: its
 * kind, visible label, landmark (header, nav, dialog, ...) and link target. Around that it records
 * what happened after each click (navigated, page changed, or nothing within 1s), scroll depth in
 * screens, idle gaps, typing (never the value: inputs are masked in the browser), frustration and
 * error markers, and whether the browser machine-translated the page.
 *
 * Labels and paths are page data and can contain anything a page shows; the tools quote them and
 * tell agents to treat them as data, not instructions.
 */
import { pageTemplateForPath } from '../../utils/analytics/page-template';
import { REPLAY_TAG_ERROR, REPLAY_TAG_FRUSTRATION } from '../../utils/replay/replay-config';

/** The recorder's SPA navigation marker (utils/replay/replay-recorder.ts REPLAY_TAG_NAV; that module is browser-only). */
const TAG_NAV = 'as:nav';

export interface RrwebEvent {
  type: number;
  timestamp: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
}

/** rrweb EventType, IncrementalSource, MouseInteractions and NodeType values used here. */
const EV_FULL_SNAPSHOT = 2;
const EV_INCREMENTAL = 3;
const EV_META = 4;
const EV_CUSTOM = 5;
const SRC_MUTATION = 0;
const SRC_MOUSE_MOVE = 1;
const SRC_MOUSE_INTERACTION = 2;
const SRC_SCROLL = 3;
const SRC_INPUT = 5;
const SRC_TOUCH_MOVE = 6;
const MOUSE_CLICK = 2;
const NODE_DOCUMENT = 0;
const NODE_ELEMENT = 2;
const NODE_TEXT = 3;

/** A click counts as "no change" when nothing happened within this window (the dead-click detector's). */
export const CLICK_OUTCOME_MS = 1000;
/** A navigation this soon after a click (but past CLICK_OUTCOME_MS) is still that click's, just slow. */
const SLOW_NAV_MS = 5000;
/** Clicks on the same control within this gap merge into one line ("x3"). */
const CLICK_MERGE_MS = 2000;
/** A pause in all input (mouse, touch, scroll, keys) this long becomes an idle line. */
export const IDLE_MS = 10_000;
/** Scroll events further apart than this start a new scroll burst. */
const SCROLL_BURST_GAP_MS = 1500;
const LABEL_MAX = 60;

const KEPT_ATTRS = new Set(['role', 'aria-label', 'title', 'alt', 'href', 'target', 'type', 'placeholder', 'lang', 'class', 'name']);
const CONTROL_TAGS = new Set(['a', 'button', 'summary', 'select', 'option', 'input', 'textarea', 'label']);
const CONTROL_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch', 'combobox', 'slider']);
const LANDMARK_TAGS: Record<string, string> = { header: 'header', nav: 'nav', footer: 'footer', aside: 'aside', dialog: 'dialog', form: 'form' };
const LANDMARK_ROLES: Record<string, string> = {
  banner: 'header',
  navigation: 'nav',
  contentinfo: 'footer',
  complementary: 'aside',
  dialog: 'dialog',
  alertdialog: 'dialog',
  search: 'search',
  tablist: 'tabs',
  listbox: 'listbox',
  menu: 'menu',
};
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/g;
/** Tailwind's `hidden` (display: none), unless a breakpoint shows it again. */
const HIDDEN_CLASS_RE = /(^|\s)hidden(\s|$)/;
const SHOWN_AT_BREAKPOINT_RE = /(^|\s)(sm|md|lg|xl|2xl):(block|flex|inline|inline-block|inline-flex|grid|table|contents)(\s|$)/;
/** The recorder's own warnings (rrweb losing track of a node) reach the error stream; they are not the site's. */
const RECORDER_NOISE_RE = /Couldn't (record new node|find mirror id)|Couldn't find mirror/;

interface SNode {
  type: number;
  tag?: string;
  attrs?: Record<string, string>;
  text?: string;
  parent?: number;
  children: number[];
}

export interface NarrativeTarget {
  /** link, button, checkbox input, tab, ... or the bare tag when the click hit no control. */
  kind: string;
  label: string;
  /** Nearest landmark, e.g. `header`, `dialog "Filters"`; `page` when none. */
  landmark: string;
  /** Links only: a path on this site, or `external:host`. */
  href?: string;
  /**
   * Links only: where the link takes the visitor when it is not a page of this tab. `new_tab` for
   * target=_blank, `external` for other sites. The
   * recording cannot follow either, so "no change" after such a click is expected.
   */
  opens?: 'new_tab' | 'external';
  /** False when the click hit plain content (text, an image, a card body) rather than a control. */
  control: boolean;
}

/** `focused`: a click into a text field that changed nothing else; that is what the click is for, not a dead click. */
export type ClickOutcome = 'navigated' | 'changed' | 'nothing' | 'left_tab' | 'focused';

/** Targets a click puts the caret in. */
const TEXT_ENTRY_RE = /^((text|search|email|tel|url|password|number) input|textarea|searchbox|combobox)$/;

export type NarrativeItem =
  | { at: number; kind: 'page'; path: string; query?: string; template: string; viewport?: string; reload?: boolean }
  | { at: number; kind: 'click'; target: NarrativeTarget; count: number; outcome: ClickOutcome; to?: string; delayMs?: number; path: string }
  | { at: number; kind: 'scroll'; screens: number; deepest: number; path: string }
  | { at: number; kind: 'scroll_inside'; target: NarrativeTarget; path: string }
  | { at: number; kind: 'input'; target: NarrativeTarget; checked?: boolean; path: string }
  | { at: number; kind: 'idle'; seconds: number; path: string }
  | { at: number; kind: 'signal'; signal: string; label: string; selector: string; clicks?: number; path: string }
  | { at: number; kind: 'error'; name: string; message: string; path: string }
  | { at: number; kind: 'translated'; lang: string; path: string }
  | { at: number; kind: 'event'; eventKey: string; params: Record<string, unknown>; path: string };

function clean(text: string | undefined | null, max = LABEL_MAX): string {
  const t = String(text ?? '').replace(EMAIL_RE, '***').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function pathOf(href: string): string {
  try {
    return new URL(href, 'https://www.ashtonspina.com').pathname;
  } catch {
    return href;
  }
}

/** Query-string parameters that say where a visit came from, not which page it is. */
const TRACKING_PARAM_RE = /^(utm_.*|gclid|gbraid|wbraid|fbclid|msclkid|_gl|ref)$/;

/** The page-identifying part of a URL's query (`?page=2`), or '' when there is none. */
function pageQueryOf(href: string): string {
  try {
    const params = new URL(href, 'https://www.ashtonspina.com').searchParams;
    for (const key of [...params.keys()]) if (TRACKING_PARAM_RE.test(key)) params.delete(key);
    const query = params.toString();
    return query ? `?${query}` : '';
  } catch {
    return '';
  }
}

function linkTarget(href: string): string | undefined {
  if (!href || href.startsWith('#') || href.startsWith('javascript:')) return undefined;
  try {
    const u = new URL(href, 'https://www.ashtonspina.com');
    if (u.protocol === 'mailto:' || u.protocol === 'tel:') return u.protocol.slice(0, -1);
    return /(^|\.)ashtonspina\.com$/.test(u.hostname) ? u.pathname : `external:${u.hostname}`;
  } catch {
    return undefined;
  }
}

/** The page's node tree as far as labels need it. */
class NodeMap {
  private nodes = new Map<number, SNode>();
  rootId: number | null = null;
  htmlId: number | null = null;
  bodyId: number | null = null;

  private pageScrollers = new Map<number, boolean>();

  reset(): void {
    this.nodes.clear();
    this.pageScrollers.clear();
    this.rootId = this.htmlId = this.bodyId = null;
  }

  /**
   * Whether scrolling this node scrolls the page. The SRP and other app-shell pages scroll a
   * container div rather than the document, so a scroller that holds the page's <main> counts too.
   */
  isPageScroller(id: number): boolean {
    if (id === this.rootId || id === this.htmlId || id === this.bodyId) return true;
    const cached = this.pageScrollers.get(id);
    if (cached !== undefined) return cached;
    let found = false;
    const stack = [id];
    while (stack.length && !found) {
      const n = this.nodes.get(stack.pop()!);
      if (!n) continue;
      // Pages without a <main> landmark still have their one <h1> inside the page scroller.
      if (n.tag === 'main' || n.tag === 'h1' || n.attrs?.role === 'main') found = true;
      else stack.push(...n.children);
    }
    this.pageScrollers.set(id, found);
    return found;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  add(node: any, parentId: number | undefined): void {
    if (!node || typeof node.id !== 'number') return;
    const s: SNode = { type: node.type, parent: parentId, children: [] };
    if (node.type === NODE_ELEMENT) {
      s.tag = String(node.tagName ?? '').toLowerCase();
      s.attrs = {};
      for (const [k, v] of Object.entries(node.attributes ?? {})) if (KEPT_ATTRS.has(k) && typeof v === 'string') s.attrs[k] = v;
      if (s.tag === 'html') this.htmlId = node.id;
      if (s.tag === 'body') this.bodyId = node.id;
    } else if (node.type === NODE_TEXT) s.text = String(node.textContent ?? '');
    else if (node.type === NODE_DOCUMENT) this.rootId = node.id;
    this.nodes.set(node.id, s);
    if (parentId !== undefined) {
      const p = this.nodes.get(parentId);
      if (p && !p.children.includes(node.id)) p.children.push(node.id);
    }
    for (const c of node.childNodes ?? []) this.add(c, node.id);
  }

  remove(id: number): void {
    const n = this.nodes.get(id);
    if (!n) return;
    if (n.parent !== undefined) {
      const p = this.nodes.get(n.parent);
      if (p) p.children = p.children.filter((c) => c !== id);
    }
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      const node = this.nodes.get(cur);
      if (!node) continue;
      stack.push(...node.children);
      this.nodes.delete(cur);
    }
  }

  setText(id: number, value: string | null): void {
    const n = this.nodes.get(id);
    if (n) n.text = value ?? '';
  }

  setAttrs(id: number, attrs: Record<string, unknown>): void {
    const n = this.nodes.get(id);
    if (!n?.attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
      if (!KEPT_ATTRS.has(k)) continue;
      if (typeof v === 'string') n.attrs[k] = v;
      else if (v === null) delete n.attrs[k];
    }
  }

  get(id: number): SNode | undefined {
    return this.nodes.get(id);
  }

  textOf(id: number, max = LABEL_MAX * 2): string {
    let out = '';
    const walk = (nid: number) => {
      if (out.length >= max) return;
      const n = this.nodes.get(nid);
      if (!n) return;
      if (n.type === NODE_TEXT) out += ` ${n.text ?? ''}`;
      else if (n.tag !== 'style' && n.tag !== 'script' && n.tag !== 'svg' && !this.isHidden(n)) for (const c of n.children) walk(c);
    };
    walk(id);
    return out;
  }

  /** Toggles render both states and hide one ("Show the whole ad" / "Show less"); only the shown one labels it. */
  private isHidden(n: SNode): boolean {
    const cls = n.attrs?.class ?? '';
    return HIDDEN_CLASS_RE.test(cls) && !SHOWN_AT_BREAKPOINT_RE.test(cls);
  }

  private altInside(id: number): string {
    const stack = [id];
    let seen = 0;
    while (stack.length && seen < 200) {
      const n = this.nodes.get(stack.pop()!);
      seen += 1;
      if (!n) continue;
      if (n.attrs?.alt) return n.attrs.alt;
      if (n.attrs?.['aria-label'] && n !== this.nodes.get(id)) return n.attrs['aria-label'];
      stack.push(...n.children);
    }
    return '';
  }

  /** Whether two nodes are the same or within a few levels of each other (a field and its label). */
  related(a: number, b: number): boolean {
    if (a < 0 || b < 0) return false;
    const up = new Set<number>();
    for (let cur: number | undefined = a, i = 0; cur !== undefined && i < 4; i++) {
      up.add(cur);
      cur = this.nodes.get(cur)?.parent;
    }
    for (let cur: number | undefined = b, i = 0; cur !== undefined && i < 4; i++) {
      if (up.has(cur)) return true;
      cur = this.nodes.get(cur)?.parent;
    }
    return false;
  }

  /** The text of a <label> wrapping a field (checkboxes and radios are usually labelled this way). */
  private wrappingLabel(id: number): string {
    for (let cur = this.nodes.get(id)?.parent, depth = 0; cur !== undefined && depth < 3; depth++) {
      const c = this.nodes.get(cur);
      if (!c) break;
      if (c.tag === 'label') return this.textOf(cur);
      cur = c.parent;
    }
    return '';
  }

  isControl(n: SNode): boolean {
    if (!n.tag) return false;
    if (n.tag === 'a') return Boolean(n.attrs?.href);
    return CONTROL_TAGS.has(n.tag) || CONTROL_ROLES.has(n.attrs?.role ?? '');
  }

  describe(id: number): NarrativeTarget | null {
    let n = this.nodes.get(id);
    let nid = id;
    // A click on a text node lands on its element.
    if (n && n.type === NODE_TEXT && n.parent !== undefined) {
      nid = n.parent;
      n = this.nodes.get(nid);
    }
    if (!n || !n.tag) return null;
    let control: SNode | undefined;
    let controlId = nid;
    for (let cur: number | undefined = nid, depth = 0; cur !== undefined && depth < 10; depth++) {
      const c = this.nodes.get(cur);
      if (!c) break;
      if (this.isControl(c)) {
        control = c;
        controlId = cur;
        break;
      }
      cur = c.parent;
    }
    const el = control ?? n;
    const elId = control ? controlId : nid;
    const a = el.attrs ?? {};
    const role = a.role;
    let kind = role || el.tag!;
    if (el.tag === 'a') kind = 'link';
    else if (el.tag === 'input') kind = `${a.type || 'text'} input`;
    const isField = el.tag === 'input' || el.tag === 'textarea' || el.tag === 'select';
    // Fields are labelled by their own attributes only, never by what is inside them.
    const label = isField
      ? clean(a['aria-label'] || a.placeholder || a.title || this.wrappingLabel(elId) || a.name || '')
      : clean(a['aria-label'] || a.title || this.textOf(elId) || this.altInside(elId) || '');
    let landmark = 'page';
    for (let cur = el.parent, depth = 0; cur !== undefined && depth < 30; depth++) {
      const c = this.nodes.get(cur);
      if (!c) break;
      const lm = (c.attrs?.role && LANDMARK_ROLES[c.attrs.role]) || (c.tag && LANDMARK_TAGS[c.tag]);
      if (lm) {
        const name = clean(c.attrs?.['aria-label'], 30);
        landmark = name ? `${lm} ${JSON.stringify(name)}` : lm;
        break;
      }
      cur = c.parent;
    }
    const target: NarrativeTarget = { kind, label, landmark, control: Boolean(control) };
    if (el.tag === 'a' && a.href) {
      const href = linkTarget(a.href);
      if (href) target.href = href;
      if (a.target === '_blank') target.opens = 'new_tab';
      else if (href && !href.startsWith('/')) target.opens = 'external';
    }
    return target;
  }

  /** The browser-translation language, when Google/Chrome/Edge translation marked the page. */
  translatedLang(): string | null {
    const html = this.htmlId !== null ? this.nodes.get(this.htmlId) : undefined;
    const cls = html?.attrs?.class ?? '';
    if (!/\btranslated-(ltr|rtl)\b/.test(cls)) return null;
    return html?.attrs?.lang || 'unknown';
  }
}

const sameTarget = (a: NarrativeTarget, b: NarrativeTarget) => a.kind === b.kind && a.label === b.label && a.landmark === b.landmark && a.href === b.href;

/**
 * Builds the narrative of one session. Call startSegment() for each page load (recording segment),
 * then push() its events in order, then finish().
 */
export class NarrativeBuilder {
  readonly items: NarrativeItem[] = [];
  private map = new NodeMap();
  private path = '';
  private query = '';
  private lastPagePath = '';
  private viewport = { w: 0, h: 0 };
  private pendingClicks: Array<Extract<NarrativeItem, { kind: 'click' }>> = [];
  private lastActivity = 0;
  private scroll: { id: number; startY: number; y: number; at: number; last: number } | null = null;
  private deepest = new Map<string, number>();
  private translatedSeen = new Set<string>();
  private lastInputKey = '';
  private lastClickAt = 0;
  private lastClickId = -1;
  private lastPageY = 0;
  private lastClick: Extract<NarrativeItem, { kind: 'click' }> | null = null;
  first = Infinity;
  last = 0;

  startSegment(): void {
    this.flushScroll();
    this.settleClicks(Infinity);
    this.map.reset();
    this.lastActivity = 0;
    this.lastInputKey = '';
    this.lastClickId = -1;
    this.lastClick = null;
  }

  private settleClicks(now: number): void {
    // Clicks whose window passed without a visible effect stay `nothing`.
    this.pendingClicks = this.pendingClicks.filter((c) => now - c.at <= CLICK_OUTCOME_MS);
  }

  private effect(now: number, outcome: ClickOutcome, to?: string): void {
    for (const c of this.pendingClicks) {
      if (now - c.at > CLICK_OUTCOME_MS || now < c.at) continue;
      if (outcome === 'navigated' || c.outcome === 'nothing' || c.outcome === 'focused') {
        c.outcome = outcome;
        if (to) c.to = to;
      }
    }
  }

  private activity(t: number): void {
    if (this.lastActivity && t - this.lastActivity >= IDLE_MS) {
      this.items.push({ at: this.lastActivity, kind: 'idle', seconds: Math.round((t - this.lastActivity) / 1000), path: this.path });
    }
    this.lastActivity = t;
  }

  private page(t: number, href: string, viewport?: { w: number; h: number }): void {
    const path = pathOf(href);
    const query = pageQueryOf(href);
    if (viewport?.w && viewport.h) this.viewport = viewport;
    if (path === this.path && query === this.query) return;
    this.effect(t, 'navigated', path);
    // Slow pages: the click that started this navigation left the 1s window before the page came.
    // Only a click that changed nothing and was the user's last move: after an expand, a scroll or typing, the
    // navigation is more likely Back or Enter than this click.
    const c = this.lastClick;
    const movedSince = c && ((this.scroll && this.scroll.at > c.at) || this.items.some((i) => i.at > c.at && (i.kind === 'scroll' || i.kind === 'scroll_inside' || i.kind === 'input')));
    if (c && c.outcome === 'nothing' && !movedSince && c.path === this.path && t - c.at > CLICK_OUTCOME_MS && t - c.at <= SLOW_NAV_MS) {
      c.outcome = 'navigated';
      c.to = path;
      c.delayMs = t - c.at;
    }
    this.flushScroll();
    const reload = path === this.lastPagePath && this.path === '';
    this.path = path;
    this.query = query;
    this.lastPagePath = path;
    this.lastPageY = 0;
    this.items.push({
      at: t,
      kind: 'page',
      path,
      ...(query ? { query } : {}),
      template: pageTemplateForPath(path),
      viewport: this.viewport.w ? `${this.viewport.w}x${this.viewport.h}` : undefined,
      ...(reload ? { reload: true } : {}),
    });
  }

  private flushScroll(): void {
    const s = this.scroll;
    this.scroll = null;
    if (!s) return;
    const vh = this.viewport.h || 800;
    if (this.map.isPageScroller(s.id)) {
      if (Math.abs(s.y - s.startY) < vh / 2) return;
      const screens = Math.round(((s.y + vh) / vh) * 10) / 10;
      const deepest = Math.max(this.deepest.get(this.path) ?? 1, screens);
      this.deepest.set(this.path, deepest);
      this.items.push({ at: s.at, kind: 'scroll', screens, deepest, path: this.path });
    } else if (Math.abs(s.y - s.startY) >= 100) {
      const target = this.map.describe(s.id);
      const prev = this.items[this.items.length - 1];
      if (target && !(prev?.kind === 'scroll_inside' && sameTarget(prev.target, target)))
        this.items.push({ at: s.at, kind: 'scroll_inside', target, path: this.path });
    }
  }

  private translated(t: number): void {
    const lang = this.map.translatedLang();
    if (lang && !this.translatedSeen.has(lang)) {
      this.translatedSeen.add(lang);
      this.items.push({ at: t, kind: 'translated', lang: clean(lang, 12), path: this.path });
    }
  }

  push(e: RrwebEvent): void {
    const t = e.timestamp;
    if (typeof t !== 'number') return;
    if (t < this.first) this.first = t;
    if (t > this.last) this.last = t;
    this.settleClicks(t);
    const d = e.data ?? {};
    if (e.type === EV_META && d.href) {
      // Buffer-mode checkouts repeat Meta + FullSnapshot every 30s on the same page; page() ignores
      // a path it is already on.
      this.page(t, d.href, { w: d.width, h: d.height });
      return;
    }
    if (e.type === EV_FULL_SNAPSHOT) {
      this.map.reset();
      this.map.add(d.node, undefined);
      this.translated(t);
      return;
    }
    if (e.type === EV_CUSTOM) {
      const p = d.payload ?? {};
      if (d.tag === TAG_NAV && typeof p.path === 'string') this.page(t, p.path + (typeof p.search === 'string' ? p.search : ''));
      else if (d.tag === REPLAY_TAG_FRUSTRATION)
        this.items.push({
          at: t,
          kind: 'signal',
          signal: String(p.kind ?? 'frustration'),
          label: clean(p.label),
          selector: clean(p.selector, 80),
          ...(typeof p.clicks === 'number' ? { clicks: p.clicks } : {}),
          path: this.path,
        });
      else if (d.tag === REPLAY_TAG_ERROR && !RECORDER_NOISE_RE.test(`${p.name ?? ''} ${p.message ?? ''}`)) this.items.push({ at: t, kind: 'error', name: clean(p.name, 60), message: clean(p.message, 120), path: this.path });
      return;
    }
    if (e.type !== EV_INCREMENTAL) return;
    switch (d.source) {
      case SRC_MUTATION: {
        for (const r of d.removes ?? []) this.map.remove(r.id);
        for (const a of d.adds ?? []) this.map.add(a.node, a.parentId);
        for (const x of d.texts ?? []) this.map.setText(x.id, x.value);
        for (const x of d.attributes ?? []) {
          this.map.setAttrs(x.id, x.attributes ?? {});
          if (x.id === this.map.htmlId) this.translated(t);
        }
        if ((d.removes?.length ?? 0) + (d.adds?.length ?? 0) + (d.texts?.length ?? 0) + (d.attributes?.length ?? 0) > 0) this.effect(t, 'changed');
        return;
      }
      case SRC_MOUSE_MOVE:
      case SRC_TOUCH_MOVE:
        this.activity(t);
        return;
      case SRC_SCROLL: {
        this.activity(t);
        this.effect(t, 'changed');
        if (this.scroll && (this.scroll.id !== d.id || t - this.scroll.last > SCROLL_BURST_GAP_MS)) this.flushScroll();
        if (!this.scroll) {
          const prevY = this.map.isPageScroller(d.id) ? this.lastPageY : 0;
          this.scroll = { id: d.id, startY: prevY, y: d.y ?? 0, at: t, last: t };
        }
        this.scroll.y = d.y ?? 0;
        this.scroll.last = t;
        if (this.map.isPageScroller(d.id)) this.lastPageY = d.y ?? 0;
        return;
      }
      case SRC_INPUT: {
        this.activity(t);
        const target = this.map.describe(d.id);
        if (!target) return;
        const checkable = /^(checkbox|radio) input$/.test(target.kind) || target.kind === 'checkbox' || target.kind === 'radio';
        // rrweb does not say whether a change was the user's, and the page sets fields itself
        // (restoring filters on navigation, consent toggles, clearing the search box). A toggle
        // counts only right after a click on it or its label; a text field only when it holds
        // something (typing arrives masked as asterisks; the page's resets are empty).
        if (checkable ? t - this.lastClickAt > CLICK_OUTCOME_MS || !this.map.related(this.lastClickId, d.id) : !d.text) return;
        const key = `${d.id}`;
        if (!checkable && key === this.lastInputKey) return;
        this.lastInputKey = key;
        this.items.push({ at: t, kind: 'input', target, ...(checkable ? { checked: Boolean(d.isChecked) } : {}), path: this.path });
        return;
      }
      case SRC_MOUSE_INTERACTION: {
        this.activity(t);
        if (d.type !== MOUSE_CLICK) return;
        this.lastInputKey = '';
        this.lastClickAt = t;
        this.lastClickId = d.id;
        const target = this.map.describe(d.id);
        if (!target) return;
        const prev = this.items[this.items.length - 1];
        if (prev?.kind === 'click' && sameTarget(prev.target, target) && t - prev.at <= CLICK_MERGE_MS * prev.count) {
          prev.count += 1;
          return;
        }
        // A link out of the tab shows nothing here by design; it still becomes `navigated` if this tab moves.
        const item: Extract<NarrativeItem, { kind: 'click' }> = { at: t, kind: 'click', target, count: 1, outcome: target.opens ? 'left_tab' : TEXT_ENTRY_RE.test(target.kind) ? 'focused' : 'nothing', path: this.path };
        this.items.push(item);
        this.lastClick = item;
        this.pendingClicks.push(item);
        return;
      }
      default:
    }
  }

  /** Adds product events (from the event log) into the timeline. */
  addEvents(events: Array<{ eventKey: string; at: number; pagePath?: string | null; params: Record<string, unknown> }>): void {
    for (const ev of events) {
      if (OMITTED_EVENTS.has(ev.eventKey)) continue;
      // Most events carry no page path; finish() places those on the page they happened on.
      this.items.push({ at: ev.at, kind: 'event', eventKey: ev.eventKey, params: compactParams(ev.params), path: ev.pagePath ? pathOf(ev.pagePath) : '' });
    }
  }

  finish(): NarrativeItem[] {
    this.flushScroll();
    this.settleClicks(Infinity);
    this.items.sort((a, b) => a.at - b.at);
    let current = '';
    for (const it of this.items) {
      if (it.kind === 'page') current = it.path;
      else if (it.kind === 'event' && !it.path) it.path = current;
    }
    return this.items;
  }
}

/** Product events the narrative leaves out: the recording already shows them, or they are measurements. */
const OMITTED_EVENTS = new Set(['session_started', 'spa_page_view', 'page_dwell', 'page_dwell_more', 'web_vitals', 'hover', 'frustration', 'ad_slot']);

function compactParams(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let n = 0;
  for (const [k, v] of Object.entries(params ?? {})) {
    if (n >= 8) break;
    if (v === null || v === undefined || v === '') continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = clean(v, 60);
    else out[k] = clean(JSON.stringify(v), 60);
    n += 1;
  }
  return out;
}

// ─── Rendering ────────────────────────────────────────────────────────────────

function clock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function describeTarget(t: NarrativeTarget): string {
  const label = t.label ? ` ${JSON.stringify(t.label)}` : '';
  const where = t.landmark === 'page' ? '' : ` in ${t.landmark}`;
  return `${t.control ? '' : 'non-control '}${t.kind}${label}${where}`;
}

const LEFT_TAB: Record<NonNullable<NarrativeTarget['opens']>, string> = {
  new_tab: 'opened in a new tab',
  external: 'left for another site',
};

const SIGNAL_NAMES: Record<string, string> = { rage_click: 'RAGE CLICK', dead_click: 'DEAD CLICK', error_click: 'ERROR CLICK' };

function viewportKind(viewport: string | undefined): string {
  const w = Number(viewport?.split('x')[0]);
  if (!w) return '';
  return w < 768 ? 'mobile' : w < 1024 ? 'tablet' : 'desktop';
}

/** One line per item, times relative to the session start. */
export function renderNarrative(items: NarrativeItem[], start: number): string[] {
  const lines: string[] = [];
  for (const it of items) {
    const at = clock(it.at - start);
    switch (it.kind) {
      case 'page':
        lines.push(`${at}  page     ${it.path}${it.query ?? ''} (${it.template}${it.viewport ? `, ${viewportKind(it.viewport)} ${it.viewport}` : ''}${it.reload ? ', reload' : ''})`);
        break;
      case 'click': {
        const times = it.count > 1 ? ` x${it.count}` : '';
        const goes = it.target.href && it.outcome !== 'navigated' ? ` (link to ${it.target.href})` : '';
        const result =
          it.outcome === 'navigated'
            ? `-> ${it.to ?? it.target.href ?? 'new page'}${it.delayMs ? ` after ${(it.delayMs / 1000).toFixed(1)}s (slow)` : ''}`
            : it.outcome === 'changed'
              ? '-> page changed'
              : it.outcome === 'left_tab'
                ? `-> ${LEFT_TAB[it.target.opens ?? 'new_tab']} (not in this recording)`
                : it.outcome === 'focused'
                  ? '-> focused the field'
                  : '-> no visible change within 1s';
        lines.push(`${at}  click    ${describeTarget(it.target)}${times}${goes} ${result}`);
        break;
      }
      case 'scroll':
        lines.push(
          it.screens <= 1.1 ? `${at}  scroll   back to the top (deepest ${it.deepest} screens)` : `${at}  scroll   to ${it.screens} screens (deepest so far ${it.deepest})`
        );
        break;
      case 'scroll_inside':
        lines.push(`${at}  scroll   inside ${describeTarget(it.target)}`);
        break;
      case 'input':
        lines.push(
          it.checked === undefined
            ? `${at}  typed    in ${describeTarget(it.target)} (value masked)`
            : `${at}  ${it.checked ? 'checked ' : 'unchecked'} ${describeTarget(it.target)}`
        );
        break;
      case 'idle':
        lines.push(`${at}  idle     ${it.seconds}s with no mouse, touch, scroll or keys (reading, or the tab was in the background)`);
        break;
      case 'signal':
        lines.push(`${at}  ${SIGNAL_NAMES[it.signal] ?? it.signal.toUpperCase()}  ${JSON.stringify(it.label)} ${it.selector}${it.clicks ? ` (${it.clicks} clicks)` : ''}`);
        break;
      case 'error':
        lines.push(`${at}  error    ${it.name}: ${JSON.stringify(it.message)}`);
        break;
      case 'translated':
        lines.push(`${at}  note     the browser machine-translated the page (lang=${it.lang}); labels below are in that language`);
        break;
      case 'event': {
        const params = Object.entries(it.params)
          .map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v) : String(v)}`)
          .join(' ');
        lines.push(`${at}  event    ${it.eventKey}${params ? ` ${params}` : ''}`);
        break;
      }
      default:
    }
  }
  return lines;
}

// ─── Per-session stats (the batch tool aggregates these) ─────────────────────

export interface NarrativeStats {
  pages: number;
  clicks: number;
  clicksWithNoChange: number;
  nonControlClicks: number;
  inputs: number;
  idleSeconds: number;
  signals: Record<string, number>;
  errors: number;
  translatedTo: string | null;
  device: string;
  deepestScreensByTemplate: Record<string, number>;
  exit: { path: string; template: string; lastAction: string } | null;
}

export function narrativeStats(items: NarrativeItem[]): NarrativeStats {
  const stats: NarrativeStats = {
    pages: 0,
    clicks: 0,
    clicksWithNoChange: 0,
    nonControlClicks: 0,
    inputs: 0,
    idleSeconds: 0,
    signals: {},
    errors: 0,
    translatedTo: null,
    device: '',
    deepestScreensByTemplate: {},
    exit: null,
  };
  let lastPage: Extract<NarrativeItem, { kind: 'page' }> | null = null;
  let lastAction = 'none';
  for (const it of items) {
    switch (it.kind) {
      case 'page':
        stats.pages += 1;
        lastPage = it;
        lastAction = 'arrived';
        if (!stats.device) stats.device = viewportKind(it.viewport);
        if (!(it.template in stats.deepestScreensByTemplate)) stats.deepestScreensByTemplate[it.template] = 1;
        break;
      case 'click':
        stats.clicks += it.count;
        if (it.outcome === 'nothing') stats.clicksWithNoChange += 1;
        if (!it.target.control) stats.nonControlClicks += 1;
        lastAction = `click ${describeTarget(it.target)}`;
        break;
      case 'scroll': {
        const tpl = pageTemplateForPath(it.path);
        stats.deepestScreensByTemplate[tpl] = Math.max(stats.deepestScreensByTemplate[tpl] ?? 1, it.deepest);
        lastAction = `scrolled to ${it.screens} screens`;
        break;
      }
      case 'input':
        stats.inputs += 1;
        lastAction = `typed in ${describeTarget(it.target)}`;
        break;
      case 'idle':
        stats.idleSeconds += it.seconds;
        break;
      case 'signal':
        stats.signals[it.signal] = (stats.signals[it.signal] ?? 0) + 1;
        lastAction = it.signal;
        break;
      case 'error':
        stats.errors += 1;
        break;
      case 'translated':
        stats.translatedTo = it.lang;
        break;
      case 'event':
        if (it.eventKey === 'checkout_started') lastAction = 'started checkout (checkout_started)';
        break;
      default:
    }
  }
  if (lastPage) stats.exit = { path: lastPage.path, template: lastPage.template, lastAction };
  return stats;
}
