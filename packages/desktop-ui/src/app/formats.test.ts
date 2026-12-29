// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { Formats, interfaceLocale } from "./formats.js";

describe("times close to now", () => {
  const now = Date.UTC(2026, 2, 2, 9);

  it("completes a sentence in English", () => {
    expect(new Formats("en-GB", "UTC").relative(now - 5000, now)).toBe("just now");
    expect(new Formats("en-GB", "UTC").relative(now - 120_000, now)).toBe("2 minutes ago");
  });
});

describe("the time of day", () => {
  const evening = Date.UTC(2026, 2, 2, 20, 55);

  it("counts as the system's clock does, whatever the language", () => {
    expect(new Formats("en-US", "UTC", true).time(evening)).toBe("20:55");
    expect(new Formats("en-US", "UTC", true).time(Date.UTC(2026, 2, 2, 0, 5))).toBe("00:05");
    expect(new Formats("en-GB", "UTC", false).time(evening)).toBe("08:55 pm");
    expect(new Formats("en-US", "UTC", true).date(evening)).toBe("Mar 2, 2026");
  });

  it("follows the language on a system that does not say", () => {
    expect(new Formats("en-US", "UTC").time(evening)).toMatch(/^8:55\sPM$/);
    expect(new Formats("en-GB", "UTC").time(evening)).toBe("20:55");
  });
});

describe("the locale of an interface in English", () => {
  it.each([
    ["en-GB", "en-GB"],
    ["en", "en"],
    ["fr-FR", "en-FR"],
    ["fr", "en-FR"],
    ["ar-EG", "en-EG"],
    ["not a locale", "en"],
  ])("follows only the region of %s", (system, expected) => {
    expect(interfaceLocale(system)).toBe(expected);
  });

  it("says when in English, in the order and on the clock of the region", () => {
    const formats = new Formats(interfaceLocale("fr-FR"), "UTC");
    expect(formats.relative(0, 7_200_000)).toBe("2 hours ago");
    expect(formats.date(Date.UTC(2026, 2, 2))).toBe("2 Mar 2026");
    expect(formats.time(Date.UTC(2026, 2, 2, 20, 55))).toBe("20:55");
  });
});
