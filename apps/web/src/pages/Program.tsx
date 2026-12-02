import { useEffect, useRef, useState } from "react";
import { Device } from "mediasoup-client";
import type {
  ConsumerInfo,
  JoinedData,
  TransportParams,
} from "@live-video/protocol";
import {
  PROGRAM_HEIGHT,
  PROGRAM_WIDTH,
  ProgramRenderer,
} from "@live-video/renderer";
import { Signaling } from "../lib/signaling";
import type { Phase } from "../lib/types";

interface TrackEntry {
  track: MediaStreamTrack;
  kind: string;
  appData: Record<string, unknown>;
}

/**
 * The program compositor. Runs anywhere a browser runs — a normal tab for
 * preview, or a headless worker spawned by the SFU for the published feed.
 *
 * It subscribes to the camera over WebRTC, renders the broadcast layer on a
 * canvas (driven by `command` events), and publishes the composited canvas
 * back as the program producer.
 */
export function Program() {
  const roomId = (
    new URLSearchParams(location.search).get("room") || "demo"
  ).toLowerCase();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const signalingRef = useRef<Signaling | null>(null);
  const transportsRef = useRef<any>({});
  const producerRef = useRef<any>(null);
  const tracksRef = useRef<Map<string, TrackEntry>>(new Map());
  const rendererRef = useRef<ProgramRenderer | null>(null);

  const [phase, setPhase] = useState<Phase>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [lastCommand, setLastCommand] = useState<string | null>(null);

  useEffect(() => {
    rendererRef.current = new ProgramRenderer(
      canvasRef.current!.getContext("2d")!,
    );

    let cancelled = false;
    const tracks = new Map<string, TrackEntry>();
    tracksRef.current = tracks;

    let signaling: Signaling | null = null;
    let recvTransport: any = null;
    let sendTransport: any = null;
    let device: Device | null = null;
    let producer: any = null;
    let ready = false;
    const queued: string[] = [];
    const has = { camera: false, program: false };

    const rebuild = () => {
      const videos = [...tracks.entries()].filter(
        ([, entry]) => entry.kind === "video",
      );
      const preferred =
        videos.find(([, entry]) => entry.appData?.source === "camera") ??
        videos[0];
      const video = videoRef.current;
      if (video) {
        const stream = new MediaStream();
        if (preferred) stream.addTrack(preferred[1].track);
        video.srcObject = stream;
        void video.play().catch(() => undefined);
      }
      if (preferred) has.camera = true;
    };

    const consume = async (producerId: string) => {
      if (!ready || !signaling || !recvTransport || !device) {
        queued.push(producerId);
        return;
      }
      if (tracks.has(producerId)) return;

      try {
        const info = await signaling.request<ConsumerInfo>({
          type: "consume",
          transportId: recvTransport.id,
          producerId,
          rtpCapabilities: device.rtpCapabilities,
        });
        if (info.kind !== "video" || info.appData?.source !== "camera") return;

        const consumer = await recvTransport.consume({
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
          if (event.type === "command") {
            rendererRef.current?.applyCommand(
              event.command,
              event.payload,
              Date.now(),
            );
            setLastCommand(event.command);
          } else if (event.type === "newProducer") {
            void consume(event.producer.producerId);
          } else if (event.type === "producerClosed") {
            tracks.delete(event.producerId);
            has.camera = [...tracks.values()].some(
              (entry) => entry.kind === "video",
            );
            rebuild();
          }
        });

        const joined = await sig.request<JoinedData>({
          type: "join",
          roomId,
          role: "program",
          name: "program",
        });
        if (cancelled) return;
        setPhase("waiting");

        device = new Device();
        await device.load({
          routerRtpCapabilities: joined.routerRtpCapabilities as any,
        });

        const recvParams = await sig.request<TransportParams>({
          type: "createTransport",
          direction: "recv",
        });
        recvTransport = device.createRecvTransport({
          id: recvParams.id,
          iceParameters: recvParams.iceParameters as any,
          iceCandidates: recvParams.iceCandidates as any,
          dtlsParameters: recvParams.dtlsParameters as any,
          sctpParameters: recvParams.sctpParameters as any,
          iceServers: joined.iceServers,
        });
        recvTransport.on(
          "connect",
          (
            { dtlsParameters }: any,
            callback: () => void,
            errback: (e: Error) => void,
          ) => {
            sig
              .request({
                type: "connectTransport",
                transportId: recvTransport.id,
                dtlsParameters,
              })
              .then(() => callback())
              .catch(errback);
          },
        );
        transportsRef.current.recv = recvTransport;

        const sendParams = await sig.request<TransportParams>({
          type: "createTransport",
          direction: "send",
        });
        sendTransport = device.createSendTransport({
          id: sendParams.id,
          iceParameters: sendParams.iceParameters as any,
          iceCandidates: sendParams.iceCandidates as any,
          dtlsParameters: sendParams.dtlsParameters as any,
          sctpParameters: sendParams.sctpParameters as any,
          iceServers: joined.iceServers,
        });
        sendTransport.on(
          "connect",
          (
            { dtlsParameters }: any,
            callback: () => void,
            errback: (e: Error) => void,
          ) => {
            sig
              .request({
                type: "connectTransport",
                transportId: sendTransport.id,
                dtlsParameters,
              })
              .then(() => callback())
              .catch(errback);
          },
        );
        sendTransport.on(
          "produce",
          (
            { kind, rtpParameters, appData }: any,
            callback: (args: { id: string }) => void,
            errback: (e: Error) => void,
          ) => {
            sig
              .request<{ id: string }>({
                type: "produce",
                transportId: sendTransport.id,
                kind,
                rtpParameters,
                appData,
              })
              .then(({ id }) => callback({ id }))
              .catch(errback);
          },
        );
        transportsRef.current.send = sendTransport;

        // Publish the composited canvas as the program feed.
        const canvasStream = canvasRef.current!.captureStream(30);
        const track = canvasStream.getVideoTracks()[0];
        producer = await sendTransport.produce({
          track,
          encodings: [{ maxBitrate: 1_800_000 }],
          appData: { source: "program", label: "Program" },
        });
        producerRef.current = producer;

        ready = true;
        for (const info of joined.producers) {
          if (info.kind === "video" && info.appData?.source === "camera") {
            await consume(info.producerId);
          }
        }
        for (const producerId of queued.splice(0)) {
          await consume(producerId);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : String(caught));
          setPhase("error");
        }
      }
    };

    void run();

    const draw = () => {
      rendererRef.current?.draw(videoRef.current, Date.now());
      raf = requestAnimationFrame(draw);
    };
    let raf = requestAnimationFrame(draw);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      try {
        producer?.close();
      } catch {
        // already closed
      }
      try {
        recvTransport?.close();
        sendTransport?.close();
      } catch {
        // already closed
      }
      signaling?.close();
      signalingRef.current = null;
      transportsRef.current = {};
      tracks.clear();
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [roomId]);

  const status =
    phase === "error"
      ? "error"
      : tracksRef.current.size > 0
        ? "live"
        : phase === "connecting"
          ? "connecting"
          : "waiting";

  return (
    <div className="app">
      <main className="program">
        <div className="program-canvas">
          <canvas ref={canvasRef} width={PROGRAM_WIDTH} height={PROGRAM_HEIGHT} />
          <video ref={videoRef} muted playsInline autoPlay className="program-source" />
        </div>
        <div className="program-status">
          <span className={`status ${status}`}>
            <span className="dot" />
            program · {roomId}
          </span>
          {error && <span className="program-error">{error}</span>}
          {lastCommand && <span className="program-cmd">last: {lastCommand}</span>}
        </div>
      </main>
    </div>
  );
}
