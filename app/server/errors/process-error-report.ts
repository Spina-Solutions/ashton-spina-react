/**
 * Turns one queued error report into stored state (spec 14, B2): filter again, symbolicate,
 * fingerprint, upsert the group, store a sample, reopen regressions and send alerts. Called by
 * lambda/errorProcessor.ts for every SQS message, and inline by enqueue-error-report.ts in local dev.
 *
 * Throws only for storage failures, so the Lambda can report the message as a partial batch
 * failure and SQS retries it (and eventually dead-letters it).
 */
import { createHash } from "node:crypto";
import { shouldDropErrorReport } from "../../utils/errors/error-filters";
import type { ErrorEventRecord, ErrorGroup, QueuedErrorReport, StackFrameRecord } from "./types";
import { decideAlerts, type AlertKind } from "./error-alerts";
import { getErrorStore, type ErrorStore } from "./error-groups-repository";
import { fingerprintError } from "./fingerprint";
import { publishOpsAlert, type OpsAlertPublisher } from "./ops-alert-publisher";
import { parseStack } from "./parse-stack";
import { ERROR_RETENTION_DAYS, MAX_SAMPLES_PER_GROUP_PER_DAY, SESSION_SET_CAP, isProductionStage } from "./error-tracking-config";
import { symbolicateFrames } from "./symbolicate";

export interface ProcessDeps {
  store?: ErrorStore;
  symbolicate?: typeof symbolicateFrames;
  publish?: OpsAlertPublisher;
  now?: () => Date;
  productionStage?: boolean;
}

export interface ProcessResult {
  status: "dropped" | "processed";
  groupId?: string;
  isNew?: boolean;
  regressed?: boolean;
  sampleStored?: boolean;
  alerts: AlertKind[];
}

const MAX_MERGE_HOPS = 3;

function sessionHash(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex").slice(0, 12);
}

function titleOf(report: QueuedErrorReport): string {
  const text = report.kind === "message" || !report.message ? report.message || report.name : `${report.name}: ${report.message}`;
  return text.replace(/\s+/g, " ").slice(0, 200);
}

/** The event's release is newer than (or unknown against) the release the group was resolved in. */
async function isLaterRelease(store: ErrorStore, release: string, resolvedIn: string): Promise<boolean> {
  if (release === resolvedIn) return false;
  const releases = await store.listReleases();
  const current = releases.find((r) => r.release === release);
  const resolved = releases.find((r) => r.release === resolvedIn);
  // A stale tab on an older build must not reopen a fix; unknown history is treated as a regression.
  if (current && resolved) return current.firstSeen > resolved.firstSeen;
  return true;
}

