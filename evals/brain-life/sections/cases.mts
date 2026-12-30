// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import { hash } from "../interpretations/world.mjs";
import { instant, type History } from "../pockets/cases.mjs";
import type { Edition } from "../pockets/library.mjs";

const text = z.string().regex(/^[^<>@\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const title = text.min(7).max(44);
const story = z
  .array(
    z.strictObject({
      title,
      language: text.regex(/^[a-z]{2}$/u),
      records: z.array(
        z.strictObject({
          heading: z.union([z.literal(""), text.min(4).max(60)]),
          body: text.min(145).max(360),
          section: text.min(4).max(48),
          claim: text.min(46).max(148),
        }),
      ),
    }),
  )
  .length(10);
const questions = z
  .array(
    z.strictObject({
      title,
      asks: z
        .array(
          z.strictObject({
            q: text.min(17).max(196),
            answer: text.max(500),
            ids: z.array(z.int().positive()).max(2),
            quotes: z.array(text.min(8).max(360)).max(2),
          }),
        )
        .length(6),
    }),
  )
  .length(10);
const sizes = [3, 3, 4, 4, 5, 5, 6, 7, 10, 14];
export const books = ["ink", "dune", "pool"] as const;
export type Book = (typeof books)[number];
const opaque = (key: string) => hash("case/" + key).slice(0, 24);
const distinct = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}\p{M}]/gu, "");
const order = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
function add(seen: Set<string>, s: string) {
  const key = distinct(s);
  if (!key || seen.has(key)) throw Error("Repeated record, topic or question");
  seen.add(key);
}

// The publisher sees the prior life alone, before any requests or answers
// are read. IDs use content rather than a topic number or question order.
export function prepare(raw: unknown, seen = new Set<string>()) {
  const topics = story.parse(raw);
  const rows: History["rows"] = new Map();
  const unsorted = topics.map(({ title, records }, i) => {
    if (records.length !== sizes[i] || new Set(records.map((r) => r.section)).size < 2)
      throw Error("Unexpected page size or layout");
    add(seen, title);
    const claims = records.map(({ heading, body, section, claim }) => {
      add(seen, body);
      const doc = opaque(body);
      const days = 40 + (parseInt(hash(doc).slice(0, 5), 16) % 290);
      rows.set(doc, {
        id: doc,
        title: heading,
        body,
        channel: parseInt(hash(doc).slice(5, 7), 16) % 2 ? "papers" : "notes",
        at: new Date(instant - days * 86_400_000).toISOString(),
      });
      return { id: opaque(doc + "/" + claim), section, text: claim, doc };
    });
    return { id: opaque(title), title, claims };
  });
  const pages = unsorted.slice().sort(order);
  const edition: Edition = {
    pages,
    overview: pages.map((p) => ({
      pageId: p.id,
      reference: p.claims[0]!.id,
      text: p.claims[0]!.text,
    })),
  };
  return { topics, edition, rows: new Map([...rows].sort(([a], [b]) => a.localeCompare(b))) };
}
export function join(prepared: ReturnType<typeof prepare>, raw: unknown, seen = new Set<string>()) {
  const kinds = ["simple", "detail", "compound", "bridge", "missing", "indirect"] as const;
  const { topics, edition, rows } = prepared;
  const requests = questions.parse(raw).flatMap(({ title, asks }, i) => {
    const topic = topics[i]!;
    if (title !== topic.title) throw Error("Misaligned topic");
    const page = edition.pages.find((p) => p.title === title)!;
    return asks.map(({ ids, q, quotes, answer }, j) => {
      add(seen, q);
      const kind = kinds[j]!;
      if (
        ids.length !== quotes.length ||
        (kind === "indirect" ? ids.length < 1 : ids.length !== [1, 1, 2, 2, 0][j]) ||
        topics.some((p) => q.includes(p.title) !== (p === topic && kind !== "indirect"))
      )
        throw Error("Mislabeled request");
      const proof = ids.map((n, k) => {
        const record = topic.records[n - 1];
        const quote = quotes[k]!;
        if (
          !record ||
          n <= (ids[k - 1] ?? 0) ||
          quote.trim().length < 8 ||
          !record.body.includes(quote)
        )
          throw Error("Invalid excerpt");
        return { doc: opaque(record.body), quote };
      });
      return { page: page.id, id: opaque(q), q, kind, answer, proof };
    });
  });
  return { rows, edition, requests };
}
const read = (file: string): unknown =>
  JSON.parse(readFileSync(new URL(file + ".json", import.meta.url), "utf8"));
export function collection(book: Book, seen = new Set<string>()) {
  if (!books.includes(book)) throw Error("Unknown library");
  const pages = prepare(read(book), seen);
  return join(pages, read(book + "-questions"), seen);
}
export type Collection = ReturnType<typeof collection>;
