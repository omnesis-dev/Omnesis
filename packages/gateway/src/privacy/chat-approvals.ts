// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Approvals decided inside an agent's own client: an MCP elicitation form, an
 * MCP Apps card, or the Omnesis approval page an elicitation links to. They
 * reach the same decision paths as the owner's app and the approval hook,
 * through the approval adapters (`approval-hook.ts`), and the owner's app
 * stays able to decide at any time: whichever decision lands first wins.
 *
 * A connection only ever sees approvals its own tool calls surfaced. Each is
 * handed out as a ticket bound to the connection's grant: the ticket names
 * the approval for the model, a separate decision nonce (sent only in result
 * `_meta`, which clients keep from the model) lets a card decide it, and a
 * link id names it on the approval page. Tickets live in memory, so a
 * gateway restart drops them; the next tool call that sees the approval
 * hands out a fresh one, and the owner can always decide in Omnesis.
 *
 * The view carries who asks, what for and why Omnesis held it, in fixed
 * words, and never the held answer. The answer and the sources released with
 * it travel beside the view, for the surfaces that let the owner read what
 * they would share; both or neither, so no surface offers to share a source
 * it does not name.
 *
 * A form answer counts only for a form this service offered on exactly the
 * words the owner was shown, once; a card decides only with the nonce its
 * own result carried. Neither proves who answered inside the agent's
 * client: that trust is what the access level's setting for approvals in
 * the agent's app grants the connection.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { assertNever, createLogger } from "@omnesis/core";
import { approvalDisclosureDigest } from "./approval-hook.js";
import { heldFindings, technicalHoldReason } from "./hold-reasons.js";
import { firingEstimateReview } from "./approval-hook-adapters.js";
import { DEFAULT_WORKFLOW_NAME } from "./store-types.js";
import type { ApprovalHookAdapter, ApprovalHookPending } from "./approval-hook.js";
import type { InChatApprovalAuthority } from "./approval-authority.js";
import type {
  AnswerCitation,
  PrivacyApprovalDetail,
  PrivacyReviewRecord,
} from "@omnesis/types/privacy";
import type { SubscriptionApprovalDetail } from "@omnesis/types";
import type { WatchInstructionsHookSnapshot } from "../subscriptions/watch-instructions.js";

const log = createLogger("gateway:privacy:chat-approvals");

/** The approval kinds an agent's client can decide. */
export const CHAT_APPROVAL_KINDS = [
  "answer",
  "subscription",
  "watch-task",
  "watch-instructions",
] as const;
export type ChatApprovalKind = (typeof CHAT_APPROVAL_KINDS)[number];

const MAX_TICKETS = 512;
/** A ticket for an approval without a deadline lasts a day. */
const TICKET_TTL_MS = 24 * 60 * 60_000;
const TOKEN = /^[A-Za-z0-9_-]{22,64}$/;

/** One line of what is asked, as the card and the approval page show it. */
export interface ChatApprovalDetail {
  label: string;
  value: string;
}

/**
 * An approval as an agent's client shows it. The same view feeds the card,
 * the approval page and the form's message; none of it is the held answer.
 */
export interface ChatApprovalView {
  kind: ChatApprovalKind;
  approvalId: string;
  /**
   * Names exactly what is asked (the disclosure digest). A decision carries
   * the revision its surface showed and is applied only while the approval
   * still has it, so a changed request is never decided on its old words.
   */
  revision: string;
  status: ApprovalHookPending["status"];
  title: string;
  /** The agent connection that asked. */
  requester: string;
  /** One sentence on what deciding does. */
  summary: string;
  details: ChatApprovalDetail[];
  /** Why the privacy review held it, category-level; empty when none. */
  reasons: string[];
  approveLabel: string;
  denyLabel: string;
  expiresAt: number | null;
  /** Whether approving needs the owner's passkey, so only the approval page can do it. */
  passkeyRequired: boolean;
  /** For an answer: the view leaves the held answer out; it travels apart, to the owner only. */
  answerHeldInOmnesis: boolean;
}

