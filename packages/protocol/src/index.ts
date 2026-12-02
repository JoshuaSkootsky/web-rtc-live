/**
 * Wire protocol between the browser clients and the SFU.
 *
 * Requests are JSON objects with an `id`; the server replies with either
 * `{ id, type: "ack", data }` or `{ id, type: "error", message }`.
 * Everything without an `id` is a server-pushed event.
 *
 * RTP/DTLS payloads are intentionally typed loosely here. They are opaque
 * blobs produced by mediasoup on one side and consumed by mediasoup-client
 * on the other; the app never inspects them.
 */

export type Role = "publisher" | "viewer" | "program";
export type MediaKind = "audio" | "video";

export type Json = Record<string, unknown>;

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface PeerInfo {
  peerId: string;
  name: string;
  role: Role;
}

export interface ProducerInfo {
  producerId: string;
  peerId: string;
  kind: MediaKind;
  appData: Json;
}

export interface TransportParams {
  id: string;
  iceParameters: Json;
  iceCandidates: Json[];
  dtlsParameters: Json;
  sctpParameters?: Json;
  iceServers: IceServer[];
}

export interface ConsumerInfo {
  id: string;
  producerId: string;
  kind: MediaKind;
  rtpParameters: Json;
  appData: Json;
}

export interface JoinedData {
  peerId: string;
  roomId: string;
  routerRtpCapabilities: Json;
  peers: PeerInfo[];
  producers: ProducerInfo[];
  iceServers: IceServer[];
}

export type ClientMessage =
  | { id?: string; type: "join"; roomId: string; role: Role; name?: string }
  | { id?: string; type: "createTransport"; direction: "send" | "recv" }
  | {
      id?: string;
      type: "connectTransport";
      transportId: string;
      dtlsParameters: Json;
    }
  | {
      id?: string;
      type: "produce";
      transportId: string;
      kind: MediaKind;
      rtpParameters: Json;
      appData: Json;
    }
  | {
      id?: string;
      type: "consume";
      transportId: string;
      producerId: string;
      rtpCapabilities: Json;
    }
  | { id?: string; type: "resumeConsumer"; consumerId: string }
  | { id?: string; type: "closeProducer"; producerId: string }
  | {
      id?: string;
      type: "command";
      command: string;
      payload: Json;
    }
  | { id?: string; type: "ping"; t: number };

export type ServerEvent =
  | {
      type: "joined";
      peerId: string;
      roomId: string;
      routerRtpCapabilities: Json;
      peers: PeerInfo[];
      producers: ProducerInfo[];
      iceServers: IceServer[];
    }
  | { type: "peerJoined"; peer: PeerInfo }
  | { type: "peerLeft"; peerId: string }
  | { type: "newProducer"; producer: ProducerInfo }
  | { type: "producerClosed"; producerId: string }
  | {
      type: "command";
      command: string;
      payload: Json;
      from: string;
    }
  | { type: "ack"; id: string; data: unknown }
  | { type: "error"; id?: string; message: string };

/** Omit that distributes over unions, unlike built-in Omit. */
export type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
