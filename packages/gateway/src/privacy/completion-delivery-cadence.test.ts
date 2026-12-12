// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createLogger } from "@omnesis/core";
import { SCOPE_ADMIN } from "@omnesis/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDevice, getDevice } from "../data/repositories/DeviceRepository.js";
import { createToken } from "../data/repositories/TokenRepository.js";
import { PeriodicScheduler } from "../scheduler/periodic-scheduler.js";
import { createServer } from "../server.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { directWriteGate } from "../write-gate.js";
import { PrivacyAdminService } from "./admin-service.js";
import { createApprovalHookAdapters } from "./approval-hook-adapters.js";
import {
  AnswerCompletionDeliveryService,
  type AnswerCompletionTransport,
} from "./completion-delivery.js";
import { PrivacyPolicyStore } from "./policy-store.js";
import { beginAnswerTask, completeAnswerTask, digestCandidate } from "./store.js";
import type { TaskContext } from "../scheduler/types.js";

const TASK_NAME = "privacy.completionDeliveryDrain";

describe("approval completion scheduling", () => {
  let cleanup: (() => Promise<void>) | undefined;

  afterEach(async () => {
    try {
      await cleanup?.();
    } finally {
      cleanup = undefined;
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  function fixture(withDecisionWake: boolean, failWake = false) {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    vi.stubEnv("OMNESIS_SYNTHETIC", "0");
    const directory = mkdtempSync(join(tmpdir(), "omnesis-completion-cadence-"));
    const db = createFreshTestDatabase(join(directory, "gateway.db"));
    const resources: { app?: ReturnType<typeof createServer> } = {};
    let stopPeriodic = () => {};
    let releasePrepare: (() => void) | undefined;
    let heldPrepare: Promise<void> | undefined;
    const inFlight = new Set<Promise<unknown>>();
    cleanup = async () => {
      stopPeriodic();
      releasePrepare?.();
      await Promise.allSettled([...inFlight]);
      vi.useRealTimers();
      try {
        await resources.app?.close();
      } finally {
        db.close();
        rmSync(directory, { recursive: true, force: true });
      }
    };
    const writer = directWriteGate(db);
    const operator = createDevice(db, { name: "Cadence operator", kind: "cli" });
    const { token } = createToken(db, operator.id, [SCOPE_ADMIN]);
    const agent = createDevice(db, {
      name: "Cadence receiver",
      kind: "agent",
      capabilities: {
        agentIntegration: {
          harness: "openclaw",
          deliveryProtocolMin: 3,
          deliveryProtocolMax: 4,
          maxConcurrentRuns: 1,
        },
      },
    });
    const calls: string[] = [];
    const enqueuePriorities: Array<string | undefined> = [];
    const transport = {
      isConnected: () => true,
      sendCommand: vi.fn(
        async (...[_device, type]: Parameters<AnswerCompletionTransport["sendCommand"]>) => {
          calls.push(type);
          if (type === "answer-completion.prepare" && heldPrepare) {
            const gate = heldPrepare;
            heldPrepare = undefined;
            await gate;
          }
          return type === "answer-completion.prepare"
            ? { status: "prepared", preparedAt: Date.now(), duplicate: false }
            : {
                status: "accepted",
                acceptedAt: Date.now(),
                localRunId: "cadence-run",
                duplicate: false,
              };
        },
      ) as AnswerCompletionTransport["sendCommand"],
    };
    const delivery = new AnswerCompletionDeliveryService({
      writeGate: writer,
      transport,
      getDevice: (id) => getDevice(db, id),
      assertTaskScopeCurrent: () => {},
      log: createLogger("gateway:test:completion-cadence"),
    });
    let activeDrains = 0;
    let maxActiveDrains = 0;
    const periodic = new PeriodicScheduler((task, args, options) => {
      const result = (async () => {
        enqueuePriorities.push(options?.priority);
        activeDrains += 1;
        maxActiveDrains = Math.max(maxActiveDrains, activeDrains);
        try {
          const outcome = await task.run(args, {} as TaskContext);
          if (outcome.kind !== "done")
            throw new Error("Unexpected continuation in cadence fixture");
          return outcome.value;
        } finally {
          activeDrains -= 1;
        }
      })();
      inFlight.add(result);
      void result.finally(() => inFlight.delete(result)).catch(() => undefined);
      return result;
    });
    stopPeriodic = () => periodic.stopAll();
    const decisionWake = vi.fn(() => {
      if (failWake) throw new Error("fictional wake failure");
      periodic.kick(TASK_NAME);
    });
    const privacyAdminService = new PrivacyAdminService({
      db,
      writeGate: writer,
      policyStore: new PrivacyPolicyStore(directory, { db, writeGate: writer }),
      now: () => Date.now(),
      ...(withDecisionWake ? { onApprovalDecided: decisionWake } : {}),
    });
    const options = {
      writeGate: writer,
      agentRouteDeps: { privacyAdminService },
    };
    // Both owner HTTP decisions and hook decisions use this same service.
    const server = createServer(db, undefined, options);
    resources.app = server;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_000);
    const task = beginAnswerTask(db, {
      ownerId: `device:${agent.id}`,
      clientRequestId: "cadence-request",
      question: "A fictional question.",
      completionRoute: { integrationDeviceId: agent.id, nativeConversationId: "cadence-session" },
      ids: {
        workflowId: "cadence-workflow",
        conversationId: "cadence-conversation",
        taskId: "cadence-task",
      },
      now: Date.now(),
      workflowExpiresAt: Date.now() + 86_400_000,
    });
    const answer = "A fictional result.";
    completeAnswerTask(db, {
      taskId: task.taskId,
      ownerId: `device:${agent.id}`,
      now: Date.now(),
      review: {
        recipeVersion: "privacy-reviewer-v1",
        provider: "test",
        model: "none",
        confidence: 1,
        policyRevision: "cadence-policy",
        findings: [],
        rationale: "A fictional result requires approval.",
      },
      outcome: {
        kind: "approval",
        approvalId: "cadence-approval",
        candidateAnswer: answer,
        candidateCitations: [],
        candidateDigest: digestCandidate(answer, []),
        releaseStatus: "released",
        reductions: [],
        expiresAt: Date.now() + 86_400_000,
      },
    });
    // These are the production cadence values. A held task is deliberately
    // ineligible for delivery, so the first tick goes idle.
    periodic.schedule(
      {
        name: TASK_NAME,
        runner: "main",
        priority: "background",
        periodMs: 3_000,
        idlePeriodMs: 30_000,
        startDelayMs: 8_000,
        latencyBudgetMs: 60_000,
        initialArgs: undefined,
        isIdle: (count) => count === 0,
        run: async () => ({ kind: "done", value: await delivery.drainOnce() }),
      },
      true,
    );

    return {
      calls,
      decisionWake,
      enqueuePriorities,
      maxActiveDrains: () => maxActiveDrains,
      blockPrepare: () => {
        heldPrepare = new Promise<void>((resolve) => {
          releasePrepare = resolve;
        });
      },
      releasePrepare: () => releasePrepare?.(),
      row: () => db.prepare("SELECT status, attempts FROM answer_completion_deliveries").get(),
      decideThroughHook: async (action: "approve" | "deny" = "approve") => {
        const adapter = createApprovalHookAdapters({ privacyAdminService })[0]!;
        const pending = await adapter.get("cadence-approval");
        if (!pending) throw new Error("Fictional approval is missing");
        return adapter.resolve(pending.id, action, pending);
      },
      decide: (action: "approve" | "deny" = "approve", id = "cadence-approval") =>
        server.request(`/admin/privacy/approvals/${id}/${action}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
    };
  }

  it("leaves a newly approved answer pending until the idle tick when no decision wake is installed", async () => {
    const f = fixture(false);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(f.row()).toEqual({ status: "pending", attempts: 0 });
    expect(f.calls).toEqual([]);
    expect((await f.decide()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.calls).toEqual([]);
    expect(f.row()).toEqual({ status: "pending", attempts: 0 });
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls).toEqual(["answer-completion.prepare", "answer-completion.commit"]);
    expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
  });

  it.each(["approve", "deny"] as const)(
    "wakes the completion drain after %s commits without waiting for its idle timer",
    async (action) => {
      const f = fixture(true);
      await vi.advanceTimersByTimeAsync(8_000);
      expect(f.row()).toEqual({ status: "pending", attempts: 0 });
      expect(f.calls).toEqual([]);
      expect(f.decisionWake).not.toHaveBeenCalled();
      const response = await f.decide(action);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: action === "approve" ? "released" : "denied",
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.calls).toEqual(["answer-completion.prepare", "answer-completion.commit"]);
      expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
      expect(f.decisionWake).toHaveBeenCalledOnce();
      expect(f.enqueuePriorities).toEqual(["background", "background"]);
    },
  );

  it.each(["approve", "deny"] as const)(
    "wakes delivery after the approval hook commits %s through the shared service",
    async (action) => {
      const f = fixture(true);
      await vi.advanceTimersByTimeAsync(8_000);
      expect(f.calls).toEqual([]);
      await expect(f.decideThroughHook(action)).resolves.toMatchObject({
        status: action === "approve" ? "released" : "denied",
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.calls).toEqual(["answer-completion.prepare", "answer-completion.commit"]);
      expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
      expect(f.decisionWake).toHaveBeenCalledOnce();
    },
  );

  it("preserves the hook acknowledgement when its post-commit wake fails", async () => {
    const f = fixture(true, true);
    await vi.advanceTimersByTimeAsync(8_000);
    await expect(f.decideThroughHook()).resolves.toMatchObject({ status: "released" });
    expect(f.decisionWake).toHaveBeenCalledOnce();
    expect(f.row()).toEqual({ status: "pending", attempts: 0 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
  });

  it("does not wake delivery when the approval does not exist", async () => {
    const f = fixture(true);
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await f.decide("approve", "missing-approval")).status).toBe(404);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.decisionWake).not.toHaveBeenCalled();
    expect(f.calls).toEqual([]);
    expect(f.row()).toEqual({ status: "pending", attempts: 0 });
  });

  it("coalesces repeated terminal decisions without starting a second completion", async () => {
    const f = fixture(true);
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await f.decide()).status).toBe(200);
    expect((await f.decide()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.calls).toEqual(["answer-completion.prepare", "answer-completion.commit"]);
    expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
    expect(f.decisionWake).toHaveBeenCalledTimes(2);
    expect(f.enqueuePriorities).toEqual(["background", "background"]);
  });

  it("does not overlap an in-flight drain when another terminal decision wakes it", async () => {
    const f = fixture(true);
    await vi.advanceTimersByTimeAsync(8_000);
    f.blockPrepare();
    expect((await f.decide()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.calls).toEqual(["answer-completion.prepare"]);
    expect((await f.decide()).status).toBe(200);
    expect((await f.decide()).status).toBe(200);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls).toEqual(["answer-completion.prepare"]);
    expect(f.maxActiveDrains()).toBe(1);
    f.releasePrepare();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.calls).toEqual(["answer-completion.prepare", "answer-completion.commit"]);
    expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
    expect(f.maxActiveDrains()).toBe(1);
  });

  it("keeps the committed decision successful when the wake fails and uses the normal periodic recovery", async () => {
    const f = fixture(true, true);
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await f.decide()).status).toBe(200);
    expect(f.decisionWake).toHaveBeenCalledOnce();
    expect(f.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.calls).toEqual(["answer-completion.prepare", "answer-completion.commit"]);
    expect(f.row()).toEqual({ status: "delivered", attempts: 1 });
  });
});
