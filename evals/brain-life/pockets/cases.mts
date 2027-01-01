// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { hash } from "../interpretations/world.mjs";

const sentence = z
  .string()
  .min(2)
  .max(460)
  .regex(/^[^<>\r\n]+$/u);
const strand = z.strictObject({
  title: sentence.min(5).max(64),
  route: sentence.min(80),
  about: sentence.min(28).max(180),
  heading: sentence.min(5).max(84),
  detail: sentence.min(80),
  fact: sentence.min(28).max(180),
  value: sentence.max(46),
  direct: sentence.min(12),
  indirect: sentence.min(12),
  missing: sentence.min(12),
});
const chapter = z.strictObject({
  id: sentence,
  language: sentence.length(2),
  a: strand,
  b: strand,
  neutral: sentence,
  aside: sentence.min(70),
});
export type Chapter = z.infer<typeof chapter>;
export function chapters(data: unknown) {
  const entries = z.array(chapter).min(2).parse(data);
  const titles = new Set<string>(),
    questions = new Set<string>();
  if (new Set(entries.map((r) => r.id)).size !== entries.length) throw Error("Repeated chapter");
  for (const r of entries) {
    for (const [s, t] of [
      [r.a, r.b],
      [r.b, r.a],
    ] as const) {
      const includes = (x: string, y: string) => x.normalize("NFC").includes(y.normalize("NFC"));
      if (
        titles.has(s.title) ||
        ![s.route, s.about, s.detail, s.fact, s.direct].every((x) => includes(x, s.title)) ||
        [r.neutral, s.indirect, s.missing].some((x) => includes(x, s.title)) ||
        s.value === t.value ||
        ![s.detail, s.fact].every((x) => x.split(s.value).length === 2) ||
        [s.route, s.about, s.direct, s.indirect, s.missing, r.neutral, r.aside].some((x) =>
          includes(x, s.value),
        )
      )
        throw Error("Ambiguous or incomplete personal evidence");
      titles.add(s.title);
    }
    for (const question of [
      r.neutral,
      r.a.direct,
      r.a.indirect,
      r.a.missing,
      r.b.direct,
      r.b.indirect,
      r.b.missing,
    ]) {
      if (questions.has(question)) throw Error("Repeated question");
      questions.add(question);
    }
  }
  return entries;
}

export const instant = Date.parse("2026-10-03T11:00:00Z");
type Original = { id: string; body: string; title: string; at: string; channel: string };
const ref = (id: string) => hash("evidence/" + id).slice(0, 24);
const byOpaqueId = <T extends { id: string }>(rows: T[]) =>
  rows.sort((a, b) => a.id.localeCompare(b.id));
/** All histories predate the question by months. Overview and page
 * publishers get the evidence ledger alone, with no future questions. */
export function history(data: Chapter[]) {
  const rows = new Map<string, Original>();
  function add(key: string, title: string, body: string, channel: string) {
    const id = ref(key);
    const days = 45 + (parseInt(hash(id).slice(0, 6), 16) % 270);
    rows.set(id, {
      id,
      title,
      body,
      at: new Date(instant - days * 86_400_000).toISOString(),
      channel,
    });
    return id;
  }
  const pages = byOpaqueId(
    data.flatMap(({ id, a, b, aside }) => {
      add(id + "s", "", aside, "notes");
      return [a, b].map(({ title, route, heading, detail, fact, about }) => {
        const anchor = add(title + "/1", "", route, "notes");
        const evidence = add(title + "/2", heading, detail, "papers");
        return {
          id: ref(title),
          title,
          claims: [
            { id: ref(about), text: about, doc: anchor },
            { id: ref(fact), text: fact, doc: evidence },
          ] as const,
        };
      });
    }),
  );
  return { rows: new Map(byOpaqueId([...rows.values()]).map((item) => [item.id, item])), pages };
}
export type History = ReturnType<typeof history>;

/** Expected sets identify originals, never generated strings. Two
 * readings of a broad question each need independent support. */
export function requests(data: Chapter[]) {
  return data.flatMap(({ id, a, b, neutral }) => {
    const sources = (s: typeof a) => [ref(s.title + "/1"), ref(s.title + "/2")];
    return [a, b]
      .flatMap((s) => [
        { id, kind: "direct", q: s.direct, need: sources(s).slice(1) },
        { id, kind: "indirect", q: s.indirect, need: sources(s) },
        { id, kind: "missing", q: s.missing, need: [] },
      ])
      .concat([{ id, kind: "ambiguous", q: neutral, need: [...sources(a), ...sources(b)] }]);
  });
}
export type Request = ReturnType<typeof requests>[number];
