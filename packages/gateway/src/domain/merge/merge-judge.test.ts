// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLogger, type DecisionCapability, type DecisionRequest } from "@omnesis/core";
import { createDatabase } from "../../db.js";
import {
  applyMergeAdjudication,
  denyMergeCandidate,
  listAllMergeCandidates,
  upsertMergeCandidates,
} from "../../merge-candidates.js";
import {
  insertCognitionDecision,
  latestDecisionsForRecords,
  type CognitionDecisionRecord,
} from "../../brain/storage/decisions.js";
import { listMergeRules } from "../../people.js";
import {
  DEFAULT_MERGE_JUDGE_THRESHOLDS,
  MERGE_JUDGE_INDIVIDUALS_ID,
  MERGE_JUDGE_QUESTION_ID,
  MERGE_JUDGE_RUBRIC_VERSION,
  buildMergeJudgeRequest,
  listMergeJudgeWork,
  mergeJudgeVerdict,
  mergeJudgeWorkKey,
  resolveMergeJudgeThresholds,
  runMergeJudgePass,
  type MergeJudgeMode,
  type MergeJudgeThresholds,
  type MergeJudgeWork,
} from "./merge-judge.js";
import type Database from "better-sqlite3";

let tmpDir: string;
let db: Database.Database;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "omnesis-merge-judge-"));
  db = createDatabase(join(tmpDir, "test.db"));
});

afterEach(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

function makePerson(name: string, email: string, isSelf = false, ...otherNames: string[]): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, 'extracted', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
  ).run(id, name, isSelf ? 1 : 0);
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at) VALUES (?, ?, ?, 'email', '2026-01-01')`,
  ).run(randomUUID(), id, email);
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at, occurrence_count, is_primary)
     VALUES (?, ?, ?, 'name', '2026-01-01', 1, 1)`,
  ).run(randomUUID(), id, name);
  for (const other of otherNames)
    db.prepare(
      `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at, occurrence_count, is_primary)
       VALUES (?, ?, ?, 'name', '2026-01-01', 1, 0)`,
    ).run(randomUUID(), id, other);
  return id;
}

/** The person carrying an email address. */
const personWith = (email: string): string =>
  db
    .prepare<[string], { person_id: string }>(
      "SELECT person_id FROM person_aliases WHERE alias = ? AND alias_type = 'email'",
    )
    .get(email)!.person_id;

/** A pending candidate between two people's email addresses. */
function candidate(a: string, b: string): string {
  upsertMergeCandidates(db, [
    {
      sideA: { aliasType: "email", alias: a },
      sideB: { aliasType: "email", alias: b },
      personA: personWith(a),
      personB: personWith(b),
      score: 0.9,
      detectionKind: "name_token_overlap",
      matchedTokens: ["maya", "reeves"],
      matchStrength: 1.7,
    },
  ]);
  const row = listAllMergeCandidates(db, "pending").find((c) =>
    [c.sideA.alias, c.sideB.alias].includes(a),
  );
  if (!row) throw new Error("candidate not seeded");
  return row.id;
}

/** A decision model scoring each request by an address its evidence carries: [same person, both individuals]. */
function judge(scores: Record<string, readonly [number, number] | Error>) {
  const requests: DecisionRequest[] = [];
  const model: DecisionCapability = {
    modelId: "decision-scripted-v1",
    async decide(request) {
      requests.push(request);
      const state = String(request.state);
      const hit = Object.entries(scores).find(([marker]) => state.includes(marker));
      if (!hit) throw new Error("unscripted request");
      if (hit[1] instanceof Error) throw hit[1];
      return {
        model: "decision-scripted-v1",
        answers: {
          [MERGE_JUDGE_QUESTION_ID]: { type: "score", score: hit[1][0] },
          [MERGE_JUDGE_INDIVIDUALS_ID]: { type: "score", score: hit[1][1] },
        },
        inputTokens: 120,
      };
    },
    dispose() {},
  };
  return { model, requests };
}

