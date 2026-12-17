// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { EventBus } from "../events.js";
import { createIndexDatabase, setIndexedDocument } from "../indexer/db.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { openWatchStores, startWatchV2Engine } from "./engine-task.js";
import { startWatchV2 } from "./host.js";
import { ReplayClock, watchReplayClock, watchReplay, replayStep } from "./replay.js";

const START = "2027-03-01T07:00:00.000Z";
const FIRST = "2027-03-01T08:00:00.000Z";
const SECOND = "2027-03-02T08:00:00.000Z";

afterEach(() => vi.unstubAllEnvs());

it("requires synthetic and experimental mode and an explicit UTC replay epoch", () => {
  vi.stubEnv("OMNESIS_SYNTHETIC", "1");
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  vi.stubEnv("OMNESIS_WATCHBENCH_START", undefined);
  expect(watchReplayClock()).toBeUndefined();
  vi.stubEnv("OMNESIS_WATCHBENCH_START", START);
  expect(watchReplayClock()?.now()).toBe(Date.parse(START));
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
  expect(watchReplayClock()).toBeUndefined();
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  vi.stubEnv("OMNESIS_SYNTHETIC", "0");
  expect(watchReplayClock()).toBeUndefined();
  expect(replayStep.safeParse({ at: "yesterday" }).success).toBe(false);
  expect(replayStep.safeParse({ at: START, reset: true }).success).toBe(false);
});

it("drives the real engine through silent days and preserves the arrival boundary", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-watch-replay-"));
  const db = createFreshTestDatabase(join(dir, "test.db"));
  const indexDb = createIndexDatabase(join(dir, "index.db"));
  const journalPath = join(dir, "watch.db");
  const bus = new EventBus();
  const clock = new ReplayClock(Date.parse(START));
  const host = startWatchV2({
    enabled: () => true,
    journalPath,
    db,
    indexDb,
    analyticsDb: null,
    bus,
    storageKey: null,
    replayNow: clock.now,
    signals: { importing: () => false, reportedPhase: () => "incremental" },
  })!;
  const opened = openWatchStores({ journalPath, storageKey: null });
  if (!opened.ok) throw new Error(opened.reason);
  const engine = startWatchV2Engine({
    replay: clock,
    stores: opened.stores,
    journal: host.store,
    writes: host.writes,
    analyticsDb: null,
    indexDb,
    ontologyDb: db,
    getEmbedder: () => null,
    getCompleter: () => null,
    tunables: { eventsPerWatch: 1 },
  });
  try {
    const replay = watchReplay(clock, host, engine, db, indexDb);
    await replay.step({ at: START });
    const id = "daily";
    const ontology = await engine.ontology();
    engine.definitions.put({
      id,
      name: id,
      addedAt: START,
      fromSeq: 0,
      note: null,
      status: "active",
      compileRunId: null,
      requestKey: null,
      referenceDigest: null,
      dsl: {
        watch: {
          name: id,
          firing_policy: "stays_active",
          ontology_fingerprint: ontology.fingerprint,
          nodes: [
            {
              id: "tick",
              type: "source.time",
              recurring: "0 8 * * *",
              output_map: { due_at: "$e.dueAt" },
            },
          ],
          sink: { input: "tick", output_map: { due_at: "$n.tick.due_at" } },
        },
      },
    });

    const before = await replay.step({ at: FIRST, beforeArrival: true });
    expect(before.watches[0]).toMatchObject({ status: "active", firings: [] });
    const doc = {
      id: "11111111-2222-4333-8444-555555555555",
      providerId: "example",
      sourceId: "example",
      externalId: "letter",
      title: "Letter",
      contentHash: "rev",
      documentType: "note",
      metadata: {},
      sourceCreatedAt: START,
      sourceUpdatedAt: START,
      people: [],
    };
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
          metadata, source_created_at, source_updated_at, ingested_at, updated_at, people_resolved_at)
         VALUES (?, ?, ?, ?, ?, '', ?, '{}', ?, ?, ?, ?, ?)`,
    ).run(
      doc.id,
      doc.providerId,
      doc.sourceId,
      doc.externalId,
      doc.title,
      doc.contentHash,
      START,
      START,
      START,
      START,
      START,
    );
    bus.emit("document.upserted", {
      before: null,
      after: doc,
      afterContent: "",
      changedFields: [],
      contentChanged: true,
    });
    setIndexedDocument(indexDb, doc.id, doc.contentHash, 0, "2027-02-28T07:00:00Z");
    const update = setTimeout(
      () => setIndexedDocument(indexDb, doc.id, doc.contentHash, 0, START),
      20,
    );
    try {
      const settled = await replay.step({ at: FIRST, indexExternalIds: [doc.externalId] });
      expect(settled.watches[0]?.firings).toHaveLength(1);
      expect(settled.indexed).toEqual([{ id: doc.id, externalId: doc.externalId }]);
      expect(settled.head).toBe(2);
      expect(host.store.read(0, 2)).toMatchObject([
        { kind: "doc.event", observedAt: FIRST, occurredAt: START },
        { kind: "doc.indexed", observedAt: FIRST, occurredAt: FIRST },
      ]);
    } finally {
      clearTimeout(update);
    }
    const after = await replay.step({ at: "2027-03-03T07:00:00Z" });
    expect(after.watches[0]?.firings).toMatchObject([
      { observedAt: FIRST, firedAt: FIRST, key: "singleton" },
      { observedAt: SECOND, firedAt: SECOND, key: "singleton" },
    ]);
    await expect(replay.step({ at: START })).rejects.toThrow(/backwards/);
    await expect(replay.step({ at: after.at, indexExternalIds: ["missing"] })).rejects.toThrow(
      /unique/,
    );
  } finally {
    await engine.stop();
    host.stop();
    indexDb.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
