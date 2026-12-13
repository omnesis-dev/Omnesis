// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// The page a link was followed from, carried as `?from=`: only a portal path
// is ever carried or read back.

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS without sibling declarations.
import { returnPathFrom, safePortalPath, withReturnPath } from "./return-path.js";

describe("the page to lead back to", () => {
  test("keeps a portal path with its query", () => {
    expect(safePortalPath("/portal/watches/w1/firings/f1?record=s1")).toBe("/portal/watches/w1/firings/f1?record=s1");
    expect(safePortalPath("/portal/audit/watches?watch=w1")).toBe("/portal/audit/watches?watch=w1");
  });

  test("drops anything that could leave the portal", () => {
    for (const value of [
      "https://example.com/portal/x",
      "//example.com/portal/x",
      "/portal\\..\\x",
      "javascript:alert(1)",
      "/elsewhere",
      "/portal/../admin",
      null,
      42,
    ]) {
      expect(safePortalPath(value)).toBeNull();
    }
  });

  test("rides on a link and is read back from the address", () => {
    const href = withReturnPath("/portal/audit/conversations/c1/exchanges/t1", "/portal/watches/w1/firings/f1?record=s1");
    expect(href).toBe("/portal/audit/conversations/c1/exchanges/t1?from=%2Fportal%2Fwatches%2Fw1%2Ffirings%2Ff1%3Frecord%3Ds1");
    expect(returnPathFrom(href.slice(href.indexOf("?")))).toBe("/portal/watches/w1/firings/f1?record=s1");
    expect(withReturnPath("/portal/x?a=1", "/portal/y")).toBe("/portal/x?a=1&from=%2Fportal%2Fy");
    expect(withReturnPath("/portal/x", "https://example.com/")).toBe("/portal/x");
    expect(returnPathFrom("?from=https%3A%2F%2Fexample.com%2F")).toBeNull();
    expect(returnPathFrom("")).toBeNull();
  });
});
