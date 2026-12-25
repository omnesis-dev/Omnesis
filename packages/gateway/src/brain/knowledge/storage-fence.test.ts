// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createBriefsStorageTables } from "../storage/schema.js";
import { createKnowledgeTables } from "./storage.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import {
  isKnowledgeNodeReadable,
  knowledgeNodeFence,
  knowledgeNodeFences,
  type KnowledgeFenceTarget,
} from "./storage-fence.js";

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT,content_hash TEXT)");
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  db.exec("PRAGMA foreign_keys=OFF");
  const node = db.prepare(
    `INSERT INTO knowledge_nodes(id,kind,owner_id,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
     VALUES(?,?,?,?,'','',1,1,'h',?,'{}','{}',1,1)`,
  );
  node.run("page", "wiki", null, "Page", "current");
  node.run("stale_page", "wiki", null, "Stale page", "stale");
  node.run("tombstoned", "wiki", null, "Tombstoned", "current");
  node.run("purging", "wiki", null, "Purging", "current");
  node.run("obs_live", "observation", "obs_live", "Live", "current");
  node.run("obs_orphan", "observation", "obs_orphan", "Orphan", "current");
  node.run("loop_live", "loop", "loop_live", "Live loop", "current");
  db.exec(`
    INSERT INTO knowledge_node_tombstones VALUES('tombstoned',1),('loop_gone',1);
    INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES('purge','node','purging','1',1);
    INSERT INTO observation_related_loops VALUES('obs_live','loop_live'),('obs_orphan','loop_gone');
  `);
});
afterEach(() => db.close());

it("judges readability exactly as the full fence's hidden verdict", () => {
  const verdicts = Object.fromEntries(
    ["page", "stale_page", "tombstoned", "purging", "obs_live", "obs_orphan", "missing"].map(
      (id) => [id, isKnowledgeNodeReadable(db, id)],
    ),
  );
  expect(verdicts).toEqual({
    page: true,
    stale_page: true,
    tombstoned: false,
    purging: false,
    obs_live: true,
    // An observation attached to a deleted loop is hidden with it.
    obs_orphan: false,
    missing: false,
  });
  for (const [id, readable] of Object.entries(verdicts))
    expect(knowledgeNodeFence(db, id).hidden).toBe(!readable);
});

/** A repeatable stream of choices in [0, 1). */
function choices(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

/** Pages, notes and sources in every state the fence distinguishes, cycles included. */
function seedGraph(seed: number): KnowledgeFenceTarget[] {
  const next = choices(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  const sources = Array.from({ length: 12 }, (_, index) => `s${index}`);
  for (const id of sources) {
    if (next() < 0.9) db.prepare("INSERT INTO documents VALUES(?,'notes','h1')").run(id);
    if (next() < 0.4)
      db.prepare(
        "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES(?,'h1',?,1,?)",
      ).run(id, Number(next() < 0.2), pick([0, 1]));
  }
  const nodes = Array.from({ length: 14 }, (_, index) => `n${index}`);
  const targets: KnowledgeFenceTarget[] = [];
  for (const id of nodes) {
    db.prepare(
      `INSERT INTO knowledge_nodes(id,kind,owner_id,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
       VALUES(?,?,NULL,'Page','','',1,?,'h',?,'{}','{"state":1}',1,1)`,
    ).run(
      id,
      pick(["wiki", "wiki", "loop", "doc_annotation"]),
      pick([1, 1, 1, 2]),
      next() < 0.12 ? "stale" : "current",
    );
    if (next() < 0.08)
      db.prepare(
        "INSERT INTO knowledge_owner_changes(kind,owner_id,operation,changed_at) VALUES('loop',?,?,1)",
      ).run(id, pick(["update", "review", "create"]));
    if (next() < 0.08) db.prepare("INSERT INTO knowledge_node_tombstones VALUES(?,1)").run(id);
    targets.push({ id }, { id, selector: { kind: "field", id: "state" } });
    for (const claim of ["a", "b", "c"]) {
      db.prepare(
        `INSERT INTO knowledge_claims(node_id,id,text,parent_id,span_start,span_end,support_logic,epistemic_status,verification,fingerprint,meaning_revision,meaning_hash,verifier)
         VALUES(?,?,'Text',?,0,4,'all',?,?,'f',?,'h',?)`,
      ).run(
        id,
        claim,
        claim !== "a" && next() < 0.4 ? "a" : null,
        next() < 0.95 ? "asserted" : "uncertain",
        next() < 0.9 ? "verified" : pick(["stale", "unverified"]),
        pick([1, 1, 1, 2]),
        next() < 0.95 ? CONTEXTUAL_VERIFIER : "older-verifier",
      );
      targets.push({ id, selector: { kind: "claim", id: claim } });
      const cited = new Map<string, { target: string; kind: string; version: string }>();
      for (let count = Math.floor(next() * 3); count > 0; count--) {
        const upstream = pick(nodes);
        const choice = next();
        if (choice < 0.7) {
          const target = pick(sources);
          const version = pick(['"h1"', '"h1"', '"h1"', '"h1:knowledge:1"']);
          cited.set(`source:${target}`, { target, kind: "source", version });
        } else {
          const selector = choice < 0.85 ? "#claim:a" : choice < 0.93 ? "" : "#field:state";
          cited.set(`wiki:${upstream}${selector}`, {
            target: upstream,
            kind: "node",
            version: "1",
          });
        }
      }
      for (const [ref, { target, kind, version }] of cited)
        db.prepare("INSERT INTO knowledge_dependencies VALUES(?,?,?,?,?,?,?)").run(
          id,
          claim,
          ref,
          target,
          kind,
          next() < 0.9 ? "supports" : "context",
          version,
        );
    }
  }
  return [...targets, { id: "never_existed" }, ...targets.slice(0, 3)];
}

it("fences a batch exactly as it fences each target alone", () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 40; seed++) {
    db.exec(
      "DELETE FROM knowledge_dependencies; DELETE FROM knowledge_claims; DELETE FROM knowledge_nodes; DELETE FROM knowledge_source_revisions; DELETE FROM knowledge_owner_changes; DELETE FROM knowledge_node_tombstones; DELETE FROM documents",
    );
    const targets = seedGraph(seed);
    const alone = targets.map(({ id, selector }) => knowledgeNodeFence(db, id, selector));
    expect(knowledgeNodeFences(db, targets)).toEqual(alone);
    for (const [index, fence] of alone.entries())
      seen.add(`${targets[index]!.selector?.kind ?? "node"} ${fence.stale}`);
  }
  // The graphs reach both verdicts for each kind of target the walk narrows by.
  expect([...seen]).toEqual(
    expect.arrayContaining(["node true", "node false", "claim true", "claim false"]),
  );
  expect(knowledgeNodeFences(db, [])).toEqual([]);
});
