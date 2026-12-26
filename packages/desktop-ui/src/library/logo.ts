// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { inflateSync } from "node:zlib";

/** Channels of each PNG colour type that is read. */
const PNG_CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const LARGEST_SIDE = 2048;

const OPAQUE = 200;
const SPAN = 0.85;
const FILL = 0.9;

/** Whether a logo is a picture with a filled square of its own, instead of a sign on nothing. */
export function fillsSquare(mime: string, data: Uint8Array): boolean {
  try {
    if (mime === "image/jpeg") return true;
    if (mime === "image/png") return pngFills(Buffer.from(data));
    if (mime === "image/svg+xml") return svgFills(Buffer.from(data).toString("utf8"));
  } catch {
    // An image that cannot be read stands on a square like any other sign.
  }
  return false;
}

function pngFills(data: Buffer): boolean {
  if (!data.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  const depth = data[24];
  const type = data[25]!;
  const channels = PNG_CHANNELS[type];
  if (!channels || width === 0 || height === 0) return false;

  const packed: Buffer[] = [];
  let transparency: Buffer | undefined;
  for (let at = 8; at + 8 <= data.length;) {
    const size = data.readUInt32BE(at);
    const name = data.toString("latin1", at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + size);
    if (name === "IDAT") packed.push(body);
    if (name === "tRNS") transparency = body;
    at += size + 12;
  }
  const hasAlpha = type === 4 || type === 6;
  if (!hasAlpha && !transparency) return true;
  if (!hasAlpha && type !== 3) return false;
  const interlaced = data[28] !== 0;
  if (depth !== 8 || interlaced || Math.max(width, height) > LARGEST_SIDE) return false;

  const stride = width * channels;
  const pixels = unfiltered(
    inflateSync(Buffer.concat(packed), { maxOutputLength: (stride + 1) * height }),
    stride,
    channels,
  );
  const alphaAt = (x: number, y: number): number =>
    type === 3
      ? (transparency![pixels[y * stride + x]!] ?? 255)
      : pixels[y * stride + (x + 1) * channels - 1]!;
  return opaqueSquare(width, height, alphaAt);
}

/** The bytes of the picture's lines, without the filter that each was packed with. */
function unfiltered(raw: Buffer, stride: number, step: number): Buffer {
  const height = Math.floor(raw.length / (stride + 1));
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= step ? out[at - step]! : 0;
      const up = y > 0 ? out[at - stride]! : 0;
      const corner = x >= step && y > 0 ? out[at - stride - step]! : 0;
      const guess =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, corner)
                : 0;
      out[at] = raw[y * (stride + 1) + 1 + x]! + guess;
    }
  }
  return out;
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [byLeft, byUp, byCorner] = [left, up, corner].map((value) => Math.abs(guess - value)) as [
    number,
    number,
    number,
  ];
  if (byLeft <= byUp && byLeft <= byCorner) return left;
  return byUp <= byCorner ? up : corner;
}

/** A square with round corners fills almost all of its box; a disc fills less than four fifths. */
function opaqueSquare(
  width: number,
  height: number,
  alphaAt: (x: number, y: number) => number,
): boolean {
  let [left, top, right, bottom, count] = [width, height, -1, -1, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alphaAt(x, y) <= OPAQUE) continue;
      count++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  const across = right - left + 1;
  const down = bottom - top + 1;
  return across >= SPAN * width && down >= SPAN * height && count >= FILL * across * down;
}

const SHAPE = /<(?:rect|path|circle|ellipse|polygon|g|image|use|text)\b[^>]*>/;

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];

/** Whether a drawing begins with a filled rectangle over the whole of its canvas. */
function svgFills(svg: string): boolean {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  const first = SHAPE.exec(svg.replace(/<defs\b.*?<\/defs>/gs, ""))?.[0];
  if (!root || !first?.startsWith("<rect") || attribute(first, "fill") === "none") return false;
  const box = attribute(root, "viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const [width, height] = box
    ? [box[2], box[3]]
    : ["width", "height"].map((name) => Number.parseFloat(attribute(root, name) ?? ""));
  if (!width || !height) return false;
  const covers = (name: string, whole: number): boolean => {
    const value = attribute(first, name) ?? "";
    const size = Number.parseFloat(value) * (value.endsWith("%") ? whole / 100 : 1);
    return size >= FILL * whole;
  };
  return covers("width", width) && covers("height", height);
}