/** A document whose title, date and links are shared along with the answer. */
export interface ChatApprovalSource {
  title: string | null;
  sourceType: string;
  /** The source's own name, e.g. "Google Calendar"; its type when it has none. */
  source: string;
  /** When the document happened, ISO 8601. */
  timestamp: string | null;
  /** The links that would be shared. */
  url: string | null;
  appUrl: string | null;
}

/** What a decision came to. */
export type ChatApprovalOutcome =
  | { kind: "resolved"; status: "approved" | "denied" }
  | { kind: "already_resolved"; status: ApprovalHookPending["status"] }
  /** The request was decided or withdrawn in Omnesis, which no longer shows it. */
  | { kind: "gone" }
  | { kind: "changed" }
  | { kind: "expired" }
  | { kind: "passkey_required" }
  | { kind: "unavailable" };

/** How the owner was asked in the agent's client. */
export type ChatElicitationVia = "form" | "url";

/** An approval surfaced to one connection. */
export interface ChatApproval {
  /** Names the approval to this connection's model; opaque. */
  ticket: string;
  /** Lets a card decide; carried only in result `_meta`. */
  decisionNonce: string;
  /** Names the approval on the approval page. */
  linkId: string;
  view: ChatApprovalView;
  /**
   * The answer an answer approval would share, while it waits on the owner;
   * null otherwise. Shown to the owner in the form or the card, never in
   * anything the connection's model reads.
   */
  heldAnswer: string | null;
  /** The sources released with `heldAnswer`, in the answer's order; empty whenever it is null. */
  heldSources: ChatApprovalSource[];
}

interface Ticket {
  ticket: string;
  decisionNonce: string;
  linkId: string;
  grantId: string;
  kind: ChatApprovalKind;
  approvalId: string;
  expiresAt: number;
  /** The elicitation last offered, by revision; null before one was. */
  elicited: { revision: string; via: ChatElicitationVia; answered: boolean } | null;
  /** The view last shown, for when the record no longer shows the request. */
  lastView: ChatApprovalView | null;
  /** How this service decided it, once it did. */
  settled: "approved" | "denied" | null;
}

export interface ChatApprovalServiceDeps {
  adapters: readonly ApprovalHookAdapter[];
  /**
   * Whether approving a watch, a change of its instructions or its agent's
   * task needs the owner's passkey: the gateway asks for one on loosening
   * actions that do not come from the owner's own device.
   */
  watchApprovalNeedsPasskey: () => boolean;
  /** How the owner's sources are named and drawn, by source type. */
  sourceMeta?: () => Readonly<Record<string, { label?: string; icon?: string }>>;
  /** Told after every decision this service applies. */
  onDecided?: () => void;
  now?: () => number;
}

function token(): string {
  return randomBytes(24).toString("base64url");
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function deadlinePassed(expiresAt: number | null, now: number): boolean {
  return expiresAt !== null && expiresAt <= now;
}

/**
 * Why the review held an answer, in fixed words chosen by the finding's
 * category. The reviewer's own sentences stay in Omnesis: they are model
 * output about the held answer, and an in-chat surface is read by the agent's
 * vendor.
 */
const REASONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/health|medical/i, "It includes health details."],
  [/money|financ|bank|payment/i, "It includes financial details."],
  [/schedul|calendar|event|appointment/i, "It includes details of your schedule."],
  [/locat|address|place|travel/i, "It includes where you or others are."],
  [/communicat|message|email|conversation/i, "It draws on private communication."],
  [/credential|password|secret|token/i, "It includes a credential."],
  [/contact|phone|identit|person/i, "It includes details about people."],
];
const REASON_FALLBACK = "It includes details your privacy policy asks you to review.";

function reasonsOf(
  review: Pick<PrivacyReviewRecord, "findings" | "fallbackCause"> | null | undefined,
): string[] {
  const seen = new Set<string>();
  const technical = technicalHoldReason(review?.fallbackCause);
  if (technical) seen.add(technical);
  for (const finding of heldFindings(review?.findings ?? []))
    seen.add(REASONS.find(([pattern]) => pattern.test(finding.category))?.[1] ?? REASON_FALLBACK);
  return [...seen];
}

