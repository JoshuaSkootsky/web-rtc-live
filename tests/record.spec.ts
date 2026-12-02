import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { expect, test } from "@playwright/test";

/**
 * Recording spike: publish, let the SFU tap the RTP, and prove ffmpeg wrote
 * playable WebM segments without a transcode.
 */
test("records rolling segments", async ({ page, request }) => {
  const room = `rec-${Date.now()}`;

  await page.goto(`/studio?room=${room}`);
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.locator(".live-badge")).toBeVisible({ timeout: 30_000 });

  let dir: string | undefined;
  await expect
    .poll(
      async () => {
        const response = await request.get("http://localhost:3001/api/recordings");
        const recordings = (await response.json()) as Array<{
          room: string;
          dir: string;
        }>;
        dir = recordings.find((recording) => recording.room === room)?.dir;
        return dir ?? null;
      },
      { timeout: 20_000 },
    )
    .not.toBeNull();

  await page.waitForTimeout(8_000);

  await page.getByRole("button", { name: "Clip 30s" }).click();
  const clipLink = page.locator(".log-link", { hasText: "clip ready" });
  await expect(clipLink).toBeVisible({ timeout: 20_000 });

  const href = await clipLink.getAttribute("href");
  expect(href).toBeTruthy();
  const clipFetch = await request.get(`http://localhost:3001${href}`);
  expect(clipFetch.ok()).toBeTruthy();
  expect((await clipFetch.body()).length).toBeGreaterThan(10_000);

  await page.getByRole("button", { name: "Stop broadcast" }).click();

  await expect
    .poll(
      () =>
        dir
          ? readdirSync(dir)
              .filter((file) => file.endsWith(".webm"))
              .reduce((total, file) => total + statSync(`${dir}/${file}`).size, 0)
          : 0,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(10_000);

  const segments = readdirSync(dir!)
    .filter((file) => file.endsWith(".webm"))
    .sort();
  const probe = execFileSync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=codec_name,width,height",
    "-of",
    "json",
    `${dir}/${segments[0]}`,
  ]).toString();

  const parsed = JSON.parse(probe) as {
    streams: Array<{ codec_name: string; width: number; height: number }>;
  };
  expect(parsed.streams[0]?.codec_name).toBe("vp8");
  expect(parsed.streams[0]?.width).toBeGreaterThan(0);

  console.log(
    `recorded ${segments.length} segments in ${dir} (${parsed.streams[0]?.codec_name} ${parsed.streams[0]?.width}x${parsed.streams[0]?.height})`,
  );
});
