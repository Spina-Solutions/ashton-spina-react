/**
 * Error tracking records (spec 14, B2/B3). Shared by the processor Lambda, the backoffice route and
 * the MCP tools, so the page and the tools read the same shapes.
 */
import type { ErrorReport } from "../../utils/errors/error-report";

export const ERROR_GROUP_STATUSES = ["unresolved", "resolved", "ignored"] as const;
export type ErrorGroupStatus = (typeof ERROR_GROUP_STATUSES)[number];

/** What goes on the SQS queue: a validated report plus what the request handler knows about it. */
export interface QueuedErrorReport extends ErrorReport {
  eventId: string;
  receivedAt: string;
  origin: "browser" | "static" | "server" | "mobile";
  browser?: string;
  platform?: string;
  deviceFormFactor?: string;
  pageTemplate?: string;
}

export interface StackContext {
  pre: string[];
  line: string;
  post: string[];
}

export interface StackFrameRecord {
  fn?: string;
  file: string;
  line?: number;
  column?: number;
  inApp: boolean;
  /** Source lines around the frame, only for the first few in-app frames of a symbolicated stack. */
  context?: StackContext;
}

/** One stored sample event (ErrorEventsTable). */
export interface ErrorEventRecord {
  groupId: string;
  /** `${iso timestamp}#${eventId}` */
  sk: string;
  eventId: string;
  receivedAt: string;
  name: string;
  message: string;
  frames: StackFrameRecord[];
  symbolicated: boolean;
  /** React's component stack (innermost component first), source-mapped like `frames`. Browser React-root errors only. */
  componentFrames?: StackFrameRecord[];
  path: string;
  pageTemplate?: string;
  release?: string;
  locale?: string;
  browser?: string;
  platform?: string;
  deviceFormFactor?: string;
  isLoggedIn?: boolean;
  /** Present only when the visitor consented to analytics. */
  sessionId?: string;
  origin: QueuedErrorReport["origin"];
  level: ErrorReport["level"];
  tags: Record<string, string | number | boolean>;
  breadcrumbs: ErrorReport["breadcrumbs"];
  ttl: number;
}

/** A group as read from ErrorGroupsTable, with the flat counter attributes folded into maps. */
export interface ErrorGroup {
  groupId: string;
  status: ErrorGroupStatus;
  title: string;
  name: string;
  culprit: string;
  level: string;
  firstSeen: string;
  lastSeen: string;
  count: number;
  firstRelease?: string;
  lastRelease?: string;
  resolvedInRelease?: string;
  resolvedAt?: string;
  /** Set while ignored "until N more events": the total count at which the group reopens. */
  ignoredUntilCount?: number;
  assignee?: string;
  mergedInto?: string;
  mergedFrom: string[];
  lastRegressedRelease?: string;
  lastRegressedAt?: string;
  /** yyyy-mm-dd to events. Last 90 days. */
  daily: Record<string, number>;
  /**
   * yyyy-mm-dd to approximate distinct sessions that day. Each day keeps a capped set of hashed
   * session ids (SESSION_SET_CAP); a value at the cap means "at least". Consented sessions only.
   */
  sessionsDaily: Record<string, number>;
  /** yyyy-mm-ddThh to events. Last 7 days, for spike detection and the 24 hour digest. */
  hourly: Record<string, number>;
  browsers: Record<string, number>;
  templates: Record<string, number>;
  releases: Record<string, number>;
}

export const HISTORY_TYPES = ["resolved", "ignored", "unresolved", "assigned", "comment", "merged", "regressed", "reopened"] as const;
export type ErrorHistoryType = (typeof HISTORY_TYPES)[number];

export interface ErrorHistoryEntry {
  groupId: string;
  /** ISO timestamp (the sort key, with a random suffix for uniqueness). */
  ts: string;
  type: ErrorHistoryType;
  /** Backoffice email, "mcp:<owner>" for MCP key owners, or "system". */
  actor: string;
  source: "backoffice" | "mcp" | "system";
  note?: string;
  data?: Record<string, string | number | boolean | null>;
}

export interface ReleaseRecord {
  release: string;
  firstSeen: string;
  lastSeen: string;
  events: number;
  newGroups: number;
}

export interface ErrorActor {
  /** Stored in history. */
  actor: string;
  source: "backoffice" | "mcp";
}
