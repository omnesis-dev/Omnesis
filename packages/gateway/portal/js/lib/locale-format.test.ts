// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error — sibling .js module, no .d.ts in the portal tree.
import { deviceHourCycle, formatDateTime, formatTime } from "./locale-format.js";

const at = "2026-03-14T18:05:00Z";
const clock = { hour: "2-digit", minute: "2-digit", timeZone: "America/New_York" };
const plain = (text: string) => text.replace(/\u202f/g, " ");

afterEach(() => vi.unstubAllEnvs());

describe("times of day", () => {
  test("follow a 12-hour and a 24-hour clock in one language, in a zone away from UTC", () => {
    expect(plain(formatTime(at, clock, "h12"))).toBe("02:05 PM");
    expect(plain(formatTime(at, clock, "h23"))).toBe("14:05");
  });

  test("a date with a time follows the same clock and the device's own zone", () => {
    vi.stubEnv("TZ", "America/New_York");
    const now = Date.parse(at);
    expect(plain(formatDateTime(at, now, "h12"))).toBe("Mar 14, 02:05 PM");
    expect(plain(formatDateTime(at, now, "h23"))).toBe("Mar 14, 14:05");
  });

  test("use the browser's own clock unless told otherwise", () => {
    expect(plain(formatTime(at, clock))).toBe(plain(formatTime(at, clock, deviceHourCycle())));
  });
});
