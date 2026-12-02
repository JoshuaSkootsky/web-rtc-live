#!/usr/bin/env node
/**
 * Regenerates docs/demo.gif — the hero of the README.
 *
 * Requires the dev servers running (npm run dev). Drives real Chromium peers
 * with a fake camera — if /tmp/opencode/creator.y4m exists it is used as the
 * "camera" so the footage looks like a real stream instead of a test pattern.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const BASE = "http://localhost:5180";
const ROOM = "showcase";
const FAKE_VIDEO = "/tmp/opencode/creator.y4m";
const OUT_DIR = "/tmp/opencode/capture";

mkdirSync(OUT_DIR, { recursive: true });

const args = [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
];
if (existsSync(FAKE_VIDEO)) {
  args.push(`--use-file-for-fake-video-capture=${FAKE_VIDEO}`);
  console.log(`[capture] fake camera → ${FAKE_VIDEO}`);
}

const browser = await chromium.launch({ args });
const studioContext = await browser.newContext();
const studio = await studioContext.newPage();

await studio.goto(`${BASE}/studio?room=${ROOM}`);
await studio.getByRole("button", { name: "Go live" }).click();
await studio.locator(".live-badge").waitFor({ timeout: 30_000 });
console.log("[capture] studio is live");

const viewerContext = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: OUT_DIR, size: { width: 1280, height: 720 } },
});
const viewer = await viewerContext.newPage();
await viewer.goto(`${BASE}/?room=${ROOM}`);

await viewer
  .locator("video")
  .evaluate((el) => el.videoWidth > 0 && el.readyState >= 2)
  .catch(() => false);
await viewer
  .waitForFunction(() => {
    const el = document.querySelector("video");
    return el && el.videoWidth > 0;
  }, { timeout: 30_000 });
console.log("[capture] viewer has the program feed");

const beat = async (name, action, hold = 1600) => {
  await action();
  await studio.waitForTimeout(hold);
  console.log(`[capture] ${name}`);
};

const viewerVideo = viewer.video();

await beat("stats card", () =>
  studio.getByRole("button", { name: "Stats" }).click(),
);
await beat("lower third", () =>
  studio.getByRole("button", { name: "Lower third" }).click(),
);
await beat(
  "caption",
  () =>
    studio
      .getByPlaceholder(/say something/)
      .fill("this broadcast runs itself"),
);
await beat("caption send", () =>
  studio.getByRole("button", { name: "Send" }).click(),
);
await beat("break", () => studio.getByRole("button", { name: "BRB 10s" }).click(), 2400);
await beat("clear", () => studio.getByRole("button", { name: "Clear" }).click(), 800);

await viewerContext.close();
await studioContext.close();
await browser.close();

const videoPath = await viewerVideo.path();
console.log(`[capture] recorded → ${videoPath}`);

spawnSync(
  "ffmpeg",
  [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    videoPath,
    "-vf",
    "fps=12,scale=760:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse",
    "docs/demo.gif",
  ],
  { stdio: "inherit" },
);
console.log("[capture] wrote docs/demo.gif");
