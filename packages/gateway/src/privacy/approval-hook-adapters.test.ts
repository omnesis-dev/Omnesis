// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { directWriteGate, type WriteGate } from "../write-gate.js";
import {
  getWatchInstructions,
  hasWatchInstructions,
  saveWatchInstructions,
} from "../subscriptions/watch-instructions.js";
import {
  watchHookApprovalDestination,
  proposeWatchHook,
  getWatchHook,
} from "../mcp/events/watch-hook.js";
import { SubscriptionService } from "../subscriptions/service.js";
import { PrivacyPolicyStore } from "./policy-store.js";
import { PrivacyAdminService } from "./admin-service.js";
import {
  beginAnswerTask,
  completeAnswerTask,
  digestCandidate,
  listPrivacyAuditEvents,
  getPrivacyAuditEvent,
} from "./store.js";
import { createApprovalHookAdapters, firingEstimateReview } from "./approval-hook-adapters.js";
import { createWatchTaskApprovalHookAdapter } from "./approval-hook-watch-task.js";
import type { SubscriptionApprovalDetail } from "@omnesis/types";
import type { PrivacyReviewRecord } from "@omnesis/types/privacy";
import type { ApprovalHookAdapter } from "./approval-hook.js";

const review: PrivacyReviewRecord = {
  recipeVersion: "test",
  provider: "test",
  model: "test",
  confidence: 1,
  policyRevision: "test",
  findings: [],
  rationale: "Owner review required.",
};

const CITATIONS = [
  {
    documentId: "invented-calendar:1",
    sourceType: "invented-calendar",
    title: "Fictional outing",
    timestamp: "2027-03-12T10:00:00.000Z",
    sourceUrl: "https://calendar.example.com/e/1",
  },
  {
    documentId: "invented-chat:2",
    sourceType: "invented-chat",
    appUrl: "invented-chat://thread/2",
  },
];

/** The whole review of the held answer: question, reason, answer, then everything released with it. */
const REVIEW_TEXT = `External agent asked: What is the invented schedule?

Purpose: Plan a fictional outing.

Why Omnesis asks you: your privacy policy asks for your approval first.

Approve shares the answer below and the 2 sources listed after it with this agent, once. Deny shares nothing.

Answer:
Tuesday afternoon.

Sources also shared (2):
- Fictional outing (invented-calendar, 2027-03-12T10:00:00.000Z)
  https://calendar.example.com/e/1
- Untitled (invented-chat)
  invented-chat://thread/2`;

