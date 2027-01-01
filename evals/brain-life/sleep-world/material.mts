// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

export type Split = "dev" | "holdout";
export type Row = { id: string; title: string; content: string; created: string; updated: string };
export type Stage = { at: string; upserts: Row[]; removes: string[] };
export type World = { id: string; stages: Stage[] };
export type Arm = 0 | 1;

// A two-body entry varies one source assertion. Reusing a key edits that
// original in place. The keys and intervention never become reader metadata.
type Entry =
  | [key: string, time: string, title: string, text: string | [string, string]]
  | { remove: string; inArm?: Arm };
export type Life = {
  slug: string;
  nights: [date: string, ...entries: Entry[]][];
};

export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const rowId = (life: Life, key: string) =>
  digest(["source-v1", life.slug, key]).slice(0, 20);
export const worldId = (life: Life, arm: Arm) =>
  digest(["session-v1", life.slug, arm]).slice(0, 16);

export function materialize(life: Life, arm: Arm): World {
  const created = new Map<string, string>();
  const stages = life.nights.map(([date, ...entries]) => {
    const upserts: Row[] = [];
    const removes: string[] = [];
    for (const item of entries) {
      if (!Array.isArray(item)) {
        if (item.inArm === undefined || item.inArm === arm) removes.push(rowId(life, item.remove));
        continue;
      }
      const [key, time, title, body] = item;
      const id = rowId(life, key);
      const updated = date + "T" + time + ":00.000Z";
      if (!created.has(id)) created.set(id, updated);
      upserts.push({
        id,
        title,
        content: typeof body === "string" ? body : body[arm],
        created: created.get(id)!,
        updated,
      });
    }
    return { at: date + "T23:59:00.000Z", upserts, removes };
  });
  return { id: worldId(life, arm), stages };
}

// Count is explicitly required. A missing cutoff must never default to the
// last day and let tomorrow's decision leak into tonight's consolidation.
export function prefix(world: World, count: number): Row[] {
  if (!Number.isInteger(count) || count < 0 || count > world.stages.length) {
    throw Error("Invalid sleep-world cutoff");
  }
  const rows = new Map<string, Row>();
  for (const { upserts, removes } of world.stages.slice(0, count)) {
    for (const row of upserts) rows.set(row.id, { ...row });
    for (const id of removes) rows.delete(id);
  }
  return [...rows.values()];
}