export async function processErrorReport(report: QueuedErrorReport, deps: ProcessDeps = {}): Promise<ProcessResult> {
  const store = deps.store ?? getErrorStore();
  const symbolicate = deps.symbolicate ?? symbolicateFrames;
  const publish = deps.publish ?? publishOpsAlert;
  const now = deps.now ? deps.now() : new Date();
  const productionStage = deps.productionStage ?? isProductionStage();

  if (shouldDropErrorReport(report)) return { status: "dropped", alerts: [] };

  let frames: StackFrameRecord[] = parseStack(report.stack);
  // Host elements ("at div") carry no position and are skipped by parseStack; the components remain.
  let componentFrames: StackFrameRecord[] = parseStack(report.componentStack);
  let symbolicated = false;
  // Mobile (Hermes) stacks have no uploaded maps yet; they are grouped unsymbolicated.
  if (report.origin !== "server" && report.origin !== "mobile") {
    const result = await symbolicate(frames, report.release);
    frames = result.frames;
    symbolicated = result.symbolicated;
    if (componentFrames.length > 0) componentFrames = (await symbolicate(componentFrames, report.release)).frames;
  }

  const fp = fingerprintError(report.name, report.message, frames);
  let groupId = fp.groupId;
  let previous: ErrorGroup | null = null;
  for (let hop = 0; hop <= MAX_MERGE_HOPS; hop += 1) {
    previous = await store.getGroup(groupId);
    if (!previous?.mergedInto || hop === MAX_MERGE_HOPS) break;
    groupId = previous.mergedInto;
  }

  if (report.release) await store.touchRelease(report.release, now, previous === null);

  let regressed = false;
  if (previous?.status === "resolved" && report.release) {
    const resolvedIn = previous.resolvedInRelease ?? previous.lastRelease;
    if (resolvedIn && (await isLaterRelease(store, report.release, resolvedIn))) {
      regressed = await store.reopenResolved(groupId, report.release, now);
      if (regressed) {
        await store.appendHistory({
          groupId,
          ts: now.toISOString(),
          type: "regressed",
          actor: "system",
          source: "system",
          note: `Seen again in release ${report.release}; was resolved in ${resolvedIn}.`,
          data: { release: report.release, resolvedInRelease: resolvedIn },
        });
      }
    }
  }

  const today = now.toISOString().slice(0, 10);
  const addSession = report.sessionId && (previous?.sessionsDaily[today] ?? 0) < SESSION_SET_CAP;
  const top = frames.find((f) => f.inApp);
  const culprit = [report.pageTemplate, fp.culpritFrame || (top ? top.file : "")].filter(Boolean).join(" / ");
  const recorded = await store.recordEvent({
    groupId,
    now,
    title: titleOf(report),
    name: report.name,
    culprit,
    level: report.level,
    release: report.release,
    browser: report.browser,
    template: report.pageTemplate,
    sessionHash: addSession && report.sessionId ? sessionHash(report.sessionId) : undefined,
  });

  let sampleStored = false;
  if (recorded.dayCount <= MAX_SAMPLES_PER_GROUP_PER_DAY) {
    const event: ErrorEventRecord = {
      groupId,
      sk: `${now.toISOString()}#${report.eventId}`,
      eventId: report.eventId,
      receivedAt: report.receivedAt,
      name: report.name,
      message: report.message,
      frames,
      symbolicated,
      ...(componentFrames.length > 0 ? { componentFrames } : {}),
      path: report.path,
      pageTemplate: report.pageTemplate,
      release: report.release,
      locale: report.locale,
      browser: report.browser,
      platform: report.platform,
      deviceFormFactor: report.deviceFormFactor,
      isLoggedIn: report.isLoggedIn,
      sessionId: report.sessionId,
      origin: report.origin,
      level: report.level,
      tags: report.tags,
      breadcrumbs: report.breadcrumbs,
      ttl: Math.floor(now.getTime() / 1000) + ERROR_RETENTION_DAYS * 86_400,
    };
    await store.putEvent(event);
    sampleStored = true;
  }

  let group = recorded.group;
  if (group.status === "ignored" && group.ignoredUntilCount !== undefined && group.count >= group.ignoredUntilCount) {
    if (await store.reopenIgnored(groupId)) {
      await store.appendHistory({
        groupId,
        ts: now.toISOString(),
        type: "reopened",
        actor: "system",
        source: "system",
        note: `Reached ${group.ignoredUntilCount} events, the limit it was ignored until.`,
      });
      group = { ...group, status: "unresolved", ignoredUntilCount: undefined };
    }
  }

  const sent: AlertKind[] = [];
  const decisions = decideAlerts({ group, now, regressed, regressedInRelease: report.release, productionStage });
  for (const decision of decisions) {
    try {
      if (!(await store.claimAlert(groupId, decision.claimKey, decision.claimValue))) continue;
      await publish(decision.subject, decision.text);
      sent.push(decision.kind);
    } catch (err) {
      // The group is stored; a failed alert must not send the message back through the queue.
      console.error("[error-alerts] publish failed", decision.kind, err);
    }
  }

  return { status: "processed", groupId, isNew: recorded.isNew, regressed, sampleStored, alerts: sent };
}
