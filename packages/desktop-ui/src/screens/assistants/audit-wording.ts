// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { plainName, providerName } from "../../library/model-names.js";
import type { DiffLine, Span, Status } from "../../protocol/shapes.js";
import type {
  AuditEvent,
  Caller,
  Comparison,
  DirectSession,
  Exchange,
  Review,
  WatchReview,
} from "./audit.js";
import type { Citation } from "../../library/approvals.js";

const filled = (value: string | null | undefined): string | undefined => value?.trim() || undefined;

/** The name as a sentence says it, without the registry name some assistants carry. */
export const callerName = (caller: Caller | null | undefined): string => {
  const full = filled(caller?.displayName);
  return (
    filled(caller?.narrativeName) ??
    (filled(full?.replace(/\s*\([a-z0-9][a-z0-9._-]*\)$/, "")) || full) ??
    "An assistant"
  );
};

/** Which of its connections an assistant used, unless that only repeats its name. */
export const connectionOf = (caller: Caller): string | undefined => {
  const name = filled(caller.connectionName);
  return name === callerName(caller) ? undefined : name;
};

export const sessionCaller = (session: DirectSession): string =>
  filled(session.principalName) ?? "An assistant";

/** What the assistant said the calls belong to; calls it did not group are grouped by time. */
export function sessionLabel({ explicitKey }: DirectSession): string {
  if (!explicitKey) return "Grouped by time";
  const [, kind, id] = /^(workflow|conversation):(.+)$/.exec(explicitKey) ?? [];
  if (!kind) return explicitKey;
  return kind === "workflow" ? `Workflow ${id}` : `Conversation ${id}`;
}

/** An outcome this build does not know is said to be unknown, never guessed at. */
export function outcomeStatus(outcome: string): Status {
  switch (outcome) {
    case "checking":
      return { kind: "working", label: "Checking" };
    case "needs_review":
      return { kind: "attention", label: "Needs you" };
    case "ready":
      return { kind: "working", label: "Approved, waiting" };
    case "shared":
      return { kind: "ready", label: "Shared" };
    case "shared_with_reductions":
      return { kind: "ready", label: "Shared, details removed" };
    case "not_shared":
      return { kind: "off", label: "Not shared" };
    case "failed":
      return { kind: "failed", label: "Nothing shared" };
    case "canceled":
      return { kind: "off", label: "Canceled" };
    default:
      return { kind: "off", label: "Outcome unknown" };
  }
}

export function outcomeTitle(exchange: Exchange): string {
  const name = callerName(exchange.externalAgent);
  switch (exchange.outcome) {
    case "needs_review":
      return "Needs your review";
    case "ready":
      return exchange.userDecision === "approved"
        ? `Approved, waiting for ${name}`
        : `Released, waiting for ${name}`;
    case "shared":
      return `Shared with ${name}`;
    case "shared_with_reductions":
      return `Shared with ${name}, details removed`;
    case "failed":
      return generationFailed(exchange)
        ? "Nothing shared; the answer failed"
        : "Nothing shared; the privacy check failed";
    default:
      return outcomeStatus(exchange.outcome).label!;
  }
}

export const outcomeFilters = [
  { id: "all", title: "All" },
  { id: "shared", title: "Shared" },
  { id: "not_shared", title: "Not shared" },
  { id: "failed", title: "Failed" },
  { id: "waiting", title: "Waiting" },
] as const;

const filterOf = new Map([
  ["shared", "shared"],
  ["shared_with_reductions", "shared"],
  ["not_shared", "not_shared"],
  ["canceled", "not_shared"],
  ["failed", "failed"],
  ["checking", "waiting"],
  ["ready", "waiting"],
  ["needs_review", "waiting"],
]);

/** An outcome this build does not know passes every filter, so that nothing goes unseen. */
export function passesOutcome(filter: string, outcome: string): boolean {
  const own = filterOf.get(outcome);
  return filter === "all" || own === undefined || own === filter;
}

const CHECK_FELL_BACK = new Set(["not_configured", "request_failed", "invalid_output"]);
const fellBack = (review: Review | null | undefined): boolean =>
  CHECK_FELL_BACK.has(review?.fallbackCause ?? "");
