/**
 * ErrorDailyDigestFunction (cdk/lib/observability-errors.ts): 07:00 Helsinki, one message to the
 * ops topic with the error groups that are new, regressed, and the 10 busiest over the last 24
 * hours (spec 14, B5). Skips sending when there is nothing to report. Titles, counts, culprits and
 * backoffice links only; never stacks or payloads.
 */
import { buildErrorDigest, type DigestData } from "../server/errors/error-groups";
import { errorGroupUrl } from "../server/errors/error-tracking-config";
import { publishOpsAlert } from "../server/errors/ops-alert-publisher";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function formatErrorDigest(data: DigestData): string | null {
  if (data.newGroups.length === 0 && data.regressedGroups.length === 0 && data.top.length === 0) return null;
  const section = (heading: string, lines: string[]) => (lines.length ? [heading, ...lines, ""] : []);
  const line = (g: { title: string; groupId: string; culprit: string }, count: string) =>
    `- ${clip(g.title, 120)} (${count})${g.culprit ? `\n  ${clip(g.culprit, 120)}` : ""}\n  ${errorGroupUrl(g.groupId)}`;
  return [
    "Errors in the last 24 hours",
    "",
    ...section("New groups", data.newGroups.map((g) => line(g, `${g.events} events`))),
    ...section("Regressed", data.regressedGroups.map((g) => line(g, `${g.events} events`))),
    ...section("Busiest groups", data.top.map((g) => line(g, `${g.events24h} events`))),
  ]
    .join("\n")
    .trim();
}

export const handler = async (): Promise<void> => {
  try {
    const message = formatErrorDigest(await buildErrorDigest());
    if (!message) {
      console.log("[error-digest] nothing to report");
      return;
    }
    await publishOpsAlert("ashtonspina error digest", message);
  } catch (error) {
    // Like every scheduled digest here: log and exit quietly, tomorrow's run is the retry.
    console.error("[error-digest] failed:", error);
  }
};
