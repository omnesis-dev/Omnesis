// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import {
  decodeBoundedBase64,
  readBoundedResponseBytes,
  readBoundedStreamBytes,
} from "./bounded-content.js";

describe("actual content byte bounds", () => {
  test("a chunked response cannot evade the limit with small size metadata", async () => {
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.enqueue(new Uint8Array([3, 4]));
        },
        cancel,
      }),
      { headers: { "Content-Length": "1" } },
    );
    expect(await readBoundedResponseBytes(response, 3)).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body!.locked).toBe(false);
  });

  test("an exact-bound response retains every byte, and a null body is empty", async () => {
    expect(await readBoundedResponseBytes(new Response(new Uint8Array([1, 2, 3])), 3)).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(await readBoundedResponseBytes(new Response(null), 0)).toEqual(new Uint8Array(0));
  });

  test("closing an oversized iterable also destroys a Node download stream", async () => {
    const body = Readable.from([Buffer.alloc(2), Buffer.alloc(2), Buffer.alloc(2)]);
    expect(await readBoundedStreamBytes(body, 3)).toBeNull();
    expect(body.destroyed).toBe(true);
  });

  test("transport errors reject rather than becoming empty successful content", async () => {
    const failure = new Error("synthetic interrupted download");
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(failure);
        },
      }),
    );
    await expect(readBoundedResponseBytes(response, 10)).rejects.toBe(failure);
  });

  test("retains bytes when a producer reuses its chunk buffer", async () => {
    async function* chunks() {
      const chunk = new Uint8Array([1]);
      yield chunk;
      chunk[0] = 2;
      yield chunk;
    }
    expect(await readBoundedStreamBytes(chunks(), 2)).toEqual(new Uint8Array([1, 2]));
  });

  test.each([1, 2, 3, 4, 5])(
    "base64 and base64url respect exact boundaries for %i bytes",
    (length) => {
      const bytes = Buffer.alloc(length, 255);
      for (const encoding of ["base64", "base64url"] as const) {
        const text = bytes.toString(encoding);
        expect(decodeBoundedBase64(` \n${text}\r\n`, length)).toEqual(bytes);
        expect(decodeBoundedBase64(text, length - 1)).toBeNull();
      }
    },
  );

  test("rejects oversized base64 before decoding it", () => {
    const from = vi.spyOn(Buffer, "from");
    try {
      expect(decodeBoundedBase64("AAAA".repeat(1000), 100)).toBeNull();
      expect(from).not.toHaveBeenCalled();
    } finally {
      from.mockRestore();
    }
  });
});
