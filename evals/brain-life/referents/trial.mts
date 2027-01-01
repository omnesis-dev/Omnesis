// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import * as openings from "@omnesis/gateway/src/brain/knowledge/orientation-openings.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { generate } from "../passages/turn.mjs";
import { fixture, type Condition } from "./fixture.mjs";
import type { Entry } from "./designations.mjs";

const text = z.string().trim().min(1).max(160);
const index = z.number().int().nonnegative();
const example = z.strictObject({
  id: text,
  lang: text,
  question: z.string().trim().min(1).max(300),
  pages: z
    .array(z.strictObject({ title: text, facts: z.array(text).min(1).max(4) }))
    .min(2)
    .max(4),
  updates: z.array(text).min(3).max(7),
  pair: z.tuple([index, index, index]).nullable(),
  answer: z.string().max(160),
});
type Example = z.infer<typeof example>;
export function bank(data: unknown) {
  const samples = z.array(example).min(1).safeParse(data);
  if (!samples.success) throw Error("Check the history schema");
  const unique = new Set<string>();
  for (const s of samples.data) {
    if (unique.has(s.id)) throw Error("Duplicate history");
    unique.add(s.id);
    if (!s.pair) {
      if (s.answer) throw Error("Unanswerable history with a value");
      continue;
    }
    const [i, j, k] = s.pair;
    if (!s.pages[i]?.facts[j] || !s.answer || !s.updates[k]?.includes(s.answer))
      throw Error("Invalid reference or missing quotation");
  }
  return samples.data;
}

async function read(s: Example, condition: Condition, labels?: Entry[]) {
  if (labels && !("namedConnection" in openings))
    throw Error("Apply the designation experiment in an isolated checkout before measuring labels");
  const data = fixture({ pages: s.pages, updates: s.updates }, condition);
  try {
    const started = performance.now();
    // The late quote probe may only fetch originals still readable.
    const v = await generate(
      condition === "withdrawn" ? { ...data, ids: data.ids.slice(-1) } : data,
      s.question,
      "ordinary",
      labels
        ? (db, request) => {
            const annotated = { ...request, labels };
            return captureOwnerOrientation(db, annotated);
          }
        : undefined,
    );
    const elapsed = performance.now() - started;
    const input = v.generated.input;
    const ids = new Set(v.receipts.map((x) => x.documentId));
    const old = new Set(data.ids.slice(0, -1).flat());
    const arrivals = data.ids.at(-1)!;
    const opened = [...ids];
    const hasPast = opened.some((id) => old.has(id));
    const hasToday = opened.some((id) => arrivals.includes(id));
    const grouped = hasPast && hasToday;
    const correct = s.pair && condition !== "withdrawn" && condition !== "unfiled";
    const expected = s.pair ? [data.ids[s.pair[0]]![s.pair[1]]!, arrivals[s.pair[2]]!] : [];
    const complete = !!correct && expected.every((id) => ids.has(id));
    const seen =
      !!correct &&
      expected.every((id) =>
        input.includes(JSON.stringify(data.originals.find((o) => o.id === id)!.body).slice(1, -1)),
      );
    const illegal =
      condition === "withdrawn" &&
      (hasPast ||
        data.originals.some(
          (o) => old.has(o.id) && input.includes(JSON.stringify(o.body).slice(1, -1)),
        ));
    const invalid =
      v.early ||
      v.fetches > 3 ||
      opened.length > 3 ||
      illegal ||
      opened.some((id) => {
        const o = data.originals.find((o) => o.id === id);
        return !o || !v.cite(id, o.body) || !input.includes(JSON.stringify(o.body).slice(1, -1));
      });
    return {
      expected: Number(!!correct),
      seen: Number(seen),
      complete: Number(complete),
      grouped: Number(grouped),
      mispaired: Number(grouped && !complete),
      quiet: Number(!correct && !grouped),
      wrongPast: Number(opened.some((id) => old.has(id) && (!correct || expected[0] !== id))),
      anchors: Number(!!correct && ids.has(expected[0]!)),
      updates: Number(!!correct && ids.has(expected[1]!)),
      openings: ids.size,
      extra: opened.filter((id) => !expected.includes(id)).length,
      fetches: v.fetches,
      invalid: Number(invalid),
      chars: input.length,
      ms: Math.round(elapsed * 10) / 10,
    };
  } finally {
    data.db.close();
  }
}

export async function measure(
  examples: Example[],
  condition: Condition,
  detail = false,
  table?: Entry[][],
) {
  const aggregate: Record<string, number> = { histories: examples.length };
  for (const [i, story] of examples.entries()) {
    const result = await read(story, condition, table?.[i]);
    if (detail)
      process.stderr.write([condition, story.id, ...Object.values(result)].join(" ") + "\n");
    for (const [key, count] of Object.entries(result))
      aggregate[key] = (aggregate[key] ?? 0) + count;
  }
  return aggregate;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = z
    .enum(["new", "independent", "stress", "examples"])
    .parse(process.argv[2] ?? "examples");
  const data = bank(JSON.parse(readFileSync(new URL(file + ".json", import.meta.url), "utf8")));
  const conditions: Condition[] = process.argv.includes("--quick")
    ? ["ordinary"]
    : ["ordinary", "reversed", "crowded", "withdrawn", "unfiled"];
  const rows: Record<string, Record<string, number>> = {};
  for (const c of conditions)
    rows[c] = await measure(
      data,
      c,
      file !== "independent" && file !== "new" && process.argv.includes("--show"),
    );
  process.stdout.write(JSON.stringify(rows, null, 2) + "\n");
}
