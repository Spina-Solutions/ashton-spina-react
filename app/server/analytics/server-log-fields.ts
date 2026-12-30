/**
 * What the CDN writes down about each request (cdk/lib/server-logs-stack.ts), and what the arrivals
 * counter reads (server-arrivals.ts). Never add c-ip, x-forwarded-for, c-port or cs(Cookie): the
 * logs are kept for everyone, whatever their cookie choice, because they name nobody. The privacy
 * page says so. Dependency-free, so the CDK app can import it.
 */
export const SERVER_LOG_FIELDS = [
  "timestamp(ms)",
  "cs-method",
  "x-host-header",
  "cs-uri-stem",
  "cs-uri-query",
  "cs(Referer)",
  "cs(User-Agent)",
  "sc-status",
  "sc-content-type",
  "c-country",
] as const;
export type ServerLogField = (typeof SERVER_LOG_FIELDS)[number];
export type ServerLogLine = Partial<Record<ServerLogField, string>>;

/** The folder in the log bucket; below it `<yyyy>/<MM>/<dd>/<HH>/`, in UTC. */
export const SERVER_LOG_PREFIX = "cloudfront/";
export const SERVER_LOG_DAYS = 14;
