import { fileURLToPath } from "node:url";
import type { IceServer } from "@live-video/protocol";

function parseIceServers(raw: string | undefined): IceServer[] {
  if (!raw) return [{ urls: "stun:stun.l.google.com:19302" }];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as IceServer[];
  } catch {
    // fall through to comma-separated URLs
  }
  return raw
    .split(",")
    .map((url) => url.trim())
    .filter(Boolean)
    .map((url) => ({ urls: url }));
}

export const config = {
  port: Number(process.env.PORT ?? 3001),
  /** Public IP the browser should dial for media. 127.0.0.1 for local demo. */
  announcedIp: process.env.ANNOUNCED_IP ?? "127.0.0.1",
  rtcMinPort: Number(process.env.RTC_MIN_PORT ?? 40000),
  rtcMaxPort: Number(process.env.RTC_MAX_PORT ?? 40100),
  iceServers: parseIceServers(process.env.ICE_SERVERS),
  recordingEnabled: process.env.RECORD !== "0",
  recordingsDir:
    process.env.RECORDINGS_DIR ??
    fileURLToPath(new URL("../../../recordings", import.meta.url)),
};
