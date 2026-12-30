const BUTTON =
  "h-11 shrink-0 sm:flex-1 rounded-full bg-ink px-5 text-sm font-medium text-paper transition-opacity hover:opacity-85 dark:bg-paper dark:text-ink";

const USES = [
  "count visits and the pages people open",
  "record visits as a replay, with everything you type hidden, to find what is confusing or broken",
  "measure page speed, to fix what is slow",
];

/** The question itself. The page behind it stays usable, and both answers look the same. */
export function ConsentCard({ onChoose }: { onChoose: (analytics: boolean) => void }) {
  return (
    <div className="pointer-events-none fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div
        role="region"
        aria-labelledby="consent-title"
        aria-describedby="consent-text"
        data-testid="cookie-consent"
        className="animate-fade-up pointer-events-auto max-h-full w-full max-w-[440px] overflow-y-auto rounded-[28px] bg-paper p-6 text-ink shadow-2xl ring-1 ring-black/10 sm:p-8 dark:bg-tile-dark dark:text-gray-100 dark:ring-white/15"
      >
        <h2 id="consent-title" className="text-2xl font-medium tracking-tight">Can we use cookies?</h2>
        <div id="consent-text" className="mt-3 text-sm leading-relaxed">
          <p>The site works the same either way. With your OK we also:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {USES.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
          <p className="mt-3 opacity-70">
            Our own statistics, never sold or used for ads. You can change this anytime on the privacy page.
          </p>
        </div>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row">
          <button type="button" className={BUTTON} onClick={() => onChoose(true)}>Allow statistics</button>
          <button type="button" className={BUTTON} onClick={() => onChoose(false)}>No thanks</button>
        </div>
        <a href="/privacy#cookies" className="mt-4 inline-block text-sm underline underline-offset-4 opacity-70 hover:opacity-100">
          Privacy policy
        </a>
      </div>
    </div>
  );
}
