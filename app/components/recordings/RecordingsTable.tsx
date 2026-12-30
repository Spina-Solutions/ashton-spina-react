import type { RecordingList } from "../../types/recordings.js";
import { clock, describeSignals } from "../../utils/recordings.js";

const CELL = "border-b border-black/10 px-2 py-2 text-left dark:border-white/10";
const HEADINGS = ["Started", "Length", "Pages", "Signals"];

export function RecordingsTable({ list, open, onOpen }: { list: RecordingList; open: string; onOpen: (id: string) => void }) {
  if (list.sessions.length === 0) return <p className="text-sm opacity-60">No recordings on this day.</p>;
  return (
    <section aria-label="Recordings of the day" className="overflow-x-auto rounded-[28px] bg-white p-5 ring-1 ring-black/5 dark:bg-tile-dark dark:ring-white/10">
      <table className="w-full text-sm">
        <thead>
          <tr>
            {HEADINGS.map((heading) => <th key={heading} className={`${CELL} font-medium opacity-60`}>{heading}</th>)}
            <th className={CELL}><span className="sr-only">Watch</span></th>
          </tr>
        </thead>
        <tbody>
          {list.sessions.map((row) => (
            <tr key={row.sessionId} className={row.sessionId === open ? "bg-coral/10" : ""}>
              <td className={`${CELL} tabular-nums`}>{row.startedAt.slice(11, 16)}</td>
              <td className={`${CELL} tabular-nums`}>{clock(row.durationSeconds * 1000)}</td>
              <td className={CELL}>{row.templates.join(", ")}</td>
              <td className={CELL}>{describeSignals(row.markers)}</td>
              <td className={`${CELL} text-right`}>
                <button type="button" aria-label={`Watch the visit from ${row.startedAt.slice(11, 16)}`} onClick={() => onOpen(row.sessionId)} className="cursor-pointer font-medium underline underline-offset-4">
                  Watch
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.total > list.sessions.length ? <p className="mt-3 text-sm opacity-60">Showing {list.sessions.length} of {list.total}.</p> : null}
    </section>
  );
}
