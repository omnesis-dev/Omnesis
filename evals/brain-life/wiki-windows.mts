// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { evidencePairs } from "../../packages/gateway/src/brain/knowledge/evidence-pairs.js";
import { applyPaired, deltaContext, type Snapshot, type Library } from "./wiki-state.mjs";

/** Do not carry withdrawn prose into a new prompt. The remaining originals
 * can stand on their own, so offer them again, without their old claims. */
export function windows(view: Snapshot, prior: Library, cap = 12) {
  if (!Number.isInteger(cap) || cap < 1 || cap > 16) throw Error("Invalid group size");
  const work = new Set(view.incoming);
  for (const c of prior.claims) {
    if (c.sources.some((id) => !view.records.has(id)))
      for (const id of c.sources) if (view.records.has(id)) work.add(id);
  }
  const candidates = [...work].map((id) => {
    const d = view.records.get(id);
    if (!d) throw Error("Missing arrival");
    return { id, title: d.title, content: d.body };
  });
  const pairs = new Map<string, Set<string>>();
  for (const [a, b] of evidencePairs(candidates, work)) {
    for (const [left, right] of [
      [a, b],
      [b, a],
    ]) {
      const linked = pairs.get(left) ?? new Set<string>();
      linked.add(right);
      pairs.set(left, linked);
    }
  }
  const proximity = (a: string, b: string) => {
    const x = view.records.get(a)!;
    const y = view.records.get(b)!;
    if (x.replyTo === y.id || y.replyTo === x.id) return 8;
    if (x.thread && x.thread === y.thread && x.channel === y.channel) return 4;
    if (view.routes[a]?.some((t) => view.routes[b]?.includes(t))) return 2;
    return pairs.get(a)?.has(b) ? 1 : 0;
  };
  // A thread is useful for scheduling. Membership itself is never support.
  const groups: string[][] = [];
  while (work.size) {
    const group: string[] = [];
    while (work.size && group.length < cap) {
      let next = work.values().next().value!;
      let best = 0;
      for (const b of work) {
        const score = group.reduce((value, a) => value + proximity(a, b), 0);
        if (score > best) {
          best = score;
          next = b;
        }
      }
      group.push(next);
      work.delete(next);
    }
    groups.push(group);
  }
  return groups;
}

export function scopeWindow(base: Snapshot, library: Library, window: string[]) {
  if (
    !window.length ||
    window.length > 16 ||
    new Set(window).size !== window.length ||
    window.some((id) => !base.records.has(id))
  )
    throw Error("Invalid work group");
  if (
    library.asOf !== base.asOf ||
    library.counter < base.counter ||
    library.claims.some((c) => !c.sources.length || c.sources.some((id) => !base.records.has(id)))
  )
    throw Error("Stale work group library");
  const incoming = new Set(window);
  const routes = Object.fromEntries(Object.entries(base.routes).filter(([id]) => incoming.has(id)));
  const view = { ...base, claims: library.claims, counter: library.counter, incoming, routes };
  const delta = deltaContext(view);
  // Carry the title directory for reuse, but only send claims whose page
  // intersects this evidence. No other claim can be retired in this call.
  const pages = new Set(Object.values(routes).flat());
  for (const c of view.claims) if (c.sources.some((r) => delta.selected.has(r))) pages.add(c.page);
  const claims = view.claims.filter((c) => pages.has(c.page));
  for (const c of claims) for (const id of c.sources) delta.selected.add(id);
  return {
    view,
    focus: { ...view, claims },
    delta,
    directory: [...new Set(view.claims.map((c) => c.page))].filter((title) => !pages.has(title)),
    recheck: window.filter((r) => !base.incoming.has(r)),
  };
}

/** The schema narrows the model's choices. Replay must enforce the same
 * retirement scope independently before applying to the whole library. */
export function applyWindow(section: ReturnType<typeof scopeWindow>, raw: unknown) {
  const { write } = z
    .object({ write: z.array(z.object({ replaces: z.string().nullable() })) })
    .parse(raw);
  const offered = new Set(section.focus.claims.map((c) => c.id));
  if (write.some((item) => item.replaces !== null && !offered.has(item.replaces)))
    throw Error("Unoffered claim");
  return applyPaired(section.view, raw, section.delta.selected, true);
}

/** One bounded second look. The writer can reverse an earlier decision:
 * a missing citation is a prompt to inspect, never an instruction to cite. */
export function missedContributions(
  base: Snapshot,
  prior: Library,
  library: Library,
  review: Record<string, string>,
) {
  const cited = new Set(library.claims.flatMap((c) => c.sources));
  const gap = new Set([...base.incoming].filter((id) => review[id] === "use" && !cited.has(id)));
  // Lost pointers due to a withdrawal may still have something to say.
  // Never carry forward text or a withdrawn source id.
  for (const c of prior.claims) {
    if (c.sources.some((id) => !base.records.has(id))) {
      for (const id of c.sources) if (base.records.has(id) && !cited.has(id)) gap.add(id);
    }
  }
  return [...gap].slice(0, 16);
}
