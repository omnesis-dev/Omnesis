// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { database } from "../../../brain-life/replay.mts";
import { transferPool } from "../../../brain-life/transfer/index.ts";
import { transferCorpus, transferDates } from "../../../brain-life/wiki-transfer.mts";
import { packet, snapshot, start, timelineLibrary } from "../../../brain-life/wiki-state.mts";

const arrival = (d) => Date.parse(d.arrived ?? d.at);

it("publishes every development record exactly once at an arrival cutoff", () => {
  const originals = transferPool("stream-transfer-dev");
  expect(transferCorpus.size).toBe(96);
  expect(new Set(transferCorpus.values())).toEqual(new Set(originals));
  expect(transferDates.length).toBeLessThanOrEqual(30);
  const labels = new Map([...transferCorpus].map(([label, d]) => [d.id, label]));
  expect(labels.size).toBe(transferCorpus.size);
  for (const label of labels.values()) expect(label).toMatch(/^rx[0-9a-f]{12}$/);

  let prior = start;
  const seen = new Set();
  for (const asOf of transferDates) {
    const cutoff = Date.parse(asOf);
    const view = snapshot(prior, asOf, transferCorpus);
    const rows = packet(view).originals;
    const visible = originals.filter(
      (d) => arrival(d) <= cutoff && (!d.deleted || Date.parse(d.deleted) > cutoff),
    );
    expect(rows.map(([label]) => label).sort()).toEqual(
      visible.map((d) => labels.get(d.id)).sort(),
    );
    expect(Math.max(...[...view.incoming].map((label) => arrival(view.records.get(label))))).toBe(
      cutoff,
    );
    for (const [label, sourceTime, received, , , , , parent] of rows) {
      const d = transferCorpus.get(label);
      expect(sourceTime).toBe(d.at);
      expect(received).toBe(d.arrived ?? d.at);
      const target = labels.get(d.replyTo);
      expect(parent).toBe(view.records.has(target) ? target : null);
    }
    for (const label of view.incoming) {
      expect(seen.has(label)).toBe(false);
      seen.add(label);
    }
    prior = { ...prior, asOf };
  }
  expect(seen).toEqual(new Set(transferCorpus.keys()));
});

it("unmasks only original IDs for a published transfer claim and respects the reader cutoff", () => {
  const db = database();
  try {
    const asOf = transferDates[0];
    const view = snapshot(start, asOf, transferCorpus);
    const [a, b] = [...view.incoming];
    const labels = [a, b];
    const ids = labels.map((label) => transferCorpus.get(label).id);
    const put = db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)");
    for (const label of labels) {
      const d = transferCorpus.get(label);
      put.run(
        d.id,
        d.channel,
        createHash("sha256").update(d.body).digest("hex"),
        d.body,
        d.title,
        d.at,
        d.arrived ?? d.at,
      );
    }
    const library = {
      asOf,
      counter: 1,
      claims: [{ id: "c1", page: "Review", text: "Check both originals.", sources: labels }],
    };
    const tick = timelineLibrary(db, [library], transferCorpus, transferDates);
    const refs = () =>
      db
        .prepare("SELECT target_id FROM knowledge_dependencies WHERE target_kind='source'")
        .pluck()
        .all()
        .sort();
    tick(Date.parse(asOf) - 1);
    expect(refs()).toEqual([]);
    tick(Date.parse(asOf));
    expect(refs()).toEqual(ids.sort());
    expect(() => timelineLibrary(db, [library])).toThrow(/history/);
    const future = [...transferCorpus].find(([, d]) => arrival(d) > Date.parse(asOf))[0];
    const unseen = { ...library, claims: [{ ...library.claims[0], sources: [future] }] };
    expect(() =>
      timelineLibrary(db, [unseen], transferCorpus, transferDates)(Date.parse(asOf)),
    ).toThrow(/Unseen support/);
  } finally {
    db.close();
  }
});
