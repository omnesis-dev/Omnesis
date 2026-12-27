// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createKnowledgeTables, saveKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
  migrateKnowledgeCues,
  cueTerms,
} from "./cue-index.js";
import { matchWorldChanges } from "./world-routing.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(`CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT,content_hash TEXT,content TEXT,title TEXT, source_created_at TEXT);
 INSERT INTO documents VALUES ('mail','fiction:1','new','Confirmed.','Cobalt glasshouse GH723', '2026-04-03'),
 ('first','fixture:1','old','Waiting','Inquiry','2026-03-02');`);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
});
afterEach(() => db.close());
const input = { id: "mail", revision: "new", excluded: [], tasks: true };
function seed(id = "case", title = "Cobalt glasshouse", key = "GH723", revision = 0) {
  saveKnowledgeNode(
    db,
    {
      id,
      title,
      kind: "wiki",
      expectedRevision: revision,
      inputVersions: { "source:first": "old" },
      markdown: `<claim id="ask" refs="source:first">Is ${title} ${key} still pending?</claim>`,
      claims: [
        {
          id: "ask",
          modality: "question",
          epistemicStatus: "unsupported",
          validUntil: Date.parse("2026-04-01"),
        },
      ],
    },
    1,
  );
}
function index() {
  const work = prepareKnowledgeCues(db);
  return publishKnowledgeCues(db, work);
}
it("rejects stale index work even after deleting and recreating the same identity", () => {
  seed();
  const first = prepareKnowledgeCues(db);
  seed("case", "West platform", "KM217", 1);
  const second = prepareKnowledgeCues(db);
  db.exec("DELETE FROM knowledge_nodes");
  seed();
  expect(publishKnowledgeCues(db, first)).toBe(0);
  expect(publishKnowledgeCues(db, second)).toBe(0);
  expect(index()).toBe(1);
  expect(index()).toBe(0);
  expect(matchWorldChanges(db, input)).toMatchObject([
    { nodeId: "case", claimId: "ask", reason: "open_question" },
  ]);
});
it("rebuilds existing pages in bounded batches, drops common keys and cannot accumulate duplicate work", () => {
  for (let i = 0; i < 47; i++) seed("p" + i, "Cobalt glasshouse", "GH" + (723 + i));
  db.exec("DELETE FROM knowledge_cue_pending");
  migrateKnowledgeCues(db);
  migrateKnowledgeCues(db);
  expect([index(), index(), index(), index(), index()]).toEqual([12, 12, 12, 11, 0]);
  expect(
    db.prepare("SELECT count(*) AS n FROM knowledge_cues WHERE node_id='p1'").get(),
  ).toMatchObject({ n: 5 });
  expect(matchWorldChanges(db, input).map((m) => m.nodeId)).toEqual(["p0"]);
});
it("fences hidden inputs, exclusions, code collisions, withdrawn pages and obsolete source revisions", () => {
  seed();
  seed("parallel", "Cobalt glasshouse", "GH822");
  index();
  expect(matchWorldChanges(db, input).map((m) => m.nodeId)).toEqual(["case"]);
  for (const exclusion of ["fixture:1", "fiction", "fixture"])
    expect(matchWorldChanges(db, { ...input, excluded: [exclusion] })).toEqual([]);
  expect(matchWorldChanges(db, { ...input, revision: "old" })).toEqual([]);
  db.exec(`UPDATE knowledge_nodes SET fields_json='{"withdrawn":true}' WHERE id='case'`);
  expect(matchWorldChanges(db, input)).toEqual([]);
});
it("rolls back the full discovery selection after a concurrent page edit", () => {
  seed();
  seed("peer");
  index();
  const routes = matchWorldChanges(db, input);
  expect(routes).toHaveLength(2);
  seed("peer", "Other key", "GH522", 1);
  expect(() =>
    recordKnowledgeDiscoveryTargets(
      db,
      { sourceId: "mail", sourceRevision: "new", nodeIds: ["case", "peer"], routes },
      4,
    ),
  ).toThrow(/target changed/);
  expect(db.prepare("SELECT * FROM knowledge_discovery_targets").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toEqual([]);
});
it("normalizes width variants, segments scripts and limits unique terms", () => {
  expect(cueTerms("ＧＨ７２３ GH723 確認")).toEqual(["gh723", "確認"]);
  expect(cueTerms(Array.from({ length: 512 }, (_, i) => "term" + i).join(" "))).toHaveLength(64);
});