function pass(
  mode: MergeJudgeMode,
  decision: DecisionCapability | null,
  shadowSeen = new Set<string>(),
  extra: {
    thresholds?: MergeJudgeThresholds;
    /** Runs between building the work and applying it, as a concurrent write would. */
    afterList?: (work: MergeJudgeWork[]) => void;
    recordDecision?: (record: CognitionDecisionRecord) => Promise<void>;
    clock?: () => number;
    maxPerPass?: number;
  } = {},
) {
  const spend: number[] = [];
  let n = 0;
  return {
    spend,
    run: () =>
      runMergeJudgePass({
        mode,
        decision,
        listWork: (limit, skip) => {
          const work = listMergeJudgeWork(db, limit, skip);
          extra.afterList?.(work);
          return Promise.resolve(work);
        },
        apply: (input) => Promise.resolve(applyMergeAdjudication(db, input)),
        recordSpend: (_model, tokens) => {
          spend.push(tokens);
          return Promise.resolve();
        },
        recordDecision:
          extra.recordDecision ??
          ((record) => Promise.resolve(insertCognitionDecision(db, record))),
        ...(extra.thresholds ? { thresholds: extra.thresholds } : {}),
        idGen: () => `t${++n}`,
        ...(extra.clock ? { clock: extra.clock } : {}),
        ...(extra.maxPerPass ? { maxPerPass: extra.maxPerPass } : {}),
        log: createLogger("test:merge-judge"),
        shadowSeen,
      }),
  };
}

/** Every merge-judge ledger row, oldest first. */
const ledger = () =>
  db
    .prepare<
      [],
      {
        record_id: string;
        lane: string;
        verdict: string;
        enforced: number;
        score: number | null;
        threshold: number;
        run_id: string | null;
        rubric_version: string;
        model_id: string | null;
        request_json: string | null;
        response_json: string | null;
        error: string | null;
      }
    >(
      `SELECT record_id, lane, verdict, enforced, score, threshold, run_id, rubric_version, model_id,
              request_json, response_json, error
         FROM cognition_decisions WHERE purpose = 'merge-judge' ORDER BY id`,
    )
    .all();

const status = (id: string) =>
  db
    .prepare<[string], { status: string; adjudication_verdict: string | null }>(
      "SELECT status, adjudication_verdict FROM merge_candidates WHERE id = ?",
    )
    .get(id)!;

describe("mergeJudgeVerdict", () => {
  test("two individuals merge on a clear same-person score and are dismissed on a clear different one", () => {
    expect(mergeJudgeVerdict(4, 1)).toBe("merge");
    expect(mergeJudgeVerdict(3, 0.8)).toBe("merge");
    expect(mergeJudgeVerdict(2.9, 1)).toBe("unsure");
    expect(mergeJudgeVerdict(1, 1)).toBe("unsure");
    expect(mergeJudgeVerdict(0.6, 1)).toBe("unsure");
    expect(mergeJudgeVerdict(0.5, 1)).toBe("distinct");
  });

  test("a side that is not a person is dismissed, however alike they look", () => {
    expect(mergeJudgeVerdict(3.6, 0.05)).toBe("distinct");
    expect(mergeJudgeVerdict(3.6, 0.1)).toBe("distinct");
    // Not clearly individuals, not clearly not: neither merged nor dismissed.
    expect(mergeJudgeVerdict(3.6, 0.3)).toBe("unsure");
    expect(mergeJudgeVerdict(0.8, 0.29)).toBe("unsure");
  });
});

describe("buildMergeJudgeRequest", () => {
  test("asks whether both sides are people, and whether they are the same one", () => {
    const request = buildMergeJudgeRequest("evidence text");
    expect(request.state).toBe("evidence text");
    const same = request.questions[MERGE_JUDGE_QUESTION_ID];
    const individuals = request.questions[MERGE_JUDGE_INDIVIDUALS_ID];
    expect(same?.type === "score" && same.criteria).toHaveLength(5);
    expect(individuals?.type === "score" && individuals.criteria).toHaveLength(2);
  });
});

