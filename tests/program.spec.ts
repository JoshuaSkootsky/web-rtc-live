import { expect, test } from "@playwright/test";

/**
 * D2 gate: a program compositor peer subscribes to the camera, publishes a
 * composited program feed, and director commands appear in it.
 */
test("program compositor publishes and takes commands", async ({
  page,
  request,
  browser,
}) => {
  const room = `prog-${Date.now()}`;

  await page.goto(`/studio?room=${room}`);
  await page.getByRole("button", { name: "Go live" }).click();
  await expect(page.locator(".live-badge")).toBeVisible({ timeout: 30_000 });

  const programContext = await browser.newContext();
  const program = await programContext.newPage();
  await program.goto(`/program?room=${room}`);

  // The program page publishes a producer with source=program.
  await expect
    .poll(
      async () => {
        const response = await request.get("http://localhost:3001/api/rooms");
        const rooms = (await response.json()) as Array<{
          id: string;
          producers: Array<{ appData: { source?: string } }>;
        }>;
        return (
          rooms
            .find((r) => r.id === room)
            ?.producers.some((p) => p.appData?.source === "program") ?? false
        );
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  // A viewer gets the program feed (not the raw camera).
  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  await viewer.goto(`/?room=${room}`);
  await expect
    .poll(
      () =>
        viewer
          .locator("video")
          .evaluate((el: HTMLVideoElement) => el.videoWidth),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);

  // Director command → program feed.
  await page.getByRole("button", { name: "Lower third" }).click();
  await expect(
    program.locator(".program-cmd", { hasText: "lower_third" }),
  ).toBeVisible({ timeout: 10_000 });

  await program.waitForTimeout(600);
  await program.screenshot({ path: "test-results/program.png" });

  await page.getByRole("button", { name: "Stats" }).click();
  await expect(
    program.locator(".program-cmd", { hasText: "stats" }),
  ).toBeVisible({ timeout: 10_000 });
  await program.waitForTimeout(600);
  await program.screenshot({ path: "test-results/program-stats.png" });

  await page.screenshot({ path: "test-results/studio-director.png" });

  await viewerContext.close();
  await programContext.close();
});
