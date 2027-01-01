// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Small copies of pictures.
 *
 * A picture's bytes become a JPEG that fits {@link SMALL_COPY_MAX_SIDE}
 * pixels, turned upright, in sRGB and with none of the file's metadata, so a
 * photo's location never leaves with it. A picture already smaller keeps its
 * size.
 *
 * The bytes come from strangers — a mail attachment, a group chat — so what
 * decodes them is decided from the bytes, never from the declared type, and
 * is limited to a handful of formats. A picture that declares too many pixels
 * is refused from its header, before anything is decoded, and every decode
 * has a deadline. Decoding runs on libvips' own threads, or in a separate
 * tool, never on the event loop, and at most {@link MAX_RENDERS} at a time.
 * Pictures waiting their turn are held whole, so they are bounded by size.
 * HEIC and AVIF hold the whole picture several times over while they decode,
 * so those go one at a time, and the tool that reads HEIC on Linux runs under
 * a limit on its memory and on what it may write. Windows has no such limit
 * to give it, so there HEIC pictures get no copy.
 *
 * `sharp` is loaded on the first picture. Where its native library is missing
 * there are simply no copies, and the source goes on without them. It does
 * not read HEIC, which is what iPhones take, nor BMP: those are first turned
 * into a JPEG by `sips` on macOS, or HEIC by libheif's `heif-convert` on
 * Linux, and have no copy where the tool is not installed.
 *
 * A caller that asks for `stills` also gets the copy of a video or a PDF, made
 * from its first frame or page (`stills.ts`) under the same limits.
 */

import { execFile } from "node:child_process";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLogger, createPrivateScratchAsync, toErrorMessage } from "@omnesis/core";
import { SMALL_COPY_MAX_SIDE, type RenderedDocumentPreview } from "@omnesis/source-sdk";
import { drawStill, sniffStill, stillFileName, stillTool, type StillFormat } from "./stills.js";
import type { Sharp, SharpOptions } from "sharp";

const log = createLogger("pictures");

/** The most the gateway keeps for one copy. */
export const MAX_COPY_BYTES = 512 * 1024;
/** Tried in turn until the copy fits {@link MAX_COPY_BYTES}. */
const JPEG_QUALITIES = [70, 45] as const;
/** Pictures decoded at once, across every source. */
const MAX_RENDERS = 2;
/** The most bytes of pictures waiting to be decoded, across every source. */
const MAX_WAITING_BYTES = 64 * 1024 * 1024;
/** The largest file decoded. */
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
/**
 * The most pixels decoded. A JPEG is scaled down while it is read, so it
 * costs far less memory per pixel than a format that is decoded whole.
 */
const MAX_JPEG_PIXELS = 120_000_000;
const MAX_OTHER_PIXELS = 50_000_000;
/** An AVIF costs some 18 bytes a pixel while it decodes, in this process. */
const MAX_AVIF_PIXELS = 25_000_000;
/** What a tool may take on Linux: a HEIC picture at the pixel limit needs under half. */
const TOOL_MEMORY_KIB = 2 * 1024 * 1024;
/** The same for the JPEG it writes, in the 512-byte blocks `ulimit` counts. */
const TOOL_OUTPUT_BLOCKS = MAX_INPUT_BYTES / 512;
const DECODE_TIMEOUT_SECONDS = 20;
const TOOL_TIMEOUT_MS = 30_000;

/** A decoder that ran out of time, which may go differently next time. */
export class PictureTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PictureTimeoutError";
  }
}

/** Too many pictures are waiting already; this one was not looked at. */
export class PictureBusyError extends Error {
  constructor() {
    super("too many pictures are waiting to be decoded");
    this.name = "PictureBusyError";
  }
}

/** What a picture's header says of it, upright. */
export interface PictureShape {
  width: number;
  height: number;
  animated: boolean;
}

export type PictureRendering =
  | {
      kind: "decoded";
      shape: PictureShape;
      /** Null when `wanted` declined it, or it would not fit the limit. */
      copy: RenderedDocumentPreview | null;
    }
  /** The bytes are not a picture this can decode; the same bytes never will be. */
  | { kind: "undecodable" }
  /** What decodes this kind of picture is not installed on this machine. */
  | { kind: "unavailable" };

type SharpFactory = (input: Uint8Array, options?: SharpOptions) => Sharp;

/** Run a tool to completion; rejects on failure, a missing tool or the deadline. */
export type PictureToolRunner = (
  command: string,
  args: string[],
  timeoutMs: number,
) => Promise<void>;

