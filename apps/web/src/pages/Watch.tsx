import { useEffect, useRef, useState } from "react";
import { Device } from "mediasoup-client";
import type {
  ConsumerInfo,
  JoinedData,
  TransportParams,
} from "@live-video/protocol";
import { Header } from "../components/Header";
import { SignalPanel, StatsHud } from "../components/Telemetry";
import { Signaling } from "../lib/signaling";
import { useStats } from "../lib/useStats";
import type { Phase } from "../lib/types";

interface TrackEntry {
  track: MediaStreamTrack;
  kind: string;
  appData: Record<string, unknown>;
}

export function Watch() {
  const roomId = (
    new URLSearchParams(location.search).get("room") || "demo"
  ).toLowerCase();

  const [phase, setPhase] = useState<Phase>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(true);
  const [hasVideo, setHasVideo] = useState(false);
  const [transportId, setTransportId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const signalingRef = useRef<Signaling | null>(null);
  const recvTransportRef = useRef<any>(null);
  const tracksRef = useRef<Map<string, TrackEntry>>(new Map());

  const stats = useStats(recvTransportRef, "recv", phase === "live");

  useEffect(() => {
    let cancelled = false;
    const tracks = new Map<string, TrackEntry>();
    tracksRef.current = tracks;

    let signaling: Signaling | null = null;
    let transport: any = null;
    let device: Device | null = null;
    let ready = false;
    const queued: string[] = [];

    const rebuild = () => {
      const entries = [...tracks.entries()];
      const videos = entries.filter(([, entry]) => entry.kind === "video");
      const preferred =
        videos.find(([, entry]) => entry.appData?.source === "program") ??
        videos[0];

      const stream = new MediaStream();
      if (preferred) stream.addTrack(preferred[1].track);
      for (const [, entry] of entries) {
        if (entry.kind === "audio") stream.addTrack(entry.track);
      }

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        void video.play().catch(() => undefined);
      }

      setHasVideo(Boolean(preferred));
      setPhase(stream.getTracks().length > 0 ? "live" : "waiting");
    };

    const consume = async (producerId: string) => {
      if (!ready || !signaling || !transport || !device) {
        queued.push(producerId);
        return;
      }
      if (tracks.has(producerId)) return;

      try {
        const info = await signaling.request<ConsumerInfo>({
          type: "consume",
          transportId: transport.id,
          producerId,
          rtpCapabilities: device.rtpCapabilities,
        });
        const consumer = await transport.consume({
          id: info.id,
          producerId: info.producerId,
          kind: info.kind,
          rtpParameters: info.rtpParameters,
          appData: info.appData,
        });
        await signaling.request({
          type: "resumeConsumer",
          consumerId: consumer.id,
        });
        tracks.set(producerId, {
          track: consumer.track,
          kind: info.kind,
          appData: info.appData,
        });
        rebuild();
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : String(caught));
        }
      }
    };

    const run = async () => {
      try {
        const sig = new Signaling();
        signaling = sig;
        await sig.connect();
        if (cancelled) return;
        signalingRef.current = sig;

        sig.on((event) => {
          if (event.type === "newProducer") {
            void consume(event.producer.producerId);
          } else if (event.type === "producerClosed") {
            tracks.delete(event.producerId);
            rebuild();
          } else if (event.type === "error") {
            setError(event.message);
          }
        });

        const joined = await sig.request<JoinedData>({
          type: "join",
          roomId,
          role: "viewer",
          name: "viewer",
        });
        if (cancelled) return;

        device = new Device();
        await device.load({
          routerRtpCapabilities: joined.routerRtpCapabilities as any,
        });

        const params = await sig.request<TransportParams>({
          type: "createTransport",
          direction: "recv",
        });

        transport = device.createRecvTransport({
          id: params.id,
          iceParameters: params.iceParameters as any,
          iceCandidates: params.iceCandidates as any,
          dtlsParameters: params.dtlsParameters as any,
          sctpParameters: params.sctpParameters as any,
          iceServers: joined.iceServers,
        });

        transport.on(
          "connect",
          (
            { dtlsParameters }: any,
            callback: () => void,
            errback: (error: Error) => void,
          ) => {
            sig
              .request({
                type: "connectTransport",
                transportId: transport.id,
                dtlsParameters,
              })
              .then(() => callback())
              .catch(errback);
          },
        );

        transport.on("connectionstatechange", (state: string) => {
          if (state === "failed") {
            setError("Transport failed — check the ICE/TURN configuration.");
          }
        });

        recvTransportRef.current = transport;
        setTransportId(transport.id);

        if (import.meta.env.DEV) {
          (window as any).__lv = { transport, device };
        }

        ready = true;
        for (const producer of joined.producers) {
          await consume(producer.producerId);
        }
        for (const producerId of queued.splice(0)) {
          await consume(producerId);
        }

        if (!cancelled && tracks.size === 0) setPhase("waiting");
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : String(caught));
          setPhase("error");
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
      signaling?.close();
      signalingRef.current = null;
      try {
        transport?.close();
      } catch {
        // already closed
      }
      recvTransportRef.current = null;
      tracks.clear();
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [roomId]);

  const latency =
    stats?.rttMs != null
      ? stats.rttMs / 2 + (stats.jitterBufferMs ?? 0)
      : null;

  const unmute = () => {
    setMuted(false);
    if (videoRef.current) {
      videoRef.current.muted = false;
      void videoRef.current.play().catch(() => undefined);
    }
  };

  const share = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard blocked; the URL bar still works
    }
  };

  return (
    <div className="app">
      <Header roomId={roomId} phase={phase} variant="watch" />

      <main className="watch">
        <div className="stage">
          <video ref={videoRef} playsInline autoPlay muted={muted} />

          {!hasVideo && (
            <div className="stage-empty">
              <span className="pulse" />
              <h2>
                {phase === "error"
                  ? "Could not connect"
                  : "Waiting for the studio…"}
              </h2>
              <p>
                {phase === "error"
                  ? "Check the message below and reload."
                  : "This page attaches the moment the creator goes live."}
              </p>
            </div>
          )}

          <StatsHud stats={stats} />

          <div className="stage-badges">
            {phase === "live" && (
              <span className="live-badge">
                <span className="dot" />
                LIVE
              </span>
            )}
          </div>

          {muted && hasVideo && (
            <button className="unmute" onClick={unmute}>
              Enable sound
            </button>
          )}
        </div>

        <div className="watch-foot">
          <div className="latency">
            <span className="label">one-way estimate</span>
            <span className="value">
              {latency == null
                ? "—"
                : latency < 1
                  ? "<1 ms"
                  : `${Math.round(latency)} ms`}
            </span>
            <span className="hint">RTT/2 + jitter buffer</span>
          </div>

          <div className="watch-actions">
            <button className="btn ghost" onClick={share}>
              {copied ? "Link copied" : "Copy watch link"}
            </button>
            <a className="btn ghost" href={`/studio?room=${roomId}`}>
              Open studio
            </a>
          </div>
        </div>

        {error && <div className="error">{error}</div>}

        <section className="panel">
          <div className="panel-head">
            <span>Signal</span>
            <span className="meta">
              video over WebRTC · signaling over WebSocket
            </span>
          </div>
          <div className="panel-body">
            <SignalPanel
              stats={stats}
              transportId={transportId}
              mode="recv"
            />
          </div>
        </section>
      </main>
    </div>
  );
}