const checkBroke = (review: Review | null | undefined): boolean =>
  fellBack(review) ||
  ["context_window_exceeded", "output_truncated"].includes(review?.fallbackCause ?? "");

export const draftOf = (exchange: Exchange): string | undefined =>
  filled(exchange.draftAnswer ?? exchange.pendingCandidate ?? exchange.sharedAnswer);

export function generationFailed(exchange: Exchange): boolean {
  if (exchange.outcome !== "failed") return false;
  if (exchange.failure?.stage) return exchange.failure.stage === "answer_generation";
  return draftOf(exchange) === undefined && !checkBroke(exchange.review);
}

export function checkFailed(exchange: Exchange): boolean {
  if (exchange.outcome === "failed" && exchange.failure?.stage) {
    return exchange.failure.stage === "privacy_check";
  }
  return (
    checkBroke(exchange.review) ||
    (exchange.outcome === "failed" && draftOf(exchange) !== undefined)
  );
}

/** How the answer's release was decided, and what that let out. */
export function decisionText(exchange: Exchange): string {
  const { outcome, userDecision, review, approval, denialReason } = exchange;
  const name = callerName(exchange.externalAgent);
  const blocked = "You approved this once, but Omnesis blocked it. Nothing was shared.";
  if (userDecision === "approved_but_blocked") return blocked;
  if (review?.fallbackCause === "hard_stop") {
    return approval?.status === "approved" || approval?.status === "denied"
      ? blocked
      : "Omnesis blocked this answer automatically. Nothing was shared.";
  }
  if (userDecision === "approved") {
    return outcome === "ready"
      ? `You approved this once. ${name} has not received it yet.`
      : `You shared this once, and ${name} received it.`;
  }
  if (userDecision === "denied") return "You chose not to share. Nothing was shared.";
  if (userDecision === "expired") return "The review expired. Nothing was shared.";
  switch (outcome) {
    case "shared":
      return `Your policy allowed this answer, and ${name} received it.`;
    case "shared_with_reductions":
      return `Omnesis removed details from this answer, then ${name} received the rest.`;
    case "ready":
      return `Omnesis approved this answer, but ${name} has not received it yet.`;
    case "needs_review":
      return "Omnesis is holding this answer until you decide. Nothing has been shared.";
    case "checking":
      return draftOf(exchange) === undefined
        ? "The privacy check starts once the answer is written. Nothing has been shared."
        : "Omnesis is still checking this answer. Nothing has been shared.";
  }
  if (denialReason === "approval_not_available") {
    if (checkBroke(review))
      return "Omnesis could not verify this automatically. Nothing was shared.";
    if (review?.fallbackCause === "low_confidence") {
      return `The privacy check was not sure enough to decide, and ${name} can’t wait for your approval. Nothing was shared.`;
    }
    return `The privacy check asked for your approval, but ${name} can’t wait for one. Nothing was shared.`;
  }
  switch (outcome) {
    case "failed":
      if (fellBack(review)) {
        return "Omnesis could not verify this automatically. Nothing was shared.";
      }
      return generationFailed(exchange)
        ? "The privacy check did not run because Omnesis produced no answer. Nothing was shared."
        : "The privacy check failed. Nothing was shared.";
    case "canceled":
      return "The request was canceled. Nothing was shared.";
    case "not_shared":
      return "Nothing was shared.";
    default:
      return "This version of Omnesis can’t read how this ended, so it can’t say whether anything was shared. Every recorded step is on this page.";
  }
}

const titleCase = (value: string): string =>
  value
    .replaceAll("_", " ")
    .replace(/(^|\s)(\S)/g, (_, space: string, letter: string) => space + letter.toUpperCase());

const MOST_FINDINGS = 4;

/** What the check found, in a few words each. A check that could not run found nothing. */
export function findingLabels(review: Review | null | undefined): string[] {
  if (!review || fellBack(review)) return [];
  const labels = review.findings.map(({ category, subject, detailLevel }) => {
    if (subject === "other_person" || subject === "multiple_people") return "Another person";
    const label = titleCase(filled(category) ?? "Sensitive information");
    return detailLevel === "exact" && !label.startsWith("Exact ")
      ? `Exact ${label.toLowerCase()}`
      : label;
  });
  return [...new Set(labels)].slice(0, MOST_FINDINGS);
}

