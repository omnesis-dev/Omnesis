// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { parseRoute } from "./router.js";

function route(pathname: string) {
  vi.stubGlobal("location", { pathname, search: "" });
  return parseRoute();
}

afterEach(() => vi.unstubAllGlobals());

describe("sources portal routes", () => {
  test("the Sources list", () => {
    expect(route("/portal/sources")).toEqual({ view: "sources" });
    expect(route("/portal/sources/")).toEqual({ view: "sources" });
  });

  test("the Add a source catalogue, under the Sources view", () => {
    const catalogue = { view: "sources", addSource: true, sourceType: null };
    expect(route("/portal/sources/add")).toEqual(catalogue);
    expect(route("/portal/sources/add/")).toEqual(catalogue);
  });

  test("one source type's add flow", () => {
    expect(route("/portal/sources/add/gmail")).toEqual({
      view: "sources",
      addSource: true,
      sourceType: "gmail",
    });
    expect(route("/portal/sources/add/apple-notes/")).toEqual({
      view: "sources",
      addSource: true,
      sourceType: "apple-notes",
    });
  });

  test("a type that cannot be decoded opens the catalogue", () => {
    expect(route("/portal/sources/add/%E0%A4%A")).toEqual({
      view: "sources",
      addSource: true,
      sourceType: null,
    });
  });

  test("a source's recent page is unaffected", () => {
    expect(route("/portal/sources/gmail%3Amaya%40example.com/recent")).toEqual({
      view: "source-recent",
      sourceId: "gmail:maya@example.com",
    });
  });
});
