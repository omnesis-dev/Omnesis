// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCOPE_ADMIN, type DeviceId } from "@omnesis/types";
import { runSchemaSetup } from "../data/schema.js";
import { createDevice, listDevices } from "../data/repositories/DeviceRepository.js";
import { createToken } from "../data/repositories/TokenRepository.js";
import { setLabFlag } from "../lab/store.js";
import { directWriteGate } from "../write-gate.js";
import { SubscriptionService } from "../subscriptions/service.js";
import {
  claimNotification,
  enqueueNotification,
  leaseNotificationWakes,
  pendingNotificationCount,
} from "./queue.js";
import { WatchApprovalNotifier } from "./watch-approval-notifier.js";
import type { NotificationPublisher } from "./broadcast.js";

const NOW = 1_800_000_000_000;
let db: Database.Database;
let phone: DeviceId;
let approvalId: string;
let published: ReturnType<typeof vi.fn<NotificationPublisher["publish"]>>;
let notifier: WatchApprovalNotifier;
let subscriptions: SubscriptionService;

async function requestWatch(key: string) {
  const watch = await subscriptions.create(
    { kind: "connection", grantId: "grant-fictional" },
    {
      condition: { kind: "natural-language", description: "A planning memo arrives." },
      reaction: { kind: "agent-workflow", instruction: "Review the memo." },
      idempotencyKey: key,
    },
    {
      plan: {
        version: 5,
        predicate: {
          kind: "watch-v2",
          watchId: key,
          watchName: "planning",
          evidence: "documents",
          authoredBy: "integration",
        },
      },
      interpretation: { summary: "A memo arrived", pushDetail: "existence" },
      compilerVersion: "test",
      privacyCategories: ["documents"],
    },
  );
  return watch.approval!.id;
}

beforeEach(async () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = new Database(":memory:");
  runSchemaSetup(db);
  setLabFlag(db, "watches", true);
  phone = createDevice(db, {
    name: "Fictional owner phone",
    kind: "ios",
    capabilities: { watchApprovalNotifications: true },
  }).id;
  createToken(db, phone, [SCOPE_ADMIN]);
  db.prepare(
    "INSERT INTO access_principals (id,name,kind,created_at,updated_at) VALUES ('principal-fictional','Fictional assistant','interactive',?,?)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id,principal_id,name,created_at,updated_at) VALUES ('grant-fictional','principal-fictional','Fictional connection',?,?)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO access_grant_capabilities (grant_id,capability,source_mode,source_ids,release_mode,watches) VALUES ('grant-fictional','answer','all','[]','unreviewed','ask')",
  ).run();
  subscriptions = new SubscriptionService({
    db,
    writeGate: directWriteGate(db),
    now: () => NOW,
    policyStore: {
      get: async () => ({
        policy: "# Fictional policy",
        generation: 1,
        digest: "fictional",
        revision: "fictional-policy",
        updatedAt: NOW,
        schema: null,
      }),
    },
  });
  approvalId = await requestWatch("watch-fictional");
  published = vi.fn<NotificationPublisher["publish"]>(async (message, targets, options) => {
    enqueueNotification(db, {
      message,
      deviceIds: targets ?? [],
      createdAt: NOW,
      expiresAt: options?.expiresAt ?? NOW + 60_000,
      idempotencyKey: options?.idempotencyKey,
    });
    return [];
  });
  notifier = new WatchApprovalNotifier({
    db,
    publisher: { publish: published },
    devices: () => listDevices(db),
    administrators: () => [phone],
    now: () => NOW,
  });
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

function claim(support = true) {
  return claimNotification(db, {
    deviceId: phone,
    now: NOW + 1,
    supportsWatchApprovalNotifications: support,
  });
}

describe("owner watch approval notifications", () => {
  it("queues a second request that settles during publication without waiting for a sweep", async () => {
    const publish = published.getMockImplementation()!;
    const gate = Promise.withResolvers<void>();
    published.mockImplementationOnce(async (...args) => {
      await gate.promise;
      return publish(...args);
    });
    const first = notifier.drain();
    const nextId = await requestWatch("another-watch");
    const second = notifier.drain();
    gate.resolve();
    await Promise.all([first, second]);
    expect(published.mock.calls.map(([message]) => message.collapseId)).toEqual([
      `watch-approval:${approvalId}`,
      `watch-approval:${nextId}`,
    ]);
  });

  it("uses one durable publication across repeated drains and restart, routed only to current capable administrators", async () => {
    createDevice(db, { name: "Fictional older phone", kind: "ios" });
    await notifier.drain();
    await notifier.drain();
    await new WatchApprovalNotifier({
      db,
      publisher: { publish: published },
      devices: () => listDevices(db),
      administrators: () => [phone],
      now: () => NOW,
    }).drain();
    expect(published).toHaveBeenCalledTimes(1);
    expect(published).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "privacy-approval",
        data: { approvalId, approvalKind: "watch" },
      }),
      [phone],
      expect.objectContaining({ idempotencyKey: `watch-approval:${approvalId}` }),
    );
    expect(claim()).toMatchObject({
      kind: "privacy-approval",
      targetId: approvalId,
      route: { kind: "privacy-approval", approvalId, approvalKind: "watch" },
    });
  });

  for (const change of [
    "approved",
    "denied",
    "expired",
    "new-revision",
    "revoked-grant",
    "revoked-principal",
    "lab-off",
    "experimental-off",
    "watch-access-off",
    "admin-removed",
  ] as const) {
    it(`withholds queued wake and claim after ${change}`, async () => {
      await notifier.drain();
      if (change === "approved" || change === "denied")
        db.prepare("UPDATE subscription_approvals SET status=?").run(change);
      if (change === "expired")
        db.prepare("UPDATE subscription_approvals SET expires_at=?").run(NOW);
      if (change === "new-revision")
        db.exec("UPDATE subscriptions SET current_revision=current_revision+1");
      if (change === "revoked-grant") db.prepare("UPDATE access_grants SET revoked_at=?").run(NOW);
      if (change === "revoked-principal")
        db.prepare("UPDATE access_principals SET revoked_at=?").run(NOW);
      if (change === "lab-off") setLabFlag(db, "watches", false);
      if (change === "experimental-off") vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
      if (change === "watch-access-off")
        db.exec("UPDATE access_grant_capabilities SET watches='off'");
      if (change === "admin-removed") db.prepare("DELETE FROM tokens WHERE device_id=?").run(phone);
      expect(leaseNotificationWakes(db, { now: NOW + 1, limit: 10, maxAttempts: 3 })).toEqual([]);
      expect(claim()).toBeNull();
      expect(pendingNotificationCount(db, phone, NOW + 1)).toBe(0);
    });
  }

  it("does not send transient approval prompts after the policy already resolved the watch", async () => {
    db.exec(
      "UPDATE subscription_approvals SET status='approved'; UPDATE subscriptions SET status='active'",
    );
    await notifier.drain();
    expect(published).not.toHaveBeenCalled();
  });

  for (const change of ["missing-claim-header", "withdrawn-capability"] as const) {
    it(`protects older clients from a watch ID being routed to Answer after ${change}`, async () => {
      await notifier.drain();
      if (change === "withdrawn-capability") {
        db.prepare("UPDATE devices SET capabilities='{}' WHERE id=?").run(phone);
        expect(leaseNotificationWakes(db, { now: NOW + 1, limit: 10, maxAttempts: 3 })).toEqual([]);
      }
      expect(claim(change !== "missing-claim-header")).toBeNull();
      expect(db.prepare("SELECT state FROM notification_deliveries").get()).toEqual({
        state: "superseded",
      });
    });
  }
});

