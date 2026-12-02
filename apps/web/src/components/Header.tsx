import type { Phase } from "../lib/types";

const LABEL: Record<Phase, string> = {
  idle: "STANDBY",
  connecting: "CONNECTING",
  starting: "STARTING",
  live: "LIVE",
  waiting: "WAITING",
  error: "ERROR",
};

export function Header({
  roomId,
  phase,
  variant,
}: {
  roomId: string;
  phase: Phase;
  variant: "studio" | "watch";
}) {
  return (
    <header className="topbar">
      <a className="wordmark" href="/">
        <span className="mark" />
        LIVE<span className="slash">/</span>VIDEO
      </a>

      <div className="topbar-right">
        <span className="chip">
          room <b>{roomId}</b>
        </span>
        <span className={`status ${phase}`}>
          <span className="dot" />
          {LABEL[phase]}
        </span>
        {variant === "studio" ? (
          <a
            className="textlink"
            href={`/?room=${encodeURIComponent(roomId)}`}
            target="_blank"
            rel="noreferrer"
          >
            Watch ↗
          </a>
        ) : (
          <a
            className="textlink"
            href={`/studio?room=${encodeURIComponent(roomId)}`}
          >
            Studio ↗
          </a>
        )}
      </div>
    </header>
  );
}
