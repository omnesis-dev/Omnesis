// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { SyntheticE2EHarness } from "./synth-harness.js";
import {
  DECISION_SERVER_MODEL_ID,
  startDecisionServer,
  type DecisionServer,
  type DecisionPolicyReply,
  type DecisionServerRequest,
} from "./brain-bench/decision-server.js";
import { MERGE_JUDGE_PAIRS, type MergeJudgePair, type PairPerson } from "./merge-judge-pairs.js";

/**
 * The merge judge end to end: a spawned gateway, the production decision
 * client and a scripted TypeSafe server answering both of the judge's
 * questions for an invented set of merge candidates (`merge-judge-pairs.ts`).
 *
 * - off: nothing is asked and nothing changes;
 * - shadow: every candidate but the owner's is asked about once, each answer
 *   lands in the decision ledger as not enforced, and no candidate moves;
 * - enforce: the same person becomes an undoable system merge rule naming the
 *   model, clear non-matches (different people, rooms, role mailboxes, platform
 *   senders) are dismissed, the rest stay for the owner — an unsure answer, a
 *   merge the shared-mailbox guard holds back, an unanswered call — and every
 *   judgement is a ledger row the merge views serve to the decision card.
 *
 * Candidates are written straight into the database: the detector's own
 * proposals depend on corpus statistics this suite is not about. The detector
 * runs once before they are written, so its next tick (minutes away) cannot
 * reconcile them away mid-test.
 */

type Db = InstanceType<typeof Database>;

const JUDGE = "backfill.mergeJudge";

function answerFor(state: string): MergeJudgePair | undefined {
  // The evidence pack quotes both sides' addresses; side B's is unique per pair.
  return MERGE_JUDGE_PAIRS.find((pair) => state.includes(pair.b.email));
}

function insertPerson(db: Db, person: PairPerson): void {
  const id = randomUUID();
  const now = "2026-09-01T00:00:00.000Z";
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, 'extracted', ?, ?, ?, ?, ?)`,
  ).run(id, person.name ?? person.email, person.self ? 1 : 0, now, now, now, now);
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at) VALUES (?, ?, ?, 'email', ?)`,
  ).run(randomUUID(), id, person.email, now);
  for (const [i, name] of [person.name, ...(person.otherNames ?? [])].entries()) {
    if (name === null) continue;
    db.prepare(
      `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at, occurrence_count, is_primary)
       VALUES (?, ?, ?, 'name', ?, 1, ?)`,
    ).run(randomUUID(), id, name, now, i === 0 ? 1 : 0);
  }
}

function seed(dbPath: string): Map<string, string> {
  const db = new Database(dbPath);
  db.pragma("busy_timeout = 10000");
  const ids = new Map<string, string>();
  try {
    db.transaction(() => {
      for (const pair of MERGE_JUDGE_PAIRS) {
        insertPerson(db, pair.a);
        insertPerson(db, pair.b);
        const id = `mc_${pair.key}`;
        db.prepare(
          `INSERT INTO merge_candidates (id, side_a_alias_type, side_a_alias, side_b_alias_type, side_b_alias,
             score, detection_kind, matched_tokens, match_strength, status, detected_at)
           VALUES (?, 'email', ?, 'email', ?, 0.9, 'name_token_overlap', ?, 1.6, 'pending', ?)`,
        ).run(
          id,
          pair.a.email,
          pair.b.email,
          JSON.stringify(pair.matchedTokens),
          "2026-09-02T00:00:00.000Z",
        );
        ids.set(pair.key, id);
      }
    })();
  } finally {
    db.close();
  }
  return ids;
}

interface CandidateState {
  status: string;
  adjudication_verdict: string | null;
  rule_id: string | null;
}

interface LedgerRow {
  id: string;
  record_id: string;
  lane: string;
  verdict: string;
  enforced: number;
  score: number | null;
  threshold: number;
  run_id: string | null;
  requested_model_id: string;
  model_id: string | null;
}

