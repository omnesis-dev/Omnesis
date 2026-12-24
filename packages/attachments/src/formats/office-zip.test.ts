// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import JSZip from "jszip";
import { OfficeZipReader, OFFICE_ZIP_MAX_PART_BYTES } from "./office-zip.js";

describe("OfficeZipReader", () => {
  test("reads normal parts and reports missing entries", async () => {
    const zip = new JSZip().file("part.xml", "<text>Example</text>");
    const reader = new OfficeZipReader(
      await JSZip.loadAsync(await zip.generateAsync({ type: "uint8array" })),
    );
    await expect(reader.text("part.xml")).resolves.toBe("<text>Example</text>");
    await expect(reader.text("absent.xml")).resolves.toBeNull();
  });

  test("bounds actual inflation even when ZIP size metadata understates it", async () => {
    const zip = new JSZip().file("part.xml", Buffer.alloc(OFFICE_ZIP_MAX_PART_BYTES + 1, 0x61));
    const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    // The central directory's size is advisory input; the compressed stream
    // still produces all its bytes and must be stopped before retaining them.
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(central).toBeGreaterThan(0);
    bytes.writeUInt32LE(1, central + 24);
    const reader = new OfficeZipReader(await JSZip.loadAsync(bytes));
    await expect(reader.text("part.xml")).rejects.toThrow("decompressed-byte budget");
  });

  test("shares an aggregate budget across individually acceptable parts", async () => {
    const zip = new JSZip();
    const body = Buffer.alloc(27 * 1024 * 1024, 0x61);
    for (let index = 0; index < 5; index++) zip.file(`part${index}.xml`, body);
    const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    const reader = new OfficeZipReader(await JSZip.loadAsync(bytes));
    await expect(reader.validateAll()).rejects.toThrow("decompressed-byte budget");
  });
});
