// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
// @ts-expect-error Portal module is plain JavaScript.
import { addingResults, firstLimit, nextLimit, ownerUnknown, searchComplete } from "./search-paging.js";

const items = (ids: Array<string | number>) => ids.map((id) => ({ documentId: String(id) }));
const numbered = (count: number) => items(Array.from({ length: count }, (_, i) => i));

describe("search paging", () => {
  it("adds only what is new, after what is shown", () => {
    const next = addingResults(items(["a", "b"]), items(["c", "b", "a"]), 3);
    expect(next.results).toEqual(items(["a", "b", "c"]));
    expect(next.added).toEqual(items(["c"]));
    expect(next.complete).toBe(false);
  });

  it("ends when fewer come than were asked for, none are new, or the list is as long as it gets", () => {
    expect(addingResults(numbered(30), numbered(45), 60).complete).toBe(true);
    expect(addingResults(numbered(30), numbered(30), 30).complete).toBe(true);
    expect(addingResults(numbered(180), numbered(210), 210).complete).toBe(true);
    expect(addingResults(numbered(30), numbered(60), 60).complete).toBe(false);
  });

  it("starts as every search does", () => {
    expect(firstLimit(false)).toBe(30);
    expect(firstLimit(true)).toBe(50);
    expect(nextLimit(numbered(50))).toBe(80);
    expect(searchComplete(numbered(30), 30)).toBe(false);
  });

  it("reads who me is from the gateway's notices", () => {
    const notice = { filter: "person", level: "error", token: "from:me" };
    expect(ownerUnknown({ notices: [notice] })).toBe(true);
    expect(ownerUnknown({ notices: [{ ...notice, level: "info" }] })).toBe(false);
    expect(ownerUnknown({ notices: [{ ...notice, token: "from:merida" }] })).toBe(false);
    expect(ownerUnknown({ notices: [{ filter: "date", level: "error" }] })).toBe(false);
    expect(ownerUnknown({})).toBe(false);
    expect(ownerUnknown(null)).toBe(false);
  });
});
