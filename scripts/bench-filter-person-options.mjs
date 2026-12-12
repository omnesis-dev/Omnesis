#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
/**
 * Invented people-picker read benchmark, with fixture creation outside timing.
 * Run the same script on base and candidate through the installed unit queue:
 * node --import tsx scripts/bench-filter-person-options.mjs
 * --people 2000 --records-per-person 2 --body-bytes 8192 --runs 5.
 * A worker runs the production uncounted page read; the parent measures request
 * round trips and event-loop delay. No gateway, model, or external service is used.
 * This isolates page selection from asynchronous counts and HTTP admission.
 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

if (isMainThread) {
  const { values } = parseArgs({
    options: {
      people: { type: "string", default: "2000" },
      "records-per-person": { type: "string", default: "2" },
      "body-bytes": { type: "string", default: "8192" },
      runs: { type: "string", default: "5" },
    },
  });
  const settings = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, Number(value)]),
  );
  for (const value of Object.values(settings))
    if (!Number.isSafeInteger(value) || value < 1) throw Error("Expected positive integer sizes");
  if (settings.people > 2000) throw Error("Fictional phone ranges support at most 2000 people");
  const worker = new Worker(new URL(import.meta.url), { workerData: settings });
  const delay = monitorEventLoopDelay({ resolution: 10 });
  let started;
  let completed = 0;
  worker.on("error", (error) => {
    throw error;
  });
  worker.on("message", async (message) => {
    if (message.ready) {
      delay.enable();
      await new Promise((resolve) => setTimeout(resolve, 25));
    } else {
      console.log(JSON.stringify({ ...message, roundTripMs: performance.now() - started }));
      completed++;
    }
    if (completed < settings.runs) {
      started = performance.now();
      worker.postMessage("read");
    } else {
      await new Promise((resolve) => setTimeout(resolve, 25));
      delay.disable();
      console.log(
        JSON.stringify({
          settings,
          eventLoopP95Ms: delay.percentile(95) / 1e6,
          eventLoopWorstMs: delay.max / 1e6,
          writerHoldMs: 0,
          writesDuringReads: 0,
        }),
      );
      worker.postMessage("close");
    }
  });
} else {
  const { openFilterFixture, LEDGER_PROFILE, publishProfile, insertDocument } =
    await import("../packages/gateway/src/access/filter-test-utils.ts");
  const { readFilterOptions } =
    await import("../packages/gateway/src/access/filter-editor-reads.ts");
  const fixture = openFilterFixture();
  const db = fixture.db;
  db.prepare(
    "INSERT INTO devices(id,name,kind,paired_at) VALUES('fixture-device','Fixture','collector',1)",
  ).run();
  db.prepare(
    "INSERT INTO sources(id,type,account_id,device_id,created_at,updated_at) VALUES('ledger:fixture','ledger','fixture','fixture-device',1,1)",
  ).run();
  publishProfile(db, "ledger", 5, LEDGER_PROFILE);
  const person = db.prepare(
    "INSERT INTO people(id,canonical_name,source,first_seen,last_seen,created_at,updated_at) VALUES(?,?,'fixture','now','now','now','now')",
  );
  const alias = db.prepare(
    "INSERT INTO person_aliases(id,person_id,alias,alias_type,created_at) VALUES(?,?,?,'phone','now')",
  );
  const membership = db.prepare(
    "INSERT INTO document_people(document_id,person_id,role,source_id) VALUES(?,?,'sender','ledger:fixture')",
  );
  const phone = (index) =>
    index < 1000
      ? `+1555010${String(index).padStart(4, "0")}`
      : `+447700900${String(index - 1000).padStart(3, "0")}`;
  db.transaction(() => {
    for (let index = 0; index < workerData.people; index++) {
      const id = `person-${index}`;
      person.run(id, phone(index));
      alias.run(`alias-${index}`, id, phone(index));
      for (let record = 0; record < workerData["records-per-person"]; record++) {
        const document = `record-${index}-${record}`;
        insertDocument(db, {
          id: document,
          sourceId: "ledger:fixture",
          version: 5,
          metadata: {
            documentType: "entry",
            people: [{ role: "sender", name: `Participant ${index}`, phones: [phone(index)] }],
            extra: { padding: "x".repeat(workerData["body-bytes"]) },
          },
        });
        membership.run(document, id);
      }
    }
  })();
  parentPort.on("message", (command) => {
    if (command === "close") {
      fixture.close();
      parentPort.close();
      return;
    }
    const started = performance.now();
    const result = readFilterOptions(
      db,
      { sourceId: "ledger:fixture", field: "$people", q: phone(workerData.people - 1) },
      { withCounts: false },
    );
    if (!result.ok || result.value.items.length !== 1)
      throw Error("Expected exactly one matching person");
    parentPort.postMessage({
      workerMs: performance.now() - started,
      items: result.value.items.length,
      digest: createHash("sha256").update(JSON.stringify(result)).digest("hex"),
      memory: process.memoryUsage(),
    });
  });
  parentPort.postMessage({ ready: true });
}
