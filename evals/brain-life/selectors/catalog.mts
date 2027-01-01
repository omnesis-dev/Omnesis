// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

const pins = {
  demo: "c4e62d1239b6351b287bb1a27215d7af30b72dcef018b8ba4f9c78c5af23970e",
  sealed: "7afbbc9668c1cdbb2b91d33b7916a33fa2ad9549224920863141c7f78f0688f8",
};
export type Split = keyof typeof pins;
const index = z.int().nonnegative();
const text = z
  .string()
  .trim()
  .min(6)
  .max(180)
  .regex(/^[^<>\n]+$/u);
const doc = z.tuple([z.string().min(2).max(80), text, z.enum(["wiki", "note"])]);
const selector = z.string().max(80);
const scene = z.tuple([
  z.array(doc).min(1).max(4),
  z.tuple([index, text]),
  z.tuple([text, selector, selector]),
  z.union([
    z.enum(["same", "midnight", "hours", "withdraw", "exclude", "arrival"]),
    z.tuple([z.literal("revise"), text]),
  ]),
]);
const key = z.tuple([index.nullable(), index.nullable()]);
export type Scene = z.infer<typeof scene>;

export function questions([, , [line, a, b]]: Scene) {
  if (line.split("{}").length !== 2 || a.trim() === b.trim())
    throw Error("Expected a single selector");
  return [a, b].map((s) => line.replace("{}", () => s).trim());
}

export function catalog(split: Split) {
  const read = (path: string) =>
    readFileSync(
      new URL((split === "sealed" ? "sealed/" : "demo-") + path + ".jsonl", import.meta.url),
      "utf8",
    );
  const data = read("requests"),
    labels = read("targets");
  const digest = createHash("sha256").update(data).update("\0").update(labels).digest("hex");
  if (digest !== pins[split]) throw Error("Unexpected selector cases");
  const parse = (raw: string) =>
    raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
  const rows = parse(data).map((v) => scene.parse(v)),
    targets = parse(labels).map((v) => key.parse(v));
  if (rows.length !== targets.length || (split === "sealed" && rows.length < 60))
    throw Error("Incomplete trials");
  const seen = new Set<string>();
  for (const [i, row] of rows.entries()) {
    const [docs, [prior], , change] = row,
      expected = targets[i]!;
    const bodies = docs.map((d) => d[1]);
    if (
      prior >= docs.length - Number(change === "arrival") ||
      expected[0] === expected[1] ||
      expected.some(
        (id) =>
          id !== null &&
          (id >= docs.length || (id === prior && (change === "withdraw" || change === "exclude"))),
      ) ||
      new Set(bodies).size !== bodies.length ||
      (Array.isArray(change) && bodies.includes(change[1]))
    )
      throw Error("Impossible contrast");
    for (const q of questions(row)) {
      if (q.length < 5 || seen.has(q)) throw Error("Repeated prompt");
      seen.add(q);
    }
  }
  return { rows, targets, digest };
}
