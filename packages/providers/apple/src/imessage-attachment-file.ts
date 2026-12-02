// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createReadStream } from "node:fs";
import { readBoundedStreamBytes } from "@omnesis/source-sdk";

/** Bound actual bytes, including a file that grows after its metadata was read. */
export async function readIMessageAttachment(
  filePath: string,
  maxBytes: number,
): Promise<Uint8Array | null> {
  return readBoundedStreamBytes(createReadStream(filePath, { highWaterMark: 64 * 1024 }), maxBytes);
}
