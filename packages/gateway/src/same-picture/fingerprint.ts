// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether two small copies show the same picture, although one was made
 * smaller, compressed again or had its tones adjusted on the way.
 *
 * It is answered in two steps. A 256-bit hash of the picture's broad shapes
 * finds candidates among every picture kept: a copy differs in a few bits, an
 * unrelated picture in about half. The hash alone would also accept two shots
 * of one scene or two pages of one form, so a candidate is then compared part
 * by part, and must agree everywhere:
 *
 *  - each part must hold the same pattern, whatever its brightness and
 *    contrast: phones and chat apps change those, part by part;
 *  - what is left over must be spread over the picture, as compression leaves
 *    it, and not gathered in one place, as a changed line of text does;
 *  - the colours must agree, so the same object in another colour is another
 *    picture.
 *
 * The limits were chosen on photographs resized to 240 pixels and compressed
 * twice (99% recognised) against the same photographs cropped by 1%, with an
 * object replaced, and pages of text with one line changed (none accepted).
 */

import type { PicturePixels } from "@omnesis/attachments";

/** Changed whenever a stored hash would no longer be comparable with a new one. */
export const FINGERPRINT_VERSION = 1;

/** Side of the brightness map everything is computed from. */
const SIDE = 64;
/** Side of the coarser colour maps. */
const COLOUR_SIDE = 16;
/** Lowest frequencies kept, in each direction. */
const FREQUENCIES = 16;
const HASH_WORDS = (FREQUENCIES * FREQUENCIES) / 32;

/** Bits two copies' hashes may differ in, of 256. */
const MAX_HASH_DISTANCE = 32;
/** How much the proportions may differ, as the logarithm of their ratio. */
const MAX_SHAPE_DIFFERENCE = 0.03;
/** Below this spread of brightness a picture is blank, and every blank looks alike. */
const MIN_CONTRAST = 6;
/** Correlation required of the least alike part, for small parts and larger ones. */
const PARTS = [
  { size: 8, minCorrelation: 0.8 },
  { size: 16, minCorrelation: 0.95 },
] as const;
/** Brightness variance too faint to tell a pattern from compression noise. */
const NOISE_VARIANCE = 16;
/** How far the worst part's left-over difference may exceed the average part's. */
const MAX_CONCENTRATION = 10;
/** An average so small that dividing by it would make noise look concentrated. */
const MIN_AVERAGE_RESIDUAL = 0.5;
/** Contrast change allowed for within a part. */
const MAX_GAIN = 1.5;
const MAX_COLOUR_DIFFERENCE = 12;

export interface PictureHash {
  words: Uint32Array;
  /** Width over height. */
  shape: number;
}

/** What two pictures are compared by; too large to keep for every one. */
export interface PictureDetail extends PictureHash {
  brightness: Float32Array;
  blue: Float32Array;
  red: Float32Array;
}

/** Read a picture's fingerprint, or null when it is too plain to recognise. */
export function readPicture({ rgb, width, height }: PicturePixels): PictureDetail | null {
  const count = width * height;
  const brightness = new Float32Array(count);
  const blue = new Float32Array(count);
  const red = new Float32Array(count);
  for (let i = 0, at = 0; i < count; i++, at += 3) {
    const y = 0.299 * rgb[at]! + 0.587 * rgb[at + 1]! + 0.114 * rgb[at + 2]!;
    brightness[i] = y;
    blue[i] = 0.564 * (rgb[at + 2]! - y);
    red[i] = 0.713 * (rgb[at]! - y);
  }
  const small = shrink(brightness, width, height, SIDE);
  if (contrast(small) < MIN_CONTRAST) return null;
  return {
    words: hash(small),
    shape: width / height,
    brightness: small,
    blue: shrink(blue, width, height, COLOUR_SIDE),
    red: shrink(red, width, height, COLOUR_SIDE),
  };
}

/** How far apart two hashes are, or null when they cannot be of one picture. */
export function hashDistance(a: PictureHash, b: PictureHash): number | null {
  if (Math.abs(Math.log(a.shape / b.shape)) > MAX_SHAPE_DIFFERENCE) return null;
  let bits = 0;
  for (let i = 0; i < HASH_WORDS; i++) bits += bitCount(a.words[i]! ^ b.words[i]!);
  return bits <= MAX_HASH_DISTANCE ? bits : null;
}

