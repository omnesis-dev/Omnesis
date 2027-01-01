// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import {
  annotateLocalTimes,
  isAnnotatableInstant,
  instantSafeEnd,
  withoutCutInstantAtEnd,
  stripLocalTimeAnnotations,
  stripLocalTimeAnnotationsDeep,
} from "./local-times.js";

const LONDON = "Europe/London";

it("accepts a standalone source instant exactly when its time can be shown", () => {
  for (const t of [
    "2026-06-17T02:00Z",
    "2026-06-17T02:00:00,007Z",
    "2026-06-17T02:00:00+0545",
    "2026-06-17T02:00:00.123456789-11:30",
  ]) {
    expect(isAnnotatableInstant(t)).toBe(true);
    expect(annotateLocalTimes(t, LONDON)).toContain(LONDON);
    expect(isAnnotatableInstant("at " + t)).toBe(false);
    expect(isAnnotatableInstant(t + " ")).toBe(false);
  }
  for (const t of [
    "2026-06-17T02:00",
    "2026-06-17T02:00:00+22:00",
    "2026-06-17T02:00:00.1234567890Z",
    "2026-02-31T07:33:11Z",
  ]) {
    expect(isAnnotatableInstant(t)).toBe(false);
    expect(annotateLocalTimes(t, LONDON)).toBe(t);
  }
});
describe("annotateLocalTimes", () => {
  it("names the local time of a UTC instant", () => {
    expect(
      annotateLocalTimes("**When:** 2026-10-18T17:28:00Z → 2026-10-18T18:26:00Z", LONDON),
    ).toBe(
      "**When:** 2026-10-18T17:28:00Z (18:28 Sun 18 Oct, Europe/London) → " +
        "2026-10-18T18:26:00Z (19:26 Sun 18 Oct, Europe/London)",
    );
  });

  it("converts an instant stored with another zone's offset", () => {
    expect(annotateLocalTimes("Starts 2026-10-18T09:15:00-07:00.", LONDON)).toBe(
      "Starts 2026-10-18T09:15:00-07:00 (17:15 Sun 18 Oct, Europe/London).",
    );
    expect(annotateLocalTimes("2026-10-18T09:15+02:00", "Asia/Tokyo")).toBe(
      "2026-10-18T09:15+02:00 (16:15 Sun 18 Oct, Asia/Tokyo)",
    );
  });

  it("reads the offset on the instant's own side of a daylight-saving change", () => {
    // London leaves BST at 01:00 UTC on 25 October 2026.
    expect(annotateLocalTimes("2026-10-25T00:30:00Z", LONDON)).toBe(
      "2026-10-25T00:30:00Z (01:30 Sun 25 Oct, Europe/London)",
    );
    expect(annotateLocalTimes("2026-10-25T01:30:00Z", LONDON)).toBe(
      "2026-10-25T01:30:00Z (01:30 Sun 25 Oct, Europe/London)",
    );
  });

  it("moves the local date when the zone crosses midnight", () => {
    expect(annotateLocalTimes("2026-10-18T23:30:00.000Z", "Asia/Tokyo")).toBe(
      "2026-10-18T23:30:00.000Z (08:30 Mon 19 Oct, Asia/Tokyo)",
    );
  });

  it.each([
    ["2026-12-31T15:17:00Z", "Asia/Tokyo", "00:17 Fri 1 Jan 2027"],
    ["2027-01-01T01:18:00+05:30", "UTC", "19:48 Thu 31 Dec 2026"],
    ["2026-12-31T23:50:00-0200", "UTC", "01:50 Fri 1 Jan 2027"],
    // The four-digit source year may move outside that range in local time.
    ["0000-01-01T00:00:00+03:00", "UTC", "21:00 Fri 31 Dec -1"],
    ["9999-12-31T23:50:00-04:00", "UTC", "03:50 Sat 1 Jan 10000"],
    // UTC has crossed the boundary, but the written and local years still match.
    ["2027-01-01T01:18:00+05:30", "Asia/Tokyo", "04:48 Fri 1 Jan"],
  ])("names the year only when %s rolls into another year in %s", (source, zone, clock) => {
    const annotated = annotateLocalTimes(source, zone);
    expect(annotated).toBe(`${source} (${clock}, ${zone})`);
    expect(annotateLocalTimes(annotated, zone)).toBe(annotated);
    expect(stripLocalTimeAnnotations(annotated)).toBe(source);
  });

  it("recognises a copied yearless label from an earlier turn across a year boundary", () => {
    const text = "2026-12-31T15:17:00Z (00:17 Fri 1 Jan, Asia/Tokyo)";
    expect(annotateLocalTimes(text, "Asia/Tokyo")).toBe(text);
    expect(stripLocalTimeAnnotations(text)).toBe("2026-12-31T15:17:00Z");
  });

  it("uses the zone it is given", () => {
    const text = "2026-08-02T18:40:00Z";
    expect(annotateLocalTimes(text, "America/Los_Angeles")).toBe(
      "2026-08-02T18:40:00Z (11:40 Sun 2 Aug, America/Los_Angeles)",
    );
    expect(annotateLocalTimes(text, "UTC")).toBe("2026-08-02T18:40:00Z (18:40 Sun 2 Aug, UTC)");
  });

  it("leaves values that name no instant alone", () => {
    for (const text of [
      "Due 2026-10-18",
      "allDay start 2026-10-18T00:00:00 with no offset",
      "18:28",
      "no timestamps here",
    ]) {
      expect(annotateLocalTimes(text, LONDON)).toBe(text);
    }
  });

  it("leaves instants inside URLs, paths and identifiers alone", () => {
    for (const text of [
      "https://calendar.example.com/event?start=2026-10-18T17:28:00Z&end=2026-10-18T18:26:00Z",
      "https://example.org/archive/2026-10-18T17:28:00Z",
      "see https://example.org/x#2026-10-18T17:28:00Z",
      "run-2026-10-18T17:28:00Z-a1b2",
      "backups/2026-10-18T17:28:00Z.tar",
      "ref:2026-10-18T17:28:00Z",
    ]) {
      expect(annotateLocalTimes(text, LONDON)).toBe(text);
    }
  });

  it("never annotates an instant twice", () => {
    const once = annotateLocalTimes("Leaves 2026-10-18T17:28:00Z.", LONDON);
    expect(annotateLocalTimes(once, LONDON)).toBe(once);
    expect(annotateLocalTimes(once, "Asia/Tokyo")).toBe(once);
  });

  it("is undone exactly by stripLocalTimeAnnotations", () => {
    const stored = "When: 2026-10-18T17:28:00Z → 2026-10-18T18:26:00+01:00 (by train)";
    const annotated = annotateLocalTimes(stored, LONDON);
    expect(annotated).not.toBe(stored);
    expect(stripLocalTimeAnnotations(annotated)).toBe(stored);
    // Parentheses that are not an annotation of an instant stay.
    expect(stripLocalTimeAnnotations("at noon (18:28 Sun 18 Oct, Europe/London)")).toBe(
      "at noon (18:28 Sun 18 Oct, Europe/London)",
    );
  });

  it("accepts compact offsets and comma fractions", () => {
    expect(annotateLocalTimes("2026-10-18T09:15:00-0700", LONDON)).toBe(
      "2026-10-18T09:15:00-0700 (17:15 Sun 18 Oct, Europe/London)",
    );
    expect(annotateLocalTimes("2026-10-18T17:28:00,5Z", LONDON)).toBe(
      "2026-10-18T17:28:00,5Z (18:28 Sun 18 Oct, Europe/London)",
    );
  });

  it("leaves an impossible calendar date alone rather than rolling it over", () => {
    expect(annotateLocalTimes("2026-02-30T10:00:00Z", LONDON)).toBe("2026-02-30T10:00:00Z");
  });

  it("round-trips in every zone the runtime knows", () => {
    const stored =
      "a 2026-01-15T08:05:00Z b 2026-07-04T23:59:59.999+05:30 c 2026-10-25T01:30:00Z d 2026-12-31T23:50Z e 2027-01-01T00:10Z";
    for (const zone of Intl.supportedValuesOf("timeZone")) {
      const annotated = annotateLocalTimes(stored, zone);
      expect(annotated).not.toBe(stored);
      expect(annotateLocalTimes(annotated, zone)).toBe(annotated);
      expect(stripLocalTimeAnnotations(annotated)).toBe(stored);
    }
  });
});

