// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Pictures drawn from a number, for tests that compare pictures. */

import sharp from "sharp";

/** A repeatable sequence of numbers from 0 to 1. */
function sequence(seed: number): () => number {
  let state = seed * 2_654_435_761;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A scene of coloured shapes, 768 by 576; `extra` is drawn over it. */
export function drawScene(seed: number, extra = ""): Promise<Buffer> {
  const next = sequence(seed);
  const colour = () =>
    `rgb(${[next(), next(), next()].map((part) => Math.round(part * 255)).join(",")})`;
  const shapes = Array.from({ length: 40 }, (_, i) => {
    const [x, y, size] = [next() * 768, next() * 576, 30 + next() * 110];
    return i % 2 === 0
      ? `<circle cx="${x}" cy="${y}" r="${size / 2}" fill="${colour()}"/>`
      : `<rect x="${x}" y="${y}" width="${size}" height="${size * 0.7}" fill="${colour()}"/>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="768" height="576">
    <rect width="768" height="576" fill="${colour()}"/>${shapes.join("")}${extra}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

/** The picture as a chat app would send it on: smaller, and compressed again. */
export function sentOn(picture: Buffer, width = 480, quality = 55): Promise<Buffer> {
  return sharp(picture).resize({ width }).jpeg({ quality }).toBuffer();
}