describe("merge judge — the decision model settles merge candidates", () => {
  let harness: SyntheticE2EHarness;
  let decision: DecisionServer;
  let ids: Map<string, string>;
  let db: Db;

  const candidate = (key: string): CandidateState =>
    db
      .prepare<[string], CandidateState>(
        "SELECT status, adjudication_verdict, rule_id FROM merge_candidates WHERE id = ?",
      )
      .get(ids.get(key)!)!;
  const ledger = (): LedgerRow[] =>
    db
      .prepare<[], LedgerRow>(
        `SELECT id, record_id, lane, verdict, enforced, score, threshold, run_id, requested_model_id, model_id
           FROM cognition_decisions WHERE purpose = 'merge-judge' AND record_id LIKE 'mc\\_%' ESCAPE '\\'
          ORDER BY created_at, id`,
      )
      .all();
  const askedAbout = () =>
    decision.calls
      .map((call) => answerFor(String(call.request.state))?.key)
      .filter((key): key is string => key !== undefined);
  const setMode = (judge: "off" | "shadow" | "enforce") =>
    harness.gatewayJson("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ gateway: { backfill: { mergeCandidates: { judge } } } }),
    });
  const runJudge = () =>
    harness.gatewayJson(`/admin/background/run/${JUDGE}?timeoutMs=110000`, {
      method: "POST",
      signal: AbortSignal.timeout(115_000),
    });

  beforeAll(async () => {
    decision = await startDecisionServer({
      acceptKeyless: true,
      inputTokens: 240,
      policy: (request: DecisionServerRequest): DecisionPolicyReply => {
        const pair = answerFor(String(request.state));
        if (pair?.answer === "outage") return { httpError: 422, message: "scripted refusal" };
        // A pair from the universe's own cast: neither merge nor dismiss.
        const [same, individuals] = pair?.answer ?? [2, 0.9];
        return {
          samePerson: { type: "score", score: same },
          individuals: { type: "score", score: individuals },
        };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "synthetic",
      universe: "e2e-minimal",
      extraGatewayEnv: { OMNESIS_TYPESAFE_API_KEY: "", TYPESAFE_API_KEY: "" },
      extraInference: {
        typesafeUrl: decision.endpoint,
        assignments: { decision: `typesafe/${DECISION_SERVER_MODEL_ID}` },
      },
      extraGatewayConfig: { gateway: { backfill: { mergeCandidates: { judge: "off" } } } },
    });
    await harness.start();
    await harness.syncAllSources();
    await harness.gatewayJson(
      "/admin/background/run/backfill.mergeCandidatesDetect?timeoutMs=110000",
      { method: "POST", signal: AbortSignal.timeout(115_000) },
    );
    ids = seed(harness.getDbPath());
    db = new Database(harness.getDbPath(), { readonly: true });
  }, 240_000);

  afterAll(async () => {
    db?.close();
    await harness?.destroy();
    await decision?.close();
  }, 15_000);

  test("off asks nothing and changes nothing", async () => {
    await runJudge();

    expect(decision.calls).toHaveLength(0);
    expect(ledger()).toEqual([]);
    for (const pair of MERGE_JUDGE_PAIRS)
      expect(candidate(pair.key)).toEqual({
        status: "pending",
        adjudication_verdict: null,
        rule_id: null,
      });
  }, 120_000);

  test("shadow asks about every candidate but the owner's, records each answer, and changes nothing", async () => {
    await setMode("shadow");
    await runJudge();

    const judged = MERGE_JUDGE_PAIRS.filter((pair) => pair.lane !== null).map((pair) => pair.key);
    expect([...new Set(askedAbout())].sort()).toEqual([...judged].sort());
    const rows = ledger();
    expect(rows.map((row) => row.record_id).sort()).toEqual(
      judged.map((key) => ids.get(key)).sort(),
    );
    for (const row of rows) {
      expect(row.enforced).toBe(0);
      expect(row.run_id).toBeNull();
      expect(row.requested_model_id).toBe(DECISION_SERVER_MODEL_ID);
    }
    for (const pair of MERGE_JUDGE_PAIRS)
      expect(candidate(pair.key)).toEqual({
        status: "pending",
        adjudication_verdict: null,
        rule_id: null,
      });

    // Evidence it has already judged is not asked about again in shadow.
    const calls = decision.calls.length;
    await runJudge();
    expect(decision.calls.length - calls).toBe(
      // Only the unanswered pair is still due.
      1,
    );
  }, 120_000);

  test("enforce merges, dismisses and leaves each pair as the fixture says, with a ledger row each", async () => {
    await setMode("enforce");
    const before = new Set(ledger().map((row) => row.id));
    await runJudge();

    const rows = ledger().filter((row) => !before.has(row.id));
    for (const pair of MERGE_JUDGE_PAIRS) {
      const state = candidate(pair.key);
      const status = { merged: "accepted", dismissed: "denied", pending: "pending" }[pair.outcome];
      expect(state.status, pair.what).toBe(status);
      const row = rows.find((r) => r.record_id === ids.get(pair.key));
      if (pair.lane === null) {
        expect(row, pair.what).toBeUndefined();
        continue;
      }
      expect(row, pair.what).toMatchObject({ lane: pair.lane, enforced: 1 });
      if (pair.lane === "unavailable") {
        expect(row!.verdict).toBe("unavailable");
        expect(row!.model_id).toBeNull();
      } else {
        expect(row!.verdict).toBe("pass");
        expect(row!.score).toBe((pair.answer as readonly [number, number])[0]);
        expect(row!.threshold).toBe(3);
      }
    }

    // A merge is a system rule naming the model, and it can be undone.
    const merged = candidate("work-and-personal");
    const rule = db
      .prepare<[string], { kind: string; active: number; reason: string; created_by: string }>(
        "SELECT kind, active, reason, created_by FROM merge_rules WHERE id = ?",
      )
      .get(merged.rule_id!)!;
    expect(rule).toMatchObject({ kind: "system", active: 1 });
    expect(rule.reason).toContain(`judged these to be the same person`);
    expect(rule.created_by).toMatch(/^merge-judge:/);

    // The judge's tokens are recorded as its own spend.
    const spend = db
      .prepare<[], { prompt_tokens: number }>(
        "SELECT SUM(prompt_tokens) AS prompt_tokens FROM cognition_spend WHERE mechanism = 'merge-judge'",
      )
      .get()!;
    expect(spend.prompt_tokens).toBeGreaterThan(0);

    // The merge views carry each verdict for its decision card, and the
    // people route serves the request and answer behind it.
    const pending = await harness.gatewayJson<{
      items: Array<{ id: string; judgement: { id: string; lane: string } | null }>;
    }>("/people/merge-candidates?status=pending&clusterLimit=100");
    expect(pending.items.find((c) => c.id === ids.get("unclear"))?.judgement?.lane).toBe("unsure");
    expect(pending.items.find((c) => c.id === ids.get("family-mailbox"))?.judgement?.lane).toBe(
      "merge-held",
    );
    const denied = await harness.gatewayJson<{
      items: Array<{ id: string; judgement: { lane: string } | null }>;
    }>("/people/merge-candidates?status=denied&clusterLimit=100");
    expect(denied.items.find((c) => c.id === ids.get("meeting-room"))?.judgement?.lane).toBe(
      "distinct",
    );
    const groups = await harness.gatewayJson<{
      items: Array<{ sources: Array<{ ruleId: string; judgement: { lane: string } | null }> }>;
    }>("/people/merge-rule-groups?limit=100");
    const source = groups.items.flatMap((g) => g.sources).find((s) => s.ruleId === merged.rule_id);
    expect(source?.judgement?.lane).toBe("merge");
    const unclearId = pending.items.find((c) => c.id === ids.get("unclear"))!.judgement!.id;
    const input = await harness.gatewayJson<{ retained: { request: { state: string } } }>(
      `/people/merge-judge/decisions/${unclearId}`,
    );
    expect(input.retained.request.state).toContain(
      MERGE_JUDGE_PAIRS.find((p) => p.key === "unclear")!.b.email,
    );

    // Undo: deleting the judge's rule takes the merge back.
    await harness.gatewayJson(`/people/merge-rules/${encodeURIComponent(merged.rule_id!)}`, {
      method: "DELETE",
    });
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM merge_rules WHERE id = ?").get(merged.rule_id!),
    ).toEqual({ n: 0 });
  }, 120_000);
});
