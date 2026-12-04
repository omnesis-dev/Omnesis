// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The merge judge's verdicts where the operator reviews merges: each candidate
 * on the merge-candidate list, and each rule on the merge-rules list, carries
 * the judge's newest ledger row for its decision card, and the people route
 * serves that row's request and answer — and no other decision's.
 *
 * All names, addresses and models are invented.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  createLogger,
  SCOPE_ADMIN,
  type DecisionCapability,
  type DeviceId,
  type TokenId,
} from "@omnesis/core";
import { createDatabase } from "../../db.js";
import {
  applyMergeAdjudication,
  computeEnrichedMergeCandidates,
  listAllMergeCandidates,
  upsertMergeCandidates,
} from "../../merge-candidates.js";
import { insertCognitionDecision } from "../../brain/storage/decisions.js";
import { PersonService } from "../../http/services/PersonService.js";
import { HttpError, errorResponse } from "../../http/errors.js";
import { strictRoute } from "../../http/scope.js";
import { mountPeopleRoutes } from "../../http/routes/people.js";
import { listMergeRuleGroups } from "./rule-groups.js";
import { listMergeJudgeWork, runMergeJudgePass } from "./merge-judge.js";
import type { AppEnv } from "../../http/routes/types.js";
import type { WriteGate } from "../../write-gate.js";
import type Database from "better-sqlite3";

let tmpDir: string;
let db: Database.Database;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "omnesis-merge-judge-views-"));
  db = createDatabase(join(tmpDir, "test.db"));
});

afterEach(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

function makePerson(name: string, email: string): void {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, 'extracted', 0, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
  ).run(id, name);
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at) VALUES (?, ?, ?, 'email', '2026-01-01')`,
  ).run(randomUUID(), id, email);
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at, occurrence_count, is_primary)
     VALUES (?, ?, ?, 'name', '2026-01-01', 1, 1)`,
  ).run(randomUUID(), id, name);
}

/** The person carrying an email address. */
const personWith = (email: string): string =>
  db
    .prepare<[string], { person_id: string }>(
      "SELECT person_id FROM person_aliases WHERE alias = ? AND alias_type = 'email'",
    )
    .get(email)!.person_id;

function candidate(a: string, b: string, tokens: string[]): string {
  upsertMergeCandidates(db, [
    {
      sideA: { aliasType: "email", alias: a },
      sideB: { aliasType: "email", alias: b },
      personA: personWith(a),
      personB: personWith(b),
      score: 0.9,
      detectionKind: "name_token_overlap",
      matchedTokens: tokens,
      matchStrength: 1.7,
    },
  ]);
  return listAllMergeCandidates(db, "pending").find((c) =>
    [c.sideA.alias, c.sideB.alias].includes(a),
  )!.id;
}

/** Scores by an address in the evidence: [same person, both individuals]. */
function scripted(scores: Record<string, readonly [number, number]>): DecisionCapability {
  return {
    modelId: "decision-scripted-v1",
    decide(request) {
      const state = String(request.state);
      const [, [same, individuals]] = Object.entries(scores).find(([m]) => state.includes(m))!;
      return Promise.resolve({
        model: "decision-scripted-v1",
        answers: {
          samePerson: { type: "score", score: same },
          individuals: { type: "score", score: individuals },
        },
        inputTokens: 100,
      });
    },
    dispose() {},
  };
}

async function judgeAll(decision: DecisionCapability): Promise<void> {
  let n = 0;
  await runMergeJudgePass({
    mode: "enforce",
    decision,
    listWork: (limit, skip) => Promise.resolve(listMergeJudgeWork(db, limit, skip)),
    apply: (input) => Promise.resolve(applyMergeAdjudication(db, input)),
    recordSpend: () => Promise.resolve(),
    recordDecision: (record) => Promise.resolve(insertCognitionDecision(db, record)),
    idGen: () => `view${++n}`,
    log: createLogger("test:merge-judge-views"),
    shadowSeen: new Set(),
  });
}

function seedThree() {
  makePerson("Dana Whitfield", "dana@example.com");
  makePerson("Dana Whitfield", "dwhitfield@example.org");
  makePerson("Rowan Pike", "rowan.pike@harbor.example");
  makePerson("Rowan Ellis", "rowan.ellis@harbor.example");
  makePerson("Theo Marsh", "theo@example.com");
  makePerson("Theo Marsh", "tmarsh@example.net");
  return {
    same: candidate("dana@example.com", "dwhitfield@example.org", ["dana", "whitfield"]),
    different: candidate("rowan.pike@harbor.example", "rowan.ellis@harbor.example", ["rowan"]),
    unclear: candidate("theo@example.com", "tmarsh@example.net", ["theo", "marsh"]),
  };
}

const ADMIN_APP = (service: PersonService) => {
  const app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    c.set("auth", {
      authMethod: "bearer",
      deviceId: "device_test" as DeviceId,
      tokenId: "token_test" as TokenId,
      scopes: [SCOPE_ADMIN],
    });
    await next();
  });
  mountPeopleRoutes(strictRoute(app), { personService: service });
  return app;
};

