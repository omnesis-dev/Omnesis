// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { SqlView } from "./sql.js";

const editor = vi.hoisted(() => ({
  state: { selection: { main: { from: 7, to: 10 } } }, dispatch: vi.fn(), focus: vi.fn(),
}));
vi.mock("../lib/sql-editor.js", () => ({
  SqlEditor: ({ viewRef }: { viewRef: { current: unknown } }) => { viewRef.current = editor; return null; },
  highlightSqlToHtml: (text: string) => text,
}));
vi.mock("../api.js", () => ({
  getSqliteCatalog: vi.fn(async () => ({ tables: [{ tableName: "documents", description: "Indexed documents", columns: [{ name: "title", type: "TEXT", description: "Document title" }] }] })),
  getAnalyticsCatalog: vi.fn(async () => ({ tables: [] })),
  querySqlite: vi.fn(), queryDuckdb: vi.fn(),
}));
let host: HTMLElement;
afterEach(async () => { await act(() => render(null, host)); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test("schema expansion and insertion are separate named buttons and retain the editor selection", async () => {
  const dom = parseHTML("<html><body><div id='test'></div></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("navigator", { platform: "Linux" });
  host = dom.document.querySelector("#test") as unknown as HTMLElement;
  await act(async () => render(h(SqlView, {}), host));
  await vi.waitFor(() => expect(host.querySelector(".schema-rail-item")).not.toBeNull());
  expect(host.querySelector("button button")).toBeNull();
  const table = host.querySelector(".schema-rail-item") as HTMLButtonElement;
  const insert = host.querySelector(".schema-rail-insert") as HTMLButtonElement;
  expect(insert.getAttribute("aria-label")).toBe("Insert table documents into query");
  expect(table.getAttribute("aria-expanded")).toBe("false");
  await act(async () => { insert.click(); });
  expect(table.getAttribute("aria-expanded")).toBe("false");
  expect(editor.dispatch).toHaveBeenLastCalledWith({ changes: { from: 7, to: 10, insert: "documents" }, selection: { anchor: 16 } });
  expect(editor.focus).toHaveBeenCalledOnce();
  await act(async () => { table.click(); });
  expect(table.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(table.getAttribute("aria-controls")!)).not.toBeNull();
  const column = host.querySelector(".schema-rail-column") as HTMLButtonElement;
  expect(column.tagName).toBe("BUTTON");
  expect(column.getAttribute("aria-label")).toBe("Insert column title from documents into query");
  await act(async () => { column.click(); });
  expect(editor.dispatch).toHaveBeenLastCalledWith({ changes: { from: 7, to: 10, insert: "title" }, selection: { anchor: 12 } });
  expect(editor.focus).toHaveBeenCalledTimes(2);
});
