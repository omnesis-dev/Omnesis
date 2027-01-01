// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { database } from "../../../brain-life/replay.mts";
import { streamGraph } from "../../../brain-life/stream-graph.mts";
import { apply, dates, snapshot, start, timelineLibrary } from "../../../brain-life/wiki-state.mts";

function setup() {
  const db = database();
  const g = streamGraph(db);
  const insert = db.prepare(
    "INSERT INTO documents(id,source_id,content_hash,content,title,source_created_at,source_updated_at) VALUES (?,?,?,?,?,?,?)",
  );
  return {
    db,
    read: g.read,
    add(id, attrs = {}) {
      const d = {
        channel: "fabric",
        at: "2025-03-01",
        title: "Scrolls",
        body: "Paint a scroll.",
        ...attrs,
        id,
      };
      insert.run(
        d.id,
        d.channel,
        createHash("sha256").update(d.body).digest("hex"),
        d.body,
        d.title,
        d.at,
        d.arrived ?? d.at,
      );
      g.add(d);
    },
  };
}

it("resolves the production thread forward and backward on arrival without linking every sibling or crossing channels", async () => {
  const { db, read, add } = setup();
  try {
    add("a", { thread: "loom", replyTo: "x" });
    add("b", { thread: "loom", channel: "elsewhere" });
    expect(await read(["a"])).toEqual([]);
    add("c", { thread: "loom" });
    add("d", { thread: "loom" });
    add("e", { thread: "loom" });
    expect((await read(["c"])).map((e) => e.ref.documentId)).toEqual(["a"]);
    expect(await read(["b"])).toEqual([]);
    add("x", { channel: "another" });
    expect((await read(["a"])).map((e) => e.ref.documentId)).toEqual(["x", "c", "d", "e"]);
    db.prepare("DELETE FROM documents WHERE id='x'").run();
    expect((await read(["a"])).map((e) => e.ref.documentId)).toEqual(["c", "d", "e"]);
  } finally {
    db.close();
  }
});

it("uses only published snapshots at the reader clock, loses a premise immediately and never fetches a claimed future original", async () => {
  const { db, read, add } = setup();
  try {
    const view = snapshot(start, dates[0]);
    const [[label1, one], [label2, two]] = [...view.records].filter(
      ([, d]) => !d.thread && !d.replyTo && !d.deleted,
    );
    add(one.id, one);
    add(two.id, two);
    const first = apply(view, {
      remove: [],
      write: [{ page: "Party", text: "A synthetic statement", sources: [label1, label2] }],
    }).library;
    const next = apply(snapshot(first, dates[1]), { remove: ["c1"], write: [] }).library;
    expect(() => timelineLibrary(db, [next])).toThrow(/history/);
    const tick = timelineLibrary(db, [first, next]);
    tick(Date.parse(dates[0]) - 1);
    expect(await read([one.id])).toEqual([]);
    tick(Date.parse(dates[0]));
    expect((await read([one.id])).map((e) => e.ref.documentId)).toEqual([two.id]);
    db.prepare("DELETE FROM documents WHERE id=?").run(two.id);
    expect(await read([one.id])).toEqual([]);
    tick(Date.parse(dates[1]));
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_claims").get().n).toBe(0);
    expect(() => tick(Date.parse(dates[0]))).toThrow(/rewind/);
    first.claims[0].sources.push("unavailable");
    expect(() => timelineLibrary(db, [first])(Date.parse(dates[0]))).toThrow(/Unseen support/);
  } finally {
    db.close();
  }
});
