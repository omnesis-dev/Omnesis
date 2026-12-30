// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The morning recheck: decides which open observations ship in today's brief.
 *
 * Deterministic steps first, then judgement:
 *   1. expire observations whose window has ended;
 *   2. drop observations whose evidence went stale or disappeared, or whose
 *      quoted claim no longer appears in the document it quotes;
 *   3. drop observations whose related loops have all resolved;
 *   4. rescore the rest with the decision model, with what happened since
 *      they were noted, and hold or drop by the salience policy;
 *   5. check the survivors' claims with the entailment verifier.
 * The survivors, ranked, become the day's item list. Every judgement fails
 * open: an unavailable decision or verifier never hides an observation.
 * Neither judgement reads a document of a source excluded from the Brain: the
 * salience gate is not shown it, and an observation citing one ships unchecked.
 */

import { randomUUID } from "node:crypto";
import { raceAbort } from "../decision-call.js";
import {
  captureOwnerDecisionPayload,
  prepareDecisionPayloadErasureReader,
  type DecisionPayloadCapture,
} from "../decision-payload.js";
import { isKnowledgeEvidenceReadable } from "../knowledge/storage-source-fence.js";
import { observationEvidenceContext } from "../observation-evidence-context.js";
import { uniqueQuotePassage } from "../quote-match.js";
import { currentMorningObservationIds } from "../storage/morning-brief-items.js";
import { listOpenObservations } from "../storage/observations.js";
import { cognitionSpendDay } from "../storage/spend.js";
import { brainTasksAllowed } from "../task-isolation.js";
import { VERIFIER_FOREGROUND_DEADLINE_MS } from "../../inference/verifier-limits.js";
import {
  compareSalience,
  judgeSalience,
  OBSERVATION_SALIENCE_RUBRIC,
  salienceInterestQuery,
  salienceVerdict,
  type SalienceSubject,
  type SalienceThresholds,
} from "./salience.js";
import type { DecisionCapability, EntailCapability, Logger } from "@omnesis/core";
import type { CognitionDecisionRecord } from "../storage/decisions.js";
import type {
  ObservationClaim,
  ObservationCloseReason,
  ObservationRow,
  ObservationScores,
} from "../storage/types.js";
import type { ObservationTransition } from "../storage/observations.js";
import type { InterestLookup } from "../interest/engine.js";
import type { BrainSourceFence } from "../source-exclusion.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** The writes the recheck performs; the write gate implements them. */
export interface ObservationRecheckWrites {
  expireObservations(now: number): Promise<string[]>;
  transitionObservation(
    id: string,
    transition: ObservationTransition,
    now: number,
  ): Promise<boolean>;
  recordObservationScores(id: string, scores: ObservationScores, now: number): Promise<boolean>;
  recordObservationClaims(
    id: string,
    claims: readonly ObservationClaim[],
    now: number,
  ): Promise<boolean>;
  replaceMorningBriefItems(
    day: string,
    runId: string,
    observationIds: readonly string[],
  ): Promise<boolean>;
  recordCognitionDecision(record: CognitionDecisionRecord): Promise<void>;
}

export interface ObservationAccess {
  db: Db;
  tasksEnabled?: () => boolean;
  /** Omitted for interactive tools, which do not inherit Brain exclusions. */
  sourceFence?: BrainSourceFence;
}

export interface ObservationRecheckDeps extends ObservationAccess {
  writes: ObservationRecheckWrites;
  getDecision: () => DecisionCapability | null;
  /** Records decision tokens under the salience spend mechanism. */
  recordSpend: (modelId: string, inputTokens: number) => Promise<void>;
  getEntailmentVerifier?: (signal?: AbortSignal) => Promise<EntailCapability | null>;
  thresholds: () => SalienceThresholds;
  /** The owner's past reactions, shown to the salience gate. Omitted, it judges without them. */
  interest?: InterestLookup;
  clock: () => number;
  log: Logger;
}

export interface RecheckResult {
  /** Observations chosen for today's brief, ranked. */
  shipped: ObservationRow[];
  held: string[];
  dropped: Array<{ id: string; reason: ObservationCloseReason }>;
}

/** Compare exclusion values (settings may mutate in place) and the erasure
 * generation, so a removal followed by a restore still invalidates old reads. */
export function captureObservationScope(deps: ObservationAccess) {
  const readGeneration = prepareDecisionPayloadErasureReader(deps.db);
  const generation = readGeneration();
  const permissions = () => JSON.stringify([deps.sourceFence?.entries(), deps.tasksEnabled?.()]);
  const initial = permissions();
  return {
    tasks: brainTasksAllowed(deps),
    current: () => readGeneration() === generation && permissions() === initial,
  };
}

