// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readBoundedStreamBytes } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";

/** Bound a streamed SDK response, or a response an SDK adapter already buffered. */
export async function readGoogleDownload(
  data: unknown,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (data && typeof data === "object" && Symbol.asyncIterator in data) {
    try {
      return await readBoundedStreamBytes(data as AsyncIterable<Uint8Array>, maxBytes);
    } catch (error) {
      // Response headers already arrived; a body failure must still retry
      // the page rather than advancing past an unread document.
      throw new SyncError("network", "Google download stream did not finish", { cause: error });
    }
  }
  if (typeof data === "string") {
    return Buffer.byteLength(data, "utf8") > maxBytes ? null : Buffer.from(data, "utf8");
  }
  if (data instanceof Uint8Array) return data.byteLength > maxBytes ? null : data;
  if (data instanceof ArrayBuffer) return data.byteLength > maxBytes ? null : new Uint8Array(data);
  throw new Error("Google download returned an unsupported response body");
}
