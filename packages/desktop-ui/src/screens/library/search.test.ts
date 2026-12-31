// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestApp } from "../../testing/harness.js";
import { StubLibrary, readyState, refusal } from "../../testing/library-stub.js";
import { pictureOf } from "../../testing/source-pictures.js";
import { showSearch } from "../links.js";
import type { App } from "../../app/app.js";

const source = (type: string) => ({
  id: `${type}:maya@example.com`,
  type,
  accountId: "maya@example.com",
  enabled: true,
  deviceId: "device-1",
});
const result = (id: string, extra: object = {}) => ({
  documentId: id,
  sourceId: "mail:maya@example.com",
  title: `Item ${id}`,
  sourceCreatedAt: "2024-03-01T10:00:00Z",
  author: "Jamie Lopez",
  chunkText: `# Item ${id}\n**From:** Jamie Lopez\n---\nThe café budget is ready.`,
  ...extra,
});
const answer = (results: object[], extra: object = {}) => ({ results, ...extra });
const many = (count: number) => Array.from({ length: count }, (_, index) => result(`d${index}`));

/** Six coloured dots, which fill the room of a picture. */
const PICTURE = {
  mime: "image/png",
  data: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAHUlEQVR42mPo33Fv37XX366tYojpyqtYULViVwsAf80L59puvBsAAAAASUVORK5CYII=",
    "base64",
  ),
  name: undefined,
};

let library: StubLibrary;
let opened: App | undefined;

async function open() {
  const harness = await openTestApp(readyState);
  opened = harness.app;
  harness.app.show("search");
  await harness.ui.settle();
  return harness;
}

async function searchFor(query: string) {
  const { ui } = await open();
  await ui.act("library-search-input", "change", query);
  await ui.act("library-search-submit");
  return ui;
}

const texts = (): string[] =>
  library.to("POST", "/search").map((request) => (request.body as { text: string }).text);

beforeEach(() => {
  library = new StubLibrary();
  library.on("GET", "/admin/sources", { items: [source("mail"), source("wiki")] });
  library.on("GET", "/portal/source-meta.json", {
    mail: { label: "Example Mail", icon: pictureOf("mail")!.imageDataUri, accentColor: "#112233" },
  });
  library.on("GET", "/search/readiness", { indexer: { status: "ready" } });
  library.on("POST", "/search", answer([result("a")]));
});
afterEach(async () => {
  await opened?.close();
  opened = undefined;
  library.restore();
});

