// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Five separate views of one life. Each story has more supporting
 * observations than titles. Build its pages before opening the key. */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { isolate } from "../gateway.mjs";
import { hash } from "../interpretations/world.mjs";
import { measureCollection } from "./focus.mjs";
import type { History } from "../pockets/cases.mjs";
import type { Collection } from "./cases.mjs";

const text = z.string().regex(/^[^<>@\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const title = text.min(4).max(64);
const record = z.strictObject({
  heading: title,
  body: text.min(140).max(420),
  claim: text.min(44).max(130),
  overview: text.min(28).max(64).optional(),
});
export const seasonsShape = {
  chapters: 5,
  pages: 4,
  count: 6,
  overview: 3,
  joins: 1,
  controls: 1,
} as const;
export const almanacShape = {
  chapters: 3,
  pages: 2,
  count: 20,
  overview: 6,
  joins: 4,
  controls: 2,
} as const;
export const winterShape = { ...almanacShape, chapters: 2 } as const;
export const solsticeShape = { ...winterShape, count: 24, overview: 7, joins: 6 } as const;
type Shape = typeof seasonsShape | typeof almanacShape | typeof winterShape | typeof solsticeShape;

function schemas({ chapters, pages, count, joins, controls }: Shape) {
  const episodes = z
    .array(
      z.strictObject({
        chapter: title,
        at: z.iso.datetime(),
        pages: z
          .array(z.strictObject({ title, records: z.array(record).length(count) }))
          .length(pages),
      }),
    )
    .length(chapters);
  const question = z.strictObject({
    q: text.min(12).max(256),
    answer: z.union([text.max(520), z.literal("")]),
    ids: z.array(z.int().min(1).max(count)).max(2),
    quotes: z.array(text.min(12).max(420)).max(2),
  });
  const questions = z
    .array(
      z.strictObject({
        chapter: title,
        pages: z
          .array(
            z.strictObject({ title, asks: z.array(question).length(count + joins + controls) }),
          )
          .length(pages),
      }),
    )
    .length(chapters);
  return { episodes, questions };
}

const opaque = (s: string) => hash("seasons/" + s).slice(0, 24);
const order = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
function once(seen: Set<string>, s: string) {
  const key = s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]/gu, "");
  if (!key || seen.has(key)) throw Error("Duplicate material in Seasons");
  seen.add(key);
}
export function prepareSeasons(raw: unknown, shape: Shape = seasonsShape) {
  const { episodes } = schemas(shape);
  const seen = new Set<string>();
  let previous = 0;
  return episodes.parse(raw).map(({ at, chapter, pages }) => {
    const now = Date.parse(at);
    if (!(now > previous)) throw Error("Unordered snapshot");
    previous = now;
    once(seen, chapter);
    const rows: History["rows"] = new Map();
    const overview: Collection["edition"]["overview"] = [];
    const topics = pages.map(({ title, records }) => {
      const pageId = opaque(chapter + "/" + title);
      if (records.filter((r) => r.overview).length !== shape.overview)
        throw Error("Unexpected number of observations per topic");
      const claims = records.map(({ heading, body, claim, overview: label }) => {
        once(seen, body);
        once(seen, claim);
        const doc = opaque(body);
        const id = opaque(doc + "/" + claim);
        // Source order within the month is unspecified. Avoid inventing
        // a chronology that could tell the reader which original to choose.
        rows.set(doc, {
          id: doc,
          title: heading,
          body,
          channel: parseInt(doc[0]!, 16) % 2 ? "papers" : "notes",
          at: new Date(now - 3600000).toISOString(),
        });
        if (label) overview.push({ pageId, reference: id, text: label });
        return { id, text: claim, doc };
      });
      return { id: pageId, title, claims };
    });
    const edition = {
      pages: topics.slice().sort(order),
      overview: overview.sort((a, b) => a.reference.localeCompare(b.reference)),
    };
    return {
      now,
      chapter,
      topics,
      edition,
      rows: new Map([...rows].sort(([a], [b]) => a.localeCompare(b))),
    };
  });
}
export function attachQuestions(
  prepared: ReturnType<typeof prepareSeasons>,
  raw: unknown,
  shape: Shape = seasonsShape,
) {
  const { count, joins } = shape;
  const { questions } = schemas(shape);
  const seen = new Set<string>();
  return questions.parse(raw).map(({ chapter, pages }, i) => {
    const current = prepared[i]!;
    if (chapter !== current.chapter) throw Error("Mismatched snapshot");
    const { topics, rows, edition, now } = current;
    const requests = pages.flatMap(({ title, asks }, j) => {
      const page = topics[j]!;
      if (page.title !== title) throw Error("Mismatched topic");
      return asks.map(({ q, answer, ids, quotes }, k): Collection["requests"][number] => {
        once(seen, q);
        if (
          ids.length !== (k < count ? 1 : k < count + joins ? 2 : 0) ||
          quotes.length !== ids.length ||
          (k < count && ids[0] !== k + 1) ||
          !!answer.trim() !== !!ids.length
        )
          throw Error("Misaligned question");
        const proof = ids.map((n, h) => {
          const doc = page.claims[n - 1]!.doc;
          const quote = quotes[h]!;
          if (
            (ids[h - 1] ?? 0) >= n ||
            quote.trim().length < 12 ||
            !rows.get(doc)?.body.includes(quote)
          )
            throw Error("Invalid proof excerpt");
          return { doc, quote };
        });
        const linked = edition.overview.some((o) => o.reference === page.claims[k]?.id);
        const kind =
          k >= count + joins ? "missing" : k >= count ? "bridge" : linked ? "simple" : "detail";
        return { id: opaque(q), page: page.id, kind, q, answer, proof };
      });
    });
    return { chapter, now, collection: { rows, edition, requests } };
  });
}
function read(name: string): unknown {
  return JSON.parse(readFileSync(new URL("./" + name + ".json", import.meta.url), "utf8"));
}
export function seasons() {
  const prepared = prepareSeasons(read("seasons"));
  return attachQuestions(prepared, read("seasons-questions"));
}
export function almanac() {
  const prepared = prepareSeasons(read("almanac"), almanacShape);
  return attachQuestions(prepared, read("almanac-questions"), almanacShape);
}
export function winter() {
  const prepared = prepareSeasons(read("winter"), winterShape);
  return attachQuestions(prepared, read("winter-questions"), winterShape);
}
export function solstice() {
  const prepared = prepareSeasons(read("solstice"), solsticeShape);
  return attachQuestions(prepared, read("solstice-questions"), solsticeShape);
}
if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("Use no arguments");
  const restore = isolate();
  try {
    const rows = [];
    for (const { now, chapter, collection } of seasons())
      rows.push(...(await measureCollection(chapter, collection, now)));
    process.stdout.write(JSON.stringify(rows) + "\n");
  } finally {
    restore();
  }
}
