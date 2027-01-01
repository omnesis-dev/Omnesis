// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Protect recent decisions and learn from explicit corrections. Verify facts
 * against quotes and wording against the accepted intent. A failed wording
 * check can leave the task alone without adding another approval request.
 */

import { hostTimeZone } from "@omnesis/core";
import type { TaskChecks, TaskRef } from "./task-checks.js";
import type {
  OpenLoopRow,
  OpenLoopState,
  ProposedTaskChange,
  TaskAuthoredField,
} from "../storage/types.js";

/**
 * The proposal a run's update makes to one of the user's own tasks, or null
 * when the update changes nothing the user owns. Resolving proposes
 * completion or striking; other field changes propose an edit. A snooze is
 * not proposed: when to do a task is the user's call.
 */
export function taskProposalFor(
  loop: Pick<OpenLoopRow, "state" | "title" | "description" | "deadline">,
  change: { state?: OpenLoopState; title?: string; description?: string; deadline?: unknown },
): Pick<ProposedTaskChange, "kind" | "fields"> | null {
  if (change.state === "done" && loop.state !== "done") return { kind: "complete" };
  if (change.state === "dismissed" && loop.state !== "dismissed") return { kind: "strike" };
  const fields: NonNullable<ProposedTaskChange["fields"]> = {};
  if (change.title !== undefined && change.title !== loop.title) fields.title = change.title;
  if (change.description !== undefined && change.description !== loop.description)
    fields.description = change.description;
  if (
    change.deadline !== undefined &&
    JSON.stringify(change.deadline) !== JSON.stringify(loop.deadline)
  )
    fields.deadline = change.deadline;
  return Object.keys(fields).length > 0 ? { kind: "edit", fields } : null;
}

/** The Brain's account of why a task changes. */
export interface TaskChangeEvidence {
  /** The specific fact that establishes the change, as one sentence. */
  fact: string;
  /** Whether a source states the fact (`explicit`) or the Brain concluded it (`inferred`). */
  basis: "explicit" | "inferred";
}

/** A change this policy lets apply on its own. */
export interface AutoApplicableChange {
  kind: "complete" | "edit";
  fields?: { title?: string; description?: string; deadline?: unknown };
}

export type TaskAutoApplyPlan =
  | {
      eligible: true;
      change: AutoApplicableChange;
      /**
       * What the evidence must establish for the change to apply; absent
       * when the change is context that needs no proof.
       */
      claim?: string;
    }
  | { eligible: false; why: string };

/** What the entailment verifier answered, or why it did not. */
export type TaskEvidenceVerdict = "entailment" | "neutral" | "contradiction" | "unavailable";

/**
 * Whether a change could apply on its own, and the claim the verifier must
 * confirm when it rests on a fact. `proposal` is the change as
 * `taskProposalFor` reads it.
 */
export function planTaskAutoApply(input: {
  enabled: boolean;
  loop: Pick<OpenLoopRow, "title" | "description" | "deadline" | "state">;
  proposal: Pick<ProposedTaskChange, "kind" | "fields">;
  authored: ReadonlySet<TaskAuthoredField>;
  cautious?: ReadonlySet<TaskAuthoredField>;
  evidence: TaskChangeEvidence | undefined;
}): TaskAutoApplyPlan {
  const { loop, proposal, authored, evidence } = input;
  if (!input.enabled) return no("automatic task changes are turned off");
  if (proposal.kind === "strike") return no("striking a task is always the user's call");
  if (
    input.cautious &&
    [...input.cautious].some((field) =>
      field === "state" ? proposal.kind === "complete" : proposal.fields?.[field] !== undefined,
    )
  )
    return no("the user corrected a similar change");

  const fact = statedFact(evidence);

  if (proposal.kind === "complete") {
    if (authored.has("state")) return no("the user reopened this task");
    if (typeof fact !== "string") return no(fact.why);
    return {
      eligible: true,
      change: { kind: "complete" },
      claim: `${withStop(fact)} So this is done: ${withStop(loop.title)}${loop.description.trim() ? " Task details: " + loop.description.trim() : ""}`,
    };
  }

  const fields = proposal.fields ?? {};
  if (fields.scheduledFor !== undefined) return no("when to do a task is the user's call");
  const change: NonNullable<AutoApplicableChange["fields"]> = {};
  const claims: string[] = [];
  if (fields.title !== undefined) {
    if (authored.has("title")) return no("the user wrote this title");
    change.title = fields.title;
  }
  if (fields.description !== undefined) {
    if (
      authored.has("description") &&
      descriptionAddition(loop.description, fields.description) === null
    )
      return no("the user wrote this description");
    change.description = fields.description;
  }
  if (fields.deadline !== undefined) {
    if (authored.has("deadline")) return no("the user set this deadline");
    if (typeof fact !== "string") return no(fact.why);
    if (evidence?.basis !== "explicit") return no("the deadline rests on an inference");
    const title =
      fields.title && fields.title !== loop.title
        ? `${JSON.stringify(loop.title)} (retitled ${JSON.stringify(fields.title)})`
        : JSON.stringify(loop.title);
    if (fields.deadline === null) {
      claims.push(`${withStop(fact)} The task ${title} has no deadline.`);
    } else {
      // The verifier must prove the actual mutation. An opaque or approximate
      // deadline can still be proposed, but has no safe automatic interpretation.
      const deadline = fields.deadline;
      if (
        typeof deadline !== "object" ||
        !("date" in deadline) ||
        !("type" in deadline) ||
        Object.keys(deadline).some((k) => k !== "date" && k !== "type") ||
        (deadline.type !== "by" && deadline.type !== "on_day") ||
        typeof deadline.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(deadline.date) ||
        !Number.isFinite(Date.parse(deadline.date)) ||
        new Date(deadline.date).toISOString().slice(0, 10) !== deadline.date
      )
        return no("the deadline needs a precise calendar day and a known deadline type");
      claims.push(
        `${withStop(fact)} The task ${title} is due ${deadline.type === "by" ? "by" : "on"} ${deadline.date} (local calendar day in ${hostTimeZone()}).`,
      );
    }
    change.deadline = fields.deadline;
  }
  if (Object.keys(change).length === 0) return no("nothing to change");
  return {
    eligible: true,
    change: { kind: "edit", fields: change },
    ...(claims.length > 0 ? { claim: claims.join(" ") } : {}),
  };
}

