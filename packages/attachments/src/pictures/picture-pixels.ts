// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pixels of a small copy the gateway keeps, for code that compares
 * pictures. `sharp` is loaded on the first one, as in `picture-renderer.ts`,
 * and decodes on libvips' own threads.
 */

/** A small copy never has more; anything larger is refused from its header. */
const MAX_PIXELS = 4096 * 4096;
const DECODE_TIMEOUT_SECONDS = 20;

/** Red, green and blue bytes, row by row from the top left. */
export interface PicturePixels {
  rgb: Uint8Array;
  width: number;
  height: number;
}

/** Decodes a small copy; null when its bytes are not a picture. */
export type PicturePixelReader = (bytes: Uint8Array) => Promise<PicturePixels | null>;

/** The decoder, or null where its native library is not installed. */
export async function loadPicturePixelReader(): Promise<PicturePixelReader | null> {
  let sharp: typeof import("sharp").default;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    return null;
  }
  return async (bytes) => {
    try {
      const { data, info } = await sharp(bytes, { limitInputPixels: MAX_PIXELS, pages: 1 })
        .timeout({ seconds: DECODE_TIMEOUT_SECONDS })
        .flatten({ background: "#ffffff" })
        .toColourspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
      return info.channels === 3 ? { rgb: data, width: info.width, height: info.height } : null;
    } catch {
      return null;
    }
  };
}
