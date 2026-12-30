// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { books, collection, prepare, join } from "../../../brain-life/sections/cases.mts";
import { evaluate, summary } from "../../../brain-life/sections/run.mts";

it("gives each reader a separate life without questions, keys or answers", () => {
  const seen = new Set();
  for (const book of books) {
    const { edition, rows, requests } = collection(book, seen);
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
