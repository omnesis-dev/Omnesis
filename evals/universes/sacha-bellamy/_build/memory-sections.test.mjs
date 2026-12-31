// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { prepareSeasons, attachQuestions } from "../../../brain-life/sections/seasons.mts";
import { evaluateHint } from "../../../brain-life/sections/focus.mts";
import { catalog, choose, openVolume } from "../../../brain-life/sections/catalog.mts";
import { books, collection, prepare, join } from "../../../brain-life/sections/cases.mts";
import { candidates, cost, reachable } from "../../../brain-life/sections/reach.mts";
import { evaluate, summary, views } from "../../../brain-life/sections/run.mts";

it("scores the original behind a link separately from the page and the answer", () => {
  const c = collection("ink");
  const page = c.edition.pages[0];
  const q = c.requests.find((r) => r.page === page.id && r.kind === "compound");
  const included = page.claims.find((k) => q.proof.some((p) => p.doc === k.doc));
  const different = page.claims.find((k) => !q.proof.some((p) => p.doc === k.doc));
  const link = { ref: "wiki:" + page.id, targetClaimId: included.id };
  expect(evaluateHint(undefined, c, q)).toBe("none");
  expect(evaluateHint(link, c, q)).toBe("partial");
  expect(
    evaluateHint(link, c, { ...q, proof: q.proof.filter((p) => p.doc === included.doc) }),
  ).toBe("complete");
  expect(evaluateHint(link, c, { ...q, proof: [] })).toBe("absent");
  expect(evaluateHint(link, c, { ...q, page: c.edition.pages[1].id })).toBe("other_page");
  expect(evaluateHint({ ...link, targetClaimId: different.id }, c, q)).toBe("other_claim");
  expect(() => evaluateHint({ ...link, targetClaimId: "missing" }, c, q)).toThrow("Unresolvable");
});

it("gives each reader a separate life without questions, keys or answers", () => {
  const seen = new Set();
  expect(choose("all")).toEqual(books);
  expect(choose("independent")).toEqual(["cirrus", "elm"]);
  expect(choose("cirrus")).toEqual(["cirrus"]);
  expect(() => choose("../ink")).toThrow();
  expect(() => openVolume("other")).toThrow();
  for (const book of catalog) {
    const { edition, rows, requests } = openVolume(book, seen);
    expect(rows.size).toBe(61);
    expect(edition.pages).toHaveLength(10);
    expect(requests).toHaveLength(60);
    const materials = JSON.stringify([edition, ...rows.values()]);
    for (const r of requests) {
      const page = edition.pages.find((p) => p.id === r.page);
      expect(materials).not.toContain(r.q);
      expect(new Set(page.claims.map((k) => k.section)).size).toBeGreaterThan(1);
      for (const part of r.proof) {
        expect(page.claims.some((k) => k.doc === part.doc)).toBe(true);
        expect(rows.get(part.doc).body).toContain(part.quote);
      }
    }
    expect(requests.filter((r) => !r.proof.length)).toHaveLength(10);
  }
});

it("rejects a quote from another record despite a plausible label", () => {
  const read = (name) =>
    JSON.parse(
      readFileSync(new URL(`../../../brain-life/sections/${name}.json`, import.meta.url), "utf8"),
    );
  const pages = prepare(read("ink"));
  const raw = read("ink-questions");
  raw[0].asks[0].quotes[0] = raw[1].asks[0].quotes[0];
  expect(() => join(pages, raw)).toThrow("Invalid excerpt");
});

// The scorer measures what arrived. A different or empty key can
// never affect which sources the very same turn receives.
it("does not guide the first owner request with its proof key", async () => {
  const c = collection("ink");
  const r = c.requests[0];
  const rows = await evaluate({ ...c, requests: [r, { ...r, proof: [] }] }, "ordinary", true);
  expect(rows[0].opening.reads).toBe(rows[1].opening.reads);
  expect(rows[0].opening.bytes).toBe(rows[1].opening.bytes);
  expect(rows[1].opening.complete).toBe(0);
  expect(rows[1].opening.missed).toBe(rows[1].opening.open);
  const result = summary(rows).all;
  expect(result.n).toBe(2);
  expect(result.opening.reads).toBe(2 * rows[0].opening.reads);
});

it("presents every question exactly once in each view, leaving that subject old", () => {
  const c = collection("ink");
  for (const mode of ["ordinary", "short", "busy"]) {
    const seen = [];
    for (const { rows, requests } of views(c, mode)) {
      for (const r of requests) {
        const page = c.edition.pages.find((p) => p.id === r.page);
        seen.push(r.id);
        for (const { doc } of page.claims) expect(rows.get(doc).at).toBe(c.rows.get(doc).at);
      }
    }
    expect(seen.sort()).toEqual(c.requests.map((r) => r.id).sort());
  }
});

