// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { ChatApprovalService, chatApprovalMessage } from "./chat-approvals.js";
import { DEFAULT_WORKFLOW_NAME } from "./store-types.js";
import type { ChatApproval } from "./chat-approvals.js";
import type { ApprovalHookAdapter, ApprovalHookPending } from "./approval-hook.js";
import type { ApprovalDecisionAuthority } from "./approval-authority.js";

const HELD_ANSWER = "The held answer text that must never leave Omnesis";

interface FakeAdapter extends ApprovalHookAdapter {
  records: Map<string, ApprovalHookPending>;
  decisions: Array<{ id: string; decision: string; authority: ApprovalDecisionAuthority }>;
}

function fakeAdapter(
  kind: ApprovalHookAdapter["kind"],
  options: { watchIds?: Record<string, string>; failResolve?: () => void } = {},
): FakeAdapter {
  const records = new Map<string, ApprovalHookPending>();
  const decisions: FakeAdapter["decisions"] = [];
  return {
    kind,
    records,
    decisions,
    list: () => [...records.values()],
    get: (id) => records.get(id) ?? null,
    forWatch: (watchId) => {
      const id = options.watchIds?.[watchId];
      return id ? (records.get(id) ?? null) : null;
    },
    resolve: async (id, decision, _pending, authority) => {
      options.failResolve?.();
      decisions.push({ id, decision, authority });
      const record = records.get(id)!;
      records.set(id, { ...record, status: decision === "approve" ? "approved" : "denied" });
    },
  };
}

function answerPending(
  id: string,
  question = "When is the Q4 budget review?",
): ApprovalHookPending {
  return {
    kind: "answer",
    id,
    status: "pending",
    expiresAt: null,
    disclosure: {
      externalAgent: { displayName: "Research agent" },
      question,
      workflowPurpose: "Prepare the weekly planning note",
      workflowName: "Weekly planning",
      candidateAnswer: HELD_ANSWER,
      review: {
        findings: [
          {
            category: "calendar",
            description: "Mentions the review on 12 March with the fictional budget lead.",
          },
          { category: "calendar_event", description: "Mentions a calendar event." },
        ],
      },
    },
  };
}

function watchTaskPending(id: string): ApprovalHookPending {
  return {
    kind: "watch-task",
    id,
    status: "pending",
    expiresAt: null,
    disclosure: {
      watch: "Invoices from the invented supplier",
      requester: "Planning agent",
      askConnection: { name: "Claude" },
    },
  };
}

function setup(options: { passkey?: boolean; now?: () => number; failResolve?: () => void } = {}) {
  const answers = fakeAdapter("answer", { failResolve: options.failResolve });
  const tasks = fakeAdapter("watch-task", { watchIds: { "watch-1": "task-1" } });
  const onDecided = vi.fn();
  const service = new ChatApprovalService({
    adapters: [answers, tasks],
    watchApprovalNeedsPasskey: () => options.passkey ?? false,
    onDecided,
    now: options.now,
  });
  return { answers, tasks, service, onDecided };
}

/** Offers the form on the approval as it stands, as the tools do before asking. */
function offerForm(service: ChatApprovalService, grantId: string, approval: ChatApproval) {
  expect(service.claimElicitation(grantId, approval, "form")).toBe(true);
  return approval;
}

