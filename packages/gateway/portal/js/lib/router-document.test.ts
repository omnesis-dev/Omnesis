// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A document's address can name one of its items in `?item=`.

import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { parseRoute } from "./router.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { documentPath } from "./document-items.js";

function route(address: string) {
  const url = new URL(address, "https://gateway.example");
  vi.stubGlobal("location", { pathname: url.pathname, search: url.search });
  return parseRoute();
}

afterEach(() => vi.unstubAllGlobals());

describe("the document route", () => {
  test("without an item is the document alone", () => {
    expect(route("/portal/doc/doc-1")).toEqual({ view: "document", id: "doc-1" });
    expect(route("/portal/doc/doc-1?item=")).toEqual({ view: "document", id: "doc-1" });
    expect(route("/portal/doc/doc-1?other=1")).toEqual({ view: "document", id: "doc-1" });
  });

  test("reads the item from ?item=", () => {
    expect(route("/portal/doc/doc-1?item=chat%3A17")).toEqual({
      view: "document",
      id: "doc-1",
      itemId: "chat:17",
    });
  });

  test.each([
    "chat:17",
    "!room:beeper.example:!room:beeper.example:17",
    "a/b/access",
    "thread#4@example.com",
    "100% & more?item=x",
    "a+b c",
    "é🎶明",
  ])("an item id with reserved characters does not disturb the path: %s", (itemId) => {
    for (const documentId of ["doc-1", "day/2#x@y z", "a:b"]) {
      expect(route(documentPath(documentId, itemId))).toEqual({
        view: "document",
        id: documentId,
        itemId,
      });
    }
  });

  test("the access page under a document carries no item", () => {
    expect(route("/portal/doc/doc-1/access?item=chat%3A17")).toEqual({
      view: "document-access",
      id: "doc-1",
    });
  });
});
