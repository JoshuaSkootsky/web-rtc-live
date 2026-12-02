import type { Browser, BrowserContext, Page } from "playwright-core";
import { chromium } from "playwright-core";

interface Worker {
  browser: Browser;
  context: BrowserContext;
  page: Page;
}

/**
 * Spawns a headless Chromium per room that runs the /program page — a full
 * WebRTC peer that subscribes to the camera, composites the broadcast layer,
 * and publishes the program feed. Same code a human would run in a tab.
 */
export class ProgramWorkerManager {
  private readonly workers = new Map<string, Promise<Worker>>();

  async ensure(roomId: string, baseUrl: string): Promise<void> {
    if (this.workers.has(roomId)) return;

    const worker = (async () => {
      const browser = await chromium.launch({
        headless: true,
        args: [
          "--autoplay-policy=no-user-gesture-required",
          "--disable-dev-shm-usage",
        ],
      });
      const context = await browser.newContext();
      const page = await context.newPage();

      page.on("pageerror", (error) => {
        console.warn(`[program:${roomId}] page error: ${error.message}`);
      });
      page.on("console", (message) => {
        if (message.type() === "error") {
          console.warn(`[program:${roomId}] console: ${message.text()}`);
        }
      });

      await page.goto(`${baseUrl}/program?room=${roomId}`, {
        waitUntil: "domcontentloaded",
      });
      console.log(`[program] worker for ${roomId} → ${baseUrl}/program`);
      return { browser, context, page };
    })();

    this.workers.set(roomId, worker);
    try {
      await worker;
    } catch (error) {
      this.workers.delete(roomId);
      console.warn(
        `[program] failed to spawn worker for ${roomId}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  async close(roomId: string): Promise<void> {
    const worker = this.workers.get(roomId);
    if (!worker) return;
    this.workers.delete(roomId);
    try {
      const started = await worker;
      await started.browser.close();
      console.log(`[program] worker for ${roomId} closed`);
    } catch {
      // never started
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.workers.keys()].map((roomId) => this.close(roomId)));
  }
}
