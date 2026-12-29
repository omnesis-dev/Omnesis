// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { OverviewBar, PictureBars, pictureReadouts } from "./index-hero.js";

describe("the Sources header", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;

  async function text(stats: object, summary: object, pictures?: object) {
    await act(async () => render(h(OverviewBar, { stats, summary, pictures }), host));
    const words = [...host.querySelectorAll(".overview-pill > span, .overview-stat")].map((node) =>
      node.textContent!.replace(/\s+/g, " ").trim(),
    );
    return words.filter(Boolean);
  }

  beforeEach(() => {
    originalDocument = globalThis.document;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    globalThis.document = parsed.document as unknown as Document;
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
  });

  const stats = {
    state: "running",
    totalIndexed: 1200,
    totalGatewayDocs: 1200,
    totalChunks: 4321,
    totalDegraded: 7,
    watermark: "2026-08-01T00:00:00.000Z",
    model: { name: "embedding-model-synth" },
  };
  const summary = { totalSources: 3, dbSizeBytes: 5 * 1024 * 1024 };

  test("shows the status, the sources, the documents and the space on disk, nothing else", async () => {
    expect(await text(stats, summary)).toEqual([
      "Up to date",
      "100%",
      "3 sources",
      "1,200 documents",
      "5 MB on disk",
    ]);
  });

  test("is not up to date while pictures are being read, then described", async () => {
    const imageSearch = { state: "indexing", images: 300, embedded: 98, failed: 1, model: "vision-2" };
    const imageCaptions = { state: "describing", images: 300, described: 40, nothing: 5, failed: 5, waiting: 50 };
    const pill = async (work: object, over: object = {}) =>
      (await text({ ...stats, ...over }, summary, pictureReadouts(work))).slice(0, 2);
    expect(await pill({ imageSearch, imageCaptions })).toEqual(["Reading pictures", "33%"]);
    expect(await pill({ imageSearch: { state: "ready" }, imageCaptions })).toEqual([
      "Describing pictures",
      "50%",
    ]);
    expect(await pill({ imageSearch }, { totalIndexed: 600 })).toEqual(["Indexing", "50%"]);
    expect(await pill({ imageSearch: { state: "ready" }, imageCaptions: { state: "off" } })).toEqual(
      ["Up to date", "100%"],
    );
    expect(await pill({})).toEqual(["Up to date", "100%"]);
  });

  test("a bar per kind of work on pictures says what search does meanwhile", async () => {
    const bars = async (work: object) => {
      await act(async () => render(h(PictureBars, { pictures: pictureReadouts(work) }), host));
      return [...host.querySelectorAll(".index-migration-bar")].map((bar) => bar.textContent!);
    };
    const reading = { state: "indexing", images: 300, embedded: 99, failed: 0, model: "vision-2" };
    const [first, second] = await bars({
      imageSearch: { ...reading, servingPrevious: true },
      imageCaptions: { state: "describing", images: 10, described: 5, nothing: 0 },
    });
    expect(first).toContain("Preparing pictures for vision-2");
    expect(first).toContain("99 / 300 pictures");
    expect(first).toContain("keeps using the previous model");
    expect(second).toContain("5 / 10 pictures");
    const [fresh] = await bars({ imageSearch: reading });
    expect(fresh).toContain("Pictures already read can be found now.");
    expect(await bars({ imageSearch: { state: "unavailable" } })).toEqual([]);
  });

  test("counts what is syncing or failing, and how far indexing has come", async () => {
    const shown = await text(
      { ...stats, totalIndexed: 600, etaSeconds: 120 },
      { ...summary, syncing: 2, errors: 1 },
    );
    expect(shown.slice(0, 2)).toEqual(["Indexing", "50%"]);
    expect(shown).toContain("2 syncing");
    expect(shown).toContain("1 error");
    expect(shown).toContain("1,200 documents (600 indexed)");
  });
});
