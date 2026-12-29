// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import {
  FiringFollowUpService,
  notifyWatchHookSuspended,
  notifyWatchInstructionsChange,
  notifyWatchWithoutRoute,
} from "./firing-follow-up.js";
import type { FiringFollowUp } from "./store-firing-delivery.js";
import type { Db } from "../data/types.js";

const NOW = 1_800_000_000_000;
const PLAN = { kind: "watch-v2", predicate: { watchId: "watch-1" } };

vi.mock("../privacy/presentation.js", () => ({
  privacyExternalAgentIdentities: (_db: unknown, owners: string[]) =>
    new Map(owners.map((owner) => [owner, { displayName: "Fictional Agent 2" }])),
}));
vi.mock("./store-queries.js", () => ({
  subscriptionOwnerIdForGrant: (grantId: string) => `grant:${grantId}`,
  getSubscriptionCompiledPlan: (_db: unknown, id: string) => (id === "sub-1" ? PLAN : null),
}));
vi.mock("./watch-v2-plan.js", () => ({
  isWatchV2Plan: (plan: unknown) => plan === PLAN,
  watchV2FiringSeq: (key: string, watchId: string) => {
    const [watch, seq] = key.split(":");
    return watch === watchId && seq ? Number(seq) : null;
  },
}));

function followUp(input: Partial<FiringFollowUp> = {}): FiringFollowUp {
  return {
    firingId: "sf_1",
    subscriptionId: "sub-1",
    revision: 1,
    indexEventKey: "watch-1:7:node:hash",
    reason: "unhandled",
    firedAt: NOW,
    ...input,
  };
}

function service(followUps: FiringFollowUp[], enabled = true) {
  const publish = vi.fn().mockResolvedValue(undefined);
  const claim = vi.fn().mockResolvedValue(followUps);
  const told = vi.fn().mockResolvedValue(undefined);
  const svc = new FiringFollowUpService({
    db: {} as Db,
    writer: { claimFiringFollowUps: claim, recordFiringOwnerTold: told },
    publisher: { publish } as never,
    isEnabled: () => enabled,
    now: () => NOW,
  });
  return { svc, publish, claim, told };
}

describe("following up watch firings", () => {
  it("sends one content-free notification per firing that opens it", async () => {
    const { svc, publish, told } = service([followUp()]);
    expect(await svc.runOnce()).toEqual({ claimed: 1, notified: 1 });
    expect(told).toHaveBeenCalledWith({ firingId: "sf_1", reason: "unhandled", now: NOW });
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "watch",
        title: "No agent handled a watch firing",
        data: { watchId: "watch-1", firingKey: "watch-1:7", firingId: "watch-1:7:node:hash" },
      }),
      undefined,
      { idempotencyKey: "watch-follow-up:sf_1" },
    );
  });

  it("says why for each reason", async () => {
    const { svc, publish } = service([
      followUp({ firingId: "a", reason: "no_route" }),
      followUp({ firingId: "b", reason: "gave_up" }),
      followUp({ firingId: "c", reason: "session_closed" }),
    ]);
    await svc.runOnce();
    expect(publish.mock.calls.map((call) => call[0].title)).toEqual([
      "A watch fired with nowhere to go",
      "A watch firing was not delivered",
      "A watch fired while its app was away",
    ]);
  });

  it("names the connection that stopped polling", async () => {
    const { svc, publish, told } = service([
      followUp({ reason: "polling_stopped", grantId: "grant-a" }),
    ]);
    await svc.runOnce();
    expect(publish.mock.calls[0]?.[0].title).toBe("Fictional Agent 2 stopped checking its watches");
    expect(told).toHaveBeenCalledWith({ firingId: "sf_1", reason: "polling_stopped", now: NOW });
  });

  it("passes a test's shorter push-stream wait to the claim", async () => {
    const claim = vi.fn().mockResolvedValue([]);
    const svc = new FiringFollowUpService({
      db: {} as Db,
      writer: { claimFiringFollowUps: claim, recordFiringOwnerTold: vi.fn() },
      publisher: { publish: vi.fn() } as never,
      isEnabled: () => true,
      streamClosedMs: 2_000,
      now: () => NOW,
    });
    await svc.runOnce();
    expect(claim).toHaveBeenCalledWith({ now: NOW, limit: 20, streamClosedMs: 2_000 });
  });

  it("skips a firing whose watch it cannot name, and does nothing while Watches is off", async () => {
    const { svc, publish, told } = service([followUp({ subscriptionId: "gone" })]);
    expect(await svc.runOnce()).toEqual({ claimed: 1, notified: 0 });
    expect(publish).not.toHaveBeenCalled();
    expect(told).not.toHaveBeenCalled();

    const off = service([followUp()], false);
    expect(await off.svc.runOnce()).toEqual({ claimed: 0, notified: 0 });
    expect(off.claim).not.toHaveBeenCalled();
  });

  it("keeps going when one notification fails, and records only the one that went out", async () => {
    const { svc, publish, told } = service([
      followUp({ firingId: "a" }),
      followUp({ firingId: "b" }),
    ]);
    publish.mockRejectedValueOnce(new Error("queue full"));
    expect(await svc.runOnce()).toEqual({ claimed: 2, notified: 1 });
    expect(told.mock.calls.map((call) => call[0].firingId)).toEqual(["b"]);
  });
});

describe("a watch created with nowhere to go", () => {
  it("tells the owner once, opening the watch itself", async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    await notifyWatchWithoutRoute({ publish } as never, "watch-1");
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "watch", data: { watchId: "watch-1" } }),
      undefined,
      { idempotencyKey: "watch-route:watch-1" },
    );
  });
});

describe("a watch's hook suspended after a day of failures", () => {
  it("tells the owner once per suspension, naming only the watch", async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    await notifyWatchHookSuspended({ publish } as never, {
      watchId: "watch-1",
      hookId: "whook_1",
      at: 1_800_000_000_000,
    });
    const [message, targets, options] = publish.mock.calls[0]!;
    expect(message).toMatchObject({ kind: "watch", data: { watchId: "watch-1" } });
    expect(targets).toBeUndefined();
    expect(options).toEqual({ idempotencyKey: "watch-hook-suspended:whook_1:1800000000000" });
  });
});

describe("an agent asking to change a watch's instructions", () => {
  it("tells the owner once per change, naming only the watch", async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    await notifyWatchInstructionsChange({ publish } as never, {
      watchId: "watch-1",
      changeId: "wic_1",
    });
    const [message, targets, options] = publish.mock.calls[0]!;
    expect(message).toMatchObject({
      kind: "watch",
      data: { watchId: "watch-1" },
      collapseId: "watch-instructions:watch-1",
    });
    expect(JSON.stringify(message)).not.toContain("wic_1");
    expect(targets).toBeUndefined();
    expect(options).toEqual({ idempotencyKey: "watch-instructions:wic_1" });
  });
});
