import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { IceServer } from "@live-video/protocol";

/**
 * Minimal .env loader — TURN credentials shouldn't live in shell history.
 * Real environment variables win over this file.
 */
function loadDotEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv(fileURLToPath(new URL("../../../.env", import.meta.url)));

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
