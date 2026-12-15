// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { SUBSCRIPTION_APPROVAL } from "./watches/approval-fixture.js";
import { describe, expect, test, vi } from "vitest";

vi.mock("../api.js", () => ({
  approveSubscriptionApproval: vi.fn(),
  deleteWatchV2Watch: vi.fn(),
  denySubscriptionApproval: vi.fn(),
  getPrivacySubscription: vi.fn(),
  getPrivacySubscriptionFiring: vi.fn(),
  getSubscriptionApproval: vi.fn(),
  getWatchV2Watch: vi.fn(),
  listPrivacySubscriptionFirings: vi.fn(),
  listPrivacySubscriptions: vi.fn(),
  listSubscriptionApprovals: vi.fn(),
  listWatchV2Firings: vi.fn(),
  listWatchV2Watches: vi.fn(),
  purgePrivacySubscription: vi.fn(),
  restampWatchV2Watch: vi.fn(),
  restampWatchV2Watches: vi.fn(),
  revokePrivacySubscription: vi.fn(),
}));

// @ts-expect-error — portal is plain JS without sibling declarations.
import {
  approveSubscriptionApproval,
  denySubscriptionApproval,
  getPrivacySubscription,
  getPrivacySubscriptionFiring,
  getSubscriptionApproval,
  getWatchV2Watch,
  revokePrivacySubscription,
} from "../api.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { DriftedWatchesBanner, resolveWatchDetail } from "./watches.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import {
  SubscriptionApprovalDetail,
  SubscriptionApprovalList,
  resolveSubscriptionApprovalRequest,
} from "./watches/approval.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { setSourceMeta } from "../lib/format.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { WatchFiringDetail, firingApp, firingDeliveryRecord, firingMatchSentence, firingRoute, loadWatchFiring } from "./watches/firing.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import {
  InstalledWatchDetail,
  InstalledWatchList,
  mergeWatchFirings,
  orderedInstalledWatches,
  watchMatchReason,
} from "./watches/installed.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { formatPrivacyTimeOfDay } from "./shared/privacy-vocabulary.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { revokePrivacySubscriptionRequest } from "./watches/revoke.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import {
  canPurgePrivacySubscription,
  canRevokePrivacySubscription,
  displayedWatchStatus,
  installedWatchDelivery,
  installedWatchDocument,
  installedWatchSummary,
  isDriftedWatch,
  isSurfaceReviewWatch,
  privacySubscriptionDocument,
  subscriptionApprovalDocument,
  watchCompilerNotice,
  subscriptionGroundingCopy,
  watchDiagnosticsList,
  watchDriftEntries,
  watchVerdictMark,
  watchVerdictSentence,
} from "./watches/vocabulary.js";


/* eslint-disable @typescript-eslint/no-explicit-any */
function expandToHostNodes(vnode: any, out: any[] = []): any[] {
  if (vnode == null || typeof vnode === "boolean") return out;
  if (Array.isArray(vnode)) {
    for (const child of vnode) expandToHostNodes(child, out);
    return out;
  }
  if (typeof vnode === "string" || typeof vnode === "number" || !vnode.type) return out;
  if (typeof vnode.type === "function") {
    // Components are called directly, with no renderer behind them, so one
    // that uses hooks throws here. Record that it was present and keep
    // walking: a shared affordance like the copy button should not make the
    // surrounding screen untestable, and an assertion about the component's
    // own internals would be lying anyway.
    let rendered;
    try {
      rendered = vnode.type(vnode.props ?? {});
    } catch {
      out.push({
        tag: `<${vnode.type.name || "component"}>`,
        class: vnode.props?.class ?? "",
        text: "",
        props: vnode.props ?? {},
      });
      return out;
    }
    return expandToHostNodes(rendered, out);
  }
  out.push({
    tag: vnode.type,
    class: vnode.props?.class ?? "",
    text: collectText(vnode.props?.children)
      + (vnode.props?.dangerouslySetInnerHTML?.__html ?? ""),
    props: vnode.props ?? {},
  });
  expandToHostNodes(vnode.props?.children, out);
  return out;
}

function collectText(children: any): string {
  if (children == null || typeof children === "boolean") return "";
  if (Array.isArray(children)) return children.map(collectText).join("");
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (children.type) {
    if (typeof children.type !== "function") return collectText(children.props?.children);
    // Same limitation as the walker: no renderer, so a hooks component throws.
    // It contributes no text rather than failing the read around it.
    try {
      return collectText(children.type(children.props ?? {}));
    } catch {
      return "";
    }
  }
  return "";
}

const SUBSCRIPTION = {
  ...SUBSCRIPTION_APPROVAL,
  id: SUBSCRIPTION_APPROVAL.subscriptionId,
  status: "active",
  firingCount: 2,
  lastFiredAt: 1_700_000_500_000,
};

const FIRING_DETAIL = {
  id: "sfiring_detail",
  subscriptionId: SUBSCRIPTION.id,
  revision: 1,
  revisionId: "1",
  workflowId: "workflow-example",
  workflowHandle: "workflow-example",
  status: "delivered",
  firedAt: 1_700_000_500_000,
  createdAt: 1_700_000_500_000,
  deliveryStatus: "delivered",
  acceptedAt: 1_700_000_520_000,
  indexEventKey: "document:created:firing-detail",
  delivery: {
    id: "sdel_sfiring_detail",
    status: "delivered",
    attempts: 1,
    acceptedAt: 1_700_000_520_000,
    localRunId: "run_fictional_background",
    lastError: null,
    updatedAt: 1_700_000_530_000,
  },
  evidenceDocumentIds: ["doc_firing_detail"],
  evidenceDocuments: [
    {
      id: "doc_firing_detail",
      title: "Northstar rollout plan",
      sourceId: "gmail:jamie.lopez@example.com",
    },
  ],
  answerTasks: [
    {
      taskId: "answer_task_detail",
      conversationId: "answer_conversation_detail",
      status: "released",
      createdAt: 1_700_000_540_000,
      resolvedAt: 1_700_000_560_000,
    },
  ],
};

