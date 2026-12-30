import { useCallback, useEffect, useState } from "react";

/** One URL query parameter as state. Empty removes it. Client-only pages: it reads the address at once. */
export function useSearchState(name: string): [string, (next: string) => void] {
  const read = useCallback(() => new URLSearchParams(window.location.search).get(name) ?? "", [name]);
  const [value, setValue] = useState(read);

  useEffect(() => {
    const sync = () => setValue(read());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, [read]);

  const set = useCallback(
    (next: string) => {
      const url = new URL(window.location.href);
      if (next) url.searchParams.set(name, next);
      else url.searchParams.delete(name);
      window.history.replaceState(window.history.state, "", url);
      setValue(next);
    },
    [name],
  );

  return [value, set];
}
