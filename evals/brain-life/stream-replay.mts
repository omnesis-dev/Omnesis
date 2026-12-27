// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  MAX_RELATED,
  type RelatedOriginals,
} from "../../packages/gateway/src/brain/knowledge/related-originals.js";
import { inventory } from "./history.js";
import { database, populate } from "./replay.mjs";
import { retrieve, lexical, type ColdPacket, type Plan } from "./recall.mjs";
import { streamDocuments, streamQuestions, type StreamDocument } from "./stream/index.js";
import { probes, type Probe } from "./queries/index.js";

export function questions(split: string): Probe[] {
  if (!["dev", "holdout", "stream-dev", "stream-holdout"].includes(split))
    throw Error("Unknown question set");
  const hidden = split.endsWith("holdout");
  if (!split.startsWith("stream-")) return probes.filter((p) => !!p.holdout === hidden);
  return streamQuestions
    .filter((q) => !!q.holdout === hidden)
    .map(({ evidence, ...probe }) => ({
      ...probe,
      evidence: evidence.map(({ id, anchor }) => ({ key: id, part: "native", anchor })),
    }));
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const observedAt = (d: StreamDocument) => Date.parse(d.arrived ?? d.at);

/** Arrival controls visibility. Source time orders facts. Do not search a
 * future record and filter it after ranking: even IDF would leak the future. */
export async function replayTimeline(
  selected: Probe[],
  strategy: "direct" | "recall",
  plan: Plan,
  limit: number,
  follow: Plan = {},
  structural = true,
) {
  const db = database();
  try {
    const replay = populate(db, [], false);
    const dated = [...inventory()].filter(
      (d) => /^\d{4}-\d{2}-\d{2}/.test(d.at) && Number.isFinite(Date.parse(d.at)),
    );
    const sequence: StreamDocument[] = [...dated, ...streamDocuments].sort(
      (a, b) => observedAt(a) - observedAt(b) || a.id.localeCompare(b.id),
    );
    const deleted = streamDocuments
      .filter((d) => d.deleted)
      .sort((a, b) => Date.parse(a.deleted!) - Date.parse(b.deleted!));
    const docs = db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)");
    const insert = db.prepare("INSERT INTO shelf (rowid,id,title,content) VALUES(?,?,?,?)");
    const remove = db.prepare(
      "DELETE FROM shelf WHERE rowid=(SELECT rowid FROM documents WHERE id=?)",
    );
    const forget = db.prepare("DELETE FROM documents WHERE id=?");
    let added = 0,
      removed = 0,
      until = -Infinity;
    const tick = db.transaction((now: number) => {
      if (!Number.isFinite(now) || now < until) throw Error("Timeline must advance forwards");
      until = now;
      while (added < sequence.length && observedAt(sequence[added]!) <= now) {
        const d = sequence[added++]!;
        const { lastInsertRowid } = docs.run(
          d.id,
          d.channel,
          hash(d.body),
          d.body,
          d.title,
          d.at,
          d.arrived ?? d.at,
        );
        insert.run(lastInsertRowid, d.id, d.title, d.body);
      }
      while (removed < deleted.length && Date.parse(deleted[removed]!.deleted!) <= now) {
        const d = deleted[removed++]!;
        if (remove.run(d.id).changes !== 1 || forget.run(d.id).changes !== 1)
          throw Error("Invalid deletion");
      }
    });
    const packets: ColdPacket[] = [];
    const port = lexical(db);
    const sensitive = new Map(streamDocuments.map((d) => [d.id, d]));
    const visible = (id: string) => {
      const d = sensitive.get(id);
      return !d || (observedAt(d) <= until && (!d.deleted || until < Date.parse(d.deleted)));
    };
    // Respect the same arrival/deletion boundary as ranking, including
    // resolution of parent ids. A shared thread is scoped to a channel.
    const related: RelatedOriginals = async (seeds) =>
      seeds.flatMap((from) => {
        const seed = sensitive.get(from);
        if (!seed || !visible(from)) return [];
        return streamDocuments
          .filter((d) => d.id !== from && visible(d.id))
          .flatMap((d) => {
            const reply = d.replyTo === from || seed.replyTo === d.id;
            if (!reply && !(seed.thread && seed.thread === d.thread && seed.channel === d.channel))
              return [];
            return [
              {
                from,
                edge: reply ? ("replies-to" as const) : ("part-of-thread" as const),
                ref: {
                  documentId: d.id,
                  title: d.title,
                  ts: Date.parse(d.at),
                  sourceId: d.channel,
                  sourceType: "synthetic",
                },
              },
            ];
          })
          .sort(
            (a, b) =>
              Number(b.edge === "replies-to") - Number(a.edge === "replies-to") ||
              b.ref.ts - a.ref.ts,
          )
          .slice(0, MAX_RELATED);
      });
    for (const p of selected) {
      tick(Date.parse(p.asOf ?? ""));
      const [packet] = await retrieve(
        db,
        replay,
        [p],
        strategy,
        plan,
        limit,
        port,
        follow,
        structural ? related : undefined,
      );
      if (
        !packet ||
        [
          ...packet.hits.flat(),
          ...packet.connections.flat(),
          ...packet.ids,
          ...packet.gold.map((g) => g.id),
        ].some((id) => !visible(id))
      )
        throw Error("Snapshot visibility failed for " + p.id);
      packets.push(packet);
    }
    return { corpus: hash(JSON.stringify(sequence)), added, removed, packets };
  } finally {
    db.close();
  }
}
