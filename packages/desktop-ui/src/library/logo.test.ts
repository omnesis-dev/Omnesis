// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fillsSquare } from "./logo.js";

const SIDE = 40;

function chunk(name: string, body: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  return Buffer.concat([size, Buffer.from(name, "latin1"), body, Buffer.alloc(4)]);
}

/** A picture in one colour, opaque where the drawing says so, with every line packed one way. */
function png(drawn: (x: number, y: number) => boolean, filter = 0, type = 6): Buffer {
  const channels = type === 6 ? 4 : 3;
  const stride = SIDE * channels;
  const plain = Buffer.alloc(stride * SIDE);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const pixel = [40 + x, 90 + y, 200, drawn(x, y) ? 255 : 0].slice(0, channels);
      plain.set(pixel, y * stride + x * channels);
    }
  }
  const lines = Buffer.alloc((stride + 1) * SIDE);
  for (let y = 0; y < SIDE; y++) {
    lines[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? plain[at - channels]! : 0;
      const up = y > 0 ? plain[at - stride]! : 0;
      const corner = x >= channels && y > 0 ? plain[at - stride - channels]! : 0;
      const nearest = [left, up, corner].reduce((best, value) =>
        Math.abs(left + up - corner - value) < Math.abs(left + up - corner - best) ? value : best,
      );
      const guess = [0, left, up, (left + up) >> 1, nearest][filter]!;
      lines[y * (stride + 1) + 1 + x] = plain[at]! - guess;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIDE, 0);
  header.writeUInt32BE(SIDE, 4);
  header.set([8, type], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(lines)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const cut = (x: number, y: number): number => Math.min(x, SIDE - 1 - x) + Math.min(y, SIDE - 1 - y);
const rounded = (x: number, y: number): boolean => cut(x, y) >= 6;
const disc = (x: number, y: number): boolean => Math.hypot(x - 19.5, y - 19.5) <= 20;
const small = (x: number, y: number): boolean => Math.abs(x - 20) < 9 && Math.abs(y - 20) < 9;

const svg = (body: string, root = 'viewBox="0 0 24 24"'): Buffer =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${root}>${body}</svg>`);

describe("a logo's own square", () => {
  it.each([0, 1, 2, 3, 4])("is seen in a picture whose lines are packed with filter %i", (way) => {
    expect(fillsSquare("image/png", png(rounded, way))).toBe(true);
    expect(fillsSquare("image/png", png(disc, way))).toBe(false);
  });

  it("is not a small mark in the middle, nor an empty picture", () => {
    expect(fillsSquare("image/png", png(small))).toBe(false);
    expect(
      fillsSquare(
        "image/png",
        png(() => false),
      ),
    ).toBe(false);
  });

  it("is any picture without transparency", () => {
    expect(fillsSquare("image/png", png(rounded, 0, 2))).toBe(true);
    expect(fillsSquare("image/jpeg", new Uint8Array())).toBe(true);
  });

  it("is a drawing's first shape when that covers the canvas", () => {
    const glyph = '<path d="M5 7h14" fill="#fff"/>';
    expect(fillsSquare("image/svg+xml", svg(glyph))).toBe(false);
    expect(fillsSquare("image/svg+xml", svg(`<rect width="24" height="24" rx="5"/>${glyph}`))).toBe(
      true,
    );
    expect(
      fillsSquare(
        "image/svg+xml",
        svg('<rect width="100%" height="100%"/>', 'width="8" height="8"'),
      ),
    ).toBe(true);
    for (const rect of [
      '<rect width="24" height="24" fill="none"/>',
      '<rect width="10" height="24"/>',
      '<defs><rect width="24" height="24"/></defs>',
    ]) {
      expect(fillsSquare("image/svg+xml", svg(`${rect}${glyph}`))).toBe(false);
    }
  });

  it("is not claimed for an image that cannot be read", () => {
    expect(fillsSquare("image/png", png(rounded).subarray(0, 60))).toBe(false);
    expect(fillsSquare("image/png", new Uint8Array([1, 2, 3]))).toBe(false);
    expect(fillsSquare("image/webp", png(rounded))).toBe(false);
  });
});
