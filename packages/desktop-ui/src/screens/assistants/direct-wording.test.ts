// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { openTestApp } from "../../testing/harness.js";
import { readyState, StubLibrary } from "../../testing/library-stub.js";
import { callWording } from "./direct-wording.js";
import type { App } from "../../app/app.js";

let library: StubLibrary;
let app: App;

beforeEach(async () => {
  library = new StubLibrary();
  ({ app } = await openTestApp(readyState));
});

afterEach(async () => {
  await app.close();
  library.restore();
});

const wording = (tool: string, payload?: unknown, outcome = "ok") =>
  callWording(app, { tool, outcome }, payload);
const documents = (...titles: string[]) =>
  titles.map((title, index) => ({ kind: "document", ref: { documentId: `d${index}`, title } }));

it("counts what several searches found together", () => {
  const search = (size: number) => ({
    kind: "search.results",
    results: Array.from({ length: size }, (_, index) => ({ documentId: `d${index}` })),
  });
  const args = { queries: [{ query: "Q4 budget" }, { query: "ferry" }, { query: "tides" }] };
  expect(
    wording("search_many", {
      args,
      result: { kind: "search.batch", items: [search(4), search(1)] },
    }),
  ).toEqual({ title: "Searched for “Q4 budget”, “ferry” and 1 more", detail: "5 results" });
});

it("names the documents that were read", () => {
  const read = (...titles: string[]) =>
    wording("fetch_many", {
      args: { documentIds: ["d0"] },
      result: { kind: "document.batch", items: documents(...titles) },
    }).title;
  expect(read("Budget notes")).toBe("Read “Budget notes”");
  expect(read("Budget notes", "Ferry times")).toBe("Read “Budget notes” and “Ferry times”");
});

it("says only what is known about any other call", () => {
  expect(wording("search_many")).toEqual({ title: "Search" });
  expect(wording("list_sources", { args: {}, result: {} })).toEqual({ title: "List sources" });
  expect(wording("search_many", { truncated: true })).toEqual({ title: "Search" });
  expect(wording("search_many", { args: { queries: [{ query: "ferry" }] } }, "timed_out")).toEqual({
    title: "Search",
    detail: "ferry",
  });
  expect(
    wording("run_sql", {
      args: { sql: "SELECT 1" },
      result: { kind: "sql.rows", rows: [[1]] },
    }),
  ).toEqual({ title: "Run SQL", detail: "SELECT 1 · 1 row" });
});
