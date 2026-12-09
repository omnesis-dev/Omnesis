// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { createAttachmentExtractor } from "./extract.js";

vi.mock("./pdf-pages.js", () => ({
  readPdfPages: async () => ["Native overview of a fictional museum exhibit", ""],
}));

for (const state of ["disabled", "unavailable", "paused"] as const) {
  test(`a mixed PDF cannot replace prior OCR text while OCR is ${state}`, async () => {
    const extract = createAttachmentExtractor({
      ocrEnabled: () => state !== "disabled",
      ocr: async () => {
        if (state === "paused") throw new Error("fixture paused");
        return null;
      },
    });
    const result = await extract(new Uint8Array([1, 2, 3]), "application/pdf");
    expect(result).toBeNull();
  });
}
