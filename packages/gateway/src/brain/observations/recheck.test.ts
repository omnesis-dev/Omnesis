// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The morning recheck over a real gateway store and the direct write gate,
 * with a scripted decision model and a scripted entailment verifier (no model
 * inference): expiry, stale evidence, resolved loops, salience
 * ship/hold/already_known, fail-open judgements, the claim check, ranking
 * and the day's item list.
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import {
  createLogger,
  type DecisionCapability,
  type DecisionRequest,
  type DecisionResult,
  type EntailCapability,
  type EntailVerdict,
} from "@omnesis/core";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { upsertDocuments } from "../../db.js";
import { LlmJudgeEntailmentVerifier } from "../../inference/entailment-loader.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { InterestEngine } from "../interest/engine.js";
import { queueKnowledgeOwnerReview } from "../knowledge/owner-sync.js";
import { listDecisionsForRun } from "../storage/decisions.js";
import {
  listMorningBriefItems,
  markMorningBriefSent,
  replaceMorningBriefItems,
} from "../storage/morning-brief-items.js";
import {
  createObservation,
  getObservation,
  transitionObservation,
  type CreateObservationInput,
} from "../storage/observations.js";
import { appendOpenLoopLedger, createOpenLoop } from "../storage/open-loops.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import {
  observationSources,
  recheckObservations,
  sinceNoted,
  type ObservationRecheckDeps,
} from "./recheck.js";
import { DEFAULT_SALIENCE_THRESHOLDS } from "./salience.js";
import type { ObservationScores } from "../storage/types.js";
import type { OwnerInterest } from "../interest/lookup.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

const log = createLogger("test").child("observation-recheck");
const T0 = Date.parse("2026-07-01T12:00:00.000Z");
const NOW = Date.parse("2026-07-02T07:00:00.000Z");
const DAY = "2026-07-02";
const RUN = "run_morning";

function doc(externalId: string, content: string, title = `Message ${externalId}`): DocumentInput {
  return {
    providerId: ProviderId("google"),
    sourceId: SourceId("mail-fixture"),
    externalId,
    title,
    content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    sourceCreatedAt: "2026-07-01T09:00:00.000Z",
    sourceUpdatedAt: "2026-07-01T09:00:00.000Z",
    metadata: { documentType: "email" },
  };
}

type Levels = { consequence: number; timing: number; already_known: number };

/** A decision model scripted per observation summary. */
function scriptedDecision(bySummary: Record<string, Levels | Error>) {
  const requests: DecisionRequest[] = [];
  const decision: DecisionCapability = {
    modelId: "scripted-decision",
    async decide(request): Promise<DecisionResult> {
      requests.push(request);
      const summary = (request.state as { observation: string }).observation;
      const levels = bySummary[summary];
      if (!levels) throw new Error(`no script for ${summary}`);
      if (levels instanceof Error) throw levels;
      return {
        model: "scripted-decision",
        inputTokens: 10,
        answers: Object.fromEntries(
          Object.entries(levels).map(([k, score]) => [k, { type: "score" as const, score }]),
        ),
      };
    },
    dispose() {},
  };
  return { decision, requests };
}

function verifier(verdict: EntailVerdict | Error) {
  const verify = vi.fn(async (_input: Parameters<EntailCapability["verify"]>[0]) => {
    if (verdict instanceof Error) throw verdict;
    return verdict;
  });
  const capability: EntailCapability = { verify, dispose() {} };
  return { capability, verify };
}

function noted(consequence: number, timing = 0, alreadyKnown = 0): ObservationScores {
  return { consequence, timing, alreadyKnown, modelId: "scripted-decision", at: T0 };
}

