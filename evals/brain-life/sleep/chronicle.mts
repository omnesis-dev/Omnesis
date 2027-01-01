// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A decision's writer cannot see its offer. For a later decision the
 * earlier offer is an ordinary historical source. Keep the actual questions,
 * evaluator and arm metadata outside all writer inputs. */
import { hash } from "../packet-study.mjs";
import { schedule, world } from "../sleep-world/writer.mjs";
import { prefix, type Split, type Row, type Stage, type World } from "../sleep-world/material.mjs";

export const version = (r: Row) => hash([r.id, r.title, r.created, r.updated, r.content]);
// Fixture clocks are UTC. A second arrival on the same day cannot grant
// overnight processing, even when it precedes the query timestamp.
export const beforeDay = (at: string, clock: string) => at.slice(0, 10) < clock.slice(0, 10);
export type Night = { id: string; at: string; rows: Row[] };
export function nights(worlds: World[], before?: string) {
  // The global plan is a union of isolated writer calls up to the final
  // decision. Replay below always supplies the specific reader cutoff.
  const cutoff =
    before ??
    worlds
      .map((w) => w.stages.at(-1)?.at ?? "")
      .sort()
      .at(-1);
  const entries = new Map<string, Night>();
  for (const w of worlds) {
    if (w.stages.length < 2 || !cutoff) throw Error("Missing history");
    for (const stage of w.stages) {
      if (!stage.upserts.length || !beforeDay(stage.at, cutoff)) continue;
      const rows = stage.upserts
        .slice()
        .sort((a, b) => a.updated.localeCompare(b.updated) || a.id.localeCompare(b.id));
      if (rows.some((r) => r.created > r.updated || r.updated > stage.at))
        throw Error("Leaking future arrival");
      const id = hash([stage.at, rows]);
      entries.set(id, { id, at: stage.at, rows });
    }
  }
  return [...entries.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}
export function events(split: Split) {
  return schedule(split).map((id) => world(split, id));
}

// Assemble two parallel lives. A target's counterfactual changes one
// episode only. All other streams, including confusing past offers, use
// the same arbitrary, deterministic history in both arms. No gold is
// involved in choosing it. Retain actual dates and original versions.
export function families(inputs: World[]) {
  const all = new Map<string, Set<string>>();
  for (const x of inputs) {
    if (all.has(x.id)) throw Error("Duplicate trajectory");
    all.set(x.id, new Set(x.stages.flatMap((s) => s.upserts.map((r) => r.id))));
  }
  const sibling = new Map<string, string>();
  for (const w of inputs) {
    const ids = all.get(w.id)!;
    const mates = inputs.filter(
      (c) => c.id !== w.id && [...all.get(c.id)!].some((id) => ids.has(id)),
    );
    if (mates.length !== 1) throw Error("Confounded pair");
    sibling.set(w.id, mates[0]!.id);
  }
  return sibling;
}
function active(stages: Stage[], at: string) {
  const count = stages.filter((s) => s.at <= at).length;
  if (stages.some((s, i) => i > 0 && s.at <= stages[i - 1]!.at)) throw Error("Disordered events");
  const rows = prefix({ id: "read", stages }, count);
  if (rows.some((r) => r.updated > at)) throw Error("Time travel");
  return rows;
}
export type Morning = {
  id: string;
  at: string;
  current: Row[];
  today: Set<string>;
  own: Set<string>;
  catalog: Map<string, string>;
  withdrawn: Set<string>;
};
export function mornings(inputs: World[]): Morning[] {
  const sibling = families(inputs);
  const result: Morning[] = [];
  for (const target of inputs) {
    const { at } = target.stages.at(-1)!;
    const rows = active(target.stages, at);
    const own = new Set(rows.map((r) => r.id));
    const streams = [target];
    for (const other of inputs) {
      const mate = sibling.get(other.id)!;
      if (other === target || mate === target.id || other.id > mate) continue;
      streams.push(other);
      // Apply withdrawals first. Dropping the whole day before projecting
      // would bring back a previous edition or a deleted record.
      rows.push(...active(other.stages, at).filter((row) => beforeDay(row.updated, at)));
    }
    if (new Set(rows.map((r) => r.id)).size !== rows.length) throw Error("Overlapping records");
    const current = rows.sort(
      (a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id),
    );
    const today = new Set(
      current.filter((r) => r.updated.slice(0, 10) === at.slice(0, 10)).map((r) => r.id),
    );
    if (!today.size) throw Error("Missing morning sources");
    // Keep the exact set of sources that influenced each suggestion.
    // A sibling's withdrawal invalidates the batch even if a lead quotes
    // an unchanged source. Never look up another edition to fill the gap.
    const snapshot = new Set(current.map(version));
    const catalog = new Map<string, string>();
    const withdrawn = new Set<string>();
    for (const night of nights(streams, at)) {
      const dependencies = night.rows.map(version);
      const live = dependencies.filter((key) => snapshot.has(key));
      for (const key of live) {
        if (catalog.has(key) || withdrawn.has(key)) throw Error("Ambiguous writer provenance");
        if (live.length !== dependencies.length) withdrawn.add(key);
        else catalog.set(key, night.id);
      }
    }
    result.push({ id: target.id, at, current, today, own, catalog, withdrawn });
  }
  return result;
}
