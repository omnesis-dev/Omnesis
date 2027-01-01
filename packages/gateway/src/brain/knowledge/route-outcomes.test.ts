// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLabTable, setLabFlag } from "../../lab/store.js";
import { invalidateDiscardedRoutes } from "../../restore/knowledge-routes.js";
import { answerRouteGuard } from "./answer-routes.js";
import { continueRouteOutcomes } from "./route-outcomes.js";
import { clearRouteReview, pendingRouteReview, readRoutePage } from "./route-pages.js";
import {
  createKnowledgeTables,
  getKnowledgeClaims,
  purgeKnowledgeNode,
  saveKnowledgeNode,
} from "./storage.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
import { exemptUnreadableClaims } from "./unreadable-support.js";
import { setKnowledgeFrontierOutcome } from "./work.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { createKnowledgeWorkTables } from "./work-schema.js";

let db: Database.Database;
beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = new Database(":memory:");
  createLabTable(db);
  setLabFlag(db, "brain", true);
  db.pragma("foreign_keys=ON");
  db.exec(`
    CREATE TABLE documents(id TEXT PRIMARY KEY, source_id TEXT, content_hash TEXT, content TEXT);
    INSERT INTO documents VALUES('plan','fixture:plan','first','All departures scheduled.');
  `);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

/** Each delivery fits the four-claim limit. A replay against an edited page
 * or more than one source can nevertheless reach far more than four pairs. */
function fixture(sources: number, claims: number, ordinary = 0) {
  const ids = Array.from({ length: claims }, (_, i) => "trip" + i);
  const page = {
    id: "trips",
    kind: "wiki" as const,
    title: "Shuttle timetable",
    markdown: ids
      .map((id) => `<claim id="${id}" refs="source:plan">${id} is scheduled.</claim>`)
      .join("\n"),
    inputVersions: { "source:plan": "first" },
  };
  saveKnowledgeNode(db, { ...page, expectedRevision: 0 }, 1);
  const versions: Record<string, string | number> = { ...page.inputVersions, "node:trips": 1 };
  const document = db.prepare(
    "INSERT INTO documents VALUES(?,'fixture:ordinary','v1','Access directions.')",
  );
  for (let n = 0; n < ordinary; n++) {
    const sourceId = "original" + n;
    versions["source:" + sourceId] = "v1";
    document.run(sourceId);
  }
  for (let n = 0; n < sources; n++) {
    const sourceId = "change" + n;
    versions["source:" + sourceId] = "reply";
    db.prepare(
      "INSERT INTO documents VALUES(?,'fixture:changes','reply','Review these departures.')",
    ).run(sourceId);
    for (let i = 0; i < claims; i += 4)
      recordKnowledgeDiscoveryTargets(
        db,
        {
          sourceId,
          sourceRevision: "reply",
          nodeIds: ["trips"],
          routes: ids.slice(i, i + 4).map((claimId) => ({
            nodeId: "trips",
            claimId,
            kind: "wiki",
            revision: 1,
            reason: "subject_update",
          })),
        },
        2,
      );
  }
  db.exec(`
    INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
      VALUES ('batch','run','batch-fp','soon','running',1,1);
    CREATE TEMP TABLE writes(id INTEGER PRIMARY KEY);
    CREATE TEMP TRIGGER count_route_writes AFTER UPDATE ON knowledge_routing_hints
      BEGIN INSERT INTO writes(id) VALUES(NULL); END;
  `);
  db.prepare(
    `INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
    VALUES('batch','trips','fp',?,0,'offered')`,
  ).run(JSON.stringify(versions));
  db.exec(`INSERT INTO knowledge_claim_outcomes(batch_id,node_id,input_fingerprint,claim_id,input_claim_revision,status)
    SELECT 'batch',node_id,'fp',id,meaning_revision,'pending' FROM knowledge_claims`);
  return {
    ...page,
    expectedRevision: 1,
    maintenance: { batchId: "batch", runId: "run", inputFingerprint: "fp", reviewedClaimIds: ids },
  };
}

function drain(excluded: string[] = []) {
  for (let i = 0; i < 50; i++) {
    const page = readRoutePage(db);
    if (!page) return;
    expect(page.keys.length).toBeLessThanOrEqual(32);
    expect(continueRouteOutcomes(db, page, excluded)).toBe(true);
  }
  throw Error("The route cursor stopped advancing");
}