describe("stripLocalTimeAnnotationsDeep", () => {
  it("restores every string in a JSON-shaped value and leaves other values alone", () => {
    const stored = {
      q: "at 2026-10-18T17:28:00Z",
      list: ["2026-10-18T17:28:00Z", 3, null],
      ok: true,
    };
    const annotated = JSON.parse(
      JSON.stringify(stored, (_key, value: unknown) =>
        typeof value === "string" ? annotateLocalTimes(value, LONDON) : value,
      ),
    );
    expect(annotated).not.toEqual(stored);
    expect(stripLocalTimeAnnotationsDeep(annotated)).toEqual(stored);
  });
});

describe("instantSafeEnd", () => {
  const text = "Doors open 2026-10-18T17:28:00.000+01:00 at the hall";
  const at = text.indexOf("2026");
  const after = at + "2026-10-18T17:28:00.000+01:00".length;

  it("moves a cut inside an instant to just before it", () => {
    for (const end of [at + 1, at + 16, after - 1]) expect(instantSafeEnd(text, 0, end)).toBe(at);
  });

  it("leaves a cut outside any instant, at its edges, or past the text where it is", () => {
    for (const end of [at - 3, at, after, after + 4, text.length + 10]) {
      expect(instantSafeEnd(text, 0, end)).toBe(end);
    }
  });

  it("keeps the cut when the slice starts on the instant and cannot hold it", () => {
    expect(instantSafeEnd(text, at, at + 10)).toBe(at + 10);
  });
});

describe("withoutCutInstantAtEnd", () => {
  it("drops a date and time a cut left without its offset", () => {
    expect(withoutCutInstantAtEnd("Doors open 2026-10-18T17:28")).toBe("Doors open ");
    expect(withoutCutInstantAtEnd("Doors open 2026-10-18T17:28:0")).toBe("Doors open ");
  });

  it("keeps a whole instant, a date, and text that does not end on one", () => {
    for (const text of [
      "Doors 2026-10-18T17:28:00Z",
      "Due 2026-10-18",
      "At 2026-10-18T17:28 sharp",
    ]) {
      expect(withoutCutInstantAtEnd(text)).toBe(text);
    }
  });
});

describe("offset bounds", () => {
  it("does not read a clock range as an instant with an impossible offset", () => {
    expect(annotateLocalTimes("Slot 2026-10-18T17:28-18:30 booked", LONDON)).toBe(
      "Slot 2026-10-18T17:28-18:30 booked",
    );
  });
});
