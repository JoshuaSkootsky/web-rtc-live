#!/usr/bin/env node
/**
 * One command to run the whole demo.
 *
 *   npm run demo              → build + serve on :3001, print URLs
 *   npm run demo -- --open    → also open the studio in your browser
 *   npm run demo -- --tunnel  → plus a public trycloudflare.com URL
 *
 * Checks prerequisites as it goes: installs deps, verifies ffmpeg, makes sure
 * a browser exists for the headless compositor, then serves the built app
 * from the SFU so there is exactly one port and one process to care about.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const hit = args.find((arg) => arg.startsWith(`${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : fallback;
};

const PORT = Number(value("--port", process.env.PORT ?? 3001));
const ROOM = value("--room", "demo");
const TUNNEL = flag("--tunnel");
const OPEN = flag("--open");
const RECORD = flag("--no-record") ? "0" : "1";

const log = (line) => console.log(`\u001b[36m[demo]\u001b[0m ${line}`);
const die = (line) => {
  console.error(`\u001b[31m[demo]\u001b[0m ${line}`);
  process.exit(1);
};

function run(command, ...rest) {
  const result = spawnSync(command, rest, { stdio: "inherit" });
  if (result.status !== 0) return false;
  return true;
}

function lanIp() {
  if (platform() === "darwin") {
    const out = spawnSync("ipconfig", ["getifaddr", "en0"]).stdout?.toString();
    return out?.trim() || "127.0.0.1";
  }
  const out = spawnSync("hostname", ["-I"]).stdout?.toString();
  return out?.trim().split(/\s+/)[0] || "127.0.0.1";
}

async function waitHealthy(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://localhost:${port}/healthz`);
      if (response.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

// --- preflight -----------------------------------------------------------

if (!existsSync("node_modules")) {
  log("installing dependencies (first run)…");
  run("npm", "install") || die("npm install failed");
}

spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }) ||
  die(
    "ffmpeg is required for recording/clips — `sudo apt install ffmpeg` or `brew install ffmpeg`",
  );

log("checking browser for the compositor…");
if (!run("npx", "playwright", "install", "chromium")) {
  console.warn(
    "[demo] could not verify chromium — the compositor may not start; viewers will get the raw camera",
  );
}

log("building web app…");
run("npm", "run", "build") || die("build failed (typecheck or vite)");

// --- serve ---------------------------------------------------------------

// Bail early if something is already serving :PORT — otherwise the health
// check below would silently pass against the wrong process.
try {
  const existing = await fetch(`http://localhost:${PORT}/healthz`);
  if (existing.ok) {
    die(
      `something is already healthy on :${PORT} (probably \`npm run dev\`). Stop it first or pass --port=3002`,
    );
  }
} catch {
  // port free, good
}

const announcedIp = lanIp();
const env = {
  ...process.env,
  PORT: String(PORT),
  ANNOUNCED_IP: announcedIp,
  RECORD,
};

log(`starting SFU on :${PORT} (media announced as ${announcedIp})…`);
const sfu = spawn("npx", ["tsx", "services/sfu/src/index.ts"], {
  env,
  stdio: "inherit",
});

const children = [sfu];
const cleanup = () => {
  for (const child of children) {
    try {
      child.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
};
process.on("SIGINT", () => {
  cleanup();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(0);
});

if (!(await waitHealthy(PORT))) {
  cleanup();
  die(
    `SFU did not become healthy on :${PORT} — is something already running there? (stop \`npm run dev\` or pass --port=…)`,
  );
}

const local = `http://localhost:${PORT}`;
const lan = `http://${announcedIp}:${PORT}`;

console.log("");
log("ready.");
console.log(`
  \u001b[1mstudio\u001b[0m  → ${local}/studio?room=${ROOM}
  \u001b[1mwatch\u001b[0m   → ${local}/?room=${ROOM}
  \u001b[1mprogram\u001b[0m → ${local}/program?room=${ROOM}   (the compositor, visible)

  same network → ${lan}/?room=${ROOM}
`);

// --- optional: tunnel -----------------------------------------------------

if (TUNNEL) {
  const cloudflared = join("scripts", "bin", "cloudflared");
  if (!existsSync(cloudflared)) {
    log("downloading cloudflared…");
    run(
      "curl",
      "-sL",
      "-o",
      cloudflared,
      "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64",
    ) || die("could not download cloudflared");
    spawnSync("chmod", ["+x", cloudflared]);
  }

  log("opening tunnel…");
  const tunnel = spawn(cloudflared, ["tunnel", "--url", `http://localhost:${PORT}`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(tunnel);

  let announced = false;
  const scan = (chunk) => {
    const match = String(chunk).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (match && !announced) {
      announced = true;
      console.log(`
  \u001b[1mpublic\u001b[0m   → ${match[0]}/?room=${ROOM}        (viewer)
             ${match[0]}/studio?room=${ROOM}   (you)

  note: the tunnel carries https + signaling. WebRTC media dials the SFU
  directly over udp — internet viewers also need a TURN server (see README).
`);
    }
  };
  tunnel.stdout.on("data", scan);
  tunnel.stderr.on("data", scan);
}

if (OPEN) {
  const opener = platform() === "darwin" ? "open" : "xdg-open";
  spawn(opener, [`${local}/studio?room=${ROOM}`], { stdio: "ignore" });
}

log("ctrl-c to stop");
await new Promise(() => {});