describe("ChatApprovalService", () => {
  it("describes an answer approval apart from the answer it would share", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const approval = (await service.forAnswer("grant-1", "a1"))!;
    expect(approval.view).toMatchObject({
      kind: "answer",
      requester: "Research agent",
      answerHeldInOmnesis: true,
      passkeyRequired: false,
      reasons: ["It includes details of your schedule."],
    });
    // The reviewer's own description can quote the held answer; the card never shows it.
    expect(JSON.stringify(approval.view)).not.toContain("fictional budget lead");
    // The view is what the model and a bare approval link may read; the answer travels apart.
    expect(JSON.stringify(approval.view)).not.toContain(HELD_ANSWER);
    expect(approval.heldAnswer).toBe(HELD_ANSWER);
    expect(chatApprovalMessage(approval.view, null)).not.toContain(HELD_ANSWER);
    expect(chatApprovalMessage(approval.view, approval.heldAnswer)).toContain(HELD_ANSWER);
    expect(chatApprovalMessage(approval.view, null)).toContain("When is the Q4 budget review?");
  });

  it("gives the check's own trouble as the reason, not a detail it allowed", async () => {
    const { answers, service } = setup();
    const pending = answerPending("a1");
    const disclosure = pending.disclosure as { review: object };
    answers.records.set("a1", {
      ...pending,
      disclosure: {
        ...disclosure,
        review: {
          ...disclosure.review,
          fallbackCause: "low_confidence",
          findings: [{ category: "calendar", description: "A time.", disposition: "allow" }],
        },
      },
    });
    expect((await service.forAnswer("grant-1", "a1"))!.view.reasons).toEqual([
      "The privacy check was not confident enough to decide by itself.",
    ]);
  });

  it("carries the sources released with the answer beside it, never in the view", async () => {
    const { answers, service } = setup();
    const pending = answerPending("a1");
    answers.records.set("a1", {
      ...pending,
      disclosure: {
        ...(pending.disclosure as object),
        candidateCitations: [
          {
            documentId: "invented-mail:1",
            sourceType: "invented-mail",
            title: "Forecast thread",
            timestamp: "2027-01-11T09:00:00.000Z",
            sourceUrl: "https://mail.example.com/m/1",
          },
        ],
      },
    });
    const approval = (await service.forAnswer("grant-1", "a1"))!;
    expect(approval.heldSources).toEqual([
      {
        title: "Forecast thread",
        sourceType: "invented-mail",
        source: "invented-mail",
        timestamp: "2027-01-11T09:00:00.000Z",
        url: "https://mail.example.com/m/1",
        appUrl: null,
      },
    ]);
    expect(JSON.stringify(approval.view)).not.toContain("Forecast thread");
    answers.records.set("a1", { ...answers.records.get("a1")!, status: "approved" });
    expect((await service.state("grant-1", approval.ticket))?.heldSources ?? []).toEqual([]);
  });

  it("leaves out the purpose and workflow an agent did not give", async () => {
    const { answers, service } = setup();
    const pending = answerPending("a1");
    answers.records.set("a1", {
      ...pending,
      disclosure: {
        ...(pending.disclosure as object),
        workflowPurpose: "",
        workflowName: DEFAULT_WORKFLOW_NAME,
      },
    });
    const { view } = (await service.forAnswer("grant-1", "a1"))!;
    expect(view.details.map(({ label }) => label)).toEqual(["Question"]);
  });

  it("hands one connection the same ticket each time, and other connections none of its own", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const first = (await service.forAnswer("grant-1", "a1"))!;
    const again = (await service.forAnswer("grant-1", "a1"))!;
    expect(again.ticket).toBe(first.ticket);
    expect(await service.state("grant-2", first.ticket)).toBeNull();
    expect(
      await service.decideByTicket("grant-2", first.ticket, first.view.revision, "approve"),
    ).toEqual({ kind: "unavailable" });
    expect(answers.decisions).toEqual([]);
  });

  it("applies a form decision with the form's authority and tells the listener", async () => {
    const { answers, service, onDecided } = setup();
    answers.records.set("a1", answerPending("a1"));
    const approval = offerForm(service, "grant-1", (await service.forAnswer("grant-1", "a1"))!);
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "approve"),
    ).resolves.toEqual({ kind: "resolved", status: "approved" });
    expect(answers.decisions).toEqual([{ id: "a1", decision: "approve", authority: "mcp-form" }]);
    expect(onDecided).toHaveBeenCalledOnce();
    // One form, one answer: a replayed answer decides nothing.
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "deny"),
    ).resolves.toEqual({ kind: "unavailable" });
    // The card still reads the decision this service made.
    expect((await service.state("grant-1", approval.ticket))?.view.status).toBe("approved");
  });

  it("decides by a form answer only when a form was offered on those words", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const approval = (await service.forAnswer("grant-1", "a1"))!;
    // Nothing offered: a client making up an answer decides nothing.
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "approve"),
    ).resolves.toEqual({ kind: "unavailable" });
    // A link was offered, so the page decides, never a form answer.
    expect(service.claimElicitation("grant-1", approval, "url")).toBe(true);
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "approve"),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(answers.decisions).toEqual([]);
  });

  it("lets a decision made in Omnesis first win over a late in-chat answer", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const approval = offerForm(service, "grant-1", (await service.forAnswer("grant-1", "a1"))!);
    answers.records.set("a1", { ...answers.records.get("a1")!, status: "denied" });
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "approve"),
    ).resolves.toEqual({ kind: "already_resolved", status: "denied" });
    expect(answers.decisions).toEqual([]);
  });

  it("refuses a decision on a request that changed since its surface showed it", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const shown = (await service.forAnswer("grant-1", "a1"))!;
    answers.records.set("a1", answerPending("a1", "A different question"));
    // Reading the new words (the card polling) does not make the old answer valid.
    const now = (await service.state("grant-1", shown.ticket))!;
    expect(now.view.revision).not.toBe(shown.view.revision);
    await expect(
      service.decideByNonce(
        "grant-1",
        shown.ticket,
        shown.decisionNonce,
        shown.view.revision,
        "approve",
      ),
    ).resolves.toEqual({ kind: "changed" });
    await expect(
      service.decideByNonce(
        "grant-1",
        shown.ticket,
        shown.decisionNonce,
        now.view.revision,
        "approve",
      ),
    ).resolves.toEqual({ kind: "resolved", status: "approved" });
  });

  it("refuses a form answer about words the request no longer has", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const shown = offerForm(service, "grant-1", (await service.forAnswer("grant-1", "a1"))!);
    answers.records.set("a1", answerPending("a1", "A different question"));
    await expect(
      service.decideByTicket("grant-1", shown.ticket, shown.view.revision, "approve"),
    ).resolves.toEqual({ kind: "changed" });
    // Nor does it carry over to the new words, which need a form of their own.
    const now = (await service.state("grant-1", shown.ticket))!;
    await expect(
      service.decideByTicket("grant-1", shown.ticket, now.view.revision, "approve"),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(answers.decisions).toEqual([]);
  });

  it("asks in the client once per request, and again once the request changed", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const approval = (await service.forAnswer("grant-1", "a1"))!;
    expect(service.claimElicitation("grant-1", approval, "form")).toBe(true);
    expect(service.claimElicitation("grant-1", approval, "form")).toBe(false);
    expect(service.claimElicitation("grant-2", approval, "form")).toBe(false);
    answers.records.set("a1", answerPending("a1", "A different question"));
    const changed = (await service.forAnswer("grant-1", "a1"))!;
    expect(changed.ticket).toBe(approval.ticket);
    expect(service.claimElicitation("grant-1", changed, "form")).toBe(true);
  });

  it("decides on a card only with the card's nonce", async () => {
    const { answers, service } = setup();
    answers.records.set("a1", answerPending("a1"));
    const approval = (await service.forAnswer("grant-1", "a1"))!;
    const revision = approval.view.revision;
    await expect(
      service.decideByNonce("grant-1", approval.ticket, approval.linkId, revision, "approve"),
    ).resolves.toEqual({ kind: "unavailable" });
    await expect(
      service.decideByNonce("grant-1", approval.ticket, approval.decisionNonce, revision, "deny"),
    ).resolves.toEqual({ kind: "resolved", status: "denied" });
    expect(answers.decisions).toEqual([{ id: "a1", decision: "deny", authority: "mcp-app" }]);
  });

  it("finds a watch's approvals and holds approving them for the passkey on the page", async () => {
    const { tasks, service } = setup({ passkey: true });
    tasks.records.set("task-1", watchTaskPending("task-1"));
    const [approval] = await service.forWatch("grant-1", { watchId: "watch-1" });
    expect(approval!.view).toMatchObject({ kind: "watch-task", passkeyRequired: true });
    offerForm(service, "grant-1", approval!);
    const revision = approval!.view.revision;
    await expect(
      service.decideByTicket("grant-1", approval!.ticket, revision, "approve"),
    ).resolves.toEqual({ kind: "passkey_required" });
    await expect(
      service.decideByLink(approval!.linkId, revision, "approve", false),
    ).resolves.toEqual({ kind: "passkey_required" });
    expect(tasks.decisions).toEqual([]);
    // Approving on the page with the passkey goes through.
    await expect(
      service.decideByLink(approval!.linkId, revision, "approve", true),
    ).resolves.toEqual({ kind: "resolved", status: "approved" });
    expect(tasks.decisions).toEqual([
      { id: "task-1", decision: "approve", authority: "approval-link" },
    ]);
  });

  it("lets a deny through without the passkey", async () => {
    const { tasks, service } = setup({ passkey: true });
    tasks.records.set("task-1", watchTaskPending("task-1"));
    const [approval] = await service.forWatch("grant-1", { watchId: "watch-1" });
    offerForm(service, "grant-1", approval!);
    await expect(
      service.decideByTicket("grant-1", approval!.ticket, approval!.view.revision, "deny"),
    ).resolves.toEqual({ kind: "resolved", status: "denied" });
  });

  it("reports an approval whose deadline passed as expired, and forgets its ticket", async () => {
    let now = 1_000_000;
    const { answers, service } = setup({ now: () => now });
    answers.records.set("a1", { ...answerPending("a1"), expiresAt: now + 60_000 });
    const approval = (await service.forAnswer("grant-1", "a1"))!;
    now += 30_000;
    expect(await service.stateByLink(approval.linkId)).not.toBeNull();
    now += 60_000;
    expect(await service.stateByLink(approval.linkId)).toBeNull();
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "approve"),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("reports the record as it stands when the write loses a race", async () => {
    let fail = false;
    const { answers, service, onDecided } = setup({
      failResolve: () => {
        if (!fail) return;
        answers.records.set("a1", { ...answers.records.get("a1")!, status: "approved" });
        throw new Error("already decided");
      },
    });
    answers.records.set("a1", answerPending("a1"));
    const approval = offerForm(service, "grant-1", (await service.forAnswer("grant-1", "a1"))!);
    fail = true;
    await expect(
      service.decideByTicket("grant-1", approval.ticket, approval.view.revision, "deny"),
    ).resolves.toEqual({ kind: "already_resolved", status: "approved" });
    expect(onDecided).not.toHaveBeenCalled();
  });

  it("refuses malformed and unknown links", async () => {
    const { service } = setup();
    expect(await service.stateByLink("short")).toBeNull();
    expect(await service.stateByLink("A".repeat(32))).toBeNull();
    await expect(service.decideByLink("A".repeat(32), "r", "deny", false)).resolves.toEqual({
      kind: "unavailable",
    });
  });
});
