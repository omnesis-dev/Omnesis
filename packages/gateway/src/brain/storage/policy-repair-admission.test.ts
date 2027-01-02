// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createDatabase } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { CONTEXTUAL_VERIFIER } from "../knowledge/claim-context.js";
import { WAITING_FOR_PROOF } from "../knowledge/proof-policy.js";
import { createOpenLoop } from "./open-loops.js";
import { claimDueCognitionRuns, completeCognitionRun, enqueueCognitionRun } from "./run-queue.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "policy-admission-"));
  db = createFreshTestDatabase(join(directory, "db"));
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});
function add(id: string, kind: "ordinary" | "repair" | "root", due = 100) {
  enqueueCognitionRun(
    db,
    { id, kind: "synthesis", payload: { focus: "knowledge-maintenance", batchId: id } },
    due,
  );
  db.prepare(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,'fp','immediate','pending',100,100)",
  ).run(id, id);
  if (kind === "ordinary") return;
  const nodeId = kind === "root" ? "shared-root" : `node-${id}`;
  db.prepare(
    "INSERT OR IGNORE INTO knowledge_nodes VALUES(?,?,NULL,'Overview','A supported statement','A supported statement',1,1,'hash','current','{}','{}',100,100)",
  ).run(nodeId, kind === "root" ? "root" : "wiki");
  db.prepare("INSERT INTO knowledge_batch_regions VALUES(?,?)").run(id, nodeId);
  db.prepare(
    "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,batch_id) VALUES(?,?,'node','review','1',100,'immediate',100,100,100,'batched',?)",
  ).run(`work-${id}`, nodeId, id);
  if (kind === "repair")
    db.prepare(
      "INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash,verifier) VALUES(?,'claim','A supported statement',0,21,'all','verified','fp',1,'hash','obsolete')",
    ).run(`node-${id}`);
}
function take(limit = 1, now = 200) {
  const runs = claimDueCognitionRuns(db, { now, limit });
  for (const run of runs) completeCognitionRun(db, run.id, { now, usage: null });
  return runs.map((r) => r.id);
}

function routine(id: string, recent: boolean, due: number) {
  add(id, "ordinary", due);
  db.prepare("UPDATE knowledge_batches SET tier='routine' WHERE id=?").run(id);
  db.prepare(
    "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,batch_id) VALUES(?,?,'source','change','v1',100,'routine',?,100,100,'batched',?)",
  ).run(`work-${id}`, id, due, id);
  db.prepare(
    "INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status) VALUES(?,?,'fp',?,0,'pending')",
  ).run(id, `source:${id}`, JSON.stringify({ [`source:${id}`]: "v1" }));
  if (recent)
    db.prepare(
      "UPDATE cognition_runs SET payload_json=json_set(payload_json,'$.recentSourceWorkId',?) WHERE id=?",
    ).run(`work-${id}`, id);
}

describe("recent routine source changes", () => {
  test("keeps the oldest ordinary work moving alongside all three preferences", () => {
    for (let i = 0; i < 8; i++) {
      routine(`archive-${i}`, false, i + 1);
      routine(`recent-${i}`, true, i + 90);
      add(`joint-${i}`, "root", i + 100);
      add(`proof-${i}`, "repair", i + 100);
    }
    const claims = take(16);
    for (let i = 0; i < 4; i++)
      expect(claims.slice(i * 4, i * 4 + 4)).toEqual([
        `joint-${i}`,
        `proof-${i}`,
        `recent-${i}`,
        `archive-${i}`,
      ]);
  });

  test("admits a recent batch through a backlog, then keeps the window across restart", () => {
    db.transaction(() => {
      for (let i = 0; i < 512; i++) routine(`old-${i}`, false, i + 1);
    })();
    routine("new", true, 600);
    routine("next", true, 601);
    expect(take(1, 700)).toEqual(["new"]);
    db.close();
    db = createDatabase(join(directory, "db"));
    expect(take(4, 700)).toEqual(["old-0", "old-1", "old-2", "next"]);
    expect(
      db.prepare("SELECT count(*) n FROM cognition_runs WHERE status='pending'").get(),
    ).toEqual({ n: 509 });
  });

  test("won't promote unbound, spent, mismatched or expired hints", () => {
    routine("first", false, 10);
    for (const id of [
      "wrong-owner",
      "no-longer-batched",
      "continuation",
      "missing-change",
      "expired",
    ])
      routine(id, true, 50);
    db.exec(`
      UPDATE knowledge_batches SET created_at=200 WHERE id!='expired';
      UPDATE knowledge_batches SET run_id='replacement' WHERE id='wrong-owner';
      UPDATE knowledge_work SET status='completed' WHERE batch_id='no-longer-batched';
      UPDATE cognition_runs SET payload_json=json_set(payload_json,'$.continuedFromRunId','prior') WHERE id='continuation';
      UPDATE knowledge_work SET reason='review' WHERE batch_id='missing-change';`);
    expect(take(1, 86_400_101)).toEqual(["first"]);
  });

  test.each(["removed", "settled", "superseded"])(
    "loses the preference when the recent seed in a mixed batch is %s",
    (state) => {
      routine("first", false, 1);
      routine("mixed", true, 20);
      db.exec(`
     INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,batch_id)
       VALUES('still-open','archive','source','change','v1',10,'routine',10,10,10,'batched','mixed');
     INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
       VALUES('mixed','source:archive','fp','{}',0,'pending');`);
      if (state === "removed") db.exec("DELETE FROM knowledge_work WHERE id='work-mixed'");
      else db.exec("UPDATE knowledge_frontier SET status='unchanged' WHERE node_id='source:mixed'");
      if (state === "superseded")
        db.exec(`INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
          VALUES('mixed','source:mixed','new','{"source:mixed":"v2"}',0,'pending')`);
      expect(take(2)).toEqual(["first", "mixed"]);
    },
  );

  test("keeps higher tiers, deferrals and exclusions ahead of the optional preference", () => {
    routine("first", false, 1);
    routine("recent", true, 30);
    routine("waiting", true, 500);
    add("urgent", "ordinary", 100);
    add("soon", "ordinary", 99);
    db.exec("UPDATE knowledge_batches SET tier='soon' WHERE id='soon'");
    expect(take(2)).toEqual(["urgent", "soon"]);
    expect(claimDueCognitionRuns(db, { now: 200, morningBriefOnly: true })).toEqual([]);
    expect(claimDueCognitionRuns(db, { now: 200, excludeIds: ["first", "recent"] })).toEqual([]);
    expect(take(2)).toEqual(["recent", "first"]);
    expect(take()).toEqual([]);
  });

  test("a blocked or rolled back claim spends no preference", () => {
    routine("earliest", false, 1);
    routine("recent", true, 2);
    expect(claimDueCognitionRuns(db, { now: 200, parallelOnly: true })).toEqual([]);
    expect(() =>
      db.transaction(() => {
        expect(take()).toEqual(["recent"]);
        throw new Error("roll back after claiming");
      })(),
    ).toThrow("roll back after claiming");
    expect(take(2)).toEqual(["recent", "earliest"]);
  });
});