describe("runMergeJudgePass", () => {
  test("enforce merges the same person, dismisses different people and leaves the rest", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    makePerson("Alex Chen", "alex.chen@northstar.example");
    makePerson("Alex Rivera", "alex.rivera@northstar.example");
    makePerson("Jamie Lopez", "jamie@example.com");
    makePerson("Jamie Lopez", "jlopez@example.org");
    const same = candidate("maya.reeves@example.com", "mreeves@example.org");
    const different = candidate("alex.chen@northstar.example", "alex.rivera@northstar.example");
    const unclear = candidate("jamie@example.com", "jlopez@example.org");
    const { model, requests } = judge({
      mreeves: [3.9, 0.95],
      "alex.rivera": [0.2, 0.9],
      jlopez: [2, 0.9],
    });

    const { run, spend } = pass("enforce", model);
    const res = await run();

    expect(res).toMatchObject({ judged: 3, merge: 1, distinct: 1, unsure: 1, unavailable: 0 });
    expect(requests).toHaveLength(3);
    expect(spend).toEqual([120, 120, 120]);
    expect(status(same).status).toBe("accepted");
    expect(status(different).status).toBe("denied");
    expect(status(unclear)).toEqual({ status: "pending", adjudication_verdict: "unsure" });
    const rule = listMergeRules(db, { active: true });
    expect(rule).toHaveLength(1);
    expect(rule[0]!.kind).toBe("system");
    expect(rule[0]!.reason).toContain("decision-scripted-v1 judged these to be the same person");

    // A judged candidate is not asked again while its evidence stands.
    expect((await run()).judged).toBe(0);
    expect(requests).toHaveLength(3);
  });

  test("a person and their newsletter sender are dismissed, however alike they score", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "news@example.org");
    const id = candidate("maya.reeves@example.com", "news@example.org");
    const { model } = judge({ "news@": [3.6, 0.1] });

    expect((await pass("enforce", model).run()).distinct).toBe(1);
    expect(status(id).status).toBe("denied");
    expect(listMergeRules(db, { active: true })).toHaveLength(0);
  });

  test("shadow asks and changes nothing, and does not ask the same evidence twice", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model, requests } = judge({ mreeves: [4, 1] });
    const seen = new Set<string>();

    expect((await pass("shadow", model, seen).run()).merge).toBe(1);
    expect(status(id)).toEqual({ status: "pending", adjudication_verdict: null });
    expect(listMergeRules(db, { active: true })).toHaveLength(0);
    await pass("shadow", model, seen).run();
    expect(requests).toHaveLength(1);
  });

  test("an unanswered judgement leaves the candidate pending and due", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model } = judge({ mreeves: new Error("503") });

    const res = await pass("enforce", model).run();

    expect(res).toMatchObject({ judged: 0, unavailable: 1 });
    expect(status(id)).toEqual({ status: "pending", adjudication_verdict: null });
  });

  test("never judges a candidate that touches self, and does nothing when off or unassigned", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com", true);
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model, requests } = judge({ mreeves: [4, 1] });

    expect((await pass("enforce", model).run()).judged).toBe(0);
    expect((await pass("off", model).run()).judged).toBe(0);
    expect((await pass("enforce", null).run()).judged).toBe(0);
    expect(requests).toHaveLength(0);
    expect(status(id).status).toBe("pending");
  });
});

