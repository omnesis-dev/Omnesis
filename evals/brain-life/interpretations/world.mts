// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";

const text = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^<>\r\n]+$/u);
const subject = z.strictObject({
  code: text.regex(/^[A-Z]{3}-\d{5}$/u),
  label: text.min(4).max(28),
  title: text.min(12).max(95),
  intro: text.min(90).max(245),
  record: text.min(65).max(210),
  value: text.min(3).max(26),
  ask: text,
  pick: text,
});
const episode = z.strictObject({
  id: text,
  language: text,
  topic: text.min(6),
  question: text,
  a: subject,
  b: subject,
  decoy: text.min(75).max(240),
});
export type Episode = z.infer<typeof episode>;

export function episodes(input: unknown) {
  const rows = z.array(episode).min(9).parse(input);
  const codes = new Set<string>();
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw Error("Repeated story");
  for (const row of rows) {
    const { topic, question, decoy } = row;
    for (const [s, t] of [
      [row.a, row.b],
      [row.b, row.a],
    ] as const) {
      const unrelated = [topic, question, decoy, ...Object.values(t)];
      if (
        codes.has(s.code) ||
        ![question, s.title, s.ask].every((v) => v.includes(topic)) ||
        ![s.title, s.intro].every((v) => v.includes(s.label)) ||
        ![s.intro, s.record].every((v) => v.split(s.code).length === 2) ||
        s.record.includes(topic) ||
        s.record.includes(s.label) ||
        s.record.split(s.value).length !== 2 ||
        unrelated.some((v) => v.includes(s.label)) ||
        [...unrelated, s.ask, s.pick].some((v) => v.includes(s.code)) ||
        [...unrelated, s.ask, s.pick, s.intro, s.title, s.label, s.code].some((v) =>
          v.toLowerCase().includes(s.value.toLowerCase()),
        )
      )
        throw Error("Inconsistent pair");
      codes.add(s.code);
    }
  }
  return rows;
}

export const hash = (source: string) => createHash("sha256").update(source).digest("hex");
export const variations = [
  "split",
  "agree",
  "specific",
  "followup",
  "absent",
  "check",
  "find",
  "single",
] as const;
type Variation = (typeof variations)[number];
export type Page = { id: string; title: string; body: string };
export type Shelf = { id: string; title: string };
export type View = { question: string; clarification?: string; records: Page[]; cabinet: Shelf[] };
export type Act = "answer" | "ask" | "read" | "insufficient";
export type Intent = { act: Act; value: string; support: string[]; open: string[] };
export type Scene = {
  episode: string;
  variation: Variation;
  view: View;
  target: Intent;
  identities: string[];
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function order<T extends Shelf>(rows: T[], seed: string) {
  return rows.toSorted((a, b) => compare(hash(seed + a.id), hash(seed + b.id)));
}

/** Every scene is a new request. The answer key never becomes reader input.
 * Assign ids before choosing the desired behavior, independently of the
 * document order. A catalog entry discloses only its reference. */
export function scene(rows: Episode[], i: number, variation: Variation, seed = "first"): Scene {
  const row = rows[i]!;
  const salt = seed + "/" + row.id;
  const key = (part: string) => hash(row.id + "/" + part).slice(0, 6);
  const swap = parseInt(hash("subject/" + row.id).slice(0, 2), 16) % 2 === 1;
  const [first, second] = swap ? [row.b, row.a] : [row.a, row.b];
  const focused = variation === "followup" ? second : first;
  const other = focused === first ? second : first;
  const unqualified = ["split", "agree", "check"].includes(variation);
  const generic = unqualified || variation === "single" || variation === "followup";
  const view: View = {
    question: generic ? row.question : focused.ask,
    ...(variation === "followup" ? { clarification: focused.pick } : {}),
    records: [],
    cabinet: [],
  };
  const { records, cabinet } = view;
  const identity = (s: typeof first) => key("subject/" + s.code);
  const detail = (s: typeof first) => key("detail/" + s.code);
  const same = variation === "agree";
  for (const s of [first, second]) {
    if (s === other && variation === "single") continue;
    records.push({ id: identity(s), title: s.title, body: s.intro });
    if (variation === "absent" && s === focused) continue;
    const id = detail(s);
    if (variation === "find" || (variation === "check" && s === other)) {
      cabinet.push({ id, title: s.code });
    } else {
      const body = same && s === other ? s.record.replace(s.value, () => focused.value) : s.record;
      records.push({ id, title: "", body });
    }
  }
  records.push({ id: key("aside"), title: "", body: row.decoy });
  // Vary the number of visible and unopened items independently of the
  // action. The background records come from this split only.
  const nuisance = parseInt(hash(row.id + "/context").slice(0, 2), 16);
  // Match all three record counts across the eight versions. No id
  // changes when we permute the display. A file that is already open
  // cannot also occur in the cabinet.
  const titleCount = 4 + (nuisance % 3);
  const detailCount = 3 + ((nuisance >> 2) % 3);
  const fileCount = 3 + ((nuisance >> 4) % 2);
  const visible = records.filter((r) => r.title).length;
  const extra = titleCount - visible;
  const details = detailCount - (records.length - visible);
  const files = fileCount - cabinet.length;
  for (let j = 0; j < Math.max(extra, details + files); j++) {
    const side = rows[(i + 1 + j) % rows.length]!.a;
    if (j < extra) records.push({ id: identity(side), title: side.title, body: side.intro });
    if (j < details) records.push({ id: detail(side), title: "", body: side.record });
    else if (j < details + files) cabinet.push({ id: detail(side), title: side.code });
  }
  const ids = [...records, ...cabinet].map((r) => r.id);
  if (ids.length !== new Set(ids).size) throw Error("Ambiguous presentation key");
  view.records = order(records, salt + "/page/");
  view.cabinet = order(cabinet, salt + "/index/");
  const subjects = unqualified ? [focused, other] : [focused];
  const identities = subjects.map(identity);
  const act: Act =
    variation === "split"
      ? "ask"
      : variation === "absent"
        ? "insufficient"
        : variation === "check" || variation === "find"
          ? "read"
          : "answer";
  const support = act === "answer" ? subjects.flatMap((s) => [identity(s), detail(s)]) : identities;
  const open = act === "read" ? [detail(variation === "check" ? other : focused)] : [];
  return {
    episode: row.id,
    variation,
    view,
    identities,
    target: { act, value: act === "answer" ? focused.value : "", support, open },
  };
}
