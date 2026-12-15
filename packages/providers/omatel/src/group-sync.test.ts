// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { cutoffMs, isOmatelCursor, planPage, settlePage } from "./group-sync.js";

const current = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe("planPage", () => {
  it("renders every group on a first run", () => {
    const plan = planPage(null, current({ b: "2", a: "1" }), 1, 10);

    expect(plan).toMatchObject({ render: ["a", "b"], removed: [], hasMore: false });
    expect(plan.next).toEqual({ render: 1, groups: { a: "1", b: "2" } });
  });

  it("renders changed and new groups, removes missing ones, keeps the rest", () => {
    const plan = planPage(
      { render: 1, groups: { a: "1", b: "2", c: "3" } },
      current({ a: "1", b: "changed", d: "4" }),
      1,
      10,
    );

    expect(plan.render).toEqual(["b", "d"]);
    expect(plan.removed).toEqual(["c"]);
    expect(plan.next.groups).toEqual({ a: "1", b: "changed", d: "4" });
  });

  it("renders nothing when nothing changed", () => {
    const plan = planPage({ render: 1, groups: { a: "1" } }, current({ a: "1" }), 1, 10);

    expect(plan).toMatchObject({ render: [], removed: [], hasMore: false });
  });

  it("spreads a cycle's changes across pages", () => {
    const first = planPage(null, current({ a: "1", b: "2", c: "3" }), 1, 2);
    expect(first).toMatchObject({ render: ["a", "b"], hasMore: true });

    const second = planPage(first.next, current({ a: "1", b: "2", c: "3" }), 1, 2);
    expect(second).toMatchObject({ render: ["c"], hasMore: false });
    expect(second.next).toEqual({ render: 1, groups: { a: "1", b: "2", c: "3" } });
  });

  it("starts over when the rendering version changed", () => {
    const plan = planPage({ render: 1, groups: { a: "1" } }, current({ a: "1" }), 2, 10);

    expect(plan.render).toEqual(["a"]);
    expect(plan.removed).toEqual([]);
  });
});

describe("settlePage", () => {
  const idOf = (key: string) => `doc:${key}`;

  it("records the groups that took several documents and no others", () => {
    const plan = planPage(null, current({ a: "1", b: "2" }), 1, 10);
    const settled = settlePage(
      plan,
      new Map([
        ["a", 3],
        ["b", 1],
      ]),
      idOf,
    );

    expect(settled.cursor).toEqual({ render: 1, groups: { a: "1", b: "2" }, parts: { a: 3 } });
    expect(settled.deletedExternalIds).toEqual([]);
  });

  it("keeps an unrendered group's count, replaces a rendered one's, deletes every part of a removed one", () => {
    const previous = {
      render: 1,
      groups: { a: "1", b: "2", c: "3", d: "4" },
      parts: { a: 2, b: 4, c: 3 },
    };
    const plan = planPage(previous, current({ a: "1", b: "changed" }), 1, 10);
    const settled = settlePage(plan, new Map([["b", 1]]), idOf);

    expect(settled.cursor).toEqual({
      render: 1,
      groups: { a: "1", b: "changed" },
      parts: { a: 2 },
    });
    expect(settled.deletedExternalIds).toEqual(["doc:c", "doc:c#part-2", "doc:c#part-3", "doc:d"]);
  });

  it("keeps the count of a changed group a later page renders", () => {
    const previous = { render: 1, groups: { a: "1", b: "2" }, parts: { b: 2 } };
    const plan = planPage(previous, current({ a: "x", b: "y" }), 1, 1);

    expect(plan.render).toEqual(["a"]);
    expect(settlePage(plan, new Map([["a", 1]]), idOf).cursor.parts).toEqual({ b: 2 });
  });

  it("forgets every count when the rendering version changed", () => {
    const previous = { render: 1, groups: { a: "1" }, parts: { a: 5 } };
    const plan = planPage(previous, current({ a: "1" }), 2, 10);

    expect(settlePage(plan, new Map([["a", 1]]), idOf).cursor).toEqual({
      render: 2,
      groups: { a: "1" },
    });
  });
});

describe("isOmatelCursor", () => {
  it("accepts the stored shape and refuses anything else", () => {
    expect(isOmatelCursor({ render: 1, groups: { a: "0a1b" } })).toBe(true);
    expect(isOmatelCursor({ render: 1, groups: { a: 7 } })).toBe(false);
    expect(isOmatelCursor({ render: "1", groups: {} })).toBe(false);
    expect(isOmatelCursor({ render: 1, groups: [] })).toBe(false);
    expect(isOmatelCursor(null)).toBe(false);
    expect(isOmatelCursor({ render: 1, groups: { a: "0a" }, parts: { a: 2 } })).toBe(true);
    expect(isOmatelCursor({ render: 1, groups: { a: "0a" }, parts: { a: 1 } })).toBe(false);
    expect(isOmatelCursor({ render: 1, groups: { a: "0a" }, parts: { a: "2" } })).toBe(false);
    expect(isOmatelCursor({ render: 1, groups: { a: "0a" }, parts: [] })).toBe(false);
  });

  it("refuses a part count no whole can have", () => {
    const withParts = (a: number) => ({ render: 1, groups: { a: "0a" }, parts: { a } });
    expect(isOmatelCursor(withParts(1_000))).toBe(true);
    expect(isOmatelCursor(withParts(1_001))).toBe(false);
    expect(isOmatelCursor(withParts(2 ** 60))).toBe(false);
    expect(isOmatelCursor(withParts(Number.MAX_SAFE_INTEGER + 2))).toBe(false);
  });
});

describe("cutoffMs", () => {
  it("reads an ISO cutoff and ignores a missing or unreadable one", () => {
    expect(cutoffMs("2026-03-04T00:00:00.000Z")).toBe(Date.UTC(2026, 2, 4));
    expect(cutoffMs(undefined)).toBe(0);
    expect(cutoffMs("not a date")).toBe(0);
  });
});
