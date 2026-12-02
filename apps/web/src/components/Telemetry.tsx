import type { StatsSnapshot } from "../lib/stats";

const DASH = "—";

function num(value: number | null | undefined, digits = 0): string {
  return value == null || Number.isNaN(value) ? DASH : value.toFixed(digits);
}

export function StatsHud({ stats }: { stats: StatsSnapshot | null }) {
  const cells: Array<[string, string, string]> = [
    [
      "bitrate",
      stats?.bitrateMbps != null ? stats.bitrateMbps.toFixed(2) : DASH,
      "Mbps",
    ],
    ["rtt", num(stats?.rttMs), "ms"],
    ["jitter", num(stats?.jitterMs, 1), "ms"],
    ["loss", num(stats?.lossPct, 1), "%"],
    [
      "res",
      stats?.width && stats?.height ? `${stats.width}×${stats.height}` : DASH,
      "",
    ],
    ["fps", num(stats?.fps), ""],
  ];

  return (
    <div className="hud" aria-label="Live stream stats">
      {cells.map(([label, value, unit]) => (
        <div className="hud-cell" key={label}>
          <span className="hud-label">{label}</span>
          <span className="hud-value">
            {value}
            {unit && <span className="hud-unit">{unit}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function SignalPanel({
  stats,
  transportId,
  mode,
}: {
  stats: StatsSnapshot | null;
  transportId: string | null;
  mode: "send" | "recv";
}) {
  const rows: Array<[string, string]> = [
    ["direction", mode === "send" ? "publish" : "subscribe"],
    ["ice pair", stats?.icePair ?? DASH],
    ["ice state", stats?.iceState ?? DASH],
    ["dtls", stats?.dtlsState ?? DASH],
    ["codec", stats?.codec ?? DASH],
    [
      "jitter buffer",
      stats?.jitterBufferMs != null
        ? `${stats.jitterBufferMs.toFixed(0)} ms`
        : DASH,
    ],
    ["transport", transportId ? transportId.slice(0, 12) : DASH],
  ];

  return (
    <div className="kv-list">
      {rows.map(([key, value]) => (
        <div className="kv" key={key}>
          <span>{key}</span>
          <span title={value}>{value}</span>
        </div>
      ))}
    </div>
  );
}
