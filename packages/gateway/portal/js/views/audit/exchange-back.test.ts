// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// The way back from an exchange's page: to the watch firing or watch it was
// opened from, else to Audit. All fixture data is invented.

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS without sibling declarations.
import { exchangeOrigin, exchangeWatchTrail } from "./exchange-back.js";

describe("where an exchange was opened from", () => {
  test("a watch firing, a watch, Audit or another page", () => {
    expect(exchangeOrigin("/portal/watches/w%201/firings/f1?record=s1")).toEqual({
      kind: "firing", path: "/portal/watches/w%201/firings/f1?record=s1", watchId: "w 1", firingId: "f1", recordId: "s1",
    });
    expect(exchangeOrigin("/portal/watches/w1")).toEqual({ kind: "watch", path: "/portal/watches/w1", watchId: "w1" });
    expect(exchangeOrigin("/portal/watches/w1/delivery")?.kind).toBe("watch");
    expect(exchangeOrigin("/portal/watches/compiles/c1")?.kind).toBe("page");
    expect(exchangeOrigin("/portal/audit/watches?watch=w1")?.kind).toBe("audit");
    expect(exchangeOrigin("/portal/search")?.kind).toBe("page");
    expect(exchangeOrigin(null)).toBeNull();
  });

  test("from a firing, the crumbs go up through the firing and its watch", () => {
    const origin = exchangeOrigin("/portal/watches/w1/firings/f1");
    const watch = { id: "w1", request: "Tell me when a parcel ships", dsl: { watch: { delivery: { label: "Parcels" } } } };
    const firing = { id: "f1", firedAt: Date.UTC(2026, 4, 1, 9, 19) };
    const trail = exchangeWatchTrail(origin, { watch, firing }, "Question");
    expect(trail.map((crumb: { href?: string }) => crumb.href ?? null)).toEqual([
      "/portal/watches/w1", "/portal/watches/w1/firings/f1", null,
    ]);
    expect(trail[0].label).toBe("Parcels");
    expect(trail[1].label).toMatch(/^Firing /);
    expect(trail[2].label).toBe("Question");
    // Before the watch is read, its crumbs hold their place.
    expect(exchangeWatchTrail(origin, {}, "Question").map((crumb: { label: string | null }) => crumb.label)).toEqual([null, null, "Question"]);
  });

  test("from a watch, the crumb leads back to the tab it was opened from", () => {
    const origin = exchangeOrigin("/portal/watches/w1/instructions");
    expect(exchangeWatchTrail(origin, { watch: { id: "w1", name: "parcels" } }, "Question")).toEqual([
      { label: "parcels", href: "/portal/watches/w1/instructions" },
      { label: "Question" },
    ]);
  });
});
