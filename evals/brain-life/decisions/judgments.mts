// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, realpathSync } from "node:fs";
import { z } from "zod";
import { digest, methods, matches, type Note } from "./cases.mjs";
import type { study } from "./prepare.mjs";

type Study = Awaited<ReturnType<typeof study>>;
const keyFor = (protocol: unknown, i: number, method: string, note: Note) =>
  digest([protocol, i, method, note]).slice(0, 14);
export function anonymous({ summary, scenes, decisions }: Study) {
  const { protocol, bank } = summary.receipt;
  const rows = scenes.map(({ current, past }, i) => ({
    current,
    past,
    drafts: methods(bank)
      .flatMap((method) => {
        const note = decisions[method]![i];
        return note ? [{ key: keyFor(protocol, i, method, note), ...note }] : [];
      })
      .sort((a, b) => a.key.localeCompare(b.key)),
  }));
  const keys = rows.flatMap((r) => r.drafts.map((d) => d.key));
  if (new Set(keys).size !== keys.length) throw Error("Duplicate key");
  return rows;
}
const judgment = z
  .strictObject({ key: z.string(), supported: z.boolean(), useful: z.boolean() })
  .refine((j) => !j.useful || j.supported);
type Grade = z.infer<typeof judgment>;
function all(path: string) {
  const rows = z.array(judgment).parse(JSON.parse(readFileSync(path, "utf8")));
  const judgments = new Map(rows.map((r) => [r.key, r]));
  if (rows.length !== judgments.size) throw Error("Repeated judgment");
  return judgments;
}
function agree(a: Grade, b: Grade) {
  return a.supported === b.supported && a.useful === b.useful;
}
// The third reviewer never sees the first two readers' votes.
export function resolveGrades(study: Study, paths: string[]) {
  return reviewDrafts(anonymous(study), paths);
}

export function reviewDrafts<Row extends { drafts: { key: string }[] }>(
  rows: Row[],
  paths: string[],
) {
  if (paths.length < 2 || paths.length > 3)
    throw Error("Expected two reviews and an optional tiebreak");
  if (new Set(paths.map((p) => realpathSync(p))).size !== paths.length)
    throw Error("Repeated reviewer");
  const a = all(paths[0]!),
    b = all(paths[1]!);
  const c = paths[2] ? all(paths[2]) : undefined;
  const accepted = new Map<string, Grade>();
  const dispute = rows.flatMap((s) => {
    const drafts = s.drafts.filter(({ key }) => {
      const one = a.get(key),
        two = b.get(key);
      if (!one || !two) throw Error("Missing judgment");
      if (agree(one, two)) {
        accepted.set(key, one);
        return false;
      }
      if (c) {
        const tie = c.get(key);
        if (!tie) throw Error("Missing tiebreak");
        const majority = (v: boolean, w: boolean, u: boolean) => (v === w ? v : u);
        accepted.set(key, {
          key,
          supported: majority(one.supported, two.supported, tie.supported),
          useful: majority(one.useful, two.useful, tie.useful),
        });
      }
      return true;
    });
    return drafts.length ? [{ ...s, drafts }] : [];
  });
  const n = dispute.reduce((x, r) => x + r.drafts.length, 0);
  const count = accepted.size + (c ? 0 : n);
  if (a.size !== count || b.size !== count || (c && c.size !== n))
    throw Error("Unexpected judgment");
  return { accepted, dispute, count, n };
}
export function admit(study: Study, paths: string[]) {
  const { accepted, count, n } = resolveGrades(study, paths);
  if (accepted.size !== count) throw Error("Adjudicate disagreements first");
  const { summary, scenes, decisions } = study;
  const { protocol, bank } = summary.receipt;
  const approved: Record<string, (Note | undefined)[]> = {};
  const results: Record<string, Record<string, number>> = {};
  const useful: Record<string, boolean[]> = {};
  for (const method of methods(bank)) {
    const stats = {
      supported: 0,
      useful: 0,
      complete: 0,
      helpfulComplete: 0,
      helpfulOnQuiet: 0,
      other: 0,
    };
    useful[method] = [];
    approved[method] = decisions[method]!.map((note, i) => {
      if (!note) return;
      const grade = accepted.get(keyFor(protocol, i, method, note))!;
      useful[method]![i] = grade.supported && grade.useful;
      if (!grade.supported) return;
      stats.supported++;
      const { need } = scenes[i]!;
      if (grade.useful) stats.useful++;
      if (need.length && matches(note.earlier, need)) {
        stats.complete++;
        if (grade.useful) stats.helpfulComplete++;
      }
      if (!need.length && grade.useful && note.earlier.length) stats.helpfulOnQuiet++;
      if (note.earlier.some((id) => !need.includes(id))) stats.other++;
      return note;
    });
    results[method] = stats;
  }
  return { approved, useful, results, judged: count, disagreed: n };
}
