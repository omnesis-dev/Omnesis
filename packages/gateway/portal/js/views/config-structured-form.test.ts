// SPDX-License-Identifier: AGPL-3.0-or-later
// @ts-nocheck — exercises the plain-JS portal renderer.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StructuredForm } from "./config-structured-form.js";

let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = document.querySelector("#root")!;
});
afterEach(async () => { await act(() => render(null, host)); vi.unstubAllGlobals(); });
const schema = { children: [
  { key: "search", kind: "object", description: "Search settings", children: [
    { key: "limit", kind: "number", description: "Maximum results", default: 20 },
  ] },
  { key: "storage", kind: "object", description: "Storage settings", children: [
    { key: "path", kind: "string", description: "Data directory", default: "" },
  ] },
] };
function form(props = {}) {
  return h(StructuredForm, { schema, config: {}, onPatch: vi.fn(), dirtyPaths: new Set(), ...props });
}
test("config keeps every section expanded while search filters complete field content", async () => {
  await act(async () => { render(form(), host); });
  expect(host.querySelectorAll(".config-card")).toHaveLength(2);
  expect(host.querySelectorAll(".config-card input")).toHaveLength(2);
  const input = host.querySelector("input[type=search]");
  await act(async () => { input.value = "data directory"; input.dispatchEvent(new window.Event("input", { bubbles: true })); });
  expect(host.querySelectorAll(".config-card")).toHaveLength(1);
  expect(host.querySelector(".config-card h3").textContent).toBe("Storage");
  expect(host.querySelector(".config-card input")).not.toBeNull();
});
test("server validation remains visible alongside the expanded form", async () => {
  await act(async () => { render(form({ serverErrors: [{ path: "/storage/path", message: "Choose a directory" }] }), host); });
  expect(host.querySelectorAll(".config-card")).toHaveLength(2);
  expect(host.querySelectorAll(".config-card input")).toHaveLength(2);
  expect(host.textContent).toContain("Choose a directory");
});
