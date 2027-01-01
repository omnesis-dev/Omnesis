// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLabTable, setLabFlag } from "../../lab/store.js";
import { invalidateDiscardedRoutes } from "../../restore/knowledge-routes.js";
import { recordKnowledgeCoverage, KNOWLEDGE_DISCOVERY_POLICY } from "./discovery.js";
import {
  discardSupersededRoutes,
  selectSupersededRoutes,
  type DiscoveryRouteKey,
} from "./route-retention.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { KNOWLEDGE_DOCUMENT_TYPE } from "./source-meta.js";
import { createKnowledgeSourceTriggers } from "./source-triggers.js";
import { advanceKnowledgeCascade, createKnowledgeTables, saveKnowledgeNode } from "./storage.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { createKnowledgeWorkTables } from "./work-schema.js";

let db: Database.Database;
const page = {
  id: "atlas",
  kind: "wiki" as const,
  title: "Atlas workshop",
  markdown:
    '<claim id="day" refs="source:plan">Classes start on Saturday.</claim>\n' +
    '<claim id="place" refs="source:plan">Meet in the studio.</claim>',
  inputVersions: { "source:plan": "plan-v1" },
};

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  createLabTable(db);
  setLabFlag(db, "brain", true);
  db.exec(`
    CREATE TABLE documents(id TEXT PRIMARY KEY, source_id TEXT, title TEXT, content TEXT, content_hash TEXT, metadata TEXT DEFAULT '{}');
    CREATE TABLE removed_sources(id TEXT PRIMARY KEY);
    INSERT INTO documents VALUES('plan','fixture:plans','Class plan','Saturday in the studio','plan-v1','{}');
  `);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  createKnowledgeSourceTriggers(db);
  saveKnowledgeNode(db, { ...page, expectedRevision: 0 }, 1);
  db.exec(
    "INSERT INTO documents VALUES('note','fixture:updates','Timing','Check the day','body','{}')",
  );
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

function route(...claims: string[]): string {
  const sourceRevision = readKnowledgeSourceRevision(db, "note")!;
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "note",
      sourceRevision,
      nodeIds: ["atlas"],
      routes: claims.length
        ? claims.map((claimId) => ({
            nodeId: "atlas",
            claimId,
            kind: "wiki",
            revision: 1,
            reason: "subject_update",
          }))
        : undefined,
    },
    2,
  );
  return sourceRevision;
}

const targets = () =>
  db
    .prepare("SELECT source_revision FROM knowledge_discovery_targets ORDER BY source_revision")
    .pluck()
    .all();
const hints = () =>
  db
    .prepare(
      "SELECT source_revision,claim_id,disposition,basis,result_revision FROM knowledge_routing_hints ORDER BY source_revision,claim_id",
    )
    .all();

it("keeps review results, standalone edges, partial coverage and live challenges through edits and a body revert", () => {
  const original = route("day", "place");
  recordKnowledgeCoverage(
    db,
    {
      subjectId: "note",
      inputRevision: original,
      phase: "interpretation",
      policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
      status: "considered",
    },
    3,
  );
  db.exec("UPDATE documents SET title='Time and location' WHERE id='note'");
  const standalone = route();
  db.exec("UPDATE documents SET content_hash='another' WHERE id='note'");
  const obsolete = route("day");
  db.exec("UPDATE documents SET content_hash='body' WHERE id='note'");
  const current = route("day");
  expect(current).toBe("body:knowledge:3");
  const coverage = () => db.prepare("SELECT * FROM knowledge_discovery_coverage").all();
  const before = coverage();
  const { keys } = selectSupersededRoutes(db, null);
  expect(keys).toHaveLength(3);
  // A review committed in the gap between the read and the writer.
  db.exec(
    "UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence',result_revision=2 WHERE claim_id='place'",
  );
  expect(discardSupersededRoutes(db, keys, [])).toBe(2);
  expect(targets()).toEqual([original, standalone, current]);
  expect(targets()).not.toContain(obsolete);
  expect(hints()).toEqual([
    {
      source_revision: original,
      claim_id: "place",
      disposition: "defer",
      basis: "insufficient_evidence",
      result_revision: 2,
    },
    {
      source_revision: current,
      claim_id: "day",
      disposition: null,
      basis: null,
      result_revision: null,
    },
  ]);
  expect(coverage()).toEqual(before);
  expect(discardSupersededRoutes(db, keys, [])).toBe(0);
  // Source erasure still owns all surviving edges, including reviewed ones.
  db.exec("DELETE FROM documents WHERE id='note'");
  expect(targets()).toEqual([]);
  expect(hints()).toEqual([]);
  expect(discardSupersededRoutes(db, keys, [])).toBe(0);
  expect(db.pragma("foreign_key_check")).toEqual([]);
});

