// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import { hash } from "../interpretations/world.mjs";

const outcome = z.enum(["done", "cancelled", "unsettled"]);
const text = z
  .string()
  .min(2)
  .max(520)
  .regex(/^[^<>\p{Cc}\p{Zl}\p{Zp}]+$/u);
const original = text.min(90).max(350);
const story = z.strictObject({
  id: z.string().regex(/^[a-z]\d{2}$/),
  language: z.string().regex(/^[a-z]{2}$/),
  title: text,
  early: original,
  middle: original,
  a: original,
  b: original,
  ask: text,
  common: text,
  answerA: text,
  answerB: text,
  statusA: outcome,
  statusB: outcome,
});
export function stories(data: unknown) {
  const rows = z.array(story).nonempty().parse(data);
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.statusA === r.statusB || r.answerA === r.answerB) throw Error("Missing contrast");
    for (const value of [r.id, r.title, r.ask, r.early, r.middle, r.a, r.b]) {
      const key = value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\s\p{P}]+/gu, "");
      if (!key || seen.has(key)) throw Error("Missing or repeated material");
      seen.add(key);
    }
  }
  return rows;
}
const volumes = { changes: ["j", "k", "l"], fresh: ["m", "n"], chapters: ["v", "w"] };
export function storyFiles(name: string) {
  if (name !== "changes" && name !== "fresh" && name !== "chapters")
    throw Error("Unknown story collection");
  return volumes[name].map((letter) => "cases-" + letter + ".json");
}
export function readStories(name: keyof typeof volumes) {
  return stories(
    storyFiles(name).flatMap((file) =>
      JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")),
    ),
  );
}
export const bank = () => readStories("changes");

type Story = ReturnType<typeof stories>[number];
export type View = { title: string; records: { source: string; body: string }[] };
export function worlds(rows: Story[]) {
  return rows
    .flatMap((story) =>
      (["a", "b"] as const).map((choice) => {
        const view: View = {
          title: story.title,
          records: [story.early, story.middle, story[choice]].map((body, i) => ({
            source: String(i + 1),
            body,
          })),
        };
        return { view, story, choice, rank: hash("stages/" + story.id + "/" + choice) };
      }),
    )
    .sort((a, b) => a.rank.localeCompare(b.rank));
}
