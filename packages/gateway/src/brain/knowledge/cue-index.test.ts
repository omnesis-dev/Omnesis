// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { invalidateDiscardedRoutes } from "../../restore/knowledge-routes.js";
import {
  knowledgeCueLookup,
  knowledgeCueTicket,
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "./cue-index.js";
import { rankPageCues } from "./page-directory.js";
import { createKnowledgeTables } from "./schema.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { createKnowledgeWorkTables } from "./work-schema.js";

function store() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY,content_hash TEXT,source_id TEXT)");
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  return db;
}

let db: Database.Database;
beforeEach(() => {
  db = store();
});
afterEach(() => db.close());

function page(id: string, title = "Ceramic transducer") {
  db.prepare(
    `INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,
    meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    VALUES(?,'wiki',?,'','',1,1,'original','current','{}','{}',1,1)`,
  ).run(id, title);
}

function publish() {
  return publishKnowledgeCues(db, prepareKnowledgeCues(db));
}

it("keeps a stable owner through edits and VACUUM without ranking by insertion order", () => {
  page("discard");
  page("zulu");
  page("alpha");
  expect(publish()).toBe(3);
  const owners = () => db.prepare("SELECT * FROM knowledge_cue_owners ORDER BY owner_key").all();
  const lookup = knowledgeCueLookup(db);
  expect(
    db.prepare("SELECT DISTINCT typeof(term) kind,length(term) bytes FROM knowledge_cues").all(),
  ).toEqual([{ kind: "blob", bytes: 12 }]);
  db.exec("DELETE FROM knowledge_nodes WHERE id='discard'");
  const prior = owners();
  expect(prior).toHaveLength(2);
  db.exec("UPDATE knowledge_nodes SET title='Ceramic transducer design' WHERE id='alpha'");
  expect(publish()).toBe(1);
  db.exec("VACUUM");
  expect(owners()).toEqual(prior);
  expect(lookup("design")).toEqual(["alpha"]);
  expect(lookup("ceramic")).toEqual(["alpha", "zulu"]);
  expect(rankPageCues(db, "ceramic transducer")).toEqual(["alpha", "zulu"]);
  expect(db.pragma("foreign_key_check")).toEqual([]);
});

it.each(["ON", "OFF"])("removes postings before owner reuse with foreign keys %s", (mode) => {
  db.pragma("foreign_keys=" + mode);
  page("same");
  expect(publish()).toBe(1);
  db.exec("UPDATE knowledge_nodes SET title='Displaced subject' WHERE id='same'");
  const obsolete = prepareKnowledgeCues(db);
  db.exec("DELETE FROM knowledge_nodes WHERE id='same'");
  for (const table of ["knowledge_cue_pending", "knowledge_cues", "knowledge_cue_owners"])
    expect(db.prepare("SELECT 1 FROM " + table).get()).toBeUndefined();
  page("same", "Orchard lighting");
  expect(publishKnowledgeCues(db, obsolete)).toBe(0);
  expect(publish()).toBe(1);
  const lookup = knowledgeCueLookup(db);
  expect(lookup("displaced")).toEqual([]);
  expect(lookup("ceramic")).toEqual([]);
  expect(lookup("orchard")).toEqual(["same"]);
});

it("rejects malformed postings without consuming tickets or clearing published terms", () => {
  page("kept");
  expect(publish()).toBe(1);
  db.exec("UPDATE knowledge_nodes SET title='Listening platform' WHERE id='kept'");
  page("fresh");
  const pending = prepareKnowledgeCues(db);
  expect(pending).toHaveLength(2);
  expect(() => publishKnowledgeCues(db, [pending[0]!, { ...pending[1]!, keys: ["abcd"] }])).toThrow(
    /constraint/i,
  );
  expect(knowledgeCueTicket(db)).toBeNull();
  expect(prepareKnowledgeCues(db)).toEqual(pending);
  expect(knowledgeCueLookup(db)("ceramic")).toEqual(["kept"]);
  expect(publish()).toBe(2);
  expect(knowledgeCueLookup(db)("ceramic")).toEqual(["fresh"]);
  expect(knowledgeCueLookup(db)("listening")).toEqual(["kept"]);
});

it("consumes a repair ticket without rewriting unchanged postings", () => {
  page("garden");
  expect(publish()).toBe(1);
  const changes = () => db.prepare<[], number>("SELECT total_changes()").pluck().get()!;
  const revise = (title: string) => {
    db.prepare("UPDATE knowledge_nodes SET title=? WHERE id='garden'").run(title);
    const before = changes();
    expect(publish()).toBe(1);
    return changes() - before;
  };
  expect(revise("CERAMIC transducer")).toBe(1); // ticket only
  expect(revise("Ceramic workshop")).toBe(3); // ticket, one removal and one insertion
  expect(knowledgeCueLookup(db)("transducer")).toEqual([]);
  expect(knowledgeCueLookup(db)("workshop")).toEqual(["garden"]);
});

