// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

const pins = {
  demo: "4340ae64f04f82135d880e30c1400c6fa1d69e086fdaff11d3f79c80c320f9ad",
  sealed: "06185611fd09dbef18a0c3791a4e2d61251000eecaff62d146e842c604dbc5a6",
};
export type Split = keyof typeof pins;
const line = z
  .string()
  .min(4)
  .max(125)
  .regex(/^[^<>\n]+$/u);
const event = z.tuple([line, z.enum(["morning", "evening", "friday"])]);
const arrival = z.union([
  z.tuple([z.enum(["reply", "note", "edit"]), line, line]),
  z.tuple([z.enum(["withdraw", "expire"])]),
]);
const scene = z.tuple([
  line,
  line,
  line,
  line,
  event,
  z.enum(["TD", "TN", "WD", "WN"]),
  arrival,
  event.nullable().optional(),
]);
const label = z.tuple([z.enum(["keep", "change", "retract", "gone"]), line]);
export type Scene = z.infer<typeof scene>;
export type Label = z.infer<typeof label>;

export function catalog(split: Split) {
  const raw = (name: string) =>
    readFileSync(
      new URL((split === "sealed" ? "sealed/" : "demo-") + name + ".jsonl", import.meta.url),
      "utf8",
    );
  const records = raw("records"),
    gold = raw("gold");
  const digest = createHash("sha256").update(records).update("\0").update(gold).digest("hex");
  if (digest !== pins[split]) throw Error("Unexpected chronology");
  const lines = (raw: string) =>
    raw
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s) as unknown);
  const rows = lines(records).map((r) => scene.parse(r));
  const keys = lines(gold).map((k) => label.parse(k));
  if (
    !rows.length ||
    keys.length !== rows.length ||
    new Set(rows.map((r) => r[1])).size !== rows.length
  )
    throw Error("Incomplete chronology");
  for (const [i, [title, prior, other, bio, [booking], , news, updated]] of rows.entries()) {
    const [intent, marker] = keys[i]!;
    const fresh = news[2] ?? "";
    if (
      !prior.includes(marker) ||
      [other, bio, booking, updated?.[0] ?? ""].some((t) => t.includes(marker)) ||
      (intent !== "keep" && fresh.includes(marker)) ||
      (intent === "gone") !== (news.length === 1) ||
      (news[0] === "edit" && intent === "keep") ||
      (title.includes(marker) && (intent === "gone" || news[0] === "edit")) ||
      new Set([prior, other, bio, booking, fresh]).size !== 5
    )
      throw Error("Ambiguous evidence markers");
  }
  return { rows, keys, digest };
}
