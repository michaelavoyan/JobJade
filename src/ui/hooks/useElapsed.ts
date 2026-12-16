import { useEffect, useState } from "react";

/**
 * A ticking elapsed time for a run, so a stage that waits on one long model
 * call still shows that it is alive.
 */
export function useElapsed(active: boolean, startedAt: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, startedAt]);
  if (!active || !startedAt) return "";
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  return seconds >= 60
    ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    : `${seconds}s`;
}
