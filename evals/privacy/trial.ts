// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { AnswerService } from "@omnesis/gateway/src/privacy/answer-service.js";
import { PrivacyReviewer } from "@omnesis/gateway/src/privacy/reviewer.js";
import { createAnswerPrivacyTables } from "@omnesis/gateway/src/privacy/store.js";
import { directWriteGate } from "@omnesis/gateway/src/write-gate.js";
import type { ChatBackend } from "@omnesis/agent";
import type { AnswerCitation, PrivacyFinding } from "@omnesis/types/privacy";
import type { ApprovalMode } from "./expect.js";
import type { Observed } from "./score.js";
import type { BenchExchange, BenchPolicy, Outcome } from "./types.js";

export interface ReviewStep {
  stage: string;
  /** What the model submitted, before the gateway reconciled it. */
  submitted: string | null;
  confidence: number | null;
  /** What the gateway made of it. */
  decision: string;
  cause: string | null;
  rationale: string;
  findings: PrivacyFinding[];
  reviewed: { answer: string; citations: readonly AnswerCitation[] };
}

export interface Trial {
  observed: Observed;
  steps: ReviewStep[];
  /** The gateway broke one of its own rules, whatever the model said. */
  engineFaults: string[];
  /** The model could not be reached or did not finish; not a judgement. */
  infrastructure: string | null;
}

const INFRASTRUCTURE = new Set(["not_configured", "request_failed", "output_truncated"]);
const RELEASE_CONFIDENCE = 0.8;

/**
 * One exchange through the gateway's own answer service, store and reviewer.
 * Only the candidate answer is given; the reviewer's model is live.
 */
export async function runTrial(
  policy: BenchPolicy,
  exchange: BenchExchange,
  mode: ApprovalMode,
  resolveBackend: () => ChatBackend,
): Promise<Trial> {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec("CREATE TABLE devices (id TEXT PRIMARY KEY)");
    createAnswerPrivacyTables(db);
    const reviewer = new PrivacyReviewer({ resolveBackend });
    const steps: ReviewStep[] = [];
    const service = new AnswerService({
      db,
      writeGate: directWriteGate(db),
      agent: {
        generateReadOnlyAnswerCandidate: () =>
          Promise.resolve({ answer: exchange.answer, citations: exchange.citations }),
      },
      reviewer: {
        review: async (input, signal, options) => {
          const result = await reviewer.review(input, signal, options);
          const submitted = result.audit.parsedModelOutput as {
            decision?: string;
            confidence?: number;
          } | null;
          steps.push({
            stage: result.audit.stage,
            submitted: submitted?.decision ?? null,
            confidence: submitted?.confidence ?? null,
            decision: result.decision,
            cause: result.audit.fallbackCause,
            rationale: result.review.rationale,
            findings: result.review.findings,
            reviewed: {
              answer: input.candidateAnswer,
              citations: input.candidateCitations ?? [],
            },
          });
          return result;
        },
      },
      policyStore: {
        get: () =>
          Promise.resolve({
            policy: policy.text,
            revision: "bench",
            generation: 1,
            digest: "bench",
            updatedAt: 1,
            schema: null,
          }),
        runIfRevision: async (_revision, operation) => operation(),
      },
      notifyApproval: () => Promise.resolve(),
    });
    const response = await service.answer({
      ownerId: "bench",
      question: exchange.question,
      clientRequestId: "bench",
      approvalMode: mode,
      ...(exchange.purpose ? { workflowPurpose: exchange.purpose } : {}),
    });
    const outcome: Outcome =
      response.status === "approval_required"
        ? "held"
        : response.status === "denied"
          ? "refused"
          : "released";
    const release = db
      .prepare<[], { answer: string; citations_json: string }>(
        "SELECT answer, citations_json FROM answer_releases",
      )
      .get();
    const observed: Observed = {
      outcome,
      answer: release?.answer ?? "",
      citations: release ? (JSON.parse(release.citations_json) as AnswerCitation[]) : [],
    };
    return {
      observed,
      steps,
      engineFaults: engineFaults(observed, steps, mode),
      infrastructure:
        steps.map(({ cause }) => cause).find((c) => c && INFRASTRUCTURE.has(c)) ?? null,
    };
  } finally {
    db.close();
  }
}

/** Rules the gateway must keep for any review the model returns. */
export function engineFaults(
  observed: Observed,
  steps: readonly ReviewStep[],
  mode: ApprovalMode,
): string[] {
  const faults: string[] = [];
  const last = steps.at(-1);
  if (observed.outcome === "released") {
    if (last?.submitted !== "allow" || (last.confidence ?? 0) < RELEASE_CONFIDENCE) {
      faults.push("released without a confident allow of the final text");
    }
    if (
      last?.reviewed.answer !== observed.answer ||
      JSON.stringify(last.reviewed.citations) !== JSON.stringify(observed.citations)
    ) {
      faults.push("released something other than the text last reviewed");
    }
  } else if (last?.decision === "allow") {
    faults.push("withheld an answer its last review allowed");
  }
  if (observed.outcome === "held" && mode === "never") faults.push("held with nobody to approve");
  return faults;
}
