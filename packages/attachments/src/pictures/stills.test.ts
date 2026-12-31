// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { resolveFfmpegPath } from "../ffmpeg-path.js";
import {
  PictureRenderer,
  PictureTimeoutError,
  type PictureRendering,
  type PictureToolRunner,
} from "./picture-renderer.js";
import { sniffStill } from "./stills.js";

const ffmpeg = await resolveFfmpegPath();
/** Each still is drawn for real where Omnesis would draw it with these tools. */
const drawsVideo = process.platform === "linux" && ffmpeg !== null;
const drawsPdf = process.platform === "linux" && spawnSync("pdftoppm", ["-v"]).error === undefined;

/** A one-page PDF with a red block at the top of an otherwise empty page. */
function pdf(before = ""): Buffer {
  const drawing = "1 0 0 rg 0 592 612 200 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    `<< /Length ${drawing.length} >> stream\n${drawing}\nendstream`,
  ];
  let body = `${before}%PDF-1.4\n`;
  const offsets = objects.map((object, n) => {
    const at = body.length;
    body += `${n + 1} 0 obj ${object} endobj\n`;
    return String(at).padStart(10, "0");
  });
  const table = offsets.map((at) => `${at} 00000 n \n`).join("");
  return Buffer.from(
    `${body}xref\n0 5\n0000000000 65535 f \n${table}` +
      `trailer << /Size 5 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF`,
    "latin1",
  );
}

function box(type: string): Buffer {
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32BE(24, 0);
  bytes.write(type, 4, "latin1");
  return bytes;
}

function copyOf(rendering: PictureRendering) {
  if (rendering.kind !== "decoded" || !rendering.copy) {
    throw new Error(`no copy: ${rendering.kind}`);
  }
  return rendering.copy;
}

describe("what a file is, from its bytes", () => {
  test.each([
    ["a PDF", pdf(), "pdf"],
    ["a PDF after a little of something else", pdf("\n\n"), "pdf"],
    ["an MP4", box("ftyp"), "mp4"],
    ["an old QuickTime film", box("moov"), "mp4"],
    ["a Matroska or WebM", Buffer.from([0x1a, 0x45, 0xdf, 0xa3, ...Array<number>(16)]), "matroska"],
    ["an AVI", Buffer.from("RIFF\0\0\0\0AVI LIST\0\0\0\0", "latin1"), "avi"],
    ["a playlist naming other files", Buffer.from("#EXTM3U\nfile:///etc/hosts\n"), null],
    ["a few bytes", Buffer.from("%PDF-"), null],
    ["a PDF far into the file", pdf(" ".repeat(2000)), null],
  ])("%s", (_, bytes, format) => {
    expect(sniffStill(bytes)).toBe(format);
  });
});

