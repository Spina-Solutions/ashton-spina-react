import type { LedgerStatePayload } from "../../../ts-rest/contract.js";
import type { Profile } from "../data.js";

export type RestoreResult =
  | { ok: true; state: LedgerStatePayload; what: "everything" | "profile" }
  | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Reads a restore file. An empty ledger takes everything in it. A ledger that already holds
 * figures keeps them and takes only the birth years and the net worth history, so a restore
 * can never replace newer figures with old ones.
 */
export function restoreLedger(text: string, current: LedgerStatePayload): RestoreResult {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file is not a ledger restore file." };
  }
  if (!isObject(file) || !Array.isArray(file.assets) || !isObject(file.income) || !isObject(file.profile)) {
    return { ok: false, error: "This file is not a ledger restore file." };
  }
  const lists = [current.joint, current.ashtonP, current.mariaP, current.assets, current.debts, current.ious, current.bizCosts, current.pensions ?? []];
  const empty = lists.every(list => list.length === 0) && current.bizRevenue === 0;
  if (empty) return { ok: true, state: file as LedgerStatePayload, what: "everything" };
  return { ok: true, state: { ...current, profile: file.profile as unknown as Profile }, what: "profile" };
}