export interface PictureRendererOptions {
  loadSharp?: () => Promise<SharpFactory>;
  runTool?: PictureToolRunner;
  platform?: NodeJS.Platform;
  now?: () => Date;
  maxWaitingBytes?: number;
}

type PictureFormat = "jpeg" | "png" | "gif" | "webp" | "tiff" | "avif" | "heic" | "bmp";

/** What `sharp` does not read itself, and what each is called in the log. */
type ToolFormat = "heic" | "bmp" | StillFormat;
const TOOL_FORMAT_NAMES: Record<ToolFormat, string> = {
  heic: "HEIC pictures",
  bmp: "BMP pictures",
  pdf: "PDFs",
  mp4: "videos",
  matroska: "videos",
  avi: "videos",
};

function needsTool(format: PictureFormat | StillFormat): format is ToolFormat {
  return format in TOOL_FORMAT_NAMES;
}

/** What a shell exits with when the command it was given is not installed. */
const SHELL_COMMAND_NOT_FOUND = 127;

/** Why no tool converts pictures on Windows. */
export const NO_LIMITED_TOOL_ON_WINDOWS =
  "the tools that read them cannot be held to a memory limit on Windows";

/**
 * Off macOS the tool runs under a memory and a file-size limit: a file's
 * header can name a small picture and hold a huge one, which only the tool
 * finds out. The shell replaces itself with the tool, so the deadline kills
 * the tool. One allocation arena keeps the tool's threads from reserving
 * address space that is never used and would count against the limit.
 * Windows has neither the shell nor the limits, so nothing is run there.
 */
export const runPictureTool: PictureToolRunner = (command, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    if (process.platform === "win32") {
      reject(new Error(`${command} was not run: ${NO_LIMITED_TOOL_ON_WINDOWS}`));
      return;
    }
    const limited = process.platform !== "darwin";
    const limits = `ulimit -v ${TOOL_MEMORY_KIB}; ulimit -f ${TOOL_OUTPUT_BLOCKS}; exec "$0" "$@"`;
    execFile(
      limited ? "/bin/sh" : command,
      limited ? ["-c", limits, command, ...args] : args,
      {
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        env: { ...process.env, MALLOC_ARENA_MAX: "1" },
      },
      (err) => {
        if (!err) resolve();
        else if (err.killed) reject(new PictureTimeoutError(`${command} did not finish in time`));
        else if (limited && err.code === SHELL_COMMAND_NOT_FOUND) {
          reject(Object.assign(new Error(`${command} is not installed`), { code: "ENOENT" }));
        } else reject(err);
      },
    );
  });

export class PictureRenderer {
  private sharp?: Promise<SharpFactory | null>;
  private readonly loadSharp: () => Promise<SharpFactory>;
  private readonly runTool: PictureToolRunner;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly missingTools = new Set<string>();
  private readonly windowsTold = new Set<string>();
  private readonly maxWaitingBytes: number;
  private active = 0;
  private waitingBytes = 0;
  private readonly waiting: (() => void)[] = [];
  /** Settles when no HEIC or AVIF is being decoded; each waits for the one before. */
  private heavy: Promise<unknown> = Promise.resolve();

