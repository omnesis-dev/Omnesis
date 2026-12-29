// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import sharp from "sharp";
import { expect, test } from "vitest";
import { loadPicturePixelReader } from "./picture-pixels.js";

const RED = { r: 255, g: 0, b: 0, alpha: 1 };
const solid = (width: number, height: number, background = RED) =>
  sharp({ create: { width, height, channels: 4, background } });

test("reads a picture as rows of red, green and blue", async () => {
  const read = (await loadPicturePixelReader())!;
  const pixels = (await read(await solid(3, 2).png().toBuffer()))!;
  expect(pixels).toMatchObject({ width: 3, height: 2 });
  expect([...pixels.rgb]).toEqual(Array.from({ length: 6 }, () => [255, 0, 0]).flat());
});

test("a picture in grey, or with see-through parts, comes out in three colours on white", async () => {
  const read = (await loadPicturePixelReader())!;
  const grey = (await read(await solid(2, 2).greyscale().jpeg().toBuffer()))!;
  expect(grey.rgb).toHaveLength(12);
  const clear = (await read(
    await solid(1, 1, { ...RED, alpha: 0 })
      .png()
      .toBuffer(),
  ))!;
  expect([...clear.rgb]).toEqual([255, 255, 255]);
});

test("bytes that are no picture give null", async () => {
  const read = (await loadPicturePixelReader())!;
  expect(await read(Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]))).toBeNull();
});
