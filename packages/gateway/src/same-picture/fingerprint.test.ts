// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import sharp from "sharp";
import { beforeAll, describe, expect, test } from "vitest";
import { loadPicturePixelReader, type PicturePixelReader } from "@omnesis/attachments";
import { drawScene, sentOn } from "../testing/drawn-pictures.js";
import {
  hashDistance,
  packHash,
  readPicture,
  samePicture,
  unpackHash,
  type PictureDetail,
} from "./fingerprint.js";

let read: PicturePixelReader;
let scene: Buffer;

beforeAll(async () => {
  read = (await loadPicturePixelReader())!;
  scene = await drawScene(1);
});

const detail = async (picture: Buffer): Promise<PictureDetail | null> =>
  readPicture((await read(picture))!);

async function same(a: Buffer, b: Buffer): Promise<boolean> {
  const [x, y] = [(await detail(a))!, (await detail(b))!];
  expect(samePicture(x, y)).toBe(samePicture(y, x));
  return hashDistance(x, y) !== null && samePicture(x, y);
}

/** Lines of small black bars on white: a page of text, as far as shapes go. */
function page(changedLine = -1): Promise<Buffer> {
  const bars = Array.from({ length: 24 * 14 }, (_, i) => {
    const [line, word] = [Math.floor(i / 14), i % 14];
    const width = 12 + ((i * (line === changedLine ? 23 : 7)) % 29);
    return `<rect x="${40 + word * 48}" y="${40 + line * 30}" width="${width}" height="14"/>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="800">
    <rect width="768" height="800" fill="white"/>${bars.join("")}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

describe("a copy of a picture", () => {
  test.each([
    ["half the size", (p: Buffer) => sentOn(p, 384, 80)],
    ["a third of the size and strongly compressed", (p: Buffer) => sentOn(p, 256, 35)],
    ["sent on twice", async (p: Buffer) => sentOn(await sentOn(p), 320, 60)],
    ["saved in another format", (p: Buffer) => sharp(p).webp({ quality: 70 }).toBuffer()],
    ["a little brighter", (p: Buffer) => sharp(p).linear(0.95, 12).jpeg().toBuffer()],
  ])("%s is the same picture", async (_, change) => {
    expect(await same(scene, await change(scene))).toBe(true);
  });

  test("a page of text is recognised in a smaller copy", async () => {
    const text = await page();
    expect(await same(text, await sentOn(text, 420, 60))).toBe(true);
  });
});

describe("another picture", () => {
  test.each<[string, (picture: Buffer) => Promise<Buffer>]>([
    [
      "cropped",
      (p) => sharp(p).extract({ left: 30, top: 22, width: 708, height: 532 }).jpeg().toBuffer(),
    ],
    ["mirrored", (p) => sharp(p).flop().jpeg().toBuffer()],
    ["in other colours", (p) => sharp(p).modulate({ hue: 60 }).jpeg().toBuffer()],
    ["with something drawn on it", () => drawScene(1, `<circle cx="380" cy="290" r="34"/>`)],
    ["in other proportions", (p) => sharp(p).resize(768, 480, { fit: "fill" }).jpeg().toBuffer()],
  ])("a picture %s is not the same one", async (_, change) => {
    expect(await same(scene, await change(scene))).toBe(false);
  });

  test("a page with one line changed is another page", async () => {
    expect(await same(await page(), await page(11))).toBe(false);
  });

  test("no two of many scenes are taken for one", async () => {
    const scenes = await Promise.all(
      Array.from({ length: 40 }, async (_, i) => (await detail(await drawScene(i + 1)))!),
    );
    const alike = scenes.flatMap((a, i) =>
      scenes.slice(i + 1).filter((b) => hashDistance(a, b) !== null && samePicture(a, b)),
    );
    expect(alike).toEqual([]);
  });
});

test("a blank picture has no fingerprint, since every blank looks alike", async () => {
  const blank = await sharp({
    create: { width: 300, height: 200, channels: 3, background: "#e8e6e1" },
  })
    .jpeg()
    .toBuffer();
  expect(await detail(blank)).toBeNull();
});

test("a hash survives being stored", async () => {
  const { words } = (await detail(scene))!;
  // A blob read from a database need not start at a multiple of four bytes.
  const stored = Buffer.concat([Buffer.from([7]), packHash(words)]).subarray(1);
  expect(unpackHash(stored)).toEqual(words);
});
