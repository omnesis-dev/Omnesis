// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import { history, requests, type Chapter, type Request } from "./cases.mjs";

const line = z
  .string()
  .min(5)
  .max(420)
  .regex(/^[^<>\r\n]+$/u);
const question = line.min(14).max(200);
const item = z.strictObject({
  title: line.max(50),
  route: line.min(130),
  about: line.min(45).max(145),
  heading: line.max(70),
  detail: line.min(130),
  fact: line.min(40).max(145),
  value: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[^<>\r\n]+$/u),
  direct: question,
  indirect: question,
  qualified: question,
  missing: question,
});
const life = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[defghi]\d\d$/),
      language: z.string().length(2),
      neutral: question,
      aside: line.min(90).max(360),
      a: item,
      b: item,
    }),
  )
  .length(10);
type Episode = z.infer<typeof life>[number];

export const collections = ["d", "e", "f"] as const;
export const transfer = ["g", "h", "i"] as const;
export type Collection = (typeof collections)[number] | (typeof transfer)[number];

/** Each subject has a question that names it yet still needs both records.
 * Half the unanswerable controls in the first three libraries, and all
 * in the new three, also include the exact title. */
export function collection(filename: Collection) {
  const episodes = life.parse(
    JSON.parse(readFileSync(new URL("episodes-" + filename + ".json", import.meta.url), "utf8")),
  );
  const titles = new Set<string>();
  for (const [n, chapter] of episodes.entries()) {
    if (chapter.id !== filename + String(n + 1).padStart(2, "0")) throw Error("Unexpected chapter");
    for (const [i, a] of [chapter.a, chapter.b].entries()) {
      if (
        titles.has(a.title) ||
        ![a.route, a.about, a.detail, a.fact, a.direct, a.qualified].every((x) =>
          x.includes(a.title),
        ) ||
        [chapter.neutral, a.indirect].some((x) => x.includes(a.title)) ||
        a.missing.includes(a.title) !==
          (transfer.some((s) => s === filename) || (i + n) % 2 === 0) ||
        ![a.detail, a.fact].every((x) => x.split(a.value).length === 2) ||
        [
          a.route,
          a.about,
          a.direct,
          a.indirect,
          a.qualified,
          a.missing,
          chapter.neutral,
          chapter.aside,
        ].some((x) => x.includes(a.value)) ||
        chapter.a.value === chapter.b.value
      )
        throw Error("Invalid pair");
      titles.add(a.title);
    }
  }
  const h = history(episodes);
  if (h.pages.length !== titles.size || h.rows.size !== 50) throw Error("Incomplete collection");
  return { h, questions: episodes.flatMap(ask) };
}
function ask(episode: Episode): Request[] {
  const page: Chapter = episode;
  const base = requests([page]);
  const personal = [episode.a, episode.b].map((item) => {
    const source = base.find((r) => r.q === item.indirect);
    if (!source || source.need.length !== 2) throw Error("Missing identification");
    return { ...source, kind: "qualified", q: item.qualified };
  });
  return [...base, ...personal];
}