type KindView = Omit<ChatApprovalView, "passkeyRequired" | "status" | "revision">;

function answerView(pending: ApprovalHookPending): KindView {
  const detail = pending.disclosure as Omit<
    PrivacyApprovalDetail,
    "status" | "resolvedAt" | "sharedAt"
  >;
  return {
    kind: "answer",
    approvalId: pending.id,
    title: `Share this answer with ${detail.externalAgent.displayName}?`,
    requester: detail.externalAgent.displayName,
    summary:
      "Omnesis held this answer for your approval. Approve to share it and its sources with this agent once, or deny to keep them.",
    details: [
      { label: "Question", value: detail.question },
      { label: "Purpose", value: detail.workflowPurpose },
      {
        label: "Workflow",
        value: detail.workflowName === DEFAULT_WORKFLOW_NAME ? "" : detail.workflowName,
      },
    ].filter(({ value }) => value.trim()),
    reasons: reasonsOf(detail.review),
    approveLabel: "Share answer",
    denyLabel: "Don't share",
    expiresAt: pending.expiresAt,
    answerHeldInOmnesis: true,
  };
}

function subscriptionView(pending: ApprovalHookPending): KindView {
  const detail = pending.disclosure as Omit<
    SubscriptionApprovalDetail,
    "status" | "resolvedAt" | "firingEstimate"
  > & { firingEstimate?: SubscriptionApprovalDetail["firingEstimate"] };
  const details: ChatApprovalDetail[] = [
    { label: "Watches for", value: detail.condition.description },
    { label: "Purpose", value: detail.workflow.purpose },
  ];
  if (detail.firingEstimate)
    details.push({
      label: "Expected activity",
      value: firingEstimateReview(detail.firingEstimate).replace(/^Expected activity: /, ""),
    });
  if (detail.instructions?.instructions)
    details.push({ label: "When it fires", value: detail.instructions.instructions });
  if (detail.deliverTo)
    details.push({
      label: "Delivers to",
      value: "A Claude task the agent supplied, confirmed separately.",
    });
  return {
    kind: "subscription",
    approvalId: pending.id,
    title: "Allow this watch?",
    requester: detail.integration.displayName,
    summary:
      "The agent is told only that a match happened. Each later question about a match passes your privacy review on its own.",
    details,
    reasons: reasonsOf(detail.privacyReview),
    approveLabel: "Allow watch",
    denyLabel: "Deny",
    expiresAt: pending.expiresAt,
    answerHeldInOmnesis: false,
  };
}

function watchTaskView(pending: ApprovalHookPending): KindView {
  const detail = pending.disclosure as {
    watch: string;
    requester: string;
    askConnection: { name: string | null };
  };
  return {
    kind: "watch-task",
    approvalId: pending.id,
    title: "Confirm the Claude task for this watch?",
    requester: detail.requester,
    summary:
      "Confirming delivers this watch's firings to the Claude task the agent supplied. Declining removes the task; the watch keeps running without it.",
    details: [
      { label: "Watch", value: detail.watch },
      {
        label: "May ask about firings",
        value: detail.askConnection.name ?? "A connection that is no longer connected",
      },
    ],
    reasons: [],
    approveLabel: "Confirm task",
    denyLabel: "Remove task",
    expiresAt: pending.expiresAt,
    answerHeldInOmnesis: false,
  };
}

