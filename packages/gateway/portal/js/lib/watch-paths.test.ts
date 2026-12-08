// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS, no .d.ts ships alongside.
import { watchAuditHref, watchFiringPageHref, watchPageHref, watchTechnicalHref } from "./watch-paths.js";

describe("one home for every watch link", () => {
  test("a watch's page opens on Activity at the bare path, and each other tab under it", () => {
    expect(watchPageHref("a/b")).toBe("/portal/watches/a%2Fb");
    expect(watchPageHref("w1", "activity")).toBe("/portal/watches/w1");
    expect(watchPageHref("w1", "instructions")).toBe("/portal/watches/w1/instructions");
    expect(watchPageHref("w1", "delivery")).toBe("/portal/watches/w1/delivery");
    expect(watchPageHref("w1", "technical")).toBe("/portal/watches/w1/technical");
    // An unknown tab is the page itself rather than a path the router refuses.
    expect(watchPageHref("w1", "nonsense")).toBe("/portal/watches/w1");
  });

  test("only the Technical tab carries a journal event, including a timer's negative sequence", () => {
    expect(watchTechnicalHref("w1", 412)).toBe("/portal/watches/w1/technical/412");
    expect(watchTechnicalHref("w1", -3)).toBe("/portal/watches/w1/technical/-3");
    // Zero is a real sequence number; only an absent one drops the segment.
    expect(watchTechnicalHref("w1", 0)).toBe("/portal/watches/w1/technical/0");
    expect(watchTechnicalHref("w1", null)).toBe("/portal/watches/w1/technical");
    expect(watchTechnicalHref("w1", undefined)).toBe("/portal/watches/w1/technical");
    expect(watchPageHref("w1", "delivery", 4)).toBe("/portal/watches/w1/delivery");
  });

  test("a firing lives under its watch, and Audit narrows to a watch by query", () => {
    expect(watchFiringPageHref("w/1", "f/1")).toBe("/portal/watches/w%2F1/firings/f%2F1");
    // The record that keeps the firing rides along, so the page outlives its watch.
    expect(watchFiringPageHref("w1", "f1", "sub/1")).toBe("/portal/watches/w1/firings/f1?record=sub%2F1");
    expect(watchFiringPageHref("sub1", "f1", "sub1")).toBe("/portal/watches/sub1/firings/f1");
    expect(watchAuditHref("w 1")).toBe("/portal/audit/watches?watch=w%201");
  });
});
