// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync } from "node:fs";
import { contract, hash, type Packet, type Plan, type Reading } from "../packet-study.mjs";
import { beforeDay, version } from "../sleep/chronicle.mjs";
import { protocol as baseline } from "../sleep/writer.mjs";
import { author, type Link, type Links } from "./author.mjs";
import { documents, key, selector, type Bank, type Pair } from "./pairing.mjs";
import { survivingWindow, type History, type Window } from "./timeline.mjs";
import type { Row } from "../sleep-world/material.mjs";

export function protocol() {
  const sources = readdirSync(new URL("./", import.meta.url))
    .filter((f) => f.endsWith(".mts"))
    .map((f) => "consolidation/" + f);
  return hash([baseline(), contract(["consolidate-run.mts", ...sources])]);
}

type Slate = { window: Window; sparse: Pair[]; paired: Pair[]; packet?: Packet<Links> };
export function proposal(h: History, vectors: { docs: Bank; stamp: string }, origin: string) {
  const dense = selector(vectors.docs);
  const lexical = selector();
  const slates = new Map<string, Slate>();
  const packets = new Map<string, Packet<Links>>();
  for (const w of [...h.windows.values()].sort(
    (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
  )) {
    const paired = dense(w),
      sparse = lexical(w);
    const packet = paired.length ? author(w.at, paired) : undefined;
    if (packet) packets.set(packet.id, packet);
    slates.set(w.id, { window: w, sparse, paired, packet });
  }
  const basis = hash([
    origin,
    vectors.stamp,
    [...h.sessions],
    [...h.ledgers],
    [...slates.values()].map((s) => [
      s.window.id,
      s.paired.map(key),
      s.sparse.map(key),
      s.packet?.id,
    ]),
  ]);
  const plan: Plan<Links> = {
    version: "consolidation-writer-v1",
    packets: [...packets.values()],
    source: () => hash([protocol(), basis]),
  };
  return { plan, slates, sessions: h.sessions, ledgers: h.ledgers, dense, lexical };
}
export type Proposal = ReturnType<typeof proposal>;

export type Route = Pair & { link: Link };
function surviving(old: Pair[], newer: Pair[]) {
  const offered = new Set(old.map(key));
  return newer.filter((p) => offered.has(key(p)));
}

export function bind(study: Proposal, logs: Reading<Links>[]) {
  if (logs.length !== study.plan.packets.length) throw Error("Incomplete link ledger");
  const notes = new Map<string, Link[]>();
  const cues = new Set<string>();
  for (const [i, p] of study.plan.packets.entries()) {
    const row = logs[i]!;
    if (!row.reserved || row.id !== p.id) throw Error("Unsealed link");
    if (!row.output) continue;
    const { links } = p.validate(row.output);
    notes.set(p.id, links);
    for (const link of links) {
      cues.add(link.use);
      cues.add(link.exception);
    }
  }

  return { docs: documents(cues), active: activation(study, notes) };
}

function activation(study: Proposal, notes: Map<string, Link[]>) {
  // Alternate readers often share exactly the same surviving prefix.
  // The original window ID alone would conflate different withdrawals.
  const replayed = new Map<string, Pair[]>();
  function replay(original: Slate, window: Window, mode: "sparse" | "paired") {
    if (window.current.length === original.window.current.length) return original[mode];
    const signature = hash([mode, window.id, window.current.map((e) => e.key)]);
    if (!replayed.has(signature)) {
      replayed.set(signature, mode === "sparse" ? study.lexical(window) : study.dense(window));
    }
    return replayed.get(signature)!;
  }
  return function active(id: string, at: string, rows: Row[]) {
    const windows = study.sessions.get(id);
    if (!windows) throw Error("Unregistered observer");
    const current = new Set(rows.map(version));
    if (
      current.size !== rows.length ||
      new Set(rows.map((row) => row.id)).size !== rows.length ||
      rows.some((r) => r.updated > at)
    )
      throw Error("Invalid observation");
    const paired: Pair[] = [],
      sparse: Pair[] = [],
      eligible: Pair[] = [],
      linked: Route[] = [];
    let proposed = 0,
      accepted = 0,
      retired = 0;
    for (const keyOfWindow of windows) {
      const original = study.slates.get(keyOfWindow);
      if (!original || !beforeDay(original.window.at, at)) throw Error("Late or absent window");
      const { window, packet } = original;
      const now = survivingWindow(window, current);
      // No reward for a deleted distractor. Recompute *at the original
      // date* after removals and keep only originally proposed links.
      // A lexical pair never depended on a neighbouring writer cue.
      const raw = { ...window, current: window.current.filter((e) => current.has(e.stamp)) };
      const freshRaw = replay(original, raw, "sparse");
      const fresh = replay(original, now, "paired");
      sparse.push(...surviving(original.sparse, freshRaw));
      paired.push(...surviving(original.paired, fresh));
      proposed += original.paired.length;
      if (!packet) continue;
      const links = notes.get(packet.id) ?? [];
      accepted += links.length;
      // The author saw *all* nominated pairs, so a replacement, lost
      // sibling or different ordering invalidates the entire paid slate.
      if (
        fresh.length !== original.paired.length ||
        fresh.some((p, i) => key(p) !== key(original.paired[i]!))
      ) {
        retired += links.length;
        continue;
      }
      eligible.push(...fresh);
      for (const link of links) linked.push({ ...fresh[link.pair - 1]!, link });
    }
    return { paired, sparse, eligible, linked, proposed, accepted, retired };
  };
}
export type Active = ReturnType<ReturnType<typeof bind>["active"]>;

// Development diagnostics before choosing whether it is worth paying
// the writer. No cues and no manufactured writer reservations.
export function preview(study: Proposal) {
  return { docs: [], active: activation(study, new Map()) };
}