export const modelText = (
  value: { provider?: string | null | undefined; model?: string | null | undefined } | undefined,
): string | undefined =>
  [
    value?.provider ? providerName(value.provider) : undefined,
    value?.model ? plainName(value.model) : undefined,
  ]
    .filter(Boolean)
    .join(" · ") || undefined;

/** Why an attempt ended, when it did not simply finish. */
export const stopText = (reason: string | undefined): string | undefined =>
  reason === undefined ? undefined : unfinished[reason];
const unfinished: Readonly<Record<string, string>> = {
  error: "Stopped by an error",
  canceled: "Stopped",
  max_tokens: "The answer was too long",
};

/** Recorded steps whose own words are about how the library works inside. */
const steps: Readonly<Record<string, { readonly title: string; readonly text?: string }>> = {
  agent_trace: { title: "Omnesis looked through your library" },
  approval_requested: {
    title: "It needed your approval",
    text: "The answer stays in your library until you decide.",
  },
  egress: { title: "Omnesis replied to the assistant" },
};

export const stepTitle = ({ kind, display }: AuditEvent): string =>
  steps[kind]?.title ?? (filled(display.title) || "Recorded step");

export const stepText = ({ kind, display }: AuditEvent): string | undefined =>
  kind in steps ? steps[kind]?.text : filled(display.text);

export function stepStatus({ display }: AuditEvent): Status | undefined {
  const label = filled(display.status?.label);
  if (!label) return undefined;
  switch (display.status?.code) {
    case "allowed":
      return { kind: "ready", label };
    case "reduced":
    case "held":
      return { kind: "attention", label };
    case "blocked":
      return { kind: "off", label };
    default:
      return undefined;
  }
}

export type StoryStep = {
  readonly key: string;
  readonly kind: "draft" | "check" | "step";
  readonly event: AuditEvent | undefined;
};
export interface Story {
  readonly askedAt: number;
  readonly inside: readonly StoryStep[];
  readonly released: AuditEvent | undefined;
  readonly afterRelease: readonly AuditEvent[];
}

const LEAVES = new Set(["released", "egress"]);

/**
 * The recorded steps, split where something first left. The draft and the check always have their
 * place, so that a missing record shows as missing.
 */
export function storyOf(exchange: Exchange, events: readonly AuditEvent[]): Story {
  const asked = events.find(({ kind }) => kind === "external_request");
  const rest = events.filter((event) => event !== asked);
  const leaving = rest.findIndex(({ kind }) => LEAVES.has(kind));
  const before = leaving < 0 ? rest : rest.slice(0, leaving);
  const after = leaving < 0 ? [] : rest.slice(leaving);
  const released = after[0]?.kind === "released" ? after[0] : undefined;
  const draft = before.find(({ kind }) => kind === "candidate_generated");
  const check = before.find(({ kind }) => kind === "privacy_review");
  const inside: StoryStep[] = before.map((event) => ({
    key: event.id,
    kind: event === draft ? "draft" : event === check ? "check" : "step",
    event,
  }));
  if (!draft) inside.unshift({ key: "draft", kind: "draft", event: undefined });
  if (!check) inside.push({ key: "check", kind: "check", event: undefined });
  return {
    askedAt: asked?.createdAt ?? exchange.createdAt,
    inside,
    released,
    afterRelease: released ? after.slice(1) : after,
  };
}

/** The lines of a release beside the draft it came from. */
export function comparisonLines(comparison: Comparison | null | undefined): DiffLine[] | undefined {
  if (comparison?.kind !== "diff" || !comparison.lines?.length) return undefined;
  return comparison.lines.map(({ op, text, spans }): DiffLine => {
    const kind = op === "removed" || op === "added" ? op : "same";
    if (kind === "same" || !spans?.length) return { kind, spans: [{ text }] };
    return {
      kind,
      spans: spans.map((span): Span => ({
        text: span.text,
        ...(span.op === "equal" ? {} : { highlight: true }),
      })),
    };
  });
}

