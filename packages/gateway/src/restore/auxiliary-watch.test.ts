// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmod, mkdtemp, realpath, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import { initializeRestoredWatchSchema, rebuildRestoredWatchDatabase } from "./auxiliary-watch.js";
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-restored-watch-")));
  homes.push(home);
  const sourcePath = join(home, "source.db"),
    destinationPath = join(home, "restored.db");
  const sourceKey = Buffer.alloc(32, 7),
    destinationKey = Buffer.alloc(32, 8);
  const source = initializeRestoredWatchSchema(sourcePath, sourceKey);
  source
    .prepare(
      "INSERT INTO watch_defs(id,name,status,dsl_json,added_at) VALUES('invented-watch','Invented reminder','active','{}','2025-01-01')",
    )
    .run();
  source.prepare("INSERT INTO watch_state(watch_id,active) VALUES('invented-watch',1)").run();
  source
    .prepare(
      "INSERT INTO watch_firings(watch_id,seq,node_id,key_hash,fired_at,payload_json) VALUES('invented-watch',1,'invented-node','invented-key','2025-01-01','{\"summary\":\"invented private watch marker\"}')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO watch_deliveries(watch_id,seq,node_id,key_hash,kind,delivered,at) VALUES('invented-watch',?,'invented-node','invented-key','omnesis-notify',?,'2025-01-01')",
    )
    .run(1, 1);
  source
    .prepare(
      "INSERT INTO watch_deliveries(watch_id,seq,node_id,key_hash,kind,delivered,at) VALUES('invented-watch',?,'invented-node','invented-key','omnesis-notify',?,'2025-01-01')",
    )
    .run(2, 0);
  source
    .prepare(
      "INSERT INTO timers(watch_id,node_id,key_hash,instance,kind,key_json,due_at_ms) VALUES('invented-watch','invented-node','invented-key',0,'invented','{}',1)",
    )
    .run();
  source.prepare("UPDATE watch_defs SET note='invented owner note'").run();
  const sourceImage = source.serialize();
  source.close();
  await chmod(sourcePath, 0o600);
  return {
    home,
    sourcePath,
    sourceKey,
    destinationPath,
    destinationKey,
    sourceImage,
    signal: new AbortController().signal,
  };
}
test("fresh encrypted Watch schema preserves completed history while pausing definitions and removing future work", async () => {
  const f = await fixture(),
    before = await readFile(f.sourcePath);
  const result = rebuildRestoredWatchDatabase({
    sourcePath: f.sourcePath,
    sourceKey: f.sourceKey,
    destinationPath: f.destinationPath,
    destinationKey: f.destinationKey,
    signal: f.signal,
  });
  expect(result.watchesPaused).toBe(1);
  expect(result.pendingWorkDiscarded).toBe(2);
  expect(await readFile(f.sourcePath)).toEqual(before);
  const output = openEncryptedSqlite(f.destinationPath, {
    key: f.destinationKey,
    readonly: true,
    migratePlaintext: false,
  });
  try {
    expect(output.prepare("SELECT status,reference_digest FROM watch_defs").get()).toEqual({
      status: "paused",
      reference_digest: null,
    });
    expect(output.prepare("SELECT note FROM watch_defs").pluck().get()).toContain(
      "invented owner note",
    );
    expect(output.prepare("SELECT active FROM watch_state").pluck().get()).toBe(0);
    expect(output.prepare("SELECT count(*) FROM timers").pluck().get()).toBe(0);
    expect(output.prepare("SELECT count(*) FROM watch_firings").pluck().get()).toBe(1);
    expect(output.prepare("SELECT count(*) FROM watch_deliveries").pluck().get()).toBe(1);
  } finally {
    output.close();
  }
  expect(
    (await readFile(f.destinationPath)).includes(Buffer.from("invented private watch marker")),
  ).toBe(false);
});
test("item state is restored as history, with parked item work discarded and compile runs unlinked", async () => {
  const f = await fixture();
  const source = openEncryptedSqlite(f.sourcePath, { key: f.sourceKey, migratePlaintext: false });
  source
    .prepare(
      "INSERT INTO item_ledger(source_id,stream_id,item_id,doc_id,fingerprint,at_ms) VALUES('invented-chat','','m-1','invented-doc','f1',1)",
    )
    .run();
  source
    .prepare("INSERT INTO item_ledger_documents(doc_id,items_hash) VALUES('invented-doc','h1')")
    .run();
  source
    .prepare(
      "INSERT INTO item_ledger_streams(source_id,stream_id,live_since_ms) VALUES('invented-chat','',1700000000000)",
    )
    .run();
  source
    .prepare(
      "INSERT INTO item_looks(watch_id,node_id,source_id,item_id,doc_id,revision,looked_on) VALUES('invented-watch','n','invented-chat','m-1','invented-doc','r',1)",
    )
    .run();
  source
    .prepare(
      "INSERT INTO pending_item_nominations(watch_id,node_id,source_id,item_id,seq,at_ms,event_json) VALUES('invented-watch','n','invented-chat','m-1',1,1,'{}')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO watch_definition_revisions(watch_id,revision,at,reason,note,compile_run_id,previous_compile_run_id,previous_dsl_json) VALUES('invented-watch',1,'2025-01-02','items','reads items','run-2','run-1','{}')",
    )
    .run();
  source
    .prepare(
      "INSERT INTO watch_item_recompiles(watch_id,surface_key,outcome,compile_run_id,at) VALUES('invented-watch','k','upgraded','run-2','2025-01-02')",
    )
    .run();
  source.close();
  const result = rebuildRestoredWatchDatabase({
    sourcePath: f.sourcePath,
    sourceKey: f.sourceKey,
    destinationPath: f.destinationPath,
    destinationKey: f.destinationKey,
    signal: f.signal,
  });
  // The fixture's timer and undelivered row, and the parked item nomination.
  expect(result.pendingWorkDiscarded).toBe(3);
  const output = openEncryptedSqlite(f.destinationPath, {
    key: f.destinationKey,
    readonly: true,
    migratePlaintext: false,
  });
  try {
    const count = (table: string): unknown =>
      output.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
    expect(count("item_ledger")).toBe(1);
    expect(count("item_ledger_documents")).toBe(1);
    expect(output.prepare("SELECT live_since_ms FROM item_ledger_streams").pluck().get()).toBe(
      1_700_000_000_000,
    );
    expect(count("item_looks")).toBe(1);
    expect(count("pending_item_nominations")).toBe(0);
    expect(
      output
        .prepare("SELECT compile_run_id, previous_compile_run_id FROM watch_definition_revisions")
        .get(),
    ).toEqual({ compile_run_id: null, previous_compile_run_id: null });
    expect(
      output.prepare("SELECT outcome, compile_run_id FROM watch_item_recompiles").get(),
    ).toEqual({ outcome: "upgraded", compile_run_id: null });
  } finally {
    output.close();
  }
});
test("a backup written before items existed restores, with the item tables left empty", async () => {
  const f = await fixture();
  const source = openEncryptedSqlite(f.sourcePath, { key: f.sourceKey, migratePlaintext: false });
  for (const table of [
    "item_ledger",
    "item_ledger_documents",
    "item_ledger_wholes",
    "item_ledger_streams",
    "item_looks",
    "pending_item_nominations",
    "watch_definition_revisions",
    "watch_item_recompiles",
  ]) {
    source.exec(`DROP TABLE ${table}`);
  }
  source.exec("ALTER TABLE watch_firings DROP COLUMN items_json");
  source.close();
  const result = rebuildRestoredWatchDatabase({
    sourcePath: f.sourcePath,
    sourceKey: f.sourceKey,
    destinationPath: f.destinationPath,
    destinationKey: f.destinationKey,
    signal: f.signal,
  });
  expect(result.watchesPaused).toBe(1);
  const output = openEncryptedSqlite(f.destinationPath, {
    key: f.destinationKey,
    readonly: true,
    migratePlaintext: false,
  });
  try {
    expect(output.prepare("SELECT count(*) FROM watch_firings").pluck().get()).toBe(1);
    expect(output.prepare("SELECT count(*) FROM item_ledger").pluck().get()).toBe(0);
    expect(output.prepare("SELECT count(*) FROM watch_definition_revisions").pluck().get()).toBe(0);
  } finally {
    output.close();
  }
});
test("a backup missing a table every build has written is still refused", async () => {
  const f = await fixture();
  const source = openEncryptedSqlite(f.sourcePath, { key: f.sourceKey, migratePlaintext: false });
  source.exec("DROP TABLE watch_judge_spend");
  source.close();
  expect(() =>
    rebuildRestoredWatchDatabase({
      sourcePath: f.sourcePath,
      sourceKey: f.sourceKey,
      destinationPath: f.destinationPath,
      destinationKey: f.destinationKey,
      signal: f.signal,
    }),
  ).toThrow("reviewed schema migration");
});
test("a bounded legacy plaintext image is read only in memory and the destination uses the current key", async () => {
  const f = await fixture();
  expect(f.sourceImage.subarray(0, 16).toString()).toBe("SQLite format 3\0");
  expect(
    rebuildRestoredWatchDatabase({
      sourceImage: f.sourceImage,
      destinationPath: f.destinationPath,
      destinationKey: f.destinationKey,
      signal: f.signal,
    }).watchesPaused,
  ).toBe(1);
  expect(
    (await readFile(f.destinationPath)).includes(Buffer.from("invented private watch marker")),
  ).toBe(false);
});
test("foreign executable schema refuses without producing a replacement store", async () => {
  const f = await fixture();
  const db = openEncryptedSqlite(f.sourcePath, { key: f.sourceKey });
  db.exec("CREATE VIEW invented_foreign_program AS SELECT 'invented forbidden program' AS value");
  db.close();
  expect(() =>
    rebuildRestoredWatchDatabase({
      sourcePath: f.sourcePath,
      sourceKey: f.sourceKey,
      destinationPath: f.destinationPath,
      destinationKey: f.destinationKey,
      signal: f.signal,
    }),
  ).toThrow("unreviewed");
  await expect(stat(f.destinationPath)).rejects.toMatchObject({ code: "ENOENT" });
});