describe("recheckObservations", () => {
  let path: string;
  let db: Db;
  let docA: string;
  let docB: string;
  let recordSpend: Mock<ObservationRecheckDeps["recordSpend"]>;

  function docId(externalId: string): string {
    return db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
      .get(externalId)!.id;
  }

  function note(id: string, input: Partial<CreateObservationInput> = {}, at = T0) {
    return createObservation(
      db,
      { id, createdByRun: "run_note", summary: id, citations: [docA], ...input },
      at,
    );
  }

  function loop(id: string, state: "open" | "snoozed" | "done" | "dismissed" = "open") {
    createOpenLoop(
      db,
      {
        id,
        createdByRun: "run_loop",
        title: `Task ${id}`,
        confidence: 0.8,
        importance: 0.5,
        state,
      },
      T0 - 1000,
    );
  }

  function deps(overrides: Partial<ObservationRecheckDeps> = {}): ObservationRecheckDeps {
    return {
      db,
      writes: directWriteGate(db),
      getDecision: () => null,
      recordSpend,
      thresholds: () => DEFAULT_SALIENCE_THRESHOLDS,
      clock: () => NOW,
      log,
      ...overrides,
    };
  }

  const run = (d: ObservationRecheckDeps, signal?: AbortSignal) =>
    recheckObservations(d, { runId: RUN, day: DAY, ...(signal ? { signal } : {}) });

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
    recordSpend = vi.fn(async () => {});
    upsertDocuments(db, [
      doc("a", "The studio rent invoice is due on Friday the 3rd.", "Rent invoice"),
      doc("b", "Workshop venue confirmed for the 14th."),
    ]);
    docA = docId("a");
    docB = docId("b");
  });

  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
  });

  describe("deterministic drops", () => {
    test("expires observations whose window ended", async () => {
      note("obs_expired", { relevantUntil: NOW - 1 });
      note("obs_edge", { relevantUntil: NOW });
      note("obs_current", { relevantUntil: NOW + 1 });
      const result = await run(deps());
      expect(result.dropped).toEqual(
        expect.arrayContaining([
          { id: "obs_expired", reason: "expired" },
          { id: "obs_edge", reason: "expired" },
        ]),
      );
      expect(result.dropped).toHaveLength(2);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_current"]);
      expect(getObservation(db, "obs_edge")?.closeReason).toBe("expired");
    });

    test("leaves an observation whose window opens on a later day live and unjudged", async () => {
      const laterDay = new Date(2026, 6, 3, 9).getTime();
      note("obs_later", { windowStart: laterDay });
      note("obs_later_today", { windowStart: new Date(2026, 6, 2, 18).getTime() });
      note("obs_open", { windowStart: T0 });
      const { decision, requests } = scriptedDecision({
        obs_later_today: { consequence: 4, timing: 3, already_known: 0 },
        obs_open: { consequence: 4, timing: 3, already_known: 0 },
      });
      const result = await run(deps({ getDecision: () => decision }));
      expect(result.shipped.map((o) => o.id).sort()).toEqual(["obs_later_today", "obs_open"]);
      expect(getObservation(db, "obs_later")?.state).toBe("live");
      expect(requests.map((r) => (r.state as { observation: string }).observation)).not.toContain(
        "obs_later",
      );
      expect(listMorningBriefItems(db, DAY).map((i) => i.observationId)).not.toContain("obs_later");
      const next = await recheckObservations(
        deps({ getDecision: () => decision, clock: () => laterDay }),
        {
          runId: "run_next",
          day: "2026-07-03",
        },
      );
      expect(next.shipped.map((o) => o.id)).toContain("obs_later");
    });

    test("drops as stale when a cited document is gone", async () => {
      note("obs_gone", { citations: [docA, docB] });
      note("obs_ok", { citations: [docA] });
      db.prepare("DELETE FROM documents WHERE id = ?").run(docB);
      const result = await run(deps());
      expect(result.dropped).toEqual([{ id: "obs_gone", reason: "stale" }]);
      expect(getObservation(db, "obs_gone")).toMatchObject({
        state: "dropped",
        closeReason: "stale",
      });
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_ok"]);
    });

    test("drops as stale when a cited document is pending removal", async () => {
      note("obs_removed", { citations: [docB] });
      db.prepare(
        "INSERT OR REPLACE INTO knowledge_source_revisions (document_id, content_hash, deleted, updated_at) VALUES (?, 'h', 1, ?)",
      ).run(docB, NOW);
      const result = await run(deps());
      expect(result.dropped).toEqual([{ id: "obs_removed", reason: "stale" }]);
    });

    test("a correction invalidates old evidence even when the original quote remains", async () => {
      const quote = "Workshop venue confirmed for the 14th.";
      note("obs_prior", {
        citations: [docA, docB],
        claims: [{ docId: docB, quote, verification: "entailed" }],
      });
      const corrected = doc("b", `${quote} Correction: the venue is now booked for the 16th.`);
      upsertDocuments(db, [corrected]);
      note("obs_current", {
        citations: [docB],
        claims: [{ docId: docB, quote: "booked for the 16th", verification: "unverified" }],
      });
      upsertDocuments(db, [corrected]);
      const result = await run(deps());
      expect(result.dropped).toEqual([{ id: "obs_prior", reason: "stale" }]);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_current"]);
      expect(listMorningBriefItems(db, DAY).map((i) => i.observationId)).toEqual(["obs_current"]);
    });

    test("legacy citations use a known later correction and otherwise still check quotes", async () => {
      note("obs_edited", {
        claims: [{ docId: docA, quote: "due on Friday the 3rd", verification: "unverified" }],
      });
      note("obs_quote_kept", {
        claims: [{ docId: docA, quote: "studio rent invoice", verification: "unverified" }],
      });
      upsertDocuments(db, [doc("a", "The studio rent invoice has been paid.", "Rent invoice")]);
      note("obs_corrected", { citations: [docB] });
      upsertDocuments(db, [doc("b", "Workshop venue confirmed for the 14th. Update: cancelled.")]);
      db.prepare("UPDATE observation_citations SET source_generation=NULL").run();
      db.prepare("UPDATE knowledge_source_revisions SET updated_at=? WHERE document_id=?").run(
        T0,
        docA,
      );
      db.prepare("UPDATE knowledge_source_revisions SET updated_at=? WHERE document_id=?").run(
        T0 + 1,
        docB,
      );
      const result = await run(deps());
      expect(result.dropped).toEqual([
        { id: "obs_corrected", reason: "stale" },
        { id: "obs_edited", reason: "stale" },
      ]);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_quote_kept"]);
    });

    test("a correction during verification cannot enter the ranked list", async () => {
      const v = verifier({ label: "contradiction" });
      note("obs_prior", {
        citations: [docB],
        claims: [
          { docId: docB, quote: "venue confirmed for the 14th", verification: "unverified" },
        ],
      });
      const result = await run(
        deps({
          getEntailmentVerifier: async () => {
            upsertDocuments(db, [
              doc("b", "Workshop venue confirmed for the 14th. Update: cancelled."),
            ]);
            return v.capability;
          },
        }),
      );
      expect(v.verify).not.toHaveBeenCalled();
      expect(result.dropped).toEqual([{ id: "obs_prior", reason: "stale" }]);
      expect(result.shipped).toEqual([]);
      expect(listMorningBriefItems(db, DAY)).toEqual([]);
    });

    test("a pending source review keeps a detached citation out of the brief", async () => {
      note("obs_review", { citations: [] });
      queueKnowledgeOwnerReview(db, "observation", "obs_review", NOW);
      note("obs_uncited", { citations: [], userAuthored: true });
      const result = await run(deps());
      expect(result.dropped).toEqual([{ id: "obs_review", reason: "stale" }]);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_uncited"]);
    });

    test("drops as stale when its knowledge node went stale", async () => {
      note("obs_node");
      note("obs_current_node");
      // Knowledge nodes are materialised asynchronously; place both directly.
      const insertNode = db.prepare<[string, string, string]>(
        `INSERT INTO knowledge_nodes (id, kind, owner_id, title, markdown, plain_text, revision,
           meaning_revision, meaning_hash, validity, metadata_json, fields_json, created_at, updated_at)
         VALUES (?, 'observation', ?, 't', 't', 't', 1, 1, 'h', ?, '{}', '{}', 0, 0)`,
      );
      insertNode.run("node_stale", "obs_node", "stale");
      insertNode.run("node_current", "obs_current_node", "current");
      const result = await run(deps());
      expect(result.dropped).toEqual([{ id: "obs_node", reason: "stale" }]);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_current_node"]);
    });

    test("drops as superseded when every related loop resolved or vanished", async () => {
      loop("loop_done", "done");
      loop("loop_dismissed", "dismissed");
      loop("loop_open", "open");
      loop("loop_snoozed", "snoozed");
      note("obs_resolved", { relatedLoopIds: ["loop_done", "loop_dismissed"] });
      note("obs_vanished", { relatedLoopIds: ["loop_missing"] });
      note("obs_one_open", { relatedLoopIds: ["loop_done", "loop_open"] });
      note("obs_snoozed", { relatedLoopIds: ["loop_snoozed"] });
      note("obs_no_loops");
      const result = await run(deps());
      expect(result.dropped.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
        { id: "obs_resolved", reason: "superseded" },
        { id: "obs_vanished", reason: "superseded" },
      ]);
      expect(result.shipped.map((o) => o.id).sort()).toEqual([
        "obs_no_loops",
        "obs_one_open",
        "obs_snoozed",
      ]);
    });

    test("closed observations are never rechecked", async () => {
      note("obs_shipped");
      transitionObservation(
        db,
        "obs_shipped",
        { state: "shipped", shipped: { conversationId: "c", messageId: "m" } },
        T0 + 1,
      );
      const { decision, requests } = scriptedDecision({});
      const result = await run(deps({ getDecision: () => decision }));
      expect(result).toEqual({ shipped: [], held: [], dropped: [] });
      expect(requests).toHaveLength(0);
      expect(listMorningBriefItems(db, DAY)).toEqual([]);
    });
  });

  describe("live permissions and cancellation", () => {
    describe.each(["interest lookup", "verifier resolution"])("during %s", (stage) => {
      test.each(["source removal", "deletion", "removal and return", "pending document"])(
        "%s prevents dispatch",
        async (change) => {
          note("obs_a");
          const erase = () => {
            if (change === "deletion") {
              db.prepare("DELETE FROM documents WHERE id=?").run(docA);
            } else if (change === "pending document") {
              db.prepare(
                `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
                 SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE id=?`,
              ).run(NOW, docA);
            } else {
              db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES('mail-fixture',?)").run(
                NOW,
              );
              if (change === "removal and return")
                db.exec("DELETE FROM removed_sources WHERE id='mail-fixture'");
            }
          };
          const v = verifier({ label: "contradiction" });
          const { decision, requests } = scriptedDecision({});
          const result = run(
            deps({
              getDecision: () => (stage === "interest lookup" ? decision : null),
              interest: {
                lookup: async () => {
                  erase();
                  return null;
                },
              },
              getEntailmentVerifier: async () => {
                if (stage === "verifier resolution") erase();
                return v.capability;
              },
            }),
          );
          if (change === "pending document")
            expect((await result).dropped).toEqual([{ id: "obs_a", reason: "stale" }]);
          else await expect(result).rejects.toThrow("permissions changed");
          expect(requests).toEqual([]);
          expect(v.verify).not.toHaveBeenCalled();
          expect(listMorningBriefItems(db, DAY)).toEqual([]);
        },
      );
    });

    test.each(["source", "tasks", "shutdown"])(
      "a %s change during interest lookup stops the first decision and the rest of the batch",
      async (change) => {
        loop("loop_rent");
        note("obs_a", { relatedLoopIds: ["loop_rent"] });
        note("obs_b", { relatedLoopIds: ["loop_rent"] });
        const controller = new AbortController();
        const excluded: string[] = [];
        let tasks = true;
        const lookup = vi.fn(async () => {
          if (change === "source") excluded.push("mail-fixture");
          if (change === "tasks") tasks = false;
          if (change === "shutdown") controller.abort(new Error("shutting down"));
          return null;
        });
        const { decision, requests } = scriptedDecision({});
        const resolveVerifier = vi.fn(async () => null);
        const d = deps({
          sourceFence: createBrainSourceFence(db, () => excluded),
          tasksEnabled: () => tasks,
          interest: { lookup },
          getDecision: () => decision,
          getEntailmentVerifier: resolveVerifier,
        });
        await expect(run(d, controller.signal)).rejects.toThrow(
          change === "shutdown" ? "shutting down" : "permissions changed",
        );
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(requests).toEqual([]);
        expect(resolveVerifier).not.toHaveBeenCalled();
        expect(listMorningBriefItems(db, DAY)).toEqual([]);
      },
    );

    test.each(["exclusion", "correction"])(
      "stops a verifier repair after a source %s",
      async (change) => {
        note("obs_a");
        const excluded: string[] = [];
        const complete = vi.fn(() => {
          if (change === "exclusion") excluded.push("mail-fixture");
          else upsertDocuments(db, [doc("a", "Rent invoice moved to Monday.")]);
          return Promise.resolve({ text: "malformed", usage: null });
        });
        const judge = new LlmJudgeEntailmentVerifier({
          completer: { modelId: "scripted", complete, dispose() {} },
          getPromptStyle: () => "judge",
        });
        const result = run(
          deps({
            sourceFence: createBrainSourceFence(db, () => excluded),
            getEntailmentVerifier: async () => judge,
          }),
        );
        if (change === "exclusion") await expect(result).rejects.toThrow("permissions changed");
        else expect((await result).dropped).toEqual([{ id: "obs_a", reason: "stale" }]);
        expect(complete).toHaveBeenCalledOnce();
        expect(listMorningBriefItems(db, DAY)).toEqual([]);
      },
    );

    test("rechecks source permissions between verifier resolution and dispatch", async () => {
      note("obs_a");
      note("obs_b");
      let excluded: string[] = [];
      const v = verifier({ label: "contradiction" });
      const resolveVerifier = vi.fn(async () => {
        excluded = ["mail-fixture"];
        return v.capability;
      });
      const d = deps({
        sourceFence: createBrainSourceFence(db, () => excluded),
        getEntailmentVerifier: resolveVerifier,
      });
      await expect(run(d)).rejects.toThrow("permissions changed");
      expect(resolveVerifier).toHaveBeenCalledTimes(1);
      expect(v.verify).not.toHaveBeenCalled();
      expect(getObservation(db, "obs_a")?.state).toBe("live");
      expect(listMorningBriefItems(db, DAY)).toEqual([]);
    });

    test("a change while scoring stops verification and skips later decisions", async () => {
      note("obs_a");
      note("obs_b");
      const levels = { consequence: 3, timing: 0, already_known: 0 };
      const { decision, requests } = scriptedDecision({ obs_a: levels, obs_b: levels });
      const excluded: string[] = [];
      recordSpend.mockImplementationOnce(async () => {
        excluded.push("mail-fixture");
      });
      const resolveVerifier = vi.fn(async () => null);
      await expect(
        run(
          deps({
            getDecision: () => decision,
            sourceFence: createBrainSourceFence(db, () => excluded),
            getEntailmentVerifier: resolveVerifier,
          }),
        ),
      ).rejects.toThrow("permissions changed");
      expect(requests).toHaveLength(1);
      expect(resolveVerifier).not.toHaveBeenCalled();
      expect(listMorningBriefItems(db, DAY)).toEqual([]);
    });

    test("an excluded task source hides linked observations and task reactions only", async () => {
      loop("loop_open");
      loop("loop_done", "done");
      note("obs_open", { relatedLoopIds: ["loop_open"] });
      note("obs_done", { relatedLoopIds: ["loop_done"] });
      const summary = "Workshop booking confirmed";
      note("obs_free", { summary });
      const interest = new InterestEngine({
        db,
        writeGate: directWriteGate(db),
        getEmbedder: () => null,
        enabled: () => true,
        clock: () => NOW,
        idGen: randomUUID,
        log,
      });
      await interest.record({
        kind: "task",
        polarity: 1,
        source: "task_accepted",
        subjectText: summary,
        loopId: "loop_open",
      });
      await interest.record({
        kind: "observation",
        polarity: -1,
        source: "brief_not_interested",
        subjectText: summary,
      });
      const { decision, requests } = scriptedDecision({
        [summary]: { consequence: 3, timing: 0, already_known: 0 },
      });
      const result = await run(
        deps({
          sourceFence: createBrainSourceFence(db, () => ["open-loops"]),
          tasksEnabled: () => true,
          getDecision: () => decision,
          interest,
        }),
      );
      expect(result.held.sort()).toEqual(["obs_done", "obs_open"]);
      expect(result.dropped).toEqual([]);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_free"]);
      expect(requests).toMatchObject([
        {
          state: {
            observation: summary,
            sinceNoted: null,
            owner_interest: { positive: [], negative: [{ source: "brief_not_interested" }] },
          },
        },
      ]);
    });
  });

  describe("salience", () => {
    test("asks the interest ledger about each observation and shows the model what it finds", async () => {
      note("obs_rent", { why: "A late payment adds a fee." });
      note("obs_plain", { why: "" });
      const ownerInterest: OwnerInterest = {
        positive: [],
        negative: [
          {
            text: "Rent invoice reminder",
            note: "I pay these on the day",
            source: "brief_not_interested",
            ageDays: 7,
            similarity: 0.63,
            basis: "words",
          },
        ],
        statements: [],
      };
      const lookup = vi.fn(async ({ text }: { text: string }) =>
        text.startsWith("obs_rent") ? ownerInterest : null,
      );
      const { decision, requests } = scriptedDecision({
        obs_rent: { consequence: 1, timing: 0, already_known: 0 },
        obs_plain: { consequence: 3, timing: 2, already_known: 0 },
      });
      await run(deps({ getDecision: () => decision, interest: { lookup } }));
      expect(lookup.mock.calls.map(([q]) => q.text).sort()).toEqual([
        "obs_plain",
        "obs_rent\nA late payment adds a fee.",
      ]);
      const byObservation = Object.fromEntries(
        requests.map((r) => [
          (r.state as { observation: string }).observation,
          r.state as { owner_interest?: unknown },
        ]),
      );
      expect(byObservation.obs_rent!.owner_interest).toEqual(ownerInterest);
      expect(byObservation.obs_plain).not.toHaveProperty("owner_interest");
    });

    test("rescores with the decision model and ships, holds or drops by the policy", async () => {
      note("obs_ship");
      note("obs_hold");
      note("obs_known");
      const { decision } = scriptedDecision({
        obs_ship: { consequence: 3, timing: 2, already_known: 0 },
        obs_hold: { consequence: 1, timing: 0, already_known: 0 },
        obs_known: { consequence: 4, timing: 3, already_known: 1 },
      });
      const result = await run(deps({ getDecision: () => decision }));
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_ship"]);
      expect(result.held).toEqual(["obs_hold"]);
      expect(result.dropped).toEqual([{ id: "obs_known", reason: "already_known" }]);
      expect(getObservation(db, "obs_ship")).toMatchObject({
        state: "live",
        scores: {
          consequence: 3,
          timing: 2,
          alreadyKnown: 0,
          modelId: "scripted-decision",
          at: NOW,
        },
      });
      expect(getObservation(db, "obs_hold")).toMatchObject({
        state: "held",
        closeReason: "below_bar",
        scores: { consequence: 1 },
      });
      expect(getObservation(db, "obs_known")).toMatchObject({
        state: "dropped",
        closeReason: "already_known",
        scores: { alreadyKnown: 1 },
      });
      expect(recordSpend).toHaveBeenCalledTimes(3);
      expect(listMorningBriefItems(db, DAY).map((i) => i.observationId)).toEqual(["obs_ship"]);
    });

    test("a held observation whose scores rose ships the next morning", async () => {
      note("obs_rising");
      transitionObservation(
        db,
        "obs_rising",
        { state: "held", reason: "below_bar", scores: noted(1) },
        T0 + 1,
      );
      const { decision } = scriptedDecision({
        obs_rising: { consequence: 3, timing: 3, already_known: 0 },
      });
      const result = await run(deps({ getDecision: () => decision }));
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_rising"]);
      expect(result.held).toEqual([]);
      expect(getObservation(db, "obs_rising")?.state).toBe("held");
      expect(listMorningBriefItems(db, DAY).map((i) => i.observationId)).toEqual(["obs_rising"]);
    });

    test("a held observation still below the bar is reported held again", async () => {
      note("obs_flat");
      transitionObservation(db, "obs_flat", { state: "held", reason: "below_bar" }, T0 + 1);
      const { decision } = scriptedDecision({
        obs_flat: { consequence: 0, timing: 0, already_known: 0 },
      });
      const result = await run(deps({ getDecision: () => decision }));
      expect(result.held).toEqual(["obs_flat"]);
      expect(getObservation(db, "obs_flat")?.scores?.at).toBe(NOW);
    });

    test("without a decision model, ranks by the scores taken when noted", async () => {
      note("obs_high", { notedScores: noted(4, 1) });
      note("obs_low", { notedScores: noted(0, 0) });
      note("obs_unscored");
      const result = await run(deps());
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_high", "obs_unscored"]);
      expect(result.held).toEqual(["obs_low"]);
    });

    test("prefers the latest recheck scores over the noted scores without a decision model", async () => {
      note("obs_rescored", { notedScores: noted(4) });
      transitionObservation(
        db,
        "obs_rescored",
        { state: "held", reason: "below_bar", scores: noted(0) },
        T0 + 1,
      );
      const result = await run(deps());
      expect(result.held).toEqual(["obs_rescored"]);
    });

    test("an unavailable judgement fails open: falls back to noted scores, else ships", async () => {
      note("obs_noted_low", { notedScores: noted(0) });
      note("obs_unscored");
      const { decision } = scriptedDecision({
        obs_noted_low: new Error("scripted outage"),
        obs_unscored: new Error("scripted outage"),
      });
      const result = await run(deps({ getDecision: () => decision }));
      expect(result.held).toEqual(["obs_noted_low"]);
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_unscored"]);
      expect(getObservation(db, "obs_unscored")).toMatchObject({ state: "live", scores: null });
      const ledger = listDecisionsForRun(db, RUN);
      expect(ledger).toHaveLength(2);
      expect(ledger.every((d) => d.verdict === "unavailable" && d.score === null)).toBe(true);
    });

    test("ledgers every judgement, against the first cited document when there is one", async () => {
      note("obs_ship", { citations: [docB, docA] });
      note("obs_hold");
      note("obs_uncited", { citations: [] });
      const { decision } = scriptedDecision({
        obs_ship: { consequence: 2, timing: 0, already_known: 0 },
        obs_hold: { consequence: 0, timing: 0, already_known: 0 },
        obs_uncited: { consequence: 2, timing: 0, already_known: 0 },
      });
      await run(deps({ getDecision: () => decision }));
      const ledger = listDecisionsForRun(db, RUN);
      expect(ledger).toHaveLength(3);
      expect(ledger.find((d) => d.recordId === "obs_uncited")).toMatchObject({
        documentId: null,
        subjectDocumentId: null,
        requestJson: null,
        verdict: "pass",
      });
      expect(ledger.find((d) => d.recordId === "obs_ship")).toMatchObject({
        purpose: "observation-salience",
        lane: "recheck",
        documentId: docB,
        subjectDocumentId: docB,
        score: 2,
        threshold: DEFAULT_SALIENCE_THRESHOLDS.minConsequence,
        verdict: "pass",
        modelId: "scripted-decision",
        enforced: true,
      });
      expect(ledger.find((d) => d.recordId === "obs_hold")).toMatchObject({ verdict: "skip" });
    });

    test("tells the decision model what happened since the observation was noted", async () => {
      loop("loop_rent");
      appendOpenLoopLedger(db, "loop_rent", { runId: "r", note: "Before noting." }, T0 - 10);
      note("obs_rent", { relatedLoopIds: ["loop_rent", "loop_gone"] });
      appendOpenLoopLedger(
        db,
        "loop_rent",
        { runId: "r", note: "Invoice paid by card." },
        T0 + 60_000,
      );
      const { decision, requests } = scriptedDecision({
        obs_rent: { consequence: 2, timing: 0, already_known: 0 },
      });
      await run(deps({ getDecision: () => decision }));
      const state = requests[0]!.state as {
        sinceNoted: string[];
        sources: Array<{ title: string }>;
        now: string;
      };
      expect(state.now).toBe(new Date(NOW).toISOString());
      expect(state.sources).toEqual([
        { title: "Rent invoice", source: "mail-fixture", date: "2026-07-01T09:00:00.000Z" },
      ]);
      expect(state.sinceNoted).toContain("Related loop loop_gone no longer exists.");
      expect(state.sinceNoted.some((l) => l.includes("Invoice paid by card."))).toBe(true);
      expect(state.sinceNoted.some((l) => l.includes("Before noting."))).toBe(false);
    });
  });

  describe("claim verification", () => {
    const claims = () => [
      { docId: docA, quote: "rent invoice is due on Friday", verification: "unverified" as const },
    ];

    test.each(["chat", "harness", "ambiguous"] as const)(
      "drops a legacy %s citation even without a verifier",
      async (scenario) => {
        const quote = "Rent invoice is due on Friday";
        const content =
          scenario === "ambiguous" ? "Example. " + quote + " Later. " + quote.toLowerCase() : quote;
        upsertDocuments(db, [
          {
            ...doc("past", content),
            sourceId: SourceId(scenario === "chat" ? "omnesis-chat" : "mail-fixture"),
          },
        ]);
        const id = docId("past");
        if (scenario === "harness")
          db.prepare(
            "UPDATE documents SET metadata=json_set(metadata,'$.extra.harness','fixture') WHERE id=?",
          ).run(id);
        note("obs_legacy", {
          citations: [id],
          claims: [{ docId: id, quote, verification: "entailed" }],
        });
        const result = await run(deps());
        expect(result.shipped).toEqual([]);
        expect(result.dropped).toEqual([{ id: "obs_legacy", reason: "stale" }]);
        expect(listMorningBriefItems(db, DAY)).toEqual([]);
      },
    );
    test("sends each cited quote as a required separate premise, with its original casing and neighbors", async () => {
      const quote = "Example only. Rent invoice is due on Friday.";
      upsertDocuments(db, [doc("middle", "x".repeat(29000) + quote + "w".repeat(29000))]);
      const id = docId("middle");
      note("obs_joint", {
        citations: [id, docB],
        claims: [
          { docId: id, quote: "rent invoice is due on friday", verification: "unverified" },
          { docId: docB, quote: "venue confirmed for the 14th", verification: "unverified" },
        ],
      });
      const v = verifier({ label: "entailment" });
      await run(deps({ getEntailmentVerifier: async () => v.capability }));
      expect(v.verify).toHaveBeenCalledOnce();
      const parts = JSON.parse(v.verify.mock.calls[0]![0].evidence).evidenceParts as string[];
      expect(parts).toHaveLength(2);
      expect(JSON.parse(parts[0]!).sources[0]).toMatchObject({
        authority: "selected_quote",
        text: expect.stringContaining(quote),
        selectedQuotes: ["Rent invoice is due on Friday"],
      });
      expect(JSON.parse(parts[1]!).sources[0].selectedQuotes).toEqual([
        "venue confirmed for the 14th",
      ]);
    });
    test("an entailed observation ships with its claims marked entailed", async () => {
      note("obs_claim", { claims: claims() });
      const v = verifier({ label: "entailment" });
      const result = await run(deps({ getEntailmentVerifier: async () => v.capability }));
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_claim"]);
      expect(result.shipped[0]!.claims[0]!.verification).toBe("entailed");
      expect(getObservation(db, "obs_claim")?.claims[0]!.verification).toBe("entailed");
      expect(v.verify).toHaveBeenCalledTimes(1);
      const input = v.verify.mock.calls[0]![0];
      expect(input.claim).toContain("obs_claim");
      expect(input.evidence).toContain("rent invoice");
      expect(input.signal).toBeInstanceOf(AbortSignal);
    });

    test.each<EntailVerdict["label"]>(["neutral", "contradiction"])(
      "a %s verdict drops the observation as unsupported",
      async (label) => {
        note("obs_claim", { claims: claims(), notedScores: noted(3) });
        const v = verifier({ label });
        const result = await run(deps({ getEntailmentVerifier: async () => v.capability }));
        expect(result.shipped).toEqual([]);
        expect(result.dropped).toEqual([{ id: "obs_claim", reason: "unsupported" }]);
        expect(getObservation(db, "obs_claim")).toMatchObject({
          state: "dropped",
          closeReason: "unsupported",
          scores: { consequence: 3 },
        });
        expect(listMorningBriefItems(db, DAY)).toEqual([]);
      },
    );

    test("a retried note cannot carry an old positive stamp after an unavailable check", async () => {
      note("obs_old", {
        claims: claims().map((c) => ({ ...c, verification: "entailed" as const })),
      });
      const result = await run(deps({ getEntailmentVerifier: async () => null }));
      expect(result.shipped.map((o) => o.claims)).toEqual([claims()]);
      expect(getObservation(db, "obs_old")?.claims).toEqual(claims());
    });
    test("a correction while awaiting the verdict cannot refresh its old stamp", async () => {
      note("obs_inflight", { claims: claims() });
      const v = verifier({ label: "entailment" });
      v.verify.mockImplementationOnce(async () => {
        upsertDocuments(db, [doc("a", "Rent invoice is due on Friday. Update: moved to Monday.")]);
        return { label: "entailment" } as EntailVerdict;
      });
      const result = await run(deps({ getEntailmentVerifier: async () => v.capability }));
      expect(result.shipped).toEqual([]);
      expect(result.dropped).toEqual([{ id: "obs_inflight", reason: "stale" }]);
      expect(getObservation(db, "obs_inflight")?.claims).toEqual(claims());
    });
    test("an unconfigured verifier ships unverified", async () => {
      note("obs_claim", { claims: claims() });
      const result = await run(deps({ getEntailmentVerifier: async () => null }));
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_claim"]);
      expect(getObservation(db, "obs_claim")?.claims[0]!.verification).toBe("unverified");
    });

    test("a failing verifier fails open and ships unverified", async () => {
      note("obs_claim", { claims: claims() });
      const v = verifier(new Error("scripted verifier outage"));
      const result = await run(deps({ getEntailmentVerifier: async () => v.capability }));
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_claim"]);
      expect(getObservation(db, "obs_claim")?.claims[0]!.verification).toBe("unverified");
    });

    test("a verifier resolution that throws fails open", async () => {
      note("obs_claim", { claims: claims() });
      const result = await run(
        deps({
          getEntailmentVerifier: () => Promise.reject(new Error("scripted resolution failure")),
        }),
      );
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_claim"]);
    });

    test("an uncited observation is not verified", async () => {
      note("obs_uncited", { citations: [] });
      const v = verifier({ label: "contradiction" });
      const result = await run(deps({ getEntailmentVerifier: async () => v.capability }));
      expect(result.shipped.map((o) => o.id)).toEqual(["obs_uncited"]);
      expect(v.verify).not.toHaveBeenCalled();
    });

    test("an observation citing an excluded source ships unexamined, its evidence unread", async () => {
      upsertDocuments(db, [
        {
          ...doc("log", "Session notes: the studio lease renews in March.", "Studio session log"),
          sourceId: SourceId("assistant-log:workstation"),
        },
      ]);
      const logId = docId("log");
      note("obs_excluded", {
        citations: [docA, logId],
        claims: [
          ...claims(),
          { docId: logId, quote: "studio lease renews in March", verification: "unverified" },
        ],
      });
      note("obs_readable", { claims: claims() });
      const { decision, requests } = scriptedDecision({
        obs_excluded: { consequence: 3, timing: 0, already_known: 0 },
        obs_readable: { consequence: 3, timing: 0, already_known: 0 },
      });
      const v = verifier({ label: "entailment" });
      const result = await run(
        deps({
          getDecision: () => decision,
          getEntailmentVerifier: async () => v.capability,
          sourceFence: createBrainSourceFence(db, () => ["assistant-log"]),
        }),
      );
      expect(result.shipped.map((o) => o.id).sort()).toEqual(["obs_excluded", "obs_readable"]);
      expect(v.verify).toHaveBeenCalledTimes(1);
      expect(v.verify.mock.calls[0]![0].claim).toContain("obs_readable");
      expect(JSON.stringify(v.verify.mock.calls)).not.toContain("lease");
      expect(JSON.stringify(requests)).not.toContain("Studio session log");
      expect(getObservation(db, "obs_excluded")?.claims.map((c) => c.verification)).toEqual([
        "unverified",
        "unverified",
      ]);
      expect(getObservation(db, "obs_readable")?.claims[0]!.verification).toBe("entailed");
    });

    test("held and already-known observations are never sent to the verifier", async () => {
      note("obs_hold", { notedScores: noted(0) });
      note("obs_known", { notedScores: noted(4, 3, 1) });
      const v = verifier({ label: "entailment" });
      await run(deps({ getEntailmentVerifier: async () => v.capability }));
      expect(v.verify).not.toHaveBeenCalled();
    });
  });

  describe("ranking and the day's list", () => {
    test("ranks survivors by consequence, timing and age, and writes the list", async () => {
      note("obs_old_minor", { notedScores: noted(2, 0) }, T0);
      note("obs_urgent", { notedScores: noted(2, 3) }, T0 + 2);
      note("obs_severe", { notedScores: noted(4, 0) }, T0 + 3);
      note("obs_unscored", {}, T0 + 1);
      note("obs_new_minor", { notedScores: noted(2, 0) }, T0 + 4);
      const result = await run(deps());
      const ranked = ["obs_severe", "obs_urgent", "obs_old_minor", "obs_new_minor", "obs_unscored"];
      expect(result.shipped.map((o) => o.id)).toEqual(ranked);
      expect(listMorningBriefItems(db, DAY).map((i) => [i.rank, i.observationId, i.runId])).toEqual(
        ranked.map((id, i) => [i + 1, id, RUN]),
      );
    });

    test("a rerun the same morning replaces the unsent list", async () => {
      replaceMorningBriefItems(db, DAY, "run_earlier", ["obs_stale_entry"]);
      note("obs_1");
      await run(deps());
      expect(listMorningBriefItems(db, DAY).map((i) => i.observationId)).toEqual(["obs_1"]);
    });

    test("an already-sent day's list is left untouched", async () => {
      note("obs_sent");
      replaceMorningBriefItems(db, DAY, "run_earlier", ["obs_sent"]);
      markMorningBriefSent(
        db,
        { day: DAY, runId: "run_earlier", conversationId: "c", messageId: "m" },
        NOW - 1,
      );
      note("obs_new", {}, NOW - 1);
      await run(deps());
      expect(listMorningBriefItems(db, DAY).map((i) => i.observationId)).toEqual(["obs_sent"]);
    });

    test("an empty store writes an empty list", async () => {
      expect(await run(deps())).toEqual({ shipped: [], held: [], dropped: [] });
      expect(listMorningBriefItems(db, DAY)).toEqual([]);
    });

    test("an aborted run stops before judging", async () => {
      note("obs_1");
      const { decision, requests } = scriptedDecision({
        obs_1: { consequence: 2, timing: 0, already_known: 0 },
      });
      const controller = new AbortController();
      controller.abort(new Error("cancelled"));
      await expect(run(deps({ getDecision: () => decision }), controller.signal)).rejects.toThrow();
      expect(requests).toHaveLength(0);
    });
  });
});