it("exposes only qualified originals and charges the serialized packet exactly once", () => {
  const rows = new Map(
    ["bat", "moon"].map((id, i) => [
      id,
      {
        id,
        title: 'Scene "' + i + '"',
        at: "2026-02-01T00:00:00.000Z",
        body: i ? "Café at dusk." : "城の門。",
      },
    ]),
  );
  const page = {
    pageId: "night",
    title: "Lantern lights",
    candidates: [...rows.values()].map((r) => ({
      doc: r.id,
      claimId: "label-" + r.id,
      section: "Evening",
      claim: "Paint the " + r.id,
      body: r.body,
    })),
  };
  const q = "Where should I hang the lanterns?";
  const allowed = candidates(q, { gate: "eligible", page }, rows);
  const blocked = candidates(q, { gate: "rival" }, rows);
  expect(blocked).toMatchObject({ pageId: null, title: null, candidates: [] });
  expect(() => candidates(q, { gate: "rival", page }, rows)).toThrow(/disclosure/);
  expect(() =>
    candidates(q, { gate: "eligible", page: { ...page, need: ["moon"] } }, rows),
  ).toThrow();
  expect(() => candidates(q, { gate: "eligible", page }, new Map())).toThrow(/original/);
  const wire = JSON.stringify(
    [...rows.values()].map(({ id, title, at, body }) => ({
      documentId: id,
      title,
      created: at,
      content: body,
    })),
  );
  const key = { need: ["bat", "moon"], quotes: ["門", "Café"] };
  expect(cost(allowed, key.need)).toEqual({
    units: wire.length,
    bytes: allowed.headerBytes + Buffer.byteLength(wire),
  });
  expect(cost(allowed, ["moon", "moon"])).toBeUndefined();
  expect(cost(allowed, ["moon", "absent"])).toBeUndefined();
  expect(cost(allowed, [])).toEqual({ units: 0, bytes: 0 });
  expect(reachable(allowed, key)).toBe(true);
  expect(reachable(blocked, key)).toBe(false);
  expect(reachable(allowed, { need: [], quotes: [] })).toBe(false);
  expect(reachable(allowed, { ...key, quotes: key.quotes.toReversed() })).toBe(false);
  expect(reachable({ ...allowed, budgetUnits: wire.length - 1 }, key)).toBe(false);
  expect(reachable({ ...allowed, budgetUnits: wire.length }, key)).toBe(true);
  expect(allowed).not.toHaveProperty("need");
  expect(allowed).not.toHaveProperty("quotes");
});

it("keeps independent proof keys and three distinct observations per page in every season", () => {
  const read = (name) =>
    JSON.parse(
      readFileSync(
        new URL("../../../brain-life/sections/" + name + ".json", import.meta.url),
        "utf8",
      ),
    );
  const raw = read("seasons"),
    asks = read("seasons-questions");
  const prepared = prepareSeasons(raw);
  for (const {
    chapter,
    collection: { rows, edition, requests },
    now,
  } of attachQuestions(prepared, asks)) {
    expect(chapter).toBeTruthy();
    expect(rows.size).toBe(24);
    expect([...rows.values()].every((r) => Date.parse(r.at) < now)).toBe(true);
    expect(edition.overview).toHaveLength(12);
    expect(new Set(edition.overview.map((o) => o.reference)).size).toBe(12);
    for (const p of edition.pages) {
      expect(p.claims).toHaveLength(6);
      expect(
        edition.overview.filter(
          (o) => p.claims.some((c) => c.id === o.reference) && p.id === o.pageId,
        ),
      ).toHaveLength(3);
    }
    expect(requests.filter((q) => q.kind === "simple")).toHaveLength(12);
    expect(requests.filter((q) => q.kind === "detail")).toHaveLength(12);
    expect(requests.filter((q) => q.proof.length === 2)).toHaveLength(4);
    expect(requests.filter((q) => q.proof.length === 0)).toHaveLength(4);
  }
  const first = asks[0].pages[0].asks[0];
  first.ids = [2];
  expect(() => attachQuestions(prepared, asks)).toThrow("Misaligned question");
  first.ids = [1];
  first.quotes = ["This is an invented excerpt."];
  expect(() => attachQuestions(prepared, asks)).toThrow("Invalid proof excerpt");
  const records = raw[0].pages[0].records;
  const present = records.find((r) => r.overview);
  delete present.overview;
  expect(() => prepareSeasons(raw)).toThrow("Expected three observations");
});