describe("the merge views carry the judge's verdicts", () => {
  test("pending and dismissed candidates carry their newest judgement; an unjudged one carries none", async () => {
    const { same, different, unclear } = seedThree();
    makePerson("Ivy Chen", "ivy@example.com");
    makePerson("Ivy Chen", "ichen@example.org");
    const unjudged = candidate("ivy@example.com", "ichen@example.org", ["ivy", "chen"]);
    await judgeAll(
      scripted({ dwhitfield: [3.9, 0.95], "rowan.ellis": [0.1, 0.95], tmarsh: [2, 0.95] }),
    );
    // A candidate the judge has not reached yet.
    db.prepare("DELETE FROM cognition_decisions WHERE record_id = ?").run(unjudged);

    const pending = computeEnrichedMergeCandidates(db, { status: "pending", limit: 50 });
    const byId = new Map(pending.candidates.map((c) => [c.id, c]));
    expect(byId.get(unclear)!.judgement).toMatchObject({
      purpose: "merge-judge",
      lane: "unsure",
      recordId: unclear,
      enforced: true,
      kind: "legacy",
      inputInspection: true,
    });
    expect(byId.get(unjudged)!.judgement).toBeNull();
    expect(byId.has(same)).toBe(false);

    const denied = computeEnrichedMergeCandidates(db, {
      status: "denied",
      limit: 50,
      clusterLimit: 10,
    });
    expect(denied.candidates.map((c) => [c.id, c.judgement?.lane])).toEqual([
      [different, "distinct"],
    ]);
  });

  test("a rule the judge created carries its judgement, and a hand-made rule does not", async () => {
    const { same } = seedThree();
    await judgeAll(
      scripted({ dwhitfield: [3.9, 0.95], "rowan.ellis": [0.1, 0.95], tmarsh: [2, 1] }),
    );
    const ruleId = db
      .prepare<[string], { rule_id: string }>("SELECT rule_id FROM merge_candidates WHERE id = ?")
      .get(same)!.rule_id;
    db.prepare(
      `INSERT INTO merge_rules (id, side_a_alias_type, side_a_alias, side_b_alias_type, side_b_alias,
         winner_side, kind, active, reason, created_by, created_at)
       VALUES ('rule_hand', 'email', 'theo@example.com', 'email', 'tmarsh@example.net', 'a', 'user', 1,
         'same person, two inboxes', NULL, '2026-01-02T00:00:00.000Z')`,
    ).run();

    const sources = listMergeRuleGroups(db, { limit: 10 }).items.flatMap((g) => g.sources);
    const judged = sources.find((s) => s.ruleId === ruleId)!;
    expect(judged.judgement).toMatchObject({ lane: "merge", recordId: same, score: 3.9 });
    expect(judged.reason).toContain("decision-scripted-v1 judged these to be the same person");
    expect(sources.find((s) => s.ruleId === "rule_hand")!.judgement).toBeNull();
  });

  test("the people route serves a merge-judge row's request and answer, and nothing else", async () => {
    const { unclear } = seedThree();
    await judgeAll(
      scripted({ dwhitfield: [3.9, 0.95], "rowan.ellis": [0.1, 0.95], tmarsh: [2, 1] }),
    );
    const id = db
      .prepare<[string], { id: string }>("SELECT id FROM cognition_decisions WHERE record_id = ?")
      .get(unclear)!.id;
    db.prepare(
      `INSERT INTO cognition_decisions (id, purpose, lane, rubric_version, requested_model_id, threshold, verdict, created_at, request_json)
       VALUES ('dec_route', 'find-route', 'direct', 'find-route-v1', 'decision-scripted-v1', 0, 'pass', 1, '{"state":"a private query"}')`,
    ).run();
    const app = ADMIN_APP(new PersonService(db, {} as WriteGate));

    const ok = await app.request(`/people/merge-judge/decisions/${id}`);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      input: { availability: string };
      retained: { request: { state: string }; response: { answers: Record<string, unknown> } };
    };
    expect(body.input.availability).toBe("unavailable");
    expect(body.retained.request.state).toContain("tmarsh@example.net");
    expect(Object.keys(body.retained.response.answers).sort()).toEqual([
      "individuals",
      "samePerson",
    ]);

    expect((await app.request("/people/merge-judge/decisions/dec_route")).status).toBe(404);
    expect((await app.request("/people/merge-judge/decisions/dec_missing")).status).toBe(404);

    // Past retention the text is gone; the route says so instead of inventing it.
    db.prepare("UPDATE cognition_decisions SET request_json = NULL, response_json = NULL").run();
    const stripped = (await (await app.request(`/people/merge-judge/decisions/${id}`)).json()) as {
      retained?: unknown;
    };
    expect(stripped.retained).toBeUndefined();
  });
});
