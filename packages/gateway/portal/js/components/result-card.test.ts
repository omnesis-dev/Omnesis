// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — renders the plain-JS search card in a lightweight DOM.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResultCard } from "./result-card.js";
import { resetImageUnderstanding, setImageUnderstanding } from "../lib/image-understanding.js";

let host;
beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main");
});
afterEach(async () => { await act(() => render(null, host)); vi.unstubAllGlobals(); resetImageUnderstanding(); });

it("presents the indexed snippet as a quote while retaining its result link and score", () => {
  render(h(ResultCard, { result: {
    documentId: "doc-example", sourceId: "example-notes:account", title: "Equipment plan",
    chunkText: "<script>example</script> quoted evidence", score: 0.7,
  } }), host);
  expect(host.querySelector("blockquote.result-snippet").textContent).toBe("<script>example</script> quoted evidence");
  expect(host.querySelector("script")).toBeNull();
  expect(host.querySelector(".result-card").getAttribute("href")).toBe("/portal/doc/doc-example");
  expect(host.querySelector(".result-score").textContent).toBe("70%");
});

it("retains the snippet length bound inside the quote", () => {
  render(h(ResultCard, { result: { documentId: "doc-example", chunkText: "a".repeat(400) } }), host);
  expect(host.querySelector("blockquote.result-snippet").textContent).toBe(`${"a".repeat(300)}...`);
});

it("shows a document's preview as a thumbnail beside its text", () => {
  render(h(ResultCard, { result: {
    documentId: "doc-example", sourceId: "example-pages:account", title: "Trail conditions",
    chunkText: "evidence", score: 0.5,
    preview: { url: "/documents/doc-example/preview", contentType: "image/webp", width: 1280, height: 800 },
  } }), host);
  const card = host.querySelector(".result-card");
  expect(card.getAttribute("class")).toContain("result-card-with-thumb");
  const img = card.querySelector("img.result-thumb");
  expect(img.getAttribute("src")).toBe("/documents/doc-example/preview");
  // Decorative: the title beside it already names the result.
  expect(img.getAttribute("alt")).toBe("");
  expect(card.querySelector(".result-body .result-title").textContent).toBe("Trail conditions");
});

it("shows no thumbnail without a usable preview", () => {
  for (const preview of [undefined, { url: "https://elsewhere.example.com/x.webp" }]) {
    render(h(ResultCard, { result: { documentId: "doc-example", title: "Plain", preview } }), host);
    const card = host.querySelector(".result-card");
    expect(card.getAttribute("class")).toBe("result-card");
    expect(card.querySelector("img")).toBeNull();
  }
});

it("gives the thumbnail's column back to the text when the image fails to load", async () => {
  render(h(ResultCard, { result: {
    documentId: "doc-example", sourceId: "example-pages:account", title: "Trail conditions",
    chunkText: "evidence", score: 0.5,
    preview: { url: "/documents/doc-example/preview", contentType: "image/webp", width: 1280, height: 800 },
  } }), host);
  const img = host.querySelector("img.result-thumb");
  img.dispatchEvent(new window.Event("error"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const card = host.querySelector(".result-card");
  expect(card.getAttribute("class")).toBe("result-card");
  expect(card.querySelector("img")).toBeNull();
  expect(card.querySelector(".result-body .result-title").textContent).toBe("Trail conditions");
});

it("marks a result its picture matched, and no other", () => {
  setImageUnderstanding(true);
  const result = { documentId: "doc-example", sourceId: "example-photos:account", title: "Harbour at dusk", chunkText: "" };
  render(h(ResultCard, { result: { ...result, imageMatch: true } }), host);
  expect(host.querySelector(".image-match-badge").textContent).toBe("Matched by image");
  render(h(ResultCard, { result }), host);
  expect(host.querySelector(".image-match-badge")).toBeNull();
});

it("shows the score only with diagnostics while Image Understanding is on", () => {
  setImageUnderstanding(true);
  const result = { documentId: "doc-example", sourceId: "example-notes:account", title: "Trail map", score: 0.7 };
  render(h(ResultCard, { result }), host);
  expect(host.querySelector(".result-score")).toBeNull();
  render(h(ResultCard, { result, verbose: true }), host);
  expect(host.querySelector(".result-score").textContent).toBe("70%");
});

it("leaves out a snippet that only repeats the title while Image Understanding is on", () => {
  setImageUnderstanding(true);
  const snippet = (over) => {
    render(h(ResultCard, { result: { documentId: "doc-example", sourceId: "example-photos:account", documentType: "photo", title: "IMG_0042.HEIC", ...over } }), host);
    return host.querySelector(".result-snippet")?.textContent;
  };
  expect(snippet({ chunkText: "Photo IMG_0042.HEIC" })).toBeUndefined();
  expect(snippet({ chunkText: "# IMG_0042.HEIC\n" })).toBeUndefined();
  expect(snippet({ chunkText: "Photo IMG_0042.HEIC in Lisbon" })).toBe("Photo IMG_0042.HEIC in Lisbon");
});

it.each([false, null])("keeps the plain card while Image Understanding is off (%s)", (enabled) => {
  setImageUnderstanding(enabled);
  const result = { documentId: "doc-example", sourceId: "example-photos:account", documentType: "photo", title: "IMG_0042.HEIC", score: 0.7, imageMatch: true, preview: { url: "/documents/doc-example/preview" } };
  render(h(ResultCard, { result: { ...result, chunkText: "Photo IMG_0042.HEIC" } }), host);
  expect(host.querySelector(".image-match-badge")).toBeNull();
  expect(host.querySelector(".result-score").textContent).toBe("70%");
  expect(host.querySelector(".result-snippet").textContent).toBe("Photo IMG_0042.HEIC");
  expect(host.querySelector("img.result-thumb").getAttribute("class")).toBe("preview-thumb result-thumb");
});
