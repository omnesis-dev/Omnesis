// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { streamGraph } from "./stream-graph.mjs";
import { inventory } from "./history.js";
import { database, populate } from "./replay.mjs";
import { retrieve, lexical, type ColdPacket, type Plan } from "./recall.mjs";
import { streamDocuments, streamQuestions, type StreamDocument } from "./stream/index.js";
import { transferPool, transferQuestions } from "./transfer/index.js";
import { longitudinalDocuments, longitudinalQuestions } from "./longitudinal/index.js";
import { pressurePool, pressureQuestions } from "./pressure/index.js";
import { probes, type Probe } from "./queries/index.js";
import type { Library } from "./wiki-state.mjs";

export function questions(split: string): Probe[] {
  if (
    ![
      "dev",
      "holdout",
      "stream-dev",
      "stream-holdout",
      "stream-transfer-dev",
      "stream-transfer-holdout",
      "stream-pressure-dev",
      "stream-pressure-holdout",
      "stream-longitudinal-holdout",
    ].includes(split)
  )
    throw Error("Unknown question set");
  const hidden = split.endsWith("holdout");
  if (!split.startsWith("stream-")) return probes.filter((p) => !!p.holdout === hidden);
  const questions =
    split === "stream-longitudinal-holdout"
      ? longitudinalQuestions
      : split.startsWith("stream-pressure-")
        ? pressureQuestions
        : split.startsWith("stream-transfer-")
          ? transferQuestions
          : streamQuestions;
  return questions
    .filter((q) => !!q.holdout === hidden)
    .map(({ evidence, ...probe }) => ({
      ...probe,
      evidence: evidence.map(({ id, anchor }) => ({ key: id, part: "native", anchor })),
    }));
}

/** Add a chapter only to its designated timeline. Entire withheld subjects
 * stay outside both retrieval and the semantic cache during development. */
