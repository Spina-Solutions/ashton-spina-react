/**
 * Alert rules for error groups (spec 14, B5), as pure decisions plus the message text. The
 * processor claims each alert (ErrorStore.claimAlert) before publishing so concurrent processors
 * and re-delivered messages never send it twice.
 *
 *   new         a group in production with 3+ events or 2+ sessions within an hour of first seen
 *   regression  an event on a group resolved in an earlier release reopened it (decided by the processor)
 *   spike       10x the 7-day hourly median (zeros included, floored at 1) and at least 20 events in the hour
 *
 * Text carries the title, a count, the culprit and the backoffice link. Never a stack, a payload,
 * a path, a session id or a breadcrumb.
 */
import type { ErrorGroup } from "./types";
import { errorGroupUrl } from "./error-tracking-config";
import { hourKey } from "./error-groups-repository";

export const NEW_GROUP_MIN_EVENTS = 3;
export const NEW_GROUP_MIN_SESSIONS = 2;
export const NEW_GROUP_WINDOW_MS = 60 * 60 * 1000;
export const SPIKE_MIN_EVENTS = 20;
export const SPIKE_MULTIPLIER = 10;

export type AlertKind = "new" | "regression" | "spike";

export interface AlertDecision {
  kind: AlertKind;
  /** Group attribute used as the "already sent" marker. */
  claimKey: string;
  claimValue: string;
  subject: string;
  text: string;
}

export interface AlertInput {
  group: ErrorGroup;
  now: Date;
  /** The processor just reopened this group because of an event from a new release. */
  regressedInRelease?: string | null;
  regressed?: boolean;
  /** Alerts are for production only. */
  productionStage: boolean;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function body(headline: string, group: ErrorGroup, detail: string): string {
  return [headline, clip(group.title, 200), detail, group.culprit ? `Culprit: ${clip(group.culprit, 200)}` : "", errorGroupUrl(group.groupId)]
    .filter(Boolean)
    .join("\n");
}

/** Sessions seen on the group's last two days (the window for the "2+ sessions in an hour" rule). */
function recentSessions(group: ErrorGroup, now: Date): number {
  const today = now.toISOString().slice(0, 10);
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  return (group.sessionsDaily[today] ?? 0) + (group.sessionsDaily[yesterday] ?? 0);
}

export function medianHourlyCount(group: ErrorGroup, now: Date): number {
  const counts: number[] = [];
  for (let i = 1; i < 24 * 7; i += 1) {
    counts.push(group.hourly[hourKey(new Date(now.getTime() - i * 3_600_000))] ?? 0);
  }
  counts.sort((a, b) => a - b);
  const mid = Math.floor(counts.length / 2);
  return counts.length % 2 ? counts[mid]! : (counts[mid - 1]! + counts[mid]!) / 2;
}

export function decideAlerts(input: AlertInput): AlertDecision[] {
  if (!input.productionStage) return [];
  const { group, now } = input;
  const decisions: AlertDecision[] = [];

  if (input.regressed) {
    decisions.push({
      kind: "regression",
      claimKey: "alertedRegression",
      claimValue: `${input.regressedInRelease ?? "unknown"}@${now.toISOString()}`,
      subject: `Error regressed: ${clip(group.title, 60)}`,
      text: body("An error marked resolved is back and has been reopened.", group, `Seen again in release ${input.regressedInRelease ?? "unknown"}; ${group.count} events in total.`),
    });
  }

  const ageMs = now.getTime() - Date.parse(group.firstSeen);
  if (group.status === "unresolved" && ageMs <= NEW_GROUP_WINDOW_MS) {
    const sessions = recentSessions(group, now);
    if (group.count >= NEW_GROUP_MIN_EVENTS || sessions >= NEW_GROUP_MIN_SESSIONS) {
      decisions.push({
        kind: "new",
        claimKey: "alertedNewAt",
        claimValue: "new",
        subject: `New error: ${clip(group.title, 70)}`,
        text: body("A new error group is accumulating events.", group, `${group.count} events${sessions ? `, ${sessions} sessions` : ""} in the first hour.`),
      });
    }
  }

  const thisHour = group.hourly[hourKey(now)] ?? 0;
  if (thisHour >= SPIKE_MIN_EVENTS && group.status !== "ignored") {
    const baseline = Math.max(1, medianHourlyCount(group, now));
    if (thisHour >= SPIKE_MULTIPLIER * baseline) {
      decisions.push({
        kind: "spike",
        claimKey: "alertedSpikeHour",
        claimValue: hourKey(now),
        subject: `Error spike: ${clip(group.title, 70)}`,
        text: body("An error group is spiking.", group, `${thisHour} events this hour against a typical ${baseline} an hour over the last 7 days.`),
      });
    }
  }
  return decisions;
}
