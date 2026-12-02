import * as mediasoup from "mediasoup";
import { join } from "node:path";
import type { WebSocket } from "ws";
import type {
  ConsumerInfo,
  IceServer,
  Json,
  MediaKind,
  PeerInfo,
  ProducerInfo,
  Role,
  ServerEvent,
  TransportParams,
} from "@live-video/protocol";
import { config } from "./config.ts";
import { Recorder } from "./recorder.ts";

type Router = mediasoup.types.Router;
type WebRtcTransport = mediasoup.types.WebRtcTransport;
type Producer = mediasoup.types.Producer;
type Consumer = mediasoup.types.Consumer;
type RtpCapabilities = mediasoup.types.RtpCapabilities;

export const mediaCodecs: mediasoup.types.RtpCodecCapability[] = [
  {
    kind: "audio",
    mimeType: "audio/opus",
    preferredPayloadType: 111,
    clockRate: 48000,
    channels: 2,
  },
  {
    kind: "video",
    mimeType: "video/VP8",
    preferredPayloadType: 96,
    clockRate: 90000,
    parameters: { "x-google-start-bitrate": 1000 },
  },
  {
    kind: "video",
    mimeType: "video/H264",
    preferredPayloadType: 97,
    clockRate: 90000,
    parameters: {
      "packetization-mode": 1,
      "profile-level-id": "42e01f",
      "level-asymmetry-allowed": 1,
    },
  },
];

export interface Peer {
  id: string;
  ws: WebSocket;
  role: Role;
  name: string;
  transports: Map<string, WebRtcTransport>;
  producers: Map<string, Producer>;
  consumers: Map<string, Consumer>;
}

interface ProducerEntry {
  producer: Producer;
  peerId: string;
  appData: Json;
}

export class Room {
  readonly peers = new Map<string, Peer>();
  readonly producers = new Map<string, ProducerEntry>();
  readonly createdAt = Date.now();
  private readonly recorders = new Map<string, Recorder>();
  private readonly pendingRecordings = new Map<string, NodeJS.Timeout>();
  private readonly bitrateCache = new Map<string, { bytes: number; ts: number }>();
  private nextPeerId = 1;

  constructor(
    readonly id: string,
    readonly router: Router,
    readonly iceServers: IceServer[],
  ) {}

  addPeer(ws: WebSocket, role: Role, name: string): Peer {
    const peer: Peer = {
      id: `p${this.nextPeerId++}`,
      ws,
      role,
      name,
      transports: new Map(),
      producers: new Map(),
      consumers: new Map(),
    };
    this.peers.set(peer.id, peer);
    this.broadcast(
      { type: "peerJoined", peer: this.peerInfo(peer) },
      peer.id,
    );
    return peer;
  }

  removePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;

    this.clearPendingRecording(peerId);
    const recorder = this.recorders.get(peerId);
    if (recorder) {
      this.recorders.delete(peerId);
      void recorder.stop();
    }

