import { spawn } from "node:child_process";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SEGMENT_SECONDS = 2;

export interface Clip {
  file: string;
  url: string;
  seconds: number;
  segments: number;
}

/**
 * A clip is a concat of the most recent N recorder segments, remuxed with
 * `-c copy` — no transcode, so this returns in well under a second.
 */
export async function createClip(
  roomId: string,
  seconds: number,
  recordingsDir: string,
  clipsDir: string,
): Promise<Clip> {
  const roomDir = join(recordingsDir, roomId);
  const entries = await readdir(roomDir, { withFileTypes: true });
  const latest = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .at(-1);
  if (!latest) throw new Error("No recording for this room yet");

  const dir = join(roomDir, latest);
  const files = (await readdir(dir))
    .filter((file) => file.startsWith("seg-") && file.endsWith(".webm"))
    .sort();

  const usable: string[] = [];
  for (const file of files) {
    const info = await stat(join(dir, file));
    // The trailing segment is empty until ffmpeg finalizes it.
    if (info.size > 0) usable.push(file);
  }

  const count = Math.max(1, Math.ceil(seconds / SEGMENT_SECONDS));
  const chosen = usable.slice(-count);
  if (chosen.length === 0) throw new Error("Nothing recorded yet");

  await mkdir(clipsDir, { recursive: true });
  const name = `${roomId}-${Date.now()}.webm`;
  const output = join(clipsDir, name);
  const listFile = join(dir, `clip-${Date.now()}.txt`);
  await writeFile(
    listFile,
    chosen.map((file) => `file '${join(dir, file)}'`).join("\n") + "\n",
    "utf8",
  );

  const code = await new Promise<number>((resolve, reject) => {
    const ffmpeg = spawn(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-c",
        "copy",
        output,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    ffmpeg.on("close", (code) => resolve(code ?? 1));
    ffmpeg.on("error", reject);
  });

  if (code !== 0) throw new Error(`ffmpeg concat failed (code ${code})`);

  return {
    file: name,
    url: `/clips/${name}`,
    seconds: chosen.length * SEGMENT_SECONDS,
    segments: chosen.length,
  };
}
