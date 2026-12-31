// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, onTestFinished } from "vitest";
import { runMigrations } from "../../data/migrations.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { COGNITION_AUTHORED_SOURCES } from "../cognition-authored.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { createKnowledgeTables, getKnowledgeNode, saveKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
  migrateKnowledgeCues,
  migrateKnowledgeAnswerRoutes,
  migrateRoutingPairs,
  cueTerms,
} from "./cue-index.js";
import { sourceHasDiscoveryObligation } from "./discovery-gate.js";
import { matchWorldChanges } from "./world-routing.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { knowledgeWriterHandlers } from "./writer.js";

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
it("does not reindex a repeated save with the same source version", () => {
  seed();
  expect(index()).toBe(1);
  seed("case", "Cobalt glasshouse", "GH723", 1);
  expect(index()).toBe(0);
});
it("rebuilds existing pages in bounded batches, drops common keys and cannot accumulate duplicate work", () => {
  for (let i = 0; i < 47; i++) seed("p" + i, "Cobalt glasshouse", "GH" + (723 + i));
  db.exec("DELETE FROM knowledge_cue_pending");
  migrateKnowledgeCues(db);
  migrateKnowledgeCues(db);
  expect([index(), index(), index(), index(), index()]).toEqual([12, 12, 12, 11, 0]);
  expect(
    db
      .prepare(
        "SELECT count(*) AS n FROM knowledge_cues JOIN knowledge_cue_owners USING(owner_key) WHERE node_id='p1'",
      )
      .get(),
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
it.each([
  ["page edit", /target changed/, "reroute"],
  [
    "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='peer'",
    /not available/,
    "reroute",
  ],
  ["INSERT INTO knowledge_node_tombstones VALUES('peer',1)", /target changed/, "reroute"],
  [
    "INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES('purge','node','peer','1',1)",
    /target changed/,
    "reroute",
  ],
  ["UPDATE documents SET content_hash='changed' WHERE id='mail'", /source changed/, "reject"],
  [
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES('mail','new',0,4,1)",
    /source changed/,
    "reject",
  ],
  [
    "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fiction:1')",
    /source changed/,
    "reject",
  ],
] as const)(
  "rolls back the full discovery selection after a concurrent %s",
  (change, error, outcome) => {
    seed();
    seed("peer");
    index();
    const routes = matchWorldChanges(db, input);
    expect(routes).toHaveLength(2);
    if (change === "page edit") seed("peer", "Other key", "GH522", 1);
    else db.exec(change);
    expect(() =>
      recordKnowledgeDiscoveryTargets(
        db,
        { sourceId: "mail", sourceRevision: "new", nodeIds: ["case", "peer"], routes },
        4,
      ),
    ).toThrow(error);
    db.exec(`INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
    VALUES('batch','run','fp','immediate','running',1,1)`);
    const write = knowledgeWriterHandlers["knowledge.discoveryTargets"];
    const selection = {
      sourceId: "mail",
      sourceRevision: "new",
      nodeIds: ["case", "peer"],
      routes,
      runFence: { batchId: "batch", runId: "run" },
    };
    if (outcome === "reject") {
      expect(() => write(db, selection, 4)).toThrow(error);
    } else {
      // Worker calls must see a cloneable retry signal after rollback, even
      // when the first page still matched and was tentatively written.
      expect(write(db, selection, 4)).toBe("reroute");
      expect(() =>
        write(
          db,
          { ...selection, runFence: { ...selection.runFence, offeredFingerprint: "lost" } },
          4,
        ),
      ).toThrow(/no longer offered/);
    }
    expect(db.prepare("SELECT * FROM knowledge_discovery_targets").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toEqual([]);
  },
);
it("normalizes width variants, segments scripts and limits unique terms", () => {
  expect(cueTerms("ＧＨ７２３ GH723 確認")).toEqual(["gh723", "確認"]);
  expect(cueTerms(Array.from({ length: 512 }, (_, i) => "term" + i).join(" "))).toHaveLength(64);
});

function receive(title: string, content: string, at = "2026-03-15") {
  db.prepare("UPDATE documents SET title=?,content=?,source_created_at=? WHERE id='mail'").run(
    title,
    content,
    at,
  );
  return matchWorldChanges(db, input);
}

function assertClaim(id: string, title: string, text: string) {
  saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title,
      expectedRevision: 0,
      inputVersions: { "source:first": "old" },
      markdown: `<claim id="state" refs="source:first">${text}</claim>`,
    },
    1,
  );
}

it("keeps distinct ticket suffixes, leading zeroes and neighbouring tickets apart across separators", () => {
  seed("desired", "Frosted panels", "WQ-0812");
  seed("prefix", "Frosted panels", "WQ-081");
  seed("sibling", "Frosted panels", "WQ-0813");
  seed("suffix", "Frosted panels", "WQ-0812-A");
  seed("other", "Frosted panels", "WQ-812");
  index();
  for (const title of [
    "WQ0812",
    "ＷＱ０８１２",
    "Frosted panels WQ‑0812",
    "WQ/0812",
    "Re: WQ_0812",
  ])
    expect(
      receive(title, "Confirmed.").map((m) => m.nodeId),
      title,
    ).toEqual(["desired"]);
  expect(receive("Frosted panels WQ-0812-B", "Confirmed.")).toEqual([]);
  expect(receive("WQ-0812-A", "Approved.").map((m) => m.nodeId)).toEqual(["suffix"]);
});

it("uses the ticket in the subject over a quoted earlier case", () => {
  seed();
  seed("parallel", "Cobalt glasshouse", "GH724");
  index();
  expect(
    receive(
      "Re: Cobalt glasshouse GH724",
      "Confirmed today.\n> Prior request GH723 still pending.",
    ).map((m) => m.nodeId),
  ).toEqual(["parallel"]);
  expect(receive("Re: Cobalt glasshouse GH725", "> Previous confirmation GH723.")).toEqual([]);
});

it("carries the subject's reference to a claim which omits it", () => {
  assertClaim("one", "Blue clay PX-3091", "Blue clay appointment pending.");
  assertClaim("two", "Blue clay PX-3092", "Blue clay appointment pending.");
  index();
  expect(receive("PX3091", "Confirmed.").map((m) => m.nodeId)).toEqual(["one"]);
  expect(receive("Blue clay PX-3093", "Confirmed.")).toEqual([]);
});

it("keeps a precise reference visible beyond a long preface, within the evidence budget", () => {
  seed();
  index();
  const prefix = Array.from(
    { length: 90 },
    (_, i) => "word" + String.fromCodePoint(0x4e00 + i),
  ).join(" ");
  expect(receive("Receipt", prefix + " GH723 now confirmed.").map((m) => m.nodeId)).toEqual([
    "case",
  ]);
  expect(receive("Receipt", ".".repeat(4100) + " GH723 now confirmed.")).toEqual([]);
});

it("separates explicit replies from pronouns or status vocabulary in unrelated prose", () => {
  seed();
  index();
  for (const content of [
    "I keep a spare brush for the library.",
    "The sculpture is still in the lobby.",
    "Our members saw an example at the gallery last week.",
  ])
    expect(receive("Cobalt glasshouse", content), content).toEqual([]);
  for (const content of [
    "Confirmed.",
    "We have agreed to move the reservation.",
    "Revised invoice received. Our deposit is still missing.",
  ])
    expect(receive("Cobalt glasshouse", content), content).toMatchObject([
      { reason: "possible_reply" },
    ]);
});

it("does not pick a winner for a subject shared by several unanswered tickets", () => {
  seed();
  seed("alternate", "Cobalt glasshouse", "GH822");
  index();
  expect(receive("Cobalt glasshouse", "Confirmed.")).toEqual([]);
  expect(receive("Cobalt glasshouse", "We signed for GH822.").map((m) => m.nodeId)).toEqual([
    "alternate",
  ]);
});

it("keeps a different year separate and a late correction with the right identifier", () => {
  seed("current", "Cobalt glasshouse 2026", "GH723");
  seed("previous", "Cobalt glasshouse 2025", "GH801");
  index();
  expect(receive("Cobalt glasshouse 2024", "Confirmed.")).toEqual([]);
  expect(receive("Cobalt glasshouse 2026", "Confirmed.")).toMatchObject([
    { nodeId: "current", reason: "possible_reply" },
  ]);
  expect(receive("GH723", "The date was corrected.", "2026-06-02")).toMatchObject([
    { nodeId: "current", reason: "open_question" },
  ]);
});

it("keeps an out-of-period subject match advisory until identity is corroborated", () => {
  seed("recurring", "Cobalt glasshouse", "");
  index();
  expect(receive("Cobalt glasshouse", "Confirmed.", "2026-04-01")).toMatchObject([
    { reason: "possible_reply" },
  ]);
});

it.each([
  "Confirmée.",
  "Annulé.",
  "Aprobado.",
  "Bestätigt.",
  "Confermato.",
  "予約はキャンセルされました。",
  "已经确认。",
])("recognizes a state change on an asserted claim, including %s", (content) => {
  assertClaim(
    "existing",
    "Cobalt glasshouse",
    "Cobalt glasshouse reservation GH723 is for Tuesday.",
  );
  index();
  expect(receive("GH723", content)).toMatchObject([
    { nodeId: "existing", reason: "subject_update" },
  ]);
});

it("does not make a historical claim a new target after its support is removed", () => {
  seed();
  index();
  db.exec(
    "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES ('fixture:1');",
  );
  expect(matchWorldChanges(db, input)).toEqual([]);
  db.exec(
    "DELETE FROM removed_sources; INSERT OR REPLACE INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES ('first','old',1,1)",
  );
  expect(matchWorldChanges(db, input)).toEqual([]);
});

it("prioritizes a unique reference before the lexical candidate cap", () => {
  for (let i = 0; i < 26; i++)
    seed("common" + i, "Annual rehearsal weekend clay workshop", "WR" + (600 + i));
  seed("important", "Museum kiln", "AR718");
  while (index()) {
    /* consume bounded batches */
  }
  expect(
    receive("Annual rehearsal weekend clay workshop AR718", "Confirmed.").map((m) => m.nodeId),
  ).toEqual(["important"]);
});

it("recognizes labelled numeric references and does not conflate suffixes with longer numbers", () => {
  seed("numeric", "Stencil shipment", "#0012367");
  seed("similar", "Stencil shipment", "#0012368");
  seed("split", "Stencil shipment", "RK-847-03");
  seed("longer", "Stencil shipment", "RK84703");
  index();
  expect(receive("#0012368", "Received.").map((m) => m.nodeId)).toEqual(["similar"]);
  expect(receive("Stencil shipment #0012369", "Received.")).toEqual([]);
  expect(receive("RK847-03", "Confirmed.").map((m) => m.nodeId)).toEqual(["split"]);
  expect(receive("RK84703", "Confirmed.").map((m) => m.nodeId)).toEqual(["longer"]);
});

it("does not force a match on a reference buried in quoted history", () => {
  seed();
  index();
  expect(receive("Other business", "Our deadline is now Friday.\n> GH723 confirmed")).toEqual([]);
  expect(
    receive("Other business", "Here are some examples of past reservations: GH723, GH701."),
  ).toEqual([]);
});

it("accepts a correction explicitly bridging the year boundary", () => {
  seed("current", "Cobalt glasshouse 2026", "GH723");
  index();
  expect(
    receive("Cobalt glasshouse 2027 GH723", "Your 2026 booking was rescheduled."),
  ).toMatchObject([{ nodeId: "current", reason: "open_question" }]);
  expect(receive("Cobalt glasshouse 2027 GH723", "Another session.")).toEqual([]);
});

function workshopGraph() {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-knowledge-routing-"));
  const store = createFreshTestDatabase(join(dir, "graph.db"));
  onTestFinished(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const put =
    store.prepare(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
   VALUES (?1,'provider',?2,?1,?3,?4,?1,'{}','2025-10-02','2025-10-02','2025-10-02','2025-10-02')`);
  put.run({ 1: "origin", 2: "material:one", 3: "Workshop CAX376", 4: "Waiting for approval" });
  put.run({ 1: "response", 2: "material:two", 3: "Re: workshop", 4: "Yes." });
  put.run({ 1: "sibling", 2: "material:two", 3: "Workshop CAX379", 4: "Approved." });
  const link =
    store.prepare(`INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,resolved_at,created_at)
     VALUES (?,?,'origin','origin','origin','2025-10-02','2025-10-02')`);
  link.run("response", "replies-to");
  link.run("sibling", "part-of-thread");
  function check(id: string, excluded: string[] = []) {
    return matchWorldChanges(store, {
      id,
      excluded,
      revision: readKnowledgeSourceRevision(store, id)!,
      tasks: true,
    });
  }

  return { store, check };
}

it("seeks structural neighbors and reaches support behind a long run of context links", () => {
  const { store, check } = workshopGraph();
  const context = Array.from({ length: 96 }, (_, i) => "reference-" + i);
  saveKnowledgeNode(
    store,
    {
      id: "workshop",
      title: "Access keys",
      kind: "wiki",
      expectedRevision: 0,
      inputVersions: { "source:origin": readKnowledgeSourceRevision(store, "origin")! },
      markdown: [
        ...context.map((id) => `<claim id="${id}" refs="source:origin">Index entry.</claim>`),
        '<claim id="key" refs="source:origin">Pickup pending.</claim>',
      ].join("\n"),
      claims: context.map((id) => ({ id, relations: { "source:origin": "context" as const } })),
    },
    1,
  );
  // Thousands of other links in both directions, including one very
  // popular structural edge. The direct reply has its own window.
  store.exec(`
    WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<1024)
    INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
      SELECT 'response','url','url-'||i,'url-'||i,'sibling','2025-10-02' FROM ids
      UNION ALL SELECT 'sibling','part-of-thread','link-'||i,'link-'||i,'response','2025-10-02' FROM ids;
  `);
  const { statements, stop } = recordStatements(store);
  const routes = check("response");
  stop();
  expect(routes).toMatchObject([{ nodeId: "workshop", claimId: "key", reason: "linked_evidence" }]);
  expect(check("response", ["material:one"])).toEqual([]);
  const plans = [...statements]
    .filter(([sql]) => /FROM document_links|knowledge_source_support/u.test(sql))
    .flatMap(([sql, args]) => queryPlan(store, sql, args));
  for (const endpoint of ["source", "target"])
    expect(plans).toContainEqual(
      expect.stringContaining(
        `idx_document_links_${endpoint}_type (${endpoint}_doc_id=? AND link_type=?)`,
      ),
    );
  expect(plans).toContainEqual(expect.stringContaining("knowledge_source_support (target_id=?)"));
  expect(
    plans.some((line) =>
      /TEMP B-TREE|SCAN (?:document_links|d|knowledge_dependencies)\b/u.test(line),
    ),
  ).toBe(false);
  expect([...statements.keys()].some((sql) => sql.includes("near_dup_edges"))).toBe(false);
});

it.each(
  [
    // Control, owner cap, shortlist cap, dependency cap and all three.
    { facts: 0, peers: 0, pending: 0 },
    { facts: 0, peers: 4, pending: 4 },
    { facts: 0, peers: 16, pending: 0 },
    { facts: 24, peers: 0, pending: 0 },
    { facts: 70, peers: 16, pending: 4 },
  ].flatMap((row) => [true, false].map((first) => ({ ...row, first }))),
)(
  "finds a terse reply's question among $facts facts and $peers neighboring pages ($pending pending, question first $first)",
  ({ facts, peers, pending, first }) => {
    const { store, check } = workshopGraph();
    store.exec(`UPDATE documents SET content='Waiting for approval. Badge €50. Entries 1 to 69.' WHERE id='origin';
      UPDATE documents SET content='Bookings 0 to 15 recorded, first four pending.' WHERE id='sibling';
      INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,resolved_at,created_at)
      VALUES ('response','part-of-thread','sibling','sibling','sibling','2025-10-02','2025-10-02')`);
    const origin = { "source:origin": readKnowledgeSourceRevision(store, "origin")! };
    const sibling = { "source:sibling": readKnowledgeSourceRevision(store, "sibling")! };
    const base = { kind: "wiki", title: "Review", expectedRevision: 0 } as const;
    const target = () =>
      saveKnowledgeNode(
        store,
        {
          ...base,
          id: "request",
          inputVersions: origin,
          markdown: '<claim id="ask" refs="source:origin">Was CAX376 approved?</claim>',
          claims: [
            {
              id: "ask",
              modality: "question",
              epistemicStatus: "unsupported",
              relations: { "source:origin": "context" },
            },
          ],
        },
        1,
      );
    store.transaction(() => {
      if (first) target();
      if (facts)
        saveKnowledgeNode(
          store,
          {
            ...base,
            id: "list",
            inputVersions: origin,
            markdown: Array.from(
              { length: facts },
              (_, i) =>
                `<claim id="badge-${i}" refs="source:origin">${i ? "Badge list entry " + i : "Badge €50"}.</claim>`,
            ).join("\n"),
          },
          1,
        );
      for (let i = 0; i < peers; i++)
        saveKnowledgeNode(
          store,
          {
            ...base,
            id: "other-" + i,
            inputVersions: sibling,
            markdown: `<claim id="status" refs="source:sibling">Booking ${i} ${i < pending ? "pending" : "recorded"}.</claim>`,
          },
          1,
        );
      if (!first) target();
    })();
    const response = store.prepare("UPDATE documents SET title=?,content=? WHERE id='response'");
    const routes = check("response");
    expect(routes).toHaveLength(Math.min(4, pending + 1));
    expect(routes[0]).toMatchObject({
      nodeId: "request",
      claimId: "ask",
      reason: "linked_evidence",
    });
    expect(routes.slice(1).every((m) => m.nodeId.startsWith("other-"))).toBe(true);
    expect(check("response", ["material:one"]).some((m) => m.nodeId === "request")).toBe(false);
    response.run("Re: workshop CAX379", "Yes.");
    expect(check("response").some((m) => m.nodeId === "request")).toBe(false);
    // A specific correction to a supported field must still win.
    if (facts) {
      response.run("Re: workshop", "€47 rather than €50.");
      expect(check("response")[0]).toMatchObject({ nodeId: "list", claimId: "badge-0" });
    }
  },
);

it("routes a direct reply to a current question with only context, without treating that lead as proof", () => {
  const { store, check } = workshopGraph();
  const revision = readKnowledgeSourceRevision(store, "origin")!;
  const relations = { "source:origin": "context" } as const;
  saveKnowledgeNode(
    store,
    {
      id: "review",
      kind: "wiki",
      title: "Workshop approval",
      expectedRevision: 0,
      inputVersions: { "source:origin": revision },
      markdown: [
        '<claim id="ask" refs="source:origin">Was CAX376 approved?</claim>',
        '<claim id="note" refs="source:origin">Other details pending.</claim>',
      ].join("\n"),
      claims: [
        { id: "ask", modality: "question", epistemicStatus: "unsupported", relations },
        { id: "note", modality: "observation", epistemicStatus: "unsupported", relations },
      ],
    },
    1,
  );
  publishKnowledgeCues(store, prepareKnowledgeCues(store));
  // An installed page can predate the lookup. Rebuild its index from
  // existing links without asking the agent to publish the question again.
  store.exec(`DELETE FROM applied_migrations WHERE key='2026-12-31-knowledge-source-context';
    DROP INDEX knowledge_source_context`);
  runMigrations(store);
  const changes = () => store.prepare("SELECT total_changes()").pluck().get();
  const before = changes();
  const { statements, stop } = recordStatements(store);
  const match = check("response");
  stop();
  expect(match).toEqual([
    { nodeId: "review", claimId: "ask", kind: "wiki", revision: 1, reason: "linked_evidence" },
  ]);
  expect(changes()).toBe(before);
  const plan = [...statements]
    .filter(([sql]) => sql.includes("k.input_version_json=json_quote"))
    .flatMap(([sql, params]) => queryPlan(store, sql, params));
  expect(plan).toContainEqual(expect.stringContaining("knowledge_source_context (target_id=?)"));
  for (const table of ["c", "d", "knowledge_source_revisions"])
    expect(
      plan.some((line) => line.startsWith("SEARCH " + table + " ")),
      plan.join("\n"),
    ).toBe(true);
  expect(plan.some((line) => /TEMP B-TREE/.test(line))).toBe(false);
  expect(sourceHasDiscoveryObligation(store, "response")).toBe(false);
  recordKnowledgeDiscoveryTargets(
    store,
    {
      sourceId: "response",
      sourceRevision: readKnowledgeSourceRevision(store, "response")!,
      nodeIds: match.map((m) => m.nodeId),
      routes: match,
    },
    2,
  );
  expect(sourceHasDiscoveryObligation(store, "response")).toBe(true);
  expect(
    store
      .prepare(
        "SELECT target_id,relation FROM knowledge_dependencies WHERE node_id='review' AND claim_id='ask'",
      )
      .all(),
  ).toEqual([{ target_id: "origin", relation: "context" }]);
  expect(check("response", ["material:one"])).toEqual([]);
  expect(check("response", ["material:two"])).toEqual([]);
  store.exec("UPDATE documents SET title='Re: workshop CAX379' WHERE id='response'");
  expect(check("response")).toEqual([]);
  store.exec("UPDATE documents SET title='Re: workshop',content='Yes.' WHERE id='sibling'");
  expect(check("sibling")).toEqual([]);
  store.exec(`UPDATE document_links SET source_doc_id='origin',link_type='replies-to',
    raw_target='sibling',normalized_target='sibling',target_doc_id='sibling' WHERE source_doc_id='sibling'`);
  expect(check("sibling")).toEqual([]);
  store.exec("UPDATE documents SET title='Re: workshop' WHERE id='response'");
  expect(check("response")).toEqual(match);
  // Same body and identity, but the original version is no longer current.
  store.exec(
    "UPDATE knowledge_source_revisions SET generation=generation+1 WHERE document_id='origin'",
  );
  expect(readKnowledgeSourceRevision(store, "origin")).not.toBe(revision);
  expect(check("response")).toEqual([]);
});

it("uses the live reply graph for a terse response, but never to force a conflicting ticket", () => {
  const { store, check } = workshopGraph();
  // A real reply must find its target even when dozens of unrelated
  // questions precede it on the same page.
  const earlier = Array.from({ length: 70 }, (_, i) => "slot-" + i);
  saveKnowledgeNode(
    store,
    {
      id: "cax",
      kind: "wiki",
      title: "Workshop approval",
      expectedRevision: 0,
      inputVersions: { "source:origin": readKnowledgeSourceRevision(store, "origin")! },
      markdown: [
        ...earlier.map((id) => '<claim id="' + id + '" refs="">Who has the next shift?</claim>'),
        '<claim id="ask" refs="source:origin">Waiting for approval of CAX376.</claim>',
      ].join("\n"),
      claims: [
        ...earlier.map((id) => ({
          id,
          modality: "question" as const,
          epistemicStatus: "unsupported" as const,
        })),
        { id: "ask", modality: "question" },
      ],
    },
    1,
  );
  expect(check("response")).toMatchObject([
    { nodeId: "cax", claimId: "ask", reason: "linked_evidence" },
  ]);
  expect(check("response", ["material:one"])).toEqual([]);
  expect(check("sibling")).toEqual([]);

  // Many statements cite the very same document. Route a direct change
  // to the relevant field, rather than all the pending claims above it.
  saveKnowledgeNode(
    store,
    {
      id: "cax",
      kind: "wiki",
      title: "Workshop approval",
      expectedRevision: 1,
      inputVersions: { "source:origin": readKnowledgeSourceRevision(store, "origin")! },
      markdown: [
        ...earlier
          .slice(0, 7)
          .map(
            (id) => '<claim id="' + id + '" refs="source:origin">CAX376 materials pending.</claim>',
          ),
        '<claim id="time" refs="source:origin">CAX376 starts Tuesday at 10:00.</claim>',
        '<claim id="charge" refs="source:origin">CAX376 costs €50.</claim>',
        '<claim id="parallel" refs="source:origin">CAX379 starts Tuesday at 10:00.</claim>',
      ].join("\n"),
    },
    2,
  );
  const update = store.prepare("UPDATE documents SET title=?,content=? WHERE id=?");
  update.run("Re: workshop", "€47 rather than €50.", "response");
  expect(check("response")).toMatchObject([{ claimId: "charge", reason: "linked_evidence" }]);
  update.run("Re: workshop", "Thursday at 13:00 instead.", "response");
  expect(check("response")).toEqual([]);
  update.run("Re: workshop CAX376", "Thursday at 13:00 instead.", "response");
  expect(check("response")).toMatchObject([{ claimId: "time", reason: "linked_evidence" }]);
  update.run("Re: workshop CAX378", "Thursday at 13:00 instead.", "response");
  expect(check("response")).toEqual([]);
  update.run("Re: workshop", "€50.00", "response");
  expect(check("response")).toEqual([]);
});

it.each([
  ["independent source", "sibling", 1, 0],
  ["same source", "origin", 0, 0],
  ["same source beyond the reply sample", "origin", 0, 26],
] as const)("checks which source a repeated value echoes (%s)", (_, witness, count, additional) => {
  const { store, check } = workshopGraph();
  store.exec(
    "UPDATE documents SET title='Workshop CAX376', content='Delivery €47.' WHERE id='sibling'",
  );
  store.exec("UPDATE documents SET content='Course fee €50.' WHERE id='origin'");
  const refs = [...new Set(["origin", witness])];
  saveKnowledgeNode(
    store,
    {
      id: "fees",
      kind: "wiki",
      title: "Workshop CAX376",
      expectedRevision: 0,
      inputVersions: Object.fromEntries(
        refs.map((id) => ["source:" + id, readKnowledgeSourceRevision(store, id)!]),
      ),
      markdown: [
        '<claim id="fee" refs="source:origin">CAX376 course fee €50.</claim>',
        ...Array.from(
          { length: additional },
          (_, i) =>
            `<claim id="detail-${i}" refs="source:origin">CAX376 lesson material ${i}.</claim>`,
        ),
        '<claim id="delivery" refs="source:' + witness + '">CAX376 delivery €47.</claim>',
        '<claim id="ask" refs="source:origin">CAX376 materials pending.</claim>',
      ].join("\n"),
    },
    1,
  );
  publishKnowledgeCues(store, prepareKnowledgeCues(store));
  const update = store.prepare("UPDATE documents SET title=?,content=? WHERE id='response'");
  update.run("Re: Workshop CAX376", "€47 instead.");
  const target = { nodeId: "fees", claimId: "fee", reason: "linked_evidence" };
  expect(check("response")).toMatchObject(count ? [target] : []);
  update.run("Re: Workshop CAX376", "€50.00");
  expect(check("response")).toEqual([]);
  update.run("Re: Workshop CAX379", "€47 instead.");
  expect(check("response")).toEqual([]);
  store.exec("DELETE FROM document_links WHERE source_doc_id = 'response'");
  update.run("Re: Workshop CAX376", "€47 instead.");
  expect(check("response")).toEqual([]);
});

it("does not spend on a shared subject and a single common status word", () => {
  seed("open", "Cobalt glasshouse", "");
  index();
  expect(receive("Cobalt glasshouse", "The keys are still in the drawer.")).toEqual([]);
  expect(
    receive("Cobalt glasshouse", "We have confirmed the glasshouse reservation for cobalt."),
  ).toMatchObject([{ nodeId: "open", reason: "open_question" }]);
});

it("offers a terse reversal of a current statement for inspection without forcing a review", () => {
  assertClaim("existing", "Cobalt glasshouse", "The cobalt glasshouse is booked for Friday.");
  index();
  expect(receive("Cobalt glasshouse", "Cancelled.")).toMatchObject([
    { nodeId: "existing", reason: "possible_reply" },
  ]);
});

it("prefers the claim explicitly naming the ticket to a neighboring generic question", () => {
  saveKnowledgeNode(
    db,
    {
      id: "multiple",
      kind: "wiki",
      title: "Slate arches FF598",
      inputVersions: {},
      expectedRevision: 0,
      markdown:
        '<claim id="first" refs="">Are slate arches ready for the annual rehearsal?</claim>\n\n<claim id="right" refs="">Did FF598 close?</claim>',
      claims: [
        { id: "first", modality: "question", epistemicStatus: "unsupported" },
        { id: "right", modality: "question", epistemicStatus: "unsupported" },
      ],
    },
    1,
  );
  index();
  expect(receive("Slate arches FF598", "The annual rehearsal is ready.")).toMatchObject([
    { nodeId: "multiple", claimId: "right" },
  ]);
});

it("keeps an archive of example references from dominating an unrelated subject", () => {
  seed();
  index();
  expect(
    receive(
      "Garden exhibition catalogue",
      "You are invited to attend the annual show. Our examples include GH723 and GH724.",
    ),
  ).toEqual([]);
});

it("never spends the cue budget on observations and clears a withdrawn node's postings", () => {
  const observe = (revision: number) =>
    saveKnowledgeNode(
      db,
      {
        id: "note",
        kind: "observation",
        ownerId: "note",
        title: "Cobalt glasshouse",
        expectedRevision: revision,
        markdown: "Glasshouse visit",
        inputVersions: {},
      },
      1,
    );
  observe(0);
  observe(1);
  migrateKnowledgeCues(db);
  expect(index()).toBe(0);
  seed();
  expect(index()).toBe(1);
  expect(db.prepare("SELECT 1 FROM knowledge_cue_owners WHERE node_id='case'").get()).toBeTruthy();
  expect(db.prepare("SELECT 1 FROM knowledge_cues").get()).toBeTruthy();
  db.exec(
    `UPDATE knowledge_nodes SET meaning_hash='withdrawn',fields_json='{"withdrawn":true}' WHERE id='case'`,
  );
  expect(index()).toBe(1);
  expect(
    db.prepare("SELECT 1 FROM knowledge_cue_owners WHERE node_id='case'").get(),
  ).toBeUndefined();
  expect(db.prepare("SELECT 1 FROM knowledge_cues").get()).toBeUndefined();
});

it("disambiguates a precise ticket after checking live permissions and independent evidence", () => {
  seed();
  seed("second", "Weather station");
  db.prepare(
    "INSERT INTO documents VALUES ('other','exhibit:2','old','Question','Followup','2026-03-01')",
  ).run();
  db.prepare(
    "UPDATE knowledge_dependencies SET target_id='other' WHERE node_id='second' AND target_kind='source'",
  ).run();
  index();
  // Two different applications have issued the same number.
  expect(receive("GH-723", "Approved.")).toEqual([]);
  // The hidden source must not silently suppress the other ticket.
  expect(matchWorldChanges(db, { ...input, excluded: ["exhibit"] }).map((m) => m.nodeId)).toEqual([
    "case",
  ]);
  db.prepare("UPDATE knowledge_nodes SET kind='loop' WHERE id='second'").run();
  expect(matchWorldChanges(db, { ...input, tasks: false }).map((m) => m.nodeId)).toEqual(["case"]);
  db.prepare("UPDATE knowledge_nodes SET fields_json=? WHERE id='second'").run(
    JSON.stringify({ withdrawn: true }),
  );
  expect(matchWorldChanges(db, input).map((m) => m.nodeId)).toEqual(["case"]);
});

it("matches all active representations of the same evidence when the ticket is the only text", () => {
  seed();
  seed("mirror", "Venue diary");
  index();
  expect(
    receive("GH-723", "Approved.")
      .map((m) => m.nodeId)
      .sort(),
  ).toEqual(["case", "mirror"]);
});

it("indexes a newly included reference when only the boundary of a claim moves", () => {
  const publish = (expanded: boolean) =>
    saveKnowledgeNode(
      db,
      {
        id: "card",
        title: "Desk",
        kind: "wiki",
        expectedRevision: Number(expanded),
        inputVersions: { "source:first": "old" },
        markdown: expanded
          ? '<claim id="fact" refs="source:first">Processing pending. Ticket MK-640.</claim>'
          : '<claim id="fact" refs="source:first">Processing pending.</claim> Ticket MK-640.',
      },
      expanded ? 2 : 1,
    );
  publish(false);
  index();
  expect(receive("MK-640", "Approved.")).toEqual([]);
  publish(true);
  expect(index()).toBe(1);
  expect(receive("MK-640", "Approved.").map((m) => m.nodeId)).toEqual(["card"]);
});

it("keeps each equally specific claim once under one target, with a strict cap on fan-out", () => {
  for (let k = 0; k < 6; k++) {
    saveKnowledgeNode(
      db,
      {
        id: "page-" + k,
        kind: "wiki",
        title: "Cobalt glasshouse",
        inputVersions: { "source:first": "old" },
        expectedRevision: 0,
        markdown: Array.from(
          { length: 7 },
          (_, i) =>
            '<claim id="ask' +
            i +
            '" refs="source:first">Panel ' +
            i +
            " for GH723 is pending.</claim>",
        ).join("\n"),
      },
      1,
    );
  }
  index();
  const routes = matchWorldChanges(db, input);
  expect(routes.length).toBe(16);
  const nodeIds = [...new Set(routes.map((r) => r.nodeId))];
  expect(nodeIds).toHaveLength(4);
  const save = () =>
    recordKnowledgeDiscoveryTargets(
      db,
      { sourceId: input.id, sourceRevision: input.revision, nodeIds, routes },
      4,
    );
  save();
  save();
  expect(db.prepare("SELECT * FROM knowledge_discovery_targets").all()).toHaveLength(4);
  expect(
    db.prepare("SELECT count(*) n FROM knowledge_routing_hints GROUP BY node_id").all(),
  ).toEqual(nodeIds.map(() => ({ n: 4 })));
});

it("records a full routing batch without loading page bodies or walking their citations", () => {
  const doc = db.prepare(
    "INSERT INTO documents VALUES(?,'fixture:1','old','Waiting','Inspection','2026-03-02')",
  );
  const refs = Array.from({ length: 64 }, (_, i) => "report-" + i);
  for (const id of refs) doc.run(id);
  const nodeIds = ["panels", "cables", "frames", "tiles"];
  for (const id of nodeIds)
    saveKnowledgeNode(
      db,
      {
        id,
        kind: "wiki",
        title: "Cobalt glasshouse",
        expectedRevision: 0,
        inputVersions: Object.fromEntries(refs.map((ref) => ["source:" + ref, "old"])),
        markdown: refs
          .map(
            (ref, i) =>
              `<claim id="c${i}" refs="source:${ref}">Check ${i} for GH723 is pending.</claim>`,
          )
          .join("\n"),
      },
      1,
    );
  index();
  const routes = matchWorldChanges(db, input);
  expect(routes).toHaveLength(16);
  const reads = { pages: 0, citations: 0 };
  db.function("read_page", (text: string) => {
    reads.pages++;
    return text;
  });
  db.function("read_citation", (hash: string) => {
    reads.citations++;
    return hash;
  });
  db.exec(`CREATE TEMP VIEW documents AS
      SELECT id,source_id,CASE WHEN id='mail' THEN content_hash ELSE read_citation(content_hash) END content_hash,
        content,title,source_created_at FROM main.documents;
    CREATE TEMP VIEW knowledge_nodes AS
      SELECT id,kind,owner_id,title,read_page(markdown) markdown,plain_text,revision,meaning_revision,
        meaning_hash,validity,metadata_json,fields_json,created_at,updated_at FROM main.knowledge_nodes;`);
  // A read for effective validity still has to check every citation.
  expect(getKnowledgeNode(db, "panels")?.validity).toBe("current");
  expect(reads).toEqual({ pages: 1, citations: 64 });
  reads.pages = 0;
  reads.citations = 0;
  recordKnowledgeDiscoveryTargets(
    db,
    { sourceId: "mail", sourceRevision: "new", nodeIds, routes },
    4,
  );
  expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toHaveLength(16);
  expect(reads).toEqual({ pages: 0, citations: 0 });
});

it("upgrades a pending single claim without resetting a later decision on a second startup", () => {
  seed();
  index();
  db.exec(`DROP TABLE knowledge_routing_hints;
    CREATE TABLE knowledge_routing_hints(source_id TEXT,source_revision TEXT,node_id TEXT,node_revision INTEGER,claim_id TEXT,reason TEXT,PRIMARY KEY(source_id,source_revision,node_id)) WITHOUT ROWID;
    INSERT INTO knowledge_discovery_targets VALUES('mail','new','case',1);
    INSERT INTO knowledge_routing_hints VALUES('mail','new','case',1,'ask','open_question')`);
  migrateKnowledgeAnswerRoutes(db);
  migrateRoutingPairs(db);
  db.exec(
    "UPDATE knowledge_routing_hints SET disposition='defer', basis='insufficient_evidence',result_revision=2",
  );
  migrateRoutingPairs(db);
  db.exec("DROP INDEX knowledge_answer_routes");
  migrateKnowledgeAnswerRoutes(db);
  migrateKnowledgeAnswerRoutes(db);
  expect(
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='knowledge_answer_routes'")
      .get(),
  ).toBeDefined();
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "mail",
      sourceRevision: "new",
      nodeIds: ["case"],
      routes: matchWorldChanges(db, input),
    },
    2,
  );
  expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toMatchObject([
    {
      source_id: "mail",
      claim_id: "ask",
      disposition: "defer",
      basis: "insufficient_evidence",
      result_revision: 2,
    },
  ]);
  expect(db.pragma("foreign_key_check(knowledge_routing_hints)")).toEqual([]);
});

it.each([
  ["Tuesday at 10:00", "Thursday at 13:00 instead."],
  ["Briefing à 08 h 15", "09 h 00."],
  ["Start:08:15", "09:00."],
  ["Budget is 1 500 euros", "€500."],
  ["Budget is €1 500", "€580."],
  ["Budget is €1 500", "1 700 euros."],
  ["Beginn um 08:15 Uhr", "09:00 Uhr."],
  ["Orario 08:15", "Ore 09:00."],
  ["Começa às 08h15", "Às 09h00."],
  ["Budget is 15 euros", "12 €."],
  ["Tuesday at 10:00", "Mardi à 13h00 à la place."],
  ["Tuesday at 10:00", "Jueves a las 10:00."],
  ["Tuesday at 10:00", "Donnerstag um 10:00."],
  ["Tuesday at 10:00", "Giovedì alle 10:00."],
  ["Tuesday", "木曜日"],
  ["Tuesday", "星期四"],
  ["2026-08-12", "2026-08-14 instead of 2026-08-12."],
  ["€50", "€47 rather than €50."],
  ["50,00 EUR", "47,50 € au lieu de 50 €."],
  ["£50", "£47 statt £50."],
  ["USD 50", "47 USD en vez de 50 USD."],
  ["$50", "$47 rather than $50."],
  ["6 crates", "8 crates instead of 6 crates."],
  ["6 crates", "8 crates."],
  ["6 kg", "8 kg anziché 6 kg."],
  ["12%", "10% instead."],
  ["€50", "-€50."],
  ["-€50", "€50."],
  ["€50", "−50,00 EUR."],
  ["10%", "-10%."],
  ["10%", "− 10%."],
  ["€50", "€−50."],
  ["€50", "- €50."],
  ["− 10%", "10%."],
  ["−10%", "+10%."],
  ["€50", "-€50 rather than €50."],
  ["Delivery available only if staffed", "Delivery unavailable only if staffed."],
  ["Delivery unavailable only if staffed", "Delivery available only if staffed."],
  ["Delivery included only if staffed", "Delivery not included only if staffed."],
  ["Delivery not included only if staffed", "Delivery included only if staffed."],
  ["Delivery is €8 only if staffed", "Delivery is not €8 only if staffed."],
  ["Delivery is not €8 only if staffed", "Delivery is €8 only if staffed."],
  ["Delivery €8 available only if staffed", "Delivery €8 unavailable only if staffed."],
  ["Delivery costs €8 only if staffed", "Delivery costs −€8 only if staffed."],
  ["Counter closed only if staffed", "Counter open only if staffed."],
  ["Delivery included", "Delivery only if the gate is staffed."],
  ["Delivery only if staffed", "Delivery unless it rains."],
  ["Delivery only if the order totals €500", "Delivery only if the order totals €50."],
  ["Delivery only if the order totals €50.75", "Delivery only if the order totals €50."],
  ["Delivery only if staffed except for weekends", "Delivery only if staffed."],
  [
    "Delivery costs €8 only if the order totals €500",
    "Delivery costs €5 only if the order totals €500.",
  ],
  ["Delivery includes 6 crates only if staffed", "Delivery includes 8 crates only if staffed."],
  ["6 crates only if staffed", "8 crates only if staffed."],
  ["6 crates only if staffed and open", "6 crates only if staffed."],
  ["Delivery at 12:00 only if staffed", "Delivery at 13:00 only if staffed."],
  ["Entry only for membership holders", "Entry only for members."],
  ["Entry only for staff except for guests", "Entry except for guests."],
  [
    "Livraison uniquement si le quai est libre et ouvert",
    "Livraison uniquement si le quai est libre.",
  ],
  ["Livraison incluse", "Livraison uniquement si le quai est libre."],
  ["Entry for visitors", "Entry only for members."],
])(
  "routes an explicit field change from %s to %s without requiring a status word",
  (current, body) => {
    assertClaim("item", "Paper mill", "PM728: " + current + ".");
    index();
    expect(receive("PM728", body)).toMatchObject([
      { nodeId: "item", claimId: "state", reason: "subject_update" },
    ]);
  },
);

it.each([
  ["€50", "€50.00"],
  ["-€50", "−50,00 EUR."],
  ["-10%", "−10%."],
  ["€50", "+€50."],
  ["€50", "€47 rather than -€50."],
  ["€50", "€40-€60."],
  ["€50", "€40–60."],
  ["€40–60", "€50."],
  ["10%", "8–12%."],
  ["10-20%", "30%."],
  ["10 -20%", "30%."],
  ["10 - 20%", "30%."],
  ["€50", "--€47."],
  ["−€50", "€-50."],
  ["−€50", "- €50."],
  ["Delivery costs €7–9 only if staffed", "Delivery costs €8 only if staffed."],
  ["Local parking costs €8 only if staffed", "Local delivery costs €5 only if staffed."],
  ["Local parking included only if staffed", "Local delivery included only if staffed."],
  ["Available parking only if staffed", "Available delivery only if staffed."],
  ["Delivery €8 available only if staffed", "Parking €8 unavailable only if staffed."],
  ["Parking unavailable only if staffed", "Delivery unavailable only if staffed."],
  ["Delivery not included only if staffed", "Delivery not included only if staffed."],
  ["Delivery costs −€8 only if staffed", "Delivery costs -€8 only if staffed."],
  ["Delivery costs €8 only if staffed", "Delivery costs €7–9 only if staffed."],
  ["2026-08-12", "2026-02-31"],
  ["2026-08-12", "2026-02-29"],
  ["2026-08-12", "2026-18-18"],
  ["Parking available", "Delivery available only if the gate is open."],
  ["€50", "€47 rather than £50."],
  ["€50", "€47 instead?"],
  ["€50", "€47.00 and €46.50."],
  ["€50", "50,00 EUR instead."],
  ["€50", "€47 rather than €49."],
  ["€50", "£47."],
  ["50 USD", "$47 rather than $50."],
  ["€50", "€47 or €48?"],
  ["€50", "€47, €48."],
  ["€50", "The courier earned €47 yesterday."],
  ["€50", "For your files.\n> €47 rather than €50."],
  ["€50", "“€47 rather than €50.”"],
  ["€50", "On Wednesday the supplier wrote:\n€47 rather than €50."],
  ["€50", "PM729: €47 rather than €50."],
  ["€50", "47"],
  ["€50", "47 seats"],
  ["Tuesday at 10:00", "Mardi à 10h00"],
  ["Briefing à 08 h 15", "08:15."],
  ["Beginn um 08:15 Uhr", "8:15 Uhr."],
  ["Tour 08:15", "9:00 pm."],
  ["Tour 08:15", "12:30:45."],
  ["Tour 08:15", "3 h 30 min."],
  ["Duration 3 h 30 min", "09:00."],
  ["Duration 3h30 minutes", "09:00."],
  ["Start 09:00", "3 h 30 min instead of 09:00."],
  ["Duration 12:30:45", "09:00."],
  ["Budget is 1 500 euros", "€1500."],
  ["Budget is €1 500", "€1500."],
  ["Budget is €1500", "1 500 euros."],
  ["Budget is 1 250 000 euros", "€1250000."],
  ["Tour 08:15", "9 h 72."],
  ["Budget is €15", "15 euros."],
  ["Budget is £15", "16 euros."],
  ["Budget is €15", "10–16 euros."],
  ["Tuesday at 10:00", "Our lunch is Thursday at 13:00."],
  ["Tuesday at 10:00", "Thursday or Friday."],
  ["6 crates", "8 tickets instead."],
  ["6 crates", "8"],
  ["Entry for visitors", "Parking only for staff."],
  ["Entry only for members", "Entry only for members."],
  ["Entry only for members", "Entry ONLY   FOR members !"],
  ["Entry for members", "Entry only for."],
  ["Entry only for members", "Entry only for visitors?"],
  ["Entry only for members", "Entry only for visitors or members."],
  ["Delivery only if the order totals €500", "Delivery only if the order totals €500!"],
  ["Delivery only if staffed", "Parking only if staffed except for weekends."],
  ["Delivery costs €50 only if staffed", "Delivery costs €50.00 only if staffed."],
  ["Delivery costs €50 only if staffed", "Delivery costs £60 only if staffed."],
  ["Delivery costs €50 only if staffed", "Delivery costs €60 and €80 only if staffed."],
  ["Delivery includes 6 crates only if staffed", "Delivery includes 8 tickets only if staffed."],
  ["6 crates only if staffed and open", "6 tickets only if staffed."],
  ["Parking costs €8 only if staffed", "Delivery costs €5 only if staffed."],
  ["Parking costs €8 only if staffed except for weekends", "Delivery costs €5 only if staffed."],
  ["Delivery only if staffed except for weekends", "PM729: Delivery only if staffed."],
  ["Delivery costs €60 and €80 only if staffed", "Delivery costs €50 only if staffed."],
])("does not infer a change from %s on receiving %s", (current, body) => {
  assertClaim("item", "Paper mill", "PM728: " + current + ".");
  index();
  expect(receive("PM728", body)).toEqual([]);
});

it("suppresses open questions only for a genuine repeat under the same condition", () => {
  saveKnowledgeNode(
    db,
    {
      id: "item",
      title: "Paper mill",
      kind: "wiki",
      expectedRevision: 0,
      inputVersions: { "source:first": "old" },
      markdown: [
        '<claim id="terms" refs="source:first">PM-728: Delivery included only if staffed.</claim>',
        '<claim id="ask" refs="source:first">PM-728 packaging pending.</claim>',
      ].join("\n"),
    },
    1,
  );
  index();
  expect(receive("PM728", "Delivery included only if staffed!")).toEqual([]);
  expect(receive("PM728", "Delivery not included only if staffed.")).toMatchObject([
    { nodeId: "item", claimId: "terms" },
  ]);
});

it("does not mistake authored arrivals for independent changes, preserving ordinary conversations", () => {
  assertClaim("item", "Paper mill", "PM728: €50.");
  index();
  db.exec("ALTER TABLE documents ADD COLUMN metadata TEXT");
  const set = db.prepare("UPDATE documents SET source_id=?,metadata=? WHERE id='mail'");
  const receiveAs = (id: string, documentType: string) => {
    set.run(id, JSON.stringify({ documentType }));
    return receive("PM728", "€47 rather than €50.");
  };
  for (const source of COGNITION_AUTHORED_SOURCES) {
    expect(receiveAs(source.sourceId, "conversation")).toEqual([]);
    for (const kind of source.exclusiveDocumentTypes) expect(receiveAs("normal", kind)).toEqual([]);
  }
  expect(receiveAs("normal", "conversation")).toHaveLength(1);
});

it("requires unique identity even when a value distinguishes one of two owners", () => {
  assertClaim("item", "Paper mill", "PM728: €50.");
  assertClaim("other", "Blue kiln", "PM728: €70.");
  db.exec(
    "INSERT INTO documents VALUES ('copy','exhibit:2','old','Separate charge','Charge','2026-03-01'); UPDATE knowledge_dependencies SET target_id='copy' WHERE node_id='other'",
  );
  index();
  expect(receive("PM728", "€47 rather than €50.")).toEqual([]);
  expect(receive("PM728", "€47.")).toEqual([]);
  expect(receive("Paper mill", "€47 rather than €50.")).toEqual([]);
  expect(receive("PM728 PM725", "€47 rather than €50.")).toEqual([]);
  expect(matchWorldChanges(db, { ...input, excluded: ["exhibit"] })).toEqual([]);
  receive("Re: costs", "PM728: €47 rather than €50.");
  expect(matchWorldChanges(db, { ...input, excluded: ["exhibit"] })).toMatchObject([
    { nodeId: "item" },
  ]);
});

it("keeps the exact field ahead of generic pending claims after the event window", () => {
  saveKnowledgeNode(
    db,
    {
      id: "workshop",
      title: "Print workshop PM728",
      kind: "wiki",
      expectedRevision: 0,
      inputVersions: { "source:first": "old" },
      markdown: [
        ...Array.from(
          { length: 8 },
          (_, i) =>
            '<claim id="ask' + i + '" refs="source:first">PM728 permission pending.</claim>',
        ),
        '<claim id="fee" refs="source:first">PM728 course fee €50.</claim>',
        '<claim id="delivery" refs="source:first">PM728 delivery charge €20.</claim>',
      ].join("\n"),
      claims: [{ id: "fee", validUntil: Date.parse("2026-03-01") }],
    },
    1,
  );
  index();
  expect(receive("PM728", "€47 rather than €50.", "2026-06-10")).toMatchObject([
    { claimId: "fee", reason: "subject_update" },
  ]);
});

it.each([
  ["The loading platform allows 3.8 m of clearance", "4.1 m"],
  ["Capacity is 23 L after adjustment", "24 L."],
  ["The jug takes 12 litres when full", "14 L"],
  ["Storage 10 gigabytes", "12 GB."],
  ["Longueur 42 mètres", "41,50 m"],
  ["La charge est de 12 kilogrammes", "13 kg"],
  ["La distanza è di 20 chilometri", "21 km"],
  ["Altezza 2 m", "2,80 metri"],
  ["Der kleine Becher fasst 50 Milliliter", "120 ml."],
  ["Parcours de 6 km dans le parc", "7 km."],
  ["Pack of 6 crates prepared for collection", "7 crates."],
  ["Pack of 6 crates", "8 Crates."],
  ["On 2026-06-21, 6 crates", "8 crates."],
  ["Delivery of 6 crates costs €15", "8 crates."],
  ["Storage 8 gigabytes", "9 GB, instead."],
  ["Air − 4 °C", "4°C."],
  ["Air 4 °C", "− 4°C."],
  ["The tray measures 2 metres", "3 m"],
  ["Rate €28 filed 4/6", "€30."],
  ["La quota è 15 euro per il seminario", "14 €."],
  ["Rate €15 per shift", "14 €."],
  ["Rate 12 euros par semaine", "15 euros."],
  ["Volume 1,5 L", "1,70 L."],
  ["Weight 0.4 kg", "0,53 kg"],
  ["Volume 12 L", "14 L."],
  ["Width 92 cm", "92.5 cm"],
  ["Total area 60 m²", "61 m²."],
  ["Flow 3.5 m³/h", "5 m³/h."],
  ["Limit 25 km/h", "21 km/h"],
  ["Water 12 °C", "13 °C"],
  ["Air −4 °C", "-5°C."],
  ["Rate €15/h", "€16/h."],
  ["Rate € 15/h", "€ 16/h."],
  ["Price €15, delivery $2/km", "€20"],
  ["Hourly rate 9,50 €/h", "10 €/h"],
  ["Pressure 0,45 bar", "0.62 bar"],
  ["Intake 4.5 kWh", "6 kWh"],
  ["Output 1 kW", "1.5 kW instead."],
  ["Price 2 €/m²", "3.50 €/m²."],
  ["Flow 3 m³/h", "2,8 m³/h instead of 3 m³/h"],
])("reopens a uniquely identified measure changing from %s to %s", (prior, body) => {
  assertClaim("item", "Glider specifications", "RL-9284: " + prior + ".");
  index();
  expect(receive("RL-9284", body)).toMatchObject([
    { nodeId: "item", claimId: "state", reason: "subject_update" },
  ]);
});

it.each([
  ["Water 12.00°C", "12°C"],
  ["Air − 4 °C", "-4°C."],
  ["Data 6 MB", "9 mb, instead."],
  ["Flow 6 km/h", "7 km, not 6 km."],
  ["Rate €15 / h", "€20"],
  ["Rate €−15/h", "€20"],
  ["Rate €15 / 100 km", "€20"],
  ["Price €19", "€20 instead of €19/h"],
  ["Price €19", "€20/h instead of €19"],
  ["Price €16", "€30/100 units"],
  ["Rate €15 / h", "€20 instead of €15."],
  ["Price 20 € per rider", "30 € per vehicle."],
  ["Volume 5.5 L per tray", "6 L."],
  ["Pack of 3 crates per van", "4 crates."],
  ["Flow 8 kg / day", "9 kg, instead."],
  ["Length 15-20 m", "25 m."],
  ["Intake 4,50 kWh", "4.5 kWh."],
  ["Rate 2 €/m²", "2,00 €/m²."],
  ["Weight 0.4 kg", "400 g."],
  ["Charge 3.5 mAh", "4 MAh."],
  ["Energy 6 kWh", "9 KWH"],
  ["Volume 1.5 L", "2 l."],
  ["Delivery 12 kg per van", "18 kg"],
  ["Floor 6 m² plus 4 m²", "8 m²."],
  ["Battery 300 mAh", "2 Ah."],
  ["Data 1 GB", "10 Gb."],
  ["Memory 32 gigabits", "16 GB."],
  ["Wait 12 minutes", "8 m."],
  ["Volume 10 mL", "3 L."],
  ["Rate €15/shift", "14 €."],
  ["Rate 12 euros/semaine", "15 euros."],
  ["Rate €15 per shift", "Total 14 €."],
  ["Rate 12 euros par semaine", "15 euros au total."],
  ["Area 15 m²", "16 m"],
  ["Temperature 10 °C", "20 °F"],
  ["Total 4 kWh", "6 kW"],
  ["Rate €32/h", "€40."],
  ["Rate €32", "€40/h."],
  ["Rate 5 km/h", "6 km."],
  ["Rate 25 km/h", "26 mph."],
  ["Rate 3 m³/h", "2.5 m³/h instead of 3 m³/d"],
  ["Rate 4 m³/h", "2.5 m³/h instead of 3 m³/h"],
  ["Cost 12–18 kg", "10 kg"],
  ["Cost 12 - 18 kg", "10 kg"],
  ["Weight 12 kg", "10 - 15 kg"],
  ["Limit 10 m²", "12 m²?"],
  ["Intake 4.5 kWh", "Earlier 5.5 kWh."],
  ["Capacity 14 L", "Revision RL-3294 16 L"],
  ["Weight 2 kg", "1,525 kg"],
  ["Weight 1,525 kg", "2 kg"],
  ["Weight 1 500 kg", "50 kg"],
  ["Width 30 cm", "2\n40 cm"],
  ["Weight 3 kg or 8 kg", "4 kg."],
  ["Distance 7 km", "9 km/h"],
  ["Flow 6 m³/h", "Quote: “3 m³/h”."],
])("does not treat a second measurement %s and %s as a changed field", (prior, body) => {
  assertClaim("item", "Glider specifications", "RL-9284: " + prior + ".");
  index();
  expect(receive("RL-9284", body)).toEqual([]);
});