describe("recheck helpers", () => {
  let path: string;
  let db: Db;

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
  });

  test("observationSources reads at most eight documents, skipping missing ones and bounding titles", () => {
    upsertDocuments(db, [
      doc("long", "Body text one.", "T".repeat(300)),
      ...Array.from({ length: 9 }, (_, i) => doc(`d${i}`, `Body text ${i}.`)),
    ]);
    const ids = db
      .prepare<[], { id: string; external_id: string }>("SELECT id, external_id FROM documents")
      .all();
    const long = ids.find((r) => r.external_id === "long")!.id;
    const others = ids.filter((r) => r.external_id !== "long").map((r) => r.id);
    const sources = observationSources(db, [long, "doc_missing", ...others]);
    expect(sources).toHaveLength(7);
    expect(sources[0]!.title).toHaveLength(200);
    expect(sources[0]).toMatchObject({ source: "mail-fixture", date: "2026-07-01T09:00:00.000Z" });
  });

  test("sinceNoted reports ledger notes after noting, state changes and vanished loops, capped at twelve", () => {
    createOpenLoop(
      db,
      { id: "loop_a", createdByRun: "r", title: "Task A", confidence: 0.8, importance: 0.5 },
      T0 - 100,
    );
    const observation = createObservation(
      db,
      { id: "obs", createdByRun: "r", summary: "s", relatedLoopIds: ["loop_a", "loop_x"] },
      T0,
    );
    expect(sinceNoted(db, observation)).toEqual(["Related loop loop_x no longer exists."]);

    for (let i = 0; i < 7; i++)
      appendOpenLoopLedger(db, "loop_a", { runId: "r", note: `Update ${i}` }, T0 + 1000 + i);
    db.prepare("UPDATE open_loops SET state = 'done', last_update = ? WHERE id = 'loop_a'").run(
      T0 + 5000,
    );
    const lines = sinceNoted(db, observation);
    // The five newest ledger notes, then the state line, then the vanished loop.
    expect(lines).toHaveLength(7);
    expect(lines[0]).toContain('loop "Task A": Update 6');
    expect(lines[4]).toContain("Update 2");
    expect(lines[5]).toBe('Loop "Task A" is now done.');
    expect(lines[6]).toBe("Related loop loop_x no longer exists.");

    const many = {
      ...observation,
      relatedLoopIds: Array.from({ length: 20 }, (_, i) => `gone_${i}`),
    };
    expect(sinceNoted(db, many)).toHaveLength(12);
  });
});
