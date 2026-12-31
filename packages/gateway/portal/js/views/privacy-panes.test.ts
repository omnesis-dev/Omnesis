// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// Privacy's activity feed and its exchange detail page, rendered as units —
// mounted, with their effects and state running — rather than as expanded
// VNode trees. What is under test here
// is what only a real mount can show: which exchanges get pinned and which fall
// through to the feed, what an emptied detail page says, and whether the
// destructive overflow menu can be dismissed without taking its action.
//
// All fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../shared/agent-ui/markdown.js", () => ({
  renderMarkdown: (value: string) => value,
  renderCopyableMarkdown: (value: string) => ({ html: value, targets: [] }),
}));

vi.mock("../lib/router.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  navigate: vi.fn(),
}));

const signals = vi.hoisted(() => ({ emit: (_topic: string | null) => {}, setHealthy: (_healthy: boolean) => {} }));
vi.mock("../lib/portal-signals.js", async (importOriginal) =>
  (await import("../lib/portal-signals-fake.js")).mockPortalSignals(await importOriginal(), signals));

vi.mock("../api.js", () => ({
  approvePrivacyApproval: vi.fn(),
  deletePrivacyConversation: vi.fn(),
  denyPrivacyApproval: vi.fn(),
  getPrivacyApproval: vi.fn(),
  getPrivacyConversation: vi.fn(),
  getPrivacyReviewerHealth: vi.fn(async () => null),
  listPrivacyAuditEvents: vi.fn(),
  listPrivacyApprovals: vi.fn(async () => ({ approvals: [], nextCursor: null, totalCount: 0 })),
  listPrivacyExchangeFeed: vi.fn(),
  listDirectAuditSessions: vi.fn(async () => ({ sessions: [] })),
  listSubscriptionApprovals: vi.fn(async () => ({ approvals: [] })),
  listWatchAgentActivity: vi.fn(async () => ({ items: [] })),
  listWatchAgentWebhooks: vi.fn(async () => ({ webhooks: [] })),
  listPrivacyExchanges: vi.fn(),
}));

// @ts-expect-error — portal is plain JS without sibling declarations.
import {
  approvePrivacyApproval,
  getPrivacyApproval,
  getPrivacyConversation,
  listPrivacyApprovals,
  listPrivacyAuditEvents,
  listPrivacyExchangeFeed,
  listPrivacyExchanges,
} from "../api.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { navigate } from "../lib/router.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { AuditTimeline } from "./audit/timeline.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { PrivacyView } from "./privacy.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { PrivacyExchangeDetailRoute } from "./audit/exchange-detail.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { PrivacyApprovalRoute } from "./audit/activity.js";

const CONVERSATION_ID = "conversation-invented";

function sharedExchange(index: number) {
  return {
    taskId: `task-shared-${index}`,
    conversationId: CONVERSATION_ID,
    workflowId: "workflow-invented",
    externalAgent: { displayName: "Atlas", source: "token" },
    workflow: { name: "Calendar coordinator", purpose: "Find a suitable meeting time." },
    question: `Which afternoon is free in week ${index}?`,
    status: "released",
    outcome: "shared",
    createdAt: 1_700_000_000_000 + index,
    resolvedAt: 1_700_000_050_000 + index,
    sharedAt: 1_700_000_060_000 + index,
    sharedAnswer: "Thursday afternoon is free.",
    pendingCandidate: null,
    reductions: [],
    approval: null,
    userDecision: null,
    review: { fallbackCause: null, rationale: null, findings: [] },
  };
}

function pendingExchange(index: number) {
  return {
    ...sharedExchange(index),
    taskId: `task-pending-${index}`,
    status: "approval_required",
    outcome: "needs_review",
    sharedAt: null,
    resolvedAt: null,
    sharedAnswer: null,
    pendingCandidate: "Thursday at 15:00 is free.",
    approval: {
      id: `approval-${index}`,
      status: "pending",
      expiresAt: 1_700_003_600_000,
      resolvedAt: null,
    },
  };
}

