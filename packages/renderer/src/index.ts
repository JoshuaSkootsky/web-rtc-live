/**
 * Program renderer — the broadcast layer.
 *
 * Takes a source <video> and a mutable scene state, and draws the program
 * feed onto a canvas: camera fill plus overlays (lower thirds, stats cards,
 * captions, countdowns). The same module runs in the studio tab for preview
 * and in a headless worker for the published program feed.
 *
 * The scene state is server-owned in spirit: commands arrive over the
 * signaling socket, and every viewer sees the same output.
 */

export interface Overlay {
  shownAt: number;
  until: number | null;
}

export interface LowerThird extends Overlay {
  name: string;
  title: string;
}

export interface StatsCard extends Overlay {
  title: string;
  rows: Array<[string, string]>;
}

export interface Caption extends Overlay {
  text: string;
}

export interface Countdown extends Overlay {
  endsAt: number;
}

export interface ProgramState {
  lowerThird: LowerThird | null;
  stats: StatsCard | null;
  caption: Caption | null;
  countdown: Countdown | null;
}

export const PROGRAM_WIDTH = 1280;
export const PROGRAM_HEIGHT = 720;

const COLORS = {
  panel: "rgba(8, 9, 11, 0.78)",
  panelSolid: "#0e1116",
  line: "rgba(255, 255, 255, 0.1)",
  text: "#eceae5",
  muted: "#9aa0aa",
  accent: "#c9ff4a",
};

const FONT =
  'ui-sans-serif, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const MONO =
  'ui-monospace, "SFMono-Regular", "Cascadia Mono", Menlo, Consolas, monospace';

const IN_MS = 260;
const OUT_MS = 220;

