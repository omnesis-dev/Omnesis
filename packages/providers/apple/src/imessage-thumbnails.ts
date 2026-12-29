// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Small copies of iMessage photos, videos and PDFs.
 *
 * The host makes the copy (`host.renderPicture`), as it does for every other
 * source, so it has the same size and carries none of the file's metadata. A
 * photo is handed over as it is, HEIC included. A video or PDF is not a
 * picture yet, so Quick Look (`qlmanage -t`) renders its first frame or page
 * to a PNG first.
 *
 * Quick Look writes to a fresh private temporary directory, removed when the
 * PNG has been read back, and runs under a deadline after which it is killed.
 * Elsewhere than macOS there is no Messages library to read and no copy.
 */

import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  SMALL_COPY_MAX_SIDE,
  type PictureRenderFn,
  type RenderedDocumentPreview,
} from "@omnesis/source-sdk";

const execFileAsync = promisify(execFile);

/** The largest photo file read to make its copy. */
export const MAX_PHOTO_BYTES = 64 * 1024 * 1024;
/** How long one tool may run before it is killed. */
export const THUMBNAIL_TOOL_TIMEOUT_MS = 20_000;

/** Run a tool to completion, rejecting on a non-zero exit or the deadline. */
export type ThumbnailCommandRunner = (
  command: string,
  args: string[],
  opts: { timeoutMs: number },
) => Promise<void>;

/** A tool that ran past its deadline and was killed, which is worth trying again. */
export class ThumbnailTimeoutError extends Error {
  constructor(command: string, timeoutMs: number) {
    super(`${command} did not finish within ${timeoutMs}ms`);
    this.name = "ThumbnailTimeoutError";
  }
}

export const runThumbnailCommand: ThumbnailCommandRunner = async (command, args, { timeoutMs }) => {
  try {
    await execFileAsync(command, args, {
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    });
  } catch (err) {
    const killed = (err as { killed?: boolean; signal?: string }).signal === "SIGKILL";
    if (killed) throw new ThumbnailTimeoutError(command, timeoutMs);
    throw err;
  }
};

export interface ThumbnailOptions {
  run?: ThumbnailCommandRunner;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}

type ThumbnailKind = "image" | "video" | "pdf";

/** What kind of thumbnail a file of this MIME type gets, or null for none. */
export function thumbnailKind(mimeType: string): ThumbnailKind | null {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.startsWith("image/")) return "image";
  if (base.startsWith("video/")) return "video";
  if (base === "application/pdf") return "pdf";
  return null;
}

/**
 * The small copy of the file at `filePath`, or null when it has none to give:
 * not macOS, a type with no thumbnail, or a file nothing could read. Throws
 * when a tool ran out of time or is not there, since that may go differently
 * next time.
 */
export async function renderIMessageThumbnail(
  filePath: string,
  mimeType: string,
  renderPicture: PictureRenderFn,
  opts: ThumbnailOptions = {},
): Promise<RenderedDocumentPreview | null> {
  if ((opts.platform ?? process.platform) !== "darwin") return null;
  const kind = thumbnailKind(mimeType);
  if (!kind) return null;
  if (kind === "image") {
    const photo = await readPhoto(filePath);
    return photo ? renderPicture(photo, mimeType) : null;
  }
  const still = await quickLookStill(
    filePath,
    opts.run ?? runThumbnailCommand,
    opts.timeoutMs ?? THUMBNAIL_TOOL_TIMEOUT_MS,
  );
  return still ? renderPicture(still, "image/png") : null;
}

async function readPhoto(filePath: string): Promise<Uint8Array | null> {
  try {
    if ((await stat(filePath)).size > MAX_PHOTO_BYTES) return null;
    return new Uint8Array(await readFile(filePath));
  } catch {
    return null;
  }
}

/** The first frame of a video or page of a PDF, as a PNG. */
async function quickLookStill(
  filePath: string,
  run: ThumbnailCommandRunner,
  timeoutMs: number,
): Promise<Uint8Array | null> {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-imessage-thumb-"));
  try {
    await chmod(dir, 0o700);
    await run("qlmanage", ["-t", "-s", String(SMALL_COPY_MAX_SIDE), "-o", dir, filePath], {
      timeoutMs,
    });
    const rendered = (await readdir(dir)).find((name) => name.toLowerCase().endsWith(".png"));
    return rendered ? new Uint8Array(await readFile(join(dir, rendered))) : null;
  } catch (err) {
    if (err instanceof ThumbnailTimeoutError) throw err;
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
