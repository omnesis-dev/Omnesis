// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_COPY_BYTES,
  NO_LIMITED_TOOL_ON_WINDOWS,
  PictureBusyError,
  PictureRenderer,
  PictureTimeoutError,
  runPictureTool,
  sniffPicture,
  type PictureRendering,
  type PictureToolRunner,
} from "./picture-renderer.js";

const NOW = "2026-03-04T08:12:00.000Z";
const RED = { r: 220, g: 20, b: 20 };
const BLUE = { r: 20, g: 20, b: 220 };
/** The stand-in tool's exit codes. */
const ALLOCATION_REFUSED = 3;
const WRITE_REFUSED = 4;

/** A picture whose left half is red and right half blue. */
function halves(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: BLUE } }).composite([
    {
      input: {
        create: { width: Math.floor(width / 2), height, channels: 3, background: RED },
      },
      left: 0,
      top: 0,
    },
  ]);
}

function renderer(options: ConstructorParameters<typeof PictureRenderer>[0] = {}) {
  return new PictureRenderer({ now: () => new Date(NOW), ...options });
}

function copyOf(rendering: PictureRendering) {
  if (rendering.kind !== "decoded" || !rendering.copy) {
    throw new Error(`no copy: ${rendering.kind}`);
  }
  return rendering.copy;
}