describe("bounded proof-policy repair admission", () => {
  test("preserves both reserved shares and half ordinary admissions atomically", () => {
    for (let i = 0; i < 12; i++) add(`ordinary-${i}`, "ordinary", 1);
    for (let i = 0; i < 3; i++) {
      add(`repair-${i}`, "repair");
      add(`root-${i}`, "root");
    }
    const result = take(12);
    for (let i = 0; i < 12; i += 4)
      expect(result.slice(i, i + 4).map((id) => id.split("-")[0])).toEqual([
        "root",
        "repair",
        "ordinary",
        "ordinary",
      ]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM cognition_synthesis_admissions").get()).toEqual({
      n: 3,
    });
  });
  test("current proof, forged reason, withdrawn and unbound targets do not acquire preference", () => {
    add("ordinary", "ordinary", 1);
    for (const id of ["current", "forged", "withdrawn", "unbound"]) add(id, "repair");
    db.prepare("UPDATE knowledge_claims SET verifier=? WHERE node_id='node-current'").run(
      CONTEXTUAL_VERIFIER,
    );
    db.exec(
      "DELETE FROM knowledge_claims WHERE node_id='node-forged'; UPDATE cognition_runs SET payload_json=json_set(payload_json,'$.reason','verifier_policy_revalidation') WHERE id='forged'; UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='node-withdrawn'; UPDATE knowledge_batches SET run_id='other' WHERE id='unbound'",
    );
    expect(take()).toEqual(["ordinary"]);
  });
  test("repair classification rechecks changed markers", () => {
    add("repair", "repair");
    add("ordinary", "ordinary", 1);
    db.prepare("UPDATE knowledge_claims SET verifier=?").run(CONTEXTUAL_VERIFIER);
    expect(take()).toEqual(["ordinary"]);
  });
  test("a blocked dependent gets a reserved slot only after its prerequisite is current", () => {
    add("ordinary", "ordinary", 1);
    add("waiting", "repair");
    add("prior", "repair", 9_999);
    db.prepare(
      "UPDATE knowledge_claims SET verifier=?,verification='unverified' WHERE node_id='node-waiting'",
    ).run(WAITING_FOR_PROOF);
    db.exec(
      "INSERT INTO knowledge_dependencies VALUES('node-waiting','claim','wiki:node-prior#claim:claim','node-prior','node','supports','1')",
    );
    expect(take()).toEqual(["ordinary"]);
    add("ordinary-2", "ordinary", 1);
    db.prepare("UPDATE knowledge_claims SET verifier=? WHERE node_id='node-prior'").run(
      CONTEXTUAL_VERIFIER,
    );
    expect(take()).toEqual(["waiting"]);
  });
  test("reserves a repair slot for missing qualifiers while compatible older observations wait normally", () => {
    add("ordinary", "ordinary", 1);
    add("compatible", "repair", 50);
    add("qualified", "repair");
    // The old policy is compatible only for a single direct premise.
    db.exec(`INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
      SELECT node_id,id,'source:manual','manual','source','supports','"v1"' FROM knowledge_claims;
      UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5';
      UPDATE knowledge_claims SET attribution='Workshop planner' WHERE node_id='node-qualified'`);
    expect(take()).toEqual(["qualified"]);
    expect(take()).toEqual(["ordinary"]);
  });
  test.each(["doc_annotation", "person_annotation"] as const)(
    "%s requires an actually active canonical owner",
    (kind) => {
      const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
      const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
      add("ordinary", "ordinary", 1);
      for (const state of ["missing", "invalidated", "superseded", "active"]) {
        add(state, "repair");
        db.prepare("UPDATE knowledge_nodes SET kind=?,owner_id=? WHERE id=?").run(
          kind,
          `owner-${state}`,
          `node-${state}`,
        );
        if (state !== "missing")
          db.prepare(
            `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at,invalidated_at,superseded_by) VALUES(?,'subject','fact','Statement','source','Statement',1,'run',100,?,?)`,
          ).run(
            `owner-${state}`,
            state === "invalidated" ? 150 : null,
            state === "superseded" ? "successor" : null,
          );
      }
      expect(take()).toEqual(["active"]);
      expect(take()).toEqual(["ordinary"]);
    },
  );
  test("a thousand older ordinary runs cannot bury a current proof repair", () => {
    db.transaction(() => {
      for (let i = 0; i < 1000; i++) add(`ordinary-${i}`, "ordinary", 1);
    })();
    add("repair", "repair");
    expect(take()).toEqual(["repair"]);
  });
  test("restart and same-clock independent claims preserve reservation history", () => {
    add("repair-a", "repair");
    add("repair-b", "repair");
    for (let i = 0; i < 4; i++) add(`ordinary-${i}`, "ordinary", 1);
    expect(take()).toEqual(["repair-a"]);
    db.close();
    db = createDatabase(join(directory, "db"));
    expect(take(3)).toEqual(["ordinary-0", "ordinary-1", "ordinary-2"]);
    expect(take()).toEqual(["repair-b"]);
  });
  test("repeated attempts consume a slot and exclusions/backoff still apply", () => {
    add("repair", "repair");
    add("ordinary", "ordinary", 1);
    expect(claimDueCognitionRuns(db, { now: 200 })[0]?.id).toBe("repair");
    expect(claimDueCognitionRuns(db, { now: 200 })[0]?.id).toBe("ordinary");
    db.exec("UPDATE cognition_runs SET next_attempt_at=999 WHERE id='repair'");
    expect(claimDueCognitionRuns(db, { now: 200, excludeIds: ["ordinary"] })).toEqual([]);
    expect(
      claimDueCognitionRuns(db, { now: 1000, excludeIds: ["ordinary"], maxAttempts: 1 }),
    ).toEqual([]);
  });
  test("parallel-only admission waits for exclusive work without consuming a reservation", () => {
    add("root", "root");
    add("repair", "repair");
    expect(claimDueCognitionRuns(db, { now: 200, parallelOnly: true })).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM cognition_synthesis_admissions").get()).toEqual({
      n: 0,
    });
    expect(claimDueCognitionRuns(db, { now: 200 })[0]?.id).toBe("root");
    expect(
      claimDueCognitionRuns(db, { now: 200, excludeIds: ["root"], parallelOnly: true })[0]?.id,
    ).toBe("repair");
  });
  test("one root repair consumes both reservations, and unused shares do not idle", () => {
    add("root", "repair");
    db.exec("UPDATE knowledge_nodes SET kind='root' WHERE id='node-root'");
    add("repair", "repair");
    for (let i = 0; i < 3; i++) add(`ordinary-${i}`, "ordinary", 1);
    expect(take(4)).toEqual(["root", "ordinary-0", "ordinary-1", "ordinary-2"]);
    expect(take()).toEqual(["repair"]);
  });
});

test.each(["open", "done", "missing", "current"] as const)(
  "loop repair admission requires retained owner and old proof: %s",
  (state) => {
    add("ordinary", "ordinary", 1);
    {
      add(state, "repair");
      db.prepare("UPDATE knowledge_nodes SET kind='loop',owner_id=? WHERE id=?").run(
        `owner-${state}`,
        `node-${state}`,
      );
      if (state !== "missing") {
        createOpenLoop(
          db,
          {
            id: `owner-${state}`,
            title: "Prepare display",
            createdByRun: "seed",
            confidence: 0.8,
            importance: 0.5,
          },
          100,
        );
        if (state === "done")
          db.prepare("UPDATE open_loops SET state='done' WHERE id=?").run(`owner-${state}`);
      }
      if (state === "current")
        db.prepare("UPDATE knowledge_claims SET verifier=? WHERE node_id=?").run(
          CONTEXTUAL_VERIFIER,
          `node-${state}`,
        );
    }
    expect(take()).toEqual([state === "open" || state === "done" ? state : "ordinary"]);
  },
);