it.each([0, 1])("skips 4096 ordinary sources for %i remaining routes", (remaining) => {
  const input = fixture(1, 1, 4096);
  if (!remaining) db.exec("DELETE FROM knowledge_routing_hints");
  const { statements, stop } = recordStatements(db);
  saveKnowledgeNode(db, input, 3);
  stop();
  expect(pendingRouteReview(db)).toBeUndefined();
  expect(db.prepare("SELECT COUNT(*) FROM writes").pluck().get()).toBe(remaining);
  const plans = [...statements]
    .filter(([sql]) => sql.includes("FROM knowledge_discovery_targets"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(
    expect.stringMatching(/SEARCH .*knowledge_discovery_target_nodes .*node_id=/),
  );
  expect(plans).not.toContainEqual(
    expect.stringMatching(/TEMP B-TREE|SCAN knowledge_discovery_targets/),
  );
});

it.each([
  { sources: 1, claims: 96 },
  { sources: 96, claims: 4 },
])("bounds a save with $sources sources and $claims claims", ({ sources, claims }) => {
  const input = fixture(sources, claims);
  expect(db.prepare("SELECT COUNT(*) FROM knowledge_routing_hints").pluck().get()).toBe(
    sources * claims,
  );
  const { statements, stop } = recordStatements(db);
  saveKnowledgeNode(db, input, 3);
  const writes = () => Number(db.prepare("SELECT COUNT(*) FROM writes").pluck().get());
  expect(writes()).toBeLessThanOrEqual(32);
  expect(pendingRouteReview(db)).toBeDefined();
  for (let i = 0; i < 20; i++) {
    const page = readRoutePage(db);
    if (!page) break;
    const before = writes();
    expect(continueRouteOutcomes(db, page, [])).toBe(true);
    expect(writes() - before).toBeLessThanOrEqual(32);
    const after = writes();
    continueRouteOutcomes(db, page, []);
    expect(writes()).toBe(after);
  }
  stop();
  expect(pendingRouteReview(db)).toBeUndefined();
  expect(writes()).toBe(sources * claims);
  expect(
    db
      .prepare(
        "SELECT COUNT(*) FROM knowledge_routing_hints WHERE disposition='defer' AND basis='unexplained_review' AND result_revision=2",
      )
      .pluck()
      .get(),
  ).toBe(sources * claims);
  const plans = [...statements]
    .filter(([sql]) => sql.includes("FROM knowledge_routing_hints"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(
    expect.stringMatching(
      /SEARCH .*PRIMARY KEY .*source_id=.*source_revision=.*node_id=.*claim_id>/,
    ),
  );
  expect(plans).toContainEqual(
    expect.stringMatching(
      /SEARCH h USING PRIMARY KEY .*source_id=.*source_revision=.*node_id=.*claim_id=/,
    ),
  );
  expect(plans).not.toContainEqual(
    expect.stringMatching(/TEMP B-TREE|SCAN h\b|SCAN knowledge_routing_hints/),
  );
  expect(
    ledgerScans(
      db,
      new Map(
        [...statements].filter(([sql]) =>
          /knowledge_routing_hints|FROM knowledge_work WHERE batch_id|LEFT JOIN knowledge_source_revisions/.test(
            sql,
          ),
        ),
      ),
    ),
  ).toEqual([]);
});

const status = (source: string, claim: string) =>
  db
    .prepare(
      "SELECT node_revision n,result_revision r,disposition d,basis b FROM knowledge_routing_hints WHERE source_id=? AND claim_id=?",
    )
    .get(source, claim);

it("keeps a sparse cursor stable across target removal and never trusts a vanished frontier", () => {
  const input = fixture(3, 32, 128);
  saveKnowledgeNode(db, input, 3);
  const page = readRoutePage(db)!;
  expect(page.keys).toHaveLength(32);
  expect(page.keys[0]!.sourceId).toBe("change1");
  expect(continueRouteOutcomes(db, page, [])).toBe(true);
  db.exec("DELETE FROM knowledge_discovery_targets WHERE source_id='change0'");
  const { statements, stop } = recordStatements(db);
  const last = readRoutePage(db)!;
  stop();
  expect(last.keys).toHaveLength(32);
  expect(last.keys[0]!.sourceId).toBe("change2");
  expect(last.next).toBeNull();
  expect([...statements.keys()].some((sql) => sql.includes("SELECT input_versions_json"))).toBe(
    false,
  );
  db.exec("DELETE FROM knowledge_frontier WHERE batch_id='batch'");
  expect(() => readRoutePage(db)).toThrow(/Missing reconciliation frontier/);
});

it("commits a late read atomically and rolls back an invalid note, including the cursor", () => {
  const input = fixture(40, 2);
  const note = {
    sourceId: "change39",
    sourceRevision: "reply",
    claimId: "trip0",
    reason: "earlier_state" as const,
  };
  const save = (sourceRevision: string) =>
    saveKnowledgeNode(
      db,
      {
        ...input,
        maintenance: {
          ...input.maintenance,
          reviewedClaimIds: ["trip0"],
          routeReads: [{ ...note, sourceRevision }],
        },
      },
      3,
    );
  expect(() => save("old")).toThrow(/Read the current routed source/);
  expect(pendingRouteReview(db)).toBeUndefined();
  expect(db.prepare("SELECT COUNT(*) FROM writes").pluck().get()).toBe(0);
  save("reply");
  const decision = { n: 1, r: 2, d: "preserve", b: "earlier_state" };
  expect(status("change39", "trip0")).toEqual(decision);
  expect(() => saveKnowledgeNode(db, { ...input, expectedRevision: 2 }, 4)).toThrow(
    /prior reconciliation/,
  );
  const frontier = { ...input.maintenance, nodeId: input.id };
  expect(() => setKnowledgeFrontierOutcome(db, { ...frontier, status: "skipped" }, 4)).toThrow(
    /prior reconciliation/,
  );
  expect(() => exemptUnreadableClaims(db, { ...frontier, excluded: ["fixture:plan"] })).toThrow(
    /prior reconciliation/,
  );
  drain();
  expect(status("change39", "trip0")).toEqual(decision);
  expect(status("change39", "trip1")).toEqual({ n: 2, r: null, d: null, b: null });
  expect(status("change31", "trip0")).toEqual({ n: 1, r: 2, d: "defer", b: "unexplained_review" });
});

const allowed = (database: Database.Database, key: string) => {
  const claim = getKnowledgeClaims(database, "trips").find((c) => c.id === key)!;
  return answerRouteGuard(database)(claim, 2, []);
};

it("keeps an unanswered rewrite fenced through restart, opt-out and independent offline restore", () => {
  const input = fixture(1, 72);
  saveKnowledgeNode(
    db,
    { ...input, markdown: input.markdown.replace("trip71 is scheduled", "trip71 departs early") },
    3,
  );
  expect(status("change0", "trip71")).toMatchObject({ r: null });
  const reboot = new Database(db.serialize());
  db.close();
  db = reboot;
  expect(allowed(db, "trip71")).toBe(false);
  const page = readRoutePage(db)!;
  setLabFlag(db, "brain", false);
  expect(continueRouteOutcomes(db, page, [])).toBe(false);
  expect(readRoutePage(db)).toEqual(page);
  const destination = new Database(db.serialize());
  try {
    destination.exec(
      "DELETE FROM knowledge_frontier; DELETE FROM knowledge_routing_hints; DELETE FROM knowledge_changes",
    );
    invalidateDiscardedRoutes(db, destination);
    expect(pendingRouteReview(destination)).toBeUndefined();
    expect(allowed(destination, "trip71")).toBe(false);
    expect(
      destination
        .prepare("SELECT node_revision FROM knowledge_routing_hints WHERE claim_id='trip71'")
        .pluck()
        .get(),
    ).toBe(2);
  } finally {
    destination.close();
  }
  setLabFlag(db, "brain", true);
  drain();
  expect(allowed(db, "trip71")).toBe(false);
  expect(status("change0", "trip71")).toEqual({ n: 1, r: 2, d: "defer", b: "unattributed_change" });
});

it.each(["current", "edited", "withdrawn", "excluded"])(
  "rechecks the source before recording a citation during continuation (%s)",
  (mode) => {
    const input = fixture(1, 64);
    saveKnowledgeNode(
      db,
      {
        ...input,
        markdown: input.markdown.replace(
          'id="trip63" refs="source:plan"',
          'id="trip63" refs="source:change0"',
        ),
        inputVersions: { ...input.inputVersions, "source:change0": "reply" },
      },
      3,
    );
    expect(status("change0", "trip63")).toMatchObject({ r: null });
    if (mode === "edited") db.exec("UPDATE documents SET content_hash='new' WHERE id='change0'");
    if (mode === "withdrawn")
      db.exec(
        "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fixture:changes')",
      );
    drain(mode === "excluded" ? ["fixture:changes"] : []);
    expect(status("change0", "trip63")).toMatchObject(
      mode === "current" ? { r: 2, d: "revise", b: "source_cited" } : { r: 2, d: "defer" },
    );
  },
);

it("a purge discards the cursor and a stale page cannot recreate a challenge", () => {
  const input = fixture(1, 64);
  saveKnowledgeNode(db, input, 3);
  const page = readRoutePage(db)!;
  expect(purgeKnowledgeNode(db, "trips", 4)).toContain("trips");
  expect(pendingRouteReview(db)).toBeUndefined();
  continueRouteOutcomes(db, page, []);
  expect(db.prepare("SELECT count(*) FROM knowledge_routing_hints").pluck().get()).toBe(0);
  expect(db.pragma("foreign_key_check")).toEqual([]);
});

it("rolls back the whole last page on failure, including the release of its checkpoint", () => {
  const input = fixture(1, 64);
  saveKnowledgeNode(db, input, 3);
  const page = readRoutePage(db)!;
  expect(page.keys).toHaveLength(32);
  expect(page.next).toBeNull();
  expect(() =>
    continueRouteOutcomes(db, { ...page, keys: [...page.keys, page.keys[0]!] }, []),
  ).toThrow(/Oversized/);
  db.exec(`CREATE TEMP TRIGGER interrupt_last BEFORE UPDATE ON knowledge_routing_hints
    WHEN NEW.claim_id='trip9' BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
  expect(() => continueRouteOutcomes(db, page, [])).toThrow(/interrupted/);
  expect(readRoutePage(db)).toEqual(page);
  expect(db.prepare("SELECT count(*) FROM writes").pluck().get()).toBe(32);
  db.exec("DROP TRIGGER interrupt_last");
  drain();
  expect(db.prepare("SELECT count(*) FROM writes").pluck().get()).toBe(64);
});

it("fences even the last uncited source before committing any page", () => {
  const input = fixture(80, 1);
  const save = () => saveKnowledgeNode(db, input, 3);
  db.exec(
    "ALTER TABLE documents ADD COLUMN metadata TEXT; UPDATE documents SET metadata='{\"documentType\":\"knowledge\"}' WHERE id='change79'",
  );
  expect(save).toThrow(/Maintenance source inputs changed/);
  db.exec("UPDATE documents SET metadata=NULL,content_hash='edited' WHERE id='change79'");
  expect(save).toThrow(/Maintenance source inputs changed/);
  db.exec(
    "UPDATE documents SET content_hash='reply' WHERE id='change79'; CREATE TABLE removed_sources (id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fixture:changes')",
  );
  expect(save).toThrow(/Maintenance source inputs changed/);
  expect(pendingRouteReview(db)).toBeUndefined();
  expect(db.prepare("SELECT count(*) FROM writes").pluck().get()).toBe(0);
});

it("never clears an attached seed's checkpoint when the destination omits work tables", () => {
  const target = new Database(":memory:");
  try {
    target.exec(
      "ATTACH DATABASE ':memory:' AS seed; CREATE TABLE seed.knowledge_checkpoints(id TEXT PRIMARY KEY); INSERT INTO seed.knowledge_checkpoints VALUES('knowledge:route:x')",
    );
    clearRouteReview(target);
    expect(target.prepare("SELECT count(*) FROM seed.knowledge_checkpoints").pluck().get()).toBe(1);
  } finally {
    target.close();
  }
});

it("an interrupted offline copy keeps an unrelated rewrite independent", () => {
  const input = fixture(1, 72);
  db.exec(`INSERT INTO documents VALUES('other','fixture:changes','reply','Review one departure.');
    INSERT INTO knowledge_discovery_targets VALUES('other','reply','trips',1);
    DELETE FROM knowledge_routing_hints WHERE claim_id='trip0';
    INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
      VALUES('other','reply','trips',1,'trip0','subject_update')`);
  saveKnowledgeNode(
    db,
    { ...input, markdown: input.markdown.replace("trip0 is scheduled", "trip0 departs early") },
    3,
  );
  expect(pendingRouteReview(db)).toBeDefined();
  const destination = new Database(db.serialize());
  const verification = (database: Database.Database) =>
    database.prepare("SELECT verification FROM knowledge_claims WHERE id='trip0'").pluck().get();
  try {
    destination.exec(
      "DELETE FROM knowledge_frontier; DELETE FROM knowledge_routing_hints; DELETE FROM knowledge_changes",
    );
    invalidateDiscardedRoutes(db, destination);
    drain();
    expect(allowed(db, "trip0")).toBe(true);
    expect(allowed(destination, "trip0")).toBe(true);
    expect(verification(destination)).toBe(verification(db));
  } finally {
    destination.close();
  }
});
