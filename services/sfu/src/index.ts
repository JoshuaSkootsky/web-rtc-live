import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import * as mediasoup from "mediasoup";
import type {
  ClientMessage,
  Json,
  JoinedData,
  ServerEvent,
} from "@live-video/protocol";
import { config } from "./config.ts";
import { createClip } from "./clips.ts";
import { ProgramWorkerManager } from "./program-worker.ts";
import { mediaCodecs, Room, type Peer } from "./room.ts";

const rooms = new Map<string, Room>();
const programEnabled = process.env.PROGRAM !== "0";
const programUrl =
  process.env.PROGRAM_URL ?? `http://localhost:${config.port}`;
const programWorkers = new ProgramWorkerManager();

const worker = await mediasoup.createWorker({
  logLevel: "warn",
  rtcMinPort: config.rtcMinPort,
  rtcMaxPort: config.rtcMaxPort,
});

worker.on("died", (error) => {
  console.error("[sfu] mediasoup worker died:", error);
  process.exit(1);
});

const webDist = fileURLToPath(new URL("../../../apps/web/dist", import.meta.url));
const clipsDir = join(config.recordingsDir, "clips");

async function getRoom(roomId: string): Promise<Room> {
  const existing = rooms.get(roomId);
  if (existing) return existing;
  const router = await worker.createRouter({ mediaCodecs });
  const room = new Room(roomId, router, config.iceServers);
  rooms.set(roomId, room);
  console.log(`[sfu] room ${roomId} created`);
  return room;
}