describe("thresholds", () => {
  test("default to the tuned cut points, and each configured one replaces only itself", () => {
    expect(DEFAULT_MERGE_JUDGE_THRESHOLDS).toEqual({
      samePersonMergeAt: 3,
      samePersonDismissAt: 0.5,
      individualsMergeAt: 0.8,
      individualsDismissAt: 0.1,
    });
    expect(resolveMergeJudgeThresholds(undefined)).toEqual(DEFAULT_MERGE_JUDGE_THRESHOLDS);
    expect(resolveMergeJudgeThresholds({ samePersonMergeAt: 3.5 })).toEqual({
      ...DEFAULT_MERGE_JUDGE_THRESHOLDS,
      samePersonMergeAt: 3.5,
    });
  });

  test("each cut point decides its own side, at and either side of it", () => {
    const t: MergeJudgeThresholds = {
      samePersonMergeAt: 3.5,
      samePersonDismissAt: 1,
      individualsMergeAt: 0.9,
      individualsDismissAt: 0.2,
    };
    // samePersonMergeAt
    expect(mergeJudgeVerdict(3.5, 1, t)).toBe("merge");
    expect(mergeJudgeVerdict(3.49, 1, t)).toBe("unsure");
    // individualsMergeAt
    expect(mergeJudgeVerdict(4, 0.9, t)).toBe("merge");
    expect(mergeJudgeVerdict(4, 0.89, t)).toBe("unsure");
    // samePersonDismissAt
    expect(mergeJudgeVerdict(1, 1, t)).toBe("distinct");
    expect(mergeJudgeVerdict(1.01, 1, t)).toBe("unsure");
    // individualsDismissAt
    expect(mergeJudgeVerdict(4, 0.2, t)).toBe("distinct");
    expect(mergeJudgeVerdict(4, 0.21, t)).toBe("unsure");
  });

  test("a pass judges with the thresholds it is given", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model } = judge({ mreeves: [3.2, 0.95] });
    const strict = { ...DEFAULT_MERGE_JUDGE_THRESHOLDS, samePersonMergeAt: 3.5 };

    expect((await pass("enforce", model, new Set(), { thresholds: strict }).run()).unsure).toBe(1);
    expect(status(id)).toEqual({ status: "pending", adjudication_verdict: "unsure" });
    expect(ledger()[0]).toMatchObject({ lane: "unsure", threshold: 3.5 });
  });
});

