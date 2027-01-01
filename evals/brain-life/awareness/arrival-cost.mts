// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { isolate } from "../gateway.mjs";
import { fixture, request } from "./arrival-fixture.mjs";
import { freshSnapshots } from "./arrival-fresh.mjs";
import { snapshots } from "./arrival-story.mjs";
import { question } from "./arrival-questions.mjs";

const ids = [...snapshots, ...freshSnapshots];
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

function read(path: string, id: string, query: string) {
  const params = { ...request(query), proposeExcerpts: true };
  const open = (verbose?: (message?: unknown) => void) =>
    new Database(path, { readonly: true, fileMustExist: true, ...(verbose ? { verbose } : {}) });
  // Count actual statements, including executions of reused statements.
  // Trace only the work sample. Never output SQL text.
  const counts = { total: 0, columns: 0, identity: 0, bodies: 0, nodes: 0, headers: 0 };
  const traced = open((message) => {
    const sql = String(message);
    counts.total++;
    if (sql.startsWith("PRAGMA table_info(documents)")) counts.columns++;
    if (sql.startsWith("SELECT source_id,provider_id FROM documents WHERE id=")) counts.identity++;
    if (sql.startsWith("SELECT content,content_hash,")) counts.bodies++;
    if (sql.startsWith("SELECT * FROM knowledge_nodes WHERE id=")) counts.nodes++;
    if (
      sql.startsWith(
        "SELECT id,kind,title,meaning_revision,validity,fields_json FROM knowledge_nodes WHERE id=",
      )
    )
      counts.headers++;
  });
  const observe = (db: Database.Database) => captureOwnerOrientation(db, params);
  const result = (() => {
    try {
      return observe(traced);
    } finally {
      traced.close();
    }
  })();
  const digest = hash(result);
  const live = open();
  try {
    const times: number[] = [];
    for (let i = 0; i < 13; i++) {
      const start = performance.now();
      const taken = observe(live);
      const elapsed = performance.now() - start;
      if (hash(taken) !== digest) throw Error("Different view within a fixed snapshot");
      if (i >= 3) times.push(elapsed);
    }
    return { id, question: !!query, digest, counts, times, bytes: Buffer.byteLength(result.text) };
  } finally {
    live.close();
  }
}
function run() {
  const [action, root, extra] = process.argv.slice(2);
  if (!root || extra) throw Error("Expected prepare|measure and a scratch path");
  if (action === "prepare") {
    mkdirSync(root, { mode: 0o700 });
    for (const id of ids)
      writeFileSync(join(root, id + ".db"), fixture(id).image, { mode: 0o600, flag: "wx" });
    return { images: ids.length };
  }
  if (action !== "measure") throw Error("Unknown action");
  const rows = ids.flatMap((id) =>
    ["", question(id)].map((q) => read(join(root, id + ".db"), id, q)),
  );
  const times = rows.flatMap((r) => r.times).sort((a, b) => a - b);
  const pct = (p: number) => times[Math.ceil(p * times.length) - 1];
  return { rows, p50: pct(0.5), p95: pct(0.95) };
}
if (import.meta.main) {
  const restore = isolate();
  try {
    process.stdout.write(JSON.stringify(run()) + "\n");
  } finally {
    restore();
  }
}
