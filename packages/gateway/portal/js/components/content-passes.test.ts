// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { ContentPasses } from "./content-passes.js";

let host: HTMLElement;
const onStop = vi.fn();

beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = document.querySelector("main")!;
  onStop.mockClear();
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

async function show(contentPasses: object[], more: object = {}) {
  const source = { id: "mail-synth:local", enabled: true, contentPasses, ...more };
  await act(() =>
    render(h(ContentPasses, { source, label: "Mail", busy: false, onStop }), host),
  );
  return [...host.querySelectorAll(".source-content-pass")];
}

test("shows what is under way or stopped early, and nothing that is offered or done", async () => {
  const lines = await show([
    { content: "pictures", state: "running", seen: 1200, added: 34 },
    { content: "pdfs", state: "waiting" },
    { content: "songs", state: "running" },
  ]);
  expect(lines).toHaveLength(2);
  expect(lines[0]!.textContent).toContain("Only pictures 1,200 checked, 34 added");
  expect(lines[1]!.textContent).toContain("Only PDFs Waiting to start");
  const stop = lines[1]!.querySelector("button")!;
  expect(stop.getAttribute("aria-label")).toBe("Stop “Only PDFs” for Mail");
  await act(() => void stop.dispatchEvent(new window.Event("click")));
  expect(onStop).toHaveBeenCalledExactlyOnceWith("pdfs");
  expect(
    await show([
      { content: "pictures", state: "offered" },
      { content: "pdfs", state: "done" },
    ]),
  ).toEqual([]);
});

test("a failed one, a paused source and a source read as a whole", async () => {
  const [failed] = await show([{ content: "pdfs", state: "failed" }]);
  expect(failed!.textContent).toContain("It stopped before the end.");
  expect(failed!.querySelector("button")).toBeNull();
  const [paused] = await show([{ content: "pdfs", state: "waiting" }], { enabled: false });
  expect(paused!.textContent).toContain("The source is paused.");
  const [whole] = await show([{ content: "pdfs", state: "running" }], {
    resyncContents: [{ content: "pdfs", narrow: false }],
  });
  expect(whole!.querySelector("button")).toBeNull();
});
