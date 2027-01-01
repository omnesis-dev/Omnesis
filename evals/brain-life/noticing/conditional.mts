// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { z } from "zod";
import { resolveBrainSettings } from "@omnesis/gateway/src/brain/config.js";
import { recordStatements } from "@omnesis/gateway/src/brain/knowledge/test-utils.js";
import { planReflection } from "@omnesis/gateway/src/brain/reflection/plan.js";
import { RecentComparisons } from "@omnesis/gateway/src/brain/reflection/recent.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { now, populate, background, type Scene } from "./trial.mjs";

const text = z
  .string()
  .trim()
  .min(1)
  .max(340)
  .regex(/^[^<>@\p{Cc}\p{Cf}]+$/u);
const marker = text.min(4);
const story = z.strictObject({
  id: z.string().regex(/^[opq]\d\d$/u),
  language: text.length(2),
  titleA: text,
  titleB: text,
  x: marker,
  y: marker,
  a: z.array(text).length(4),
  b: z.array(text).length(4),
  latest: text,
  harmless: text,
  ask: text,
  answer: text,
});
type Story = z.infer<typeof story>;
export function episodes(input: unknown) {
  const list = z.array(story).length(10).parse(input);
  const seen = new Set<string>();
  for (const s of list) {
    for (const t of [
      s.id,
      s.titleA,
      s.titleB,
      ...s.a,
      ...s.b,
      s.latest,
      s.harmless,
      s.ask,
      s.answer,
    ]) {
      if (seen.has(t)) throw Error("Repeated text in " + s.id);
      seen.add(t);
    }
    const contains = (t: string, x: string, y: string) => t.split(x).length === 2 && !t.includes(y);
    if (!(
      s.a.every((t) => contains(t, s.x, s.y)) &&
      [...s.b, s.latest, s.harmless].every((t) => contains(t, s.y, s.x))
    ))
      throw Error("Invalid property occurrence in " + s.id);
  }
  return list;
}
export function sample(name: "o" | "p" | "q") {
  return episodes(
    JSON.parse(readFileSync(new URL("conditional-" + name + ".json", import.meta.url), "utf8")),
  );
}
export function timeline(s: Story, mixed: boolean, settled: boolean, offset = 0) {
  const notes: Scene["records"] = [];
  const add = (id: string, title: string, body: string, hours: number) =>
    notes.push({ id: s.id + "-" + id, title, via: s.id, body, hours: hours + offset });
  add("new", s.titleA, settled ? s.harmless : s.latest, 4);
  for (let i = 0; i < 4; i++) {
    const swap = mixed && i >= 2;
    const a = s.a[i]!,
      b = s.b[i]!;
    add("a" + i, s.titleA, swap ? a.replace(s.x, s.y) : a, 56 + 52 * i);
    add("b" + i, s.titleB, swap ? b.replace(s.y, s.x) : b, 69 + 52 * i);
  }
  return notes;
}

type Mode = "plain" | "reverse" | "busy" | "competing" | "partial" | "restart";
function study(pages: Story[], mixed: boolean, settled: boolean, mode: Mode) {
  const db = createFreshTestMemoryDatabase();
  try {
    const all = pages.flatMap((s, i) => timeline(s, mixed, settled, i));
    const internal = populate(
      db,
      mode === "busy" ? [...all, ...background()] : all,
      mode === "reverse",
    );
    const ids = new Map([...internal].map(([id, name]) => [name, id]));
    const targets = pages.map(({ id }) => [ids.get(id + "-new")!, ids.get(id + "-a0")!]);
    if (targets.flat().some((id) => !id)) throw Error("Missing episode");
    const recent = new RecentComparisons();
    const settings = resolveBrainSettings();
    return [0, 1, 2, 3].map((d) => {
      const time = now + d * 86_400_000;
      let reads = 0;
      const monitor = recordStatements(db, (v) => {
        if (v && typeof v === "object" && "opening" in v) reads++;
      });
      const memory = mode === "restart" ? new RecentComparisons() : recent;
      const start = performance.now();
      const { leads } = planReflection(db, time, settings, false, memory);
      const ms = performance.now() - start;
      monitor.stop();
      const hits = targets.map(([a, b]) =>
        leads.some(({ ids }) => ids.length === 2 && ids[0] === a && ids[1] === b),
      );
      memory.complete(
        leads,
        new Set(leads.flatMap((l) => (mode === "partial" && d === 0 ? l.ids.slice(0, 1) : l.ids))),
        time,
      );
      return { hits, offers: leads.length, reads, ms };
    });
  } finally {
    db.close();
  }
}

// A different offer still interrupts a mixed control. Competing subjects
// share one window, so the same silence requirement applies to each.
export function firstPass(changed: boolean[], control: { hits: boolean[]; offers: number }) {
  return changed.map((hit, i) => ({
    hit,
    mixed: control.hits[i],
    twin: hit && control.offers === 0,
  }));
}

export function measure(list: Story[], mode: Mode, settled = false) {
  const width = mode === "competing" ? 2 : 1;
  const trials: {
    changed: ReturnType<typeof study>;
    control: ReturnType<typeof study>;
  }[] = [];
  for (let i = 0; i < list.length; i += width) {
    const pages = list.slice(i, i + width);
    trials.push({
      changed: study(pages, false, settled, mode),
      control: study(pages, true, settled, mode),
    });
  }
  const trace = trials.flatMap((t) => [...t.changed, ...t.control]);
  const ordered = trace.map((r) => r.ms).sort((a, b) => a - b);
  const first = trials.flatMap((t) => firstPass(t.changed[0]!.hits, t.control[0]!));
  const total = (f: (r: (typeof trials)[number]) => number) => trials.reduce((n, t) => n + f(t), 0);
  return {
    mode,
    settled,
    subjects: list.length,
    twins: first.filter((r) => r.twin).length,
    hits: first.filter((r) => r.hit).length,
    alsoMixed: first.filter((r) => r.mixed).length,
    offers: total((t) => t.changed[0]!.offers),
    control: total((t) => t.control[0]!.offers),
    second: total((t) => t.changed[1]!.offers),
    later: total((t) => t.changed.slice(2).reduce((n, r) => n + r.offers, 0)),
    peak: Math.max(...trace.map((r) => r.reads)),
    reads: trace.reduce((n, r) => n + r.reads, 0),
    passes: trace.length,
    p95: ordered[Math.ceil(0.95 * ordered.length) - 1],
  };
}

if (import.meta.main) {
  const [book, ...extra] = process.argv.slice(2);
  if (extra.length || !(book === "o" || book === "p" || book === "q"))
    throw Error("Choose a study collection");
  const cases = sample(book);
  for (const mode of ["plain", "reverse", "busy", "competing", "partial", "restart"] as const) {
    process.stdout.write(JSON.stringify(measure(cases, mode)) + "\n");
  }
  process.stdout.write(JSON.stringify(measure(cases, "plain", true)) + "\n");
}
