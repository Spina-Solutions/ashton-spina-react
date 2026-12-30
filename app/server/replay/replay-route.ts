/**
 * POST /api/replay?sid=&seg=&seq= : one gzipped session-replay chunk from the recorder
 * (utils/replay/replay-recorder.ts). Validates, drops crawlers and anything without
 * analytics consent, and stores the uploaded bytes as they are (server/replay/replay-store.ts).
 *
 * Unlike /api/client-error this route requires the consent cookie to be present and to say yes:
 * a recording is the most detailed thing we keep about a visit, so "no proof of consent" means no.
 * Sets no cookies and stores no IP: the IP is only the key of a transient in-memory token bucket.
 * Fire-and-forget: every outcome a recorder cannot act on is a 204.
 */
import { Hono } from 'hono';
import { clientIpOf } from '../client-ip';
import { allowsSessionRecording, parseConsentFromCookieString } from '../../utils/consent/consent';
import { REPLAY_MAX_CHUNK_BYTES, REPLAY_SEGMENT_ID_RE, REPLAY_SESSION_ID_RE } from '../../utils/replay/replay-config';
import { parseUserAgentBrowser } from '../user-agent';
import { MAX_SEQ, chunkFileName, chunkKey, parseReplayChunk, segmentDay } from './replay-chunk';
import { getReplayStore } from './replay-store';

// A recording page uploads every 10s (6 a minute); allow a few tabs and the page-leave flush.
const BUCKET_CAPACITY = 40;
const REFILL_PER_MS = 30 / 60_000;

interface TokenBucket {
  tokens: number;
  updatedAt: number;
}

const buckets = new Map<string, TokenBucket>();

export function takeReplayToken(ip: string, now: number = Date.now()): boolean {
  if (buckets.size > 5000) {
    for (const [key, b] of buckets) if (now - b.updatedAt > 10 * 60_000) buckets.delete(key);
  }
  const bucket = buckets.get(ip) ?? { tokens: BUCKET_CAPACITY, updatedAt: now };
  bucket.tokens = Math.min(BUCKET_CAPACITY, bucket.tokens + (now - bucket.updatedAt) * REFILL_PER_MS);
  bucket.updatedAt = now;
  buckets.set(ip, bucket);
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

export function resetReplayRateLimitsForTests(): void {
  buckets.clear();
}

export const replayRouter = new Hono();

replayRouter.post('/', async (c) => {
  const ip = clientIpOf((name) => c.req.header(name));
  if (!takeReplayToken(ip)) return c.json({ error: 'rate_limited' }, 429);

  // A yes given before the policy named recordings does not count (allowsSessionRecording).
  if (!allowsSessionRecording(parseConsentFromCookieString(c.req.header('cookie')))) return c.body(null, 204);
  if (parseUserAgentBrowser(c.req.header('user-agent') ?? '').isBot) return c.body(null, 204);

  const sessionId = c.req.query('sid') ?? '';
  const segmentId = c.req.query('seg') ?? '';
  const seq = Number(c.req.query('seq'));
  if (!REPLAY_SESSION_ID_RE.test(sessionId) || !REPLAY_SEGMENT_ID_RE.test(segmentId) || !Number.isInteger(seq) || seq < 0 || seq > MAX_SEQ) {
    return c.json({ error: 'invalid_request' }, 400);
  }
  const day = segmentDay(segmentId);
  // A segment id claiming a day far from today is a forged or broken client: refuse it.
  if (!day || Math.abs(Number(segmentId.slice(0, 13)) - Date.now()) > 36 * 3600_000) return c.json({ error: 'invalid_request' }, 400);

  const declared = Number(c.req.header('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > REPLAY_MAX_CHUNK_BYTES) return c.json({ error: 'payload_too_large' }, 413);
  let body: Uint8Array;
  try {
    body = new Uint8Array(await c.req.arrayBuffer());
  } catch {
    return c.json({ error: 'invalid_request' }, 400);
  }
  if (body.byteLength > REPLAY_MAX_CHUNK_BYTES) return c.json({ error: 'payload_too_large' }, 413);

  const parsed = parseReplayChunk(body);
  if (!parsed.ok) return c.json({ error: 'invalid_request', reason: parsed.reason }, 400);

  try {
    await getReplayStore().put(chunkKey(day, sessionId, segmentId, chunkFileName(seq, parsed.chunk.template, parsed.chunk.markers)), body);
  } catch (err) {
    console.error('[replay] could not store chunk', (err as { name?: string } | null)?.name ?? err);
  }
  return c.body(null, 204);
});
