// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLabTable, labFeatureEnabled, setLabFlag } from "../../lab/store.js";
import { resolveBrainSettings } from "../config.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { createKnowledgeTables } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { KNOWLEDGE_DISCOVERY_POLICY, recordKnowledgeCoverage } from "./discovery.js";
import { directKnowledgeGate } from "./writer.js";
import { KnowledgeOrganization } from "./engine-organization.js";
import { narrowOrganizationSelection } from "./organization-cohorts.js";
import { directKnowledgeSelectionReads } from "./selection-reads.js";
import { createKnowledgeDecisionTable, recordKnowledgeDecision } from "./decision-storage.js";
import { pendingQuestionRepair } from "./test-utils.js";
import type { DecisionCapability, Logger } from "@omnesis/core";
import type { KnowledgeEngineDeps } from "./engine.js";

const DAY = 86_400_000;
const settings = resolveBrainSettings({
  bootstrap: { enabled: false },
  knowledge: { soonDelay: "5m", routineDelay: "6h" },
});
let db: Database.Database;
let now: number;
let serial: number;
let info: ReturnType<typeof vi.fn>;
/** Dependents of each source, standing in for its maintenance region. */
let dependents: Map<string, string[]>;
let organization: KnowledgeOrganization;
let deps: KnowledgeEngineDeps;
/** Discovery worth levels (0–2) the scripted decision model gives by source title; 2 otherwise. */
let worth: Map<string, number>;

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  createLabTable(db);
  setLabFlag(db, "tasks", true);
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT,content_hash TEXT,metadata TEXT,title TEXT DEFAULT '',content TEXT DEFAULT '',source_created_at TEXT)",
  );
  db.exec("CREATE TABLE people(id TEXT PRIMARY KEY,is_self BOOLEAN DEFAULT FALSE)");
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  createKnowledgeDecisionTable(db);
  worth = new Map();
  now = 200 * DAY;
  serial = 0;
  dependents = new Map();
  info = vi.fn();
  const log = { info, warn: vi.fn(), debug: vi.fn(), error: vi.fn() } as unknown as Logger;
  const decision = {
    modelId: "scripted",
    dispose() {},
    decide: async (request: { state: { source: { title: string } } }) => ({
      model: "scripted",
      answers: {
        discovery: { type: "score", score: worth.get(request.state.source.title) ?? 2 },
      },
    }),
  } as unknown as DecisionCapability;
  deps = {
    db,
    service: { tasksEnabled: () => labFeatureEnabled(db, "tasks") },
    selectionReads: directKnowledgeSelectionReads(db),
    writeGate: directKnowledgeGate(db),
    getSettings: () => settings,
    clock: () => now,
    log,
    decisions: {
      getDecision: () => decision,
      log,
      recordSpend: async () => {},
      record: async (entry: Parameters<typeof recordKnowledgeDecision>[1]) =>
        recordKnowledgeDecision(db, { ...entry, id: `kd_${++serial}` }, now),
    },
  } as unknown as KnowledgeEngineDeps;
  organization = new KnowledgeOrganization({
    deps,
    id: (prefix) => `${prefix}_${++serial}`,
    frontier: (id, depth) => ({
      nodeId: id,
      depth,
      inputFingerprint: `fingerprint-${id}`,
      inputVersions: { [id]: "v1" },
    }),
    arcs: (id) => (dependents.get(id) ?? []).map((dependent) => ({ input: id, dependent })),
    roots: () => new Set(),
    source: (id) => ({
      title: id,
      content: `Body of ${id}.`,
      sourceRevision: "v1",
      sourceCreatedAt: null,
      sourceUpdatedAt: null,
    }),
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
});