  constructor(options: PictureRendererOptions = {}) {
    this.loadSharp = options.loadSharp ?? (async () => (await import("sharp")).default);
    this.runTool = options.runTool ?? runPictureTool;
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => new Date());
    this.maxWaitingBytes = options.maxWaitingBytes ?? MAX_WAITING_BYTES;
  }

  /**
   * Read a picture's shape and, when `wanted` agrees to it, make its small
   * copy. With `stills`, a video or PDF is its first frame or page. Throws only
   * when a decoder ran out of time or too many pictures wait.
   */
  async render(
    data: Uint8Array,
    wanted: (shape: PictureShape) => boolean = () => true,
    options: { stills?: boolean } = {},
  ): Promise<PictureRendering> {
    const format = sniffPicture(data) ?? (options.stills ? sniffStill(data) : null);
    if (!format || data.byteLength > MAX_INPUT_BYTES) return { kind: "undecodable" };
    const sharp = await this.library();
    if (!sharp) return { kind: "unavailable" };
    await this.acquire(data.byteLength);
    try {
      if (format === "avif") return await this.alone(() => this.decode(sharp, data, wanted));
      if (!needsTool(format)) return await this.decode(sharp, data, wanted);
      const converted = await this.alone(() => this.convert(data, format));
      return converted === "unavailable"
        ? { kind: "unavailable" }
        : converted
          ? await this.decode(sharp, converted, wanted, true)
          : { kind: "undecodable" };
    } finally {
      this.release();
    }
  }

  /** Run one decode that takes much memory once the one before it has ended. */
  private alone<T>(decode: () => Promise<T>): Promise<T> {
    const mine = this.heavy.then(decode);
    this.heavy = mine.catch(() => {});
    return mine;
  }

  private async decode(
    sharp: SharpFactory,
    data: Uint8Array,
    wanted: (shape: PictureShape) => boolean,
    /** The pixels are upright already, whatever an orientation tag says. */
    upright = false,
  ): Promise<PictureRendering> {
    const format = sniffPicture(data);
    const maxPixels =
      format === "jpeg" ? MAX_JPEG_PIXELS : format === "avif" ? MAX_AVIF_PIXELS : MAX_OTHER_PIXELS;
    const open = (): Sharp =>
      sharp(data, {
        limitInputPixels: maxPixels,
        sequentialRead: true,
        failOn: "error",
        pages: 1,
      }).timeout({ seconds: DECODE_TIMEOUT_SECONDS });
    try {
      const header = await open().metadata();
      if (!header.width || !header.height || header.width * header.height > maxPixels) {
        return { kind: "undecodable" };
      }
      const shape: PictureShape = {
        ...(upright ? { width: header.width, height: header.height } : header.autoOrient),
        // A TIFF's pages are pages; a GIF's or a WebP's are frames.
        animated: (header.pages ?? 1) > 1 && (header.format === "gif" || header.format === "webp"),
      };
      if (!wanted(shape)) return { kind: "decoded", shape, copy: null };
      for (const quality of JPEG_QUALITIES) {
        // No `keepMetadata`: without it the output carries no EXIF, XMP or
        // IPTC, and colours are converted to sRGB.
        const source = upright ? open() : open().autoOrient();
        const { data: bytes, info } = await source
          .resize({
            width: SMALL_COPY_MAX_SIDE,
            height: SMALL_COPY_MAX_SIDE,
            fit: "inside",
            withoutEnlargement: true,
          })
          .flatten({ background: "#ffffff" })
          .jpeg({ quality })
          .toBuffer({ resolveWithObject: true });
        if (bytes.byteLength > MAX_COPY_BYTES) continue;
        return {
          kind: "decoded",
          shape,
          copy: {
            contentType: "image/jpeg",
            width: info.width,
            height: info.height,
            capturedAt: this.now().toISOString(),
            bytes: new Uint8Array(bytes),
          },
        };
      }
      return { kind: "decoded", shape, copy: null };
    } catch (err) {
      const message = toErrorMessage(err);
      if (/timeout/i.test(message)) throw new PictureTimeoutError(message);
      log.debug(`Could not decode a picture: ${message}`);
      return { kind: "undecodable" };
    }
  }

  /**
   * A picture `sharp` can read, made by a tool outside this process from a file
   * it cannot. The tool turns the pixels upright, and `heif-convert` still
   * copies the photo's orientation tag, so that tag must not be applied to what
   * it wrote.
   */
  private async convert(
    data: Uint8Array,
    format: ToolFormat,
  ): Promise<Uint8Array | "unavailable" | null> {
    if (this.platform !== "darwin" && format === "bmp") return "unavailable";
    const files = TOOL_FORMAT_NAMES[format];
    if (this.platform === "win32") {
      if (!this.windowsTold.has(files))
        log.info(`${files} get no small copy: ${NO_LIMITED_TOOL_ON_WINDOWS}`);
      this.windowsTold.add(files);
      return "unavailable";
    }
    const still = format !== "heic" && format !== "bmp";
    const command = still
      ? await stillTool(format, this.platform)
      : this.platform === "darwin"
        ? "sips"
        : process.env.OMNESIS_HEIF_CONVERT_BIN || "heif-convert";
    if (command === null) {
      this.reportMissing("ffmpeg", files);
      return "unavailable";
    }
    if (this.missingTools.has(command)) return "unavailable";
    if (!still && declaredPixels(data, format) > MAX_OTHER_PIXELS) return null;

    const scratch = await createPrivateScratchAsync("picture-copy");
    try {
      const input = join(scratch.path, still ? stillFileName(format) : `in.${format}`);
      await writeFile(input, data, { mode: 0o600, flag: "wx" });
      const run = (tool: string, args: string[]): Promise<void> =>
        this.runTool(tool, args, TOOL_TIMEOUT_MS);
      const path = still
        ? await drawStill(command, input, format, scratch.path, this.platform, run)
        : await convertPicture(command, input, scratch.path, this.platform, run);
      if (!path) return null;
      if ((await stat(path)).size > MAX_INPUT_BYTES) return null;
      return new Uint8Array(await readFile(path));
    } catch (err) {
      if (err instanceof PictureTimeoutError) throw err;
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.reportMissing(command, files);
        return "unavailable";
      }
      log.debug(`${command} could not read a picture: ${toErrorMessage(err)}`);
      return null;
    } finally {
      await scratch.cleanup().catch(() => {});
    }
  }

  private reportMissing(command: string, files: string): void {
    if (this.missingTools.has(command)) return;
    this.missingTools.add(command);
    log.info(`${command} is not installed, so ${files} get no small copy`);
  }

  private library(): Promise<SharpFactory | null> {
    this.sharp ??= this.loadSharp().catch((err: unknown) => {
      log.warn(
        `The image library could not be loaded, so pictures get no small copy: ${toErrorMessage(err)}`,
      );
      return null;
    });
    return this.sharp;
  }

  private async acquire(bytes: number): Promise<void> {
    if (this.active < MAX_RENDERS) {
      this.active++;
      return;
    }
    if (this.waitingBytes + bytes > this.maxWaitingBytes) throw new PictureBusyError();
    this.waitingBytes += bytes;
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.waitingBytes -= bytes;
  }

  /** Hand the slot to whoever waits, or give it back. */
  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
}

