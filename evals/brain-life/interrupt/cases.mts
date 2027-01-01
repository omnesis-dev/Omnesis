// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

export const exact = <T,>(a: T[], b: T[]) =>
  a.length === b.length &&
  new Set(a).size === a.length &&
  new Set(b).size === b.length &&
  a.every((v) => b.includes(v));

const line = z
  .string()
  .max(1024)
  .refine((s) => !!s.trim());
const note = z.tuple([line, line]);
const index = z.number().int().nonnegative();
const situation = z.object({
  pages: z
    .array(z.tuple([line, line], line))
    .min(1)
    .max(3),
  note,
  link: z.tuple([z.enum(["replies-to", "part-of-thread"]), index]).optional(),
  shared: z.boolean().optional(),
  older: z.boolean().optional(),
});

const kind = z.enum([
  "quiet",
  "explicit",
  "dispute",
  "scope",
  "proposal",
  "incidental",
  "history",
  "quote",
  "equivalent",
]);
const sample = situation
  .extend({
    kind,
    field: z.enum(["person", "place", "time", "items", "amount", "access", "status"]),
    language: z.enum(["en", "de", "fr", "it", "es", "pt", "nl", "ja"]),
    review: z.array(index),
    why: z.string().trim().min(22),
  })
  .strict();

export type Situation = z.infer<typeof situation>;
export type Sample = z.infer<typeof sample>;
export type Note = z.infer<typeof note>;
export type Split = "demo" | "sealed";

export const files = {
  demo: "7313a95583bde482cc8507102b7206fb1fa4755eef20854f8aea1608ea2006ff",
  sealed: "2dbda0c633a6310853b58eb61b17d73ccb1afd6eb1ffcd7ee8b565797ddb5ea6",
  ambient: "5bb1fd389a3bdef87508b865f2c7a69daf79ae1b52b50434b8b507de7f2c6ad6",
};
export const counts = {
  demo: { histories: 24, facts: 51, changes: 13 },
  sealed: { histories: 64, facts: 139, changes: 36 },
};

function rows(file: keyof typeof files): unknown[] {
  const data = readFileSync(new URL(file + ".jsonl", import.meta.url));
  if (createHash("sha256").update(data).digest("hex") !== files[file])
    throw new Error("Input changed after protocol freeze");
  return data
    .toString("utf8")
    .trimEnd()
    .split("\n")
    .map((value) => JSON.parse(value));
}

// Validate the ordinal oracle before opening a database. Labels, groups and
// explanations do not cross the boundary into the simulated user's store.
export function stimulus(item: Sample): Situation {
  return situation.parse(item);
}

export function validate(item: unknown): Sample {
  const row = sample.parse(item);
  const n = row.pages.reduce((total, page) => total + page.length - 1, 0);
  if (
    n < 2 ||
    n > 8 ||
    new Set(row.review).size !== row.review.length ||
    row.review.some((i) => i >= n) ||
    (row.link && row.link[1] >= n) ||
    row.review.length > 0 !== ["quiet", "explicit", "dispute"].includes(row.kind)
  )
    throw new Error("Invalid claim labels");
  return row;
}

export function loadCases(split: Split) {
  const samples = rows(split).map(validate);
  const ambient = rows("ambient").map((value) => note.parse(value));
  const facts = samples.flatMap((item) => item.pages.flatMap((p) => p.slice(1)));
  const all = [...facts, ...samples.map((item) => item.note[1]), ...ambient.map((n) => n[1])];
  const expected = counts[split];
  if (
    samples.length !== expected.histories ||
    samples.filter((s) => s.review.length).length * 2 !== expected.histories ||
    samples.flatMap((s) => s.review).length !== expected.changes ||
    facts.length !== expected.facts ||
    new Set(samples.map((s) => s.kind)).size !== kind.options.length ||
    ambient.length !== 32 ||
    new Set(all).size !== all.length
  )
    throw new Error("Incomplete trial");
  return { samples, ambient };
}