describe("subscription privacy surfaces", () => {
  test.each([
    ["approve", "approved", approveSubscriptionApproval],
    ["deny", "denied", denySubscriptionApproval],
  ])("reconciles a lost %s response without repeating the action", async (
    action,
    status,
    actionRequest,
  ) => {
    vi.mocked(approveSubscriptionApproval).mockClear();
    vi.mocked(denySubscriptionApproval).mockClear();
    vi.mocked(getSubscriptionApproval).mockClear();
    const lostResponse = new Error("Connection closed before the response arrived.");
    vi.mocked(actionRequest).mockRejectedValueOnce(lostResponse);
    vi.mocked(getSubscriptionApproval).mockResolvedValueOnce({
      approval: { ...SUBSCRIPTION_APPROVAL, status },
    });

    await expect(
      resolveSubscriptionApprovalRequest(SUBSCRIPTION_APPROVAL.id, action),
    ).resolves.toMatchObject({
      id: SUBSCRIPTION_APPROVAL.id,
      status,
      subscriptionId: SUBSCRIPTION_APPROVAL.subscriptionId,
    });
    expect(actionRequest).toHaveBeenCalledTimes(1);
    expect(getSubscriptionApproval).toHaveBeenCalledWith(SUBSCRIPTION_APPROVAL.id);
  });

  test.each([
    [
      "still pending",
      () => Promise.resolve({ approval: SUBSCRIPTION_APPROVAL }),
    ],
    [
      "unavailable",
      () => Promise.reject(new Error("Gateway unavailable during reconciliation.")),
    ],
  ])("preserves the action failure when reconciliation is %s", async (_label, reconcile) => {
    vi.mocked(approveSubscriptionApproval).mockClear();
    vi.mocked(getSubscriptionApproval).mockClear();
    const actionFailure = new Error("Approval response was lost.");
    vi.mocked(approveSubscriptionApproval).mockRejectedValueOnce(actionFailure);
    vi.mocked(getSubscriptionApproval).mockImplementationOnce(reconcile);

    await expect(
      resolveSubscriptionApprovalRequest(SUBSCRIPTION_APPROVAL.id, "approve"),
    ).rejects.toBe(actionFailure);
    expect(approveSubscriptionApproval).toHaveBeenCalledTimes(1);
    expect(getSubscriptionApproval).toHaveBeenCalledWith(SUBSCRIPTION_APPROVAL.id);
  });

  test("approves the Claude task an agent supplied in the same decision", async () => {
    vi.mocked(approveSubscriptionApproval).mockClear();
    vi.mocked(approveSubscriptionApproval).mockResolvedValueOnce({
      approval: { ...SUBSCRIPTION_APPROVAL, status: "approved" },
    });
    await resolveSubscriptionApprovalRequest(SUBSCRIPTION_APPROVAL.id, "approve", {
      askGrantId: "grant-research",
    });
    expect(approveSubscriptionApproval).toHaveBeenCalledWith(SUBSCRIPTION_APPROVAL.id, {
      askGrantId: "grant-research",
    }, { stepUpAnnounced: false });
  });

  test("accepts an approval a connected app owns, and no owner that is half of each", () => {
    const connectionOwned = {
      ...SUBSCRIPTION_APPROVAL,
      integrationDeviceId: null,
      integrationDevice: null,
      connection: { grantId: "grant-example", name: "assistant-connection" },
    };
    expect(subscriptionApprovalDocument({ approval: connectionOwned })).toEqual(connectionOwned);
    expect(
      subscriptionApprovalDocument({
        approval: { ...connectionOwned, connection: { grantId: "grant-example", name: " " } },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: {
          ...SUBSCRIPTION_APPROVAL,
          connection: { grantId: "grant-example", name: "assistant-connection" },
        },
      }),
    ).toBeNull();
    expect(
      installedWatchDelivery({
        dsl: { watch: { delivery: { kind: "mcp-event", connection: "grant-example", label: "Invoices" } } },
      }).text,
    ).toBe("Tells the connected app that asked for it (Invoices).");
  });

  test("unwraps only trusted subscription detail envelopes", () => {
    expect(subscriptionApprovalDocument({ approval: SUBSCRIPTION_APPROVAL })).toEqual(
      SUBSCRIPTION_APPROVAL,
    );
    expect(privacySubscriptionDocument({ subscription: SUBSCRIPTION })).toEqual(SUBSCRIPTION);
    expect(subscriptionApprovalDocument({ approval: {} })).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: { id: "partial-example", status: "pending" },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: { ...SUBSCRIPTION_APPROVAL, reaction: { kind: "agent-workflow" } },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: {
          ...SUBSCRIPTION_APPROVAL,
          integration: { displayName: "OpenClaw", source: "fallback" },
        },
      }),
    ).toBeNull();
    // A watch compiled by the Watch V2 engine records no categories.
    expect(
      subscriptionApprovalDocument({
        approval: { ...SUBSCRIPTION_APPROVAL, categories: [] },
      }),
    ).not.toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: { ...SUBSCRIPTION_APPROVAL, categories: [" "] },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: { ...SUBSCRIPTION_APPROVAL, createdAt: 0 },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: { ...SUBSCRIPTION_APPROVAL, expiresAt: 0 },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: {
          ...SUBSCRIPTION_APPROVAL,
          integrationDevice: { ...SUBSCRIPTION_APPROVAL.integrationDevice, id: "wrong-device" },
        },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: {
          ...SUBSCRIPTION_APPROVAL,
          workflow: { ...SUBSCRIPTION_APPROVAL.workflow, id: "wrong-workflow" },
        },
      }),
    ).toBeNull();
    expect(
      subscriptionApprovalDocument({
        approval: {
          ...SUBSCRIPTION_APPROVAL,
          interpretation: {
            ...SUBSCRIPTION_APPROVAL.interpretation,
            summary: "A different interpretation",
          },
        },
      }),
    ).toBeNull();
    expect(privacySubscriptionDocument({ evidence: { documentId: "private" } })).toBeNull();
  });

  test.each(["cli", "ios", "collector", "browser"])(
    "accepts a watch owned by a %s device so its measurement still reaches the card",
    (kind) => {
      const approval = {
        ...SUBSCRIPTION_APPROVAL,
        integration: { displayName: "Fictional console", source: "token" },
        integrationDevice: { ...SUBSCRIPTION_APPROVAL.integrationDevice, kind },
        grounding: {
          matchesNow: false,
          matchCount: 10,
          recentMatchCount: 1,
          latestMatchAt: 1_700_000_000_000,
          liveness: "active",
          horizonMs: 30 * 24 * 60 * 60 * 1000,
        },
      };
      expect(subscriptionApprovalDocument({ approval })).toEqual(approval);
      const nodes = expandToHostNodes(SubscriptionApprovalDetail({
        approval,
        busy: null,
        error: null,
        onApprove: vi.fn(),
        onDeny: vi.fn(),
      }));
      expect(nodes.some((node) => node.class.includes("privacy-subscription-grounding"))).toBe(true);
    },
  );

  test("still rejects an approval whose owning device carries no kind at all", () => {
    expect(
      subscriptionApprovalDocument({
        approval: {
          ...SUBSCRIPTION_APPROVAL,
          integrationDevice: { ...SUBSCRIPTION_APPROVAL.integrationDevice, kind: "" },
        },
      }),
    ).toBeNull();
  });

  test("reconciles a lost revoke response without repeating the mutation", async () => {
    vi.mocked(revokePrivacySubscription).mockClear();
    vi.mocked(getPrivacySubscription).mockClear();
    vi.mocked(revokePrivacySubscription).mockRejectedValueOnce(
      new Error("Connection closed before the response arrived."),
    );
    vi.mocked(getPrivacySubscription).mockResolvedValueOnce({
      subscription: { ...SUBSCRIPTION, status: "revoked" },
    });

    await expect(
      revokePrivacySubscriptionRequest(SUBSCRIPTION.id),
    ).resolves.toMatchObject({ id: SUBSCRIPTION.id, status: "revoked" });
    expect(revokePrivacySubscription).toHaveBeenCalledTimes(1);
    expect(getPrivacySubscription).toHaveBeenCalledTimes(1);
  });

  test("preserves the original revoke failure when reconciliation is non-terminal", async () => {
    vi.mocked(revokePrivacySubscription).mockClear();
    vi.mocked(getPrivacySubscription).mockClear();
    const actionFailure = new Error("Revoke response was lost.");
    vi.mocked(revokePrivacySubscription).mockRejectedValueOnce(actionFailure);
    vi.mocked(getPrivacySubscription).mockResolvedValueOnce({
      subscription: { ...SUBSCRIPTION, status: "active" },
    });

    await expect(
      revokePrivacySubscriptionRequest(SUBSCRIPTION.id),
    ).rejects.toBe(actionFailure);
    expect(revokePrivacySubscription).toHaveBeenCalledTimes(1);
    expect(getPrivacySubscription).toHaveBeenCalledTimes(1);
  });

  test("renders exact condition and reaction while explaining identifier-only delivery", () => {
    const nodes = expandToHostNodes(SubscriptionApprovalDetail({
      approval: SUBSCRIPTION_APPROVAL,
      busy: null,
      error: null,
      onApprove: vi.fn(),
      onDeny: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ").replace(/\s+/g, " ");
    expect(text).toContain(SUBSCRIPTION_APPROVAL.condition.description);
    expect(text).toContain(SUBSCRIPTION_APPROVAL.reaction.instruction);
    expect(text).toContain(SUBSCRIPTION_APPROVAL.integrationDevice.name);
    expect(text).toContain(SUBSCRIPTION_APPROVAL.workflow.name);
    expect(text).toContain(SUBSCRIPTION_APPROVAL.workflow.purpose);
    expect(text).toContain("Document identifiers, titles, content, people, source metadata");
    expect(text).not.toContain("document-example-private");
    expect(nodes.some((node) => node.tag === "button" && node.text === "Approve watch")).toBe(true);
  });

  test("the request page says the passkey comes next when the gateway asks for it; Don't allow never does", () => {
    const nodes = expandToHostNodes(SubscriptionApprovalDetail({
      approval: SUBSCRIPTION_APPROVAL,
      busy: null,
      error: null,
      onApprove: vi.fn(),
      onDeny: vi.fn(),
      stepUp: true,
    }));
    const buttons = nodes.filter((node) => node.tag === "button").map((node) => node.text.trim());
    expect(buttons).toContain("Approve with passkey");
    expect(buttons).toContain("Don’t allow");
  });

  test("shows a Claude task the agent supplied by its trigger id and offers the connection that may ask", () => {
    const nodes = expandToHostNodes(SubscriptionApprovalDetail({
      approval: {
        ...SUBSCRIPTION_APPROVAL,
        deliverTo: {
          kind: "claude_task",
          watchId: "watch-example",
          triggerId: "trig_example01",
          awaitingOwner: true,
          askGrantId: "grant-example",
          askConnectionName: "Northstar assistant",
        },
      },
      busy: null,
      error: null,
      onApprove: vi.fn(),
      onDeny: vi.fn(),
      askConnections: [
        { grantId: "grant-example", name: "Northstar assistant" },
        { grantId: "grant-research", name: "Research assistant" },
      ],
      onAskGrantId: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ").replace(/\s+/g, " ");
    expect(text).toContain("trig_example01");
    expect(text).toContain("Research assistant");
    // The default is the connection the request names, listed once.
    expect(nodes.filter((node) => node.tag === "option" && node.text === "Northstar assistant")).toHaveLength(1);
    expect(nodes.some((node) => node.tag === "button" && node.text === "Approve watch and task")).toBe(true);
  });

  test("quotes the instructions the agent saved and the start it asks for, and nothing without them", () => {
    const render = (instructions?: unknown) =>
      expandToHostNodes(SubscriptionApprovalDetail({
        approval: { ...SUBSCRIPTION_APPROVAL, ...(instructions ? { instructions } : {}) },
        busy: null,
        error: null,
        onApprove: vi.fn(),
        onDeny: vi.fn(),
      }));
    const nodes = render({ instructions: "File the fictional invoice under Bills.", prefer: "fresh_run" });
    expect(nodes.find((node) => node.class === "watch-review-condition")?.text).toBe(SUBSCRIPTION_APPROVAL.condition.description);
    const quote = nodes.find((node) => node.class === "watch-instructions-text");
    expect(quote?.text).toBe("File the fictional invoice under Bills.");
    const text = nodes.map((node) => node.text).join(" ").replace(/\s+/g, " ");
    expect(text).toContain("What the agent will do when it fires");
    expect(text).toContain("start a fresh run");
    expect(render().some((node) => node.class.includes("watch-instructions"))).toBe(false);
  });

  test("renders the live measurement under the interpreted condition", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const nodes = expandToHostNodes(SubscriptionApprovalDetail({
      approval: {
        ...SUBSCRIPTION_APPROVAL,
        grounding: {
          matchesNow: false,
          matchCount: 1,
          recentMatchCount: 0,
          latestMatchAt: Date.now() - 396 * DAY_MS,
          liveness: "dormant",
          horizonMs: 30 * DAY_MS,
        },
      },
      busy: null,
      error: null,
      onApprove: vi.fn(),
      onDeny: vi.fn(),
    }));
    const block = nodes.find((node) => node.class.includes("privacy-subscription-grounding"));
    expect(block).toBeDefined();
    expect(block.class).toContain("warning");
    expect(block.text).toBe(
      "Does not match right now · 0 matching rows in the last 30 days · latest matching data last year",
    );
  });

  test.each([
    ["absent", undefined],
    ["null", null],
    ["malformed", { matchesNow: false, matchCount: "many" }],
  ])("omits the measurement when the gateway reported %s grounding", (_label, grounding) => {
    const nodes = expandToHostNodes(SubscriptionApprovalDetail({
      approval: { ...SUBSCRIPTION_APPROVAL, grounding },
      busy: null,
      error: null,
      onApprove: vi.fn(),
      onDeny: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(nodes.some((node) => node.class.includes("privacy-subscription-grounding"))).toBe(false);
    expect(text).not.toContain("matching rows");
    expect(text).not.toContain("Does not match right now");
    expect(nodes.some((node) => node.tag === "button" && node.text === "Approve watch")).toBe(true);
  });

  test("describes a live watch without implying it already fired", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = Date.now();
    expect(subscriptionGroundingCopy({
      matchesNow: true,
      matchCount: 400,
      recentMatchCount: 12,
      latestMatchAt: now - 2 * 60 * 60 * 1000,
      liveness: "active",
      horizonMs: 30 * DAY_MS,
    }, now)).toBe(
      "Matches right now · 12 matching rows in the last 30 days · latest matching data 2 hours ago",
    );
    expect(subscriptionGroundingCopy({
      matchesNow: false,
      matchCount: 0,
      recentMatchCount: 0,
      latestMatchAt: null,
      liveness: "empty",
      horizonMs: 30 * DAY_MS,
    }, now)).toBe("Does not match right now · no matching data yet");
  });

  test("offers revoke for every non-purged-terminal watch status", () => {
    // Denied included: denial leaves the watch open to revision, so revoking
    // it is the operator's path to making it purgeable.
    expect(
      ["pending_approval", "active", "paused", "denied"].map(canRevokePrivacySubscription),
    ).toEqual([true, true, true, true]);
    expect(["revoked", "expired"].map(canRevokePrivacySubscription)).toEqual([false, false]);
  });

  test("offers permanent delete only once a record is terminal", () => {
    expect(["revoked", "expired"].map(canPurgePrivacySubscription)).toEqual([true, true]);
    expect(
      ["pending_approval", "active", "paused", "denied"].map(canPurgePrivacySubscription),
    ).toEqual([false, false, false, false]);
  });

  test("a firing's page says what happened, where it went and what the agent did, in that order", () => {
    const watch = {
      id: "watch-example",
      name: "rollout",
      status: "active",
      request: "Tell me when a rollout plan arrives",
      disclosure: {
        subscriptionId: SUBSCRIPTION.id,
        externalAgent: { clientName: "claude", connectionName: "deskbot 5" },
        interpretation: "A rollout plan arrives",
      },
      delivery: {
        route: { kind: "stream", open: true },
        firings: [{ firingId: FIRING_DETAIL.id, state: "handled", deliveredAt: 1_700_000_520_000, handledAt: 1_700_000_540_000 }],
      },
    };
    const nodes = expandToHostNodes(WatchFiringDetail({ firing: FIRING_DETAIL, watch }));
    const headings = nodes.filter((node) => node.tag === "h2").map((node) => node.text);
    expect(headings).toEqual(["What happened", "Where it went", "What deskbot 5 did with it"]);
    // The page is titled by the watch, never by a record id.
    expect(nodes.find((node) => node.tag === "h1")?.text).toBe("Tell me when a rollout plan arrives");
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain("Northstar rollout plan");
    // What happened names what matched, not the request again.
    expect(text).toContain("It matched “Northstar rollout plan”.");
    expect(text).not.toContain("A rollout plan arrives");
    // Where it went is the delivery alone; the agent's question is the next section's.
    const where = nodes.find((node) => node.props?.["aria-labelledby"] === "watch-firing-where")?.text ?? "";
    expect(where).toContain("Received by deskbot 5 at");
    expect(where).not.toContain("asked Omnesis");
    expect(text).toContain("deskbot 5 asked Omnesis about it");
    expect(text).not.toContain("sfiring_detail");
    // The evidence is reachable, not just named.
    expect(nodes.find((node) => node.props?.class?.startsWith("doc-chip"))?.props.href).toBe(
      "/portal/doc/doc_firing_detail",
    );
    expect(nodes.find((node) => node.props?.class === "privacy-feed-row")?.props.href).toBe(
      "/portal/audit/conversations/answer_conversation_detail/exchanges/answer_task_detail",
    );
    // The engineer's view is one folded section at the end.
    expect(nodes.filter((node) => node.tag === "<FiringTechnical>")).toHaveLength(1);
    // A watch its app gave a short name is titled by that name.
    const named = { ...watch, dsl: { watch: { delivery: { kind: "mcp-event", label: "Rollout plans" } } } };
    const namedNodes = expandToHostNodes(WatchFiringDetail({ firing: FIRING_DETAIL, watch: named }));
    expect(namedNodes.find((node) => node.tag === "h1")?.text).toBe("Rollout plans");
  });

  test("says plainly when nothing in the corpus is behind a firing and the agent asked nothing", () => {
    const nodes = expandToHostNodes(WatchFiringDetail({
      subscription: SUBSCRIPTION,
      firing: { ...FIRING_DETAIL, evidenceDocuments: [], answerTasks: [], evidenceDocumentIds: [] },
    }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain("came true on a clock");
    expect(text).toContain("has not asked Omnesis about this firing");
    expect(nodes.some((node) => node.props?.class?.startsWith("doc-chip"))).toBe(false);
  });

  test("a firing about items links each item, and tells what happened by them", () => {
    const firing = {
      ...FIRING_DETAIL,
      evidenceDocuments: [
        { id: "doc-chat", title: "Maya Reeves", sourceId: "whatsapp-messages:example" },
        { id: "doc-plan", title: "Northstar rollout plan", sourceId: "files:example" },
      ],
      items: [{
        id: "chat+g.us:3EB0/1",
        docId: "doc-chat",
        at: "2026-05-04T08:16:00.000Z",
        author: "Maya Reeves",
        excerpt: "The invoice is attached.",
      }],
    };
    const nodes = expandToHostNodes(WatchFiringDetail({ firing, subscription: SUBSCRIPTION }));
    const what = nodes.find((node) => node.props?.["aria-labelledby"] === "watch-firing-what")?.text ?? "";
    expect(what).toContain("It matched one item in “Maya Reeves”.");
    expect(what).toContain("From Maya Reeves");
    expect(what).toContain("The invoice is attached.");
    const links = nodes.filter((node) => node.tag === "a" && String(node.class).startsWith("doc-chip"));
    // The item's own link replaces the plain link to its document; the other
    // document keeps its chip.
    expect(links.map((node) => node.props.href)).toEqual([
      "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F1",
      "/portal/doc/doc-plan",
    ]);
    expect(nodes.find((node) => node.tag === "time" && String(node.class).includes("watch-match-when"))?.props.datetime)
      .toBe("2026-05-04T08:16:00.000Z");
  });

  test("the sentence counts items before documents, and names a document only when it knows it", () => {
    const item = (id: string, docId = "doc-chat") => ({ id, docId, at: null, author: null, excerpt: null });
    const documents = [{ id: "doc-chat", title: " Maya Reeves " }];
    expect(firingMatchSentence(documents, [item("m-1")])).toBe("It matched one item in “Maya Reeves”.");
    expect(firingMatchSentence(documents, [item("m-1", "doc-elsewhere")])).toBe("It matched one item.");
    expect(firingMatchSentence([], [item("m-1")])).toBe("It matched one item.");
    expect(firingMatchSentence(documents, [item("m-1"), item("m-2"), item("m-3")])).toBe("It matched 3 items.");
    // A firing about documents reads as it always has.
    expect(firingMatchSentence(documents)).toBe("It matched “Maya Reeves”.");
    expect(firingMatchSentence([{ id: "a" }, { id: "b" }], [])).toBe("It matched 2 documents.");
    expect(firingMatchSentence([], [])).toBeNull();
  });

  test("the sentence uses the sources' own noun, and the title of where the item sits now", () => {
    setSourceMeta({ "whatsapp-messages": { itemNoun: "message" }, "android-call-log": { itemNoun: "call" }, notes: {} });
    try {
      const item = (id: string, docId: string, title: string | null = null) => ({ id, docId, at: null, author: null, excerpt: null, title });
      const documents = [
        { id: "chat", title: "Choir", sourceId: "whatsapp-messages:example" },
        { id: "chat-2", title: "Choir, later", sourceId: "whatsapp-messages:example" },
        { id: "calls", title: "Calls", sourceId: "android-call-log:phone" },
        { id: "note", title: "Note", sourceId: "notes:local" },
      ];
      expect(firingMatchSentence(documents, [item("m-1", "chat")])).toBe("It matched one message in “Choir”.");
      expect(firingMatchSentence(documents, [item("m-1", "chat", "Choir (part 2)")])).toBe("It matched one message in “Choir (part 2)”.");
      expect(firingMatchSentence(documents, [item("m-1", "chat"), item("m-2", "chat-2")])).toBe("It matched 2 messages.");
      expect(firingMatchSentence(documents, [item("c-1", "calls")])).toBe("It matched one call in “Calls”.");
      // Sources that disagree, or one that names no noun, read as items.
      expect(firingMatchSentence(documents, [item("m-1", "chat"), item("c-1", "calls")])).toBe("It matched 2 items.");
      expect(firingMatchSentence(documents, [item("n-1", "note")])).toBe("It matched one item in “Note”.");
    } finally {
      setSourceMeta({});
    }
  });

  test("a firing's delivery comes from its own state, then the watch's, then the outbox", () => {
    const watch = { delivery: { firings: [{ firingId: "f1", state: "delivered", deliveredAt: 5 }] } };
    expect(firingDeliveryRecord({ id: "f1", connectionDelivery: { state: "handled" } }, watch)).toEqual({ state: "handled" });
    expect(firingDeliveryRecord({ id: "f1" }, watch)).toEqual({ firingId: "f1", state: "delivered", deliveredAt: 5 });
    expect(firingDeliveryRecord({ id: "f2", delivery: { status: "delivered", acceptedAt: 7 } }, watch))
      .toMatchObject({ state: "delivered", deliveredAt: 7 });
    expect(firingDeliveryRecord({ id: "f2", delivery: { status: "failed" } }, null)).toMatchObject({ state: "gave_up" });
    expect(firingDeliveryRecord({ id: "f2", delivery: { status: "pending" } }, null)).toMatchObject({ state: "sending" });
    expect(firingDeliveryRecord({ id: "f2" }, null)).toBeNull();
  });

  test("a firing waiting for a connected app names the connection, its logo and when a session was last connected", () => {
    const lastConnectedAt = 1_700_000_400_000;
    const firing = {
      ...FIRING_DETAIL,
      delivery: null,
      connectionDelivery: {
        firingId: FIRING_DETAIL.id,
        state: "sending",
        deliveredAt: null,
        handledAt: null,
        gaveUpAt: null,
        ownerToldAt: null,
        route: "plugin",
        routedAt: 1_700_000_500_000,
        streamOpen: false,
        lastConnectedAt,
        connection: { grantId: "grant-example", externalAgent: { clientName: "claude", connectionName: "deskbot 5" } },
      },
    };
    // The watch is gone from the runtime: the page still names the app from
    // the firing's own record.
    const nodes = expandToHostNodes(WatchFiringDetail({ firing, watch: null, subscription: SUBSCRIPTION }));
    const text = nodes.map((node) => node.text ?? "").join(" ");
    expect(firingApp(firing)).toMatchObject({ name: "deskbot 5" });
    expect(firingRoute(firing, null)).toEqual({ kind: "stream", open: false, lastConnectedAt });
    expect(text).toContain("Waiting for deskbot 5…");
    expect(text).toContain(`No session connected since ${formatPrivacyTimeOfDay(lastConnectedAt)}`);
    expect(text).not.toContain("Delivered");
  });

  test("watch request list links into the Watches inbox", () => {
    const nodes = expandToHostNodes(SubscriptionApprovalList({
      approvals: [SUBSCRIPTION_APPROVAL],
    }));
    expect(nodes.find((node) => node.tag === "a")?.props.href).toBe(
      "/portal/watches/approvals/subscription-approval-example",
    );
  });
});

// A watch the operator asked for, as the listing hands it over: no definition,
// because the listing omits it, and the request in the words it was asked in.
const INSTALLED_WATCH_ENTRY = {
  id: "watch-shipment-example",
  name: "shipment-delay",
  status: "active",
  addedAt: "2026-05-04T09:00:00.000Z",
  fromSeq: 4210,
  note: null,
  request: "tell me when a supplier says a shipment will be late",
  firings: 3,
};

// The same watch as the detail read returns it: the definition verbatim, which
// is the only place the proposition and the delivery block live.
const INSTALLED_WATCH = {
  id: INSTALLED_WATCH_ENTRY.id,
  name: INSTALLED_WATCH_ENTRY.name,
  status: "active",
  addedAt: INSTALLED_WATCH_ENTRY.addedAt,
  fromSeq: INSTALLED_WATCH_ENTRY.fromSeq,
  note: null,
  dsl: {
    watch: {
      name: "shipment-delay",
      nl_query: "tell me when a supplier says a shipment will be late",
      firing_policy: { kind: "once_per_key" },
      nodes: [
        {
          id: "supplier-mail",
          type: "source.document_event",
          filter: { source: "gmail", event: ["created"] },
          recall: { semantic: { query: "shipment delayed", threshold: 0.35 } },
          judge: {
            proposition: "the message says a shipment will arrive later than promised",
            output_schema: { decision: "boolean" },
          },
        },
      ],
      sink: { input: "supplier-mail" },
    },
  },
};

/** A watch that wakes an integration, with the record that authorised it. */
const WAKE_DISCLOSURE = {
  authoredBy: "integration",
  subscriptionId: "subscription-example",
  status: "active",
  integrationName: "Fictional OpenClaw integration",
  revision: 1,
  interpretation: "A supplier says a shipment will be late",
  condition: "tell me when a supplier says a shipment will be late",
  instruction: "Draft a reply asking for a revised date",
  evidence: "documents",
  approval: { status: "approved" },
  expiresAt: 1_800_000_000_000,
  revokedAt: null,
  policyRevision: "policy-revision-example",
  firingCount: 2,
  lastFiredAt: 1_700_000_500_000,
};

describe("one watch, one page", () => {
  const detail = (props) =>
    expandToHostNodes(
      InstalledWatchDetail({
        watch: { ...INSTALLED_WATCH, disclosure: WAKE_DISCLOSURE },
        firings: [],
        onRemove: vi.fn(),
        onRevoke: vi.fn(),
        onPurge: vi.fn(),
        ...props,
      }),
    );

  // Who asked for a watch and where its firings go are facts on the row, not
  // sections the list divides into.
  test("says who asked and where a firing goes, on the row", () => {
    const nodes = expandToHostNodes(
      InstalledWatchList({
        watches: [
          { ...INSTALLED_WATCH_ENTRY, delivery: "omnesis-notify", disclosure: null },
          {
            ...INSTALLED_WATCH_ENTRY,
            id: "watch-wake-example",
            delivery: "agent-wake",
            disclosure: WAKE_DISCLOSURE,
          },
        ],
      }),
    );
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain("You asked for this");
    expect(text).toContain("Notifies you");
    expect(text).toContain("Fictional OpenClaw integration asked for this");
    expect(text).toContain("Wakes Fictional OpenClaw integration");
    // One list, no headings dividing it, and no glyph opening each row.
    expect(text).not.toContain("Watches you asked for");
    expect(text).not.toContain("Watches an integration asked for");
    expect(nodes.some((node) => node.props?.class === "privacy-subscription-icon")).toBe(false);
  });

  test("titles a row by the watch's short name with its request beneath, else by the request", () => {
    const nodes = expandToHostNodes(
      InstalledWatchList({
        watches: [
          { ...INSTALLED_WATCH_ENTRY, label: "Late shipments" },
          { ...INSTALLED_WATCH_ENTRY, id: "watch-unnamed-example", request: "tell me when a fictional invoice is overdue" },
        ],
      }),
    );
    const strong = nodes.filter((node) => node.tag === "strong").map((node) => node.text);
    expect(strong).toContain("Late shipments");
    expect(strong).toContain("tell me when a fictional invoice is overdue");
    const secondary = nodes.filter((node) => node.props?.class === "watch-row-request").map((node) => node.text);
    expect(secondary).toEqual([INSTALLED_WATCH_ENTRY.request]);
  });

  test("says where a firing goes and leaves the record's bookkeeping off screen", () => {
    const text = detail({
      tab: "delivery",
      egress: [{ id: "firing-example", createdAt: 1_700_000_500_000, deliveryStatus: "delivered" }],
    })
      .map((node) => node.text)
      .join(" ");
    expect(text).toContain("Fictional OpenClaw integration");
    // What a firing tells the agent to do lives on Instructions & approvals.
    expect(text).not.toContain("Draft a reply asking for a revised date");
    const instructions = detail({ tab: "instructions" }).find((node) => node.tag === "<WatchInstructionsTab>");
    expect(instructions?.props.disclosure).toBe(WAKE_DISCLOSURE);

    // The record's identity, its revision and the policy revision that judged
    // it are all readable from the address bar or the definition. Restating the
    // compiler's reading of the request under "Approved as" says what "What you
    // asked for" already said, in worse words.
    expect(text).not.toContain("policy-r…xample");
    expect(text).not.toContain("Approved as");
    expect(text).not.toContain("Policy revision");
    expect(text).not.toContain("A supplier says a shipment will be late");
  });

  test("manages the watch from its header on either tab, never from Delivery settings", () => {
    for (const tab of ["activity", "delivery"]) {
      const nodes = detail({ tab });
      const menu = nodes.find((node) => node.tag === "<RowActionMenu>");
      expect(menu?.props.items.map((item: any) => item.label)).toEqual([
        "Revoke this watch’s access",
        "Remove watch",
      ]);
      const text = nodes.map((node) => node.text).join(" ");
      expect(text).not.toContain("Manage watch");
    }
  });

  test("offers Pause or Resume where the page is handed the control and the watch can take it", () => {
    const button = (nodes: any[]) => nodes.find((node) => node.tag === "button" && String(node.class).includes("watch-pause-button"));
    const onTogglePause = vi.fn();
    // The route hands no control on a gateway without owner pause.
    expect(button(detail({ watch: { ...INSTALLED_WATCH, pausedBy: null, disclosure: WAKE_DISCLOSURE } }))).toBeUndefined();
    const active = detail({ onTogglePause, watch: { ...INSTALLED_WATCH, pausedBy: null, disclosure: WAKE_DISCLOSURE } });
    expect(button(active)?.text.trim()).toBe("Pause");
    button(active).props.onClick();
    expect(onTogglePause).toHaveBeenCalledTimes(1);
    const paused = detail({ onTogglePause, watch: { ...INSTALLED_WATCH, status: "paused", pausedBy: "agent", disclosure: WAKE_DISCLOSURE } });
    expect(button(paused)?.text.trim()).toBe("Resume");
    const text = paused.map((node) => node.text).join(" ");
    expect(text).toContain("Paused");
    // The header says who paused it.
    expect(text).toContain("Paused by Fictional OpenClaw integration");
    const ownPause = detail({ onTogglePause, watch: { ...INSTALLED_WATCH, status: "paused", pausedBy: "owner" } });
    expect(ownPause.map((node) => node.text).join(" ")).toContain("Paused by you");
    // A finished watch cannot be paused.
    expect(button(detail({ onTogglePause, watch: { ...INSTALLED_WATCH, status: "retired", pausedBy: null } }))).toBeUndefined();
  });

  test("an instruction change waits at the top of the page with both versions, on any tab", () => {
    const decide = vi.fn();
    const instructions = {
      loaded: true,
      available: true,
      busy: null,
      error: "",
      decide,
      value: {
        instructions: "Post a two-line summary.",
        prefer: "same_conversation",
        change: { id: "change-1", requestedAt: 1_700_000_000_000, instructions: "Draft a reply and wait.", prefer: "fresh_run" },
      },
    };
    for (const tab of ["activity", "delivery"]) {
      const nodes = detail({ tab, instructions });
      const text = nodes.map((node) => node.text).join(" ");
      expect(text).toContain("wants to change what happens when this watch fires");
      expect(text).toContain("Post a two-line summary.");
      expect(text).toContain("Draft a reply and wait.");
      nodes.find((node) => node.tag === "button" && node.text.trim() === "Keep current").props.onClick();
      expect(decide).toHaveBeenLastCalledWith("keep");
      nodes.find((node) => node.tag === "button" && node.text.trim() === "Approve change").props.onClick();
      expect(decide).toHaveBeenLastCalledWith("approve");
    }
    const settled = detail({ instructions: { ...instructions, value: { ...instructions.value, change: null } } });
    expect(settled.map((node) => node.text).join(" ")).not.toContain("wants to change");
  });

  test("a firing says what it matched, when, and what the watch looks for, beside the technical trace", () => {
    const nodes = detail({
      watch: { ...INSTALLED_WATCH, disclosure: WAKE_DISCLOSURE },
      firings: [{
        seq: 52,
        firedAt: "2026-05-04T09:00:00.000Z",
        noticedAt: "2026-05-04T10:42:00.000Z",
        documents: [{ id: "doc-a", title: "Supplier update", sourceId: "files:example" }, { id: "doc-b", title: "Second read", sourceId: "files:example" }],
      }],
    });
    const reason = nodes.filter((node) => String(node.class).includes("watch-match-reason")).map((node) => node.text).join(" ");
    expect(reason).toContain("Matched");
    expect(nodes.find((node) => node.tag === "q" && String(node.class).includes("watch-match-document"))?.text).toBe("Supplier update");
    // Dated by the change that matched, not by the document's own time.
    expect(reason).toContain(`at ${new Date("2026-05-04T10:42:00.000Z").toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`);
    expect(reason).toContain(`This watch looks for: ${WAKE_DISCLOSURE.interpretation}`);
    expect(reason).not.toContain("Second read");
    // Not sent anywhere yet, so the row opens the moment it happened on the Technical tab.
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/technical/52");
  });

  test("the match reason claims no document it did not read, and needs no matched phrase", () => {
    expect(watchMatchReason({ seq: 1, firedAt: "2026-05-04T09:15:00.000Z", documents: [] }, "a supplier is late"))
      .toEqual({ document: null, at: Date.parse("2026-05-04T09:15:00.000Z"), condition: "a supplier is late" });
    expect(watchMatchReason({ seq: 1, documents: [] }, null)).toBeNull();
    expect(watchMatchReason({ seq: 1, documents: [{ id: "d", title: "  " }] }, "")).toBeNull();
  });

  test("a firing about items links to each item, with the item's own time, author and words", () => {
    const nodes = detail({
      firings: [{
        seq: 61,
        firedAt: "2026-05-04T08:16:00.000Z",
        noticedAt: "2026-05-04T08:16:04.000Z",
        documents: [
          { id: "doc-chat", title: "Maya Reeves", sourceId: "whatsapp-messages:example" },
          { id: "doc-plan", title: "Supplier update", sourceId: "files:example" },
        ],
        items: [
          { id: "chat+g.us:3EB0/1", docId: "doc-chat", at: "2026-05-04T08:16:00.000Z", author: "Maya Reeves", excerpt: "On my way 🚲" },
          { id: "chat+g.us:3EB0/2", docId: "doc-chat", at: "2026-05-04T08:19:00.000Z" },
        ],
      }],
    });
    const chips = nodes.filter((node) => node.tag === "a" && String(node.class).startsWith("doc-chip"));
    expect(chips.map((node) => node.props.href)).toEqual([
      "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F1",
      "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F2",
      // The document no item sits in keeps its plain link.
      "/portal/doc/doc-plan",
    ]);
    expect(chips[0].text).toContain("Maya Reeves");
    const times = nodes.filter((node) => node.tag === "time" && String(node.class).includes("watch-match-when"));
    expect(times.map((node) => node.props.datetime)).toEqual(["2026-05-04T08:16:00.000Z", "2026-05-04T08:19:00.000Z"]);
    const reasons = nodes.filter((node) => String(node.class).includes("watch-match-reason")).map((node) => node.text).join(" ");
    expect(reasons).toContain("From Maya Reeves");
    expect(nodes.find((node) => node.tag === "q" && node.text === "On my way 🚲")).toBeDefined();
    // The items already name the document and the time; no second line does.
    expect(reasons).not.toContain("Matched");
    expect(reasons).toContain(`This watch looks for: ${WAKE_DISCLOSURE.interpretation}`);
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/technical/61");
  });

  test("the match reason names no document for a firing about items", () => {
    const firing = {
      seq: 1,
      firedAt: "2026-05-04T08:16:00.000Z",
      documents: [{ id: "doc-chat", title: "Maya Reeves" }],
      items: [{ id: "m-1", docId: "doc-chat", at: "2026-05-04T08:16:00.000Z" }],
    };
    expect(watchMatchReason(firing, "Maya mentions the invoice"))
      .toEqual({ document: null, at: Date.parse("2026-05-04T08:16:00.000Z"), condition: "Maya mentions the invoice" });
    expect(watchMatchReason(firing, null)).toBeNull();
    // Items nothing can link to leave the firing one about its documents.
    expect(watchMatchReason({ ...firing, items: [{ id: "m-1" }] }, null)?.document).toBe("Maya Reeves");
  });

  const openHref = (nodes: any[]) => nodes.find((node) => node.tag === "a" && String(node.class).includes("watch-match-open"))?.props.href;

  test("a sent firing with no caught half still gets a row, and opens the firing's page", () => {
    const nodes = detail({
      egress: [{ id: "firing-example", createdAt: 1_700_000_500_000, deliveryStatus: "delivered" }],
    });
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).not.toContain("firing-example");
    expect(text).toContain("Firing sent to the integration");
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/firings/firing-example?record=subscription-example");
  });

  test("one firing caught and sent is one row, and one link to the firing's page", () => {
    const nodes = detail({
      firings: [{ seq: 41, firedAt: 1_700_000_500_000, delivery: { kind: "agent-wake", delivered: 1 } }],
      egress: [{
        id: "firing-example",
        seq: 41,
        createdAt: 1_700_000_500_000,
        deliveryStatus: "delivered",
      }],
    });
    const rows = nodes.filter((node) => String(node.props?.class).includes("privacy-subscription-firing-row"));
    expect(rows).toHaveLength(1);
    expect(String(rows[0].props.class)).toContain("is-link");
    expect(nodes.filter((node) => node.tag === "a" && String(node.class).includes("watch-match-open"))).toHaveLength(1);
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/firings/firing-example?record=subscription-example");
  });

  const dimmed = (nodes: any[]) => nodes.filter((node) => String(node.class).includes("watch-link--absent"));

  test("a firing without its sent record retains the explanation without a dead audit control", () => {
    const nodes = detail({ firings: [{ seq: 41, firedAt: 1_700_000_500_000, delivery: { kind: "agent-wake", delivered: 1 } }] });
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/technical/41");
    expect(dimmed(nodes)).toHaveLength(0);
  });

  test("a sent-only firing retains its delivery record without guessing a matching explanation", () => {
    const nodes = detail({ egress: [{ id: "firing-example", createdAt: 1_700_000_500_000, deliveryStatus: "delivered" }] });
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/firings/firing-example?record=subscription-example");
    expect(dimmed(nodes)).toHaveLength(0);
  });

  // "This firing sent nothing" and "the ledger did not answer" are different
  // claims, and a failed egress read only supports the second. The banner above
  // the list carries it; the rows say nothing rather than the wrong thing.
  test("a failed egress read leaves audit off the rows rather than dimming it", () => {
    const nodes = detail({
      firings: [{ seq: 41, firedAt: 1_700_000_500_000, delivery: { kind: "agent-wake", delivered: 1 } }],
      egressError: "Gateway unreachable",
    });
    expect(nodes.map((node) => node.text).join(" ")).toContain("Failed to load what it has sent");
    expect(dimmed(nodes)).toEqual([]);
    expect(nodes.filter((node) => node.text?.trim() === "Delivery record")).toEqual([]);
  });

  // A watch that wakes nobody has no egress ledger, so "audit" names a record
  // that cannot exist. Dimming it would report a permanent absence as a gap.
  test("a watch that tells nobody carries debug alone on its firings", () => {
    const nodes = expandToHostNodes(
      InstalledWatchDetail({
        watch: { ...INSTALLED_WATCH, disclosure: null },
        firings: [{ seq: 41, firedAt: 1_700_000_500_000, delivery: { kind: "none" } }],
        onRemove: () => {},
      }),
    );
    expect(openHref(nodes)).toBe("/portal/watches/watch-shipment-example/technical/41");
    expect(dimmed(nodes)).toEqual([]);
  });

  test("a firing with no sequence remains readable without a broken explanation link", () => {
    const nodes = detail({ firings: [{ firedAt: 1_700_000_500_000, delivery: { kind: "agent-wake", delivered: 1 } }] });
    expect(openHref(nodes)).toBeUndefined();
    expect(nodes.map((node) => node.text).join(" ")).toContain("The watch condition was met");
  });

  // A watch that wakes nobody has no disclosure to make. An empty section would
  // report that as something missing rather than as the ordinary case.
  test("shows no disclosure section for a watch that tells nobody", () => {
    const text = expandToHostNodes(
      InstalledWatchDetail({
        watch: { ...INSTALLED_WATCH, disclosure: null },
        firings: [],
        onRemove: vi.fn(),
      }),
    )
      .map((node) => node.text)
      .join(" ");
    expect(text).not.toContain("What it tells an integration");
    expect(text).not.toContain("Revoke this watch's access");
  });

  // The egress ledger is what left the machine; the firings above are what the
  // runtime caught. A watch can catch something and fail to send it, so a
  // failed read of one must never be reported as the other being empty.
  test("does not read a failed egress read as nothing having been sent", () => {
    const text = detail({ egressError: "Firing history is unavailable." })
      .map((node) => node.text)
      .join(" ");
    expect(text).toContain("Firing history is unavailable.");
    expect(text).not.toContain("It has never reached out.");
  });
});

describe("a firing's address", () => {
  const notFound = () => Object.assign(new Error("Not found"), { status: 404 });
  const WATCH = { id: "watch-gone", name: "Fictional parcel", status: "active", disclosure: { subscriptionId: SUBSCRIPTION.id } };
  const RECORD = { ...SUBSCRIPTION, watchId: "watch-gone", status: "revoked" };

  test("a removed watch's firing opens from an Audit link through the record it carries", async () => {
    vi.mocked(getWatchV2Watch).mockReset().mockRejectedValue(notFound());
    vi.mocked(getPrivacySubscription).mockReset().mockResolvedValue({ subscription: RECORD });
    vi.mocked(getPrivacySubscriptionFiring).mockReset().mockResolvedValue({ firing: FIRING_DETAIL });

    const loaded = await loadWatchFiring({ ownerId: "watch-gone", firingId: FIRING_DETAIL.id, recordId: SUBSCRIPTION.id });

    expect(getPrivacySubscriptionFiring).toHaveBeenCalledWith(SUBSCRIPTION.id, FIRING_DETAIL.id);
    expect(loaded).toMatchObject({ watch: null, firing: { id: FIRING_DETAIL.id }, subscription: { id: SUBSCRIPTION.id }, redirectTo: null });
  });

  test("a legacy address by record stays put once its watch is removed", async () => {
    vi.mocked(getWatchV2Watch).mockReset().mockRejectedValue(notFound());
    vi.mocked(getPrivacySubscription).mockReset().mockResolvedValue({ subscription: RECORD });
    vi.mocked(getPrivacySubscriptionFiring).mockReset().mockResolvedValue({ firing: FIRING_DETAIL });

    const loaded = await loadWatchFiring({ ownerId: SUBSCRIPTION.id, firingId: FIRING_DETAIL.id });

    // The record's watch was asked about and is gone: no redirect to an address that cannot load.
    expect(getWatchV2Watch).toHaveBeenCalledWith("watch-gone");
    expect(loaded).toMatchObject({ watch: null, firing: { id: FIRING_DETAIL.id }, redirectTo: null });
  });

  test("a legacy address by record settles on its watch's address while the watch exists, keeping the record", async () => {
    vi.mocked(getWatchV2Watch).mockReset().mockImplementation(async (id: string) => {
      if (id === "watch-gone") return { watch: WATCH };
      throw notFound();
    });
    vi.mocked(getPrivacySubscription).mockReset().mockResolvedValue({ subscription: RECORD });
    vi.mocked(getPrivacySubscriptionFiring).mockReset().mockResolvedValue({ firing: FIRING_DETAIL });

    const loaded = await loadWatchFiring({ ownerId: SUBSCRIPTION.id, firingId: FIRING_DETAIL.id });

    expect(loaded.redirectTo).toBe(`/portal/watches/watch-gone/firings/${FIRING_DETAIL.id}?record=${SUBSCRIPTION.id}`);
  });

  test("a live watch's firing is read through the watch's own record", async () => {
    vi.mocked(getWatchV2Watch).mockReset().mockResolvedValue({ watch: WATCH });
    vi.mocked(getPrivacySubscription).mockReset();
    vi.mocked(getPrivacySubscriptionFiring).mockReset().mockResolvedValue({ firing: FIRING_DETAIL });

    const loaded = await loadWatchFiring({ ownerId: "watch-gone", firingId: FIRING_DETAIL.id });

    expect(getPrivacySubscription).not.toHaveBeenCalled();
    expect(getPrivacySubscriptionFiring).toHaveBeenCalledWith(SUBSCRIPTION.id, FIRING_DETAIL.id);
    expect(loaded).toMatchObject({ watch: { id: "watch-gone" }, redirectTo: null });
  });
});

describe("the status a watch shows", () => {
  test("says a watch an agent asked for is waiting while its request is pending", () => {
    const watch = { id: "w1", name: "invoice-mail", status: "active" };
    expect(
      displayedWatchStatus({ ...watch, disclosure: { subscriptionId: "s1", status: "pending_approval" } }),
    ).toEqual({ label: "Waiting for approval", tone: "warning" });
    expect(
      displayedWatchStatus({ ...watch, disclosure: { subscriptionId: "s1", status: "denied" } }),
    ).toEqual({ label: "Denied", tone: "muted" });
    expect(
      displayedWatchStatus({ ...watch, disclosure: { subscriptionId: "s1", status: "active" } }).tone,
    ).toBe("success");
    expect(displayedWatchStatus({ ...watch, status: "paused" }).tone).toBe("muted");
  });
});

describe("the notice about compiling new watches", () => {
  test("appears only when the effective watch compiler cannot run", () => {
    expect(watchCompilerNotice({ watchCompiler: { modelAssigned: false }, brain: { modelAssigned: true } })).toContain(
      "can't compile new watches",
    );
    expect(watchCompilerNotice({ watchCompiler: { modelAssigned: true }, brain: { modelAssigned: false } })).toBeNull();
    expect(watchCompilerNotice({})).toBeNull();
    expect(watchCompilerNotice(null)).toBeNull();
  });
});

describe("watches the runtime is running", () => {
  test("reads a watch out of the runtime's envelope, and refuses one it cannot address", () => {
    expect(installedWatchDocument({ watch: INSTALLED_WATCH })).toEqual(INSTALLED_WATCH);
    expect(installedWatchDocument(INSTALLED_WATCH)).toEqual(INSTALLED_WATCH);
    // The firings response names its watch under the same key, as a bare name.
    // Reading that as a watch would put a detail screen on screen with no id to
    // address, so the delete button would target nothing.
    expect(installedWatchDocument({ watch: "shipment-delay", firings: [] })).toBeNull();
    expect(installedWatchDocument({ watch: { ...INSTALLED_WATCH, id: "" } })).toBeNull();
    expect(installedWatchDocument({ watch: { ...INSTALLED_WATCH, name: "" } })).toBeNull();
    // A status outside the runtime's own vocabulary means this build is reading
    // a record it does not understand, and every label it would print is a guess.
    expect(installedWatchDocument({ watch: { ...INSTALLED_WATCH, status: "revoked" } })).toBeNull();
    expect(installedWatchDocument(null)).toBeNull();
  });

  test("names a watch by what was asked for, and by its handle when nothing was", () => {
    expect(installedWatchSummary(INSTALLED_WATCH_ENTRY)).toBe(INSTALLED_WATCH_ENTRY.request);
    // The detail read carries no `request` field at all — the request lives
    // inside the definition, and both reads have to name the watch the same way.
    expect(installedWatchSummary(INSTALLED_WATCH)).toBe(INSTALLED_WATCH_ENTRY.request);
    const handWritten = { ...INSTALLED_WATCH, dsl: { watch: { name: "shipment-delay" } } };
    expect(installedWatchSummary(handWritten)).toBe("shipment-delay");
  });

  test("states that a watch with no delivery block interrupts nobody", () => {
    // Silence from a watch that records and one that pushes look identical
    // from the outside, and only one of them is going to tell the operator
    // anything. The absence is stated rather than left to be inferred.
    const quiet = installedWatchDelivery(INSTALLED_WATCH);
    expect(quiet.delivers).toBe(false);
    expect(quiet.text).toContain("Delivers nowhere");

    const pushed = installedWatchDelivery(withDelivery({
      kind: "omnesis-notify",
      title: "Shipment delayed",
      body: "A supplier moved a delivery date.",
    }));
    expect(pushed.delivers).toBe(true);
    expect(pushed.text).toContain("Shipment delayed");
    expect(pushed.text).toContain("A supplier moved a delivery date.");

    const woken = installedWatchDelivery(withDelivery({
      kind: "agent-wake",
      integration: "openclaw",
      instruction: "Draft a reply asking for a revised delivery date.",
    }));
    expect(woken.delivers).toBe(true);
    expect(woken.text).toContain("openclaw");
    expect(woken.text).toContain("Draft a reply asking for a revised delivery date.");
    expect(woken.bindings).toEqual([]);
  });

  test("carries the referents a wake hands over, beside the sentence", () => {
    // The instruction is prose the operator reads; a referent is a value they
    // check against the thing it points at. Folded into the sentence, the one
    // fact that says *which* conversation would read as part of the prose.
    const woken = installedWatchDelivery(withDelivery({
      kind: "agent-wake",
      integration: "openclaw",
      instruction: "Reply in the conversation this came from.",
      bindings: { ticket: "RQ-4417", conversation: "thread-8821" },
    }));

    expect(woken.bindings).toEqual([
      ["conversation", "thread-8821"],
      ["ticket", "RQ-4417"],
    ]);
    // Not in the sentence: a referent read as prose is a referent nobody can
    // compare against anything.
    expect(woken.text).not.toContain("thread-8821");
  });

  test("gives a watch that delivers nowhere no referents to show", () => {
    expect(installedWatchDelivery(INSTALLED_WATCH).bindings).toEqual([]);
    expect(
      installedWatchDelivery(withDelivery({ kind: "omnesis-notify", title: "A delay" })).bindings,
    ).toEqual([]);
  });

  test("reads a watch stored under the old spelling of the notify kind", () => {
    // The stored DSL is served verbatim, so a watch written before the rename
    // still says `ios-push` on the wire. An unrecognised kind falls through to
    // "Delivers nowhere" — a confident false statement about a watch that
    // notifies on every firing, which is worse than a degraded one.
    const stored = installedWatchDelivery(withDelivery({
      kind: "ios-push",
      title: "Shipment delayed",
    }));

    expect(stored.delivers).toBe(true);
    expect(stored.text).toContain("Shipment delayed");
  });

  test("lists installed watches by what they were asked to catch", () => {
    const nodes = expandToHostNodes(InstalledWatchList({
      watches: [
        INSTALLED_WATCH_ENTRY,
        { ...INSTALLED_WATCH_ENTRY, id: "watch/other example", name: "quiet-week", firings: 1 },
      ],
    }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain(INSTALLED_WATCH_ENTRY.request);
    expect(text).toContain("3 firings");
    expect(text).toContain("1 firing");
    const hrefs = nodes.filter((node) => node.tag === "a").map((node) => node.props.href);
    expect(hrefs).toContain("/portal/watches/watch-shipment-example");
    // Watch ids are opaque strings from a store that never promised them to be
    // path-safe, so the row encodes rather than interpolates.
    expect(hrefs).toContain("/portal/watches/watch%2Fother%20example");
  });

  test("puts what waits for the owner first, then the newest, whether paused or active", () => {
    const at = (day: number) => `2026-05-${String(day).padStart(2, "0")}T09:00:00.000Z`;
    const watches = [
      { ...INSTALLED_WATCH_ENTRY, id: "watch-paused-old", status: "paused", addedAt: at(1) },
      { ...INSTALLED_WATCH_ENTRY, id: "watch-active-new", status: "active", addedAt: at(20) },
      { ...INSTALLED_WATCH_ENTRY, id: "watch-paused-mid", status: "paused", addedAt: at(10) },
      { ...INSTALLED_WATCH_ENTRY, id: "watch-done", status: "retired", addedAt: at(25) },
      {
        ...INSTALLED_WATCH_ENTRY,
        id: "watch-change",
        status: "active",
        addedAt: at(2),
        instructionsChange: { id: "change-1", requestedAt: at(21) },
      },
    ];
    expect(orderedInstalledWatches(watches).map((watch) => watch.id)).toEqual([
      "watch-change",
      "watch-active-new",
      "watch-paused-mid",
      "watch-paused-old",
      "watch-done",
    ]);
    // The row that waits wears the attention mark instead of its status.
    const nodes = expandToHostNodes(InstalledWatchList({ watches }));
    const waiting = nodes.filter((node) => String(node.class).includes("watch-row-needs-decision"));
    expect(waiting).toHaveLength(1);
    expect(waiting[0].props.href).toBe("/portal/watches/watch-change");
    expect(nodes.filter((node) => node.class === "watch-needs-approval")).toHaveLength(1);
  });

  test("an announcement this build cannot read is no decision", () => {
    expect(orderedInstalledWatches([
      { ...INSTALLED_WATCH_ENTRY, id: "a", addedAt: "2026-05-02T09:00:00.000Z", instructionsChange: {} },
      { ...INSTALLED_WATCH_ENTRY, id: "b", addedAt: "2026-05-01T09:00:00.000Z", instructionsChange: null },
    ]).map((watch) => watch.id)).toEqual(["a", "b"]);
  });

  test("orders needs-action watches first and finished watches last", () => {
    const watches = [
      { ...INSTALLED_WATCH_ENTRY, id: "watch-done", status: "retired" },
      { ...INSTALLED_WATCH_ENTRY, id: "watch-held", status: "paused" },
      INSTALLED_WATCH_ENTRY,
      { ...INSTALLED_WATCH_ENTRY, id: "watch-second", status: "active" },
    ];
    expect(orderedInstalledWatches(watches).map((watch) => watch.id)).toEqual([
      "watch-held",
      INSTALLED_WATCH_ENTRY.id,
      "watch-second",
      "watch-done",
    ]);

    const nodes = expandToHostNodes(InstalledWatchList({ watches }));
    expect(nodes.filter((node) => node.tag === "h3")).toHaveLength(0);
    // Every row states its own status, so the list needs no heading to say it.
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain("Active");
    expect(text).toContain("Paused");
    expect(text).toContain("Finished");
  });

  test("a status this build has not heard of sorts with the finished, not out of the list", () => {
    const unknown = { ...INSTALLED_WATCH_ENTRY, id: "watch-unknown", status: "hibernating" };
    const ordered = orderedInstalledWatches([unknown, INSTALLED_WATCH_ENTRY]);
    expect(ordered.map((watch) => watch.id)).toEqual([INSTALLED_WATCH_ENTRY.id, "watch-unknown"]);
  });

  test("a firing caught and a firing sent are folded into one row by their journal event", () => {
    const caught = { seq: 41, firedAt: "2026-05-04T09:15:00.000Z", documents: [] };
    const alsoCaught = { seq: 42, firedAt: "2026-05-05T09:15:00.000Z", documents: [] };
    const sent = { id: "sf-41", seq: 41, createdAt: 1_700_000_500_000, deliveryStatus: "delivered" };
    // Written before the runtime stamped a firing with its own identity, so
    // there is no sequence to join on and nothing caught to join it to.
    const unstamped = { id: "sf-old", createdAt: 1_600_000_000_000, deliveryStatus: "delivered" };

    const rows = mergeWatchFirings([alsoCaught, caught], [sent, unstamped]);
    expect(rows.map((row) => row.key)).toEqual(["seq:42", "seq:41", "sent:sf-old"]);
    expect(rows[0].sent).toBeNull();
    expect(rows[1].sent).toBe(sent);
    expect(rows[2].firing).toBeNull();
  });

  test("says where a watch would come from when there are none", () => {
    const nodes = expandToHostNodes(InstalledWatchList({ watches: [] }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain("Ask your agent");
  });

  test("detail shows the request, the condition, and that it tells nobody", () => {
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [],
      onRemove: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain(INSTALLED_WATCH_ENTRY.request);
    expect(text).toContain("Records only");
    expect(text).toContain("This watch has not fired.");
    expect(nodes.some((node) => node.tag === "button" && node.text === "Remove watch")).toBe(false);

    // How the watch is built is not what the page is for. The sentence a model
    // is asked to decide, the record's identifiers and the journal offset the
    // runtime resumes from are all in the definition, which is one disclosure
    // away.
    expect(text).not.toContain("the message says a shipment will arrive later than promised");
    expect(text).not.toContain("journal event 4210");
    expect(text).not.toContain("What it decides");
  });

  test("hands the compile run to the tabs that link its transcript", () => {
    for (const tab of ["instructions", "technical"]) {
      const nodes = expandToHostNodes(InstalledWatchDetail({
        watch: { ...INSTALLED_WATCH, compileRunId: "run-example" },
        tab,
        firings: [],
        onRemove: vi.fn(),
      }));
      const view = nodes.find((node) => node.tag === "<WatchInstructionsTab>" || node.tag === "<WatchTechnicalView>" || node.props?.compileRunId);
      expect(view?.props.watch?.compileRunId ?? view?.props.compileRunId, tab).toBe("run-example");
    }
  });

  test("marks a firing an operator forced rather than passing it off as a catch", () => {
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [
        { seq: 41, firedAt: "2026-05-04T09:15:00.000Z", noticedAt: null, documents: [] },
        {
          seq: -1,
          firedAt: "2026-05-05T09:15:00.000Z",
          noticedAt: null,
          documents: [],
          forced: true,
        },
      ],
      onRemove: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ");

    expect(text).toContain("By hand");
    // The count describes the list under it, and both rows are in the list.
    expect(nodes.some((node) => node.tag === "span" && node.text === "2")).toBe(true);
  });

  test("technical detail is a tab of its own, so Delivery hides nothing in disclosures", () => {
    const delivery = expandToHostNodes(InstalledWatchDetail({watch: INSTALLED_WATCH, tab: "delivery", firings: [], onRemove: vi.fn()}));
    expect(delivery.some((node) => node.tag === "details")).toBe(false);
    expect(delivery.some((node) => node.props?.href?.includes("/debug/watch"))).toBe(false);
  });

  test("detail says why a held watch stopped rather than only that it is held", () => {
    // The runtime pauses a watch on its own — a node threw, or its ontology
    // moved — and the status alone leaves the operator with no idea which, or
    // whether resuming it would achieve anything.
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: { ...INSTALLED_WATCH, status: "paused", note: "held by an operator" },
      firings: [],
      onRemove: vi.fn(),
    }));
    const banner = nodes.find((node) => node.class.includes("privacy-banner warning"));
    expect(banner?.text).toContain("Paused: held by an operator");
  });

  test("a firing row names when the watch spoke, not when its subject was dated", () => {
    // A firing is stamped with the subject's time so a replay reaches the same
    // answers. Leading with that reads as a watch that fired months ago, so the
    // row leads with when the journal noticed and names the subject's date only
    // when the two genuinely differ.
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [
        {
          seq: 87,
          firedAt: "2026-03-01T12:00:00.000Z",
          noticedAt: "2026-05-06T08:30:00.000Z",
          payload: { docId: "doc-example" },
        },
        {
          seq: 91,
          firedAt: "2026-05-07T10:00:00.000Z",
          noticedAt: "2026-05-07T10:00:00.000Z",
          payload: { docId: "doc-other-example" },
        },
      ],
      onRemove: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).not.toContain("seq 87");
    expect(text).not.toContain("seq 91");
    // A row is dated once, by when the watch noticed the match; the subject's
    // own older time is not offered as a second date that reads as the firing's.
    expect(text).not.toContain(new Date("2026-03-01T12:00:00.000Z").toLocaleString());
    expect(nodes.some((node) => String(node.class).includes("watch-firing-about"))).toBe(false);
  });

  test("a firing links out to what the watch read to decide it", () => {
    // The ledger is read to answer "why did this fire?", and a title with no
    // link ends the trail one step short.
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [
        {
          seq: 91,
          firedAt: "2026-05-07T10:00:00.000Z",
          noticedAt: "2026-05-07T10:00:00.000Z",
          payload: {},
          documents: [
            {
              id: "doc-quote",
              title: "Your quote for the roof",
              sourceId: "gmail:jamie.lopez@example.com",
            },
            {
              id: "doc-attachment",
              title: "Schedule of works.pdf",
              sourceId: "gmail:jamie.lopez@example.com",
            },
          ],
        },
      ],
      onRemove: vi.fn(),
    }));

    const chips = nodes.filter((node) => node.tag === "a" && node.class.includes("doc-chip"));
    expect(chips.map((chip) => chip.props.href)).toEqual([
      "/portal/doc/doc-quote",
      "/portal/doc/doc-attachment",
    ]);
    expect(nodes.map((node) => node.text).join(" ")).toContain("Your quote for the roof");
  });

  test("a firing links out to the moment it happened on the watch's graph", () => {
    // The ledger says what the watch caught; it cannot say what it walked
    // through to decide so. A firing is addressed on the debug canvas by the
    // journal event it fired on, which is the one identifier both hold — and
    // the runtime journals its own timers with sequences counting down from
    // -1, so a deadline's firing has a negative one.
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [
        {
          seq: 91,
          firedAt: "2026-05-07T10:00:00.000Z",
          noticedAt: "2026-05-07T10:00:00.000Z",
          payload: {},
        },
        {
          seq: -4,
          firedAt: "2026-05-08T10:00:00.000Z",
          noticedAt: "2026-05-08T10:00:00.000Z",
          payload: {},
        },
      ],
      onRemove: vi.fn(),
    }));

    const links = nodes.filter(
      (node) => node.tag === "a" && node.class.includes("watch-match-open"),
    );
    // Newest first, by when each fired rather than by sequence: the runtime
    // journals its own timers counting down from -1, so a deadline's firing
    // sorts by its instant like everything else.
    expect(links.map((link) => link.props.href)).toEqual([
      "/portal/watches/watch-shipment-example/technical/-4",
      "/portal/watches/watch-shipment-example/technical/91",
    ]);
  });

  test("shows no evidence block for a firing with nothing behind it", () => {
    // A watch that comes true on a clock or a deadline read nothing, and that
    // is the watch working. An empty block there reads as something missing.
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [
        {
          seq: 91,
          firedAt: "2026-05-07T10:00:00.000Z",
          noticedAt: "2026-05-07T10:00:00.000Z",
          payload: {},
          documents: [],
        },
      ],
      onRemove: vi.fn(),
    }));

    expect(nodes.some((node) => node.class.includes("watch-firing-evidence"))).toBe(false);
    expect(nodes.map((node) => node.text).join(" ")).toContain("The watch condition was met");
  });

  test("reports a failed firing read rather than claiming the watch never fired", () => {
    const nodes = expandToHostNodes(InstalledWatchDetail({
      watch: INSTALLED_WATCH,
      firings: [],
      firingsError: "Firings are unavailable.",
      onRemove: vi.fn(),
    }));
    const text = nodes.map((node) => node.text).join(" ");
    expect(text).toContain("Firings are unavailable.");
    expect(text).not.toContain("This watch has not fired.");
  });

  test("resolves a watch id against the runtime before the subscription store", () => {
    // `/portal/watches/<id>` carries an opaque id and nothing that says which
    // store minted it. A watch the runtime owns has no subscription record at
    // all, so resolving the wrong way round renders "not found" for a watch
    // that plainly exists.
    vi.mocked(getWatchV2Watch).mockResolvedValueOnce({ watch: INSTALLED_WATCH });
    return expect(resolveWatchDetail(INSTALLED_WATCH.id)).resolves.toEqual({
      kind: "installed",
      watch: INSTALLED_WATCH,
    });
  });

  // Every address that used to open the second page now opens the watch that
  // page was about. The record knows which watch it authorised, so an old
  // bookmark, an approval notification and a firing row all land on the one
  // page for that watch rather than on a second description of it.
  test.each([
    ["the runtime has no such watch", () => Promise.reject(Object.assign(new Error("404"), { status: 404 }))],
    ["the routes are not mounted at all", () => Promise.reject(new Error("Not found"))],
    ["the answer is a shape this build cannot address", () => Promise.resolve({ watch: {} })],
  ])("sends a subscription id to the watch it authorised when %s", async (_label, answer) => {
    vi.mocked(getWatchV2Watch).mockImplementationOnce(answer);
    vi.mocked(getPrivacySubscription).mockResolvedValueOnce({
      subscription: { ...SUBSCRIPTION, watchId: INSTALLED_WATCH.id },
    });
    await expect(resolveWatchDetail("subscription-example")).resolves.toEqual({
      kind: "owned-by",
      watchId: INSTALLED_WATCH.id,
    });
  });

  // A record whose plan is not a watch has no page to send anyone to, and
  // guessing one would open a watch the reader never asked about.
  test("says so plainly when neither store claims the id", async () => {
    vi.mocked(getWatchV2Watch).mockRejectedValueOnce(
      Object.assign(new Error("404"), { status: 404 }),
    );
    vi.mocked(getPrivacySubscription).mockResolvedValueOnce({
      subscription: { ...SUBSCRIPTION, watchId: null },
    });
    await expect(resolveWatchDetail("subscription-example")).resolves.toEqual({ kind: "unknown" });
  });
});

