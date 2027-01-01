// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";

const text = z.string().trim().min(1);
const document = z.tuple([text, text]);
const offset = z.number().int().nonnegative();
const scene = z
  .object({
    id: text.regex(/^[a-z-]+$/u),
    language: text.regex(/^[a-z]{2}$/u),
    question: text,
    followUp: text,
    records: z.array(document).min(6).max(24),
    witnesses: z.tuple([offset, offset]),
    correction: document,
    arrival: document,
  })
  .strict();
export type Episode = z.infer<typeof scene>;
export type Entry = z.infer<typeof document>;

export function histories(input: unknown) {
  const examples = z.array(scene).min(2).parse(input);
  if (
    new Set(examples.map((s) => s.id)).size !== examples.length ||
    new Set(examples.map((s) => s.question)).size !== examples.length
  )
    throw Error("Duplicate history");
  for (const {
    records,
    witnesses: [a, b],
    followUp,
  } of examples) {
    if (!records[a] || !records[b] || a === b) throw Error("Invalid witnesses");
    if (
      ![a, b].every((i) =>
        records[i]!.some((part) => part.toLowerCase().includes(followUp.toLowerCase())),
      )
    )
      throw Error("The second query needs a clue shared by both witnesses");
    if (new Set(records.map(([, body]) => body)).size !== records.length)
      throw Error("Duplicate record");
  }
  return examples;
}

export const bank = () =>
  histories(JSON.parse(readFileSync(new URL("histories.json", import.meta.url), "utf8")));

export const controls = [
  "independent",
  "ambient",
  "separate",
  "guided",
  "repeat",
  "repeat-arrival",
  "repeat-expiry",
  "old-link",
  "old-link-arrival",
  "wrong-pair",
  "discarded",
  "linked",
  "sibling-stream",
  "same-source",
  "amendment",
  "second-label",
  "withdrawal",
  "rewrite",
  "crowded",
  "expiry",
  "other-owner",
  "new-question",
  "cancelled",
  "competing",
  "unclear",
] as const;
export type Change = (typeof controls)[number];

export function credit(
  wanted: readonly string[],
  first: readonly string[],
  later: readonly string[],
) {
  const covers = (ids: readonly string[]) => wanted.every((id) => ids.includes(id));
  return { first: Number(covers(first)), both: Number(covers([...first, ...later])) };
}
