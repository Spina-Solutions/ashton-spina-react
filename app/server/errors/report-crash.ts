/**
 * For the Lambda entry point's last-resort catch: reports the crash to the first-party error
 * pipeline and waits for the enqueue, because the handler rethrows right after and Lambda may freeze
 * the container before a fire-and-forget report gets out. The pipeline is imported lazily so its
 * SQS client stays off the cold-start path. Never throws.
 */
export async function reportCrash(err: unknown, tags: Record<string, string>, path?: string): Promise<void> {
  try {
    const { ingestServerError } = await import("./ingest-server-error");
    await ingestServerError({
      error: err instanceof Error ? err : new Error(String(err)),
      kind: "error",
      level: "fatal",
      tags,
      path: path?.split(/[?#]/)[0],
    });
  } catch {
    // Reporting is best effort.
  }
}

/** Longest the crash report may delay the failing invocation's own error. */
export const CRASH_REPORT_TIMEOUT_MS = 1500;

type CrashReporter = (err: unknown, tags: Record<string, string>, path?: string) => Promise<void>;

/** A thrown `Response` is control flow (a handler short-circuiting), not a crash. */
function isExpectedControlFlow(err: unknown): boolean {
  return typeof Response !== "undefined" && err instanceof Response;
}

function requestPath(event: unknown): string | undefined {
  const e = event as { rawPath?: unknown; path?: unknown } | null | undefined;
  const p = e?.rawPath ?? e?.path;
  return typeof p === "string" ? p : undefined;
}

/**
 * Wraps a Lambda handler so an error it throws is reported through `reportCrash` and then rethrown
 * unchanged. Successful invocations are returned untouched. The report never throws and is bounded
 * by `timeoutMs`, so a broken or hung pipeline cannot change the outcome or hold the invocation.
 *
 * Limits: this sees only errors thrown by the handler during an invocation. Hono already turns
 * errors inside the app into 500 responses (those are reported by server/observability.ts). An
 * error while the module is being imported (cold start) happens before any code here can run, so it
 * only reaches CloudWatch; nor does this add a process-level unhandledRejection listener, which
 * would change how the Lambda runtime crashes.
 */
export function withCrashReporting<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>,
  report: CrashReporter = reportCrash,
  timeoutMs: number = CRASH_REPORT_TIMEOUT_MS,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    try {
      return await handler(...args);
    } catch (err) {
      if (!isExpectedControlFlow(err)) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.resolve().then(() => report(err, { source: "lambda-handler" }, requestPath(args[0]))),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, timeoutMs);
            }),
          ]);
        } catch {
          // Reporting is best effort; the original error below is what matters.
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      throw err;
    }
  };
}