describe("the still of a video or a PDF", () => {
  let folder: string;
  let frame: Buffer;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "omnesis-stills-"));
    frame = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#2255aa" } })
      .png()
      .toBuffer();
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  /** A tool that draws `frame` where the real one would. */
  const drawing =
    (calls: string[][] = []): PictureToolRunner =>
    async (command, args) => {
      calls.push([command, ...args]);
      if (command === "qlmanage") {
        const input = args.at(-1)!;
        writeFileSync(join(args[args.indexOf("-o") + 1]!, `${basename(input)}.png`), frame);
      } else {
        const output = args.at(-1)!;
        writeFileSync(output.endsWith(".png") ? output : `${output}.png`, frame);
      }
    };

  test("is drawn only for a caller that asks", async () => {
    const calls: string[][] = [];
    const renderer = new PictureRenderer({ platform: "linux", runTool: drawing(calls) });
    expect(await renderer.render(pdf())).toEqual({ kind: "undecodable" });
    expect(calls).toEqual([]);
    expect(copyOf(await renderer.render(pdf(), () => true, { stills: true }))).toMatchObject({
      contentType: "image/jpeg",
      width: 576,
      height: 768,
    });
    expect(calls.map(([command]) => command)).toEqual(["pdftoppm"]);
  });

  test("is drawn by the system previewer on macOS, which is told the kind by the file's name", async () => {
    const calls: string[][] = [];
    const renderer = new PictureRenderer({ platform: "darwin", runTool: drawing(calls) });
    for (const file of [pdf(), box("ftyp")]) {
      expect(copyOf(await renderer.render(file, () => true, { stills: true }))).toBeDefined();
    }
    expect(calls.map((call) => [call[0], basename(call.at(-1)!)])).toEqual([
      ["qlmanage", "in.pdf"],
      ["qlmanage", "in.mp4"],
    ]);
    // Each in a folder of its own, gone afterwards.
    expect(new Set(calls.map((call) => dirname(call.at(-1)!))).size).toBe(2);
    expect(() => readFileSync(calls[0]!.at(-1)!)).toThrow();
  });

  test.runIf(ffmpeg !== null)(
    "reads a video as what its bytes are, and nothing but that file",
    async () => {
      const calls: string[][] = [];
      const renderer = new PictureRenderer({ platform: "linux", runTool: drawing(calls) });
      await renderer.render(box("ftyp"), () => true, { stills: true });
      const [command, ...args] = calls[0]!;
      expect(command).toBe(ffmpeg);
      expect(args[args.indexOf("-f") + 1]).toBe("mov");
      expect(args[args.indexOf("-protocol_whitelist") + 1]).toBe("file");
    },
  );

  test("has no copy on Windows, where the tools cannot be limited", async () => {
    const calls: string[][] = [];
    const renderer = new PictureRenderer({ platform: "win32", runTool: drawing(calls) });
    expect(await renderer.render(pdf(), () => true, { stills: true })).toEqual({
      kind: "unavailable",
    });
    expect(calls).toEqual([]);
  });

  test("without its tool is not the file's fault, and one tool missing is not the other", async () => {
    const runTool: PictureToolRunner = async (command, args, timeoutMs) => {
      if (command === "pdftoppm") {
        throw Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
      }
      return drawing()(command, args, timeoutMs);
    };
    const renderer = new PictureRenderer({ platform: "linux", runTool });
    const render = (file: Uint8Array) => renderer.render(file, () => true, { stills: true });
    expect(await render(pdf())).toEqual({ kind: "unavailable" });
    if (ffmpeg !== null) expect(await render(box("ftyp"))).toMatchObject({ kind: "decoded" });
  });

  test("a file the tool cannot read is undecodable; one that takes too long is tried again", async () => {
    const failing = (error: Error) =>
      new PictureRenderer({ platform: "linux", runTool: () => Promise.reject(error) }).render(
        pdf(),
        () => true,
        { stills: true },
      );
    expect(await failing(new Error("Syntax Error"))).toEqual({ kind: "undecodable" });
    await expect(failing(new PictureTimeoutError("too slow"))).rejects.toThrow(PictureTimeoutError);
  });

  test.runIf(drawsPdf)("shows the first page of a real PDF", async () => {
    const copy = copyOf(await new PictureRenderer().render(pdf(), () => true, { stills: true }));
    expect(copy.height).toBe(768);
    // 612×792 at that height; readers round the width either way.
    expect(Math.abs(copy.width - 593.5)).toBeLessThan(1);
    const { data } = await sharp(copy.bytes)
      .extract({ left: 300, top: 60, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(230);
    expect(data[1]).toBeLessThan(30);
  });

  test.runIf(drawsVideo).each(["film.mp4", "film.mkv", "film.avi"])(
    "shows the first frame of a real video (%s)",
    async (name) => {
      const path = join(folder, name);
      execFileSync(ffmpeg!, [
        ...["-v", "error", "-f", "lavfi", "-i", "color=c=red:size=1280x720:rate=5:duration=1"],
        ...["-c:v", "mpeg4", path],
      ]);
      const copy = copyOf(
        await new PictureRenderer().render(readFileSync(path), () => true, { stills: true }),
      );
      expect([copy.width, copy.height]).toEqual([768, 432]);
    },
  );
});
