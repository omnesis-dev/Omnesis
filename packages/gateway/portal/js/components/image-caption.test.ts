// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { ImageCaption } from "./image-caption.js";

const caption = { text: "A lighthouse at dusk. <b>Keep out</b>", model: "vision-chat", createdAt: "2026-05-02T12:00:00.000Z" };

const show = (props: Record<string, unknown>) => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  const host = dom.document.querySelector("main")!;
  render(h(ImageCaption, props), host as unknown as Element);
  return host;
};
afterEach(() => vi.unstubAllGlobals());

test("a description has its own heading, says who wrote it, and is text only", () => {
  const host = show({ caption });
  expect(host.querySelector("h2")!.textContent).toBe("Image description");
  expect(host.querySelector(".image-caption-by")!.textContent).toBe("Written by AI (vision-chat). It can be wrong.");
  expect(host.querySelector(".image-caption-text")!.textContent).toBe(caption.text);
  expect(host.querySelector("b")).toBeNull();
});

test("a document without one shows nothing", () => {
  expect(show({ caption: undefined }).children).toHaveLength(0);
  expect(show({ caption: { text: " ", model: "m" } }).children).toHaveLength(0);
});