it("recovers an interrupted pending request through the existing policy sweep before publishing", async () => {
  db.exec("UPDATE subscription_approvals SET owner_notification_ready_at=NULL");
  await notifier.drain();
  expect(published).not.toHaveBeenCalled();
  await subscriptions.reevaluatePendingWatchPolicies();
  await notifier.drain();
  expect(published).toHaveBeenCalledTimes(1);
});

it("never publishes a transient owner prompt while a slow privacy review will auto-allow", async () => {
  db.exec(
    "UPDATE subscription_approvals SET status='denied'; UPDATE access_grant_capabilities SET watches='policy'",
  );
  let release!: () => void;
  let reviewing = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const service = new SubscriptionService({
    db,
    writeGate: directWriteGate(db),
    now: () => NOW,
    policyStore: {
      get: async () => ({
        policy: "# Fictional policy",
        generation: 1,
        digest: "fictional",
        revision: "fictional-policy",
        updatedAt: NOW,
        schema: null,
      }),
    },
    reviewWatchExistence: async () => {
      reviewing = true;
      await gate;
      return {
        decision: "allow",
        review: {
          review: {
            recipeVersion: "test",
            provider: "test",
            model: "scripted",
            confidence: 1,
            policyRevision: "fictional-policy",
            findings: [],
            rationale: "The fictional policy allows this request.",
          },
        },
      } as never;
    },
  });
  const creating = service.create(
    { kind: "connection", grantId: "grant-fictional" },
    {
      condition: { kind: "natural-language", description: "A planning memo arrives." },
      reaction: { kind: "agent-workflow", instruction: "Review the memo." },
      idempotencyKey: "slow-policy-request",
    },
    {
      plan: {
        version: 5,
        predicate: {
          kind: "watch-v2",
          watchId: "watch-slow-policy",
          watchName: "planning",
          evidence: "documents",
          authoredBy: "integration",
        },
      },
      interpretation: { summary: "A memo arrived", pushDetail: "existence" },
      compilerVersion: "test",
      privacyCategories: ["documents"],
    },
  );
  try {
    await vi.waitFor(() => expect(reviewing).toBe(true));
    await notifier.drain();
    expect(published).not.toHaveBeenCalled();
    release();
    expect((await creating).status).toBe("active");
    await notifier.drain();
    expect(published).not.toHaveBeenCalled();
  } finally {
    release();
    await creating;
  }
});