/** Titles, sources and dates of the cited documents, for the decision state. */
export function observationSources(
  db: Db,
  citations: readonly string[],
): SalienceSubject["sources"] {
  const statement = db.prepare<
    [string],
    { title: string; source_id: string; source_updated_at: string | null }
  >("SELECT title, source_id, source_updated_at FROM documents WHERE id = ?");
  return citations.slice(0, 8).flatMap((id) => {
    const row = statement.get(id);
    return row
      ? [{ title: row.title.slice(0, 200), source: row.source_id, date: row.source_updated_at }]
      : [];
  });
}

/** What happened to an observation's loops and sources after it was noted. */
export function sinceNoted(db: Db, observation: ObservationRow): string[] {
  const lines: string[] = [];
  for (const loopId of observation.relatedLoopIds) {
    const loop = db
      .prepare<[string], { title: string; state: string; last_update: number }>(
        "SELECT title, state, last_update FROM open_loops WHERE id = ?",
      )
      .get(loopId);
    if (!loop) {
      lines.push(`Related loop ${loopId} no longer exists.`);
      continue;
    }
    for (const entry of db
      .prepare<[string, number], { at: number; note: string }>(
        "SELECT at, note FROM open_loop_ledger WHERE loop_id = ? AND at > ? ORDER BY seq DESC LIMIT 5",
      )
      .all(loopId, observation.createdAt))
      lines.push(
        `${new Date(entry.at).toISOString()} loop "${loop.title}": ${entry.note.slice(0, 300)}`,
      );
    if (loop.last_update > observation.createdAt)
      lines.push(`Loop "${loop.title}" is now ${loop.state}.`);
  }
  return lines.slice(0, 12);
}

function evidenceGone(db: Db, observation: ObservationRow): boolean {
  return observation.citations.some(
    (id) =>
      !isKnowledgeEvidenceReadable(db, id) ||
      db.prepare("SELECT 1 FROM documents WHERE id = ?").get(id) === undefined,
  );
}

/**
 * Legacy citations without a revision still need the quote check. Never
 * open a document body from a source the owner has excluded.
 */
function claimQuoteGone(
  db: Db,
  observation: ObservationRow,
  excluded?: ReadonlySet<string>,
): boolean {
  const statement = db.prepare<[string], { content: string | null; content_hash: string }>(
    "SELECT content, content_hash FROM documents WHERE id = ?",
  );
  return observation.claims.some((claim) => {
    if (!observation.citations.includes(claim.docId)) return true;
    if (excluded?.has(claim.docId)) return false;
    const doc = statement.get(claim.docId);
    return !doc || !uniqueQuotePassage(doc.content ?? "", claim.quote, doc.content_hash);
  });
}

function loopsAllResolved(db: Db, observation: ObservationRow): boolean {
  if (observation.relatedLoopIds.length === 0) return false;
  return observation.relatedLoopIds.every((id) => {
    const loop = db
      .prepare<[string], { state: string }>("SELECT state FROM open_loops WHERE id = ?")
      .get(id);
    return !loop || loop.state === "done" || loop.state === "dismissed";
  });
}

async function verifyClaims(
  deps: ObservationRecheckDeps,
  observation: ObservationRow,
  now: number,
  signal: AbortSignal | undefined,
  checkScope: () => void,
): Promise<ObservationClaim[] | "rejected" | null> {
  if (!deps.getEntailmentVerifier || observation.citations.length === 0) return null;
  let input: ReturnType<typeof observationEvidenceContext>;
  try {
    input = observationEvidenceContext(
      deps.db,
      {
        summary: observation.summary,
        why: observation.why,
        windowStart: observation.windowStart,
        relevantUntil: observation.relevantUntil,
      },
      observation.citations,
      now,
      observation.claims.map((c) => ({ evidenceDocId: c.docId, evidenceQuote: c.quote })),
    );
  } catch {
    // Unreadable or oversized evidence is the stale path's concern, not a verdict.
    return null;
  }
  if (!input) return null;
  const timeout = AbortSignal.timeout(VERIFIER_FOREGROUND_DEADLINE_MS);
  const bounded = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const stale = new Error("Observation evidence changed during review");
  const beforeAttempt = () => {
    checkScope();
    // A correction or pending document removal need not advance the erasure
    // generation. Recheck after queueing and before any repair request.
    if (!currentMorningObservationIds(deps.db, [observation.id], now).size) throw stale;
  };
  try {
    const verifier = await raceAbort(deps.getEntailmentVerifier(bounded), bounded);
    if (!verifier) return null;
    beforeAttempt();
    bounded.throwIfAborted();
    const verdict = await raceAbort(
      verifier.verify({ ...input, signal: bounded, beforeAttempt }),
      bounded,
    );
    if (verdict.label !== "entailment") return "rejected";
    return observation.claims.map((claim) => ({ ...claim, verification: "entailed" as const }));
  } catch (err) {
    checkScope();
    if (err === stale) return null; // The final freshness pass drops stale observations.
    deps.log.warn(
      `observation ${observation.id}: verifier unavailable, shipping unverified (${err instanceof Error ? err.message : String(err)})`,
    );
    return null;
  }
}