it("does not consume a new proposal when a deleted document id is reused before the writer runs", () => {
  route("day");
  db.exec("UPDATE documents SET title='Changed' WHERE id='note'");
  const { keys } = selectSupersededRoutes(db, null);
  expect(keys).toHaveLength(1);
  db.exec("DELETE FROM documents WHERE id='note'");
  expect(advanceKnowledgeCascade(db, 100, 4).pending).toBe(false);
  db.exec(
    "INSERT INTO documents VALUES('note','fixture:updates','Timing','Check the day','body','{}')",
  );
  expect(route("day")).toBe("body:knowledge:3");
  expect(discardSupersededRoutes(db, keys, [])).toBe(0);
  expect(targets()).toEqual(["body:knowledge:3"]);
  expect(hints()).toHaveLength(1);
});

it("restore and seeding still replay the exact current challenge after a revert", () => {
  route("place");
  db.exec("UPDATE documents SET content_hash='changed' WHERE id='note'");
  route("place");
  db.exec("UPDATE documents SET content_hash='body' WHERE id='note'");
  const revision = route("day");
  const { keys } = selectSupersededRoutes(db, null);
  expect(discardSupersededRoutes(db, keys, [])).toBe(2);
  // Both offline copies preserve source generations and targets, then
  // reconstruct live challenges without copying routing decisions.
  const destination = new Database(db.serialize());
  try {
    destination.exec("DELETE FROM knowledge_routing_hints; DELETE FROM knowledge_changes");
    invalidateDiscardedRoutes(db, destination);
    expect(
      destination.prepare("SELECT source_revision,claim_id FROM knowledge_routing_hints").all(),
    ).toEqual([{ source_revision: revision, claim_id: "day" }]);
    expect(
      destination.prepare("SELECT kind,entity_id,revision FROM knowledge_changes").all(),
    ).toEqual([{ kind: "source_changed", entity_id: "note", revision }]);
    expect(
      destination.prepare("SELECT id FROM knowledge_claims WHERE verification='stale'").all(),
    ).toEqual([{ id: "day" }]);
  } finally {
    destination.close();
  }
});

it("rejects an obsolete in-flight review even after its pending route was discarded", () => {
  route("day");
  db.exec(`INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
    VALUES('b','r','fp','immediate','running',1,1);
    INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
    VALUES('b','atlas','fp','{"source:note":"body","node:atlas":1}',0,'offered');
    INSERT INTO knowledge_claim_outcomes(batch_id,node_id,input_fingerprint,claim_id,input_claim_revision,status)
    VALUES('b','atlas','fp','day',1,'pending');
    UPDATE documents SET title='Revised day' WHERE id='note';`);
  const { keys } = selectSupersededRoutes(db, null);
  expect(discardSupersededRoutes(db, keys, [])).toBe(1);
  expect(() =>
    saveKnowledgeNode(
      db,
      {
        ...page,
        expectedRevision: 1,
        maintenance: {
          batchId: "b",
          runId: "r",
          inputFingerprint: "fp",
          reviewedClaimIds: ["day"],
        },
      },
      4,
    ),
  ).toThrow(/Maintenance source inputs changed/);
  expect(db.prepare("SELECT status FROM knowledge_claim_outcomes").get()).toEqual({
    status: "pending",
  });
  expect(db.prepare("SELECT revision FROM knowledge_revisions").all()).toEqual([{ revision: 1 }]);
});

it.each([
  "UPDATE knowledge_source_revisions SET generation=0",
  "UPDATE knowledge_source_revisions SET generation=9007199254740993",
  "DELETE FROM knowledge_source_revisions",
  "UPDATE knowledge_source_revisions SET deleted=1",
  "UPDATE knowledge_source_revisions SET content_hash='different'",
  "UPDATE documents SET content_hash='body:knowledge:1' WHERE id='note'",
  "INSERT INTO removed_sources VALUES('fixture:updates')",
  "INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES('purge','source','note','deleted',1)",
  "INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES('purge','node','atlas','deleted',1)",
  "INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('atlas',1)",
  "UPDATE knowledge_routing_hints SET disposition='preserve',basis='source_cited',result_revision=2",
  "UPDATE knowledge_routing_hints SET result_revision=2",
  "UPDATE knowledge_routing_hints SET basis='unexplained_review'",
])("rechecks the writer fence after %s", (change) => {
  route("day");
  db.exec("UPDATE documents SET title='Revised day' WHERE id='note'");
  const { keys } = selectSupersededRoutes(db, null);
  expect(keys).toHaveLength(1);
  db.exec(change);
  expect(discardSupersededRoutes(db, keys, [])).toBe(0);
  expect(targets()).toEqual(["body"]);
  expect(hints()).toHaveLength(1);
});