/** The same watch, delivering somewhere. */
function withDelivery(delivery: unknown) {
  return {
    ...INSTALLED_WATCH,
    dsl: { watch: { ...INSTALLED_WATCH.dsl.watch, delivery } },
  };
}

describe("whether a watch is any good", () => {
  /** A row as the gateway sends it: the word and the asking come with it. */
  const withVerdict = (
    name: string,
    overrides: { because?: string; label?: string; actionable?: boolean } = {},
  ) => ({
    ...INSTALLED_WATCH_ENTRY,
    verdict: {
      name,
      because: overrides.because ?? "looked at 4,183 events",
      ...(overrides.label === undefined ? {} : { label: overrides.label }),
      ...(overrides.actionable === undefined ? {} : { actionable: overrides.actionable }),
    },
  });

  test("marks only the rows the gateway says there is something to do about", () => {
    // A badge on every row makes the badge mean nothing, and makes an unmarked
    // row read as unknown rather than as well.
    expect(watchVerdictMark(withVerdict("healthy", { label: "Working", actionable: false })))
      .toBeNull();
    expect(
      watchVerdictMark(withVerdict("never-matched", { label: "Never matched", actionable: true }))
        ?.label,
    ).toBe("Never matched");
  });

  test("marks a verdict this build has never heard of, because the gateway said to", () => {
    // The failure the field exists for, and it is silent: a page deciding from
    // a list of names it was written against renders no mark at all for a
    // verdict a newer gateway learned to raise.
    const mark = watchVerdictMark(
      withVerdict("arm-drifted", { label: "Arm has drifted", actionable: true }),
    );

    expect(mark?.label).toBe("Arm has drifted");
  });

  test("falls back to the bare name when the gateway sent no word for it", () => {
    // Still something an operator can act on; an empty mark is a row that says
    // a watch needs attention and will not say which.
    expect(watchVerdictMark(withVerdict("arm-drifted", { actionable: true }))?.label).toBe(
      "arm-drifted",
    );
  });

  test("marks nothing from a gateway that predates the field", () => {
    // Which is what its `healthy` and `resting` meant, and most of its rows.
    expect(watchVerdictMark(withVerdict("never-matched"))).toBeNull();
  });

  test("carries the numbers with the mark rather than recomposing them", () => {
    const mark = watchVerdictMark(
      withVerdict("never-matched", { because: "looked at 4,183 events", actionable: true }),
    );
    expect(mark?.because).toBe("looked at 4,183 events");
  });

  test("says nothing at all about a row from a build that sends no verdict", () => {
    // The list is polled by a phone and a page that update on their own
    // schedules; a row without the field must render as a row, not as a gap.
    expect(watchVerdictMark(INSTALLED_WATCH_ENTRY)).toBeNull();
    expect(watchVerdictSentence(INSTALLED_WATCH_ENTRY)).toBeNull();
  });

  test("spells the sentence the same way wherever it is read", () => {
    expect(
      watchVerdictSentence(
        withVerdict("silent-risk", { because: "has fired 12 times", label: "Reaching nobody" }),
      ),
    ).toBe("Reaching nobody — has fired 12 times");
  });
});

