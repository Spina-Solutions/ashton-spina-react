import { createHash, timingSafeEqual } from "node:crypto";

const MIN_KEY_LENGTH = 32;
const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * True when the request carries `Authorization: Bearer <expected>`. A missing or short expected
 * key refuses everyone, so a deploy without the key keeps the door closed. Compares hashes of
 * equal length, so the time taken says nothing about the key.
 */
export function hasBearerKey(authorization: string | null | undefined, expected: string | undefined): boolean {
  const key = expected?.trim() ?? "";
  if (key.length < MIN_KEY_LENGTH) return false;
  const given = /^Bearer\s+(.+)$/i.exec(authorization ?? "")?.[1]?.trim() ?? "";
  return timingSafeEqual(digest(given), digest(key));
}
