// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { Formats } from "./formats.js";

describe("times close to now", () => {
  const now = Date.UTC(2026, 2, 2, 9);

  it("completes a sentence in English", () => {
    expect(new Formats("en-GB", "UTC").relative(now - 5000, now)).toBe("just now");
    expect(new Formats("en-GB", "UTC").relative(now - 120_000, now)).toBe("2 minutes ago");
  });

  it("uses the words of any other language", () => {
    expect(new Formats("fr", "UTC").relative(now, now)).toBe("maintenant");
  });
});