it("leaves a queued page due when the Brain is disabled in flight", () => {
  route("day");
  db.exec("UPDATE documents SET title='Revised day' WHERE id='note'");
  const { keys } = selectSupersededRoutes(db, null);
  setLabFlag(db, "brain", false);
  expect(discardSupersededRoutes(db, keys, [])).toBeNull();
  setLabFlag(db, "brain", true);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
  expect(discardSupersededRoutes(db, keys, [])).toBeNull();
  expect(targets()).toEqual(["body"]);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  expect(discardSupersededRoutes(db, keys, [])).toBe(1);
});

it("leaves proposals untouched when the source became a generated mirror", () => {
  route("day");
  db.exec("UPDATE documents SET title='Changed' WHERE id='note'");
  const { keys } = selectSupersededRoutes(db, null);
  db.prepare("UPDATE documents SET metadata=json_object('documentType',?) WHERE id='note'").run(
    KNOWLEDGE_DOCUMENT_TYPE,
  );
  expect(discardSupersededRoutes(db, keys, [])).toBe(0);
  expect(hints()).toHaveLength(1);
});

it("retains both type and account exclusions until the operator includes that source", () => {
  route("day");
  db.exec("UPDATE documents SET title='Revised day' WHERE id='note'");
  const { keys } = selectSupersededRoutes(db, null);
  expect(discardSupersededRoutes(db, keys, ["fixture"])).toBe(0);
  expect(discardSupersededRoutes(db, keys, ["fixture:updates"])).toBe(0);
  expect(discardSupersededRoutes(db, keys, ["fixture:other"])).toBe(1);
});

function insertHint(revision: string): DiscoveryRouteKey {
  db.prepare("INSERT INTO knowledge_discovery_targets VALUES('note',?,'atlas',1)").run(revision);
  db.prepare(
    `INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
    VALUES('note',?,'atlas',1,'day','subject_update')`,
  ).run(revision);
  return ["note", revision, "atlas", "day"];
}

it("retires obsolete routes when the source reports a prefixed hexadecimal body digest", () => {
  const hash = "sha256:" + "7b".repeat(32);
  db.prepare("UPDATE documents SET content_hash=? WHERE id='note'").run(hash);
  const previous = route("day");
  db.exec("UPDATE documents SET title='Changed' WHERE id='note'");
  const current = route("day");
  expect(previous).toBe(hash + ":knowledge:1");
  expect(current).toBe(hash + ":knowledge:2");
  const original = insertHint(hash);
  const older: DiscoveryRouteKey = ["note", previous, "atlas", "day"];
  const { keys } = selectSupersededRoutes(db, null);
  expect(keys).toEqual([original, older]);
  expect(discardSupersededRoutes(db, keys, [])).toBe(2);
  expect(targets()).toEqual([current]);
});

it("keeps current, future, equal-generation and ambiguous identities even for stale reader keys", () => {
  db.exec(
    "UPDATE documents SET title='Changed' WHERE id='note'; UPDATE documents SET title='Timing' WHERE id='note'",
  );
  const protectedKeys = [
    "body:knowledge:2",
    "other:knowledge:2",
    "body:knowledge:3",
    "body:knowledge:01",
    "body:knowledge:0",
    "body:knowledge:-1",
    "body:knowledge:1:knowledge:1",
    "body:knowledge:1.0",
    "body:knowledge:1x",
    "sha256:short:knowledge:1",
    "sha256:" + "a".repeat(65),
    "sha256:" + "z".repeat(64),
    "opaque:" + "a".repeat(64),
    "sha256:" + "a".repeat(64) + ":knowledge:1:knowledge:1",
    "body:knowledge:",
    ":knowledge:1",
    "",
  ].map(insertHint);
  const valid = insertHint("body:knowledge:1");
  expect(selectSupersededRoutes(db, null).keys).toEqual([valid]);
  expect(discardSupersededRoutes(db, [valid, ...protectedKeys.slice(0, 15)], [])).toBe(1);
  expect(discardSupersededRoutes(db, protectedKeys.slice(15), [])).toBe(0);
  expect(hints()).toHaveLength(protectedKeys.length);
  expect(targets()).not.toContain(valid[1]);
});