describe("approval hook domain adapters", () => {
  let db: Database.Database;
  let dir: string;
  let now: number;
  let enabled: boolean;
  let writer: WriteGate;
  let privacy: PrivacyAdminService;
  let subscriptions: SubscriptionService;
  let adapters: ApprovalHookAdapter[];
  let deviceId: string;
  let estimate: SubscriptionApprovalDetail["firingEstimate"] | null;

  beforeEach(() => {
    estimate = null;
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    runSchemaSetup(db);
    dir = mkdtempSync(join(tmpdir(), "omnesis-hook-adapters-"));
    now = 1_000;
    enabled = true;
    writer = directWriteGate(db);
    const policyStore = new PrivacyPolicyStore(dir);
    privacy = new PrivacyAdminService({ db, policyStore, writeGate: writer, now: () => now });
    subscriptions = new SubscriptionService({
      db,
      policyStore,
      writeGate: writer,
      now: () => now,
      watchInstructions: (watchId) => {
        const current = getWatchInstructions(db, watchId)?.current;
        return current && hasWatchInstructions(current) ? current : null;
      },
      watchDestination: (watchId) => watchHookApprovalDestination(db, watchId, now),
      watchFiringEstimate: () => estimate,
    });
    deviceId = createDevice(db, {
      name: "Fictional request service",
      kind: "agent",
      capabilities: {},
    }).id;
    adapters = createApprovalHookAdapters({
      privacyAdminService: privacy,
      subscriptionService: subscriptions,
      isWatchesEnabled: () => enabled,
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function holdAnswer() {
    const task = beginAnswerTask(db, {
      ownerId: `device:${deviceId}`,
      clientRequestId: "request",
      question: "What is the invented schedule?",
      workflowPurpose: "Plan a fictional outing.",
      ids: { workflowId: "workflow", conversationId: "conversation", taskId: "task" },
      now,
      workflowExpiresAt: 50_000,
    });
    completeAnswerTask(db, {
      taskId: task.taskId,
      ownerId: `device:${deviceId}`,
      review,
      now,
      outcome: {
        kind: "approval",
        approvalId: "approval",
        candidateAnswer: "Tuesday afternoon.",
        candidateCitations: CITATIONS,
        candidateDigest: digestCandidate("Tuesday afternoon.", CITATIONS),
        releaseStatus: "released",
        reductions: [],
        expiresAt: 5_000,
      },
    });
    return adapters[0]!;
  }

  async function holdWatch(connection = false) {
    if (connection) {
      db.prepare(
        "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('principal-fixture', 'Fictional connected app', 'interactive', ?, ?)",
      ).run(now, now);
      db.prepare(
        "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES ('grant-fixture', 'principal-fixture', 'Fictional connected app', ?, ?)",
      ).run(now, now);
      db.prepare(
        "INSERT INTO access_grant_capabilities (grant_id, capability, source_mode, source_ids, release_mode, watches) VALUES ('grant-fixture', 'answer', 'all', '[]', 'unreviewed', 'ask')",
      ).run();
    }
    const created = await subscriptions.create(
      connection
        ? { kind: "connection", grantId: "grant-fixture" }
        : { kind: "device", deviceId, tokenId: null },
      {
        condition: { kind: "natural-language", description: "When a fictional itinerary arrives" },
        reaction: { kind: "agent-workflow", instruction: "Prepare a checklist." },
        idempotencyKey: "watch-request",
      },
      {
        plan: {
          version: 5,
          predicate: {
            kind: "watch-v2",
            watchId: "wat_fictional",
            watchName: "fictional-itinerary",
            evidence: "documents",
            authoredBy: "integration",
          },
        },
        interpretation: { summary: "An itinerary arrived", pushDetail: "existence" },
        compilerVersion: "test",
        privacyCategories: ["documents"],
      },
    );
    return { adapter: adapters[1]!, id: created.approval!.id };
  }

  it("presents the held answer and resolves through the shared app path with hook attribution", async () => {
    const adapter = holdAnswer();
    const pending = (await adapter.list())[0]!;
    expect(pending.disclosure).toMatchObject({
      candidateAnswer: "Tuesday afternoon.",
      question: "What is the invented schedule?",
      workflowPurpose: "Plan a fictional outing.",
    });
    expect(pending.review).toEqual({
      title: "Share this answer with External agent?",
      text: REVIEW_TEXT,
    });
    await adapter.resolve(pending.id, "approve", pending, "hook");
    await privacy.resolveApproval(pending.id, "deny", {
      requestId: "app",
      tokenId: null,
      deviceId: null,
    });
    expect((await adapter.get(pending.id))?.status).toBe("approved");
    expect(db.prepare("SELECT COUNT(*) AS n FROM answer_releases").get()).toEqual({ n: 1 });
    const event = listPrivacyAuditEvents(db, "conversation", 50)!.events.find(
      (event) => event.kind === "approval_resolved",
    )!;
    expect(getPrivacyAuditEvent(db, "conversation", event.id)?.payload).toMatchObject({
      request: { authority: "hook", deviceId: null, tokenId: null },
    });
  });

  it("lets the app win a concurrent answer decision and prevents disclosure replacement", async () => {
    const adapter = holdAnswer();
    const pending = (await adapter.list())[0]!;
    await Promise.all([
      privacy.resolveApproval(pending.id, "deny", {
        requestId: "app",
        tokenId: null,
        deviceId: null,
      }),
      adapter.resolve(pending.id, "approve", pending, "hook"),
    ]);
    expect((await adapter.get(pending.id))?.status).toBe("denied");
    expect(db.prepare("SELECT COUNT(*) AS n FROM answer_releases").get()).toEqual({ n: 0 });
  });

  it("rejects a substituted candidate atomically and expires a queued answer decision", async () => {
    const adapter = holdAnswer();
    const pending = (await adapter.list())[0]!;
    db.prepare("UPDATE answer_tasks SET candidate_digest = ? WHERE id = 'task'").run(
      digestCandidate("Changed."),
    );
    await expect(adapter.resolve(pending.id, "approve", pending, "hook")).rejects.toThrow(
      "disclosure changed",
    );
    expect((await adapter.get(pending.id))?.status).toBe("pending");
    now = 6_000;
    await adapter.resolve(pending.id, "approve", pending, "hook");
    expect((await adapter.get(pending.id))?.status).toBe("expired");
  });

  it.each(["categories", "review", "cumulative"])(
    "fences changed watch %s at writer admission",
    async (changed) => {
      const { adapter, id } = await holdWatch();
      const pending = (await adapter.list())[0]!;
      expect(pending.disclosure).toMatchObject({
        reaction: { kind: "agent-workflow" },
        categories: ["documents"],
      });
      const original = writer.resolveSubscriptionApproval.bind(writer);
      writer.resolveSubscriptionApproval = async (input) => {
        if (changed === "categories") {
          db.prepare(
            "UPDATE subscription_approvals SET disclosure_categories_json = ? WHERE id = ?",
          ).run(
            '[{"category":"schedule","detailLevel":"existence","subject":"user","count":1}]',
            id,
          );
        } else if (changed === "review") {
          db.prepare("UPDATE subscription_approvals SET privacy_review_json = ? WHERE id = ?").run(
            JSON.stringify(review),
            id,
          );
        } else {
          const approval = subscriptions.getDecidableApproval(id);
          db.prepare(
            "UPDATE subscription_workflow_disclosure SET revision = revision + 1, updated_at = ? WHERE workflow_id = ?",
          ).run(now, approval.workflowId);
        }
        return original(input);
      };
      await expect(adapter.resolve(id, "approve", pending, "hook")).rejects.toThrow(
        "policy changed",
      );
      expect((await adapter.get(id))?.status).toBe("pending");
      expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
    },
  );

  it("approves exactly one watch grant when a callback is retried", async () => {
    const { adapter, id } = await holdWatch();
    const pending = (await adapter.list())[0]!;
    await adapter.resolve(id, "approve", pending, "hook");
    expect((await adapter.get(id))?.status).toBe("approved");
    expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 1 });
    await expect(adapter.resolve(id, "approve", pending, "hook")).rejects.toThrow(
      "already resolved",
    );
    expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 1 });
  });

  it("includes connection-owned watch requests and leaves task confirmation to its own approval", async () => {
    const { adapter, id } = await holdWatch(true);
    saveWatchInstructions(db, {
      grantId: "grant-fixture",
      watchId: "wat_fictional",
      version: { instructions: "Prepare a fictional itinerary checklist.", prefer: "fresh_run" },
      now,
    });
    proposeWatchHook(db, {
      grantId: "grant-fixture",
      watchId: "wat_fictional",
      url: "https://api.anthropic.com/v1/claude_code/routines/trig_fixture/fire",
      token: "fictional-task-credential",
      purpose: null,
      now,
    });
    const pending = (await adapter.list())[0]!;
    expect(pending.disclosure).toMatchObject({
      integrationDevice: null,
      connection: { grantId: "grant-fixture", name: "Fictional connected app" },
      instructions: {
        instructions: "Prepare a fictional itinerary checklist.",
        prefer: "fresh_run",
      },
      deliverTo: { kind: "claude_task", awaitingOwner: true },
    });
    expect(JSON.stringify(pending)).not.toContain("fictional-task-credential");
    expect(pending.review?.title).toBe("Allow proposed watch");
    expect(pending.review?.text).toContain("existence-only");
    // Every field by name, as text rather than JSON.
    expect(pending.review?.text).toContain("Description: When a fictional itinerary arrives");
    expect(pending.review?.text).toContain("Push detail: existence");
    expect(pending.review?.text).not.toMatch(/[{}]|\[object/);
    await adapter.resolve(id, "approve", pending, "hook");
    expect((await adapter.get(id))?.status).toBe("approved");
    expect(subscriptions.getApproval(id).resolvedBy).toBe("hook");
    expect(getWatchHook(db, "wat_fictional", now)?.awaitingOwner).toBe(true);
    expect(
      db.prepare("SELECT access_grant_id, integration_device_id FROM subscription_grants").get(),
    ).toEqual({ access_grant_id: "grant-fixture", integration_device_id: null });
  });

  it.each(["instructions", "destination"])(
    "fences a connection watch's changed %s in the writer",
    async (changed) => {
      const { adapter, id } = await holdWatch(true);
      const pending = (await adapter.list())[0]!;
      const original = writer.resolveSubscriptionApproval.bind(writer);
      writer.resolveSubscriptionApproval = async (input) => {
        if (changed === "instructions") {
          saveWatchInstructions(db, {
            grantId: "grant-fixture",
            watchId: "wat_fictional",
            version: { instructions: "Different fictional instructions.", prefer: "fresh_run" },
            now,
          });
        } else {
          proposeWatchHook(db, {
            grantId: "grant-fixture",
            watchId: "wat_fictional",
            url: "https://api.anthropic.com/v1/claude_code/routines/trig_fixture/fire",
            token: "fictional-task-credential",
            purpose: null,
            now,
          });
        }
        return original(input);
      };
      await expect(adapter.resolve(id, "approve", pending, "hook")).rejects.toThrow(
        "policy changed",
      );
      expect((await adapter.get(id))?.status).toBe("pending");
      expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
    },
  );

  it("rejects a grant lifetime wider than the limits presented for approval", async () => {
    const { adapter, id } = await holdWatch(true);
    const pending = (await adapter.list())[0]!;
    const original = writer.resolveSubscriptionApproval.bind(writer);
    writer.resolveSubscriptionApproval = async (input) =>
      original({ ...input, grantExpiresAt: input.resolvedAt + 2 * 365 * 24 * 60 * 60 * 1000 });
    await expect(adapter.resolve(id, "approve", pending, "hook")).rejects.toThrow("policy changed");
    expect((await adapter.get(id))?.status).toBe("pending");
    expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
  });

  it.each(["revoked", "watches-off", "host-agent-denied"])(
    "refuses a hook approval once connection authority is %s",
    async (changed) => {
      const { adapter, id } = await holdWatch(true);
      const pending = (await adapter.list())[0]!;
      const original = writer.resolveSubscriptionApproval.bind(writer);
      writer.resolveSubscriptionApproval = async (input) => {
        if (changed === "revoked")
          db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-fixture'").run(now);
        else if (changed === "watches-off")
          db.prepare(
            "UPDATE access_grant_capabilities SET watches = 'off' WHERE grant_id = 'grant-fixture'",
          ).run();
        else
          db.prepare(
            "UPDATE subscriptions SET host_issuer = 'https://host.example.org', host_person = 'fictional-person', host_agent = 'instance:fictional-agent' WHERE id = (SELECT subscription_id FROM subscription_approvals WHERE id = ?)",
          ).run(id);
        return original(input);
      };
      await expect(adapter.resolve(id, "approve", pending, "hook")).rejects.toThrow(
        "can no longer change",
      );
      expect((await adapter.get(id))?.status).toBe("pending");
      expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
    },
  );

  it("shares watch decisions with the app and attributes the hook rather than a human device", async () => {
    const { adapter, id } = await holdWatch();
    const pending = (await adapter.list())[0]!;
    await adapter.resolve(id, "deny", pending, "hook");
    await expect(
      subscriptions.resolveApproval({ deviceId: null, tokenId: null }, id, "approve"),
    ).rejects.toThrow("already resolved");
    expect((await adapter.get(id))?.status).toBe("denied");
    const event = db
      .prepare(
        "SELECT payload_json FROM subscription_audit_events WHERE event_type = 'approval_resolved'",
      )
      .get() as { payload_json: string };
    expect(JSON.parse(event.payload_json)).toMatchObject({ resolvedBy: "hook" });
  });

  it("lets an app decision win a watch race and respects the Lab opt-out", async () => {
    const { adapter, id } = await holdWatch();
    const pending = (await adapter.list())[0]!;
    const results = await Promise.allSettled([
      subscriptions.resolveApproval({ deviceId: null, tokenId: null }, id, "deny"),
      adapter.resolve(id, "approve", pending, "hook"),
    ]);
    expect(results[0]!.status).toBe("fulfilled");
    expect((await adapter.get(id))?.status).toBe("denied");
    enabled = false;
    expect(await adapter.list()).toEqual([]);
    expect(await adapter.get(id)).toBeNull();
    await expect(adapter.resolve(id, "approve", pending, "hook")).rejects.toThrow("disabled");
  });

  it("delivers a watch request that needs the owner, with the app's warning, and lets the hook approve it", async () => {
    estimate = {
      watchId: "wat_fictional",
      perDay: 0,
      basis: "firings",
      samples: [{ seq: 4, docId: "doc-one", sourceId: "example:depot", title: "Dispatch" }],
      unavailableRevisions: 2,
      autoApprovedPerDay: 10,
      requiresOwnerApproval: true,
    };
    const { adapter, id } = await holdWatch(true);
    const pending = (await adapter.list())[0]!;
    expect(pending.id).toBe(id);
    expect(pending.disclosure).toMatchObject({
      firingEstimate: { perDay: 0, unavailableRevisions: 2, requiresOwnerApproval: true },
    });
    expect(pending.disclosure).not.toHaveProperty("firingEstimate.samples");
    expect(JSON.stringify(pending)).not.toContain("example:depot");
    expect(pending.review?.text).toContain(
      "Expected activity: Rarely: it would not have fired in recent history. Some older documents could not be read, so this is a rough guess. Needs your approval: how often it would fire is unknown, because 2 older document revisions could not be read",
    );
    expect((await adapter.get(id))?.id).toBe(id);
    await adapter.resolve(id, "approve", pending, "hook");
    expect(subscriptions.getApproval(id)).toMatchObject({ status: "approved", resolvedBy: "hook" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 1 });
  });

  it("explains each reason a firing estimate needs the owner", () => {
    const base = { watchId: "w", samples: [], autoApprovedPerDay: 10 } as const;
    expect(
      firingEstimateReview({ ...base, perDay: 24, basis: "firings", requiresOwnerApproval: true }),
    ).toBe(
      "Expected activity: About 24 a day, judging by recent history. Needs your approval: it would fire more often than the automatic approval limit of 10 a day.",
    );
    expect(
      firingEstimateReview({
        ...base,
        perDay: null,
        basis: "firings",
        requiresOwnerApproval: true,
      }),
    ).toBe(
      "Expected activity: There is not enough history yet to say how often it would fire. Needs your approval: how often it would fire is unknown.",
    );
    expect(
      firingEstimateReview({
        ...base,
        perDay: 2,
        basis: "nominations",
        unavailableRevisions: 1,
        ceilingPerDay: 12.5,
        requiresOwnerApproval: true,
      }),
    ).toBe(
      "Expected activity: Up to about 2 a day, judging by recent history. It fires only on a real match, so likely fewer. Some older documents could not be read, so this is a rough guess. Needs your approval: 1 older document revision could not be read; had it matched, it could fire about 12.5 a day, more than the automatic approval limit of 10 a day.",
    );
    // Without its limit, an estimate with unreadable revisions is held for them.
    const { autoApprovedPerDay: _limit, ...unlimited } = base;
    expect(
      firingEstimateReview({
        ...unlimited,
        perDay: 0,
        basis: "firings",
        unavailableRevisions: 3,
        ceilingPerDay: 4,
        requiresOwnerApproval: true,
      }),
    ).toBe(
      "Expected activity: Rarely: it would not have fired in recent history. Some older documents could not be read, so this is a rough guess. Needs your approval: 3 older document revisions could not be read; had they all matched, it could fire about 4 a day, more than the automatic approval limit.",
    );
    expect(
      firingEstimateReview({
        ...unlimited,
        perDay: 0,
        basis: "firings",
        unavailableRevisions: 1,
        requiresOwnerApproval: true,
      }),
    ).toBe(
      "Expected activity: Rarely: it would not have fired in recent history. Some older documents could not be read, so this is a rough guess. Needs your approval: how often it would fire is unknown, because 1 older document revision could not be read and this watch's shape does not bound what it would add.",
    );
    expect(
      firingEstimateReview({
        ...unlimited,
        perDay: 24,
        basis: "firings",
        requiresOwnerApproval: true,
      }),
    ).toBe(
      "Expected activity: About 24 a day, judging by recent history. Needs your approval: it would fire more often than the automatic approval limit.",
    );
    expect(
      firingEstimateReview({
        ...base,
        perDay: 0.5,
        basis: "firings",
        unavailableRevisions: 2,
        ceilingPerDay: 0.6,
        requiresOwnerApproval: false,
      }),
    ).toBe(
      "Expected activity: About 0.5 a day, judging by recent history. Some older documents could not be read, so this is a rough guess.",
    );
  });

  describe("agent-supplied Claude task", () => {
    async function proposeTask() {
      await holdWatch(true);
      proposeWatchHook(db, {
        grantId: "grant-fixture",
        watchId: "wat_fictional",
        url: "https://api.anthropic.com/v1/claude_code/routines/trig_fixture/fire",
        token: "fictional-task-credential",
        purpose: null,
        now,
      });
      return createWatchTaskApprovalHookAdapter({
        db,
        writeGate: writer,
        isWatchesEnabled: () => enabled,
        now: () => now,
      });
    }

    it("is its own approval: approve confirms it for the connection the agent named", async () => {
      const adapter = await proposeTask();
      const pending = (await adapter.list())[0]!;
      expect(pending.kind).toBe("watch-task");
      expect(pending.review?.title).toBe("Confirm Claude task");
      expect(pending.review?.text).toContain("trig_fixture");
      expect(pending.review?.text).toContain("Fictional connected app may ask about them");
      expect(JSON.stringify(pending)).not.toContain("fictional-task-credential");
      expect((await adapter.get(pending.id))?.id).toBe(pending.id);
      await adapter.resolve(pending.id, "approve", pending, "hook");
      expect(getWatchHook(db, "wat_fictional", now)).toMatchObject({
        awaitingOwner: false,
        askGrantId: "grant-fixture",
      });
      expect(await adapter.list()).toEqual([]);
      expect(await adapter.get(pending.id)).toBeNull();
      await expect(adapter.resolve(pending.id, "approve", pending, "hook")).rejects.toThrow(
        "no longer waiting",
      );
    });

    it("deny removes the waiting task and leaves the watch", async () => {
      const adapter = await proposeTask();
      const pending = (await adapter.list())[0]!;
      await adapter.resolve(pending.id, "deny", pending, "hook");
      expect(getWatchHook(db, "wat_fictional", now)).toBeNull();
    });

    it("refuses a task that was replaced or confirmed in the app, and respects the Lab opt-out", async () => {
      const adapter = await proposeTask();
      const pending = (await adapter.list())[0]!;
      await writer.confirmWatchHook({
        watchId: "wat_fictional",
        askGrantId: "grant-fixture",
        actorTokenId: null,
        now,
      });
      await expect(adapter.resolve(pending.id, "deny", pending, "hook")).rejects.toThrow(
        "no longer waiting",
      );
      expect(getWatchHook(db, "wat_fictional", now)?.awaitingOwner).toBe(false);
      enabled = false;
      expect(await adapter.list()).toEqual([]);
      await expect(adapter.resolve(pending.id, "approve", pending, "hook")).rejects.toThrow(
        "disabled",
      );
    });
  });
});
