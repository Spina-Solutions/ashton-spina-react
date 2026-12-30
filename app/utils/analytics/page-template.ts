/**
 * The kind of page a path is, for grouping errors and events: `home`, `consulting`, `article`...
 * Never carries an article's address, so it is safe as a low-cardinality dimension.
 */
const PAGES: Record<string, string> = {
  "/": "home",
  "/consulting": "consulting",
  "/consulting/smg-real-estate": "case-study",
  "/travel": "travel",
  "/languages": "languages",
  "/recommendations": "recommendations",
  "/media": "writing",
  "/archive": "archive",
  "/privacy": "privacy",
};

/** The site's private pages: no events, recordings, page-speed numbers or cookie banner. */
const PRIVATE = /^\/(?:ledger|recordings)(?:\/|$)/;

export function pageTemplateForPath(path: string): string {
  const clean = (path.split(/[?#]/)[0] ?? "/").replace(/\/+$/, "") || "/";
  if (PRIVATE.test(clean)) return "private";
  if (/^\/media\/[^/]+$/.test(clean)) return "article";
  return PAGES[clean] ?? "other";
}

export function isPrivatePath(path: string): boolean {
  return PRIVATE.test(path);
}
