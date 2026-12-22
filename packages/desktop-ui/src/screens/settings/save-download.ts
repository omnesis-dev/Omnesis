// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage } from "node:http";

/**
 * Writes a download to the place the owner chose. The file appears there only once all of it has
 * arrived; a copy that was stopped or failed leaves nothing behind, and leaves alone whatever the
 * owner had there.
 */
export async function saveDownload(
  response: IncomingMessage,
  destination: string,
  signal: AbortSignal,
  received: (bytes: number) => void,
): Promise<void> {
  const partial = `${destination}.${randomUUID().slice(0, 8)}.part`;
  const length = Number(response.headers["content-length"] ?? Number.NaN);
  let bytes = 0;
  try {
    const file = await open(partial, "wx", 0o600);
    try {
      await pipeline(
        response,
        new Transform({
          transform(chunk: Buffer, _encoding, next) {
            bytes += chunk.length;
            received(bytes);
            next(null, chunk);
          },
        }),
        file.createWriteStream({ autoClose: false }),
        { signal },
      );
      if (bytes === 0 || (!Number.isNaN(length) && bytes !== length)) {
        throw new Error("The copy is not complete.");
      }
      await file.sync();
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    await rename(partial, destination);
  } catch (error) {
    response.destroy();
    await unlink(partial).catch(() => {});
    throw error;
  }
}
