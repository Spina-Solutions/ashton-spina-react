import { useState } from "react";
import type { FormEvent } from "react";

export function KeyForm({ refused, onKey }: { refused: boolean; onKey: (key: string) => void }) {
  const [key, setKey] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (key.trim()) onKey(key.trim());
  };
  return (
    <form onSubmit={submit} className="mx-auto flex max-w-sm flex-col gap-3 py-24">
      <h1 className="text-3xl font-medium tracking-tight">Recordings</h1>
      <label htmlFor="recordings-key" className="text-sm opacity-70">Enter the statistics key</label>
      <input
        id="recordings-key"
        type="password"
        autoComplete="current-password"
        value={key}
        onChange={(event) => setKey(event.target.value)}
        aria-invalid={refused}
        aria-describedby={refused ? "recordings-key-error" : undefined}
        className="h-11 rounded-xl bg-white px-3 ring-1 ring-black/15 dark:bg-tile-dark dark:ring-white/20"
      />
      {refused ? <p id="recordings-key-error" role="alert" className="text-sm text-coral-dark dark:text-coral">That key was not accepted.</p> : null}
      <button type="submit" className="h-11 cursor-pointer rounded-full bg-ink text-paper dark:bg-paper dark:text-ink">Open</button>
    </form>
  );
}
