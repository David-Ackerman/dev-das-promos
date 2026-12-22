/** How long each step of a run takes; a step that runs several times adds up. */
export function createTimer(now: () => number = Date.now) {
  const startedAt = now();
  const spent = new Map<string, number>();
  /** Starts a step; call the returned function when it ends. */
  const start = (step: string) => {
    const t = now();
    return () => void spent.set(step, (spent.get(step) ?? 0) + now() - t);
  };
  return {
    start,
    async run<T>(step: string, fn: () => Promise<T>): Promise<T> {
      const stop = start(step);
      try {
        return await fn();
      } finally {
        stop();
      }
    },
    total: () => now() - startedAt,
    /** Time spent in these steps together. */
    of: (...steps: string[]) => steps.reduce((ms, s) => ms + (spent.get(s) ?? 0), 0),
    /** Milliseconds per step. */
    steps: () => Object.fromEntries(spent),
    /** "housekeeping 4s · Shopee 41s · …", in the order the steps first ended. */
    breakdown: () => [...spent].map(([step, ms]) => `${step} ${duration(ms)}`).join(" · "),
  };
}

/** 41_000 -> "41s", 125_000 -> "2m05s". */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}
