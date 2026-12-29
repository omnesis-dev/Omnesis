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
const onRetry = vi.fn();

beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = document.querySelector("main")!;
  onStop.mockClear();
  onRetry.mockClear();
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

async function show(contentPasses: object[], more: object = {}) {
  const source = { id: "mail-synth:local", enabled: true, contentPasses, ...more };
  await act(() =>
    render(h(ContentPasses, { source, label: "Mail", busy: false, onStop, onRetry }), host),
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
  const retry = failed!.querySelector("button")!;
  expect(retry.getAttribute("aria-label")).toBe("Try “Only PDFs” again for Mail");
  await act(() => void retry.dispatchEvent(new window.Event("click")));
  expect(onRetry).toHaveBeenCalledExactlyOnceWith("pdfs");
  const [explained] = await show([
    { content: "pdfs", state: "failed", failed: 5, gone: 2, reason: "The server closed the connection." },
  ]);
  expect(explained!.textContent).toContain(
    "It stopped before the end: The server closed the connection.",
  );
  expect(explained!.textContent).toContain("The PDFs already fetched are kept.");
  expect(explained!.textContent).toContain("3 PDFs could not be fetched.");
  expect(explained!.textContent).toContain("2 PDFs are no longer available.");
  const [paused] = await show([{ content: "pdfs", state: "waiting" }], { enabled: false });
  expect(paused!.textContent).toContain("The source is paused.");
  const [whole] = await show([{ content: "pdfs", state: "running" }], {
    resyncContents: [{ content: "pdfs", narrow: false }],
  });
  expect(whole!.querySelector("button")).toBeNull();
  expect(whole!.textContent).toContain("Reading everything again for PDFs");
  expect(whole!.textContent).toContain("can't be stopped");
});

test("one that a resync of everything carries has no Stop, though the source could read it alone", async () => {
  const [carried] = await show([{ content: "pdfs", state: "running", whole: true }], {
    resyncContents: [{ content: "pdfs", narrow: true }],
  });
  expect(carried!.querySelector("button")).toBeNull();
  expect(carried!.textContent).toContain("Reading everything again for PDFs");
});