/** Have `sips` or `heif-convert` write a JPEG of the picture. Null when it wrote none. */
async function convertPicture(
  command: string,
  input: string,
  directory: string,
  platform: NodeJS.Platform,
  run: (command: string, args: string[]) => Promise<void>,
): Promise<string | null> {
  const output = join(directory, "out.jpg");
  await run(
    command,
    platform === "darwin"
      ? ["-s", "format", "jpeg", "-s", "formatOptions", "90", input, "--out", output]
      : ["-q", "90", input, output],
  );
  // heif-convert numbers its outputs (`out-1.jpg`) when a file holds several
  // images; the first is the photo.
  const made = (await readdir(directory))
    .filter((name) => name.startsWith("out") && name.endsWith(".jpg"))
    .sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  return made ? join(directory, made) : null;
}

/** The picture format the bytes themselves say they are, among those decoded here. */
export function sniffPicture(bytes: Uint8Array): PictureFormat | null {
  if (bytes.length < 16) return null;
  const ascii = (from: number, to: number): string =>
    String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "png";
  if (ascii(0, 4) === "GIF8") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  const tiff = ascii(0, 4);
  if (tiff === "II*\0" || tiff === "MM\0*") return "tiff";
  if (ascii(0, 2) === "BM") return "bmp";
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (brand === "avif" || brand === "avis") return "avif";
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand)) {
      return "heic";
    }
  }
  return null;
}

/**
 * The most pixels a HEIC or BMP says it holds, so an absurd one is refused
 * before a tool is started on it. Zero when its header names no size.
 */
function declaredPixels(bytes: Uint8Array, format: "heic" | "bmp"): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "bmp") {
    if (bytes.length < 26) return 0;
    return Math.abs(view.getInt32(18, true)) * Math.abs(view.getInt32(22, true));
  }
  const header = metaBox(view);
  // Every image item's size is an `ispe` box: type, version and flags, width, height.
  let most = 0;
  for (let at = header.indexOf("ispe"); at !== -1; at = header.indexOf("ispe", at + 4)) {
    if (at + 16 > header.length) break;
    most = Math.max(most, header.readUInt32BE(at + 8) * header.readUInt32BE(at + 12));
  }
  return most;
}

/**
 * The box of an ISO media file that describes its images, wherever the file
 * puts it: some writers put the pictures' own bytes first. Empty without one.
 */
function metaBox(view: DataView): Buffer {
  const bytes = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  for (let at = 0; at + 16 <= bytes.length;) {
    const short = bytes.readUInt32BE(at);
    // 1: the size follows as 64 bits. 0: the box runs to the end of the file.
    const size =
      short === 1 ? Number(bytes.readBigUInt64BE(at + 8)) : short === 0 ? bytes.length - at : short;
    if (bytes.toString("latin1", at + 4, at + 8) === "meta") return bytes.subarray(at, at + size);
    if (size < 8) break;
    at += size;
  }
  return Buffer.alloc(0);
}
