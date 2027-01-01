// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Replay the same interleaved lives as the morning study, independently of
 * the reader. No questions, current slate, answer keys or final-survivor
 * filter enter this module. Each window closes on a fixed UTC calendar.
 */
import { hash, type Reading } from "../packet-study.mjs";
import { indexLeads, type Lead, type Notes } from "../sleep/author.mjs";
import { families, nights, version, type Night } from "../sleep/chronicle.mjs";
import type { Row, World } from "../sleep-world/material.mjs";

const dayMs = 86_400_000;
const day = (at: string) => Math.floor(Date.parse(at) / dayMs);
const nextMidnight = (at: string) => new Date((day(at) + 1) * dayMs).toISOString();
export const windowDays = 28;

export type Episode = {
  row: Row;
  stamp: string;
  key: string;
  arrived: number;
  // A v2 lead saw its whole batch. If another item goes away, keep the
  // surviving raw original but never assign the old lead to the new view.
  depends: string[];
  lead?: Lead;
};
export type Window = {
  id: string;
  at: string;
  current: Episode[];
  fresh: Set<string>;
};
type Change = {
  at: string;
  night?: string;
  removes: string[];
  writes: { raw: Episode; withLead?: Episode }[];
};

function record(row: Row, batch: Night, lookup: ReturnType<typeof indexLeads>) {
  const stamp = version(row);
  const raw: Episode = { row, stamp, key: stamp, arrived: day(batch.at), depends: [stamp] };
  const lead = lookup(batch.id, row, nextMidnight(batch.at));
  if (!lead) return { raw };
  const withLead: Episode = {
    ...raw,
    key: hash([stamp, batch.id, lead]),
    lead,
    depends: batch.rows.map(version),
  };
  return { raw, withLead };
}

function replay(changes: Change[], cutoff: string) {
  const periods = new Map<number, Change[]>();
  for (const c of changes) {
    // Only closed periods can affect a decision. No partial last window
    // with the artificial advantage of knowing when a reader will ask.
    const close = (Math.floor(day(c.at) / windowDays) + 1) * windowDays;
    if (close > day(cutoff)) continue;
    if (!periods.has(close)) periods.set(close, []);
    periods.get(close)!.push(c);
  }
  const state = new Map<string, Change["writes"][number]>();
  const newest = new Map<string, string>();
  const windows: Window[] = [];
  for (const [close, group] of [...periods].sort(([a], [b]) => a - b)) {
    const fresh = new Set<string>();
    for (const change of group.sort((a, b) => a.at.localeCompare(b.at))) {
      for (const id of change.removes) {
        if (!state.delete(id)) throw Error("Unexpected source removal");
        fresh.delete(id);
      }
      for (const entry of change.writes) {
        const { id, updated } = entry.raw.row;
        // Do not let a remove then re-add revive a stale receipt.
        const prior = newest.get(id);
        if (prior && prior >= updated) throw Error("Ambiguous source revision");
        newest.set(id, updated);
        state.set(id, entry);
        fresh.add(id);
      }
    }
    if (!fresh.size) continue;
    const versions = new Set([...state.values()].map((e) => e.raw.stamp));
    const current = [...state.values()]
      .map(({ raw, withLead }) =>
        // A final-day original is available at the close. Its v2 note
        // only becomes available on the following UTC day.
        withLead && withLead.arrived < close - 1 && withLead.depends.every((v) => versions.has(v))
          ? withLead
          : raw,
      )
      .sort((a, b) => a.arrived - b.arrived || a.row.id.localeCompare(b.row.id));
    const at = new Date(close * dayMs - 1).toISOString();
    const id = hash([at, current.map((r) => [r.key, r.arrived]), [...fresh].sort()]);
    windows.push({ id, at, current, fresh });
  }
  return windows;
}

export function history(worlds: World[], receipts: Reading<Notes>[]) {
  const mates = families(worlds);
  const batches = nights(worlds);
  const lookup = indexLeads(batches, receipts);
  const final = worlds
    .map((w) => w.stages.at(-1)!.at)
    .sort()
    .at(-1);
  if (!final) throw Error("Missing decision date");
  const changes = new Map(
    worlds.map((w) => {
      if (
        w.stages.some(
          (s, i) =>
            !Number.isFinite(day(s.at)) ||
            (i > 0 && s.at <= w.stages[i - 1]!.at) ||
            new Set([...s.removes, ...s.upserts.map((row) => row.id)]).size !==
              s.removes.length + s.upserts.length,
        )
      )
        throw Error("Ambiguous historical stage");
      const byTime = new Map(nights([w], final).map((n) => [n.at, n]));
      const updates: Change[] = w.stages
        .filter((s) => day(s.at) < day(final))
        .map((s) => {
          const batch = byTime.get(s.at);
          if (!batch && s.upserts.length) throw Error("Unbound historical stage");
          return {
            at: s.at,
            night: batch?.id,
            removes: s.removes,
            writes: s.upserts.map((row) => record(row, batch!, lookup)),
          };
        });
      return [w.id, updates] as const;
    }),
  );
  // No family, case ID or sibling marker appears in a projected window.
  // The IDs below only bind the isolated views to the proper later reader.
  const windows = new Map<string, Window>();
  const sessions = new Map<string, string[]>();
  const ledgers = new Map<string, string[]>();
  for (const w of worlds) {
    const merged = worlds
      .filter(
        (other) =>
          other.id === w.id || (mates.get(other.id) !== w.id && other.id < mates.get(other.id)!),
      )
      .flatMap((other) => changes.get(other.id)!);
    const cutoff = w.stages.at(-1)!.at;
    const observed = replay(merged, cutoff);
    for (const window of observed) windows.set(window.id, window);
    sessions.set(
      w.id,
      observed.map((r) => r.id),
    );
    // Include every write the baseline had to make for this observer,
    // including records later withdrawn and decisions in other streams.
    ledgers.set(
      w.id,
      merged.flatMap((c) => (c.night && day(c.at) < day(cutoff) ? [c.night] : [])),
    );
  }
  return { windows, sessions, ledgers };
}
export type History = ReturnType<typeof history>;

// A decision-time deletion may invalidate the v2 cues of an otherwise
// intact row. Never silently downgrade an old joint hypothesis to raw.
export function survivingWindow(window: Window, current: Set<string>): Window {
  return {
    ...window,
    current: window.current.filter((e) => e.depends.every((v) => current.has(v))),
  };
}