describe("search", () => {
  it("shows what was found, with its source, date and the matching words", async () => {
    const { ui } = await open();
    expect(ui.get("library-search-submit").props.disabled).toBe(true);
    await ui.act("library-search-input", "change", "cafe budget");
    await ui.act("library-search-submit");
    expect(ui.get("search-count").props.text).toBe("1 result");
    const row = ui.get("search-document-a").props;
    expect(row).toMatchObject({ title: "Item a" });
    expect(row.icon).toMatchObject({ asset: expect.stringContaining("source-icon-") });
    expect(row.subtitleSpans).toEqual([
      { text: "The " },
      { text: "café", bold: true, highlight: true },
      { text: " " },
      { text: "budget", bold: true, highlight: true },
      { text: " is ready." },
      { text: "\n" },
      { text: "Example Mail · 1 Mar 2024 · Jamie Lopez", tone: "tertiary" },
    ]);
    expect(library.to("POST", "/search")[0]!.body).toMatchObject({
      text: "cafe budget",
      timeZone: "Europe/London",
    });
  });

  it("opens a result as a page of the application and comes back to the results", async () => {
    library.on("GET", "/documents/a", {
      id: "a",
      source_id: "mail:maya@example.com",
      title: "Item a",
      content: "Hello",
    });
    const { app, ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    await ui.act("search-document-a");
    expect(ui.page.props.title).toBe("Item a");
    app.nav.back();
    await ui.settle();
    expect(ui.page.props.title).toBe("Search");
    expect(ui.find("search-document-a")).toBeDefined();
  });

  it("runs a suggestion and explains the filters", async () => {
    const { ui } = await open();
    await ui.act("search-suggestion-type:note");
    expect(texts()).toEqual(["type:note"]);
    await ui.act("library-search-input", "change", "");
    await ui.act("search-guide-toggle", "toggle", true);
    expect(ui.text()).toContain("Repeat a filter to match either value");
    await ui.act("search-examples-dates", "select", 'after:"last week"');
    expect(ui.get("library-search-input").props.value).toBe('after:"last week"');
    expect(texts()).toEqual(["type:note", 'after:"last week"']);
  });

  it("narrows to chosen sources, shows them as chips and repeats the search", async () => {
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    await ui.act("library-search-sources");
    await ui.act("search-source-filter", "change", "wik");
    expect(ui.find("search-source-option-mail")).toBeUndefined();
    await ui.act("search-source-filter", "submit", "wik");
    await ui.act("search-source-filter", "change", "");
    await ui.act("search-source-option-mail", "change", true);
    await ui.act("source-picker-done");
    expect(ui.get("search-sources").props.items).toMatchObject([
      { id: "mail", title: "Example Mail", removable: true },
      { id: "wiki", title: "Wiki" },
    ]);
    expect(ui.get("library-search-sources").props).toMatchObject({ title: "Sources" });
    expect(ui.get("library-search-sources").props.iconOnly).toBeUndefined();
    expect(texts()).toEqual(["budget", "budget source:wiki", "budget source:mail source:wiki"]);
    await ui.act("search-sources", "remove", "mail");
    expect(texts().at(-1)).toBe("budget source:wiki");
  });

  it("says when no source matches the picker’s own search", async () => {
    const { ui } = await open();
    await ui.act("library-search-sources");
    await ui.act("search-source-filter", "change", "zzz");
    expect(ui.text()).toContain("No matching sources");
  });

  it("offers every source again when the chosen ones have nothing", async () => {
    library.on("POST", "/search", answer([]));
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    expect(ui.get("search-nothing").props.title).toBe("No results for “budget”");
    expect(ui.find("search-every-source")).toBeUndefined();
    await ui.act("library-search-sources");
    await ui.act("search-source-option-mail", "change", true);
    await ui.act("search-every-source");
    expect(texts()).toEqual(["budget", "budget source:mail", "budget"]);
    expect(ui.find("search-sources")).toBeUndefined();
  });

  it("loads more at the end, keeping what is already there in place", async () => {
    library.on("POST", "/search", ({ body }: { body: { limit: number } }) =>
      answer(body.limit === 30 ? many(30) : [...many(35)].reverse()),
    );
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    expect(ui.get("search-count").props.text).toBe("First 30 results");
    ui.runtime.receive({ type: "event", seq: 50, node: ui.page.id, name: "reachEnd" });
    await ui.settle();
    const rows = ui.get("search-results").slots.get("children")!;
    expect(ui.get("search-count").props.text).toBe("35 results");
    expect(rows.slice(0, 2).map((row) => row.name)).toEqual([
      "search-document-d0",
      "search-document-d1",
    ]);
  });

  it("keeps the results when more of them can’t be loaded", async () => {
    library.on("POST", "/search", ({ body }: { body: { limit: number } }) => {
      if (body.limit > 30) throw refusal(500);
      return answer(many(30));
    });
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    ui.runtime.receive({ type: "event", seq: 50, node: ui.page.id, name: "reachEnd" });
    await ui.settle();
    expect(ui.find("search-more-failed")).toBeDefined();
    expect(ui.find("search-document-d29")).toBeDefined();
  });

  it("explains a failed search in plain words and tries again", async () => {
    library.on("POST", "/search", () => {
      throw refusal(429);
    });
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    expect(ui.get("library-search-error").props.title).toContain("Wait a little");
    library.on("POST", "/search", answer([result("a")]));
    await ui.act("search-retry");
    expect(ui.find("library-search-error")).toBeUndefined();
    expect(ui.find("search-document-a")).toBeDefined();
  });

  it("ignores the answer to a search that was replaced", async () => {
    let finish = (_: unknown): void => undefined;
    library.on("POST", "/search", ({ body }: { body: { text: string } }) =>
      body.text === "slow"
        ? new Promise((resolve) => (finish = resolve))
        : answer([result("fast")]),
    );
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "slow");
    expect(ui.get("library-search-input").props.busy).toBe(true);
    await ui.act("library-search-input", "submit", "quick");
    finish(answer([result("late")]));
    await ui.settle();
    expect(ui.find("search-document-late")).toBeUndefined();
    expect(ui.find("search-document-fast")).toBeDefined();
  });

  it("clears the results with the query", async () => {
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    await ui.act("library-search-input", "change", "");
    expect(ui.find("search-document-a")).toBeUndefined();
    expect(ui.find("search-suggestion-type:note")).toBeDefined();
  });

  it("explains a search with everything the web portal says about it", async () => {
    library.on(
      "POST",
      "/search",
      answer(
        [
          result("a", {
            scoreBreakdown: {
              bm25Rank: 4,
              vectorRank: 1,
              imageRank: 2,
              imageStrength: 0.71,
              rrfScore: 0.0325,
              finalScore: 0.05,
            },
          }),
        ],
        {
          query: {
            original: "budget from:maya last week",
            effectiveText: "budget",
            parsedFilters: {
              documentTypes: ["email"],
              personFilters: [
                { roles: ["sender", "author", "owner"], refs: ["maya"] },
                { roles: ["recipient", "attendee"], refs: ["jamie"] },
              ],
              dateFrom: "2026-01-01",
            },
            temporal: {
              windows: [
                {
                  text: "last week",
                  start: "2026-09-28T12:00:00Z",
                  endExclusive: "2026-10-04T12:00:00Z",
                },
              ],
            },
          },
          timing: { totalMs: 1774 },
          stages: {
            bm25: { status: "ran", candidates: 4, durationMs: 12 },
            vector: { status: "ran", candidates: 50, durationMs: 21, embedMs: 9, sqlMs: 11 },
            temporal: { status: "ran", candidates: 3, eventDocuments: 7, ranking: "time" },
            image: { status: "ran", candidates: 9, durationMs: 5 },
            fusion: {
              status: "ran",
              method: "rrf",
              rrfK: 60,
              bm25Weight: 1,
              vectorWeight: 1,
              imageWeight: 1,
              resultCount: 1,
            },
          },
          models: { embedding: "example-embed" },
        },
      ),
    );
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    expect(ui.find("search-diagnostics-stages")).toBeUndefined();
    expect(ui.text()).not.toContain("BM25");
    await ui.act("library-search-diagnostics");
    const line = (name: string): unknown => ui.get(`search-diagnostics-${name}`).props.subtitle;
    expect(line("original")).toBe("“budget from:maya last week”");
    expect(line("effective")).toBe("“budget”");
    expect(line("time")).toBe("last week → 2026-09-28 – 2026-10-04");
    expect(line("filters")).toBe("type:email · from:maya · to:jamie · after:2026-01-01");
    expect(line("bm25")).toBe("4 candidates · 12ms");
    expect(line("vector")).toBe("example-embed · 50 candidates · 21ms · (embed=9ms, sql=11ms)");
    expect(line("temporal")).toBe("3 candidates · 7 about the window · listed by time");
    expect(line("image")).toBe("9 candidates · 5ms");
    expect(line("fusion")).toBe("RRF(k=60, bm25=1, vector=1, image=1) → 1 results");
    expect(ui.get("search-diagnostics-stages").props.description).toBe("Took 1774ms");
    expect(ui.get("search-count").props.text).toBe("1 result");
    expect(ui.text()).toContain(
      "BM25: #4 · Vec: #1 · Image: #2 · Match strength: 0.71 · RRF: 0.0325 · Final: 0.0500",
    );
  });

  it("asks again with explanations when they are turned on over results", async () => {
    library.on("POST", "/search", answer([result("a")]));
    const { ui } = await open();
    await ui.act("library-search-diagnostics");
    expect(library.to("POST", "/search")).toHaveLength(0);
    await ui.act("library-search-diagnostics");
    await ui.act("library-search-input", "submit", "budget");
    await ui.act("library-search-diagnostics");
    await ui.act("library-search-diagnostics");
    expect(library.to("POST", "/search").map(({ body }) => body)).toMatchObject([
      { text: "budget", verbose: false },
      { text: "budget", verbose: true },
    ]);
  });

  it("says why a stage of a search was left out", async () => {
    library.on(
      "POST",
      "/search",
      answer([], {
        timing: { totalMs: 3, bm25Ms: 2, bm25Candidates: 0 },
        stages: { vector: { status: "skipped", reason: "embedder still loading" } },
      }),
    );
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    await ui.act("library-search-diagnostics");
    expect(ui.get("search-diagnostics-vector").props.subtitle).toBe(
      "skipped — embedder still loading",
    );
    expect(ui.get("search-diagnostics-bm25").props.subtitle).toBe("0 candidates · 2ms");
    expect(ui.get("search-diagnostics-filters").props.subtitle).toBe("none");
    await ui.act("library-search-diagnostics");
    expect(ui.find("search-diagnostics-filters")).toBeUndefined();
  });

  it("shows the pictures of results that have one", async () => {
    library.imageUnderstanding = true;
    const preview = { url: "/documents/a/preview", width: 300, height: 200 };
    library.on(
      "POST",
      "/search",
      answer([result("a", { preview, imageMatch: true }), result("b")]),
    );
    let send = (_: unknown): void => undefined;
    library.on("GET", "/documents/a/preview", () => new Promise((resolve) => (send = resolve)));
    const { ui } = await open();
    await ui.act("library-search-input", "submit", "budget");
    const pictures = () => ui.all().filter((node) => node.kind === "image");
    expect(pictures()).toEqual([]);
    send(PICTURE);
    await ui.settle();
    expect(pictures().map((node) => node.props)).toMatchObject([
      { asset: expect.stringContaining("preview"), aspectRatio: 4 / 3 },
    ]);
    expect(ui.get("search-document-a").props.badge).toBe("Matched by image");
    expect(ui.get("search-document-b").props.badge).toBeUndefined();
  });

  it("offers the pictures the top of the results leaves out, and shows only those", async () => {
    library.imageUnderstanding = true;
    const results = Array.from({ length: 12 }, (_, i) => result(`p${i}`, { imageMatch: i < 3 }));
    library.on("POST", "/search", answer(results, { imageMatches: 18 }));
    const ui = await searchFor("red car");
    expect(ui.get("search-pictures").props.title).toBe("18 pictures match");
    await ui.act("search-pictures-toggle");
    expect(library.to("POST", "/search").at(-1)!.body).toMatchObject({
      text: "red car",
      imagesOnly: true,
    });
    expect(ui.get("search-pictures").props.title).toBe("Showing only pictures");
    await ui.act("search-pictures-toggle");
    expect(library.to("POST", "/search").at(-1)!.body).not.toHaveProperty("imagesOnly");
  });

  it("says that only pictures match when no words do", async () => {
    library.imageUnderstanding = true;
    library.on("POST", "/search", answer([], { imageMatches: 6 }));
    const ui = await searchFor("boats");
    expect(ui.get("search-nothing").props.title).toBe("Only pictures match “boats”");
    expect(ui.get("search-pictures").props.title).toBe("6 pictures match");
  });

  it.each([3, undefined])(
    "says nothing of pictures already at the top (%s counted)",
    async (imageMatches) => {
      library.imageUnderstanding = true;
      const results = ["a", "b", "c"].map((id) => result(id, { imageMatch: true }));
      library.on("POST", "/search", answer(results, { imageMatches }));
      expect((await searchFor("red car")).find("search-pictures")).toBeUndefined();
    },
  );

  it("leaves out text that only repeats the title", async () => {
    library.imageUnderstanding = true;
    const photo = { documentType: "photo", title: "IMG_0042.HEIC" };
    library.on(
      "POST",
      "/search",
      answer([
        result("bare", { ...photo, chunkText: "Photo IMG_0042.HEIC" }),
        result("telling", { ...photo, chunkText: "Photo IMG_0042.HEIC in Lisbon" }),
      ]),
    );
    const ui = await searchFor("lisbon");
    const text = (id: string) =>
      (ui.get(`search-document-${id}`).props.subtitleSpans as { text: string }[])
        .map((span) => span.text)
        .join("");
    expect(text("bare")).not.toContain("IMG_0042");
    expect(text("telling")).toContain("in Lisbon");
  });

  it.each([false, undefined])(
    "shows a preview in its own shape and says nothing of pictures, without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      const preview = { url: "/documents/a/preview", width: 300, height: 200 };
      const photo = { documentType: "photo", title: "IMG_0042.HEIC" };
      const bare = { ...photo, chunkText: "Photo IMG_0042.HEIC", preview, imageMatch: true };
      library.on("POST", "/search", answer([result("a", bare)], { imageMatches: 18 }));
      library.on("GET", "/documents/a/preview", () => PICTURE);
      const ui = await searchFor("harbour");
      expect(ui.find("search-pictures")).toBeUndefined();
      const { badge, subtitleSpans } = ui.get("search-document-a").props;
      expect(badge).toBeUndefined();
      expect(JSON.stringify(subtitleSpans)).toContain("Photo IMG_0042.HEIC");
      const pictures = ui.all().filter((node) => node.kind === "image");
      expect(pictures.map((node) => node.props)).toMatchObject([
        { aspectRatio: 1.5, maxHeight: 64 },
      ]);
    },
  );

  it("searches again when Image Understanding is turned on or off", async () => {
    const results = Array.from({ length: 12 }, (_, i) => result(`p${i}`, { imageMatch: i < 3 }));
    library.on("POST", "/search", () =>
      library.imageUnderstanding ? answer(results, { imageMatches: 18 }) : answer(results),
    );
    const { app, ui } = await open();
    await ui.act("library-search-input", "submit", "red car");
    expect(ui.find("search-pictures")).toBeUndefined();
    await library.switchImageUnderstanding(app, true);
    await ui.settle();
    await ui.act("search-pictures-toggle");
    expect(ui.get("search-pictures").props.title).toBe("Showing only pictures");
    await library.switchImageUnderstanding(app, false);
    await ui.settle();
    expect(ui.find("search-pictures")).toBeUndefined();
    expect(library.to("POST", "/search").at(-1)!.body).not.toHaveProperty("imagesOnly");
  });

  it("says that only exact words work while the library starts", async () => {
    library.on("GET", "/search/readiness", {
      indexer: { status: "loading-model", progress: 0.4 },
    });
    const { ui } = await open();
    expect(ui.get("search-readiness").props.title).toBe("Search is still starting");
  });

  it("offers to choose a model when there is none to search by meaning", async () => {
    library.on("GET", "/search/readiness", {
      indexer: { status: "disabled", reason: "No model", keywordIndexingActive: true },
    });
    const { app, ui } = await open();
    expect(ui.get("search-readiness").props.expanded).toBe(false);
    await ui.act("search-readiness", "toggle", true);
    expect(ui.text()).toContain("No model");
    await ui.act("search-choose-model");
    expect(app.nav.place).toBe("settings");
  });

  it("explains why “me” finds nothing before the owner said who they are", async () => {
    const advice = async (notice: object) => {
      library.on("POST", "/search", answer([], { notices: [{ message: "x", ...notice }] }));
      const { ui } = await open();
      await ui.act("library-search-input", "submit", "from:me after:someday");
      return ui.get("search-nothing").props.message;
    };
    const unknown = expect.stringContaining("which person is you");
    const me = { filter: "person", level: "error", token: "from:me" };
    expect(await advice(me)).toEqual(unknown);
    for (const other of [
      { ...me, level: "info" },
      { ...me, token: "from:merida" },
      { filter: "date", level: "error", token: "after:someday" },
      { level: "error" },
    ]) {
      expect(await advice(other)).not.toEqual(unknown);
    }
  });

  it("offers to add a source to an empty library", async () => {
    library.on("GET", "/admin/sources", { items: [] });
    const { app, ui } = await open();
    expect(ui.find("library-search-input")).toBeDefined();
    expect(ui.find("library-search-sources")).toBeUndefined();
    expect(ui.get("search-no-sources").props.message).toContain("Your originals stay");
    await ui.act("library-source-setup");
    expect(app.nav.place).toBe("sources");
  });

  it("explains how to narrow a search to a source the library has", async () => {
    const { ui } = await open();
    await ui.act("search-guide-toggle", "toggle", true);
    expect(ui.get("search-examples-source").props.items).toMatchObject([
      { id: "source:mail" },
      { id: expect.stringMatching(/^source:mail:/) as string },
    ]);
  });

  it("starts with a query another page gave it", async () => {
    const { app, ui } = await open();
    showSearch(app, "from:Maya");
    await ui.settle();
    expect(ui.get("library-search-input").props.value).toBe("from:Maya");
    expect(texts()).toEqual(["from:Maya"]);
  });
});