function outcome(id: string, importance: number, docs: string[], considered = true) {
  db.prepare(
    `INSERT INTO open_loops(id,created_by_run,state,confidence,importance,title,created_at,last_update)
    VALUES(?,'fixture','open',0.9,?,?,?,?)`,
  ).run(id, importance, `Outcome ${id}`, now - DAY, now - DAY);
  for (const doc of docs) {
    db.prepare("INSERT INTO documents(id,source_id,content_hash,metadata) VALUES(?,?,?,'{}')").run(
      doc,
      `source-${doc}`,
      "v1",
    );
    if (considered)
      recordKnowledgeCoverage(
        db,
        {
          subjectId: doc,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        1,
      );
    db.prepare("INSERT INTO open_loop_docs VALUES(?,?)").run(id, doc);
  }
}
function region(source: string, size: number) {
  dependents.set(
    `source:${source}`,
    Array.from({ length: size }, (_, i) => `wiki_${source}_${i}`),
  );
}
function cohorts() {
  return db
    .prepare<[], { subject: string | null; members: string }>(
      `SELECT c.subject_loop_id AS subject,group_concat(m.source_id) AS members
      FROM knowledge_organization_cohorts c JOIN knowledge_organization_members m ON m.cohort_id=c.id
      GROUP BY c.id ORDER BY c.created_at`,
    )
    .all()
    .map((row) => ({ subject: row.subject, members: row.members.split(",").sort() }));
}
function logged(): string[] {
  return info.mock.calls.map((call) => String(call[0]));
}
function releaseForRetry() {
  db.exec(`UPDATE knowledge_work SET status='completed';
    UPDATE knowledge_batches SET status='completed';
    UPDATE knowledge_organization_cohorts SET status='completed',retrieval_reconsider_at=1;`);
  now += 60_000;
}

describe("source opt-out during organization", () => {
  it("keeps a member whose target was hidden only during its own judgement", async () => {
    outcome("routine", 0.1, ["a", "b"]);
    worth.set("a", 0);
    const record = deps.decisions.record!;
    deps.decisions.record = async (entry) => {
      await record(entry);
      if (entry.nodeId === "source:a")
        deps.getSettings = () => ({ ...settings, excludedSources: ["archive"] });
    };
    const reads = deps.selectionReads!;
    const capture = reads.knowledgeDecisionPayloadSubjects;
    vi.spyOn(reads, "knowledgeDecisionPayloadSubjects").mockImplementation(async (...args) => {
      if (args[0].sourceIds?.includes("b")) deps.getSettings = () => settings;
      return capture(...args);
    });
    const match = vi.spyOn(reads, "knowledgeMatchChanges");
    expect(await organization.plan()).toBe(1);
    expect(deps.getSettings().excludedSources).toEqual([]);
    expect(match).not.toHaveBeenCalledWith(expect.objectContaining({ excluded: ["archive"] }));
    expect(cohorts()).toEqual([{ subject: null, members: ["a", "b"] }]);
  });

  it("reselects when a hidden target becomes visible during a low-worth lookup", async () => {
    outcome("routine", 0.1, ["a", "b"]);
    worth.set("a", 0);
    deps.getSettings = () => ({ ...settings, excludedSources: ["archive"] });
    const match = vi
      .spyOn(deps.selectionReads!, "knowledgeMatchChanges")
      .mockImplementation(async (input) => {
        if (input.excluded.includes("archive")) {
          deps.getSettings = () => settings;
          return { matches: [], replyTicket: null };
        }
        return {
          matches: [
            {
              nodeId: "page",
              claimId: "fact",
              revision: 1,
              kind: "wiki",
              reason: "subject_update",
            },
          ],
          replyTicket: null,
        };
      });
    expect(await organization.plan()).toBe(1);
    expect(match).toHaveBeenCalledTimes(2);
    expect(cohorts()).toEqual([{ subject: null, members: ["a", "b"] }]);
    expect(
      db.prepare("SELECT status FROM knowledge_discovery_coverage WHERE subject_id='a'").get(),
    ).toEqual({ status: "considered" });
  });

  it.each(["selection", "payload"])(
    "reselects after a settings change during %s without judging the excluded member",
    async (phase) => {
      outcome("club", 0.95, ["a", "b", "c"]);
      const exclude = () => {
        deps.getSettings = () => ({ ...settings, excludedSources: ["source-a"] });
      };
      const reads = deps.selectionReads!;
      if (phase === "selection") {
        const select = reads.knowledgeOrganizationCohort;
        vi.spyOn(reads, "knowledgeOrganizationCohort").mockImplementationOnce(async (options) => {
          const result = await select(options);
          expect(result.selection?.sourceVersions).toHaveProperty("a");
          exclude();
          return result;
        });
      } else {
        const capture = reads.knowledgeDecisionPayloadSubjects;
        vi.spyOn(reads, "knowledgeDecisionPayloadSubjects").mockImplementation(async (...args) => {
          const result = await capture(...args);
          if (args[0].sourceIds?.includes("a")) exclude();
          return result;
        });
      }
      expect(await organization.plan()).toBe(1);
      expect(cohorts()).toEqual([{ subject: "club", members: ["b", "c"] }]);
      expect(
        db.prepare("SELECT 1 FROM knowledge_decisions WHERE node_id='source:a'").get(),
      ).toBeUndefined();
    },
  );

  it("withholds a mixed pending cohort and leaves the other accounts eligible", async () => {
    outcome("club", 0.95, ["a", "b"]);
    expect(await organization.plan()).toBe(1);
    const { batchId, id, inputFingerprint } = db
      .prepare<[], { batchId: string; id: string; inputFingerprint: string }>(
        "SELECT id,batch_id AS batchId,input_fingerprint AS inputFingerprint FROM knowledge_organization_cohorts",
      )
      .get()!;
    const { runId } = db
      .prepare<[string], { runId: string }>(
        "SELECT run_id AS runId FROM knowledge_batches WHERE id=?",
      )
      .get(batchId)!;
    db.exec("UPDATE knowledge_frontier SET status='unchanged'");
    deps.getSettings = () => ({ ...settings, excludedSources: ["source-a"] });
    expect(organization.view(batchId)).toBeUndefined();
    await expect(
      deps.writeGate["knowledge.completeOrganization"](
        {
          id,
          batchId,
          runId,
          inputFingerprint,
          outcome: "no_page",
          reasonCode: "insufficient_shared_context",
          retryAt: now + DAY,
          excludedSources: deps.getSettings().excludedSources,
        },
        now,
      ),
    ).rejects.toThrow("snapshot");
    expect(await organization.current(batchId)).toBe(false);
    expect(db.prepare("SELECT status FROM knowledge_organization_cohorts").get()).toEqual({
      status: "abandoned",
    });
    now += DAY;
    expect(await organization.plan()).toBe(0);
    outcome("second", 0.3, ["c"]);
    now += DAY;
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([
      { subject: "club", members: ["a", "b"] },
      { subject: null, members: ["b", "c"] },
    ]);
  });
});

describe("Tasks opt-out during organization", () => {
  it("keeps chronological review available without selecting a disabled subject", async () => {
    outcome("old-matter", 0.95, ["a", "b"]);
    setLabFlag(db, "tasks", false);
    const read = vi.spyOn(deps.selectionReads!, "knowledgeOrganizationCohort");
    expect(await organization.plan()).toBe(1);
    expect(read.mock.calls[0]![0].subjectIntervalMs).toBeUndefined();
    expect(cohorts()).toEqual([{ subject: null, members: ["a", "b"] }]);
    expect(logged().join(" ")).not.toContain("old-matter");
  });

  it.each(["selection", "admission"] as const)(
    "rechecks an opt-out that overtakes %s",
    async (stage) => {
      outcome("old-matter", 0.95, ["a", "b"]);
      if (stage === "selection") {
        const select = deps.selectionReads!.knowledgeOrganizationCohort;
        vi.spyOn(deps.selectionReads!, "knowledgeOrganizationCohort").mockImplementationOnce(
          async (options) => {
            const result = await select(options);
            expect(result.selection?.subjectLoopId).toBe("old-matter");
            setLabFlag(db, "tasks", false);
            return result;
          },
        );
      } else {
        const start = deps.writeGate["knowledge.startOrganization"];
        vi.spyOn(deps.writeGate, "knowledge.startOrganization").mockImplementationOnce(
          async (input, at) => {
            expect(input.subjectLoopId).toBe("old-matter");
            setLabFlag(db, "tasks", false);
            await start(input, at);
          },
        );
      }
      expect(await organization.plan()).toBe(1);
      expect(cohorts()).toEqual([{ subject: null, members: ["a", "b"] }]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM cognition_runs").get()).toEqual({ n: 1 });
      expect(logged().join(" ")).not.toContain("old-matter");
    },
  );

  it("withholds a pending subject reference and interrupts its run after an opt-out", async () => {
    outcome("old-matter", 0.95, ["a", "b"]);
    expect(await organization.plan()).toBe(1);
    const { batchId } = db
      .prepare<[], { batchId: string }>(
        "SELECT batch_id AS batchId FROM knowledge_organization_cohorts",
      )
      .get()!;
    expect(organization.view(batchId)?.subject?.loopRef).toBe("loop:old-matter");
    setLabFlag(db, "tasks", false);
    expect(organization.view(batchId)?.subject).toBeUndefined();
    expect(await organization.current(batchId)).toBe(false);
    expect(organization.view(batchId)).toBeUndefined();
    expect(db.prepare("SELECT status FROM knowledge_organization_cohorts").get()).toEqual({
      status: "abandoned",
    });
  });

  it("leaves a released subject retry pending while Tasks is off, including an opt-out queued before admission", async () => {
    outcome("old-matter", 0.95, ["a", "b"]);
    expect(await organization.plan()).toBe(1);
    releaseForRetry();
    setLabFlag(db, "tasks", false);
    expect(await organization.plan()).toBe(0);
    setLabFlag(db, "tasks", true);
    now += 60_000;
    const start = deps.writeGate["knowledge.startOrganization"];
    const race = vi
      .spyOn(deps.writeGate, "knowledge.startOrganization")
      .mockImplementationOnce(async (input, at) => {
        expect(input.publicationRetry).toBe(true);
        setLabFlag(db, "tasks", false);
        await start(input, at);
      });
    expect(await organization.plan()).toBe(0);
    expect(race).toHaveBeenCalledTimes(1);
    expect(cohorts()).toHaveLength(1);
    expect(
      db.prepare("SELECT retrieval_reconsider_at AS due FROM knowledge_organization_cohorts").get(),
    ).toEqual({ due: 1 });
    setLabFlag(db, "tasks", true);
    now += settings.knowledge.soonDelayMs;
    expect(await organization.plan()).toBe(1);
    expect(cohorts().map((row) => row.subject)).toEqual(["old-matter", "old-matter"]);
    const { batchId } = db
      .prepare<[], { batchId: string }>(
        "SELECT batch_id AS batchId FROM knowledge_organization_cohorts WHERE status='pending'",
      )
      .get()!;
    setLabFlag(db, "tasks", false);
    expect(organization.view(batchId)?.subject).toBeUndefined();
    expect(await organization.current(batchId)).toBe(false);
    expect(organization.view(batchId)).toBeUndefined();
  });
});

describe("chronological scheduling fairness", () => {
  function occupy(source: string) {
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('busy','other','f','routine','running',1,1)",
    );
    db.prepare("INSERT INTO knowledge_batch_regions VALUES('busy',?)").run(`source:${source}`);
  }
  it.each([0, 1])(
    "sheds an oversized region even when only the union exceeds the limit (%i)",
    async (extra) => {
      outcome("routine", 0.1, ["a", "b", "c"]);
      region("a", settings.knowledge.maxVisitedPerSeed - 1 + extra);
      expect(await organization.plan()).toBe(1);
      expect(cohorts()).toEqual([{ subject: null, members: ["b", "c"] }]);
      expect(
        db.prepare("SELECT node_id FROM knowledge_batch_regions ORDER BY node_id").all(),
      ).toEqual([{ node_id: "source:b" }, { node_id: "source:c" }]);
      expect(
        db.prepare("SELECT status FROM knowledge_discovery_coverage WHERE subject_id='a'").get(),
      ).toEqual({ status: "considered" });
    },
  );
  it("admits a later pair on the same tick when a busy region blocks the oldest window", async () => {
    outcome(
      "routine",
      0.1,
      Array.from({ length: 10 }, (_, i) => `doc-${i}`),
    );
    occupy("doc-0");
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([{ subject: null, members: ["doc-8", "doc-9"] }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_work").get()).toEqual({ n: 2 });
  });
  it("keeps the exact failed pair on cooldown and retries it once the conflict clears", async () => {
    outcome("routine", 0.1, ["a", "b"]);
    occupy("a");
    expect(await organization.plan()).toBe(0);
    db.exec("UPDATE knowledge_batches SET status='completed' WHERE id='busy'");
    now += 60_000;
    expect(await organization.plan()).toBe(0);
    now += settings.knowledge.soonDelayMs - 60_000;
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([{ subject: null, members: ["a", "b"] }]);
  });
  it("never shrinks an exact publication retry, and keeps unrelated work moving", async () => {
    outcome("routine", 0.1, ["a", "b", "c"]);
    expect(await organization.plan()).toBe(1);
    releaseForRetry();
    region("a", settings.knowledge.maxVisitedPerSeed + 1);
    outcome("other", 0.1, ["d", "e"]);
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([
      { subject: null, members: ["a", "b", "c"] },
      { subject: null, members: ["d", "e"] },
    ]);
    expect(
      db
        .prepare(
          "SELECT retrieval_reconsider_at AS due FROM knowledge_organization_cohorts WHERE status='completed'",
        )
        .get(),
    ).toEqual({ due: 1 });
  });
});

describe("starting subject organization cohorts", () => {
  it("sheds a source whose maintenance region does not fit and starts the subject with the rest", async () => {
    outcome("matter", 0.9, ["matter-a", "matter-b", "matter-c"]);
    region("matter-c", settings.knowledge.maxVisitedPerSeed + 1);
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([{ subject: "matter", members: ["matter-a", "matter-b"] }]);
    expect(logged()).toContainEqual(
      "Organization cohort started: subject anchored on loop matter, 2 source(s), 1 shed",
    );
  });

  it("sheds sources until the joint region fits within the bound", async () => {
    outcome("matter", 0.9, ["matter-a", "matter-b", "matter-c"]);
    // Each region is its source plus its dependents; two fit the bound, three do not.
    const half = settings.knowledge.maxVisitedPerSeed / 2 - 2;
    for (const doc of ["matter-a", "matter-b", "matter-c"]) region(doc, half);
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([expect.objectContaining({ subject: "matter" })]);
    expect(cohorts()[0]!.members).toHaveLength(2);
  });

  it("passes over a subject that cannot fit so the next subject starts on the same tick", async () => {
    outcome("oversized", 0.95, ["oversized-a", "oversized-b"]);
    region("oversized-a", settings.knowledge.maxVisitedPerSeed + 1);
    region("oversized-b", settings.knowledge.maxVisitedPerSeed + 1);
    outcome("next", 0.7, ["next-a", "next-b"]);
    expect(await organization.plan()).toBe(1);
    expect(logged()).toContainEqual(
      "Organization cohort not started: subject anchored on loop oversized, 2 source(s), reason region_limit; passing over it for 21600000ms",
    );
    expect(cohorts()).toEqual([{ subject: "next", members: ["next-a", "next-b"] }]);
  });

  it("says why no subject started, once per state rather than on every tick", async () => {
    outcome("unread", 0.9, ["unread-a", "unread-b"], false);
    await organization.plan();
    const report =
      "Subject organization cohorts: none started; 1 important outcome(s), 1 without a page, in 1 subject(s); 0 waiting their retry, 0 passed over after a failed start, 1 with fewer than two considered documents (0 of their 2 considered)";
    expect(logged()).toEqual([report]);
    now += 60_000;
    await organization.plan();
    expect(logged()).toEqual([report]);
    now += 6 * 3_600_000;
    await organization.plan();
    expect(logged()).toEqual([report, report]);
  });

  it("passes over a publication retry that conflicts, so a subject starts on the same tick", async () => {
    // A completed cohort reopened by a published search gap.
    const docs = ["retry-a", "retry-b"];
    for (const doc of docs) {
      db.prepare(
        "INSERT INTO documents(id,source_id,content_hash,metadata) VALUES(?,?,?,'{}')",
      ).run(doc, `source-${doc}`, "v1");
      recordKnowledgeCoverage(
        db,
        {
          subjectId: doc,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        1,
      );
    }
    const { inputFingerprint } = narrowOrganizationSelection(
      { sourceVersions: { "retry-a": "v1", "retry-b": "v1" }, inputFingerprint: "" },
      docs,
    );
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('kb-old','cog-old','f','routine','completed',1,1)",
    ).run();
    db.prepare(
      `INSERT INTO knowledge_organization_cohorts(id,batch_id,input_fingerprint,policy_version,status,retry_at,created_at,updated_at,retrieval_reconsider_at)
      VALUES('ko-old','kb-old',?,?,'completed',?,1,1,1)`,
    ).run(inputFingerprint, KNOWLEDGE_DISCOVERY_POLICY, now + 30 * DAY);
    for (const doc of docs)
      db.prepare("INSERT INTO knowledge_organization_members VALUES('ko-old',?,'v1')").run(doc);
    // Another active batch holds part of the retry's region.
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('kb-busy','cog-busy','f','routine','running',1,1)",
    ).run();
    db.prepare("INSERT INTO knowledge_batch_regions VALUES('kb-busy','source:retry-a')").run();
    outcome("matter", 0.9, ["matter-a", "matter-b"]);

    expect(await organization.plan()).toBe(1);
    expect(logged()).toContainEqual(
      "Organization cohort not started: retry, 2 source(s), reason revision_conflict (Maintenance region overlaps an active batch); passing over it for 300000ms",
    );
    expect(cohorts()).toEqual([
      { subject: null, members: docs },
      { subject: "matter", members: ["matter-a", "matter-b"] },
    ]);
  });
});

describe("screening organization cohorts by current discovery worth", () => {
  function evidence(ids: string[]) {
    for (const id of ids) {
      db.prepare(
        "INSERT INTO documents(id,source_id,content_hash,metadata) VALUES(?,?,?,'{}')",
      ).run(id, `source-${id}`, "v1");
      recordKnowledgeCoverage(
        db,
        {
          subjectId: id,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        1,
      );
    }
  }
  const coverage = () =>
    Object.fromEntries(
      db
        .prepare<[], { id: string; status: string }>(
          "SELECT subject_id AS id,status FROM knowledge_discovery_coverage WHERE phase='organization'",
        )
        .all()
        .map((row) => [row.id, row.status]),
    );

  it.each(["question version", "reply link"])(
    "keeps a terse reply when its question becomes reachable during screening (%s)",
    async (change) => {
      evidence(["reply", "blueprint"]);
      db.exec(`
        INSERT INTO documents(id,source_id,content_hash,metadata) VALUES('request','archive','v1','{}');
        UPDATE documents SET content='Yes.' WHERE id='reply';
      `);
      const repair = pendingQuestionRepair(db, now);
      if (change !== "question version") {
        expect(repair().meaningChanged).toBe(false);
        db.exec("UPDATE document_links SET target_doc_id=NULL");
      }
      worth.set("reply", 0);
      const gate = deps.writeGate["knowledge.gateOrganizationSources"];
      const commits = vi
        .spyOn(deps.writeGate, "knowledge.gateOrganizationSources")
        .mockImplementationOnce(async (input, at) => {
          expect(input.sourceVersions).toEqual({ reply: "v1" });
          if (change === "question version") expect(repair().meaningChanged).toBe(false);
          else db.exec("UPDATE document_links SET target_doc_id='request'");
          return gate(input, at);
        });
      expect(await organization.plan()).toBe(1);
      expect(commits).toHaveBeenCalledOnce();
      expect(cohorts()).toEqual([{ subject: null, members: ["blueprint", "reply"] }]);
      expect(coverage().reply).toBe("considered");
    },
  );

  it.each([
    "available",
    "combined limit",
    "anchor limit",
    "low anchor",
    "busy",
    "low companion",
  ] as const)("protects the new arrivals when a previous original might fit (%s)", async (mode) => {
    evidence(["early", "related", "new", "peer", "other"]);
    db.exec(`
        UPDATE documents SET content='A note about '||id;
        UPDATE documents SET title='Calibration SR-7281' WHERE id='related';
        UPDATE documents SET title='Result SR7281' WHERE id='new';
        INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
        VALUES('kb-early','cog-early','initial','routine','completed',1,1);`);
    db.prepare(
      `INSERT INTO knowledge_organization_cohorts(id,batch_id,input_fingerprint,policy_version,status,retry_at,created_at,updated_at,outcome_json)
        VALUES('ko-early','kb-early','originals',?,'completed',?,?,?,'{"outcome":"no_page"}')`,
    ).run(KNOWLEDGE_DISCOVERY_POLICY, now + DAY, now - DAY, now - DAY);
    for (const id of ["early", "related"])
      db.prepare("INSERT INTO knowledge_organization_members VALUES('ko-early',?,'v1')").run(id);
    if (mode === "combined limit") region("new", settings.knowledge.maxVisitedPerSeed - 3);
    if (mode === "anchor limit") region("new", settings.knowledge.maxVisitedPerSeed);
    if (mode === "low anchor") worth.set("new", 0);
    if (mode === "low companion") worth.set("related", 0);
    if (mode === "busy") {
      db.exec(`INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
          VALUES('kb-active','cog-active','busy','routine','running',1,1);
          INSERT INTO knowledge_batch_regions VALUES('kb-active','source:related');`);
    }
    expect(await organization.plan()).toBe(1);
    const expected =
      mode === "available"
        ? ["new", "other", "peer", "related"]
        : mode === "low anchor" || mode === "anchor limit"
          ? ["other", "peer"]
          : ["new", "other", "peer"];
    expect(cohorts()).toEqual([
      { subject: null, members: ["early", "related"] },
      { subject: null, members: expected },
    ]);
    expect(db.prepare("SELECT COUNT(*) n FROM knowledge_work").get()).toEqual({
      n: expected.length,
    });
    if (mode === "low anchor")
      expect(coverage()).toMatchObject({ new: "gated", related: "considered" });
  });

  it("withdraws low-worth members and starts the cohort with the rest, judging each once", async () => {
    // Invented routine status notifications across streams, and two sources worth organizing.
    const routine = ["parcel-scan", "uptime-recovered", "card-purchase"];
    evidence([...routine, "lease-signed", "lease-terms"]);
    for (const id of routine) worth.set(id, 0);
    expect(await organization.plan()).toBe(1);
    expect(cohorts()).toEqual([{ subject: null, members: ["lease-signed", "lease-terms"] }]);
    expect(coverage()).toMatchObject({
      "parcel-scan": "gated",
      "uptime-recovered": "gated",
      "card-purchase": "gated",
    });
    expect(logged()).toContainEqual(
      "Organization cohort screened: chronological, 3 of 5 source(s) withdrawn as low worth",
    );
    // Each judgement is in the ledger, once per member.
    expect(
      db
        .prepare(
          "SELECT node_id AS id,score FROM knowledge_decisions WHERE purpose='discovery' ORDER BY node_id",
        )
        .all(),
    ).toEqual(
      ["card-purchase", "lease-signed", "lease-terms", "parcel-scan", "uptime-recovered"].map(
        (id) => ({ id: `source:${id}`, score: routine.includes(id) ? 0 : 1 }),
      ),
    );
  });

  it("starts nothing when every selected member is low worth, and never selects them again", async () => {
    const routine = ["build-101", "build-102", "build-103"];
    evidence(routine);
    for (const id of routine) worth.set(id, 0);
    expect(await organization.plan()).toBe(0);
    expect(cohorts()).toEqual([]);
    expect(Object.values(coverage())).toEqual(["gated", "gated", "gated"]);
    now += DAY;
    expect(await organization.plan()).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_decisions").get()).toEqual({ n: 3 });
  });
});