function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** 1 while fully shown, animating in from 0, or animating out toward 0. */
function overlayProgress(overlay: Overlay, now: number): number {
  if (now < overlay.shownAt) return 0;
  const remains = overlay.until == null || overlay.until > now;
  const since = now - overlay.shownAt;
  if (remains) return easeOut(Math.min(1, since / IN_MS));
  const remaining = overlay.until! - now;
  return Math.max(0, remaining / OUT_MS);
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class ProgramRenderer {
  private state: ProgramState = {
    lowerThird: null,
    stats: null,
    caption: null,
    countdown: null,
  };

  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  getState(): ProgramState {
    return this.state;
  }

  /** Handles a `command` event from the signaling layer. */
  applyCommand(command: string, payload: Record<string, any>, now: number): void {
    const seconds = Number(payload?.seconds ?? 8);

    switch (command) {
      case "lower_third":
        this.state.lowerThird = {
          name: String(payload.name ?? "Creator"),
          title: String(payload.title ?? ""),
          shownAt: now,
          until: seconds > 0 ? now + seconds * 1000 : null,
        };
        break;
      case "stats":
        this.state.stats = {
          title: String(payload.title ?? "STREAM STATS"),
          rows: Array.isArray(payload.rows) ? payload.rows : [],
          shownAt: now,
          until: seconds > 0 ? now + seconds * 1000 : null,
        };
        break;
      case "caption":
        this.state.caption = {
          text: String(payload.text ?? ""),
          shownAt: now,
          until: now + seconds * 1000,
        };
        break;
      case "countdown":
        this.state.countdown = {
          shownAt: now,
          endsAt: now + Math.max(1, seconds) * 1000,
          until: now + Math.max(1, seconds) * 1000 + OUT_MS,
        };
        break;
      case "clear":
        this.state = {
          lowerThird: null,
          stats: null,
          caption: null,
          countdown: null,
        };
        break;
    }
  }

  draw(video: HTMLVideoElement | null, now: number): void {
    const { ctx } = this;

    ctx.save();
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, PROGRAM_WIDTH, PROGRAM_HEIGHT);

    if (video && video.videoWidth > 0) {
      // Cover-fit the source into the program frame.
      const scale = Math.max(
        PROGRAM_WIDTH / video.videoWidth,
        PROGRAM_HEIGHT / video.videoHeight,
      );
      const width = video.videoWidth * scale;
      const height = video.videoHeight * scale;
      ctx.drawImage(
        video,
        (PROGRAM_WIDTH - width) / 2,
        (PROGRAM_HEIGHT - height) / 2,
        width,
        height,
      );
    } else {
      ctx.fillStyle = "#0b0e12";
      ctx.fillRect(0, 0, PROGRAM_WIDTH, PROGRAM_HEIGHT);
      ctx.fillStyle = COLORS.muted;
      ctx.font = `500 22px ${FONT}`;
      ctx.textAlign = "center";
      ctx.fillText(
        "waiting for signal…",
        PROGRAM_WIDTH / 2,
        PROGRAM_HEIGHT / 2,
      );
      ctx.textAlign = "left";
    }

    this.drawLowerThird(now);
    this.drawStats(now);
    this.drawCaption(now);
    this.drawCountdown(now);
    ctx.restore();
  }

  private drawLowerThird(now: number): void {
    const item = this.state.lowerThird;
    if (!item) return;
    const progress = overlayProgress(item, now);
    if (progress <= 0) {
      this.state.lowerThird = null;
      return;
    }

    const { ctx } = this;
    const padding = 22;
    ctx.font = `600 30px ${FONT}`;
    const nameWidth = ctx.measureText(item.name).width;
    ctx.font = `400 17px ${FONT}`;
    const titleWidth = item.title ? ctx.measureText(item.title).width : 0;

    const boxWidth = Math.max(nameWidth, titleWidth) + padding * 2 + 6;
    const boxHeight = item.title ? 78 : 56;
    const slide = (1 - progress) * 40;
    const x = 48;
    const y = PROGRAM_HEIGHT - 56 - boxHeight + slide;

    ctx.globalAlpha = progress;
    roundRect(ctx, x, y, boxWidth, boxHeight, 10);
    ctx.fillStyle = COLORS.panel;
    ctx.fill();
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = COLORS.accent;
    ctx.fillRect(x, y + 14, 4, boxHeight - 28);

    ctx.fillStyle = COLORS.text;
    ctx.font = `600 30px ${FONT}`;
    ctx.fillText(item.name, x + padding, y + (item.title ? 36 : 36));

    if (item.title) {
      ctx.fillStyle = COLORS.muted;
      ctx.font = `400 17px ${FONT}`;
      ctx.fillText(item.title, x + padding, y + 60);
    }

    ctx.globalAlpha = 1;
  }

  private drawStats(now: number): void {
    const item = this.state.stats;
    if (!item) return;
    const progress = overlayProgress(item, now);
    if (progress <= 0) {
      this.state.stats = null;
      return;
    }

    const { ctx } = this;
    const slide = (1 - progress) * -30;
    const x = 48;
    const y = 48 + slide;
    const width = 300;
    const rowHeight = 30;
    const height = 62 + item.rows.length * rowHeight;

    ctx.globalAlpha = progress;
    roundRect(ctx, x, y, width, height, 12);
    ctx.fillStyle = COLORS.panel;
    ctx.fill();
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = COLORS.accent;
    ctx.font = `600 12px ${MONO}`;
    ctx.fillText(item.title, x + 20, y + 30);

    ctx.strokeStyle = COLORS.line;
    ctx.beginPath();
    ctx.moveTo(x + 20, y + 44);
    ctx.lineTo(x + width - 20, y + 44);
    ctx.stroke();

    item.rows.forEach(([label, value], index) => {
      const rowY = y + 72 + index * rowHeight;
      ctx.fillStyle = COLORS.muted;
      ctx.font = `500 13px ${MONO}`;
      ctx.fillText(label.toUpperCase(), x + 20, rowY);
      ctx.fillStyle = COLORS.text;
      ctx.font = `600 15px ${MONO}`;
      ctx.textAlign = "right";
      ctx.fillText(value, x + width - 20, rowY);
      ctx.textAlign = "left";
    });

    ctx.globalAlpha = 1;
  }

  private drawCaption(now: number): void {
    const item = this.state.caption;
    if (!item) return;
    const progress = overlayProgress(item, now);
    if (progress <= 0) {
      this.state.caption = null;
      return;
    }

    const { ctx } = this;
    ctx.font = `500 24px ${FONT}`;
    const maxWidth = 760;
    const words = item.text.split(/\s+/);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);

    const lineHeight = 34;
    const boxHeight = lines.length * lineHeight + 24;
    const y = PROGRAM_HEIGHT - 150 - boxHeight;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));

    ctx.globalAlpha = progress;
    roundRect(
      ctx,
      PROGRAM_WIDTH / 2 - widest / 2 - 22,
      y,
      widest + 44,
      boxHeight,
      10,
    );
    ctx.fillStyle = COLORS.panel;
    ctx.fill();

    ctx.fillStyle = COLORS.text;
    ctx.textAlign = "center";
    lines.forEach((text, index) => {
      ctx.fillText(text, PROGRAM_WIDTH / 2, y + 34 + index * lineHeight);
    });
    ctx.textAlign = "left";
    ctx.globalAlpha = 1;
  }

  private drawCountdown(now: number): void {
    const item = this.state.countdown;
    if (!item) return;
    const progress = overlayProgress(item, now);
    if (progress <= 0) {
      this.state.countdown = null;
      return;
    }

    const { ctx } = this;
    ctx.globalAlpha = progress;

    ctx.fillStyle = "rgba(5, 6, 8, 0.86)";
    ctx.fillRect(0, 0, PROGRAM_WIDTH, PROGRAM_HEIGHT);

    const remaining = Math.max(0, item.endsAt - now);
    const total = item.endsAt - item.shownAt - OUT_MS;
    const fraction = total > 0 ? remaining / total : 0;

    ctx.fillStyle = COLORS.text;
    ctx.font = `600 26px ${MONO}`;
    ctx.textAlign = "center";
    ctx.fillText("BACK IN", PROGRAM_WIDTH / 2, PROGRAM_HEIGHT / 2 - 70);

    const seconds = Math.ceil(remaining / 1000);
    ctx.fillStyle = COLORS.accent;
    ctx.font = `600 128px ${MONO}`;
    ctx.fillText(
      `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
      PROGRAM_WIDTH / 2,
      PROGRAM_HEIGHT / 2 + 40,
    );

    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(PROGRAM_WIDTH / 2, PROGRAM_HEIGHT / 2 + 140, 90, -Math.PI / 2, -Math.PI / 2 + fraction * Math.PI * 2);
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.globalAlpha = 1;
  }
}