it("seeks only edited sources between full passes", () => {
  for (let i = 0; i < 256; i++) insertHint("a" + i);
  db.exec("UPDATE documents SET title='New schedule' WHERE id='note'");
  const { statements, stop } = recordStatements(db);
  expect(selectSupersededRoutes(db, null, ["unrelated"])).toEqual({ keys: [], after: null });
  expect(selectSupersededRoutes(db, null, ["note"]).keys).toHaveLength(16);
  stop();
  const plans = [...statements].flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(
    expect.stringMatching(/SEARCH h USING PRIMARY KEY \(source_id=\?\)/),
  );
  expect(plans.some((step) => /SCAN h\b|TEMP B-TREE/.test(step))).toBe(false);
});

it("resumes within an edited source and skips unrelated history between edited sources", () => {
  // The first slice fills the writer. The next fills the reader with
  // reviewed hints. Both continuations must stay in the edited set.
  for (let i = 0; i < 16; i++) insertHint("a" + i);
  for (let i = 0; i < 128; i++) insertHint("b" + i);
  db.exec(`
    INSERT INTO documents VALUES('second','fixture:updates','Details','Check the place','body','{}');
    INSERT INTO knowledge_discovery_targets VALUES('second','body','atlas',1);
    INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
      VALUES ('second','body','atlas',1,'place','subject_update');
    INSERT INTO documents VALUES('other','fixture:updates','History','Earlier classes','body','{}');
    WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<4096)
      INSERT INTO knowledge_discovery_targets SELECT 'other','prior'||n,'atlas',1 FROM rows;
    INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
      SELECT source_id,source_revision,node_id,1,'day','subject_update'
      FROM knowledge_discovery_targets WHERE source_id='other';
    UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence',result_revision=1
      WHERE source_id='other' OR (source_id='note' AND source_revision LIKE 'b%');
    UPDATE documents SET title='Revised' WHERE id IN ('note','second');
  `);
  const last = insertHint("z");
  const edited = ["second", "note"];
  const { statements, stop } = recordStatements(db);
  let after: DiscoveryRouteKey | null = null;
  const sizes: number[] = [];
  const discarded: DiscoveryRouteKey[] = [];
  do {
    const slice = selectSupersededRoutes(db, after, edited);
    sizes.push(slice.keys.length);
    expect(discardSupersededRoutes(db, slice.keys, [])).toBe(slice.keys.length);
    discarded.push(...slice.keys);
    after = slice.after;
  } while (after && sizes.length < 40);
  stop();
  expect(sizes).toEqual([16, 0, 2]);
  expect(discarded.slice(-2)).toEqual([last, ["second", "body", "atlas", "place"]]);
  expect(hints()).toHaveLength(4096 + 128);
  const plans = [...statements]
    .filter(([sql]) => sql.includes("FROM knowledge_routing_hints h") && sql.includes("ORDER BY"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(
    expect.stringMatching(
      /SEARCH h USING PRIMARY KEY \(source_id=\? AND \(source_revision,node_id,claim_id\)>/,
    ),
  );
  expect(plans.some((step) => /SCAN h\b|TEMP B-TREE/.test(step))).toBe(false);
});

it("seeks beyond a retained prefix and bounds each writer slice, including a malformed request", () => {
  for (let i = 0; i < 256; i++) insertHint("a" + i);
  db.exec(
    "UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence',result_revision=1",
  );
  db.exec("UPDATE documents SET title='Revised day' WHERE id='note'");
  const last = insertHint("z");
  const { statements, stop } = recordStatements(db);
  const first = selectSupersededRoutes(db, null);
  expect(first.keys).toEqual([]);
  expect(first.after).not.toBeNull();
  const second = selectSupersededRoutes(db, first.after);
  expect(second.keys).toEqual([]);
  const third = selectSupersededRoutes(db, second.after);
  expect(third).toEqual({ keys: [last], after: null });
  expect(() =>
    discardSupersededRoutes(
      db,
      Array.from({ length: 17 }, () => last),
      [],
    ),
  ).toThrow(/Too many/);
  expect(discardSupersededRoutes(db, third.keys, [])).toBe(1);
  stop();
  const plans = [...statements]
    .filter(([sql]) =>
      /knowledge_routing_hints|knowledge_discovery_targets|knowledge_source_revisions/.test(sql),
    )
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(
    expect.stringMatching(
      /SEARCH h USING PRIMARY KEY .*source_id.*source_revision.*node_id.*claim_id/,
    ),
  );
  expect(plans.some((step) => /SCAN |TEMP B-TREE/.test(step))).toBe(false);
  expect(plans).toContainEqual(expect.stringMatching(/SEARCH d USING .*\(id=\?\)/));
  expect(hints()).toHaveLength(256);
});
