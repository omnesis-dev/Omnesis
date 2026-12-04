// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

function checkLimit(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("Content byte limit must be a non-negative safe integer");
  }
}

/**
 * Read actual bytes up to the limit, independent of advertised sizes. An
 * oversized stream is closed through its iterator before returning null.
 */
export async function readBoundedStreamBytes(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | null> {
  checkLimit(maxBytes);
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of body) {
    length += chunk.byteLength;
    if (length > maxBytes) return null;
    chunks.push(new Uint8Array(chunk));
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Count the response's decoded body bytes and cancel downloads past the limit. */
export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  checkLimit(maxBytes);
  if (!response.body) return new Uint8Array(0);
  const body = response.body;
  async function* chunks() {
    const reader = body.getReader();
    let ended = false;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) {
          ended = true;
          return;
        }
        yield next.value;
      }
    } finally {
      try {
        if (!ended) await reader.cancel();
      } finally {
        reader.releaseLock();
      }
    }
  }
  return readBoundedStreamBytes(chunks(), maxBytes);
}

/** Decode base64 or base64url without allocating an oversized decoded buffer. */
export function decodeBoundedBase64(data: string, maxBytes: number): Uint8Array | null {
  checkLimit(maxBytes);
  const normalized = data.replace(/\s/g, "");
  const padding = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0;
  if (Math.floor((normalized.length * 3) / 4) - padding > maxBytes) return null;
  const bytes = Buffer.from(normalized, "base64");
  return bytes.byteLength > maxBytes ? null : bytes;
}
