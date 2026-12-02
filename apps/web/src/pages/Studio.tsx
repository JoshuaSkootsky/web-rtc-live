import { useCallback, useEffect, useRef, useState } from "react";
import { Device } from "mediasoup-client";
import type { JoinedData, TransportParams } from "@live-video/protocol";
import { Header } from "../components/Header";
import { SignalPanel, StatsHud } from "../components/Telemetry";
import { Signaling } from "../lib/signaling";
import { useStats } from "../lib/useStats";
import { useMicLevel } from "../lib/useMicLevel";
import { planPhrase } from "../lib/director";
import { createVoice, type VoiceRecognition } from "../lib/voice";
import type { Phase } from "../lib/types";

interface LogEntry {
  id: number;
  at: string;
  text: string;
  href?: string;
}

interface ClipResponse {
  url: string;
  seconds: number;
  segments: number;
}

export function Studio() {
  const roomId = (
    new URLSearchParams(location.search).get("room") || "demo"
  ).toLowerCase();

  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [peerId, setPeerId] = useState<string | null>(null);
  const [transportId, setTransportId] = useState<string | null>(null);
  const [events, setEvents] = useState<LogEntry[]>([]);
  const [clip, setClip] = useState<ClipResponse | null>(null);
  const [clipping, setClipping] = useState(false);
  const [dirName, setDirName] = useState("Creator");
  const [dirTitle, setDirTitle] = useState("Live from the studio");
  const [dirCaption, setDirCaption] = useState("");
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [voiceSupported, setVoiceSupported] = useState(false);

  const voiceRef = useRef<VoiceRecognition | null>(null);
  useEffect(() => {
    voiceRef.current = createVoice();
    setVoiceSupported(voiceRef.current.supported);
  }, []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const signalingRef = useRef<Signaling | null>(null);
  const sendTransportRef = useRef<any>(null);
  const producersRef = useRef<any[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const logIdRef = useRef(0);

  const stats = useStats(sendTransportRef, "send", phase === "live");
  const micLevel = useMicLevel(stream);

  const log = useCallback((text: string, href?: string) => {
    const at = new Date().toLocaleTimeString([], { hour12: false });
    setEvents((prev) =>
      [{ id: logIdRef.current++, at, text, href }, ...prev].slice(0, 40),
    );
  }, []);

  const teardown = useCallback(() => {
    for (const producer of producersRef.current) {
      try {
        producer.close();
      } catch {
        // already closed
      }
    }
    producersRef.current = [];

    try {
      sendTransportRef.current?.close();
    } catch {
      // already closed
    }
    sendTransportRef.current = null;

    signalingRef.current?.close();
    signalingRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    if (videoRef.current) videoRef.current.srcObject = null;
    setStream(null);
    setPeerId(null);
    setTransportId(null);
  }, []);

  useEffect(() => () => teardown(), [teardown]);

  const start = useCallback(async () => {
    setError(null);
    setPhase("starting");

    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      streamRef.current = media;
      setStream(media);
      if (videoRef.current) {
        videoRef.current.srcObject = media;
        await videoRef.current.play().catch(() => undefined);
      }

      const signaling = new Signaling();
      await signaling.connect();
      signalingRef.current = signaling;

      signaling.on((event) => {
        switch (event.type) {
          case "peerJoined":
            log(`${event.peer.name} joined`);
            break;
          case "peerLeft":
            log(`${event.peerId} left`);
            break;
          case "newProducer":
            log(
              `producer ${event.producer.kind} ${event.producer.producerId.slice(0, 8)}`,
            );
            break;
          case "producerClosed":
            log(`producer closed ${event.producerId.slice(0, 8)}`);
            break;
          case "error":
            log(`error: ${event.message}`);
            break;
        }
      });

      const joined = await signaling.request<JoinedData>({
        type: "join",
        roomId,
        role: "publisher",
        name: "studio",
      });

      setPeerId(joined.peerId);
      log(`joined ${joined.roomId} as ${joined.peerId}`);

      const device = new Device();
      await device.load({
        routerRtpCapabilities: joined.routerRtpCapabilities as any,
      });

      const params = await signaling.request<TransportParams>({
        type: "createTransport",
        direction: "send",
      });

      const transport = device.createSendTransport({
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
          signaling
            .request({
              type: "connectTransport",
              transportId: transport.id,
              dtlsParameters,
            })
            .then(() => callback())
            .catch(errback);
        },
      );

      transport.on(
        "produce",
        (
          { kind, rtpParameters, appData }: any,
          callback: (args: { id: string }) => void,
          errback: (error: Error) => void,
        ) => {
          signaling
            .request<{ id: string }>({
              type: "produce",
              transportId: transport.id,
              kind,
              rtpParameters,
              appData,
            })
            .then(({ id }) => callback({ id }))
            .catch(errback);
        },
      );

      transport.on("connectionstatechange", (state: string) => {
        log(`transport ${state}`);
        if (state === "failed") {
          setError("Transport failed — check the ICE/TURN configuration.");
        }
      });

      sendTransportRef.current = transport;
      setTransportId(transport.id);

      const videoTrack = media.getVideoTracks()[0];
      const audioTrack = media.getAudioTracks()[0];

      if (videoTrack) {
        const producer = await transport.produce({
          track: videoTrack,
          encodings: [{ maxBitrate: 1_500_000 }],
          codecOptions: { videoGoogleStartBitrate: 900 },
          appData: { source: "camera", label: "Camera" },
        });
        producersRef.current.push(producer);
        const settings = videoTrack.getSettings();
        log(`publishing camera ${settings.width}×${settings.height}`);
      }

      if (audioTrack) {
        const producer = await transport.produce({
          track: audioTrack,
          appData: { source: "mic", label: "Mic" },
        });
        producersRef.current.push(producer);
        log("publishing mic");
      }

      setPhase("live");
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : String(caught);
      teardown();
      setError(message);
      setPhase("error");
    }
  }, [roomId, log, teardown]);

  const stop = useCallback(() => {
    log("broadcast stopped");
    teardown();
    setPhase("idle");
  }, [log, teardown]);

  const makeClip = useCallback(async () => {
    setClipping(true);
    try {
      const response = await fetch("/api/clip", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomId, seconds: 30 }),
      });
      const data = (await response.json()) as ClipResponse & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "clip failed");
      setClip(data);
      log(`clip ready — ${data.seconds}s of program`, data.url);
    } catch (caught) {
      log(`clip failed: ${caught instanceof Error ? caught.message : caught}`);
    } finally {
      setClipping(false);
    }
  }, [roomId, log]);

  const sendCommand = useCallback(
    async (command: string, payload: Record<string, unknown>) => {
      const signaling = signalingRef.current;
      if (!signaling) {
        log("not connected — go live first");
        return;
      }
      try {
        await signaling.request({ type: "command", command, payload });
        log(`command → ${command}`);
      } catch (caught) {
        log(
          `command failed: ${caught instanceof Error ? caught.message : caught}`,
        );
      }
    },
    [log],
  );

  const handlePhrase = useCallback(
    (text: string) => {
      const plan = planPhrase(text);
      if (!plan) {
        log(`voice: no command in “${text}”`);
        return;
      }

      if (plan.kind === "clip") {
        log(`voice → clip`);
        void makeClip();
        return;
      }

      const payload =
        plan.command === "lower_third"
          ? { ...plan.payload, name: dirName, title: dirTitle }
          : plan.payload;
      void sendCommand(plan.command, payload);

      // The agent acks in the program feed itself.
      if (plan.command !== "caption") {
        void sendCommand("caption", { text: `▸ ${plan.say}`, seconds: 4 });
      }
      log(`voice → ${plan.command}: “${text}”`);
    },
    [log, makeClip, sendCommand, dirName, dirTitle],
  );

  const stopVoice = useCallback(() => {
    voiceRef.current?.stop();
    setListening(false);
  }, []);

  const startVoice = useCallback(() => {
    const voice = voiceRef.current;
    if (!voice?.supported || !signalingRef.current) return;
    setListening(true);
    setHeard("");
    voice.start(
      (utterance) => {
        setHeard(utterance.text);
        if (utterance.final) handlePhrase(utterance.text);
      },
      () => setListening(false),
    );
  }, [handlePhrase]);

  // Push-to-talk: hold V.
  useEffect(() => {
    if (!voiceSupported) return;
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      ["INPUT", "TEXTAREA"].includes(target.tagName);
    const down = (event: KeyboardEvent) => {
      if ((event.key === "v" || event.key === "V") && !event.repeat && !isTyping(event.target)) {
        startVoice();
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === "v" || event.key === "V") stopVoice();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [voiceSupported, startVoice, stopVoice]);

  const settings = stream?.getVideoTracks()[0]?.getSettings();
  const live = phase === "live";

  return (
    <div className="app">
      <Header roomId={roomId} phase={phase} variant="studio" />

      <main className="studio">
        <section className="stage-wrap">
          <div className="stage">
            <video ref={videoRef} muted playsInline autoPlay />

            {!stream && (
              <div className="stage-empty">
                <span className="pulse" />
                <h2>
                  {phase === "starting"
                    ? "Requesting camera and mic…"
                    : "Camera preview"}
                </h2>
                <p>
                  {phase === "error"
                    ? "Fix the error below, then try again."
                    : "Press Go live to publish a WebRTC stream."}
                </p>
              </div>
            )}

            <StatsHud stats={stats} />

            <div className="stage-badges">
              {live && (
                <span className="live-badge">
                  <span className="dot" />
                  LIVE
                </span>
              )}
            </div>
          </div>

          <div className="controls">
            <button
              className={live ? "btn ghost" : "btn primary"}
              onClick={live ? stop : start}
              disabled={phase === "starting"}
            >
              {live
                ? "Stop broadcast"
                : phase === "starting"
                  ? "Starting…"
                  : "Go live"}
            </button>

            <button
              className="btn ghost"
              onClick={makeClip}
              disabled={clipping || !stream}
            >
              {clipping ? "Cutting…" : "Clip 30s"}
            </button>

            {clip && (
              <a className="btn ghost" href={clip.url} target="_blank">
                Open clip ▸
              </a>
            )}

            <div className="control-meta">
              <span>camera + mic</span>
              <span className="sep">/</span>
              <span>
                {settings?.width ?? "—"}×{settings?.height ?? "—"}
              </span>
            </div>

            <div className="mic">
              <span className="mic-label">MIC</span>
              <div className="mic-bar">
                <span style={{ transform: `scaleX(${micLevel})` }} />
              </div>
            </div>
          </div>

          {error && <div className="error">{error}</div>}
        </section>

        <aside className="rail">
          <section className="panel">
            <div className="panel-head">
              <span>Signal</span>
              <span className="meta">{live ? "connected" : "idle"}</span>
            </div>
            <div className="panel-body">
              <SignalPanel
                stats={stats}
                transportId={transportId}
                mode="send"
              />
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span>Session</span>
              <span className="meta">{roomId}</span>
            </div>
            <div className="panel-body">
              <div className="kv-list">
                <div className="kv">
                  <span>role</span>
                  <span>publisher</span>
                </div>
                <div className="kv">
                  <span>peer</span>
                  <span>{peerId ?? "—"}</span>
                </div>
                <div className="kv">
                  <span>video</span>
                  <span>
                    {settings
                      ? `${settings.width}×${settings.height} @ ${settings.frameRate ?? "?"}fps`
                      : "—"}
                  </span>
                </div>
                <div className="kv">
                  <span>codec</span>
                  <span>{stats?.codec ?? "—"}</span>
                </div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span>Director</span>
              <span className="meta">commands → program feed</span>
            </div>
            <div className="panel-body director">
              <div className="dir-row">
                <button
                  className={`btn ptt ${listening ? "listening" : ""}`}
                  disabled={!live || !voiceSupported}
                  onPointerDown={startVoice}
                  onPointerUp={stopVoice}
                  onPointerLeave={stopVoice}
                  title={voiceSupported ? "" : "Voice input needs Chrome"}
                >
                  {listening
                    ? "listening…"
                    : voiceSupported
                      ? "hold to talk · V"
                      : "voice needs chrome"}
                </button>
                <div className="heard">{heard ? `“${heard}”` : ""}</div>
              </div>
              <div className="dir-row">
                <label className="dir-field">
                  <span>name</span>
                  <input
                    className="input"
                    value={dirName}
                    onChange={(event) => setDirName(event.target.value)}
                  />
                </label>
                <label className="dir-field">
                  <span>title</span>
                  <input
                    className="input"
                    value={dirTitle}
                    onChange={(event) => setDirTitle(event.target.value)}
                  />
                </label>
              </div>
              <div className="dir-buttons">
                <button
                  className="btn ghost"
                  disabled={!live}
                  onClick={() => sendCommand("lower_third", { name: dirName, title: dirTitle })}
                >
                  Lower third
                </button>
                <button
                  className="btn ghost"
                  disabled={!live}
                  onClick={() => sendCommand("stats", { seconds: 10 })}
                >
                  Stats
                </button>
                <button
                  className="btn ghost"
                  disabled={!live}
                  onClick={() => sendCommand("countdown", { seconds: 10 })}
                >
                  BRB 10s
                </button>
                <button
                  className="btn ghost"
                  disabled={!live}
                  onClick={() => sendCommand("clear", {})}
                >
                  Clear
                </button>
              </div>
              <label className="dir-field">
                <span>caption</span>
                <div className="dir-caption">
                  <input
                    className="input"
                    placeholder="say something on stream…"
                    value={dirCaption}
                    onChange={(event) => setDirCaption(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        dirCaption.trim() &&
                        live
                      ) {
                        void sendCommand("caption", {
                          text: dirCaption,
                          seconds: 6,
                        });
                        setDirCaption("");
                      }
                    }}
                  />
                  <button
                    className="btn ghost"
                    disabled={!live || !dirCaption.trim()}
                    onClick={() => {
                      void sendCommand("caption", {
                        text: dirCaption,
                        seconds: 6,
                      });
                      setDirCaption("");
                    }}
                  >
                    Send
                  </button>
                </div>
              </label>
            </div>
          </section>

          <section className="panel grow">
            <div className="panel-head">
              <span>Event log</span>
              <span className="meta">{events.length}</span>
            </div>
            <div className="log">
              {events.length === 0 ? (
                <div className="log-empty">Nothing yet.</div>
              ) : (
                events.map((entry) => (
                  <div className="log-line" key={entry.id}>
                    <span className="log-time">{entry.at}</span>
                    {entry.href ? (
                      <a href={entry.href} target="_blank" className="log-link">
                        {entry.text}
                      </a>
                    ) : (
                      <span>{entry.text}</span>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>
        </aside>
      </main>
    </div>
  );
}
