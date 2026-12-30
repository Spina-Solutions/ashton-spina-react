import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../ts-rest/api-client.js";
import type { LedgerStatePayload } from "../../ts-rest/contract.js";
import { readLedgerKey, saveLedgerKey } from "./ledger-key.js";

export type SyncStatus = "locked" | "loading" | "offline" | "idle" | "saving" | "saved" | "error";

export function useLedgerSync(
  payload: LedgerStatePayload,
  onLoad: (state: LedgerStatePayload) => void,
) {
  const [status, setStatus] = useState<SyncStatus>("loading");
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const key = useRef("");
  const [refused, setRefused] = useState(false);
  // Stays true until the server has answered with the saved state. Nothing is ever saved before
  // that, so blank starting values can never replace the figures in the database.
  const initialising = useRef(true);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Tracks whether a save is queued or in-flight so a focus-refetch never clobbers
  // a local edit the user just made on this device.
  const hasPendingSave = useRef(false);
  const inFlightSave = useRef(false);
  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;
  const loadedRef = useRef(false);

  const persist = useCallback(async (data: LedgerStatePayload) => {
    setStatus("saving");
    inFlightSave.current = true;
    try {
      const res = await apiClient.saveLedgerState({ headers: { authorization: `Bearer ${key.current}` }, body: data });
      if (res.status === 200) {
        setLastSaved(res.body.updatedAt);
        setStatus("saved");
        setTimeout(() => setStatus(s => (s === "saved" ? "idle" : s)), 2500);
      } else {
        setStatus("error");
      }
    } catch {
      setStatus("error");
    } finally {
      inFlightSave.current = false;
      hasPendingSave.current = false;
    }
  }, []);

  const lock = useCallback((wrongKey: boolean) => {
    initialising.current = true;
    clearTimeout(saveTimer.current);
    hasPendingSave.current = false;
    saveLedgerKey("");
    setRefused(wrongKey);
    setStatus("locked");
  }, []);

  const open = useCallback(async (candidate: string) => {
    if (!candidate) return lock(false);
    key.current = candidate;
    setStatus("loading");
    try {
      const res = await apiClient.getLedgerState({ headers: { authorization: `Bearer ${candidate}` } });
      if (res.status === 401) return lock(true);
      if (res.status !== 200) return setStatus("offline");
      saveLedgerKey(candidate);
      setRefused(false);
      if (res.body.state !== null) {
        loadedRef.current = true;
        onLoadRef.current(res.body.state);
      }
      setLastSaved(res.body.updatedAt);
      setStatus("idle");
      initialising.current = false;
    } catch {
      setStatus("offline");
    }
  }, [lock]);

  const reload = useCallback(async () => {
    // The first load never succeeded: start again from there.
    if (initialising.current) return open(key.current);
    // Skip if a local save is pending / running — the server is about to be overwritten
    // with what this device has anyway, so pulling now would either lose edits or race.
    if (hasPendingSave.current || inFlightSave.current) return;
    try {
      const res = await apiClient.getLedgerState({ headers: { authorization: `Bearer ${key.current}` } });
      if (res.status === 200 && res.body.state !== null) {
        loadedRef.current = true;
        onLoadRef.current(res.body.state);
        setLastSaved(res.body.updatedAt);
        setStatus("idle");
      }
    } catch {
      // network blip — ignore
    }
  }, [open]);

  useEffect(() => { void open(readLedgerKey()); }, [open]);

  // Debounced auto-save whenever the payload changes after initial load
  useEffect(() => {
    if (initialising.current) return;
    // The state that just came from the server needs no saving.
    if (loadedRef.current) {
      loadedRef.current = false;
      return;
    }
    hasPendingSave.current = true;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => persist(payload), 2000);
    return () => clearTimeout(saveTimer.current);
  }, [payload, persist]);

  // Pull the latest server state when the tab regains focus / becomes visible again.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onVisible = () => {
      if (document.visibilityState === "visible" && !initialising.current) reload();
    };
    const onFocus = () => {
      if (!initialising.current) reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [reload]);

  // Periodic background poll — catches changes made on another device while this tab stays open
  useEffect(() => {
    const id = setInterval(() => {
      if (!initialising.current && document.visibilityState === "visible") reload();
    }, 60_000);
    return () => clearInterval(id);
  }, [reload]);

  return { status, lastSaved, reload, unlock: open, refused };
}
