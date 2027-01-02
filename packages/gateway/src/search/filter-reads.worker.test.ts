// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A search's filter reads, made on the real io worker against a temp database,
 * return exactly what the same reads return on a direct handle.
 */

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { createDatabase } from "../db.js";
import { Scheduler } from "../scheduler/scheduler.js";
import { IoTaskRunner } from "../scheduler/runners/io.js";
import { ioGateFromScheduler } from "../scheduler/io-ops.js";
import { documentSourceEntries } from "./filter-reads.js";
import { personFilterDocumentIds, type PersonFilterBucket } from "./person-filter.js";

const WORKER_URL = new URL("../workers/io-worker.ts", import.meta.url);
const LOADER_URL = new URL("../workers/register-tsx.mjs", import.meta.url).href;
const NOW = "2025-02-01T10:00:00Z";

const paths: string[] = [];
const schedulers: Scheduler[] = [];

afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.dispose();
  for (const path of paths.splice(0))
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

it("returns what the direct reads return", async () => {
  const path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  paths.push(path);
  const db = createDatabase(path);
  const document = db.prepare(
    `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at)
     VALUES (?,?,?,?,'Notes','Invented notes.',?,'{}',?,?,?,?)`,
  );
  const person = db.prepare(
    `INSERT INTO people (id,canonical_name,merged_into,source,first_seen,last_seen,created_at,updated_at)
     VALUES (?,?,?,'extracted',?,?,?,?)`,
  );
  const link = db.prepare(
    "INSERT INTO document_people (document_id,person_id,role) VALUES (?,?,?)",
  );
  person.run("maya", "Example person maya", null, NOW, NOW, NOW, NOW);
  person.run("maya-old", "Example person maya (alias)", "maya", NOW, NOW, NOW, NOW);
  person.run("jamie", "Example person jamie", null, NOW, NOW, NOW, NOW);
  const sources = [
    ["google:maya@example.com", "gmail:maya@example.com"],
    ["google:maya@example.com", "gcal:maya@example.com"],
    ["obsidian:vault", "obsidian-notes:vault"],
  ];
  for (let i = 0; i < 60; i++) {
    const [providerId, sourceId] = sources[i % sources.length];
    document.run(`d${i}`, providerId, sourceId, `d${i}`, `h${i}`, NOW, NOW, NOW, NOW);
    if (i % 2) link.run(`d${i}`, i % 4 === 1 ? "maya-old" : "maya", "sender");
    if (i % 3 === 0) link.run(`d${i}`, "jamie", "recipient");
  }
  const buckets: PersonFilterBucket[][] = [
    [{ personIds: ["maya"], roles: ["sender"] }],
    [{ personIds: ["maya"] }, { personIds: ["jamie"], roles: ["recipient"] }],
    [{ personIds: ["jamie"] }, { personIds: ["maya"], roles: ["attendee"] }],
  ];
  const direct = {
    entries: documentSourceEntries(db),
    people: buckets.map((b) => personFilterDocumentIds(db, b)),
  };
  expect(direct.entries).toHaveLength(3);
  expect(direct.people[1].documentIds.length).toBeGreaterThan(0);
  expect(direct.people[2].emptyBucket).toBe(1);
  db.close();

  const scheduler = new Scheduler({ enablePreemption: false });
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: path,
      concurrency: 1,
      heartbeatIntervalMs: 1_000,
      heartbeatWarnGapMs: 10_000,
      workerUrl: WORKER_URL,
      workerExecArgv: ["--import", LOADER_URL],
    }),
  );
  await scheduler.start();
  schedulers.push(scheduler);
  const gate = ioGateFromScheduler(scheduler);
  expect(await gate.documentSourceEntries()).toStrictEqual(direct.entries);
  for (let i = 0; i < buckets.length; i++)
    expect(await gate.personFilterDocumentIds(buckets[i])).toStrictEqual(direct.people[i]);
});
