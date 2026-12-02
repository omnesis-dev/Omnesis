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
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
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
test("config starts indexed and collapsed, while search reveals matching fields", async () => {
  await act(async () => { render(form(), host); });
  expect([...host.querySelectorAll(".config-section-toggle")].map((button) => button.getAttribute("aria-expanded"))).toEqual(["false", "false"]);
  await act(async () => { host.querySelector(".config-section-toggle").click(); });
  expect(host.querySelector(".config-section-toggle").getAttribute("aria-expanded")).toBe("true");
  const input = host.querySelector("input[type=search]");
  await act(async () => { input.value = "data directory"; input.dispatchEvent(new window.Event("input", { bubbles: true })); });
  expect(host.querySelectorAll(".config-section-disclosure")).toHaveLength(1);
  expect(host.querySelector(".config-section-toggle").textContent).toContain("Storage");
  expect(host.querySelector(".config-section-fields").hasAttribute("hidden")).toBe(false);
  expect(host.querySelector('#config-section-storage input')).not.toBeNull();
});
test("server validation reveals the affected section without opening unrelated sections", async () => {
  await act(async () => { render(form({ serverErrors: [{ path: "/storage/path", message: "Choose a directory" }] }), host); });
  expect([...host.querySelectorAll(".config-section-toggle")].map((button) => button.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  expect(host.querySelector("#config-section-storage").textContent).toContain("Choose a directory");
});