describe("the decision ledger", () => {
  test("enforce writes one row per outcome, keyed to the candidate and naming no run", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    makePerson("Alex Chen", "alex.chen@northstar.example");
    makePerson("Alex Rivera", "alex.rivera@northstar.example");
    makePerson("Jamie Lopez", "jamie@example.com");
    makePerson("Jamie Lopez", "jlopez@example.org");
    makePerson("Sam Okafor", "sam@example.com");
    makePerson("Sam Okafor", "sokafor@example.org");
    const same = candidate("maya.reeves@example.com", "mreeves@example.org");
    const different = candidate("alex.chen@northstar.example", "alex.rivera@northstar.example");
    const unclear = candidate("jamie@example.com", "jlopez@example.org");
    const silent = candidate("sam@example.com", "sokafor@example.org");
    const { model } = judge({
      mreeves: [3.9, 0.95],
      "alex.rivera": [0.2, 0.9],
      jlopez: [2, 0.9],
      sokafor: new Error("503 from the decision server"),
    });

    const enforce = pass("enforce", model);
    await enforce.run();

    const rows = new Map(ledger().map((row) => [row.record_id, row]));
    expect(rows.get(same)).toMatchObject({
      lane: "merge",
      verdict: "pass",
      enforced: 1,
      score: 3.9,
      threshold: 3,
      run_id: null,
      rubric_version: MERGE_JUDGE_RUBRIC_VERSION,
      model_id: "decision-scripted-v1",
      error: null,
    });
    expect(rows.get(same)!.request_json).toContain("mreeves@example.org");
    expect(JSON.parse(rows.get(same)!.response_json!).answers[MERGE_JUDGE_INDIVIDUALS_ID]).toEqual({
      type: "score",
      score: 0.95,
    });
    expect(rows.get(different)).toMatchObject({ lane: "distinct", verdict: "pass", score: 0.2 });
    expect(rows.get(unclear)).toMatchObject({ lane: "unsure", verdict: "pass", score: 2 });
    expect(rows.get(silent)).toMatchObject({
      lane: "unavailable",
      verdict: "unavailable",
      score: null,
      model_id: null,
      response_json: null,
    });
    expect(rows.get(silent)!.error).toContain("503 from the decision server");
    expect(rows.size).toBe(4);
    // The unanswered candidate stays due and is asked again on the next pass.
    expect(status(silent)).toEqual({ status: "pending", adjudication_verdict: null });
    await enforce.run();
    expect(ledger().filter((row) => row.record_id === silent)).toHaveLength(2);
    // The newest verdict per candidate is what the merge views read.
    expect(latestDecisionsForRecords(db, "merge-judge", [same, silent]).get(same)).toMatchObject({
      lane: "merge",
      enforced: true,
      inputInspection: true,
    });
  });

  test("a reply missing the both-individuals answer is unavailable, not a verdict", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const model: DecisionCapability = {
      modelId: "decision-scripted-v1",
      decide: () =>
        Promise.resolve({
          model: "decision-scripted-v1",
          answers: { [MERGE_JUDGE_QUESTION_ID]: { type: "score", score: 4 } },
          inputTokens: 80,
        }),
      dispose() {},
    };
    const { run, spend } = pass("enforce", model);

    expect(await run()).toMatchObject({ judged: 0, unavailable: 1 });
    expect(spend).toEqual([80]);
    expect(status(id).status).toBe("pending");
    expect(ledger()[0]).toMatchObject({ lane: "unavailable", verdict: "unavailable" });
  });

  test("shadow records what it would do, as not enforced, and changes nothing", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    makePerson("Alex Chen", "alex.chen@northstar.example");
    makePerson("Alex Rivera", "alex.rivera@northstar.example");
    const same = candidate("maya.reeves@example.com", "mreeves@example.org");
    const different = candidate("alex.chen@northstar.example", "alex.rivera@northstar.example");
    const { model } = judge({ mreeves: [4, 1], "alex.rivera": [0, 1] });

    await pass("shadow", model).run();

    expect(
      ledger()
        .map((row) => [row.record_id, row.lane, row.enforced])
        .sort(),
    ).toEqual(
      [
        [same, "merge", 0],
        [different, "distinct", 0],
      ].sort(),
    );
    expect(status(same)).toEqual({ status: "pending", adjudication_verdict: null });
    expect(status(different)).toEqual({ status: "pending", adjudication_verdict: null });
  });

  test("a merge the shared-mailbox guard refuses stays pending, recorded as held", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    // One mailbox that several people of one family write from.
    makePerson("Maya Bond", "bonds@example.org", false, "David Bond", "Nora Bond");
    const id = candidate("maya.reeves@example.com", "bonds@example.org");
    const { model } = judge({ "bonds@": [3.8, 0.9] });

    expect((await pass("enforce", model).run()).merge).toBe(1);
    expect(status(id)).toEqual({ status: "pending", adjudication_verdict: "merge" });
    expect(listMergeRules(db, { active: true })).toHaveLength(0);
    expect(ledger()[0]).toMatchObject({ record_id: id, lane: "merge-held" });
  });

  test("a merge whose side resolved to someone else since the evidence was read is held", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model } = judge({ mreeves: [4, 1] });
    const drift = () => {
      const other = makePerson("Morgan Reeves", "morgan.reeves@example.net");
      db.prepare(
        `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at) VALUES (?, ?, 'mreeves@example.org', 'email', '2026-01-02')`,
      ).run(randomUUID(), other);
    };

    await pass("enforce", model, new Set(), { afterList: drift }).run();

    expect(status(id).status).toBe("pending");
    expect(listMergeRules(db, { active: true })).toHaveLength(0);
    expect(ledger()[0]).toMatchObject({ lane: "merge-held" });
  });

  test("self is never merged, even when it becomes self after the evidence was read", async () => {
    const a = makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    const id = candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model } = judge({ mreeves: [4, 1] });
    const becomeSelf = () => db.prepare("UPDATE people SET is_self = 1 WHERE id = ?").run(a);

    await pass("enforce", model, new Set(), { afterList: becomeSelf }).run();

    expect(status(id).status).toBe("pending");
    expect(listMergeRules(db, { active: true })).toHaveLength(0);
    expect(ledger()[0]).toMatchObject({ lane: "merge-held" });
  });

  test("a dismissal that lands after the operator settled the candidate is recorded as not applied", async () => {
    makePerson("Alex Chen", "alex.chen@northstar.example");
    makePerson("Alex Rivera", "alex.rivera@northstar.example");
    const id = candidate("alex.chen@northstar.example", "alex.rivera@northstar.example");
    const { model } = judge({ "alex.rivera": [0, 1] });

    await pass("enforce", model, new Set(), {
      afterList: () => denyMergeCandidate(db, id),
    }).run();

    expect(ledger()[0]).toMatchObject({ lane: "distinct-held" });
  });

  test("an unsure verdict on a candidate settled meanwhile is still recorded as unsure", async () => {
    makePerson("Jamie Lopez", "jamie@example.com");
    makePerson("Jamie Lopez", "jlopez@example.org");
    const id = candidate("jamie@example.com", "jlopez@example.org");
    const { model } = judge({ jlopez: [2, 1] });

    await pass("enforce", model, new Set(), {
      afterList: () => denyMergeCandidate(db, id),
    }).run();

    expect(ledger()[0]).toMatchObject({ lane: "unsure" });
  });

  test("a ledger write that fails leaves the verdict applied", async () => {
    makePerson("Alex Chen", "alex.chen@northstar.example");
    makePerson("Alex Rivera", "alex.rivera@northstar.example");
    makePerson("Jamie Lopez", "jamie@example.com");
    makePerson("Jamie Lopez", "jlopez@example.org");
    const different = candidate("alex.chen@northstar.example", "alex.rivera@northstar.example");
    const unclear = candidate("jamie@example.com", "jlopez@example.org");
    const { model } = judge({ "alex.rivera": [0, 1], jlopez: [2, 1] });
    const failures: unknown[] = [new Error("writer closed"), "writer closed"];

    await pass("enforce", model, new Set(), {
      recordDecision: () => Promise.reject(failures.shift()),
    }).run();

    expect(failures).toEqual([]);
    expect(status(different).status).toBe("denied");
    expect(status(unclear)).toEqual({ status: "pending", adjudication_verdict: "unsure" });
    expect(ledger()).toHaveLength(0);
  });
});

