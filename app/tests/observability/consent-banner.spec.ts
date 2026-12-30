import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsentCard } from "../../components/ConsentCard";
import { isAutomatedBrowser, onFirstActivity, sendConsentTally } from "../../utils/analytics/consent-tally";

afterEach(() => vi.unstubAllGlobals());

/** An event target that lets a test say an event came from the visitor. */
function page() {
  const heard = new Map<string, (e: Event) => void>();
  const target = { addEventListener: (n: string, f: (e: Event) => void) => heard.set(n, f), removeEventListener: (n: string) => heard.delete(n) };
  return { target: target as unknown as EventTarget, heard, fire: (n: string, isTrusted = true) => heard.get(n)?.({ isTrusted } as Event) };
}

describe("the cookie banner", () => {
  it("offers both answers with the same button, and the policy", () => {
    const html = renderToStaticMarkup(createElement(ConsentCard, { onChoose: () => {} }));
    const buttons = [...html.matchAll(/<button([^>]*)>([^<]*)/g)];
    expect(buttons.map((b) => b[2])).toEqual(["Allow statistics", "No thanks"]);
    expect(new Set(buttons.map((b) => b[1])).size).toBe(1);
    expect(html).toContain('href="/privacy#cookies"');
    expect(html).toContain('data-testid="cookie-consent"');
  });

  it("counts once, on the visitor's first own scroll, tap or key", () => {
    for (const name of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      const { target, heard, fire } = page();
      const then = vi.fn();
      onFirstActivity(then, target);
      fire(name, false);
      fire("scroll");
      expect(then).not.toHaveBeenCalled();
      fire(name);
      fire(name);
      expect(then).toHaveBeenCalledTimes(1);
      expect(heard.size).toBe(0);
    }
    const { target, heard } = page();
    onFirstActivity(() => {}, target)();
    expect(heard.size).toBe(0);
  });

  it("counts nothing from a browser that says a program runs it", () => {
    const fetched = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("window", { location: { hostname: "www.ashtonspina.com" } });
    vi.stubGlobal("navigator", { webdriver: true, userAgent: "Chrome/140" });
    sendConsentTally("decline");
    vi.stubGlobal("navigator", { webdriver: false, userAgent: "HeadlessChrome/140" });
    expect(isAutomatedBrowser()).toBe(true);
    sendConsentTally("decline");
    expect(fetched).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", { webdriver: false, userAgent: "Chrome/140" });
    sendConsentTally("decline");
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
