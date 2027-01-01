// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * npx tsx scripts/bench-knowledge-cues.mts
 *
 * Compare the original text index with the current cue writer and reader.
 * All data is invented in memory. Count allocated pages, including every
 * posting and owner index. Measure CPU after tokenization and before any
 * claim reads. Times are diagnostics only, never a test threshold.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
  cueKey,
  knowledgeCueLookup,
  publishKnowledgeCues,
} from "../packages/gateway/src/brain/knowledge/cue-index.js";
import { createKnowledgeTables } from "../packages/gateway/src/brain/knowledge/schema.js";

type Batch = Parameters<typeof publishKnowledgeCues>[1];
const count = 2_048;
const rounds = 5;
const ids = Array.from({ length: count }, (_, i) => {
  const h = createHash("sha256")
    .update("owner-" + i)
    .digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join(
    "-",
  );
});
const terms = (n: number) => ["common", "group-" + (n >> 5), "team-" + (n >> 2), "unit-" + n];
const probes = ids.flatMap((_, n) => [...terms(n), "missing-" + n]);

// The pre-compaction layout and SQL. Use identical tickets, hashes and
// transaction boundaries to keep the comparison about storage.
function textIndex(db: Database.Database) {
  db.exec(`
    DROP TRIGGER knowledge_cues_delete;
    DROP TABLE knowledge_cues;
    DROP TABLE knowledge_cue_owners;
    CREATE TABLE knowledge_cues (
      term TEXT NOT NULL, node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
      PRIMARY KEY(term,node_id)
    ) WITHOUT ROWID;
    CREATE INDEX knowledge_cues_node ON knowledge_cues(node_id);
  `);
  const hits = db.prepare<[string], { id: string }>(
    "SELECT node_id AS id FROM knowledge_cues WHERE term=? LIMIT 33",
  );
  return {
    publish(batch: Batch) {
      db.transaction(() => {
        const accept = db.prepare("DELETE FROM knowledge_cue_pending WHERE ticket=? AND node_id=?");
        const clear = db.prepare("DELETE FROM knowledge_cues WHERE node_id=?");
        const add = db.prepare(
          "INSERT OR IGNORE INTO knowledge_cues(term,node_id) SELECT value,? FROM json_each(?)",
        );
        for (const { ticket, id, keys } of batch) {
          if (!accept.run(ticket, id).changes) continue;
          clear.run(id);
          add.run(id, JSON.stringify(keys));
        }
      })();
    },
    lookup: (term: string) => hits.all(cueKey(term)).map((row) => row.id),
  };
}

function cpuMs(operation: () => void) {
  const start = process.cpuUsage();
  operation();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
}

function measure(compact: boolean, keys: string[][]) {
  const db = new Database(":memory:");
  try {
    createKnowledgeTables(db);
    const index = compact
      ? {
          publish: (batch: Batch) => publishKnowledgeCues(db, batch),
          lookup: knowledgeCueLookup(db),
        }
      : textIndex(db);
    const add = db.prepare(`INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,
      meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
      VALUES(?,'wiki','Page','','',1,1,'m','current','{}','{}',1,1)`);
    db.transaction(() => {
      for (const id of ids) add.run(id);
    })();
    const publish = (offset: number) => {
      // Refresh changes just one word on each page.
      const updates = ids.map((id, i) => ({
        ticket: offset + i + 1,
        id,
        keys: offset ? [...keys[i]!.slice(0, -1), cueKey("revised-" + i)] : keys[i]!,
      }));
      const ms = cpuMs(() => {
        for (let i = 0; i < updates.length; i += 12) index.publish(updates.slice(i, i + 12));
      });
      assert.equal(db.prepare("SELECT 1 FROM knowledge_cue_pending LIMIT 1").get(), undefined);
      return ms;
    };
    const build = publish(0);
    const bytes = db
      .prepare(
        `SELECT sum(pgsize) FROM dbstat WHERE name IN
      ('knowledge_cues','knowledge_cues_node','knowledge_cues_owner',
       'knowledge_cue_owners','sqlite_autoindex_knowledge_cue_owners_1')`,
      )
      .pluck()
      .get() as number;
    db.exec(
      "INSERT INTO knowledge_cue_pending(node_id) SELECT id FROM knowledge_nodes ORDER BY rowid",
    );
    const refresh = publish(count);
    // Ignore which 33 rows were sampled for an overfull term: both callers
    // discard such terms. All other hits must match in the same order.
    const signature = createHash("sha256");
    for (const term of probes) {
      const hits = index.lookup(term);
      signature.update(hits.length === 33 ? "-" : JSON.stringify(hits));
    }
    const lookup = cpuMs(() => {
      for (const term of probes) index.lookup(term);
    });
    return { bytes, build, refresh, lookup, signature: signature.digest("hex") };
  } finally {
    db.close();
  }
}

for (const fanout of [12, 48]) {
  const keys = ids.map((_, n) => {
    const words = terms(n);
    while (words.length < fanout) words.push("detail-" + n + "-" + words.length);
    return words.map(cueKey);
  });
  const samples = {
    text: [] as ReturnType<typeof measure>[],
    compact: [] as ReturnType<typeof measure>[],
  };
  for (let round = 0; round < rounds; round++) {
    for (const kind of round % 2 ? (["compact", "text"] as const) : (["text", "compact"] as const))
      samples[kind].push(measure(kind === "compact", keys));
    assert.equal(samples.text[round]!.signature, samples.compact[round]!.signature);
  }
  for (const [kind, rows] of Object.entries(samples)) {
    const median = (key: "build" | "refresh" | "lookup") =>
      Number(
        rows
          .map((r) => r[key])
          .sort((a, b) => a - b)
          [Math.floor(rounds / 2)]!.toFixed(2),
      );
    process.stdout.write(
      JSON.stringify({
        kind,
        owners: count,
        fanout,
        probes: probes.length,
        bytes: rows[0]!.bytes,
        rounds,
        medianCpuMs: {
          build: median("build"),
          refresh: median("refresh"),
          lookup: median("lookup"),
        },
      }) + "\n",
    );
  }
}
