import { useState } from "react";
import type { FormEvent } from "react";

/** Shown instead of the ledger until the server accepts the key. */
export function Unlock({ refused, onKey }: { refused: boolean; onKey: (key: string) => void }) {
  const [key, setKey] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (key.trim()) onKey(key.trim());
  };
  return (
    <form
      onSubmit={submit}
      style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, padding: 24 }}
    >
      <h1 style={{ fontFamily: "var(--serif, serif)", fontSize: 34 }}>The Ledger</h1>
      <label htmlFor="ledger-key" className="italic">Enter the ledger key</label>
      <input
        id="ledger-key" type="password" autoComplete="current-password" autoFocus
        className="cell-input mono" value={key} onChange={e => setKey(e.target.value)}
        aria-invalid={refused} aria-describedby={refused ? "ledger-key-error" : undefined}
        style={{ width: 280, border: "1px solid var(--rule-soft)", padding: "8px 10px" }}
      />
      {refused && <div id="ledger-key-error" role="alert" className="neg">That key was not accepted.</div>}
      <button className="btn" type="submit">Open</button>
    </form>
  );
}
