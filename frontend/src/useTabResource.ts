import { useEffect, useRef, useState } from "react";

export type ReadApi = (path: string, options?: RequestInit) => Promise<any>;

// Keep one result per mounted view. Hiding a tab does not discard its request.
export function useTabResource(api: ReadApi, path: string, revision = 0, active = true) {
  const [attempt, setAttempt] = useState(0);
  const key = `${path}:${revision}:${attempt}`;
  const desired = useRef(key);
  desired.current = key;
  const mounted = useRef(false);
  const request = useRef<{ key: string; controller: AbortController } | null>(null);
  const [result, setResult] = useState<{ key: string; data: any; error: string; loading: boolean } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.controller.abort(); request.current = null; };
  }, []);

  useEffect(() => {
    if (request.current && request.current.key !== key) request.current.controller.abort();
    if (!active || request.current?.key === key) return;
    const job = { key, controller: new AbortController() };
    request.current = job;
    setResult({ key, data: null, error: "", loading: true });
    const accept = () => mounted.current && desired.current === key && request.current === job;
    api(path, { signal: job.controller.signal, cache: "no-store" })
      .then((data) => { if (accept()) setResult({ key, data, error: "", loading: false }); })
      .catch((error) => {
        if (accept()) setResult({ key, data: null, error: error?.message || "Nie udalo sie pobrac danych.", loading: false });
      });
  }, [api, path, key, active]);

  const current = result?.key === key ? result : null;
  return { data: current?.data ?? null, error: current?.error || "", loading: current?.loading ?? true,
    retry: () => setAttempt((value) => value + 1) };
}