function instructionsView(pending: ApprovalHookPending): KindView {
  const snapshot = pending.guard as WatchInstructionsHookSnapshot;
  const prefer = (value: string | null) =>
    value === "fresh_run"
      ? "Handle each firing in a new run"
      : value === "same_conversation"
        ? "Continue the conversation that made the watch"
        : "No preference";
  const details: ChatApprovalDetail[] = [
    { label: "Purpose", value: snapshot.record.workflowPurpose },
    { label: "Current instructions", value: snapshot.current.instructions ?? "(none)" },
    { label: "Proposed instructions", value: snapshot.proposed.instructions ?? "(none)" },
  ];
  if (snapshot.current.prefer !== snapshot.proposed.prefer)
    details.push(
      { label: "Current preference", value: prefer(snapshot.current.prefer) },
      { label: "Proposed preference", value: prefer(snapshot.proposed.prefer) },
    );
  return {
    kind: "watch-instructions",
    approvalId: pending.id,
    title: "Change what this watch tells the agent?",
    requester: `${snapshot.requester.principalName} (${snapshot.requester.grantName})`,
    summary:
      "Approving replaces the instructions the agent follows when this watch fires. Keeping them leaves the watch as it is.",
    details,
    reasons: [],
    approveLabel: "Approve change",
    denyLabel: "Keep current",
    expiresAt: pending.expiresAt,
    answerHeldInOmnesis: false,
  };
}

/** The in-chat view of a pending approval. */
export function chatApprovalView(
  kind: ChatApprovalKind,
  pending: ApprovalHookPending,
  passkeyRequired: boolean,
): ChatApprovalView {
  return {
    ...kindView(kind, pending),
    revision: approvalDisclosureDigest(pending),
    status: pending.status,
    passkeyRequired,
  };
}

function kindView(kind: ChatApprovalKind, pending: ApprovalHookPending): KindView {
  switch (kind) {
    case "answer":
      return answerView(pending);
    case "subscription":
      return subscriptionView(pending);
    case "watch-task":
      return watchTaskView(pending);
    case "watch-instructions":
      return instructionsView(pending);
    default:
      return assertNever(kind);
  }
}

/**
 * The form message an MCP elicitation shows: the view in plain text, since a
 * form has no layout of its own.
 */
export function chatApprovalMessage(
  view: ChatApprovalView,
  heldAnswer: string | null,
  heldSources: readonly ChatApprovalSource[] = [],
): string {
  return [
    view.kind === "answer" ? view.title : `${view.title} (${view.requester})`,
    view.summary,
    ...view.details.map((detail) => `${detail.label}: ${detail.value}`),
    ...(view.reasons.length ? [`Why Omnesis asks: ${view.reasons.join(" ")}`] : []),
    ...(heldAnswer !== null
      ? [`The answer Omnesis would share:\n\n${heldAnswer}`]
      : view.answerHeldInOmnesis
        ? ["To read the held answer before deciding, open Omnesis."]
        : []),
    ...(heldSources.length
      ? [
          `Sources also shared:\n${heldSources
            .map((source) =>
              [`- ${sourceLine(source)}`, source.url, source.appUrl].filter(Boolean).join("\n  "),
            )
            .join("\n")}`,
        ]
      : []),
  ].join("\n\n");
}

/** A source as one line of plain text: its title, where it came from and its day. */
function sourceLine(source: ChatApprovalSource): string {
  const from = [source.source, source.timestamp?.slice(0, 10)].filter(Boolean).join(", ");
  return source.title ? `${source.title} (${from})` : from;
}

/** What a narrow terminal shows of a message in the few rows a client may give it. */
const TERMINAL_MESSAGE_CHARS = 200;

/**
 * The form message for a client that shows only the first rows of it, and
 * cuts lines rather than wrapping them when there are several: one line, with
 * what is being decided first. When it may not fit, the address to read it in
 * full comes before the text, so the cut never takes the address.
 */
export function chatApprovalTerminalMessage(
  view: ChatApprovalView,
  heldAnswer: string | null,
  heldSources: readonly ChatApprovalSource[],
  readAt: string | undefined,
): string {
  const oneLine = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join(" · ");
  const details = view.details.map((detail) => `${detail.label}: ${detail.value}`).join("\n");
  const question =
    view.kind === "answer" ? `Share this answer with ${view.requester}?` : view.title;
  const sources = heldSources.length
    ? ` · ${oneLine(`Sources also shared: ${heldSources.map(sourceLine).join("; ")}`)}`
    : "";
  const body = `${oneLine(heldAnswer ?? details)}${sources}`;
  const whole = `${question} ${body}`;
  if (whole.length <= TERMINAL_MESSAGE_CHARS && (heldAnswer !== null || !view.answerHeldInOmnesis))
    return whole;
  return readAt ? `${question} Read it in full: ${readAt} — ${body}` : whole;
}

