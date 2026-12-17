// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { background } from "./background.js";
import { owner } from "./corpus.js";
import { instant, render } from "./render.js";
import { money } from "./money.js";
import { social } from "./social.js";
import { plans } from "./plans.js";
import type { Story } from "./life.js";
import type { Case, Expected, World, Arrival } from "./types.js";

export const stories = [...money, ...social, ...plans];
const start = instant("07-01 00:00"),
  end = instant("09-30 23:59");
// Each story is judged once per future. The date context avoids dependence on
// the actual date of a model run. Rotate the starting path independently so
// the base timeline contains both alerts and near misses.
const request = (text: string) => text + " Use UTC and 2027 for dates without a year.";
export function challenge(selected: Story[], ambient: Arrival[] = []) {
  if (!selected.length || new Set(selected.map((s) => s.id)).size !== selected.length)
    throw new Error("Expected unique stories");
  const ledger = selected.map((s) => ({
    id: s.id,
    history: s.history,
    paths: Array.from({ length: s.branches ?? 6 }, (_, i) => {
      const branch = (i + stories.indexOf(s) + 1) % (s.branches ?? 6);
      return { branch, ...s.future(branch) };
    }),
  }));
  const events: Arrival[] = [...ambient];
  const variants: Record<string, Arrival[]> = {};
  const cases: Case[] = [];
  const count = Math.max(...ledger.map((s) => s.paths.length));
  for (let b = 1; b < count; b++) variants["path" + b] = [...ambient];
  for (const [index, s] of selected.entries()) {
    const { paths } = ledger[index];
    const alternatives: Record<string, Expected[]> = {};
    const c: Case = {
      id: s.id,
      request: request(s.request),
      tags: s.tags,
      frontier: s.frontier,
      once: true,
      paraphrases: [request(s.paraphrase)],
      expected: [],
      variants: alternatives,
    };
    if (!paths.some((p) => p.hits.length) || !paths.some((p) => !p.hits.length))
      throw new Error("Missing positive or negative for " + s.id);
    if (s.history.some((f) => instant(f.arrives ?? f.time) >= start))
      throw new Error("Invalid history " + s.id);
    for (let b = 0; b < count; b++) {
      const path = paths[b] ?? paths[0];
      const name = "path" + b;
      const { events: arrivals, documents } = render(s.id, [...s.history, ...path.facts]);
      if (
        path.facts.some(
          (f) => instant(f.arrives ?? f.time) < start || instant(f.arrives ?? f.time) > end,
        )
      )
        throw new Error("Invalid future " + s.id);
      (b === 0 ? events : variants[name]).push(...arrivals);
      if (!paths[b]) continue;
      const expected = path.hits.map((h) => {
        const at = instant(h.time);
        const doc = h.key ? documents.get(h.key) : undefined;
        if (at < start || at > end || (h.key && (!doc || doc.at > at || doc.kind === "bank")))
          throw new Error("Invalid evidence " + s.id + "/" + b);
        return { at, withinMs: h.withinMs, evidence: doc ? [doc.externalId] : undefined };
      });
      if (!b) c.expected = expected;
      else alternatives[name] = expected;
    }
    cases.push(c);
  }
  const world: World = { owner, start, end, cases, events, variants };
  return { world, ledger };
}

// Save the common stream once. The manifest records exactly which stories
// share a gateway, including the order in which the compiler receives them.
export function buildChallenge(
  pool: Story[],
  density: Parameters<typeof background>[0],
  size: number,
) {
  const dataset = challenge(pool);
  const ambient = background(density);
  const groups: World[] = [];
  for (let i = 0; i < pool.length; i += size)
    groups.push(challenge(pool.slice(i, i + size), ambient).world);
  const manifest = groups.map((group) => group.cases.map((c) => c.id));
  return { ...dataset, groups, manifest, ambient };
}
