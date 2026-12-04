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
import { createApprovalHookAdapters } from "./approval-hook-adapters.js";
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

  beforeEach(() => {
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
        candidateCitations: [],
        candidateDigest: digestCandidate("Tuesday afternoon."),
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
    expect(pending.review?.title).toBe("Share proposed answer");
    expect(pending.review?.text).toContain("Tuesday afternoon.");
    expect(pending.review?.text).toContain(JSON.stringify(pending.disclosure, null, 2));
    await adapter.resolve(pending.id, "approve", pending);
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
      adapter.resolve(pending.id, "approve", pending),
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
    await expect(adapter.resolve(pending.id, "approve", pending)).rejects.toThrow(
      "disclosure changed",
    );
    expect((await adapter.get(pending.id))?.status).toBe("pending");
    now = 6_000;
    await adapter.resolve(pending.id, "approve", pending);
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
      await expect(adapter.resolve(id, "approve", pending)).rejects.toThrow("policy changed");
      expect((await adapter.get(id))?.status).toBe("pending");
      expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
    },
  );

  it("approves exactly one watch grant when a callback is retried", async () => {
    const { adapter, id } = await holdWatch();
    const pending = (await adapter.list())[0]!;
    await adapter.resolve(id, "approve", pending);
    expect((await adapter.get(id))?.status).toBe("approved");
    expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 1 });
    await expect(adapter.resolve(id, "approve", pending)).rejects.toThrow("already resolved");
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
    expect(pending.review?.text).toContain(JSON.stringify(pending.disclosure, null, 2));
    await adapter.resolve(id, "approve", pending);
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
      await expect(adapter.resolve(id, "approve", pending)).rejects.toThrow("policy changed");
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
    await expect(adapter.resolve(id, "approve", pending)).rejects.toThrow("policy changed");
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
      await expect(adapter.resolve(id, "approve", pending)).rejects.toThrow("can no longer change");
      expect((await adapter.get(id))?.status).toBe("pending");
      expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
    },
  );

  it("shares watch decisions with the app and attributes the hook rather than a human device", async () => {
    const { adapter, id } = await holdWatch();
    const pending = (await adapter.list())[0]!;
    await adapter.resolve(id, "deny", pending);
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
      adapter.resolve(id, "approve", pending),
    ]);
    expect(results[0]!.status).toBe("fulfilled");
    expect((await adapter.get(id))?.status).toBe("denied");
    enabled = false;
    expect(await adapter.list()).toEqual([]);
    expect(await adapter.get(id)).toBeNull();
    await expect(adapter.resolve(id, "approve", pending)).rejects.toThrow("disabled");
  });
});
