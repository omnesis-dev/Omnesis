// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { setDocumentCaption } from "../../data/document-captions.js";
import { ioGateFromScheduler } from "../../scheduler/io-ops.js";
import { IoTaskRunner } from "../../scheduler/runners/io.js";
import { Scheduler } from "../../scheduler/scheduler.js";
import {
  createFreshTestDatabase,
  createFreshTestMemoryDatabase,
} from "../../testing/fresh-database.js";
import { readRelatedOriginals } from "./context-reads.js";
import { originalSnapshot, relatedOriginals } from "./related-originals.js";
import { recordKnowledgeSourceChange } from "./storage.js";
import { queryPlan, recordStatements } from "./test-utils.js";

const question = "Which hangar and cabinet hold the sundial prototype?";
const focus = { question, at: 1, direct: { candidates: [] } };
function scene(path?: string) {
  const db = path ? createFreshTestDatabase(path) : createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
    if (path)
      for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
  });
  const insert = db.prepare(
    `INSERT INTO documents
      (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
     VALUES(?,'fixture',?,?,?,?,'v1','{}','2026-04-12','2026-04-12','2026-04-12','2026-04-12')`,
  );
  const add = (id: string, title: string, text: string, source = "fixture:" + id) =>
    insert.run(id, source, id, title, text);
  add("start", "Sundial prototype", "The curator transferred my box to Tyne Harbor.");
  add("via", "Tyne Harbor / arrival", "Your case is filed under “Pebble Ink”.");
  add("last", "Pebble Ink", "Hangar east, cabinet five.");
  const related = () => relatedOriginals(db, ["start"], focus);
  return { db, add, related };
}

it("follows only live body labels and returns an all-or-nothing, version-bound proposal", () => {
  const { db, related } = scene();
  expect(related()).toEqual([
    expect.objectContaining({
      edge: "mention",
      from: "start",
      via: expect.objectContaining({ documentId: "via" }),
      ref: expect.objectContaining({ documentId: "last" }),
      snapshot: originalSnapshot(db, ["start", "via", "last"]),
    }),
  ]);
  expect(JSON.stringify(related())).not.toContain("cabinet five");
  expect(relatedOriginals(db, ["start"])).toEqual([]);
  expect(relatedOriginals(db, ["start"], { question, at: 1 })).toEqual([]);
  expect(relatedOriginals(db, ["start"], { ...focus, question: "Sundial prototype" })).toEqual([]);
  expect(
    relatedOriginals(db, ["start"], { ...focus, question: "Find the other prototype hangar" }),
  ).toEqual([]);
});
it("values the missing terms jointly and prefers a shorter path at equal coverage", () => {
  const { db, related } = scene();
  db.exec("UPDATE documents SET content='East hangar. Case number NMX-76342.' WHERE id='via'");
  db.exec("UPDATE documents SET title='NMX-76342',content='Cabinet six.' WHERE id='last'");
  expect(related()).toMatchObject([
    { from: "start", via: { documentId: "via" }, ref: { documentId: "last" } },
  ]);
  db.exec("UPDATE documents SET content='East hangar again.' WHERE id='last'");
  // A single name and one word at the other end are insufficient.
  expect(related()).toEqual([]);
  db.exec("UPDATE documents SET content='My prototype went to Tyne Harbor.' WHERE id='start'");
  expect(related()).toMatchObject([{ from: "start", ref: { documentId: "via" } }]);
  db.exec(
    "UPDATE documents SET content='Hangar closed. Cabinet sealed. The curator transferred my box to Tyne Harbor.' WHERE id='start'",
  );
  expect(related()).toEqual([]);
});

it("rejects competing paths, popular prefixes and identifier continuations", () => {
  const { db, add, related } = scene();
  add("rival", "Pebble Ink — packing slip", "West hangar, cabinet seven.", "fixture:last");
  expect(related()).toEqual([]);
  db.exec("UPDATE documents SET content='Stationery.' WHERE id='rival'");
  expect(related()).toMatchObject([{ ref: { documentId: "last" } }]);
  for (let i = 0; i < 100; i++)
    add("n" + i, "Pebble Ink notebook " + i, "Spare paper.", "fixture:last");
  expect(related()).toEqual([]);
  db.exec("UPDATE documents SET content='Check manifest TPK-8124.' WHERE id='start'");
  for (const [n, suffix] of ["X", "-97", "0"].entries())
    add("p" + n, "TPK-8124" + suffix, "East hangar, cabinet five.", "fixture:last");
  expect(related()).toEqual([]);
});

it("consults interior labels only within earlier search hits, rechecking the live title", () => {
  const { db, related } = scene();
  db.exec("UPDATE documents SET title='Attachment for Pebble Ink' WHERE id='last'");
  expect(related()).toEqual([]);
  const checked = () =>
    relatedOriginals(db, ["start"], { ...focus, direct: { candidates: ["last"] } });
  expect(checked()).toMatchObject([{ ref: { documentId: "last" } }]);
  db.exec("UPDATE documents SET title='Attachment for Pebble Inkwell' WHERE id='last'");
  expect(checked()).toEqual([]);
});