describe("drifted watches and re-stamp banners", () => {
  test("recognises drifted watches from stoppedCause and falls back to drift note prefixes", () => {
    expect(
      isDriftedWatch({ status: "paused", stoppedCause: "drifted", note: "anything" }),
    ).toBe(true);
    expect(
      isDriftedWatch({
        status: "paused",
        stoppedCause: "held",
        note: "the ontology it reads has changed: stale",
      }),
    ).toBe(false);
    expect(
      isDriftedWatch({
        status: "paused",
        note: "the ontology it reads has changed: re-stamp it to accept the surface it now reads",
      }),
    ).toBe(true);
    expect(
      isDriftedWatch({ status: "paused", note: "no longer validates: UNKNOWN_SOURCE" }),
    ).toBe(true);
    expect(
      isDriftedWatch({ status: "paused", note: "held by an operator" }),
    ).toBe(false);
    expect(
      isDriftedWatch({ status: "active", stoppedCause: "drifted" }),
    ).toBe(false);
  });

  test("distinguishes surface review watches from outright validation failures", () => {
    expect(
      isSurfaceReviewWatch({
        status: "paused",
        stoppedCause: "drifted",
        drift: { reason: "surface-moved" },
      }),
    ).toBe(true);
    expect(
      isSurfaceReviewWatch({
        status: "paused",
        stoppedCause: "drifted",
        drift: { reason: "validation-failed" },
      }),
    ).toBe(false);
    expect(
      watchDriftEntries({
        drift: {
          changedEntries: [
            { kind: "table", target: "sleep_daily", change: "changed", label: "Analytics table sleep_daily" },
          ],
        },
      }),
    ).toEqual([
      { kind: "table", target: "sleep_daily", change: "changed", label: "Analytics table sleep_daily" },
    ]);
    expect(watchDriftEntries({ drift: { changedEntries: null } })).toBeNull();
    expect(
      watchDiagnosticsList([{ code: "UNKNOWN_TABLE", message: "table missing" }, null]),
    ).toEqual([{ code: "UNKNOWN_TABLE", message: "table missing", path: "" }]);
  });

  test("renders detail validation diagnostics inline when drift check already fails", () => {
    const nodes = expandToHostNodes(
      InstalledWatchDetail({
        watch: {
          ...INSTALLED_WATCH_ENTRY,
          status: "paused",
          stoppedCause: "drifted",
          note: "no longer validates: UNKNOWN_SOURCE",
          drift: {
            reason: "validation-failed",
            validates: false,
            diagnostics: [{ code: "UNKNOWN_SOURCE", message: "source is no longer declared" }],
            changedEntries: null,
          },
        },
        firings: [],
        onRemove: () => {},
        onRestamp: () => {},
      }),
    );
    const allText = nodes.map((n) => n.text).join(" ");
    expect(allText).toContain("UNKNOWN_SOURCE");
    expect(allText).toContain("source is no longer declared");
    const button = nodes.find((n) => n.tag === "button" && n.text.includes("Re-stamp"));
    expect(button).toBeDefined();
  });

  test("renders bulk summary banner and refusal diagnostics in DriftedWatchesBanner", () => {
    const empty = expandToHostNodes(DriftedWatchesBanner({ driftedCount: 0 }));
    expect(empty).toHaveLength(0);

    const pending = expandToHostNodes(
      DriftedWatchesBanner({ driftedCount: 2, onRestampAll: () => {} }),
    );
    const pendingText = pending.map((n) => n.text).join(" ");
    expect(pendingText).toContain("2 watches are paused because the ontology they read changed.");
    expect(pending.find((n) => n.tag === "button" && n.text.includes("Re-stamp all"))).toBeDefined();

    const partial = expandToHostNodes(
      DriftedWatchesBanner({
        driftedCount: 1,
        outcome: {
          restamped: [{ id: "w1", name: "alpha-watch", resumed: true }],
          refused: [
            {
              id: "w2",
              name: "beta-watch",
              diagnostics: [{ code: "UNKNOWN_FIELD", message: "field removed" }],
            },
          ],
          skipped: [],
        },
      }),
    );
    const partialText = partial.map((n) => n.text).join(" ");
    expect(partialText).toContain("Re-stamped 1 watch (1 resumed); 1 refused and left paused.");
    expect(partialText).toContain("beta-watch");
    expect(partialText).toContain("UNKNOWN_FIELD");
  });
});
