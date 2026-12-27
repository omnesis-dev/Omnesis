// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Reading a source's pictures again from the Sources page after a pass stopped
// early: a narrow read starts at once, a source read whole asks first.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { SourcesView } from "./sources.js";

let host: HTMLElement;
let narrow: boolean;
let resyncs: unknown[];

const button = (text: string) =>
  [...host.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === text)!;
const press = (text: string) =>
  act(async () => {
    button(text).dispatchEvent(new window.Event("click"));
    await Promise.resolve();
  });

beforeEach(async () => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("Event", dom.window.Event);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  resyncs = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
    if (url.endsWith("/resync")) {
      resyncs.push(JSON.parse(String(options.body)));
      return Response.json({});
    }
    if (url !== "/admin/sources") return Response.json({ items: [] });
    return Response.json({
      items: [{
        id: "example-mail:local",
        type: "example-mail",
        accountId: "local",
        deviceId: "device-1",
        members: ["device-1"],
        enabled: true,
        resyncModes: ["in-place"],
        resyncContents: [{ content: "pictures", narrow }],
        contentPasses: [{ content: "pictures", state: "failed", seen: 4, added: 2, failed: 0 }],
      }],
    });
  });
});

afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

async function open() {
  await act(async () => render(h(SourcesView, { demo: true }), host));
  await vi.waitFor(() => expect(button("Try again")).toBeTruthy());
}

test("a narrow read starts on one press", async () => {
  narrow = true;
  await open();
  await press("Try again");
  await vi.waitFor(() => expect(resyncs).toEqual([{ mode: "in-place", content: "pictures" }]));
});

test("a source read whole asks first", async () => {
  narrow = false;
  await open();
  await press("Try again");
  expect(host.querySelector("[role=dialog]")?.textContent).toContain("Read all of Example Mail again?");
  expect(resyncs).toEqual([]);
  await press("Read again");
  await vi.waitFor(() => expect(resyncs).toEqual([{ mode: "in-place", content: "pictures" }]));
});
