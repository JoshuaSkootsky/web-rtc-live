import { useEffect, useState } from "react";
import { createStatsSampler, type StatsSnapshot } from "./stats";

export function useStats(
  transportRef: { current: any },
  mode: "send" | "recv",
  enabled: boolean,
): StatsSnapshot | null {
  const [stats, setStats] = useState<StatsSnapshot | null>(null);

  useEffect(() => {
    if (!enabled) {
      setStats(null);
      return;
    }

    const sampler = createStatsSampler(() => transportRef.current, mode);
    let cancelled = false;

    const tick = async () => {
      const next = await sampler();
      if (!cancelled) setStats(next);
    };

    void tick();
    const interval = window.setInterval(tick, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [enabled, mode, transportRef]);

  return stats;
}
