// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Offline diagnostic only. Compare the same highlights with their native
 * directory and with the directory actually used by the matched control.
 * Read only structured links. A title or passage can itself resemble an ID. */
import { z } from "zod";
import { lifeRoot, sameLifeRoot } from "./matched-overview.mjs";

const links = z.array(z.array(z.string()).min(4));
const highlights = z.object({
  Today: links,
  "This week": links,
  Earlier: links.optional(),
});
const overview = z.object({ relatedPages: z.array(z.object({ ref: z.string() })).optional() });
const directory = z.array(z.tuple([z.string(), z.string()]));
const payload = (text: string): unknown => JSON.parse(text.split("\n").at(-1)!);

export function routeDelta(native: { overview: string; text: string }, control: string) {
  const extra = native.text.slice(native.overview.length);
  if (!native.text.startsWith(native.overview) || !control.endsWith(extra))
    throw Error("Unpaired highlights");
  const paired = control.slice(0, control.length - extra.length);
  const root = lifeRoot(native.overview);
  if (!sameLifeRoot(lifeRoot(paired), root)) throw Error("Unpaired route roots");
  const related = root ? (overview.parse(payload(root)).relatedPages ?? []) : [];
  const brief = extra ? highlights.parse(payload(extra)) : undefined;
  const rows = brief ? [...brief.Today, ...brief["This week"], ...(brief.Earlier ?? [])] : [];
  const shared = [
    ...related.map((p) => p.ref),
    ...rows.flatMap((row) => row.slice(3).filter((s) => s.startsWith("wiki:"))),
  ];
  function counts(text: string) {
    const entries = text === lifeRoot(text) ? [] : directory.parse(payload(text));
    const result = new Map<string, number>();
    for (const ref of [...shared, ...entries.map(([, ref]) => ref)])
      result.set(ref, (result.get(ref) ?? 0) + 1);
    return result;
  }
  const before = counts(native.overview);
  const after = counts(paired);
  const delta = { lost: 0, added: 0, repeatsAdded: 0, repeatsRemoved: 0 };
  for (const ref of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(ref) ?? 0;
    const b = after.get(ref) ?? 0;
    if (!b) delta.lost++;
    if (!a) delta.added++;
    const repeats = Math.max(0, b - 1) - Math.max(0, a - 1);
    if (repeats > 0) delta.repeatsAdded += repeats;
    else delta.repeatsRemoved -= repeats;
  }
  return delta;
}

export function routeTotals(rows: ReturnType<typeof routeDelta>[]) {
  const sum = (key: keyof ReturnType<typeof routeDelta>) =>
    rows.reduce((n, row) => n + row[key], 0);
  return {
    views: rows.length,
    changed: rows.filter((r) => Object.values(r).some(Boolean)).length,
    lost: sum("lost"),
    added: sum("added"),
    repeatsAdded: sum("repeatsAdded"),
    repeatsRemoved: sum("repeatsRemoved"),
  };
}
