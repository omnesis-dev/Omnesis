// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The still that stands for a file which is not a picture: the first page of a
 * PDF, the first frame of a video, as a PNG written into a private folder.
 *
 * What the file is, is read from its bytes, and the tool is told rather than
 * left to guess: ffmpeg reads many formats, some of which name other files or
 * addresses to open. Here it opens three containers, reads nothing but the
 * file it is given, and draws one frame on one thread.
 *
 * macOS draws both with Quick Look. Elsewhere a PDF needs poppler's
 * `pdftoppm`, and a video the ffmpeg that comes with Omnesis.
 */

import { join } from "node:path";
import { drawWithQuickLook } from "@omnesis/core";
import { SMALL_COPY_MAX_SIDE } from "@omnesis/source-sdk";
import { resolveFfmpegPath } from "../ffmpeg-path.js";

/** `file` is the name Quick Look, which goes by the extension, knows it under. */
const STILL_FORMATS = {
  pdf: { file: "in.pdf", demuxer: null },
  mp4: { file: "in.mp4", demuxer: "mov" },
  matroska: { file: "in.mkv", demuxer: "matroska" },
  avi: { file: "in.avi", demuxer: "avi" },
} as const;

export type StillFormat = keyof typeof STILL_FORMATS;

/** A PDF may start with a little of something else; readers look this far. */
const PDF_HEADER_WITHIN = 1024;

/** The document or video the bytes themselves say they are. Pictures are told apart first. */
export function sniffStill(bytes: Uint8Array): StillFormat | null {
  if (bytes.length < 16) return null;
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).subarray(
    0,
    PDF_HEADER_WITHIN,
  );
  const ascii = (from: number, to: number): string => head.toString("latin1", from, to);
  // QuickTime files older than `ftyp` start with one of the other boxes.
  if (["ftyp", "moov", "mdat", "wide"].includes(ascii(4, 8))) return "mp4";
  if (head.readUInt32BE(0) === 0x1a45dfa3) return "matroska";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "AVI ") return "avi";
  return head.includes("%PDF-") ? "pdf" : null;
}

export function stillFileName(format: StillFormat): string {
  return STILL_FORMATS[format].file;
}

/** The program that draws this format here, or null when none is installed with Omnesis. */
export async function stillTool(
  format: StillFormat,
  platform: NodeJS.Platform,
): Promise<string | null> {
  if (platform === "darwin") return "qlmanage";
  return format === "pdf" ? "pdftoppm" : resolveFfmpegPath();
}

/** Draw the still of `input` into `directory`. Null when the tool drew nothing. */
export async function drawStill(
  tool: string,
  input: string,
  format: StillFormat,
  directory: string,
  platform: NodeJS.Platform,
  run: (command: string, args: string[]) => Promise<void>,
): Promise<string | null> {
  if (platform === "darwin") {
    return drawWithQuickLook(input, directory, SMALL_COPY_MAX_SIDE, run);
  }
  const { demuxer } = STILL_FORMATS[format];
  const side = SMALL_COPY_MAX_SIDE;
  const output = join(directory, "out");
  if (demuxer === null) {
    await run(tool, [
      ...["-f", "1", "-l", "1", "-singlefile"],
      ...["-scale-to", String(side), "-png", input, output],
    ]);
  } else {
    await run(tool, [
      ...["-nostdin", "-v", "error", "-threads", "1", "-filter_threads", "1"],
      ...["-protocol_whitelist", "file", "-f", demuxer, "-i", input],
      ...["-map", "0:v:0", "-frames:v", "1"],
      "-vf",
      `scale=w='min(${side},iw)':h='min(${side},ih)':force_original_aspect_ratio=decrease`,
      ...["-c:v", "png", "-f", "image2", "-update", "1", `${output}.png`],
    ]);
  }
  return `${output}.png`;
}
