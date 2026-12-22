// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { Formats } from "./formats.js";
import { calendarDate, friendlyDate, friendlyDay } from "./friendly-date.js";

const formats = new Formats("en-GB", "Europe/London");
const now = new Date("2026-03-10T12:00:00Z");

describe("friendly dates", () => {
  it("says as little as is clear", () => {
    expect(friendlyDate(formats, "2026-03-10T09:05:00Z", now)).toBe("Today, 09:05");
    expect(friendlyDate(formats, "2026-03-09T23:00:00Z", now)).toBe("Yesterday");
    expect(friendlyDate(formats, "2026-03-06T10:00:00Z", now)).toBe("Friday");
    expect(friendlyDate(formats, "2026-02-01T10:00:00Z", now)).toBe("1 Feb");
    expect(friendlyDate(formats, "2024-02-01T10:00:00Z", now)).toBe("1 Feb 2024");
    expect(friendlyDate(formats, "2026-04-01T10:00:00Z", now)).toBe("1 Apr");
    expect(friendlyDate(formats, "soon", now)).toBeUndefined();
  });

  it("names days in the reader’s own time zone", () => {
    const tokyo = new Formats("en-GB", "Asia/Tokyo");
    expect(friendlyDay(tokyo, "2026-03-09T16:00:00Z", now)).toBe("Today");
    expect(friendlyDay(formats, "2026-03-09T16:00:00Z", now)).toBe("Yesterday");
  });

  it("keeps the precision a calendar date was written in", () => {
    expect(calendarDate(formats, "2026")).toBe("2026");
    expect(calendarDate(formats, "2026-03")).toBe("Mar 2026");
    expect(calendarDate(formats, "2026-03-14")).toBe("14 Mar 2026");
    expect(calendarDate(formats, "spring")).toBe("spring");
  });
});
