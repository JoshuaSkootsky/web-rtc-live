type AnyStat = Record<string, any>;

export interface StatsSnapshot {
  bitrateMbps: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  lossPct: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  codec: string | null;
  /** e.g. "udp/srflx ↔ host" — makes the ICE path auditable. */
  icePair: string | null;
  iceState: string | null;
  dtlsState: string | null;
  jitterBufferMs: number | null;
}

/**
 * Samples one transport and turns raw RTCStats into the handful of numbers
 * we actually show. Everything here is measured — no inferred latency.
 */
export function createStatsSampler(
  getTransport: () => any,
  mode: "send" | "recv",
) {
  let lastBytes = 0;
  let lastFrames = 0;
  let lastTs = 0;

  return async (): Promise<StatsSnapshot | null> => {
    const transport = getTransport();
    if (!transport) return null;

    let report: any;
    try {
      report = await transport.getStats();
    } catch {
      return null;
    }

    const stats: AnyStat[] = Array.isArray(report)
      ? (report as AnyStat[])
      : typeof report?.values === "function"
        ? (Array.from(report.values()) as AnyStat[])
        : (Object.values(report ?? {}) as AnyStat[]);

    const byId = new Map<string, AnyStat>(
      stats.map((stat) => [stat.id as string, stat]),
    );

    const pair =
      stats.find(
        (stat) =>
          stat.type === "candidate-pair" &&
          (stat.selected === true || stat.nominated === true) &&
          stat.state === "succeeded",
      ) ??
      stats.find(
        (stat) =>
          stat.type === "candidate-pair" && stat.state === "succeeded",
      );

    const local = pair?.localCandidateId
      ? byId.get(pair.localCandidateId)
      : undefined;
    const remote = pair?.remoteCandidateId
      ? byId.get(pair.remoteCandidateId)
      : undefined;

    const media = stats
      .filter(
        (stat) =>
          stat.type === (mode === "send" ? "outbound-rtp" : "inbound-rtp") &&
          stat.kind === "video",
      )
      .sort(
        (a, b) =>
          Number(b.bytesReceived ?? b.bytesSent ?? 0) -
          Number(a.bytesReceived ?? a.bytesSent ?? 0),
      )[0];
    const remoteInbound = stats.find(
      (stat) => stat.type === "remote-inbound-rtp" && stat.kind === "video",
    );
    const transportStat = stats.find((stat) => stat.type === "transport");

    const bytes = Number(media?.bytesSent ?? media?.bytesReceived ?? 0);
    const frames = Number(media?.framesEncoded ?? media?.framesDecoded ?? 0);
    const ts = Number(media?.timestamp ?? Date.now());

    let bitrateMbps: number | null = null;
    let fps: number | null = null;
    if (lastTs > 0 && ts > lastTs) {
      const dt = (ts - lastTs) / 1000;
      if (dt > 0) {
        bitrateMbps = ((bytes - lastBytes) * 8) / 1e6 / dt;
        fps = (frames - lastFrames) / dt;
      }
    }
    lastBytes = bytes;
    lastFrames = frames;
    lastTs = ts;

    const rtt =
      pair?.currentRoundTripTime != null
        ? Number(pair.currentRoundTripTime) * 1000
        : remoteInbound?.roundTripTime != null
          ? Number(remoteInbound.roundTripTime) * 1000
          : null;

    const jitter =
      mode === "recv" ? media?.jitter : remoteInbound?.jitter;

    let lossPct: number | null = null;
    if (mode === "recv" && media && media.packetsReceived != null) {
      const received = Number(media.packetsReceived);
      const lost = Number(media.packetsLost ?? 0);
      lossPct = received + lost > 0 ? (lost / (received + lost)) * 100 : null;
    } else if (remoteInbound?.fractionLost != null) {
      lossPct = Number(remoteInbound.fractionLost) * 100;
    }

    const jitterBufferMs =
      mode === "recv" && media && Number(media.jitterBufferEmittedCount) > 0
        ? (Number(media.jitterBufferDelay) /
            Number(media.jitterBufferEmittedCount)) *
          1000
        : null;

    const codecStat = media?.codecId ? byId.get(media.codecId) : undefined;
    const codec = codecStat?.mimeType
      ? (String(codecStat.mimeType).split("/")[1]?.toUpperCase() ?? null)
      : null;

    return {
      bitrateMbps,
      rttMs: rtt,
      jitterMs: jitter != null ? Number(jitter) * 1000 : null,
      lossPct,
      width: media?.frameWidth ?? null,
      height: media?.frameHeight ?? null,
      fps,
      codec,
      icePair:
        local && remote
          ? `${local.protocol ?? "udp"}/${local.candidateType ?? "?"} ↔ ${remote.candidateType ?? "?"}`
          : null,
      iceState: transportStat?.iceState ?? null,
      dtlsState: transportStat?.dtlsState ?? null,
      jitterBufferMs,
    };
  };
}
