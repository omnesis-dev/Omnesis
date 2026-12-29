// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

const title = z.string().trim().min(4).max(80);
const page = z
  .object({
    title,
    claim: z
      .string()
      .trim()
      .min(12)
      .max(180)
      .regex(/^[^<>]+$/u),
    records: z
      .array(z.tuple([title, z.string().min(20).max(5900)]))
      .min(1)
      .max(2),
  })
  .strict();
const example = z
  .object({
    requests: z.tuple([z.string().min(12), z.string().min(12)]),
    pages: z.array(page).min(1).max(2),
  })
  .strict();
export const families = ["whole", "extract", "long", "disjoint", "joint", "switch"] as const;
type Family = (typeof families)[number];

function original([heading, text]: [string, string]) {
  const segments = text.split(/[⟦⟧]/u);
  const body = segments.join("");
  if (
    segments.length > 5 ||
    !/^[^⟦⟧]*(?:⟦[^⟦⟧]+⟧[^⟦⟧]*)*$/u.test(text) ||
    Buffer.byteLength(body) > 6000
  )
    throw Error("Invalid passage boundaries");
  const whole = segments.length === 1;
  const proof = whole ? [body] : segments.filter((_, i) => i % 2 === 1);
  const omit = whole
    ? []
    : segments
        .filter((_, i) => !(i % 2))
        .map((x) => x.trim())
        .filter(Boolean);
  if (
    proof.some(
      (q) =>
        q.length < 16 ||
        q.length > 180 ||
        q.trim() !== q ||
        body.indexOf(q) !== body.lastIndexOf(q),
    ) ||
    (!whole && !omit.length) ||
    omit.some((q) => q.length < 16 || proof.some((known) => known.includes(q)))
  )
    throw Error("Indistinct passage");
  return { heading, body, whole, proof, omit };
}

function parse(row: z.infer<typeof example>) {
  const pages = row.pages.map((p) => ({ ...p, records: p.records.map(original) }));
  const records = pages.flatMap((p) => p.records);
  const first = records[0]!;
  const family: Family =
    pages.length > 1
      ? "switch"
      : records.length > 1
        ? "joint"
        : first.whole
          ? "whole"
          : first.proof.length > 1
            ? "disjoint"
            : first.body.length > 1500
              ? "long"
              : "extract";
  const quotes = records.flatMap((r) => r.proof);
  if (
    new Set(quotes).size !== quotes.length ||
    (family === "switch" && records.length !== 2) ||
    (family === "disjoint" &&
      (!first.omit.length ||
        first.body.indexOf(first.proof[1]!) -
          first.body.indexOf(first.proof[0]!) -
          first.proof[0]!.length <
          16)) ||
    pages.some(
      (p) =>
        records.some((r) => !r.whole && r.body.includes(p.claim)) ||
        quotes.some((q) => p.claim !== q && p.claim.includes(q)),
    ) ||
    row.requests.some((s) => quotes.some((q) => s.includes(q))) ||
    records.some(
      (r) => r.whole !== (family === "whole") || r.proof.length !== (family === "disjoint" ? 2 : 1),
    )
  )
    throw Error("Indistinct quote controls");
  return { family, requests: row.requests, pages };
}

export type Case = ReturnType<typeof parse>;
export type Source = Case["pages"][number]["records"][number];
export type Split = "dev" | "transfer";

export function examples(split: Split) {
  const raw = readFileSync(
    new URL(split === "dev" ? "./dev.json" : "./transfer.json", import.meta.url),
  );
  const digest = createHash("sha256").update(raw).digest("hex");
  const scenes = z
    .array(example)
    .parse(JSON.parse(raw.toString("utf8")))
    .map(parse);
  const n = split === "dev" ? 2 : 3;
  if (
    scenes.length !== n * families.length ||
    families.some((f) => scenes.filter((s) => s.family === f).length !== n) ||
    new Set(scenes.flatMap((s) => s.requests)).size !== scenes.length * 2
  )
    throw Error("Incorrect cohort");
  return { digest, scenes };
}