export async function recheckObservations(
  deps: ObservationRecheckDeps,
  input: { runId: string; day: string; signal?: AbortSignal },
): Promise<RecheckResult> {
  input.signal?.throwIfAborted();
  const { tasks, current: scopeCurrent } = captureObservationScope(deps);
  const checkScope = () => {
    input.signal?.throwIfAborted();
    if (!scopeCurrent()) throw new Error("Morning recheck permissions changed");
  };
  const now = deps.clock();
  const dropped: RecheckResult["dropped"] = [];
  for (const id of await deps.writes.expireObservations(now))
    dropped.push({ id, reason: "expired" });
  checkScope();

  const drop = async (
    observation: ObservationRow,
    reason: ObservationCloseReason,
    scores?: ObservationScores,
  ) => {
    if (
      await deps.writes.transitionObservation(
        observation.id,
        { state: "dropped", reason, ...(scores ? { scores } : {}) },
        now,
      )
    )
      dropped.push({ id: observation.id, reason });
  };

  const decision = deps.getDecision();
  const thresholds = deps.thresholds();
  const candidates: ObservationRow[] = [];
  const held: string[] = [];
  const open = listOpenObservations(deps.db);
  const current = currentMorningObservationIds(
    deps.db,
    open.map((o) => o.id),
    now,
  );
  for (const observation of open) {
    checkScope();
    if (!tasks && observation.relatedLoopIds.length > 0) {
      held.push(observation.id);
      continue;
    }
    const excluded = deps.sourceFence?.excludedDocuments([
      ...observation.citations,
      ...observation.claims.map((claim) => claim.docId),
    ]);
    if (
      !current.has(observation.id) ||
      evidenceGone(deps.db, observation) ||
      claimQuoteGone(deps.db, observation, excluded)
    ) {
      await drop(observation, "stale");
      continue;
    }
    if (loopsAllResolved(deps.db, observation)) {
      await drop(observation, "superseded");
      continue;
    }
    // Not open yet: it stays live, unjudged, for the brief of the day its
    // window opens. Shipping it now would close it before it matters.
    if (observation.windowStart !== null && cognitionSpendDay(observation.windowStart) > input.day)
      continue;
    let scores = observation.scores ?? observation.notedScores;
    if (decision) {
      const payloadCapture = salienceDecisionCapture(deps.db, observation);
      const ownerInterest = deps.interest
        ? await raceAbort(
            deps.interest.lookup({ text: salienceInterestQuery(observation), includeTasks: tasks }),
            input.signal,
          )
        : null;
      checkScope();
      if (deps.interest && !currentMorningObservationIds(deps.db, [observation.id], now).size) {
        await drop(observation, "stale");
        continue;
      }
      const judging = judgeSalience(
        decision,
        {
          summary: observation.summary,
          why: observation.why,
          userAuthored: observation.userAuthored,
          notedAt: observation.createdAt,
          windowStart: observation.windowStart,
          relevantUntil: observation.relevantUntil,
          sources: observationSources(
            deps.db,
            observation.citations.filter((id) => !excluded?.has(id)),
          ),
          ...(tasks ? { sinceNoted: sinceNoted(deps.db, observation) } : {}),
          ownerInterest,
        },
        now,
        {
          recordSpend: deps.recordSpend,
          log: deps.log,
          signal: input.signal,
        },
      );
      const judged = await raceAbort(judging, input.signal);
      checkScope();
      await recordSalienceDecision(
        { recordDecision: (record) => deps.writes.recordCognitionDecision(record) },
        {
          runId: input.runId,
          observation,
          judged,
          verdict: salienceVerdict(judged.scores, thresholds),
          threshold: thresholds.minConsequence,
          lane: "recheck",
          now,
          payloadCapture,
        },
      );
      checkScope();
      if (judged.scores.consequence !== null) scores = judged.scores;
    }
    const verdict = salienceVerdict(scores, thresholds);
    if (verdict === "already_known") {
      await drop(observation, "already_known", scores ?? undefined);
      continue;
    }
    if (verdict === "hold") {
      if (
        await deps.writes.transitionObservation(
          observation.id,
          { state: "held", reason: "below_bar", scores },
          now,
        )
      )
        held.push(observation.id);
      continue;
    }
    if (scores) await deps.writes.recordObservationScores(observation.id, scores, now);
    checkScope();
    // Being unable to read its evidence is not a verdict on the observation.
    const verified = excluded?.size
      ? null
      : await verifyClaims(deps, observation, now, input.signal, checkScope);
    checkScope();
    if (
      verified === "rejected" &&
      !currentMorningObservationIds(deps.db, [observation.id], now).has(observation.id)
    ) {
      await drop(observation, "stale");
      continue;
    }
    if (verified === "rejected") {
      await drop(observation, "unsupported", scores ?? undefined);
      continue;
    }
    // A retried ranking may have retained a positive from a prior pass.
    // Only this pass can vouch for the evidence it actually checked.
    const claims =
      verified ??
      (observation.claims.some((c) => c.verification === "entailed")
        ? observation.claims.map((c) => ({ ...c, verification: "unverified" as const }))
        : observation.claims);
    if (claims !== observation.claims)
      await deps.writes.recordObservationClaims(observation.id, claims, now);
    candidates.push({ ...observation, scores, claims });
  }
  // Judging a later observation can take long enough for an earlier one
  // to lose its support or be withdrawn. Terminal user decisions win.
  checkScope();
  const fresh = currentMorningObservationIds(
    deps.db,
    candidates.map((o) => o.id),
    now,
  );
  for (const observation of candidates) {
    if (fresh.has(observation.id)) continue;
    await drop(observation, "stale");
    checkScope();
  }
  const shipped = candidates.filter((o) => fresh.has(o.id)).sort(compareSalience);
  await deps.writes.replaceMorningBriefItems(
    input.day,
    input.runId,
    shipped.map((c) => c.id),
  );
  checkScope();
  return { shipped, held, dropped };
}