describe("which candidates a pass takes", () => {
  test("at most its cap, oldest evidence first, stamped with the pass's clock", async () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    makePerson("Jamie Lopez", "jamie@example.com");
    makePerson("Jamie Lopez", "jlopez@example.org");
    candidate("maya.reeves@example.com", "mreeves@example.org");
    candidate("jamie@example.com", "jlopez@example.org");
    const { model, requests } = judge({ mreeves: [2, 1], jlopez: [2, 1] });

    await pass("enforce", model, new Set(), {
      maxPerPass: 1,
      clock: () => 1_790_000_000_000,
    }).run();

    expect(requests).toHaveLength(1);
    expect(
      db
        .prepare("SELECT created_at AS at FROM cognition_decisions WHERE purpose = 'merge-judge'")
        .all(),
    ).toEqual([{ at: 1_790_000_000_000 }]);
  });

  test("a pair whose two sides are already one person is not asked about", async () => {
    const one = makePerson("Maya Reeves", "maya.reeves@example.com");
    db.prepare(
      `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at) VALUES (?, ?, 'mreeves@example.org', 'email', '2026-01-01')`,
    ).run(randomUUID(), one);
    candidate("maya.reeves@example.com", "mreeves@example.org");
    const { model, requests } = judge({ mreeves: [4, 1] });

    expect((await pass("enforce", model).run()).judged).toBe(0);
    expect(requests).toHaveLength(0);
  });

  test("evidence a shadow judge has seen is passed over before any pack is built", () => {
    makePerson("Maya Reeves", "maya.reeves@example.com");
    makePerson("Maya Reeves", "mreeves@example.org");
    candidate("maya.reeves@example.com", "mreeves@example.org");
    const [work] = listMergeJudgeWork(db, 25);

    expect(
      listMergeJudgeWork(db, 25, [mergeJudgeWorkKey(work!.candidateId, work!.evidenceFingerprint)]),
    ).toEqual([]);
    expect(
      listMergeJudgeWork(db, 25, [mergeJudgeWorkKey(work!.candidateId, "older evidence")]),
    ).toHaveLength(1);
  });
});