function runningExchange(index: number) {
  return {
    ...sharedExchange(index),
    taskId: `task-running-${index}`,
    status: "running",
    outcome: "checking",
    resolvedAt: null,
    sharedAt: null,
    sharedAnswer: null,
    draftAnswer: null,
  };
}

describe("Privacy panes, mounted", () => {
  let host: HTMLElement;
  let doc: Document;
  let win: Window;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    doc = parsed.document as unknown as Document;
    win = parsed.window as unknown as Window;
    Object.assign(globalThis, { document: doc, window: win });
    host = doc.querySelector("#root") as unknown as HTMLElement;
    parsed.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 44, left: 0, right: 240, width: 240, height: 44, x: 0, y: 0, toJSON: () => ({}) });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    vi.unstubAllGlobals();
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
    vi.useRealTimers();
  });

  async function mountActivity(exchanges: unknown[]) {
    vi.mocked(listPrivacyApprovals).mockResolvedValue({ approvals: [], nextCursor: null, totalCount: 0 });
    (listPrivacyExchangeFeed as ReturnType<typeof vi.fn>).mockResolvedValue({
      exchanges,
      nextCursor: null,
    });
    (getPrivacyApproval as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("no detail"));
    await act(async () => {
      render(h(AuditTimeline, { initialKind: "answer" }), host);
    });
    await act(async () => {});
  }

  /**
   * One exchange's ledger, in the order the gateway returns it: the request,
   * the draft, a step that is nobody's landmark, the review, and the release.
   * All five instants fall on one day.
   */
  const auditEvents = (taskId: string) => [
    { id: "ev-1", taskId, kind: "external_request", createdAt: 1_700_000_000_000, display: { title: "Request received" } },
    { id: "ev-2", taskId, kind: "candidate_generated", createdAt: 1_700_000_010_000, display: { title: "Answer drafted", provider: "anthropic", model: "claude-sonnet-5" } },
    { id: "ev-3", taskId, kind: "agent_trace", createdAt: 1_700_000_012_000, display: { title: "Agent step", detail: "Searched the index." } },
    { id: "ev-4", taskId, kind: "privacy_review", createdAt: 1_700_000_020_000, display: { title: "Privacy review" } },
    { id: "ev-5", taskId, kind: "released", createdAt: 1_700_000_030_000, display: { title: "Answer released" } },
  ];

  async function mountDetail(exchanges: unknown[], taskId: string | null, events: unknown[] = []) {
    (getPrivacyConversation as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: CONVERSATION_ID,
      workflowName: "Calendar coordinator",
      externalAgent: { displayName: "Atlas", source: "token" },
    });
    (listPrivacyExchanges as ReturnType<typeof vi.fn>).mockResolvedValue({ exchanges });
    (listPrivacyAuditEvents as ReturnType<typeof vi.fn>).mockResolvedValue({ events });
    await act(async () => {
      render(
        h(PrivacyExchangeDetailRoute, { conversationId: CONVERSATION_ID, taskId }),
        host,
      );
    });
    await act(async () => {});
  }

  const text = () => (host.textContent ?? "").replace(/\s+/g, " ");

  test("a pending exchange is pinned as a review card and left out of the feed", async () => {
    await mountActivity([pendingExchange(1), sharedExchange(2)]);

    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
    const rows = [...host.querySelectorAll(".privacy-feed-row")];
    expect(rows).toHaveLength(1);
    // The pinned exchange is not also listed below it.
    expect(rows[0]?.textContent).toContain("week 2");
    expect(text()).toContain("One answer is waiting for you");
  });

  const decisionButtons = () => [...host.querySelectorAll("button")]
    .filter((node) => /^(Approve|Deny|Share|Don.t share)/.test(node.textContent?.trim() ?? ""));
  const heldApproval = {
    ...pendingExchange(1),
    ...pendingExchange(1).approval,
    conversationId: CONVERSATION_ID,
    candidateAnswer: "Thursday at 15:00 is free.",
  };

  test("an open review loses its buttons once the answer is decided elsewhere", async () => {
    vi.mocked(getPrivacyApproval).mockRejectedValueOnce(new Error("offline"));
    await act(async () => { render(h(PrivacyApprovalRoute, { approvalId: "approval-1" }), host); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    vi.mocked(getPrivacyApproval).mockResolvedValue({ approval: heldApproval });
    await act(async () => { host.querySelector<HTMLButtonElement>(".portal-load-failure button")!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(host.querySelector(".privacy-review-card")).not.toBeNull();

    // A read that fails keeps the review; the gateway checks the decision anyway.
    vi.mocked(getPrivacyApproval).mockRejectedValueOnce(new Error("offline"));
    await act(async () => { signals.emit("answers"); });
    expect(host.querySelector(".privacy-review-card")).not.toBeNull();

    vi.mocked(getPrivacyApproval).mockResolvedValue({ approval: { ...heldApproval, status: "released" } });
    await act(async () => { signals.emit("answers"); });
    expect(host.querySelector(".privacy-review-card")).toBeNull();
    expect(text()).toContain("This review is already decided.");
  });

  test("an open exchange follows the decision on its held answer", async () => {
    await mountDetail([pendingExchange(1)], "task-pending-1");
    expect(decisionButtons().length).toBeGreaterThan(0);
    vi.mocked(listPrivacyExchanges).mockResolvedValue({ exchanges: [{ ...sharedExchange(1), taskId: "task-pending-1" }] });
    await act(async () => { signals.emit("answers"); });
    await act(async () => {});
    expect(decisionButtons()).toEqual([]);
    const reads = vi.mocked(listPrivacyExchanges).mock.calls.length;
    await act(async () => { signals.emit("answers"); });
    expect(listPrivacyExchanges).toHaveBeenCalledTimes(reads);
  });

  test("a held answer signalled by the gateway is pinned without a reload or a loading state", async () => {
    await mountActivity([sharedExchange(2)]);
    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(0);
    (listPrivacyExchangeFeed as ReturnType<typeof vi.fn>).mockResolvedValue({
      exchanges: [pendingExchange(3), sharedExchange(2)],
      nextCursor: null,
    });
    signals.emit("watches");
    await act(async () => {});
    expect(listPrivacyExchangeFeed).toHaveBeenCalledTimes(1);
    signals.emit("answers");
    expect(host.textContent).not.toContain("Loading activity");
    for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
    expect(listPrivacyExchangeFeed).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
    expect(host.querySelectorAll(".privacy-feed-row")).toHaveLength(1);
  });

  test("pending exchanges past the pin cap stay visible as feed rows", async () => {
    // Six pending exchanges against a cap of five: the sixth must not vanish.
    const pending = [1, 2, 3, 4, 5, 6].map(pendingExchange);
    await mountActivity(pending);

    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(5);
    const rows = [...host.querySelectorAll(".privacy-feed-row")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("week 6");
    // It still says it needs a decision, as a mark in the review colour.
    expect(rows[0]?.querySelector(".privacy-status--review")?.textContent?.trim())
      .toBe("Needs your review");
    expect(rows[0]?.querySelector(".privacy-chip")).toBeNull();
  });

  /** Held answers the gateway says are waiting, by index, readable by id. */
  function holdAnswers(indexes: number[]) {
    vi.mocked(listPrivacyApprovals).mockResolvedValue({
      approvals: indexes.map((index) => ({ id: `approval-${index}`, status: "pending", expiresAt: 1_700_003_600_000 + index })),
      nextCursor: null,
      totalCount: indexes.length,
    });
    vi.mocked(getPrivacyApproval).mockImplementation(async (id: string) => {
      const exchange = pendingExchange(Number(id.split("-")[1]));
      return { approval: { ...exchange, ...exchange.approval, candidateAnswer: exchange.pendingCandidate } };
    });
  }
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); };

  test("a held answer older than the loaded answers is pinned, and only once", async () => {
    await mountActivity([pendingExchange(1), sharedExchange(2)]);
    holdAnswers([1, 90]);
    signals.emit("answers");
    await settle();

    const cards = [...host.querySelectorAll(".privacy-review-card")];
    expect(cards).toHaveLength(2);
    expect(cards.map((card) => card.textContent?.match(/week (\d+)/)?.[1])).toEqual(["90", "1"]);
    // The one in the loaded answers needs no second read.
    expect(getPrivacyApproval).toHaveBeenCalledTimes(1);
    expect(getPrivacyApproval).toHaveBeenCalledWith("approval-90");
    expect(text()).toContain("2 answers are waiting for you");

    vi.mocked(approvePrivacyApproval).mockResolvedValue({ status: "released" });
    vi.mocked(listPrivacyApprovals).mockResolvedValue({ approvals: [], nextCursor: null, totalCount: 0 });
    const approve = [...cards[0]!.querySelectorAll<HTMLButtonElement>(".privacy-approval-actions button")]
      .find((button) => button.className.includes("primary"))!;
    await act(async () => { approve.click(); });
    await settle();
    expect(approvePrivacyApproval).toHaveBeenCalledWith("approval-90");
    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
  });

  test("held answers beyond the pin cap are still counted, the soonest to lapse first", async () => {
    await mountActivity([sharedExchange(2)]);
    holdAnswers([16, 15, 14, 13, 12, 11]);
    signals.emit("answers");
    await settle();
    expect([...host.querySelectorAll(".privacy-review-card")].map((card) => card.textContent?.match(/week (\d+)/)?.[1]))
      .toEqual(["11", "12", "13", "14", "15"]);
    expect(text()).toContain("6 answers are waiting for you");
  });

  test("a held answer that cannot be read says so and offers another try", async () => {
    await mountActivity([sharedExchange(2)]);
    holdAnswers([90]);
    vi.mocked(getPrivacyApproval).mockRejectedValueOnce(new Error("offline"));
    signals.emit("answers");
    await settle();
    expect(text()).toContain("Could not load the answers waiting for you");
    // The rest of the timeline is unaffected.
    expect(host.querySelectorAll(".privacy-feed-row")).toHaveLength(1);
    await act(async () => { host.querySelector<HTMLButtonElement>(".privacy-banner.error button")!.click(); });
    await settle();
    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
    expect(text()).not.toContain("Could not load");
  });

  test("the status filter narrows the feed and never hides what is waiting on you", async () => {
    const failed = {
      ...sharedExchange(9),
      taskId: "task-failed-9",
      status: "failed",
      outcome: "failed",
      sharedAt: null,
      sharedAnswer: null,
    };
    await mountActivity([pendingExchange(1), sharedExchange(2), failed]);

    const filter = host.querySelector('button[aria-label^="Filter audit by outcome"]') as HTMLButtonElement;
    await act(async () => filter.click());
    const choices = [...host.querySelectorAll('[role="menuitemradio"]')] as HTMLButtonElement[];
    expect(choices.map((choice) => choice.textContent?.trim())).toEqual(["All", "Shared", "Not shared", "Failed", "Waiting"]);
    await act(async () => choices.find((choice) => choice.textContent === "Failed")!.click());

    const rows = [...host.querySelectorAll(".privacy-feed-row")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("week 9");
    // The pinned review is not part of the feed, so narrowing it leaves the
    // one thing that needs a decision on screen.
    expect(host.querySelectorAll(".privacy-review-card")).toHaveLength(1);
    expect(filter.textContent).toContain("Failed");
  });

  test("a filter that matches nothing says the list is narrowed, not that nothing was shared", async () => {
    await mountActivity([sharedExchange(1)]);

    const filter = host.querySelector('button[aria-label^="Filter audit by outcome"]') as HTMLButtonElement;
    await act(async () => filter.click());
    const failed = [...host.querySelectorAll('[role="menuitemradio"]')].find((button) => button.textContent === "Failed") as HTMLButtonElement;
    await act(async () => failed.click());

    expect(host.querySelectorAll(".privacy-feed-row")).toHaveLength(0);
    expect(text()).toContain("No matching activity");
    expect(text()).not.toContain("Nothing has left this machine");
  });

  test("an empty feed says nothing has left rather than rendering nothing", async () => {
    await mountActivity([]);
    expect(text()).toContain("Nothing has left this machine");
  });

  test("a reviewed row names its policy in text, and rows without one stay as they were", async () => {
    const reviewed = {
      ...sharedExchange(1),
      review: {
        fallbackCause: null,
        rationale: null,
        findings: [],
        policyFamilyId: "family-one",
        policyFamilyName: "Fictional research policy",
      },
    };
    await mountActivity([reviewed, sharedExchange(2)]);

    const rows = [...host.querySelectorAll(".privacy-feed-row")];
    expect(rows).toHaveLength(2);
    const reviewedRow = rows.find((row) => row.textContent?.includes("week 1"));
    const plainRow = rows.find((row) => row.textContent?.includes("week 2"));
    const line = reviewedRow?.querySelector(".privacy-reviewed-under");
    expect(line?.textContent?.replace(/\s+/g, " ").trim())
      .toBe("Reviewed under Fictional research policy");
    // The row is the link to the exchange; nothing inside it is another link.
    expect(reviewedRow?.querySelector("a")).toBeNull();
    expect(plainRow?.querySelector(".privacy-reviewed-under")).toBeNull();
  });

  test("the decision card links to the policy and the link stays in the portal", async () => {
    const reviewed = {
      ...sharedExchange(1),
      review: {
        fallbackCause: null,
        rationale: null,
        findings: [],
        policyFamilyId: "family-one",
        policyFamilyName: "Fictional research policy",
      },
    };
    await mountDetail([reviewed], reviewed.taskId);

    const link = host.querySelector(".privacy-decision-sentence a") as HTMLAnchorElement;
    expect(link).toBeTruthy();
    expect(link.getAttribute("href")).toBe("/portal/settings/policies/family-one");
    expect(link.textContent).toBe("Fictional research policy");
    await act(async () => { link.click(); });
    expect(navigate).toHaveBeenCalledWith("/portal/settings/policies/family-one");

    // The same exchange without a family on its record: no line, no link.
    render(null, host);
    await mountDetail([sharedExchange(1)], "task-shared-1");
    expect(host.querySelector(".privacy-decision-sentence")).toBeTruthy();
    expect(host.querySelector(".privacy-decision-sentence a")).toBeNull();
    expect(text()).not.toContain("Reviewed under");
  });

  test("a detail page whose exchange is gone says so", async () => {
    await mountDetail([sharedExchange(1)], "task-that-is-not-here");
    expect(text()).toContain("This exchange is no longer available");
    expect(host.querySelectorAll(".privacy-spine")).toHaveLength(0);
  });

  test("a principal-owned exchange identifies its connection separately", async () => {
    const exchange = {
      ...sharedExchange(1),
      externalAgent: {
        displayName: "Mosaic assistant",
        narrativeName: "Mosaic assistant",
        connectionName: "Mosaic on desktop",
        source: "principal",
      },
    };
    await mountDetail([exchange], exchange.taskId);

    const facts = new Map(
      [...host.querySelectorAll(".privacy-card-facts > div")].map((row) => [
        row.querySelector("dt")?.textContent?.trim(),
        row.querySelector("dd")?.textContent?.trim(),
      ]),
    );
    expect(facts.get("Principal")).toBe("Mosaic assistant");
    expect(facts.get("Connection")).toBe("Mosaic on desktop");
  });

  test("an unrecognised outcome titles the page by its subject, not by a guess", async () => {
    const exchange = { ...sharedExchange(1), outcome: "teleported" };
    await mountDetail([exchange], exchange.taskId);

    expect(host.querySelector("h1")?.textContent?.trim()).toBe("Calendar coordinator");
    expect(text()).not.toContain("Checking");
    expect(text()).toContain("cannot read");
  });

  test("a running exchange refreshes until its draft is recorded", async () => {
    vi.useFakeTimers();
    const running = runningExchange(1);
    const drafted = { ...running, draftAnswer: "A fictional draft answer." };
    const settled = { ...drafted, status: "denied", outcome: "not_shared", resolvedAt: 1_700_000_070_000 };
    (listPrivacyExchanges as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ exchanges: [running] })
      .mockResolvedValueOnce({ exchanges: [drafted] })
      .mockResolvedValueOnce({ exchanges: [settled] });
    (getPrivacyConversation as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: CONVERSATION_ID,
      workflowName: "Calendar coordinator",
      externalAgent: { displayName: "Atlas", source: "token" },
    });
    (listPrivacyAuditEvents as ReturnType<typeof vi.fn>).mockResolvedValue({ events: [] });

    await act(async () => {
      render(
        h(PrivacyExchangeDetailRoute, {
          conversationId: CONVERSATION_ID,
          taskId: running.taskId,
        }),
        host,
      );
    });
    await act(async () => {});
    expect(text()).toContain("Omnesis is drafting an answer");
    expect(text()).toContain("No draft has been recorded yet");

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(listPrivacyExchanges).toHaveBeenCalledTimes(2);
    expect(text()).toContain("A fictional draft answer.");
    expect(text()).toContain("Omnesis drafted an answer");

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(listPrivacyExchanges).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(listPrivacyExchanges).toHaveBeenCalledTimes(3);
  });

  test("the overflow menu closes on Escape and returns focus to its toggle", async () => {
    await mountDetail([sharedExchange(1)], "task-shared-1");
    const toggle = host.querySelector(".privacy-overflow-toggle") as HTMLElement;
    expect(toggle).toBeTruthy();

    await act(async () => { toggle.click(); });
    expect(host.querySelector(".privacy-overflow-menu")).toBeTruthy();

    const focus = vi.fn();
    (toggle as unknown as { focus: () => void }).focus = focus;
    const escape = new win.Event("keydown", { bubbles: true }) as Event & { key: string };
    escape.key = "Escape";
    await act(async () => { doc.dispatchEvent(escape); });

    expect(host.querySelector(".privacy-overflow-menu")).toBeNull();
    expect(focus).toHaveBeenCalledOnce();
    // Escape dismisses; it never takes the destructive action behind the menu.
    expect(text()).not.toContain("This removes the trusted audit transcript");
  });

  test("the overflow menu closes on a click outside it", async () => {
    await mountDetail([sharedExchange(1)], "task-shared-1");
    const toggle = host.querySelector(".privacy-overflow-toggle") as HTMLElement;

    await act(async () => { toggle.click(); });
    expect(host.querySelector(".privacy-overflow-menu")).toBeTruthy();

    await act(async () => {
      doc.body.dispatchEvent(new win.Event("pointerdown", { bubbles: true }));
    });
    expect(host.querySelector(".privacy-overflow-menu")).toBeNull();
  });

  test("a click inside the menu leaves it open", async () => {
    await mountDetail([sharedExchange(1)], "task-shared-1");
    const toggle = host.querySelector(".privacy-overflow-toggle") as HTMLElement;
    await act(async () => { toggle.click(); });

    const item = host.querySelector(".privacy-overflow-item") as HTMLElement;
    await act(async () => {
      item.dispatchEvent(new win.Event("pointerdown", { bubbles: true }));
    });
    expect(host.querySelector(".privacy-overflow-menu")).toBeTruthy();
  });

  describe("the recorded steps", () => {
    test("are on the spine on arrival, with nothing to open", async () => {
      await mountDetail([sharedExchange(1)], "task-shared-1", auditEvents("task-shared-1"));

      expect(host.querySelector(".privacy-ledger-step")).toBeTruthy();
      // Every step sits inside a zone, so each one reads as inside or outside
      // the machine rather than as a footnote with no side.
      for (const step of host.querySelectorAll(".privacy-ledger-step")) {
        expect(step.closest(".privacy-zone")).toBeTruthy();
      }
    });

    test("each carry an instant in the gutter", async () => {
      await mountDetail([sharedExchange(1)], "task-shared-1", auditEvents("task-shared-1"));

      const moments = [...host.querySelectorAll(".privacy-moment")];
      expect(moments.length).toBeGreaterThan(1);
      for (const moment of moments) {
        expect(moment.querySelector(".privacy-moment-at")).toBeTruthy();
      }
    });

    test("print the day once, on the moment that opens it", async () => {
      await mountDetail([sharedExchange(1)], "task-shared-1", auditEvents("task-shared-1"));

      // Every step of this exchange happens on one day, so exactly one moment
      // dates itself and the rest carry the time alone.
      expect(host.querySelectorAll(".privacy-moment-day").length).toBe(1);
    });
  });
});