function send(ws: WebSocket, event: ServerEvent): void {
  if (ws.readyState === 1) ws.send(JSON.stringify(event));
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webm": "video/webm",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

async function serveFile(
  relative: string,
  res: http.ServerResponse,
  baseDir: string,
): Promise<boolean> {
  let filePath = join(baseDir, normalize(relative));
  if (!filePath.startsWith(baseDir)) return false;

  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = join(filePath, "index.html");
  } catch {
    return false;
  }

  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
      "cache-control": filePath.endsWith("index.html")
        ? "no-cache"
        : "public, max-age=31536000, immutable",
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

async function serveApp(
  pathname: string,
  res: http.ServerResponse,
): Promise<boolean> {
  try {
    await stat(webDist);
  } catch {
    return false;
  }
  const served = await serveFile(
    pathname === "/" ? "index.html" : pathname,
    res,
    webDist,
  );
  // SPA fallback: unknown paths render the app shell.
  return served || serveFile("index.html", res, webDist);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (url.pathname === "/healthz") {
    json(res, 200, {
      ok: true,
      uptime: Math.round(process.uptime()),
      rooms: rooms.size,
      peers: [...rooms.values()].reduce((n, room) => n + room.peers.size, 0),
      producers: [...rooms.values()].reduce(
        (n, room) => n + room.producers.size,
        0,
      ),
    });
    return;
  }

  if (url.pathname === "/api/config") {
    json(res, 200, {
      iceServers: config.iceServers,
      announcedIp: config.announcedIp,
      rtcPorts: [config.rtcMinPort, config.rtcMaxPort],
    });
    return;
  }

  if (url.pathname === "/api/rooms") {
    json(
      res,
      200,
      [...rooms.values()].map((room) => ({
        id: room.id,
        peers: [...room.peers.values()].map((p) => ({
          id: p.id,
          role: p.role,
          name: p.name,
        })),
        producers: room.producerInfos(),
        recordings: room.recordings(),
      })),
    );
    return;
  }

  if (url.pathname === "/api/recordings") {
    json(
      res,
      200,
      [...rooms.values()].flatMap((room) =>
        room.recordings().map((recording) => ({ room: room.id, ...recording })),
      ),
    );
    return;
  }

  if (url.pathname === "/api/clip" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    try {
      const input = JSON.parse(body || "{}") as {
        roomId?: string;
        seconds?: number;
      };
      const seconds = Math.min(120, Math.max(2, Number(input.seconds ?? 30)));
      const clip = await createClip(
        sanitizeRoomId(input.roomId ?? "demo"),
        seconds,
        config.recordingsDir,
        clipsDir,
      );
      json(res, 200, clip);
      console.log(`[clip] ${clip.url} (${clip.seconds}s, ${clip.segments} segments)`);
    } catch (error) {
      json(res, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (url.pathname.startsWith("/clips/")) {
    if (await serveFile(url.pathname.slice("/clips/".length), res, clipsDir)) {
      return;
    }
    json(res, 404, { error: "clip not found" });
    return;
  }

  if (await serveApp(url.pathname, res)) return;
  json(res, 404, { error: "not found" });
});

const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (ws) => {
  let peer: Peer | null = null;
  let room: Room | null = null;
  let alive = true;

  ws.on("pong", () => {
    alive = true;
  });

  ws.on("message", async (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      send(ws, { type: "error", message: "invalid json" });
      return;
    }

    try {
      if (msg.type === "join") {
        if (peer) throw new Error("already joined");
        if (!msg.id) throw new Error("join requires a request id");
        const roomId = sanitizeRoomId(msg.roomId);
        room = await getRoom(roomId);
        peer = room.addPeer(ws, msg.role, msg.name?.slice(0, 48) || "guest");

        const joined: JoinedData = {
          peerId: peer.id,
          roomId: room.id,
          routerRtpCapabilities: room.router
            .rtpCapabilities as unknown as Json,
          peers: room.peerInfos(peer.id),
          producers: room.producerInfos(),
          iceServers: config.iceServers,
        };
        send(ws, { type: "ack", id: msg.id, data: joined });
        console.log(
          `[sfu] ${peer.id} (${peer.role}) joined ${room.id} — ${room.peers.size} peer(s)`,
        );
        if (programEnabled && msg.role === "publisher") {
          void programWorkers.ensure(room.id, programUrl);
        }
        return;
      }

      if (!peer || !room) throw new Error("join a room first");

      let data: unknown = {};
      switch (msg.type) {
        case "createTransport":
          data = await room.createTransport(peer, msg.direction);
          break;
        case "connectTransport": {
          const transport = room.requireTransport(peer, msg.transportId);
          await transport.connect({
            dtlsParameters:
              msg.dtlsParameters as unknown as mediasoup.types.DtlsParameters,
          });
          break;
        }
        case "produce":
          data = await room.produce(peer, msg);
          break;
        case "consume":
          data = await room.consume(peer, msg);
          break;
        case "resumeConsumer":
          await room.resumeConsumer(peer, msg.consumerId);
          break;
        case "closeProducer":
          room.closeProducer(peer, msg.producerId);
          break;
        case "command":
          data = await room.command(peer, msg.command, msg.payload);
          break;
        case "ping":
          data = { t: msg.t };
          break;
      }

      if (msg.id) send(ws, { type: "ack", id: msg.id, data });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (msg.id) send(ws, { type: "error", id: msg.id, message });
      console.warn(`[sfu] request ${msg.type} failed: ${message}`);
    }
  });

  ws.on("close", () => {
    if (room && peer) {
      const wasPublisher = peer.role === "publisher";
      room.removePeer(peer.id);
      console.log(
        `[sfu] ${peer.id} left ${room.id} — ${room.peers.size} peer(s)`,
      );
      // The program worker holds a peer open, so a room is done when it has
      // no publishers left (or no peers at all).
      const hasPublisher = [...room.peers.values()].some(
        (candidate) => candidate.role === "publisher",
      );
      if (room.peers.size === 0 || (wasPublisher && !hasPublisher)) {
        rooms.delete(room.id);
        void programWorkers.close(room.id);
      }
    }
    peer = null;
    room = null;
  });

  ws.on("error", (error) => {
    console.warn("[sfu] ws error:", error.message);
  });

  // Liveness: drop sockets that stop answering pings.
  const heartbeat = setInterval(() => {
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    ws.ping();
  }, 30_000);

  ws.on("close", () => clearInterval(heartbeat));
});

function sanitizeRoomId(input: string): string {
  const roomId = input.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-");
  if (!roomId) throw new Error("room id required");
  return roomId.slice(0, 48);
}

server.listen(config.port, () => {
  console.log(
    `[sfu] listening on :${config.port} — announced ${config.announcedIp}, ` +
      `udp ${config.rtcMinPort}-${config.rtcMaxPort}, ` +
      `ice ${config.iceServers.map((s) => s.urls).join(", ")}`,
  );
});

function shutdown(signal: string): void {
  console.log(`[sfu] ${signal} — shutting down`);
  wss.close();
  server.close();
  void programWorkers.closeAll();
  worker.close();
  setTimeout(() => process.exit(0), 50);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
