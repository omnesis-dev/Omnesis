// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { readGoogleDownload } from "./download-response.js";

describe("readGoogleDownload", () => {
  test("body failures retain retry semantics after response headers have arrived", async () => {
    async function* chunks() {
      yield Buffer.from("partial");
      throw new Error("body stopped");
    }
    await expect(readGoogleDownload(chunks(), 100)).rejects.toMatchObject({ kind: "network" });
  });
  test("cancels an actual stream immediately after its bytes exceed the cap", async () => {
    let closed = false;
    let reads = 0;
    async function* chunks() {
      try {
        while (true) {
          reads++;
          yield new Uint8Array(3);
        }
      } finally {
        closed = true;
      }
    }
    expect(await readGoogleDownload(chunks(), 4)).toBeNull();
    expect(reads).toBe(2);
    expect(closed).toBe(true);
  });

  test("accepts exact-boundary streams and already-buffered SDK responses", async () => {
    async function* chunks() {
      yield new Uint8Array([1, 2]);
      yield new Uint8Array([3, 4]);
    }
    expect(await readGoogleDownload(chunks(), 4)).toEqual(new Uint8Array([1, 2, 3, 4]));
    for (const response of [Buffer.alloc(4), new ArrayBuffer(4), "abcd"]) {
      expect((await readGoogleDownload(response, 4))?.byteLength).toBe(4);
      expect(await readGoogleDownload(response, 3)).toBeNull();
    }
    expect(await readGoogleDownload("éé", 3)).toBeNull();
  });
});
