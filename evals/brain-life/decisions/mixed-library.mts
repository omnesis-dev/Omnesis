// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Build two versions of one library. Versions share the same subjects,
// identifiers and chronology. A query never receives a group or a current ID.
import { episodes } from "../cases.js";
import { database, populate } from "../replay.mjs";
import { baseBanks, clock, digest, type mixedBanks, roster, type Example } from "./cases.mjs";
import { contrastPairs } from "./locators.mjs";
import type { Original } from "../archive/schema.mjs";

export type Bank = (typeof mixedBanks)[number];
const day = 86_400_000;
function background(): Original[] {
  const db = database();
  try {
    return populate(db, episodes, false).cases.flatMap(({ docs }) =>
      docs.map(({ id, at, channel, title, body }) => ({
        id: opaque(id),
        title,
        body,
        at,
        medium: "note" as const,
        source: "archive:" + channel,
      })),
    );
  } finally {
    db.close();
  }
}
function opaque(input: unknown) {
  const h = digest(input);
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "b" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-");
}

function assignment(bank: Bank) {
  const scenes = roster(bank);
  const pairs = bank === "practice" ? [] : contrastPairs(scenes);
  // Alternate assignment without inspecting which outcome or change was intended.
  const arms = pairs.length
    ? [0, 1].map((offset) => pairs.map((pair, j) => pair[(j + offset) % 2]!))
    : [scenes.map((_, i) => i)];
  return { scenes, pairs, arms };
}

// Sample without replacement using only positions. No identifier, outcome
// or piece of text can determine which of the recent minutes a record gets.
function shuffle(length: number, key: string) {
  return Array.from({ length }, (_, index) => ({ index, draw: digest([key, index]) }))
    .sort((a, b) => a.draw.localeCompare(b.draw))
    .map((x) => x.index);
}

export function worlds(bank: Bank, withCrowd = false) {
  const { scenes, pairs, arms } = assignment(bank);
  const shared = background();
  const crowded = bank === "crowded" || bank === "neighbors" || withCrowd;
  const prior: readonly Bank[] = bank === "neighbors" ? [...baseBanks, "crowded"] : baseBanks;
  // Older banks contribute their first *library*, never both sides of a
  // decision. Their owner questions and answer keys stay out of the index.
  const extra = crowded
    ? prior
        .filter((name) => name !== bank)
        .flatMap((name) => {
          const { scenes, arms } = assignment(name);
          return arms[0]!.map((i) => scenes[i]!);
        })
    : [];
  const incidental = crowded ? shuffle(shared.length, "background").slice(0, 150) : [];
  const minutes = crowded ? shuffle(7 * 24 * 60 - 100, "minute") : [];
  const versions = arms.map((indices) => {
    const originals = [...shared];
    const recent = [...incidental];
    const append = ({ current, past }: Example) => {
      if (crowded) recent.push(originals.length);
      return [current, ...past].map((record, j) => {
        const id = opaque([current.title, current.text, j]);
        const days = j === 0 ? 0 : past[j - 1]!.days;
        originals.push({
          id,
          at: new Date(clock - days * day - 3_600_000).toISOString(),
          source: "archive:fieldbook",
          medium: "note",
          title: record.title,
          body: record.text,
        });
        return id;
      });
    };
    for (const scene of extra) append(scene);
    const requests = indices.map((i) => ({ i, ask: scenes[i]!.ask, ids: append(scenes[i]!) }));
    for (const [j, index] of recent.entries()) {
      const at = new Date(clock - (100 + minutes[j]!) * 60_000).toISOString();
      originals[index] = { ...originals[index]!, at };
    }
    originals.sort((a, b) => a.id.localeCompare(b.id));
    if (
      new Set(originals.map((r) => r.id)).size !== originals.length ||
      originals.some((r) => Date.parse(r.at) > clock)
    )
      throw Error("Invalid mixed library");
    return { requests, originals };
  });
  return { scenes, pairs, versions };
}

export interface Capture {
  ids: string[];
  bytes: number;
  searches: number;
  previewBytes: number;
  ms: number;
  seen: string[];
}
export function scoreLookup(
  { scenes, pairs, versions }: ReturnType<typeof worlds>,
  reads: Map<number, Capture>,
  slots: 6 | 8 = 6,
) {
  const required = new Map(versions.flatMap((v) => v.requests.map((q) => [q.i, q.ids] as const)));
  let found = 0,
    exact = 0,
    paired = 0;
  const stats = {
    total: 0,
    current: 0,
    positives: 0,
    one: 0,
    two: 0,
    complete: 0,
    reach: 0,
    oldNeeded: 0,
    oldFound: 0,
    unrelated: 0,
    other: 0,
    opened: 0,
    bytes: 0,
    previewBytes: 0,
    searches: 0,
  };
  const times: number[] = [];
  const success = scenes.map(({ need }: Example, i) => {
    const got = reads.get(i);
    const ids = required.get(i);
    if (!got || !ids || got.ids.length > slots || new Set(got.ids).size !== got.ids.length)
      throw Error("Incomplete or duplicated reading");
    const target = [ids[0]!, ...need.map((k) => ids[k + 1]!)];
    const current = got.ids.includes(ids[0]!);
    if (current) stats.current++;
    stats.total++;
    stats.opened += got.ids.length;
    stats.bytes += got.bytes;
    stats.previewBytes += got.previewBytes;
    stats.searches += got.searches;
    times.push(got.ms);
    stats.unrelated += got.ids.filter((id) => !ids.includes(id)).length;
    if (!need.length) return;
    stats.positives++;
    stats.other += got.ids.filter((id) => !target.includes(id)).length;
    stats.oldNeeded += need.length;
    stats.oldFound += target.slice(1).filter((id) => got.ids.includes(id)).length;
    if (target.every((id) => got.seen.includes(id))) stats.reach++;
    if (target.some((id) => !got.ids.includes(id))) return false;
    stats.complete++;
    if (need.length === 1) stats.one++;
    else stats.two++;
    return true;
  });
  for (const [a, b] of pairs) {
    if (success[a] === undefined || success[b] === undefined) continue;
    paired++;
    if (success[a] && success[b]) exact++;
    if (success[a] !== success[b]) found++;
  }
  times.sort((a, b) => a - b);
  const percentile = (p: number) => Number(times[Math.ceil(times.length * p) - 1]!.toFixed(2));
  return {
    ...stats,
    pairsWithAnswers: paired,
    both: exact,
    split: found,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
  };
}
