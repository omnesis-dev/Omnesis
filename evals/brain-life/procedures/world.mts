// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const text = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^<>\r]+$/u);
const field = z.strictObject({
  code: text.regex(/^[A-Z]{3}-[0-9]{5}$/u),
  tag: text,
  title: text,
  note: text.min(80).max(215),
  value: text.min(3).max(32),
  question: text,
});
const job = z.strictObject({
  name: text,
  title: text,
  overview: text.min(140).max(320),
  first: field,
  second: field,
});
const family = z.strictObject({
  language: text,
  collection: text,
  episodes: z.array(job).length(6),
});
export type Family = z.infer<typeof family>;

export function families(data: unknown) {
  const tasks = z.array(family).min(1).parse(data);
  const unique = new Set<string>();
  for (const f of tasks) {
    const { episodes } = f;
    if (
      episodes.filter(
        ({ overview, first, second }) =>
          overview.indexOf(first.code) < overview.indexOf(second.code),
      ).length !== 3
    )
      throw Error("Unbalanced order");
    for (const r of episodes) {
      if (!r.title.includes(f.collection) || !r.title.includes(r.name))
        throw Error("Missing title");
      for (const k of ["first", "second"] as const) {
        const s = r[k],
          t = r[k === "first" ? "second" : "first"];
        if (
          unique.has(s.code) ||
          !s.title.startsWith(s.code) ||
          episodes[0]![k].tag !== s.tag ||
          r.overview.split(s.code).length !== 2 ||
          r.overview.split(s.tag).length !== 2 ||
          s.note.split(s.value).length !== 2 ||
          !s.question.includes(r.name) ||
          [s.value, t.value, s.code, t.code, s.tag, t.tag].some((a) => s.question.includes(a)) ||
          [s.value, t.value].some((a) => r.overview.includes(a)) ||
          [s.tag, f.collection, r.name, t.code, t.value].some(
            (a) => s.title.includes(a) || s.note.includes(a),
          ) ||
          s.note.includes(s.code) ||
          r.title.includes(s.code)
        )
          throw Error("Inconsistent example");
        unique.add(s.code);
      }
    }
  }
  return tasks;
}

export type Original = { id: string; channel: string; title: string; body: string; at: string };
export type Lesson = { question: string; cited: [string, string] };
export type Request = {
  question: string;
  topic: string;
  past: Lesson[];
  conflicts: string[];
  required: [string, string];
  phrases: [string, string];
};
export function grade(request: Request, opened: ReadonlyMap<string, string>) {
  const complete = request.required.every((id, i) => opened.get(id)?.includes(request.phrases[i]!));
  const conflicts = request.conflicts.filter((id) => opened.has(id));
  return { complete, clean: complete && !conflicts.length, conflicts };
}
export type Library = { rows: Map<string, Original>; requests: Request[] };
export type Change = "same" | "rename" | "drift" | "duplicate";

function swap(s: string, a: string, b: string) {
  if (a.includes(b) || b.includes(a) || s.includes("\0")) throw Error("Unsafe swap");
  return s
    .replace(a, "\0")
    .replace(b, () => a)
    .replace("\0", () => b);
}

/** Separate the private grading script from the retrievable library.
 * Variants keep every answer and code in place. Change only the format
 * of the current record, or add another record with the same reference. */
export function library(tasks: Family[], change: Change = "same"): Library {
  const requests: Request[] = [];
  const all: Original[] = [];
  const histories: Lesson[][] = [];
  for (const f of tasks) {
    const topic = hash("topic/" + f.collection);
    const history: Lesson[] = [];
    histories.push(history);
    for (const [i, r] of f.episodes.entries()) {
      const prior = i < 3;
      const { first, second } = r;
      const at = new Date(Date.UTC(2026, 7, i * 4 + 1)).toISOString();
      const add = (channel: string, title: string, body: string) => {
        const id = hash("record/" + title);
        all.push({ id, channel, title, body, at });
        return id;
      };
      const overview =
        prior || change === "same" || change === "duplicate"
          ? r.overview
          : change === "drift"
            ? swap(r.overview, first.tag, second.tag)
            : r.overview.replace(first.tag, "[...]").replace(second.tag, "[...]");
      const root = add("projects", r.title, overview);
      const a = add("journal", first.title, first.note);
      const b = add("journal", second.title, second.note);
      const copies: string[] = [];
      if (!prior && change === "duplicate") {
        for (const [s, t] of [
          [first, second],
          [second, first],
        ] as const)
          copies.push(add("journal", t.title.replace(t.code, s.code) + " · 2", t.note));
      }
      for (const [s, id, other] of [
        [first, a, b],
        [second, b, a],
      ] as const) {
        const cited: [string, string] = [root, id];
        if (prior) history.push({ question: s.question, cited });
        else
          requests.push({
            question: s.question,
            topic,
            past: history,
            conflicts: [other, ...copies],
            required: cited,
            phrases: [s.code, s.value],
          });
      }
    }
  }
  // A user sorts out four activities in one sitting. Every later question
  // in this batch receives the same 24 demonstrations from those activities.
  // No selector gets the current topic, desired code, order or answer key.
  for (const q of requests) {
    const start = Math.floor(histories.indexOf(q.past) / 4) * 4;
    q.past = histories
      .slice(start, start + 4)
      .flat()
      .map((d) => ({
        question: d.question,
        cited: d.cited.toSorted() as [string, string],
      }))
      .sort((a, b) => hash(a.question).localeCompare(hash(b.question)));
  }
  const rows = new Map(all.sort((a, b) => a.id.localeCompare(b.id)).map((r) => [r.id, r]));
  if (rows.size !== all.length) throw Error("Duplicate synthetic title");
  return {
    rows,
    requests: requests.sort((a, b) => hash(a.question).localeCompare(hash(b.question))),
  };
}