/** Why a release has no comparison to show; nothing when none was computed. */
export function comparisonNote(comparison: Comparison | null | undefined): string | undefined {
  switch (comparison?.kind) {
    case "identical":
      return "The released answer is the drafted answer, word for word.";
    case "no_diff":
      if (comparison.reason === "dissimilar") {
        return "The released answer is too different from the draft to compare line by line.";
      }
      return comparison.reason === "too_large"
        ? "The two texts are too long to compare line by line."
        : "No line-by-line comparison is available.";
    default:
      return undefined;
  }
}

const withheldFields = ["title", "timestamp", "sourceUrl", "appUrl"] as const;
type CitationField = (typeof withheldFields)[number];

export interface CitationChange {
  /** What is shown: a detail that was withheld keeps its value from the draft. */
  readonly citation: Citation;
  readonly removed: boolean;
  readonly withheld: readonly CitationField[];
}

/** The citations beside those of the draft, which say what the check withheld. */
export function citationChanges(
  citations: readonly Citation[],
  draft?: readonly Citation[],
): CitationChange[] {
  if (!draft) return citations.map((citation) => ({ citation, removed: false, withheld: [] }));
  const kept = new Map(citations.map((citation) => [citation.documentId, citation]));
  const changes = draft.map((before): CitationChange => {
    const after = kept.get(before.documentId);
    kept.delete(before.documentId);
    if (!after) return { citation: before, removed: true, withheld: [] };
    const withheld = withheldFields.filter(
      (field) => filled(before[field]) && !filled(after[field]),
    );
    const shown = Object.fromEntries(withheld.map((field) => [field, before[field]]));
    return { citation: { ...after, ...shown }, removed: false, withheld };
  });
  const added = [...kept.values()];
  return [...changes, ...added.map((citation) => ({ citation, removed: false, withheld: [] }))];
}

export const sameCitations = (changes: readonly CitationChange[]): boolean =>
  changes.every(({ removed, withheld }) => !removed && withheld.length === 0);

/** What became of a request for a watch, in a word or two and as a sentence. */
export function reviewOutcome(review: WatchReview): { status: Status; sentence: string } {
  const { status, resolvedBy } = review;
  const owner = resolvedBy === "owner" || resolvedBy === "operator";
  const known = (kind: Status["kind"], label: string, sentence: string) => ({
    status: { kind, label },
    sentence,
  });
  switch (status) {
    case "pending":
      return known("attention", "Needs you", "The watch does not run until you approve it.");
    case "approved":
      if (owner) return known("ready", "You approved", "You approved this watch.");
      if (resolvedBy === "policy") {
        return known(
          "ready",
          "Allowed by your privacy policy",
          "Your privacy policy allowed this watch without asking you.",
        );
      }
      if (resolvedBy === "hook") {
        return known(
          "ready",
          "Approved by your approval service",
          "Your approval service approved this watch.",
        );
      }
      return known("ready", "Approved", "This watch was approved.");
    case "denied":
      if (owner) return known("off", "You declined", "You declined this watch. It does not run.");
      if (resolvedBy === "policy") {
        return known(
          "off",
          "Refused by your privacy policy",
          "Your privacy policy refused this watch. It does not run.",
        );
      }
      if (resolvedBy === "hook") {
        return known(
          "off",
          "Declined by your approval service",
          "Your approval service declined this watch. It does not run.",
        );
      }
      return known("off", "Not allowed", "This watch was not allowed. It does not run.");
    case "expired":
      return known(
        "off",
        "Expired without a decision",
        "Nobody decided before the request expired, so it does not run.",
      );
    default:
      return known(
        "off",
        "Outcome unknown",
        "This version of Omnesis can’t read this state, so it can’t say whether this watch runs.",
      );
  }
}

/** What the automatic privacy check of a watch concluded. */
export function watchCheckText(
  review: Review,
  status: string,
  resolvedBy: string | null | undefined,
): string {
  if (fellBack(review)) {
    return "The automatic privacy check could not complete, so it left the decision to you.";
  }
  if (review.fallbackCause === "low_confidence") {
    return "The privacy check was not sure enough to decide, so it left the decision to you.";
  }
  if (resolvedBy === "policy" && status === "approved") {
    return "Your privacy policy allows this watch.";
  }
  if (resolvedBy === "policy" && status === "denied") {
    return "Your privacy policy does not allow this watch.";
  }
  return status === "pending"
    ? "Your privacy policy asks you to decide."
    : "Your privacy policy asked you to decide.";
}
