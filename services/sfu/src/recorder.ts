import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createSocket } from "node:dgram";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as mediasoup from "mediasoup";

type Router = mediasoup.types.Router;
type Producer = mediasoup.types.Producer;
type Consumer = mediasoup.types.Consumer;
type PlainTransport = mediasoup.types.PlainTransport;

interface Input {
  producer: Producer;
  consumer: Consumer;
  transport: PlainTransport;
  port: number;
}

let nextRecorderPort = 50_000;
const allocatedPorts = new Set<number>();

async function freeUdpPort(): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = nextRecorderPort;
    nextRecorderPort += 2;
    if (nextRecorderPort > 51_000) nextRecorderPort = 50_000;
    if (allocatedPorts.has(port)) continue;

    const socket = createSocket("udp4");
    const available = await new Promise<boolean>((resolve) => {
      socket.once("error", () => resolve(false));
      socket.bind(port, "127.0.0.1", () => {
        socket.close();
        resolve(true);
      });
    });
    if (available) {
      // ffmpeg also binds RTCP on port+1 by default.
      allocatedPorts.add(port);
      allocatedPorts.add(port + 1);
      return port;
    }
  }
  throw new Error("No free UDP port for the recorder");
}

function sdpFor(inputs: Input[]): string {
  const lines = [
    "v=0",
    "o=- 0 0 IN IP4 127.0.0.1",
    "s=live-video",
    "c=IN IP4 127.0.0.1",
    "t=0 0",
  ];

  for (const input of inputs) {
    const codec = input.consumer.rtpParameters.codecs[0];
    if (!codec) continue;
    const kind = input.producer.kind;
    const subtype = codec.mimeType.split("/")[1] ?? "VP8";
    const channels = codec.channels ? `/${codec.channels}` : "";
    lines.push(`m=${kind} ${input.port} RTP/AVP ${codec.payloadType}`);
    lines.push(`a=rtcp:${input.port + 1}`);
    lines.push(
      `a=rtpmap:${codec.payloadType} ${subtype}/${codec.clockRate}${channels}`,
    );
    const params = Object.entries(codec.parameters ?? {});
    if (params.length > 0) {
      lines.push(
        `a=fmtp:${codec.payloadType} ${params
          .map(([key, value]) => `${key}=${value}`)
          .join(";")}`,
      );
    }
    lines.push("a=recvonly");
  }

  return lines.join("\r\n") + "\r\n";
}

/**
 * Taps a set of producers through one PlainTransport per track and writes
 * rolling 2s WebM segments with ffmpeg. `-c copy`: no transcode on the hot path.
 *
 * This is the clip substrate: a clip is a concat of the last N segments.
 */
export class Recorder {
  private constructor(
    private readonly inputs: Input[],
    private readonly ffmpeg: ChildProcess,
    private readonly keyframeTimer: NodeJS.Timeout,
    readonly dir: string,
  ) {}

  static async start(
    router: Router,
    producers: Producer[],
    dir: string,
  ): Promise<Recorder> {
    const inputs: Input[] = [];

    for (const producer of producers) {
      const port = await freeUdpPort();
      const transport = await router.createPlainTransport({
        listenInfo: { protocol: "udp", ip: "127.0.0.1" },
        rtcpMux: false,
        comedia: false,
      });
      const consumer = await transport.consume({
        producerId: producer.id,
        rtpCapabilities: router.rtpCapabilities,
      });
      inputs.push({ producer, consumer, transport, port });
    }

    await mkdir(dir, { recursive: true });

    const sdpFiles: string[] = [];
    for (const [index, input] of inputs.entries()) {
      const file = join(dir, `feed-${index}.sdp`);
      await writeFile(file, sdpFor([input]), "utf8");
      sdpFiles.push(file);
    }

    // One SDP (and therefore one jitter buffer) per track. Mixing audio and
    // video m-lines in a single SDP makes ffmpeg interleave two sequence
    // spaces into one stream and stall on phantom packet loss.
    const inputArgs = sdpFiles.flatMap((file) => [
      "-protocol_whitelist",
      "file,udp,rtp",
      "-thread_queue_size",
      "2048",
      "-max_delay",
      "0",
      "-i",
      file,
    ]);

    const mapArgs =
      inputs.length > 1
        ? ["-map", "0:v:0", "-map", "1:a:0?"]
        : ["-map", "0:v:0"];

    const ffmpeg = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "warning",
        "-nostdin",
        ...inputArgs,
        ...mapArgs,
        "-c",
        "copy",
        "-f",
        "segment",
        "-segment_time",
        "2",
        "-reset_timestamps",
        "1",
        "-segment_format",
        "webm",
        join(dir, "seg-%05d.webm"),
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );

    ffmpeg.on("close", (code, signal) => {
      console.log(`[rec] ffmpeg exited code=${code} signal=${signal}`);
    });

    ffmpeg.stderr?.setEncoding("utf8");
    ffmpeg.stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (line.trim()) console.log(`[rec] ${line.trim()}`);
      }
    });

    // Give ffmpeg a beat to bind its UDP sockets before RTP starts flowing.
    await new Promise((resolve) => setTimeout(resolve, 400));

    for (const input of inputs) {
      await input.transport.connect({
        ip: "127.0.0.1",
        port: input.port,
        rtcpPort: input.port + 1,
      });
      await input.consumer.resume();
    }

    // The segment muxer can only cut on a keyframe. Ask the encoder for one
    // every 2s so clips start clean and segments stay short.
    const video = inputs.find((input) => input.producer.kind === "video");
    const keyframeTimer = setInterval(() => {
      if (video && !video.consumer.closed) {
        void video.consumer.requestKeyFrame();
      }
    }, 2_000);

    return new Recorder(inputs, ffmpeg, keyframeTimer, dir);
  }

  async stop(): Promise<void> {
    clearInterval(this.keyframeTimer);
    for (const input of this.inputs) {
      try {
        input.consumer.close();
      } catch {
        // already closed
      }
      try {
        input.transport.close();
      } catch {
        // already closed
      }
    }

    if (this.ffmpeg.exitCode == null) {
      this.ffmpeg.kill("SIGINT");
      await Promise.race([
        once(this.ffmpeg, "exit"),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
      if (this.ffmpeg.exitCode == null) this.ffmpeg.kill("SIGKILL");
    }
  }
}