/**
 * The subjects a salience judgement reads: the observation's knowledge node
 * and its cited documents. Captured before the judgement reads them.
 */
export function salienceDecisionCapture(
  db: Database.Database,
  observation: Pick<ObservationRow, "id" | "citations">,
): DecisionPayloadCapture | undefined {
  return (
    captureOwnerDecisionPayload(
      db,
      { kind: "observation", id: observation.id },
      observation.citations,
    ) ?? undefined
  );
}

/**
 * Ledger one salience judgement, anchored to the observation's first cited
 * document. An observation that cites none (one the user wrote) leaves the
 * row's anchors empty; its request and answer then live only in the payload
 * store, fenced by the observation's node.
 */
export async function recordSalienceDecision(
  deps: { recordDecision: (record: CognitionDecisionRecord) => Promise<void> },
  input: {
    runId: string;
    observation: Pick<ObservationRow, "id" | "citations">;
    judged: Awaited<ReturnType<typeof judgeSalience>>;
    verdict: ReturnType<typeof salienceVerdict>;
    threshold: number;
    lane: "note" | "recheck";
    now: number;
    payloadCapture?: DecisionPayloadCapture;
  },
): Promise<void> {
  const documentId = input.observation.citations[0] ?? null;
  const { judgement } = input.judged;
  await deps.recordDecision({
    id: `decision_${randomUUID()}`,
    runId: input.runId,
    documentId,
    subjectDocumentId: documentId,
    purpose: "observation-salience",
    lane: input.lane,
    rubricVersion: OBSERVATION_SALIENCE_RUBRIC,
    contentHash: null,
    requestedModelId: judgement.modelId,
    modelId: judgement.score === null ? null : judgement.modelId,
    requestJson: documentId === null ? null : judgement.requestJson,
    responseJson: documentId === null ? null : judgement.responseJson,
    ...(input.payloadCapture
      ? {
          payloadCapture: input.payloadCapture,
          payload: {
            requestJson: judgement.requestJson,
            responseJson: judgement.responseJson,
            error: judgement.error,
          },
        }
      : {}),
    score: judgement.score,
    threshold: input.threshold,
    verdict: judgement.score === null ? "unavailable" : input.verdict === "ship" ? "pass" : "skip",
    error: judgement.error,
    reusedFrom: null,
    recordId: input.observation.id,
    enforced: true,
    latencyMs: judgement.latencyMs,
    inputTokens: judgement.inputTokens,
    createdAt: input.now,
  });
}
