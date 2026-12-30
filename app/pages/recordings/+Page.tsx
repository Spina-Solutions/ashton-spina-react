import { useEffect, useState } from "react";
import { KeyForm } from "../../components/recordings/KeyForm.js";
import { RecordingPlayer } from "../../components/recordings/RecordingPlayer.js";
import { RecordingsTable } from "../../components/recordings/RecordingsTable.js";
import { useSearchState } from "../../hooks/useSearchState.js";
import type { RecordingList } from "../../types/recordings.js";
import { shiftDay } from "../../utils/recordings.js";
import { KeyRefused, fetchRecordings, readRecordingsKey, saveRecordingsKey } from "./recordings-api.js";

const KEPT_DAYS = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STEP = "h-9 w-9 cursor-pointer rounded-full ring-1 ring-black/15 disabled:opacity-40 dark:ring-white/20";

export default function Page() {
  const today = new Date().toISOString().slice(0, 10);
  const [key, setKey] = useState(readRecordingsKey);
  const [refused, setRefused] = useState(false);
  const [chosenDay, setDay] = useSearchState("day");
  const [signals, setSignals] = useSearchState("signals");
  const [open, setOpen] = useSearchState("replay");
  const [list, setList] = useState<RecordingList | null>(null);
  const [failed, setFailed] = useState(false);
  const day = DAY.test(chosenDay) ? chosenDay : today;
  const onlySignals = signals === "1";

  useEffect(() => {
    if (!key) return;
    let live = true;
    setList(null);
    setFailed(false);
    fetchRecordings(day, onlySignals, key).then(
      (loaded) => {
        if (!live) return;
        saveRecordingsKey(key);
        setRefused(false);
        setList(loaded);
      },
      (error: unknown) => {
        if (!live) return;
        if (!(error instanceof KeyRefused)) return setFailed(true);
        saveRecordingsKey("");
        setKey("");
        setRefused(true);
      },
    );
    return () => {
      live = false;
    };
  }, [day, onlySignals, key]);

  if (!key) return <KeyForm refused={refused} onKey={setKey} />;

  const watch = (id: string) => {
    // The day goes into the address too, so the link still works tomorrow.
    setDay(day);
    setOpen(id);
    window.scrollTo({ top: 0 });
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-3xl font-medium tracking-tight">Recordings</h1>
        <button type="button" aria-label="Previous day" className={STEP} onClick={() => setDay(shiftDay(day, -1))}>‹</button>
        <input type="date" aria-label="Day" value={day} max={today} min={shiftDay(today, -KEPT_DAYS)} onChange={(event) => event.target.value && setDay(event.target.value)} className="h-9 rounded-lg bg-transparent px-2 text-sm ring-1 ring-black/15 dark:ring-white/20" />
        <button type="button" aria-label="Next day" className={STEP} disabled={day >= today} onClick={() => setDay(shiftDay(day, 1))}>›</button>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={onlySignals} onChange={(event) => setSignals(event.target.checked ? "1" : "")} /> Only with signals
        </label>
      </div>
      <p className="text-sm opacity-60">Visits that chose “Allow statistics”. Everything typed is hidden. Kept 30 days. Days and times are UTC.</p>
      {open ? <RecordingPlayer key={`${open}-${day}`} sessionId={open} day={day} accessKey={key} onClose={() => setOpen("")} /> : null}
      {failed ? <p role="alert" className="text-sm">Recordings could not be loaded.</p> : null}
      {!list && !failed ? <p role="status" className="text-sm opacity-60">Loading…</p> : null}
      {list ? <RecordingsTable list={list} open={open} onOpen={watch} /> : null}
    </div>
  );
}
