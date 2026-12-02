import { expect, test } from "@playwright/test";

/**
 * D1 gate: one browser publishes, another watches, and the stats are real.
 * Fake media devices keep this deterministic in CI.
 */
test("publisher → SFU → viewer", async ({ page, browser }) => {
  const room = `e2e-${Date.now()}`;

  await page.goto(`/studio?room=${room}`);
  await page.getByRole("button", { name: "Go live" }).click();

  await expect(page.locator(".live-badge")).toBeVisible({
    timeout: 30_000,
  });

  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  await viewer.goto(`/?room=${room}`);

  const video = viewer.locator("video");
  await expect(video).toBeVisible();
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.videoWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);

  await expect(viewer.locator(".live-badge")).toBeVisible();
  await expect
    .poll(
      () =>
        viewer
          .locator(".hud-value")
          .first()
          .evaluate((el) => el.textContent ?? ""),
      { timeout: 20_000 },
    )
    .not.toContain("—");
  await expect
    .poll(
      () =>
        viewer
          .locator(".hud-cell", { hasText: "res" })
          .locator(".hud-value")
          .evaluate((el) => el.textContent ?? ""),
      { timeout: 20_000 },
    )
    .toContain("×");

  await page.screenshot({ path: "test-results/studio.png" });
  await viewer.screenshot({ path: "test-results/viewer.png" });

  await viewerContext.close();
});
