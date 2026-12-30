/**
 * Where error tracking lives. Ported from jobcrawls (web-app/server/errors/error-tracking-config.ts).
 *
 * In AWS the stack sets OBSERVABILITY_PREFIX (`ashtonspina`) on every function that touches the
 * pipeline, and OBSERVABILITY_BUCKET on those that read or write source maps and replays. Without a
 * prefix (local dev, tests) there is none: reports are processed inline against an in-memory store
 * and nothing touches AWS. Names must stay in step with cdk/lib/observability.ts.
 */
export function errorTrackingPrefix(): string | null {
  return process.env.OBSERVABILITY_PREFIX?.trim() || null;
}

export function errorTableNames(prefix: string): { groups: string; events: string; history: string; queue: string; sourceMapBucket: string } {
  return {
    groups: `${prefix}-ErrorGroups`,
    events: `${prefix}-ErrorEvents`,
    history: `${prefix}-ErrorGroupHistory`,
    queue: `${prefix}-ClientErrors`,
    sourceMapBucket: process.env.OBSERVABILITY_BUCKET?.trim() || `${prefix}-observability`,
  };
}

export const GROUPS_STATUS_INDEX = "StatusLastSeenIndex";

/**
 * ashtonspina has no error dashboard: groups are read through the MCP tools (/api/mcp). Alerts and
 * the digest name the group so it can be asked for directly.
 */
export function errorGroupUrl(groupId: string): string {
  return `get_error_group ${groupId}`;
}

/** Alerts and the digest only go out from production (the deployed stack). */
export function isProductionStage(): boolean {
  return Boolean(errorTrackingPrefix()) && process.env.NODE_ENV === "production";
}

/** Retention of stored sample events and per-day counters. */
export const ERROR_RETENTION_DAYS = 90;
/** Stored samples per group per day; counts keep going after the cap. */
export const MAX_SAMPLES_PER_GROUP_PER_DAY = 50;
/** Hashed session ids kept per group per day. At the cap the count means "at least". */
export const SESSION_SET_CAP = 50;
