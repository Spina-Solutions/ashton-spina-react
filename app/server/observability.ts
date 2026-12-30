// ─────────────────────────────────────────────────────────────────────────────
// Server-side error reporting into the first-party pipeline (server/errors/,
// ported from jobcrawls). Awaits the enqueue because a Lambda can be frozen
// right after the response is sent. Never throws.
// ─────────────────────────────────────────────────────────────────────────────
import { ingestServerError } from './errors/ingest-server-error'

/** Log and report an unexpected server error. The user id is never sent. */
export async function reportError(err: unknown, context: { area: string; path?: string; userId?: string }): Promise<void> {
  console.error(`[${context.area}]`, err)
  await ingestServerError({
    error: err instanceof Error ? err : new Error(String(err)),
    kind: 'error',
    tags: { area: context.area },
    path: context.path?.split(/[?#]/)[0],
  })
}