async function pixel(bytes: Uint8Array, left: number, top: number) {
  const { data } = await sharp(bytes)
    .extract({ left, top, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { r: data[0]!, g: data[1]!, b: data[2]! };
}

/** An ISO media header naming one image of this size, and nothing decodable. */
function heicHeader(width: number, height: number, mediaBytesFirst = 0): Buffer {
  const ftyp = Buffer.alloc(24);
  ftyp.writeUInt32BE(24, 0);
  ftyp.write("ftypheic", 4, "latin1");
  const meta = Buffer.alloc(32);
  meta.writeUInt32BE(32, 0);
  meta.write("meta", 4, "latin1");
  meta.writeUInt32BE(20, 12);
  meta.write("ispe", 16, "latin1");
  meta.writeUInt32BE(width, 24);
  meta.writeUInt32BE(height, 28);
  return Buffer.concat([ftyp, filler(mediaBytesFirst), meta]);
}

/** A box of picture bytes, which a writer may put ahead of the header. */
function filler(bytes: number): Buffer {
  if (bytes === 0) return Buffer.alloc(0);
  const box = Buffer.alloc(bytes);
  box.writeUInt32BE(bytes, 0);
  box.write("mdat", 4, "latin1");
  return box;
}

/** The same numbers on every run. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 2 ** 32;
  };
}

/** A TIFF header that promises one strip of this many 8-bit layers. */
function layeredTiff(width: number, height: number, layers: number): Buffer {
  const strip = deflateSync(Buffer.alloc(1024 * 1024));
  const bits = Buffer.alloc(layers * 2);
  for (let n = 0; n < layers; n++) bits.writeUInt16LE(8, n * 2);
  const bitsAt = 8 + strip.length;
  const tags: [tag: number, type: number, count: number, value: number][] = [
    [256, 4, 1, width],
    [257, 4, 1, height],
    [258, 3, layers, bitsAt],
    [259, 3, 1, 8],
    [262, 3, 1, 1],
    [273, 4, 1, 8],
    [277, 3, 1, layers],
    [278, 4, 1, height],
    [279, 4, 1, strip.length],
  ];
  const directory = Buffer.alloc(2 + tags.length * 12 + 4);
  directory.writeUInt16LE(tags.length, 0);
  tags.forEach(([tag, type, count, value], n) => {
    directory.writeUInt16LE(tag, 2 + n * 12);
    directory.writeUInt16LE(type, 4 + n * 12);
    directory.writeUInt32LE(count, 6 + n * 12);
    directory.writeUInt32LE(value, 10 + n * 12);
  });
  const header = Buffer.from("II*\0\0\0\0\0", "latin1");
  header.writeUInt32LE(bitsAt + bits.length, 4);
  return Buffer.concat([header, strip, bits, directory]);
}

describe("PictureRenderer", () => {
  test("a large picture becomes a JPEG no longer than 768 pixels, keeping its shape", async () => {
    const png = await halves(2000, 1000).png().toBuffer();
    const rendering = await renderer().render(png);
    expect(rendering).toMatchObject({
      kind: "decoded",
      shape: { width: 2000, height: 1000, animated: false },
      copy: { contentType: "image/jpeg", width: 768, height: 384, capturedAt: NOW },
    });
    const copy = copyOf(rendering);
    expect(await sharp(copy.bytes).metadata()).toMatchObject({
      format: "jpeg",
      width: 768,
      height: 384,
    });
    expect(copy.bytes.byteLength).toBeLessThanOrEqual(MAX_COPY_BYTES);
  });

  test("a small picture keeps its size", async () => {
    const jpeg = await halves(320, 240).jpeg().toBuffer();
    expect(copyOf(await renderer().render(jpeg))).toMatchObject({ width: 320, height: 240 });
  });

  test("the camera's location and every other tag are gone, and the picture is upright", async () => {
    // Stored lying on its side: orientation 6 is shown turned a quarter clockwise.
    const jpeg = await halves(1200, 800)
      .withExif({
        IFD0: { Make: "Example Camera", Artist: "maya@example.com" },
        IFD3: {
          GPSLatitudeRef: "N",
          GPSLatitude: "10/1 20/1 30/1",
          GPSLongitudeRef: "E",
          GPSLongitude: "40/1 50/1 0/1",
        },
      })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const before = await sharp(jpeg).metadata();
    expect(before.orientation).toBe(6);
    expect(before.exif?.includes("Example Camera")).toBe(true);
    // The GPS directory's tag, 0x8825, in either byte order.
    const hasGps = (exif: Buffer | undefined) =>
      exif !== undefined &&
      (exif.includes(Buffer.from([0x88, 0x25])) || exif.includes(Buffer.from([0x25, 0x88])));
    expect(hasGps(before.exif)).toBe(true);

    const rendering = await renderer().render(jpeg);
    const copy = copyOf(rendering);
    expect(rendering).toMatchObject({ shape: { width: 800, height: 1200 } });
    expect(copy).toMatchObject({ width: 512, height: 768 });
    const after = await sharp(copy.bytes).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect(Buffer.from(copy.bytes).includes("Exif")).toBe(false);
    expect(Buffer.from(copy.bytes).includes("Example Camera")).toBe(false);
    // The stored left half, red, is the top once turned.
    expect((await pixel(copy.bytes, 256, 100)).r).toBeGreaterThan(180);
    expect((await pixel(copy.bytes, 256, 660)).b).toBeGreaterThan(180);
  });

  test("transparency becomes white", async () => {
    const png = await sharp({
      create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const copy = copyOf(await renderer().render(png));
    expect(await pixel(copy.bytes, 10, 10)).toEqual({ r: 255, g: 255, b: 255 });
  });

  test("an animated picture is told apart, and one still frame is not", async () => {
    const frame = await halves(300, 300).png().toBuffer();
    const other = await sharp({
      create: { width: 300, height: 300, channels: 3, background: RED },
    })
      .png()
      .toBuffer();
    const animated = await sharp([frame, other], { join: { animated: true } })
      .gif()
      .toBuffer();
    expect(await renderer().render(animated)).toMatchObject({
      shape: { width: 300, height: 300, animated: true },
    });
    expect(await renderer().render(await sharp(frame).gif().toBuffer())).toMatchObject({
      shape: { animated: false },
    });
  });

  test("a declined picture is measured and nothing more", async () => {
    const png = await halves(150, 80).png().toBuffer();
    const seen: unknown[] = [];
    const rendering = await renderer().render(png, (shape) => {
      seen.push(shape);
      return false;
    });
    expect(seen).toEqual([{ width: 150, height: 80, animated: false }]);
    expect(rendering).toMatchObject({ kind: "decoded", copy: null });
  });

  test("bytes that are not a picture, or are cut short, are undecodable", async () => {
    expect(
      await renderer().render(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    ).toEqual({ kind: "undecodable" });
    expect(await renderer().render(new Uint8Array())).toEqual({ kind: "undecodable" });
    const png = await halves(900, 900).png({ compressionLevel: 0 }).toBuffer();
    expect(await renderer().render(png.subarray(0, 4000))).toEqual({ kind: "undecodable" });
  });

  test("a picture declaring too many pixels is refused from its header", async () => {
    const bomb = await sharp({
      create: { width: 9000, height: 9000, channels: 3, background: RED },
      limitInputPixels: false,
    })
      .png()
      .toBuffer();
    // About a megabyte that would unpack to a quarter of a gigabyte.
    expect(bomb.byteLength).toBeLessThan(2 * 1024 * 1024);
    const wanted = vi.fn(() => true);
    expect(await renderer().render(bomb, wanted)).toEqual({ kind: "undecodable" });
    expect(wanted).not.toHaveBeenCalled();
  });

  test("without the image library there are no copies, and it is asked for once", async () => {
    let loads = 0;
    const bare = renderer({
      loadSharp: () => {
        loads++;
        return Promise.reject(new Error("no prebuilt binary for this platform"));
      },
    });
    const png = await halves(300, 300).png().toBuffer();
    expect(await bare.render(png)).toEqual({ kind: "unavailable" });
    expect(await bare.render(png)).toEqual({ kind: "unavailable" });
    expect(loads).toBe(1);
  });

  test("pictures that wait their turn are bounded by size, and make room as they go", async () => {
    const png = await halves(300, 200).png().toBuffer();
    const made = renderer({ maxWaitingBytes: 2 * png.byteLength });
    const settled = await Promise.allSettled(Array.from({ length: 6 }, () => made.render(png)));
    // Two decode, two wait, and the others are turned away unread.
    expect(settled.map((one) => one.status)).toEqual([
      ...Array.from({ length: 4 }, () => "fulfilled"),
      "rejected",
      "rejected",
    ]);
    expect((settled[5] as PromiseRejectedResult).reason).toBeInstanceOf(PictureBusyError);
    expect((await Promise.all([1, 2, 3, 4].map(() => made.render(png)))).length).toBe(4);
  });

  test("an AVIF, which costs far more memory a pixel, is refused sooner", async () => {
    const bomb = await sharp({
      create: { width: 6000, height: 5000, channels: 3, background: RED },
    })
      .avif({ effort: 0 })
      .toBuffer();
    // A few hundred bytes that would take half a gigabyte.
    expect(bomb.byteLength).toBeLessThan(4096);
    expect(await renderer().render(bomb)).toEqual({ kind: "undecodable" });
  });

  test("a TIFF of many layers and a JPEG of endless scans are refused, and the next picture is read", async () => {
    const jpeg = await halves(2000, 1500).jpeg({ progressive: true }).toBuffer();
    const scan = jpeg.subarray(jpeg.lastIndexOf(Buffer.from([0xff, 0xda])), -2);
    const scans = Buffer.concat([
      jpeg.subarray(0, -2),
      ...Array.from({ length: 2000 }, () => scan),
      jpeg.subarray(-2),
    ]);
    const made = renderer();
    expect(await made.render(scans)).toEqual({ kind: "undecodable" });
    expect(await made.render(layeredTiff(5000, 5000, 150))).toEqual({ kind: "undecodable" });
    expect(await made.render(await halves(300, 300).png().toBuffer())).toMatchObject({
      kind: "decoded",
    });
  });

  test("damaged pictures of every format settle, whatever byte is wrong", async () => {
    const random = seededRandom(20260304);
    const picture = () => halves(320, 240);
    const files = [
      await picture().jpeg().toBuffer(),
      await picture().jpeg({ progressive: true }).toBuffer(),
      await picture().png().toBuffer(),
      await picture().gif().toBuffer(),
      await picture().webp().toBuffer(),
      await picture().webp({ lossless: true }).toBuffer(),
      await picture().tiff({ compression: "lzw" }).toBuffer(),
      await picture().avif({ effort: 0 }).toBuffer(),
    ];
    const made = renderer();
    for (const file of files) {
      expect((await made.render(file)).kind).toBe("decoded");
      for (let round = 0; round < 24; round++) {
        const damaged = Buffer.from(file);
        const reach = round % 2 === 0 ? Math.min(300, file.length) : file.length;
        for (let n = 0; n <= round % 6; n++) {
          damaged[16 + Math.floor(random() * (reach - 16))] = Math.floor(random() * 256);
        }
        const cut = round % 4 === 3 ? Math.floor(random() * file.length) : file.length;
        const rendering = await made.render(damaged.subarray(0, cut));
        expect(["decoded", "undecodable"]).toContain(rendering.kind);
      }
    }
  });

  test("CMYK and 16-bit pictures become ordinary JPEGs", async () => {
    const cmyk = await halves(1500, 1000).toColourspace("cmyk").jpeg().toBuffer();
    const deep = await halves(1500, 1000).toColourspace("rgb16").png().toBuffer();
    expect((await sharp(cmyk).metadata()).space).toBe("cmyk");
    expect((await sharp(deep).metadata()).depth).toBe("ushort");
    for (const file of [cmyk, deep]) {
      const copy = copyOf(await renderer().render(file));
      expect(await sharp(copy.bytes).metadata()).toMatchObject({
        space: "srgb",
        depth: "uchar",
        channels: 3,
      });
      expect((await pixel(copy.bytes, 100, 200)).r).toBeGreaterThan(150);
      expect((await pixel(copy.bytes, 700, 200)).b).toBeGreaterThan(110);
    }
  });

  test("HEIC pictures are converted one at a time, and other pictures do not wait for them", async () => {
    let running = 0;
    let most = 0;
    const jpeg = await halves(300, 300).jpeg().toBuffer();
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const slow: PictureToolRunner = async (_command, args) => {
      most = Math.max(most, ++running);
      await finished;
      await new Promise((resolve) => setImmediate(resolve));
      running--;
      writeFileSync(args.at(-1)!, jpeg);
    };
    const busy = renderer({ platform: "linux", runTool: slow });
    const first = busy.render(heicHeader(300, 300));
    expect((await busy.render(jpeg)).kind).toBe("decoded");
    const rest = Array.from({ length: 4 }, () => busy.render(heicHeader(300, 300)));
    finish();
    const all = await Promise.all([first, ...rest]);
    expect(all.every((rendering) => rendering.kind === "decoded")).toBe(true);
    expect(most).toBe(1);
  });
});

describe("PictureRenderer — HEIC", () => {
  const saved = process.env.OMNESIS_HEIF_CONVERT_BIN;
  afterEach(() => {
    if (saved === undefined) delete process.env.OMNESIS_HEIF_CONVERT_BIN;
    else process.env.OMNESIS_HEIF_CONVERT_BIN = saved;
  });

  test("is converted by the platform's tool, then made small like any other", async () => {
    delete process.env.OMNESIS_HEIF_CONVERT_BIN;
    const jpeg = await halves(1600, 1200).jpeg().toBuffer();
    const calls: { command: string; args: string[] }[] = [];
    const runTool: PictureToolRunner = async (command, args) => {
      calls.push({ command, args });
      const output = args.at(-1)!;
      // Several images in one file: libheif numbers what it writes.
      writeFileSync(command === "sips" ? output : output.replace(/\.jpg$/, "-1.jpg"), jpeg);
    };
    for (const platform of ["darwin", "linux"] as const) {
      const rendering = await renderer({ platform, runTool }).render(heicHeader(1600, 1200));
      expect(copyOf(rendering)).toMatchObject({ width: 768, height: 576 });
    }
    expect(calls.map((call) => call.command)).toEqual(["sips", "heif-convert"]);
  });

  test("is not turned again by the orientation tag the tool leaves on upright pixels", async () => {
    const upright = await halves(1600, 1200).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const runTool: PictureToolRunner = async (_command, args) =>
      writeFileSync(args.at(-1)!, upright);
    const rendering = await renderer({ platform: "linux", runTool }).render(heicHeader(1600, 1200));
    expect(rendering).toMatchObject({ shape: { width: 1600, height: 1200 } });
    expect(copyOf(rendering)).toMatchObject({ width: 768, height: 576 });
  });

  test("has no copy where the tool is missing, which is not the picture's fault", async () => {
    let runs = 0;
    const without = renderer({
      platform: "linux",
      runTool: () => {
        runs++;
        return Promise.reject(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
      },
    });
    expect(await without.render(heicHeader(800, 600))).toEqual({ kind: "unavailable" });
    expect(await without.render(heicHeader(800, 600))).toEqual({ kind: "unavailable" });
    expect(runs).toBe(1);
  });

  test("is undecodable when the tool cannot read it, or it declares too many pixels", async () => {
    let runs = 0;
    const failing = renderer({
      platform: "linux",
      runTool: () => {
        runs++;
        return Promise.reject(new Error("invalid input"));
      },
    });
    expect(await failing.render(heicHeader(800, 600))).toEqual({ kind: "undecodable" });
    expect(await failing.render(heicHeader(40_000, 40_000))).toEqual({ kind: "undecodable" });
    // The size is found wherever the header is, here behind a megabyte of picture.
    expect(await failing.render(heicHeader(40_000, 40_000, 1024 * 1024))).toEqual({
      kind: "undecodable",
    });
    expect(runs).toBe(1);
  });

  test("a tool that ran out of time is worth another try", async () => {
    const slow = renderer({
      platform: "linux",
      runTool: () => Promise.reject(new PictureTimeoutError("too slow")),
    });
    await expect(slow.render(heicHeader(800, 600))).rejects.toThrow(PictureTimeoutError);
  });

  test("is not converted on Windows, where the tool cannot be limited", async () => {
    let runs = 0;
    const windows = renderer({
      platform: "win32",
      runTool: () => {
        runs++;
        return Promise.resolve();
      },
    });
    expect(await windows.render(heicHeader(800, 600))).toEqual({ kind: "unavailable" });
    expect(runs).toBe(0);
  });

  describe("the tool", () => {
    let dir: string;
    /**
     * A stand-in for the tool, run by this Node: it allocates, writes or
     * hangs as told, and exits with its own code when an allocation or a
     * write is refused, so a refusal is told apart from any other failure.
     */
    let tool: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "omnesis-picture-tool-"));
      tool = join(dir, "tool.mjs");
      writeFileSync(
        tool,
        `import { openSync, writeSync } from "node:fs";
const [mode, arg] = process.argv.slice(2);
if (mode === "allocate") {
  try {
    Buffer.alloc(Number(arg)).fill(1);
  } catch {
    process.exit(${ALLOCATION_REFUSED});
  }
} else if (mode === "write") {
  const fd = openSync(arg, "w");
  writeSync(fd, "done");
} else if (mode === "write-forever") {
  const fd = openSync(arg, "w");
  const chunk = Buffer.alloc(1024 * 1024);
  try {
    for (;;) writeSync(fd, chunk);
  } catch {
    process.exit(${WRITE_REFUSED});
  }
} else if (mode === "hang") {
  setInterval(() => {}, 1000);
}
`,
      );
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    const run = (args: string[], timeoutMs = 20_000) =>
      runPictureTool(process.execPath, [tool, ...args], timeoutMs);

    // macOS has no working address-space limit; sips runs there without one.
    describe.runIf(process.platform !== "darwin" && process.platform !== "win32")(
      "its limits",
      () => {
        test("its memory is bounded", async () => {
          await run(["allocate", String(64 * 1024 * 1024)]);
          await expect(run(["allocate", String(3 * 1024 * 1024 * 1024)])).rejects.toMatchObject({
            code: ALLOCATION_REFUSED,
          });
        });

        test("one that writes without end is stopped, and an ordinary one is not", async () => {
          const file = join(dir, "out.jpg");
          await expect(run(["write-forever", file])).rejects.toMatchObject({
            code: WRITE_REFUSED,
          });
          expect(statSync(file).size).toBeLessThanOrEqual(64 * 1024 * 1024);
          const other = join(dir, "other.jpg");
          await run(["write", other]);
          expect(existsSync(other)).toBe(true);
        });
      },
    );

    test.skipIf(process.platform === "win32")(
      "one that never ends is killed at the deadline, and a missing one is told apart",
      async () => {
        await expect(run(["hang"], 200)).rejects.toThrow(PictureTimeoutError);
        await expect(runPictureTool("no-such-picture-tool", [], 5000)).rejects.toMatchObject({
          code: "ENOENT",
        });
      },
    );

    test.runIf(process.platform === "win32")(
      "is never started on Windows, where it cannot be limited",
      async () => {
        const file = join(dir, "out.jpg");
        await expect(run(["write", file])).rejects.toThrow(NO_LIMITED_TOOL_ON_WINDOWS);
        expect(existsSync(file)).toBe(false);
      },
    );
  });

  const hasTool = (() => {
    try {
      execFileSync("heif-convert", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  // The same container around AV1, which the tool also reads: sharp can write
  // that one, and nothing here writes HEVC.
  test.skipIf(!hasTool)("goes through the installed libheif tool", async () => {
    const file = await halves(1000, 600).avif().toBuffer();
    file.write("heic", 8, "latin1");
    expect(sniffPicture(file)).toBe("heic");
    const copy = copyOf(await renderer({ platform: "linux" }).render(file));
    expect(copy).toMatchObject({ width: 768, height: 461 });
    expect((await pixel(copy.bytes, 100, 200)).r).toBeGreaterThan(150);
  });
});
