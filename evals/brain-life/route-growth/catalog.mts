// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

const pins = {
  groves: "2d2abde86214129861ffab2b80c00bb5ca2c5c1c224bfb3ddaae9497637e3ece",
  lake: "d6bce56bd9c3c33fcf0b94f7e5cc70254b3d8321f82929acc6c100c79d3a3382",
  inlet: "40bc4f37236d9b22dca011d9c189f69576bd93b77999cb28ab1fc51c2f2475c0",
  outer: "7b78936723ab343e40846e5a384a8593859c9bb0167e91c42a11ad8085994ae0",
  tide: "095476b0dd4b92fa369abc65f335a588df5db7878cc9d7a7c88721c12430df5c",
  demo: "814c2446a0d7c54f77c2e650c31df0b06e1b0a39d50d2663f42d392a9a0ea2cc",
  sealed: "2fe8921ae2c9a73a8cd8e8c3f6a34f7819c936d0e47d475dec6a0cbfe783b939",
};
export type Split = keyof typeof pins;
const who = z.string().regex(/^[a-z]$/);
const slot = z.int().positive();
const text = z
  .string()
  .min(3)
  .max(720)
  .regex(/^[^<>\n]+$/u);
const page = z.tuple([
  who,
  z.int().min(0).max(2),
  slot,
  text.max(90),
  z.array(text.min(12)).min(1).max(3),
]);
const needs = z.array(slot).max(2);
const request = z.tuple([
  who,
  z.enum(["anchor", "single", "join", "partial", "ambiguous", "related", "absent"]),
  text.min(5).max(300),
  needs.nullable(),
  needs.nullable(),
  needs,
]);
export type Page = z.infer<typeof page>;
export type Request = z.infer<typeof request>;
export type Kind = Request[1];
export const waves = [0, 1, 2] as const;
export type Wave = (typeof waves)[number];

export function validate(pages: Page[], questions: Request[]) {
  const owners = [...new Set(pages.map((p) => p[0]))];
  if (
    !owners.length ||
    new Set(questions.map((q) => q[2])).size !== questions.length ||
    questions.some(([key]) => !owners.includes(key))
  )
    throw Error("Unmatched question");
  return owners.map((key) => {
    const rows = pages.filter((p) => p[0] === key);
    const asks = questions.filter((q) => q[0] === key);
    const live = new Map<number, Page>();
    for (const wave of waves) {
      const changes = rows.filter((p) => p[1] === wave);
      if (
        !changes.length ||
        new Set(changes.map((p) => p[2])).size !== changes.length ||
        !asks.some((q) => q[3 + wave])
      )
        throw Error("Empty or duplicate wave");
      for (const p of changes) {
        const old = live.get(p[2]);
        if (old && (old[4].length !== p[4].length || old[4].join() === p[4].join()))
          throw Error("Invalid edit");
        live.set(p[2], p);
      }
      for (const q of asks) {
        const ids = q[3 + wave] as number[] | null;
        if (ids === null) continue;
        const n = ids.length;
        const k = q[1];
        if (
          new Set(ids).size !== n ||
          ids.some((i) => !live.has(i)) ||
          (k === "absent" && n !== 0) ||
          (n > 1 && k !== "join" && k !== "ambiguous" && k !== "related") ||
          (k === "anchor" && n !== 1) ||
          (wave === 2 && k !== "absent" && !n) ||
          (wave === 2 && (k === "join" || k === "ambiguous") && n !== 2)
        )
          throw Error("Invalid owner or target count");
      }
    }
    return { rows, asks };
  });
}

export function catalog(split: Split) {
  const load = (which: string) =>
    readFileSync(
      new URL((split === "demo" ? "demo-" : split + "/") + which + ".jsonl", import.meta.url),
      "utf8",
    );
  const prefix = load("pages"),
    labels = load("requests");
  const digest = createHash("sha256").update(prefix).update("\0").update(labels).digest("hex");
  if (digest !== pins[split]) throw Error("Unexpected growth material");
  const lines = (raw: string) =>
    raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
  const owners = validate(
    lines(prefix).map((row) => page.parse(row)),
    lines(labels).map((row) => request.parse(row)),
  );
  return { owners, digest };
}
