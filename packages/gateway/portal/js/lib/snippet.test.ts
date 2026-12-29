// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
// @ts-expect-error — portal is plain JS, no .d.ts ships alongside.
import { repeatsTitle } from "./snippet.js";

describe("repeatsTitle", () => {
  test("a document indexed as its type and title has nothing more to say", () => {
    expect(repeatsTitle("Photo IMG_2679.HEIC", "IMG_2679.HEIC", "photo")).toBe(true);
    expect(repeatsTitle("# IMG_2679.HEIC", "IMG_2679.HEIC", "photo")).toBe(true);
  });

  test("any other text is kept", () => {
    expect(repeatsTitle("Photo sent by a friend", "harbour.jpg", "attachment")).toBe(false);
    expect(repeatsTitle("Photo IMG_2679.HEIC at the lake", "IMG_2679.HEIC", "photo")).toBe(false);
    expect(repeatsTitle("Photo", "", "photo")).toBe(false);
  });
});