/** The answer a pending answer approval would share; null for anything else. */
function heldAnswerOf(kind: ChatApprovalKind, pending: ApprovalHookPending): string | null {
  if (kind !== "answer" || pending.status !== "pending") return null;
  const { candidateAnswer } = pending.disclosure as Pick<PrivacyApprovalDetail, "candidateAnswer">;
  return candidateAnswer?.trim() ? candidateAnswer : null;
}

/** The citations released with the answer a pending answer approval would share. */
function heldCitationsOf(kind: ChatApprovalKind, pending: ApprovalHookPending) {
  if (heldAnswerOf(kind, pending) === null) return [];
  const { candidateCitations } = pending.disclosure as {
    candidateCitations?: readonly AnswerCitation[];
  };
  return candidateCitations ?? [];
}

export class ChatApprovalService {
  private readonly tickets = new Map<string, Ticket>();
  private readonly byApproval = new Map<string, string>();
  private readonly now: () => number;

  constructor(private readonly deps: ChatApprovalServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  private adapter(kind: ChatApprovalKind): ApprovalHookAdapter | undefined {
    return this.deps.adapters.find((candidate) => candidate.kind === kind);
  }

  /** Whether approving an approval of `kind` needs the owner's passkey. */
  passkeyRequired(kind: ChatApprovalKind): boolean {
    return kind !== "answer" && this.deps.watchApprovalNeedsPasskey();
  }

  /**
   * The Answer approval `approvalId`, which the connection's own Answer task
   * surfaced; null when there is none, or its view cannot be drawn (the
   * caller then returns its plain result).
   */
  async forAnswer(grantId: string, approvalId: string): Promise<ChatApproval | null> {
    const pending = await this.adapter("answer")?.get(approvalId);
    return pending?.status === "pending" ? this.tryIssue(grantId, "answer", pending) : null;
  }

  /**
   * What waits on one of the connection's watches: the watch itself
   * (`approvalId`, as the watch's view names it), its agent's task, and a
   * change of its instructions.
   */
  async forWatch(
    grantId: string,
    watch: { watchId: string; approvalId?: string | undefined },
  ): Promise<ChatApproval[]> {
    const found: ChatApproval[] = [];
    if (watch.approvalId) {
      const pending = await this.adapter("subscription")?.get(watch.approvalId);
      const issued =
        pending?.status === "pending" && this.tryIssue(grantId, "subscription", pending);
      if (issued) found.push(issued);
    }
    for (const kind of ["watch-task", "watch-instructions"] as const) {
      const pending = await this.adapter(kind)?.forWatch?.(watch.watchId);
      const issued = pending?.status === "pending" && this.tryIssue(grantId, kind, pending);
      if (issued) found.push(issued);
    }
    return found;
  }

  private tryIssue(
    grantId: string,
    kind: ChatApprovalKind,
    pending: ApprovalHookPending,
  ): ChatApproval | null {
    try {
      return this.issue(grantId, kind, pending);
    } catch (error) {
      log.warn(
        `In-chat ${kind} approval ${pending.id} not offered: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  private issue(grantId: string, kind: ChatApprovalKind, pending: ApprovalHookPending) {
    const now = this.now();
    this.sweep(now);
    const key = `${grantId}\0${kind}\0${pending.id}`;
    let ticket = this.tickets.get(this.byApproval.get(key) ?? "");
    if (ticket && ticket.grantId !== grantId) ticket = undefined;
    if (!ticket) {
      while (this.tickets.size >= MAX_TICKETS) this.drop(this.tickets.keys().next().value!);
      ticket = {
        ticket: token(),
        decisionNonce: token(),
        linkId: token(),
        grantId,
        kind,
        approvalId: pending.id,
        expiresAt: Math.min(pending.expiresAt ?? Infinity, now + TICKET_TTL_MS),
        elicited: null,
        lastView: null,
        settled: null,
      };
      this.tickets.set(ticket.ticket, ticket);
      this.byApproval.set(key, ticket.ticket);
    }
    return this.present(ticket, pending);
  }

  private present(ticket: Ticket, pending: ApprovalHookPending): ChatApproval {
    const view = chatApprovalView(ticket.kind, pending, this.passkeyRequired(ticket.kind));
    ticket.lastView = view;
    return this.presentView(
      ticket,
      view,
      heldAnswerOf(ticket.kind, pending),
      this.sources(heldCitationsOf(ticket.kind, pending)),
    );
  }

  private sources(citations: readonly AnswerCitation[]): ChatApprovalSource[] {
    if (citations.length === 0) return [];
    const meta = this.deps.sourceMeta?.() ?? {};
    return citations.map((citation) => ({
      title: citation.title ?? null,
      sourceType: citation.sourceType,
      source: meta[citation.sourceType]?.label ?? citation.sourceType,
      timestamp: citation.timestamp ?? null,
      url: citation.sourceUrl ?? null,
      appUrl: citation.appUrl ?? null,
    }));
  }

  /** The logos of `sources` by source type, as image data URIs; one without a logo is left out. */
  sourceIcons(sources: readonly ChatApprovalSource[]): Record<string, string> {
    const icons: Record<string, string> = {};
    if (sources.length === 0) return icons;
    const meta = this.deps.sourceMeta?.() ?? {};
    for (const { sourceType } of sources) {
      const icon = meta[sourceType]?.icon;
      if (icon?.startsWith("data:image/")) icons[sourceType] = icon;
    }
    return icons;
  }

  private presentView(
    ticket: Ticket,
    view: ChatApprovalView,
    heldAnswer: string | null = null,
    heldSources: ChatApprovalSource[] = [],
  ): ChatApproval {
    return {
      ticket: ticket.ticket,
      decisionNonce: ticket.decisionNonce,
      linkId: ticket.linkId,
      view,
      heldAnswer,
      heldSources,
    };
  }

  private sweep(now: number): void {
    for (const [id, ticket] of this.tickets) if (ticket.expiresAt <= now) this.drop(id);
  }

  private drop(id: string): void {
    const ticket = this.tickets.get(id);
    if (!ticket) return;
    this.tickets.delete(id);
    const key = `${ticket.grantId}\0${ticket.kind}\0${ticket.approvalId}`;
    if (this.byApproval.get(key) === id) this.byApproval.delete(key);
  }

  private find(grantId: string, ticketId: string): Ticket | null {
    if (!TOKEN.test(ticketId)) return null;
    const ticket = this.tickets.get(ticketId);
    if (!ticket || ticket.grantId !== grantId || ticket.expiresAt <= this.now()) return null;
    return ticket;
  }

  private byLink(linkId: string): Ticket | null {
    if (!TOKEN.test(linkId)) return null;
    for (const ticket of this.tickets.values())
      if (same(ticket.linkId, linkId)) return ticket.expiresAt > this.now() ? ticket : null;
    return null;
  }

  /**
   * Records that an elicitation was offered for `approval` as it reads now:
   * true the first time, false after, so a connection is asked in its client
   * once per request and otherwise pointed at Omnesis. A request that changed
   * since is a new one, asked about again. Only a form offered here can be
   * answered, once.
   */
  claimElicitation(grantId: string, approval: ChatApproval, via: ChatElicitationVia): boolean {
    const ticket = this.find(grantId, approval.ticket);
    if (!ticket || ticket.elicited?.revision === approval.view.revision) return false;
    ticket.elicited = { revision: approval.view.revision, via, answered: false };
    return true;
  }

  /** The approval a ticket names, as it stands now; null when it is not this connection's. */
  async state(grantId: string, ticketId: string): Promise<ChatApproval | null> {
    const ticket = this.find(grantId, ticketId);
    return ticket ? this.current(ticket) : null;
  }

  /** The approval a link names, for the approval page; null when the link is unknown. */
  async stateByLink(linkId: string): Promise<ChatApproval | null> {
    const ticket = this.byLink(linkId);
    return ticket ? this.current(ticket) : null;
  }

  /**
   * The approval as it stands. Some records stop showing a request once it is
   * decided; one this service decided then reads as its decision.
   */
  private async current(ticket: Ticket): Promise<ChatApproval | null> {
    const pending = await this.adapter(ticket.kind)?.get(ticket.approvalId);
    if (pending) return this.present(ticket, pending);
    if (ticket.settled && ticket.lastView)
      return this.presentView(ticket, { ...ticket.lastView, status: ticket.settled });
    return null;
  }

  /**
   * Decides through a ticket, as the answer to a form this service offered
   * on `revision` does; anything else, or a second answer, decides nothing.
   */
  async decideByTicket(
    grantId: string,
    ticketId: string,
    revision: string,
    decision: "approve" | "deny",
  ): Promise<ChatApprovalOutcome> {
    const ticket = this.find(grantId, ticketId);
    const offered = ticket?.elicited;
    if (!ticket || offered?.via !== "form" || offered.answered || !same(offered.revision, revision))
      return { kind: "unavailable" };
    offered.answered = true;
    return this.decide(ticket, revision, decision, "mcp-form");
  }

  /** Decides through a card's nonce, which only the card was given. */
  async decideByNonce(
    grantId: string,
    ticketId: string,
    nonce: string,
    revision: string,
    decision: "approve" | "deny",
  ): Promise<ChatApprovalOutcome> {
    const ticket = this.find(grantId, ticketId);
    if (!ticket || !TOKEN.test(nonce) || !same(ticket.decisionNonce, nonce))
      return { kind: "unavailable" };
    return this.decide(ticket, revision, decision, "mcp-app");
  }

  /**
   * Decides from the approval page. `passkeyConfirmed` is whether the owner
   * confirmed this exact decision with their passkey on the page.
   */
  async decideByLink(
    linkId: string,
    revision: string,
    decision: "approve" | "deny",
    passkeyConfirmed: boolean,
  ): Promise<ChatApprovalOutcome> {
    const ticket = this.byLink(linkId);
    if (!ticket) return { kind: "unavailable" };
    return this.decide(ticket, revision, decision, "approval-link", passkeyConfirmed);
  }

  private async decide(
    ticket: Ticket,
    revision: string,
    decision: "approve" | "deny",
    authority: InChatApprovalAuthority,
    passkeyConfirmed = false,
  ): Promise<ChatApprovalOutcome> {
    const adapter = this.adapter(ticket.kind);
    if (!adapter) return { kind: "unavailable" };
    const pending = await adapter.get(ticket.approvalId);
    if (!pending)
      return ticket.settled
        ? { kind: "already_resolved", status: ticket.settled }
        : { kind: "gone" };
    const now = this.now();
    if (pending.status === "expired" || deadlinePassed(pending.expiresAt, now))
      return { kind: "expired" };
    if (pending.status !== "pending") return { kind: "already_resolved", status: pending.status };
    if (!same(approvalDisclosureDigest(pending), revision)) return { kind: "changed" };
    if (decision === "approve" && this.passkeyRequired(ticket.kind) && !passkeyConfirmed)
      return { kind: "passkey_required" };
    try {
      await adapter.resolve(pending.id, decision, pending, authority);
    } catch (error) {
      // The owner's app, the hook, or a changed proposal may have won while
      // the writer was busy: report the record as it stands.
      const current = await adapter.get(pending.id);
      if (!current) return { kind: "gone" };
      if (current.status === "approved" || current.status === "denied")
        return { kind: "already_resolved", status: current.status };
      if (current.status === "expired" || deadlinePassed(current.expiresAt, now))
        return { kind: "expired" };
      if (!same(approvalDisclosureDigest(current), revision)) return { kind: "changed" };
      log.warn(
        `In-chat ${ticket.kind} decision on ${pending.id} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { kind: "unavailable" };
    }
    const status = decision === "approve" ? "approved" : "denied";
    ticket.settled = status;
    log.info(`In-chat ${ticket.kind} approval ${pending.id} ${status} via ${authority}`);
    this.deps.onDecided?.();
    return { kind: "resolved", status };
  }
}