it("seeks the compact term and owner trees even for common words and replacements", () => {
  for (let i = 0; i < 100; i++) page("page-" + i);
  for (let i = 0; i < 9; i++) publish();
  expect(knowledgeCueTicket(db)).not.toBeNull();
  db.exec("UPDATE knowledge_nodes SET title='Ceramic transducer array' WHERE id='page-1'");
  const { statements, stop } = recordStatements(db);
  expect(publish()).toBe(1);
  expect(knowledgeCueLookup(db)("ceramic")).toHaveLength(33);
  expect(rankPageCues(db, "ceramic transducer")).toEqual([]);
  stop();
  const plans = [...statements]
    .filter(([sql]) => /knowledge_cue_owners|knowledge_cues\b/.test(sql))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContain("SEARCH c USING PRIMARY KEY (term=?)");
  expect(plans).toContain("SEARCH o USING INTEGER PRIMARY KEY (rowid=?)");
  expect(plans).toContainEqual(
    expect.stringMatching(/SEARCH knowledge_cues USING .*knowledge_cues_owner \(owner_key=\?\)/),
  );
  expect(plans).not.toContainEqual(
    expect.stringMatching(/TEMP B-TREE|SCAN (c|o|knowledge_cue\w*)\b/),
  );
});

it("uses the partial answer index on restore and the source-first key for cascades", () => {
  page("archive");
  db.exec(`
    INSERT INTO documents VALUES('letter','v1','invented'),('reply','v1','invented');
    INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,
      fingerprint,meaning_revision,meaning_hash)
      VALUES('archive','subject','A plan',0,6,'all','unverified','draft',1,'original');
    INSERT INTO knowledge_discovery_targets VALUES('letter','v1','archive',1),('reply','v1','archive',1);
    INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
      SELECT source_id,source_revision,node_id,1,'subject','open_question' FROM knowledge_discovery_targets;
  `);
  expect(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='knowledge_routing_node'").get(),
  ).toBeUndefined();
  const destination = new Database(db.serialize());
  try {
    destination.exec("DELETE FROM knowledge_routing_hints");
    const { statements, stop } = recordStatements(db);
    invalidateDiscardedRoutes(db, destination);
    stop();
    const plans = [...statements]
      .filter(([sql]) => sql.includes("FROM knowledge_routing_hints"))
      .flatMap(([sql, params]) => queryPlan(db, sql, params));
    expect(plans).toContainEqual(
      expect.stringMatching(/SCAN knowledge_routing_hints USING INDEX knowledge_answer_routes/),
    );
    expect(plans).toContainEqual(
      expect.stringMatching(
        /SEARCH knowledge_routing_hints USING INDEX knowledge_answer_routes \(node_id=\? AND claim_id=\?\)/,
      ),
    );
    expect(destination.prepare("SELECT COUNT(*) FROM knowledge_routing_hints").pluck().get()).toBe(
      2,
    );
    expect(plans).not.toContainEqual(expect.stringMatching(/TEMP B-TREE/));
  } finally {
    destination.close();
  }
  const deletionPlan = (sql: string) => queryPlan(db, sql, []).join("\n");
  expect(
    deletionPlan("DELETE FROM knowledge_discovery_targets WHERE source_id='letter'"),
  ).toContain(
    "SEARCH knowledge_routing_hints USING PRIMARY KEY (source_id=? AND source_revision=? AND node_id=?)",
  );
  expect(deletionPlan("DELETE FROM documents WHERE id='letter'")).toMatch(
    /SEARCH knowledge_discovery_targets USING .* \(source_id=\?\)/,
  );
  expect(deletionPlan("DELETE FROM knowledge_nodes WHERE id='archive'")).toMatch(
    /SEARCH knowledge_discovery_targets USING .*knowledge_discovery_target_nodes \(node_id=\?\)/,
  );
  db.exec("DELETE FROM documents WHERE id='letter'");
  expect(db.prepare("SELECT source_id FROM knowledge_routing_hints").all()).toEqual([
    { source_id: "reply" },
  ]);
  db.exec("DELETE FROM knowledge_nodes WHERE id='archive'");
  expect(db.prepare("SELECT 1 FROM knowledge_routing_hints").get()).toBeUndefined();
  expect(db.pragma("foreign_key_check")).toEqual([]);
});
