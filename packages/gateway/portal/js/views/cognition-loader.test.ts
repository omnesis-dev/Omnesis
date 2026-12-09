// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { useLoader, useAutoReload } from "./cognition.js";

let host: HTMLElement;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function flush() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); }
function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => { resolve = done; });
  return { promise, resolve };
}
function Probe({ load, selection = "first" }: { load: () => Promise<string>; selection?: string }) {
  const state = useLoader(load, [selection]);
  useAutoReload(state.reload, 15000);
  return h("p", {}, state.error ?? (state.loading ? "Loading" : state.data));
}
it("settles a read slower than multiple polling intervals before refreshing again", async () => {
  const request = deferred();
  const load = vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue("Refreshed");
  await act(async () => render(h(Probe, { load }), host));
  await act(async () => { await vi.advanceTimersByTimeAsync(45000); });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { request.resolve("Loaded"); });
  await flush();
  expect(host.textContent).toBe("Loaded");
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(load).toHaveBeenCalledTimes(2);
  await flush();
  expect(host.textContent).toBe("Refreshed");
});
it("loads a new selection immediately and ignores the old pending result", async () => {
  const old = deferred();
  await act(async () => render(h(Probe, { load: () => old.promise }), host));
  await act(async () => render(h(Probe, { load: async () => "New selection", selection: "second" }), host));
  await flush();
  expect(host.textContent).toBe("New selection");
  await act(async () => { old.resolve("Old selection"); });
  await flush();
  expect(host.textContent).toBe("New selection");
});
it("shows synchronous loader failures instead of leaving the view loading", async () => {
  await act(async () => render(h(Probe, { load: () => { throw new Error("Unavailable"); } }), host));
  await flush();
  expect(host.textContent).toBe("Unavailable");
});
