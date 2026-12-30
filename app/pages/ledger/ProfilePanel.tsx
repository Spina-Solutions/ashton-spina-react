import { useState } from "react";
import type { ChangeEvent } from "react";
import { Panel } from "./primitives.js";
import { PEOPLE } from "./data.js";
import type { LedgerState } from "./state.js";

/** Birth years for the retirement view, and a one-time restore from a saved file. */
export function ProfilePanel({ state }: { state: LedgerState }) {
  const { profile, setProfile, restore } = state;
  const [message, setMessage] = useState("");

  const setYear = (who: "ashton" | "partner", text: string) => {
    const year = parseInt(text, 10);
    setProfile(p => ({ ...p, birthYears: { ...p.birthYears, [who]: Number.isFinite(year) ? year : null } }));
  };
  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) setMessage(restore(await file.text()));
  };

  return (
    <Panel title="Details" meta="used by the retirement and net worth views">
      <div className="flex-col gap-sm">
        {(["ashton", "partner"] as const).map(who => (
          <label key={who} className="flex-between">
            <span>{PEOPLE[who].name}, year of birth</span>
            <input className="cell-input mono" inputMode="numeric" maxLength={4}
              value={profile.birthYears[who] ?? ""} onChange={e => setYear(who, e.target.value)}
              style={{ textAlign: "right", width: 80 }} />
          </label>
        ))}
        <label className="flex-between">
          <span>Restore from a file</span>
          <input type="file" accept="application/json,.json" onChange={onFile} />
        </label>
        {message && <div role="status" className="italic">{message}</div>}
      </div>
    </Panel>
  );
}