/**
 * The final call: an eligible change that rests on a fact applies only on an
 * entailment verdict; context applies as planned. Returns why it stays a
 * proposal otherwise.
 */
export function decideTaskAutoApply(
  plan: TaskAutoApplyPlan,
  verdict: TaskEvidenceVerdict | null,
): { apply: true; change: AutoApplicableChange } | { apply: false; why: string } {
  if (!plan.eligible) return { apply: false, why: plan.why };
  if (plan.claim === undefined) return { apply: true, change: plan.change };
  switch (verdict) {
    case "entailment":
      return { apply: true, change: plan.change };
    case "neutral":
      return { apply: false, why: "the evidence does not establish the change" };
    case "contradiction":
      return { apply: false, why: "the evidence contradicts the change" };
    case "unavailable":
    case null:
      return { apply: false, why: "the evidence could not be verified" };
  }
}

/**
 * The text a new description adds to the current one, or null when it
 * changes or removes what was there.
 */
export function descriptionAddition(current: string, next: string): string | null {
  const before = current.trim();
  const after = next.trim();
  if (!after.startsWith(before)) return null;
  const added = after.slice(before.length).trim();
  return added.length > 0 ? added : null;
}

/** The stated fact a change can rest on, or why there is none. */
function statedFact(evidence: TaskChangeEvidence | undefined): string | { why: string } {
  if (!evidence) return { why: "no evidence was stated" };
  const fact = evidence.fact.trim();
  return fact ? fact : { why: "no evidence was stated" };
}

/**
 * Use the same intent check at write time and when settling old proposals.
 * Different intent or a consequential mixed edit needs review. Weak evidence
 * for wording alone can wait for a better update.
 */
export async function checkTaskIntent(
  decision: ReturnType<typeof decideTaskAutoApply>,
  checks: TaskChecks | undefined,
  task: TaskRef & { before: Pick<OpenLoopRow, "title" | "description"> },
  signal?: AbortSignal,
  verifyAddition?: (claim: string) => Promise<boolean>,
): Promise<ReturnType<typeof decideTaskAutoApply> | { apply: false; skip: true; why: string }> {
  if (!decision.apply) return decision;
  const fields = decision.change.fields;
  if (fields?.title === undefined && fields?.description === undefined) return decision;
  const verdict = await checks?.sameTask(
    {
      ...task,
      after: {
        title: fields.title ?? task.before.title,
        description: fields.description ?? task.before.description,
      },
    },
    signal,
  );
  if (verdict === "same") return decision;
  // An installation without a decision model can still verify a sourced
  // addition. Never use this route to override a failed or uncertain check.
  if (
    (verdict === undefined || verdict === "unchecked") &&
    verifyAddition &&
    fields.title === undefined &&
    fields.deadline === undefined &&
    fields.description !== undefined
  ) {
    const added = descriptionAddition(task.before.description, fields.description);
    if (added && (await verifyAddition(`For the task “${task.before.title}”: ${added}`)))
      return decision;
  }
  if (verdict === "different")
    return { apply: false, why: "the edit may describe a different task" };
  const why = "the same intent could not be confirmed";
  return fields.deadline !== undefined ? { apply: false, why } : { apply: false, skip: true, why };
}

function no(why: string): TaskAutoApplyPlan {
  return { eligible: false, why };
}

function withStop(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
