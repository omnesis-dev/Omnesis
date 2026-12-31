// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  collect,
  coverage,
  openSnapshot,
  reader,
} from "../../../brain-life/sections/originals.mts";
import { lookup, redate } from "../../../brain-life/sections/neighbors.mts";
import { assessRead } from "../../../brain-life/sections/follow.mts";
import {
  almanac,
  winter,
  solstice,
  prepareSeasons,
  attachQuestions,
} from "../../../brain-life/sections/seasons.mts";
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

it("shows the date alongside relative evidence, but grants citation rights only for actual reads", async () => {
  const volume = openVolume("cirrus");
  const request = volume.requests.find(
    (q) => q.kind === "missing" && q.q.includes("Bento e a escada"),
  );
  expect(request.q).toContain("presilhas");
  // A note saying 'today' has a visible creation date. Asking for its
  // date had been an accidental answerable control in this library.
  const record = [...volume.rows.values()].find((row) =>
    row.body.includes("assinou hoje a adoção"),
  );
  const source = await openSnapshot(Date.parse("2026-12-20T22:05:00Z"), volume);
  try {
    const { text, records, verifyAnnotations } = await lookup(
      source,
      { ...request, q: record.title },
      true,
    );
    expect(text).toContain(record.at);
    expect(records.find((r) => r.id === record.id)?.body).toBe(record.body);
    const quote = "A Mina assinou hoje a adoção";
    expect(await verifyAnnotations([{ documentId: record.id, quote }])).toBe(true);
    expect(await verifyAnnotations([{ documentId: record.id, quote: quote + " amanhã" }])).toBe(
      false,
    );
    const other = [...volume.rows.values()].find((row) => !records.some((r) => r.id === row.id));
    expect(
      await verifyAnnotations([{ documentId: other.id, quote: other.body.slice(0, 52) }]),
    ).toBe(false);
  } finally {
    source.close();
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
  expect(() => prepareSeasons(raw)).toThrow("Unexpected number of observations");
});

it.each([
  ["Almanac", almanac, 3, 40, 12, 8],
  ["Winter", winter, 2, 40, 12, 8],
  ["Solstice", solstice, 2, 48, 14, 12],
])(
  "keeps %s questions apart from their pages and overviews",
  (_title, load, n, count, overview, joins) => {
    const perChapter = count + joins + 4;
    const chapters = load();
    expect(chapters).toHaveLength(n);
    const keys = new Set();
    for (const {
      collection: { rows, edition, requests },
    } of chapters) {
      expect(rows.size).toBe(count);
      expect(edition.pages).toHaveLength(2);
      expect(edition.overview).toHaveLength(overview);
      const blind = JSON.stringify([edition, ...rows.values()]);
      expect(requests).toHaveLength(perChapter);
      expect(requests.filter((r) => r.kind === "missing")).toHaveLength(4);
      expect(requests.filter((r) => r.kind === "bridge")).toHaveLength(joins);
      for (const r of requests) {
        keys.add(r.id);
        expect(blind).not.toContain(r.q);
        for (const part of r.proof) expect(rows.get(part.doc).body).toContain(part.quote);
      }
    }
    expect(keys.size).toBe(perChapter * n);
  },
);

it("needs both originals inside the first three distinct pointers for a complete join", () => {
  const { collection: c } = almanac()[0];
  const q = c.requests.find((r) => r.kind === "bridge");
  const page = c.edition.pages.find((p) => p.id === q.page);
  const pointer = ({ id, doc }) => ({ claimId: id, documentId: doc });
  const [a, b] = q.proof.map((part) => pointer(page.claims.find((p) => p.doc === part.doc)));
  const [x, y] = page.claims
    .map(pointer)
    .filter((p) => !q.proof.some((part) => p.documentId === part.doc));
  const score = (...items) => coverage(items, page, q.proof);
  expect(score(a, a, x, b)).toMatchObject({
    first: true,
    topThree: true,
    complete: true,
    necessary: 2,
    other: 1,
  });
  expect(score(x, a, y, b)).toMatchObject({
    first: false,
    topThree: false,
    complete: true,
    necessary: 2,
    other: 2,
  });
  expect(score(a)).toMatchObject({ first: true, topThree: false, complete: false, necessary: 1 });
  expect(score()).toMatchObject({ first: false, topThree: false, complete: false, necessary: 0 });
  expect(coverage([x, x], page, [])).toMatchObject({
    first: false,
    topThree: false,
    complete: false,
    other: 1,
  });
  expect(() => score({ ...a, documentId: b.documentId })).toThrow("Wrong original");
  expect(() => coverage([], page, [q.proof[0], q.proof[0]])).toThrow("Invalid proof");
});

it("keeps the actual owner read independent of the grader's key on a twenty-record page", async () => {
  const { collection, now } = almanac()[0];
  const r = collection.requests[0];
  const [a, b] = await collect(now, {
    ...collection,
    requests: [r, { ...r, proof: [], answer: "" }],
  });
  expect(a.docs.length).toBeGreaterThan(0);
  expect(a.docs).toEqual(b.docs);
  expect(a.bytes).toBe(b.bytes);
  expect(b.complete).toBe(false);
  expect(b.other).toBe(a.docs.length);
});

it("requires the right quote on each actual original and counts abstentions separately", () => {
  const { collection: c } = winter()[0];
  const { proof, answer } = c.requests.find((r) => r.kind === "bridge");
  const documents = proof.map((p) => c.rows.get(p.doc));
  const citations = proof.map((p) => ({ documentId: p.doc, quote: p.quote }));
  expect(assessRead(proof, documents, { answer, citations })).toMatchObject({
    complete: true,
    grounded: true,
  });
  expect(assessRead(proof, documents.slice(1), { answer, citations })).toMatchObject({
    complete: false,
    grounded: false,
    invalidQuote: true,
  });
  expect(
    assessRead(proof, documents, { answer, citations: [...citations, citations[0]] }).grounded,
  ).toBe(false);
  expect(
    assessRead(proof, documents, {
      answer,
      citations: citations.map((c, i) => ({ ...c, quote: citations[1 - i].quote })),
    }),
  ).toMatchObject({ invalidQuote: true, grounded: false });
  expect(assessRead([], documents, { answer: "", citations: [] })).toMatchObject({
    abstained: true,
    grounded: false,
    extra: 2,
  });
  expect(assessRead([], documents, { answer, citations: [] })).toMatchObject({
    abstained: false,
    grounded: false,
    extra: 2,
  });
});

it("keeps one chapter clock across full and capped owner deliveries", async () => {
  const { now, collection } = solstice()[0];
  const source = await openSnapshot(now, collection);
  try {
    const request = collection.requests[0];
    const ids = new Set();
    for (const capped of [false, true]) {
      const read = reader(source.gatewayDb, now, capped);
      const result = await read(request.page, request.q);
      const { document } = JSON.parse(result.text).items[0];
      ids.add(document.id);
      expect(document.updatedAt.split(" ")[0]).toBe(new Date(now).toISOString());
    }
    expect(ids.size).toBe(1);
  } finally {
    source.close();
  }
});

it("uses the owner tool, the actual character limit and receipt checks on a dense library", async () => {
  const { now, collection } = winter()[0];
  const results = await collect(now, collection, true);
  expect(results.map((r) => r.id)).toEqual(collection.requests.map((r) => r.id));
  for (const r of results) {
    expect(r.bytes).toBeGreaterThan(0);
    if (r.cut) expect(r.docs).toEqual([]);
    if (r.proofComplete) expect(r.complete).toBe(true);
  }
});

it("permutes only the independent source timestamps before opening a search snapshot", () => {
  const book = openVolume("cirrus");
  const before = JSON.stringify([...book.rows]);
  const dates = (b, page) => page.claims.map((c) => b.rows.get(c.doc).at);
  const sequence = redate(book, "sequence");
  const reverse = redate(book, "reverse");
  for (const p of book.edition.pages) {
    const expected = dates(book, p).sort();
    expect(dates(sequence, p)).toEqual(expected);
    expect(dates(reverse, p)).toEqual([...expected].reverse());
  }
  for (const b of [sequence, reverse, redate(book, "batch")]) {
    expect(b.requests).toBe(book.requests);
    expect(b.edition).toBe(book.edition);
    for (const [id, row] of b.rows) expect(row).toEqual({ ...book.rows.get(id), at: row.at });
  }
  expect(new Set([...redate(book, "batch").rows.values()].map((r) => r.at)).size).toBe(1);
  expect(JSON.stringify([...book.rows])).toBe(before);
});