export function timelineExtension(split: string) {
  if (split === "stream-longitudinal-holdout")
    return [
      ...transferPool("stream-transfer-dev"),
      ...pressurePool("stream-pressure-dev"),
      ...longitudinalDocuments,
    ];
  if (!split.startsWith("stream-pressure-")) return transferPool(split);
  return [...transferPool("stream-transfer-dev"), ...pressurePool(split)];
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const observedAt = (d: StreamDocument) => Date.parse(d.arrived ?? d.at);

/** Arrival controls visibility. Source time orders facts. Do not search a
 * future record and filter it after ranking: even IDF would leak the future. */
export async function replayTimeline(
  selected: Probe[],
  strategy: "direct" | "recall" | "gateway-pair",
  plan: Plan,
  limit: number,
  follow: Plan = {},
  structural = true,
  vectors?: { cacheRoot: string; documentLimit?: number },
  history?: Library[],
  extension: StreamDocument[] = [],
  survey?: Plan,
  refine?: Plan,
) {
  const db = database();
  let engine: ReturnType<(typeof import("./production.mjs"))["production"]> | undefined;
  try {
    if (strategy === "gateway-pair") {
      if (vectors) throw Error("The production timeline uses keyword retrieval");
      engine = (await import("./production.mjs")).production();
    }
    const replay = populate(db, [], false);
    const dated = [...inventory()].filter(
      (d) => /^\d{4}-\d{2}-\d{2}/.test(d.at) && Number.isFinite(Date.parse(d.at)),
    );
    const stories = [...streamDocuments, ...extension];
    for (const d of stories) {
      const arrival = observedAt(d);
      if (
        !Number.isFinite(arrival) ||
        (d.deleted !== undefined && !(Date.parse(d.deleted) >= arrival))
      )
        throw Error("Invalid arrival or deletion");
    }
    const sequence: StreamDocument[] = [...dated, ...stories].sort(
      (a, b) => observedAt(a) - observedAt(b) || a.id.localeCompare(b.id),
    );
    const deleted = stories
      .filter((d) => d.deleted)
      .sort((a, b) => Date.parse(a.deleted!) - Date.parse(b.deleted!));
    const graph = structural ? streamGraph(db) : undefined;
    const dataset = history && extension.length ? await import("./wiki-transfer.mjs") : undefined;
    const wiki = history
      ? (await import("./wiki-state.mjs")).timelineLibrary(
          db,
          history,
          dataset?.transferCorpus,
          dataset?.transferDates,
        )
      : undefined;
    const streamIds = new Set(stories.map((d) => d.id));
    const docs = db.prepare(
      "INSERT INTO documents(id,source_id,content_hash,content,title,source_created_at,source_updated_at) VALUES(?,?,?,?,?,?,?)",
    );
    const insert = db.prepare("INSERT INTO shelf (rowid,id,title,content) VALUES(?,?,?,?)");
    const remove = db.prepare(
      "DELETE FROM shelf WHERE rowid=(SELECT rowid FROM documents WHERE id=?)",
    );
    const forget = db.prepare("DELETE FROM documents WHERE id=?");
    let added = 0,
      removed = 0,
      until = -Infinity;
    // Merge the sorted cursors. A thread resolves against the live records at
    // arrival, so delaying withdrawals until the next question changes its
    // edges depending on which intermediate questions happened to be asked.
    function expireThrough(at: number) {
      while (removed < deleted.length && Date.parse(deleted[removed]!.deleted!) <= at) {
        const d = deleted[removed++]!;
        // An empty visibility interval contributes to both event counts
        // but must never be a candidate, even during link resolution.
        if (Date.parse(d.deleted!) === observedAt(d)) continue;
        if ((!engine && remove.run(d.id).changes !== 1) || forget.run(d.id).changes !== 1)
          throw Error("Invalid deletion");
      }
    }
    const tick = db.transaction((now: number) => {
      if (!Number.isFinite(now) || now < until) throw Error("Timeline must advance forwards");
      until = now;
      while (added < sequence.length && observedAt(sequence[added]!) <= now) {
        const d = sequence[added++]!;
        const at = observedAt(d);
        // Visibility is [arrival, deletion). Expire first on equal instants.
        expireThrough(at);
        if (d.deleted !== undefined && Date.parse(d.deleted) === at) continue;
        const { lastInsertRowid } = docs.run(
          d.id,
          d.channel,
          hash(d.body),
          d.body,
          d.title,
          d.at,
          d.arrived ?? d.at,
        );
        if (!engine) insert.run(lastInsertRowid, d.id, d.title, d.body);
        if (streamIds.has(d.id)) graph?.add(d);
      }
      expireThrough(now);
    });
    const packets: ColdPacket[] = [];
    const arm = vectors
      ? (await import("./semantic.mjs")).semantic(
          db,
          vectors.cacheRoot,
          vectors.documentLimit,
          extension,
        )
      : undefined;
    const direct: ColdPacket[] = [];
    const port = engine?.port ?? arm?.port ?? lexical(db);
    const sensitive = new Map(stories.map((d) => [d.id, d]));
    const known = db.prepare<[string]>("SELECT 1 FROM documents WHERE id=?");
    const contains = db.prepare<[string, string]>(
      "SELECT 1 FROM documents WHERE id=? AND instr(content,?)>0",
    );
    const visible = (id: string) => {
      if (!known.get(id)) return false;
      const d = sensitive.get(id);
      return !d || (observedAt(d) <= until && (!d.deleted || until < Date.parse(d.deleted)));
    };
    async function read(p: Probe, mode: "direct" | "recall") {
      const [packet] = await retrieve(
        db,
        replay,
        [p],
        mode,
        plan,
        limit,
        port,
        follow,
        graph?.read,
        survey,
        refine,
      );
      graph?.assertHealthy();
      if (
        !packet ||
        packet.gold.some(({ id, anchor }) => !anchor || !contains.get(id, anchor)) ||
        [
          ...packet.hits.flat(),
          ...packet.connections.flat(),
          ...(packet.previews ?? []).map((r) => r.documentId),
          ...(packet.refinement?.hits ?? []).map((r) => r.documentId),
          ...packet.ids,
          ...packet.gold.map((g) => g.id),
        ].some((id) => !visible(id))
      )
        throw Error("Snapshot visibility failed for " + p.id);
      return packet;
    }
    for (const p of selected) {
      const beforeAdded = added,
        beforeRemoved = removed;
      tick(Date.parse(p.asOf ?? ""));
      wiki?.(until);
      // Rebuild once per changed cutoff. Both selectors see identical
      // postings and term statistics, with independent read receipts.
      if (engine) {
        await engine.advance(
          until,
          sequence.slice(beforeAdded, added),
          deleted.slice(beforeRemoved, removed),
        );
        direct.push(await read(p, "direct"));
      }
      packets.push(await read(p, strategy === "direct" ? "direct" : "recall"));
    }
    return {
      ...(engine ? { direct, production: engine.stats() } : {}),
      corpus: hash(JSON.stringify(sequence)),
      added,
      removed,
      packets,
      ...(history ? { libraryHash: hash(JSON.stringify(history)) } : {}),
      ...(arm ? { semantic: arm.stats() } : {}),
    };
  } finally {
    try {
      await engine?.close();
    } finally {
      db.close();
    }
  }
}