    for (const producer of [...peer.producers.values()]) {
      this.dropProducer(producer.id);
    }
    for (const consumer of [...peer.consumers.values()]) {
      consumer.close();
    }
    for (const transport of [...peer.transports.values()]) {
      transport.close();
    }
    this.peers.delete(peerId);
    this.broadcast({ type: "peerLeft", peerId });
  }

  peerInfos(exceptPeerId?: string): PeerInfo[] {
    return [...this.peers.values()]
      .filter((peer) => peer.id !== exceptPeerId)
      .map((peer) => this.peerInfo(peer));
  }

  producerInfos(): ProducerInfo[] {
    return [...this.producers.entries()].map(([producerId, entry]) => ({
      producerId,
      peerId: entry.peerId,
      kind: entry.producer.kind as MediaKind,
      appData: entry.appData,
    }));
  }

  requireTransport(peer: Peer, transportId: string): WebRtcTransport {
    const transport = peer.transports.get(transportId);
    if (!transport) throw new Error(`Unknown transport ${transportId}`);
    if (transport.closed) throw new Error(`Transport ${transportId} is closed`);
    return transport;
  }

  async createTransport(
    peer: Peer,
    direction: "send" | "recv",
  ): Promise<TransportParams> {
    const transport = await this.router.createWebRtcTransport({
      listenInfos: [
        {
          protocol: "udp",
          ip: "0.0.0.0",
          announcedAddress: config.announcedIp,
        },
        {
          protocol: "tcp",
          ip: "0.0.0.0",
          announcedAddress: config.announcedIp,
        },
      ],
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
      initialAvailableOutgoingBitrate: 1_500_000,
    });

    if (direction === "send") {
      await transport.setMaxIncomingBitrate(3_000_000);
    }

    peer.transports.set(transport.id, transport);
    transport.on("dtlsstatechange", (state) => {
      if (state === "failed" || state === "closed") transport.close();
    });

    return {
      id: transport.id,
      iceParameters: transport.iceParameters as unknown as Json,
      iceCandidates: transport.iceCandidates as unknown as Json[],
      dtlsParameters: transport.dtlsParameters as unknown as Json,
      sctpParameters: transport.sctpParameters as unknown as Json,
      iceServers: this.iceServers,
    };
  }

  async produce(
    peer: Peer,
    input: {
      transportId: string;
      kind: MediaKind;
      rtpParameters: Json;
      appData: Json;
    },
  ): Promise<{ id: string }> {
    const transport = this.requireTransport(peer, input.transportId);
    const producer = await transport.produce({
      kind: input.kind,
      rtpParameters: input.rtpParameters as unknown as mediasoup.types.RtpParameters,
      appData: input.appData,
    });

    peer.producers.set(producer.id, producer);
    this.producers.set(producer.id, {
      producer,
      peerId: peer.id,
      appData: input.appData,
    });

    producer.on("transportclose", () => this.dropProducer(producer.id));
    this.broadcast(
      {
        type: "newProducer",
        producer: {
          producerId: producer.id,
          peerId: peer.id,
          kind: producer.kind as MediaKind,
          appData: input.appData,
        },
      },
      peer.id,
    );

    if (
      config.recordingEnabled &&
      (input.appData.source === "camera" || input.appData.source === "mic")
    ) {
      this.scheduleRecording(peer.id);
    }

    return { id: producer.id };
  }

  async consume(
    peer: Peer,
    input: {
      transportId: string;
      producerId: string;
      rtpCapabilities: Json;
    },
  ): Promise<ConsumerInfo> {
    const entry = this.producers.get(input.producerId);
    if (!entry) throw new Error("Producer not found");

    const transport = this.requireTransport(peer, input.transportId);
    const rtpCapabilities = input.rtpCapabilities as unknown as RtpCapabilities;

    if (!this.router.canConsume({ producerId: input.producerId, rtpCapabilities })) {
      throw new Error("Cannot consume this producer");
    }

    const consumer = await transport.consume({
      producerId: input.producerId,
      rtpCapabilities,
      paused: true,
    });

    peer.consumers.set(consumer.id, consumer);
    consumer.on("transportclose", () => peer.consumers.delete(consumer.id));
    consumer.on("producerclose", () => {
      peer.consumers.delete(consumer.id);
      consumer.close();
    });

    return {
      id: consumer.id,
      producerId: consumer.producerId,
      kind: consumer.kind as MediaKind,
      rtpParameters: consumer.rtpParameters as unknown as Json,
      appData: entry.appData,
    };
  }

  async resumeConsumer(peer: Peer, consumerId: string): Promise<void> {
    const consumer = peer.consumers.get(consumerId);
    if (!consumer) throw new Error(`Unknown consumer ${consumerId}`);
    await consumer.resume();
  }

  closeProducer(peer: Peer, producerId: string): void {
    const producer = peer.producers.get(producerId);
    if (!producer) return;
    producer.close();
    this.dropProducer(producerId);

    if (producer.kind === "video") {
      this.clearPendingRecording(peer.id);
      const recorder = this.recorders.get(peer.id);
      if (recorder) {
        this.recorders.delete(peer.id);
        void recorder.stop();
      }
    }
  }

  recordings(): Array<{ peerId: string; dir: string }> {
    return [...this.recorders.entries()].map(([peerId, recorder]) => ({
      peerId,
      dir: recorder.dir,
    }));
  }

  /**
   * The studio (or agent) sends a director command; the SFU enriches it with
   * server-side truth and relays it to the program compositor peers.
   */
  async command(peer: Peer, command: string, payload: Json): Promise<Json> {
    if (peer.role !== "publisher") {
      throw new Error("Only the studio can send commands");
    }

    const enriched: Json =
      command === "stats" ? { ...payload, rows: await this.statsRows() } : payload;

    const event: ServerEvent = {
      type: "command",
      command,
      payload: enriched,
      from: peer.id,
    };
    for (const target of this.peers.values()) {
      if (target.role === "program" && target.ws.readyState === 1) {
        target.ws.send(JSON.stringify(event));
      }
    }

    return enriched;
  }

  private async statsRows(): Promise<Array<[string, string]>> {
    const viewers = [...this.peers.values()].filter(
      (candidate) => candidate.role === "viewer",
    ).length;

    let bitrate = 0;
    let resolution: string | null = null;

    for (const entry of this.producers.values()) {
      if (entry.producer.kind !== "video") continue;
      try {
        const stats = (await entry.producer.getStats()) as any[];
        const stat = stats[0];
        if (stat?.bitrate) {
          bitrate += Number(stat.bitrate);
        } else {
          const bytes = Number(stat?.byteCount ?? 0);
          const cached = this.bitrateCache.get(entry.producer.id);
          const now = Date.now();
          if (cached && bytes >= cached.bytes) {
            const dt = (now - cached.ts) / 1000;
            if (dt > 0) bitrate += ((bytes - cached.bytes) * 8) / dt;
          }
          this.bitrateCache.set(entry.producer.id, { bytes, ts: now });
        }
        if (stat?.frameWidth) {
          resolution = `${stat.frameWidth}×${stat.frameHeight}`;
        } else if (stat?.type) {
          resolution = String(stat.type).toUpperCase();
        }
      } catch {
        // stats are best-effort
      }
    }

    const uptime = Math.round((Date.now() - this.createdAt) / 1000);
    return [
      ["viewers", String(viewers)],
      ["bitrate in", `${(bitrate / 1e6).toFixed(2)} Mbps`],
      ["resolution", resolution ?? "—"],
      ["tracks", String(this.producers.size)],
      ["uptime", `${Math.floor(uptime / 60)}m ${uptime % 60}s`],
    ];
  }

  private scheduleRecording(peerId: string): void {
    if (this.recorders.has(peerId) || this.pendingRecordings.has(peerId)) return;
    const timer = setTimeout(() => {
      this.pendingRecordings.delete(peerId);
      void this.startRecording(peerId);
    }, 800);
    this.pendingRecordings.set(peerId, timer);
  }

  private clearPendingRecording(peerId: string): void {
    const timer = this.pendingRecordings.get(peerId);
    if (timer) {
      clearTimeout(timer);
      this.pendingRecordings.delete(peerId);
    }
  }

  private async startRecording(peerId: string): Promise<void> {
    if (this.recorders.has(peerId)) return;
    const peer = this.peers.get(peerId);
    if (!peer) return;

    const video = [...peer.producers.values()].find(
      (producer) =>
        producer.kind === "video" && producer.appData.source === "camera",
    );
    if (!video) return;

    const audio = [...peer.producers.values()].find(
      (producer) => producer.kind === "audio",
    );
    const dir = join(
      config.recordingsDir,
      this.id,
      `${Date.now()}-${peerId}`,
    );

    try {
      const recorder = await Recorder.start(
        this.router,
        audio ? [video, audio] : [video],
        dir,
      );
      this.recorders.set(peerId, recorder);
      console.log(`[rec] ${this.id}/${peerId} → ${dir}`);
    } catch (error) {
      console.warn(
        `[rec] failed to start for ${this.id}/${peerId}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  private dropProducer(producerId: string): void {
    const entry = this.producers.get(producerId);
    if (!entry) return;
    this.producers.delete(producerId);
    const owner = this.peers.get(entry.peerId);
    owner?.producers.delete(producerId);
    this.broadcast({ type: "producerClosed", producerId });
  }

  private peerInfo(peer: Peer): PeerInfo {
    return { peerId: peer.id, name: peer.name, role: peer.role };
  }

  broadcast(event: ServerEvent, exceptPeerId?: string): void {
    const data = JSON.stringify(event);
    for (const peer of this.peers.values()) {
      if (peer.id === exceptPeerId) continue;
      if (peer.ws.readyState === 1) peer.ws.send(data);
    }
  }
}
