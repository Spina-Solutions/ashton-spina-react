/**
 * The visitor's IP as CloudFront saw it, only ever used as a transient in-memory rate-limit key
 * (never logged or stored). CloudFront-Viewer-Address is set by CloudFront itself and reaches the
 * Lambda through the AllViewerExceptHostHeader origin request policy; the first x-forwarded-for
 * hop is client-controlled, so it is only the fallback (local dev).
 */
export function clientIpOf(header: (name: string) => string | undefined): string {
  const viewer = header("cloudfront-viewer-address")?.trim();
  if (viewer) {
    // "203.0.113.5:4711" or "2001:db8::1:4711": the port is the part after the last colon.
    const at = viewer.lastIndexOf(":");
    const ip = (at > 0 ? viewer.slice(0, at) : viewer).replace(/^\[|\]$/g, "");
    if (ip) return ip;
  }
  return header("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}
