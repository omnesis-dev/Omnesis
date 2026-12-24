// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePrivateDirs, type OcrFn } from "@omnesis/core";
import {
  assertProcessCleanupConfirmed,
  hasUnconfirmedProcessCleanup,
  processLauncher,
} from "../process-launcher/index.js";
import { resolveFfmpegPath } from "../transcribe/audio-decode.js";
import type { Result } from "./storage.js";

/** Sample an explicitly shared short clip. A seekable private input supports
 * phone videos with a trailing moov atom. Never let a playlist load resources. */
export async function readFrames(
  bytes: Uint8Array,
  ocr: OcrFn | undefined,
  signal: AbortSignal,
): Promise<Result> {
  const ffmpeg = await resolveFfmpegPath();
  if (!ocr || !ffmpeg) return { status: "unavailable", text: "" };
  const dir = await mkdtemp(join(tmpdir(), "omnesis-frames-"));
  let retain = false;
  try {
    if (process.platform === "win32") await ensurePrivateDirs([dir]);
    const file = join(dir, "clip");
    await writeFile(file, bytes, { mode: 0o600, flag: "wx" });
    const run = await processLauncher().run(
      ffmpeg,
      [
        "-nostdin",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,matroska,webm,avi,mpeg,mpegts",
        "-threads",
        "2",
        "-i",
        "file:" + file,
        "-an",
        "-sn",
        "-dn",
        "-t",
        "60",
        "-vf",
        "fps=fps=1/10:start_time=0:round=up,scale=1280:1280:force_original_aspect_ratio=decrease",
        "-frames:v",
        "6",
        "-threads",
        "1",
        "-f",
        "image2",
        join(dir, "%d.jpg"),
      ],
      { signal, timeoutMs: 30000, cleanEnv: true },
    );
    assertProcessCleanupConfirmed(run);
    if (run.failure || run.exitCode !== 0) return { status: "failed", text: "" };
    const seen = new Set<string>(),
      lines: string[] = [];
    let ran = false;
    for (let i = 1; i <= 6; i++) {
      signal.throwIfAborted();
      const frame = await readFile(join(dir, i + ".jpg")).catch(() => null);
      if (!frame) break;
      const result = await ocr(frame, "image/jpeg");
      if (!result) continue;
      ran = true;
      const text = result.text.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      lines.push(`[00:${String((i - 1) * 10).padStart(2, "0")}] ${text}`);
    }
    return {
      status: lines.length ? "ready" : ran ? "no-text" : "unavailable",
      text: lines.join("\n"),
      extra: { sampledFrames: true },
    };
  } catch (error) {
    retain = hasUnconfirmedProcessCleanup(error);
    throw error;
  } finally {
    if (!retain) await rm(dir, { recursive: true, force: true });
  }
}
