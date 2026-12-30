/**
 * The zod-free half of the error report (error-report.ts): its size limits and the PII scrubbing
 * every copy of a report goes through. The browser reporter imports from here, so the client bundle
 * does not carry zod (~88 KB) just for these; error-report.ts re-exports all of it for the server.
 */
export const ERROR_REPORT_MAX_BODY_BYTES = 32 * 1024;
export const ERROR_REPORT_MAX_BREADCRUMBS = 30;
export const ERROR_REPORT_MAX_STACK_CHARS = 8_000;
export const ERROR_REPORT_MAX_MESSAGE_CHARS = 1_000;

// Bounded parts (RFC 5321 limits): an unbounded local part rescans to the end of the text from every
// start position when there is no "@", which took 1.4s on a 50 KB stack.
const EMAIL_PATTERN = /[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}/gi;
/** Finnish personal identity code (henkilötunnus), e.g. 010190-123A. */
const FINNISH_PIC_PATTERN = /\b\d{6}[-+A-FU-Y]\d{3}[0-9A-Y]\b/gi;

/** Error text is user-controlled (a message can echo what someone typed): drop emails and id numbers. */
export function scrubPii(text: string): string {
  return text.replace(EMAIL_PATTERN, "[email]").replace(FINNISH_PIC_PATTERN, "[id]");
}

/** `/fi/job/abc?x=1#top` or a full URL becomes `/fi/job/abc`. Never carries a query string or hash. */
export function stripQueryAndHash(value: string): string {
  let v = value.trim();
  if (/^https?:\/\//i.test(v)) {
    try {
      v = new URL(v).pathname;
    } catch {
      v = v.replace(/^https?:\/\/[^/]*/i, "");
    }
  }
  v = v.split(/[?#]/)[0] ?? "";
  v = scrubPii(v).slice(0, 300);
  return v.startsWith("/") ? v : `/${v}`;
}