/** Whether two candidates agree in every part. */
export function samePicture(a: PictureDetail, b: PictureDetail): boolean {
  for (let i = 0; i < a.blue.length; i++) {
    if (Math.hypot(a.blue[i]! - b.blue[i]!, a.red[i]! - b.red[i]!) > MAX_COLOUR_DIFFERENCE) {
      return false;
    }
  }
  for (const { size, minCorrelation } of PARTS) {
    let worst = [0, 0];
    let total = [0, 0];
    let parts = 0;
    for (const part of comparedParts(a.brightness, b.brightness, size)) {
      const alike =
        (part.together + NOISE_VARIANCE) / (Math.sqrt(part.a * part.b) + NOISE_VARIANCE);
      if (alike < minCorrelation) return false;
      const left = [
        residual(part.a, part.b, part.together),
        residual(part.b, part.a, part.together),
      ];
      worst = worst.map((value, i) => Math.max(value, left[i]!));
      total = total.map((value, i) => value + left[i]!);
      parts += 1;
    }
    if (size !== PARTS[0].size) continue;
    const average = Math.max(MIN_AVERAGE_RESIDUAL, Math.max(...total) / parts);
    if (Math.max(...worst) / average > MAX_CONCENTRATION) return false;
  }
  return true;
}

export function packHash(words: Uint32Array): Buffer {
  return Buffer.from(words.buffer, words.byteOffset, words.byteLength);
}

export function unpackHash(blob: Buffer): Uint32Array {
  return new Uint32Array(Uint8Array.from(blob).buffer);
}

/** The variances of each half-overlapping square part of two maps, and how they vary together. */
function* comparedParts(
  a: Float32Array,
  b: Float32Array,
  size: number,
): Generator<{ a: number; b: number; together: number }> {
  const count = size * size;
  for (let top = 0; top + size <= SIDE; top += size / 2) {
    for (let left = 0; left + size <= SIDE; left += size / 2) {
      let sumA = 0;
      let sumB = 0;
      let squaresA = 0;
      let squaresB = 0;
      let products = 0;
      for (let y = top; y < top + size; y++) {
        for (let at = y * SIDE + left, end = at + size; at < end; at++) {
          const p = a[at]!;
          const q = b[at]!;
          sumA += p;
          sumB += q;
          squaresA += p * p;
          squaresB += q * q;
          products += p * q;
        }
      }
      yield {
        a: Math.max(0, squaresA / count - (sumA / count) ** 2),
        b: Math.max(0, squaresB / count - (sumB / count) ** 2),
        together: products / count - (sumA / count) * (sumB / count),
      };
    }
  }
}

/** What of `a` its best match in `b` does not explain, once contrast is allowed for. */
function residual(a: number, b: number, together: number): number {
  const gain = Math.min(MAX_GAIN, Math.max(1 / MAX_GAIN, b === 0 ? 1 : together / b));
  return Math.sqrt(Math.max(0, a - 2 * gain * together + gain * gain * b));
}

/** Average `map` over a `side` by `side` grid, counting the pixels a cell cuts by their share. */
function shrink(map: Float32Array, width: number, height: number, side: number): Float32Array {
  const rows = new Float64Array(side * height);
  for (let y = 0; y < height; y++) {
    for (let cell = 0; cell < side; cell++) {
      rows[y * side + cell] = average((x) => map[y * width + x]!, cell, side, width);
    }
  }
  const out = new Float32Array(side * side);
  for (let row = 0; row < side; row++) {
    for (let cell = 0; cell < side; cell++) {
      out[row * side + cell] = average((y) => rows[y * side + cell]!, row, side, height);
    }
  }
  return out;
}

function average(at: (i: number) => number, cell: number, cells: number, length: number): number {
  const from = (cell * length) / cells;
  const to = ((cell + 1) * length) / cells;
  let sum = 0;
  for (let i = Math.floor(from); i < Math.min(length, Math.ceil(to)); i++) {
    sum += at(i) * (Math.min(to, i + 1) - Math.max(from, i));
  }
  return sum / (to - from);
}

function contrast(map: Float32Array): number {
  let sum = 0;
  let squares = 0;
  for (const value of map) {
    sum += value;
    squares += value * value;
  }
  return Math.sqrt(Math.max(0, squares / map.length - (sum / map.length) ** 2));
}

const COSINES = Array.from({ length: FREQUENCIES }, (_, k) =>
  Float64Array.from({ length: SIDE }, (_, x) =>
    Math.cos(((2 * x + 1) * (k + 1) * Math.PI) / (2 * SIDE)),
  ),
);

/** One bit per low frequency of the picture: whether it is stronger than the median one. */
function hash(map: Float32Array): Uint32Array {
  const strengths: number[] = [];
  const rows = COSINES.map((cosine) =>
    Float64Array.from({ length: SIDE }, (_, y) => {
      let sum = 0;
      for (let x = 0; x < SIDE; x++) sum += map[y * SIDE + x]! * cosine[x]!;
      return sum;
    }),
  );
  for (const vertical of COSINES) {
    for (const row of rows) {
      let sum = 0;
      for (let y = 0; y < SIDE; y++) sum += row[y]! * vertical[y]!;
      strengths.push(sum);
    }
  }
  const sorted = [...strengths].sort((a, b) => a - b);
  const median = (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
  const words = new Uint32Array(HASH_WORDS);
  strengths.forEach((strength, i) => {
    if (strength > median) words[i >> 5]! |= 1 << (i & 31);
  });
  return words;
}

function bitCount(value: number): number {
  let v = value - ((value >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
