/** The key that opens the ledger, remembered on this device only. */
const STORAGE_KEY = "ledger.key";

export function readLedgerKey(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveLedgerKey(key: string): void {
  try {
    if (key) localStorage.setItem(STORAGE_KEY, key);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is blocked: the key lasts until the page closes.
  }
}