it("retains repeated positions and checks caption visibility again on the next read", () => {
  const { db } = scene();
  const ids = ["via", "last", "via"];
  const rows = () => JSON.parse(originalSnapshot(db, ids)!);
  const before = rows();
  expect(before).toMatchObject([
    { source: "fixture:via", captioned: 0 },
    { source: "fixture:last", captioned: 0 },
    { source: "fixture:via", captioned: 0 },
  ]);
  setDocumentCaption(db, {
    documentId: "via",
    text: "Additional description",
    pictureEtag: "v1",
    model: "test",
    promptVersion: 1,
    createdAt: "2026-04-12T10:00:00Z",
  });
  expect(rows()).toEqual([
    { ...before[0], captioned: 1 },
    before[1],
    { ...before[2], captioned: 1 },
  ]);
  db.exec("DELETE FROM documents WHERE id='via'");
  expect(originalSnapshot(db, ids)).toBeNull();
});

it("will not infer through missing, generated, oversized or captioned records", () => {
  const { db, related } = scene();
  for (const id of ["start", "via", "last"]) {
    for (const change of [
      () => db.prepare("UPDATE documents SET source_id='omnesis-chat' WHERE id=?").run(id),
      () =>
        db
          .prepare(`UPDATE documents SET metadata='{"documentType":"knowledge"}' WHERE id=?`)
          .run(id),
      () =>
        db
          .prepare(
            "INSERT INTO removed_sources(id,removed_at) SELECT source_id,1 FROM documents WHERE id=?",
          )
          .run(id),
      () =>
        db
          .prepare(
            "INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at) SELECT provider_id,source_id,external_id,stream_id,1 FROM documents WHERE id=?",
          )
          .run(id),
      () =>
        recordKnowledgeSourceChange(db, { documentId: id, contentHash: "v1", deleted: true }, 2),
      () =>
        db.prepare("UPDATE documents SET content=content||? WHERE id=?").run("é".repeat(1024), id),
      () =>
        setDocumentCaption(db, {
          documentId: id,
          text: "A second reference",
          pictureEtag: "v1",
          model: "test",
          promptVersion: 1,
          createdAt: "2026-04-12T10:00:00Z",
        }),
      () => db.prepare("DELETE FROM documents WHERE id=?").run(id),
    ]) {
      db.exec("SAVEPOINT original");
      change();
      expect(related()).toEqual([]);
      db.exec("ROLLBACK TO original; RELEASE original;");
    }
  }
  expect(related()).toHaveLength(1);
});

it("rejects signatures, negative instructions, marketing and ungrounded detours", () => {
  const { db, related } = scene();
  for (const text of [
    "Regards.\n--\nTyne Harbor",
    "Signed.\n> Addressed to Tyne Harbor.",
    "Our sponsor. Sponsored by Tyne Harbor.",
    "Do not send my order to Tyne Harbor.",
    "Printed in a catalogue from Tyne Harbor.",
    "Tyne Harbor will send a brochure.",
    "I signed as “Tyne Harbor”. The request was withdrawn.",
  ]) {
    db.prepare("UPDATE documents SET content=? WHERE id='start'").run(text);
    expect(related()).toEqual([]);
  }
  db.exec("UPDATE documents SET content='Assigned to Tyne Harbor.' WHERE id='start'");
  db.exec("UPDATE documents SET content='Sponsored cabinet promotion.' WHERE id='last'");
  expect(related()).toEqual([]);
  db.exec("UPDATE documents SET content='The catalogue costs two crowns.' WHERE id='last'");
  expect(related()).toEqual([]);
});

it("seeks by source and title, caps lookups, and honours cancellation", () => {
  const { db, add, related } = scene();
  const { statements, stop } = recordStatements(db);
  try {
    expect(related()).toHaveLength(1);
  } finally {
    stop();
  }
  const plans = [...statements]
    .filter(([sql]) => /^\s*SELECT/i.test(sql))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(expect.stringContaining("idx_documents_source_id (source_id>?)"));
  expect(plans).toContainEqual(
    expect.stringContaining("idx_documents_title_source (source_id=? AND <expr>>? AND <expr><?)"),
  );
  expect(plans).not.toContainEqual(expect.stringMatching(/TEMP B-TREE|SCAN (?:d|documents)\b/));
  const window = [...statements].find(([sql]) => sql.includes("idx_documents_title_source"));
  expect(window?.[1].at(-1)).toBe(4);

  for (let i = 0; i < 64; i++) add("channel" + i, "Storage", "Boxes received.");
  expect(related()).toEqual([]);
  const selected = { ...focus, direct: { candidates: ["start", "via", "last"] } };
  expect(relatedOriginals(db, ["start"], selected)).toHaveLength(1);
  const controller = new AbortController();
  let visits = 0;
  expect(() =>
    relatedOriginals(db, ["start"], selected, () => {
      if (++visits === 24) controller.abort();
      controller.signal.throwIfAborted();
    }),
  ).toThrow();
  expect(db.inTransaction).toBe(false);
});
it("transports only current paths through the ordinary reader worker", async () => {
  const path = join(tmpdir(), "omnesis-test-" + randomUUID() + ".db");
  const { db, related } = scene(path);
  const scheduler = new Scheduler({ enablePreemption: false });
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: path,
      heartbeatIntervalMs: 1000,
      heartbeatWarnGapMs: 10000,
      workerUrl: new URL("../../workers/io-worker.ts", import.meta.url),
      workerExecArgv: ["--import", new URL("../../workers/register-tsx.mjs", import.meta.url).href],
    }),
  );
  try {
    await scheduler.start();
    const worker = ioGateFromScheduler(scheduler);
    const run = () => readRelatedOriginals(worker, ["start"], focus, new AbortController().signal);
    const expected = related();
    expect(expected).toHaveLength(1);
    expect(await run()).toEqual(expected);
    db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fixture:via',1)");
    expect(await run()).toEqual([]);
  } finally {
    await scheduler.dispose();
  }
});
