// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Autonomous cognition is inert when experimental mode is off; durable privacy
 * cleanup stays active. With experimental mode on, its runtime is prepared
 * once and every task reads model assignment
 * live, allowing hot assignment/removal without duplicate registrations.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ProviderId, SCOPE_READ, SourceId } from "@omnesis/types";
import { experimentalEnabled } from "@omnesis/core";
import { InferenceRegistry } from "../inference/registry.js";
import { setLabFlag } from "../lab/store.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { createServer } from "../server.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { createToken } from "../data/repositories/TokenRepository.js";
import { directWriteGate } from "../write-gate.js";
import { EventBus, type DocumentUpsertedEvent } from "../events.js";
import * as priorBodies from "../data/document-prior-content.js";
import { DocumentService } from "../http/services/DocumentService.js";
import { EventService } from "../http/services/EventService.js";
import {
  insertTemporalAnnotation,
  listTemporalAnnotationsAwaitingRefile,
} from "../enrichment/temporal-annotations/storage.js";
import {
  briefsFeatureStatus as computeBriefsStatus,
  bootBriefs as prepareBriefs,
  BACKGROUND_AGENT_ROLE,
  maintenanceContextBudget,
} from "./feature-gate.js";
import { resolveBrainSettings, type ResolvedBrainSettings } from "./config.js";
import { readKnowledgeSourceRevision } from "./knowledge/source-revision.js";
import { CognitionRunActivity } from "./run-activity.js";
import { createDocAnnotation } from "./storage/annotations.js";
import { createObservation } from "./storage/observations.js";
import { listMorningBriefItems } from "./storage/morning-brief-items.js";
import { enqueueCognitionRun, getCognitionRun } from "./storage/run-queue.js";
import {
  getCognitionEngineState,
  setCognitionEngineState,
  COGNITION_SWEEP_CONFIG_MIGRATED_KEY,
} from "./storage/engine-state.js";
import { SweepService } from "./sweeps/service.js";
import type { AgentEvent, Manifest, ResolvedAssignment } from "@omnesis/core";
import type { ChatBackend, TurnInput } from "@omnesis/agent";
import type { ChatRoleReadinessDeps } from "../models/chat-role-readiness.js";
import type { WriteGate } from "../write-gate.js";
import type { PeriodicTask, TaskContext, TaskOutcome } from "../scheduler/types.js";
import type { BackgroundJob } from "../background-jobs/types.js";
import type Database from "better-sqlite3";

const ENV_KEYS = ["OMNESIS_EXPERIMENTAL", "OMNESIS_SYNTHETIC"] as const;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

const briefsFeatureStatus = (
  registry: Parameters<typeof computeBriefsStatus>[0],
  deps: Parameters<typeof computeBriefsStatus>[1],
) => computeBriefsStatus(registry, deps, experimentalEnabled);
const bootBriefs = (deps: Parameters<typeof prepareBriefs>[0]) =>
  prepareBriefs({ ...deps, isEnabled: deps.isEnabled ?? experimentalEnabled });

const assignedResolver = {
  resolve: (): ResolvedAssignment => ({
    role: BACKGROUND_AGENT_ROLE,
    kind: "anthropic",
    catalogId: "anthropic/claude-sonnet-4-6",
    apiModelId: "claude-sonnet-4-6",
    // A cloud backend only runs when config permits leaving the machine.
    allowRemoteInference: true,
    available: true,
  }),
};

const unassignedResolver = {
  resolve: (): ResolvedAssignment => ({ role: BACKGROUND_AGENT_ROLE, kind: "disabled" }),
};

function successfulBackend(): ChatBackend {
  return {
    name: "scripted",
    model: "scripted-model",
    async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
      yield {
        type: "agent.message.start",
        payload: {
          sessionId: input.sessionId,
          messageId: input.messageId,
          role: "assistant",
        },
      };
      yield {
        type: "agent.text.delta",
        payload: {
          sessionId: input.sessionId,
          messageId: input.messageId,
          delta: "No action required.",
        },
      };
      yield {
        type: "agent.message.end",
        payload: {
          sessionId: input.sessionId,
          messageId: input.messageId,
          stopReason: "end_turn",
        },
      };
    },
  };
}

/** All runtime probes satisfied — the "nothing else is wrong" baseline. */
/** Fixture paths are treated as resolvable; production probes the filesystem. */
const READY_DEPS: ChatRoleReadinessDeps = {
  hasReplayFixture: (fixture) => (fixture ?? "").length > 0,
};

/** Resolve a fixed assignment through the gate, as the composition root does. */
function statusFor(resolved: ResolvedAssignment, deps: ChatRoleReadinessDeps = READY_DEPS) {
  return briefsFeatureStatus({ resolve: () => resolved }, deps);
}

describe("the gate's model-runnable verdict", () => {
  it("counts a chat backend that can actually run as assigned", () => {
    const cases: ResolvedAssignment[] = [
      assignedResolver.resolve(),
      {
        role: BACKGROUND_AGENT_ROLE,
        kind: "http",
        backendKey: "vllm",
        url: "http://localhost:1",
        model: "some-chat-model",
        allowRemoteInference: false,
        available: true,
      },
      {
        role: BACKGROUND_AGENT_ROLE,
        kind: "codex",
        model: "gpt-5.5",
        allowRemoteInference: true,
        available: true,
      },
      { role: BACKGROUND_AGENT_ROLE, kind: "replay", fixture: "fixture.jsonl" },
    ];
    for (const resolved of cases) {
      expect(statusFor(resolved).modelAssigned, resolved.kind).toBe(true);
    }
  });

  it("counts disabled / unresolved / local as not assigned", () => {
    const cases: ResolvedAssignment[] = [
      { role: BACKGROUND_AGENT_ROLE, kind: "disabled" },
      { role: BACKGROUND_AGENT_ROLE, kind: "unresolved", reason: "unknown backend" },
      // Local GGUF chat backends aren't supported for agent roles.
      {
        role: BACKGROUND_AGENT_ROLE,
        kind: "local",
        catalogId: "some-model",
        modelPath: "/nonexistent",
        available: true,
      },
    ];
    for (const resolved of cases) {
      expect(statusFor(resolved).modelAssigned, resolved.kind).toBe(false);
    }
  });

  it("counts a well-formed assignment whose backend cannot run as NOT assigned", () => {
    // The failure this gate exists to prevent: the assignment looks complete
    // on every surface, `resolveRoleBackend` returns null, and the queue parks
    // on every claim with nothing explaining why.
    const unrunnable: ResolvedAssignment[] = [
      // Anthropic assigned, key the registry could not resolve.
      { ...assignedResolver.resolve(), available: false } as ResolvedAssignment,
      // HTTP endpoint unreachable or no model resolved.
      {
        role: BACKGROUND_AGENT_ROLE,
        kind: "http",
        backendKey: "vllm",
        url: "http://localhost:1",
        model: "some-chat-model",
        allowRemoteInference: true,
        available: false,
        reason: 'Backend "vllm" is unreachable',
      },
      // Codex assigned but egress is off — the runtime is never constructed.
      {
        role: BACKGROUND_AGENT_ROLE,
        kind: "codex",
        model: "gpt-5.5",
        allowRemoteInference: false,
        available: true,
      },
      // Replay assigned with no fixture to replay.
      { role: BACKGROUND_AGENT_ROLE, kind: "replay" },
    ];
    for (const resolved of unrunnable) {
      expect(statusFor(resolved).modelAssigned, resolved.kind).toBe(false);
    }
  });

  it("explains why on the status verdict rather than only reporting off", () => {
    const status = statusFor({
      ...assignedResolver.resolve(),
      available: false,
      reason: "Anthropic API key not configured.",
    } as ResolvedAssignment);
    expect(status.modelAssigned).toBe(false);
    expect(status.reason).toMatch(/Anthropic API key/i);
    // A runnable model carries no reason to show.
    expect(briefsFeatureStatus(assignedResolver, READY_DEPS).reason).toBeUndefined();
  });
});

describe("briefsFeatureStatus — the criterion-1 gating matrix", () => {
  it("prong 1: experimental unset + model assigned → inactive", () => {
    const s = briefsFeatureStatus(assignedResolver, READY_DEPS);
    expect(s).toEqual({ visible: false, enabled: false, modelAssigned: true, active: false });
  });

  it("prong 2: experimental on + no model → inactive (the expected live post-merge state)", () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const s = briefsFeatureStatus(unassignedResolver, READY_DEPS);
    expect(s).toEqual({
      visible: true,
      enabled: true,
      modelAssigned: false,
      active: false,
      reason: "No model is assigned to this capability.",
    });
  });

  it("both prongs satisfied → active", () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const s = briefsFeatureStatus(assignedResolver, READY_DEPS);
    expect(s).toEqual({ visible: true, enabled: true, modelAssigned: true, active: true });
  });

  it("synthetic mode alone does not opt into the Brain", () => {
    process.env.OMNESIS_SYNTHETIC = "1";
    expect(briefsFeatureStatus(assignedResolver, READY_DEPS)).toEqual({
      visible: false,
      enabled: false,
      modelAssigned: true,
      active: false,
    });
    expect(briefsFeatureStatus(unassignedResolver, READY_DEPS).visible).toBe(false);
  });

  // `enabled` is what separates "this install asked for Briefs and its model is
  // broken" from "this install only previews Briefs". Without it a client
  // cannot tell the two apart — both report visible, unassigned and inactive —
  // and every demo gateway carries a warning for a repair nobody asked for.
  it("distinguishes a switched-on install with no model from a preview-only one", () => {
    process.env.OMNESIS_SYNTHETIC = "1";
    expect(briefsFeatureStatus(unassignedResolver, READY_DEPS).enabled).toBe(false);

    process.env.OMNESIS_EXPERIMENTAL = "1";
    expect(briefsFeatureStatus(unassignedResolver, READY_DEPS).enabled).toBe(true);
  });
});

describe("background-agent role resolution (real registry)", () => {
  let modelsDir: string;
  let configDir: string;

  beforeEach(() => {
    modelsDir = mkdtempSync(join(tmpdir(), "omnesis-briefs-gate-models-"));
    configDir = mkdtempSync(join(tmpdir(), "omnesis-briefs-gate-config-"));
  });

  afterEach(() => {
    rmSync(modelsDir, { recursive: true, force: true });
    rmSync(configDir, { recursive: true, force: true });
  });

  function makeRegistry(): InferenceRegistry {
    const manifest: Manifest = { version: 1, models: [] };
    return new InferenceRegistry({
      modelsDir,
      configDir,
      manifest: () => manifest,
      hasAnthropicApiKey: () => true,
    });
  }

  it("has NO default assignment — an empty config resolves to disabled", () => {
    const registry = makeRegistry();
    registry.loadConfig({});
    expect(registry.resolve(BACKGROUND_AGENT_ROLE).kind).toBe("disabled");
    process.env.OMNESIS_EXPERIMENTAL = "1";
    expect(briefsFeatureStatus(registry, READY_DEPS).active).toBe(false);
  });

  it("resolves inference.assignments['background-agent'] generically", () => {
    const registry = makeRegistry();
    registry.loadConfig({
      inference: {
        allowRemoteInference: true,
        assignments: { "background-agent": "anthropic/claude-sonnet-4-6" },
      },
    });
    const resolved = registry.resolve(BACKGROUND_AGENT_ROLE);
    expect(resolved.kind).toBe("anthropic");
    process.env.OMNESIS_EXPERIMENTAL = "1";
    expect(briefsFeatureStatus(registry, READY_DEPS)).toEqual({
      visible: true,
      enabled: true,
      modelAssigned: true,
      active: true,
    });
  });

  it("a cloud assignment with egress disabled stays inactive, and says so", () => {
    // Assigning the model is not the same as permitting the call. Reporting
    // ready here would light up every Brain surface over a queue that parks.
    const registry = makeRegistry();
    registry.loadConfig({
      inference: { assignments: { "background-agent": "anthropic/claude-sonnet-4-6" } },
    });
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const status = briefsFeatureStatus(registry, READY_DEPS);
    expect(status.modelAssigned).toBe(false);
    expect(status.active).toBe(false);
    expect(status.reason).toMatch(/allowRemoteInference/);
  });

  it("a dangling assignment resolves unresolved and stays inactive", () => {
    const registry = makeRegistry();
    registry.loadConfig({
      inference: { assignments: { "background-agent": "nosuchbackend/some-model" } },
    });
    expect(registry.resolve(BACKGROUND_AGENT_ROLE).kind).toBe("unresolved");
    process.env.OMNESIS_EXPERIMENTAL = "1";
    expect(briefsFeatureStatus(registry, READY_DEPS).active).toBe(false);
  });
});

describe("bootBriefs — the runtime prepares behind experimental mode", () => {
  function makeDeps(resolver: { resolve: () => ResolvedAssignment }) {
    const setSourceMeta = vi.fn().mockResolvedValue(undefined);
    const writeGate = { setSourceMeta } as unknown as WriteGate;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
    return { registry: resolver, readiness: READY_DEPS, writeGate, log, setSourceMeta };
  }

  it("does not seed when experimental is unset (model assigned)", async () => {
    const deps = makeDeps(assignedResolver);
    const status = await bootBriefs(deps);
    expect(status.active).toBe(false);
    expect(deps.setSourceMeta).not.toHaveBeenCalled();
  });

  it("prepares storage when no model is assigned (experimental on)", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const deps = makeDeps(unassignedResolver);
    const status = await bootBriefs(deps);
    expect(status.active).toBe(false);
    expect(deps.setSourceMeta).toHaveBeenCalledTimes(1);
  });

  it("seeds the open-loops source identity when active", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const deps = makeDeps(assignedResolver);
    const status = await bootBriefs(deps);
    expect(status.active).toBe(true);
    expect(deps.setSourceMeta).toHaveBeenCalledTimes(1);
    expect(deps.setSourceMeta).toHaveBeenCalledWith("open-loops", expect.any(Object));
  });
});

describe("bootBriefs — the run-queue drainer follows the live model gate", () => {
  let db: Database.Database;
  let dbPath: string;
  let transcriptsDir: string;
  const transcriptStores: { close(): Promise<void> }[] = [];

  beforeEach(() => {
    dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(dbPath);
    setLabFlag(db, "tasks", true);
    transcriptsDir = mkdtempSync(join(tmpdir(), "omnesis-briefs-boot-"));
    // Each test boots a separate gateway in the same worker. Release the
    // actual subscriptions after the test, including when tests shuffle.
    const registrations = vi.spyOn(priorBodies, "registerPriorContentInterest");
    return () => {
      for (const call of registrations.mock.results) if (call.type === "return") call.value();
      registrations.mockRestore();
    };
  });

  afterEach(async () => {
    await Promise.all(transcriptStores.splice(0).map((store) => store.close()));
    db.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
    rmSync(transcriptsDir, { recursive: true, force: true });
  });

  function makeBootDeps(
    resolver: { resolve: () => ResolvedAssignment },
    getSettings: () => ResolvedBrainSettings = () => resolveBrainSettings(undefined),
  ) {
    const schedule = vi.fn();
    const registerAll = vi.fn();
    const setSourceMeta = vi.fn().mockResolvedValue(undefined);
    // Enough of the write gate for the boot path plus a manually ticked
    // rhythm task (the enqueuers write runs + engine-state markers).
    const writeGate = {
      setSourceMeta,
      enqueueCognitionRun: async (input: Parameters<typeof enqueueCognitionRun>[1], now: number) =>
        enqueueCognitionRun(db, input, now),
      setCognitionEngineState: async (key: string, value: string) =>
        setCognitionEngineState(db, key, value),
    } as unknown as WriteGate;
    const child = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as Record<
      string,
      unknown
    >;
    child.child = () => child;
    const log = { ...child, child: () => child } as never;
    const runQueue = {
      db,
      scheduler: {
        schedule,
        // Job observation reads (the `state` derivation in observe()).
        snapshot: () => ({ perTask: [] }),
        taskStats: () => null,
        getLastTickInfo: () => undefined,
      } as never,
      backgroundJobs: { registerAll },
      getSettings,
      resolveBackend: () => null,
      transcriptsDir,
      onTranscriptStore: (store: { close(): Promise<void> }) => {
        transcriptStores.push(store);
      },
    };
    return {
      deps: { registry: resolver, readiness: READY_DEPS, writeGate, log, runQueue },
      schedule,
      registerAll,
    };
  }

  it("seeds the wiki's source identity only with experimental mode on", async () => {
    const off = makeBootDeps(assignedResolver);
    await bootBriefs(off.deps);
    const seeded = (deps: typeof off.deps) =>
      (deps.writeGate.setSourceMeta as ReturnType<typeof vi.fn>).mock.calls.map(([id]) => id);
    // Off: no display row an operator would read as a source they have. The
    // cleanup of wiki pages an earlier experimental run left still runs.
    expect(seeded(off.deps)).not.toContain("brain-knowledge");
    expect(off.schedule).toHaveBeenCalled();

    process.env.OMNESIS_EXPERIMENTAL = "1";
    const on = makeBootDeps(assignedResolver);
    await bootBriefs(on.deps);
    expect(seeded(on.deps)).toContain("brain-knowledge");
  });

  it("converts brain.sweeps config overrides to files exactly once", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-sweep-migrate-"));
    try {
      const sweeps = new SweepService({
        configDir,
        getScheduleContext: () => ({
          dailyRunHour: 5,
          digestEnabled: false,
          digestHour: 7,
          digestGraceMinutes: 45,
        }),
      });
      const { deps } = makeBootDeps(assignedResolver);
      const booted = {
        ...deps,
        runQueue: { ...deps.runQueue!, sweeps },
        getLegacySweepOverrides: () => ({
          "reading-list": { cadenceHours: 24, steeringPrompt: "Unread saved articles." },
        }),
      };
      await bootBriefs(booted);
      const file = join(configDir, "sweeps", "reading-list.md");
      expect(existsSync(file)).toBe(true);
      expect(getCognitionEngineState(db, COGNITION_SWEEP_CONFIG_MIGRATED_KEY)).toBe("1");

      // The whole point of the marker: deleting a converted file is the
      // operator reverting a sweep, and the next boot must not undo it.
      rmSync(file, { force: true });
      await bootBriefs(booted);
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("marks the conversion done even with nothing to convert", async () => {
    // Otherwise every boot re-runs the scan for a key almost nobody set.
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const configDir = mkdtempSync(join(tmpdir(), "omnesis-sweep-migrate-none-"));
    try {
      const { deps } = makeBootDeps(assignedResolver);
      await bootBriefs({
        ...deps,
        runQueue: {
          ...deps.runQueue!,
          sweeps: new SweepService({
            configDir,
            getScheduleContext: () => ({
              dailyRunHour: 5,
              digestEnabled: false,
              digestHour: 7,
              digestGraceMinutes: 45,
            }),
          }),
        },
      });
      expect(getCognitionEngineState(db, COGNITION_SWEEP_CONFIG_MIGRATED_KEY)).toBe("1");
      expect(existsSync(join(configDir, "sweeps"))).toBe(false);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("prong 1 (experimental unset): only durable privacy cleanup stays registered", async () => {
    const { deps, schedule, registerAll } = makeBootDeps(assignedResolver);
    await bootBriefs(deps);
    expect(schedule.mock.calls.map((call) => (call[0] as { name: string }).name)).toEqual([
      "knowledge.cascade",
    ]);
    expect(registerAll).toHaveBeenCalledTimes(1);
    expect(registerAll.mock.calls[0]?.[0]).toHaveLength(1);
  });

  it("experimental on with no model: tasks register once but remain live-gated", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const { deps, schedule, registerAll } = makeBootDeps(unassignedResolver);
    await bootBriefs(deps);
    expect(schedule).toHaveBeenCalledTimes(14);
    expect(registerAll.mock.calls.flatMap((call) => call[0] as unknown[])).toHaveLength(14);
  });

  it("active: schedules the drain + rhythm tasks and registers their jobs", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const { deps, schedule, registerAll } = makeBootDeps(assignedResolver);
    await bootBriefs(deps);
    expect(schedule).toHaveBeenCalledTimes(14);
    const names = schedule.mock.calls.map((c) => (c[0] as { name: string }).name);
    expect(names).toEqual([
      "knowledge.cascade",
      "cognition.drain",
      "cognition.dailyRhythm",
      "cognition.digest",
      "cognition.decaySweep",
      "cognition.taskLapse",
      "cognition.observationRetention",
      "cognition.synthesis",
      "cognition.collisionSweep",
      "cognition.sweeps",
      "cognition.mergeAdjudication",
      "cognition.bootstrap",
      "cognition.reverificationSweep",
      "cognition.provenanceRecheck",
    ]);
    expect(registerAll).toHaveBeenCalledTimes(3);
    const registered = registerAll.mock.calls.flatMap((c) => c[0] as unknown[]);
    expect(registered.length).toBe(14);
  });

  it("a shutdown during morning preflight stops scoring and returns the claim to the drainer", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const { deps, schedule } = makeBootDeps(assignedResolver);
    const controller = new AbortController();
    const now = Date.UTC(2034, 3, 12, 8);
    const date = "2034-04-12";
    const resolveBackend = vi.fn(() => null);
    const decide = vi.fn(() => {
      controller.abort(new Error("shutting down"));
      return Promise.resolve({
        model: "scripted",
        answers: {
          consequence: { type: "score" as const, score: 3 },
          timing: { type: "score" as const, score: 2 },
          already_known: { type: "score" as const, score: 0 },
        },
      });
    });
    await bootBriefs({
      ...deps,
      writeGate: directWriteGate(db),
      morningBrief: {
        getConversationPort: () => ({
          appendMorningBrief: vi.fn(),
          publishedMorningBriefs: async () => new Map(),
        }),
      },
      runQueue: {
        ...deps.runQueue,
        clock: () => now,
        resolveBackend,
        getDecision: () => ({ modelId: "scripted", decide, dispose() {} }),
        cognition: {
          searchPipeline: {} as never,
          syncStatus: {} as never,
          analyticsDb: {
            queryTemporalProjections: async () => [],
            getTemporalProjectionCoverage: async () => [],
            getTemporalSpecialistSources: async () => [],
          } as never,
        },
      },
    });
    const drain = schedule.mock.calls
      .map(([task]) => task as PeriodicTask)
      .find((t) => t.name === "cognition.drain")!;
    for (const id of ["first", "second"])
      createObservation(db, { id, createdByRun: "seed", summary: id }, now - 1000);
    enqueueCognitionRun(db, { id: "morning", kind: "daily", payload: { digest: true, date } }, now);
    await drain.run(undefined, {
      signal: controller.signal,
      shouldYield: () => false,
      elapsedMs: () => 0,
      log: deps.log,
    });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(resolveBackend).not.toHaveBeenCalled();
    expect(listMorningBriefItems(db, date)).toEqual([]);
    expect(getCognitionRun(db, "morning")).toMatchObject({
      status: "pending",
      attempts: 0,
      lastError: "shutting down",
    });
  });

  it("drains after a hot model assignment and parks again on removal without re-registering", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    let assigned = false;
    const resolver = {
      resolve: (): ResolvedAssignment =>
        assigned
          ? { role: BACKGROUND_AGENT_ROLE, kind: "replay", fixture: "fictional.jsonl" }
          : { role: BACKGROUND_AGENT_ROLE, kind: "disabled" },
    };
    const scheduled: Array<{
      name: string;
      run(args: unknown, ctx: TaskContext): Promise<TaskOutcome<unknown, unknown>>;
    }> = [];
    const scheduler = {
      schedule: vi.fn((task) => {
        scheduled.push(task);
        return { stop: vi.fn() };
      }),
      snapshot: () => ({ perTask: [] }),
      taskStats: () => null,
      getLastTickInfo: () => undefined,
    } as never;
    const writeGate = directWriteGate(db);
    await bootBriefs({
      registry: resolver,
      readiness: READY_DEPS,
      writeGate,
      log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        child() {
          return this;
        },
      } as never,
      runQueue: {
        db,
        scheduler,
        backgroundJobs: { registerAll: vi.fn() },
        getSettings: () => resolveBrainSettings(undefined),
        resolveBackend: () => (assigned ? successfulBackend() : null),
        transcriptsDir,
        onTranscriptStore: (store: { close(): Promise<void> }) => {
          transcriptStores.push(store);
        },
        clock: () => 1_000,
        promptBuilder: async () => "Evaluate the fictional queued datum.",
      },
    });
    const drains = scheduled.filter((task) => task.name === "cognition.drain");
    expect(drains).toHaveLength(1);
    const drain = drains[0]!;
    const ctx = { signal: new AbortController().signal, shouldYield: () => false } as TaskContext;
    enqueueCognitionRun(
      db,
      { id: "run_hot_assignment", kind: "data", payload: { docId: "doc_fictional" } },
      100,
    );

    expect(await drain.run(undefined, ctx)).toEqual({ kind: "done", value: { idle: true } });
    expect(
      db
        .prepare<[], { status: string; attempts: number }>(
          "SELECT status, attempts FROM cognition_runs WHERE id = 'run_hot_assignment'",
        )
        .get(),
    ).toEqual({ status: "pending", attempts: 0 });

    assigned = true;
    expect(await drain.run(undefined, ctx)).toEqual({ kind: "done", value: { idle: false } });
    await expect
      .poll(
        () =>
          db
            .prepare<[], { status: string }>(
              "SELECT status FROM cognition_runs WHERE id = 'run_hot_assignment'",
            )
            .get()?.status,
      )
      .toBe("completed");

    enqueueCognitionRun(
      db,
      { id: "run_after_removal", kind: "data", payload: { docId: "doc_fictional_2" } },
      100,
    );
    assigned = false;
    expect(await drain.run(undefined, ctx)).toEqual({ kind: "done", value: { idle: true } });
    expect(
      db
        .prepare<[], { status: string; attempts: number }>(
          "SELECT status, attempts FROM cognition_runs WHERE id = 'run_after_removal'",
        )
        .get(),
    ).toEqual({ status: "pending", attempts: 0 });
    expect(scheduled.filter((task) => task.name === "cognition.drain")).toHaveLength(1);
  });

  it("annotations knob folds into the re-verification gate: annotations off idles the sweep and reports disabled", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    // A stale, never-verified annotation the sweep WOULD pick up if its
    // effective gate were open.
    createDocAnnotation(
      db,
      {
        id: "anno_due",
        docId: "doc_subject",
        claimType: "topic",
        claimText: "an invented stale claim",
        evidenceDocId: "doc_evidence",
        evidenceQuote: "an invented quote",
        confidence: 0.6,
        claimBasis: "quoted",
        createdByRun: "run_seed",
      },
      Date.now() - 60 * 24 * 3_600_000,
    );
    let annotationsEnabled = false;
    const base = resolveBrainSettings(undefined);
    const { deps, schedule, registerAll } = makeBootDeps(assignedResolver, () => ({
      ...base,
      annotations: { ...base.annotations, enabled: annotationsEnabled },
      reverification: { ...base.reverification, enabled: true },
    }));
    await bootBriefs(deps);
    const task = schedule.mock.calls
      .map(
        (c) =>
          c[0] as {
            name: string;
            run: (args: unknown, ctx: TaskContext) => Promise<TaskOutcome<unknown, unknown>>;
          },
      )
      .find((t) => t.name === "cognition.reverificationSweep")!;
    const job = registerAll.mock.calls
      .flatMap((c) => c[0] as BackgroundJob[])
      .find((j) => j.id === "cognition.reverificationSweep")!;
    const ctx = { signal: new AbortController().signal } as TaskContext;
    const verificationRunCount = () =>
      db
        .prepare<[], { n: number }>(
          "SELECT COUNT(*) AS n FROM cognition_runs WHERE kind = 'verification'",
        )
        .get()!.n;

    // reverification.enabled=true but annotations.enabled=false: the sweep's
    // runs would target annotation tools excluded from the toolset, so the
    // effective gate is closed — the tick idles, nothing enqueues, and the
    // job surface says "disabled" (one truth for tick gate + isDisabled).
    expect(await task.run(undefined, ctx)).toEqual({ kind: "done", value: { idle: true } });
    expect(verificationRunCount()).toBe(0);
    expect(job.observe().state).toBe("disabled");

    // Flip the annotations layer on (settings re-read live per tick): the
    // same task now fires the sweep and the job stops reporting disabled.
    annotationsEnabled = true;
    expect(await task.run(undefined, ctx)).toEqual({ kind: "done", value: { idle: false } });
    expect(verificationRunCount()).toBe(1);
    expect(job.observe().state).not.toBe("disabled");
  });

  it("off prongs + event bus: no waker subscription, no prior-content interest", async () => {
    const { deps, schedule } = makeBootDeps(assignedResolver);
    (deps.runQueue as { eventBus?: Pick<EventBus, "on"> }).eventBus = new EventBus();
    await bootBriefs(deps);
    expect(schedule.mock.calls.map((call) => (call[0] as { name: string }).name)).toEqual([
      "knowledge.cascade",
    ]);
    expect(priorBodies.priorContentRequested()).toBe(false);
  });

  it("knowledge maintenance takes corrections without prior bodies or buffered wakes", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const { deps, schedule, registerAll } = makeBootDeps(assignedResolver);
    const writeGate = directWriteGate(db);
    const eventBus = new EventBus();
    const activity = new CognitionRunActivity();
    const date = "2032-01-01T12:00:00.000Z";
    const now = Date.parse(date);
    await bootBriefs({
      ...deps,
      writeGate,
      runQueue: {
        ...deps.runQueue,
        eventBus,
        activity,
        clock: () => now,
        cognition: {
          searchPipeline: {} as never,
          syncStatus: {} as never,
          analyticsDb: {} as never,
        },
      },
    });

    const events: DocumentUpsertedEvent[] = [];
    eventBus.on("document.upserted", (event) => events.push(event));
    const documents = new DocumentService({
      db,
      writeGate,
      events: new EventService(db, eventBus, false),
      sourceDataRemoval: {} as never,
    });
    const ingest = (content: string) =>
      documents.ingest([
        {
          providerId: ProviderId("fictional-provider"),
          sourceId: SourceId("fictional-notes"),
          externalId: "workshop",
          title: "Workshop schedule",
          content,
          contentHash: createHash("sha256").update(content).digest("hex"),
          metadata: { documentType: "note" },
          sourceCreatedAt: date,
          sourceUpdatedAt: date,
        },
      ]);
    const quote = "The workshop is tomorrow.";
    await ingest(quote);
    const docId = events[0]!.after.id;
    insertTemporalAnnotation(
      db,
      {
        id: "workshop-date",
        intervalStartMs: Date.UTC(2032, 0, 2),
        intervalEndMs: Date.UTC(2032, 0, 3) - 1,
        precision: "day",
        canonical: "2032-01-02",
        sentence: quote,
        documentIds: [docId],
        evidence: [{ docId, quote }],
        createdByRun: "fictional-run",
      },
      now,
    );
    const statements = vi.spyOn(db, "prepare");
    await ingest("The workshop has been postponed.");
    const beforeReads = statements.mock.calls.filter(([sql]) =>
      /SELECT\s+external_id,\s*content\s+FROM\s+documents/iu.test(sql),
    );
    statements.mockRestore();
    expect(beforeReads).toHaveLength(0);
    expect(events[1]).toMatchObject({ before: { id: docId }, contentChanged: true });
    expect(listTemporalAnnotationsAwaitingRefile(db, docId, 1)).toMatchObject([
      { id: "workshop-date", invalidatedAt: now },
    ]);
    expect(priorBodies.priorContentRequested()).toBe(false);
    expect(events[1]).not.toHaveProperty("beforeContent");
    expect(activity.bufferedWakes()).toBe(0);

    const tasks = schedule.mock.calls.map(([task]) => task as PeriodicTask);
    const jobs = registerAll.mock.calls.flatMap(([batch]) => batch as BackgroundJob[]);
    expect(tasks.map((task) => task.name)).not.toContain("briefs.wakerDrain");
    expect(jobs.map((job) => job.id)).not.toContain("briefs.wakerDrain");
    const maintenance = tasks.find((task) => task.name === "knowledge.maintenance")!;
    await maintenance.run(undefined, {
      signal: new AbortController().signal,
      shouldYield: () => false,
      elapsedMs: () => 0,
      log: deps.log,
    });
    expect(
      db
        .prepare(
          "SELECT input_revision FROM knowledge_work WHERE subject_kind='source' AND subject_id=? AND reason='change'",
        )
        .all(docId),
    ).toEqual([{ input_revision: readKnowledgeSourceRevision(db, docId) }]);
  });

  it("without knowledge maintenance the waker still requests prior content", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const { deps, schedule } = makeBootDeps(assignedResolver);
    const bus = new EventBus();
    (deps.runQueue as { eventBus?: Pick<EventBus, "on"> }).eventBus = bus;
    expect(priorBodies.priorContentRequested()).toBe(false);
    await bootBriefs(deps);
    const names = schedule.mock.calls.map((c) => (c[0] as { name: string }).name);
    expect(names).toEqual([
      "knowledge.cascade",
      "cognition.drain",
      "cognition.dailyRhythm",
      "cognition.digest",
      "cognition.decaySweep",
      "cognition.taskLapse",
      "cognition.observationRetention",
      "cognition.synthesis",
      "cognition.collisionSweep",
      "cognition.sweeps",
      "cognition.mergeAdjudication",
      "cognition.bootstrap",
      "cognition.reverificationSweep",
      "cognition.provenanceRecheck",
      "briefs.wakerDrain",
    ]);
    // The diff engine's pre-write body capture is now requested.
    expect(priorBodies.priorContentRequested()).toBe(true);
  });

  it("capacity pressure parks growth while temporal evidence invalidation remains active", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    const { deps, schedule } = makeBootDeps(assignedResolver);
    const bus = new EventBus();
    (deps.runQueue as { eventBus?: Pick<EventBus, "on"> }).eventBus = bus;
    const invalidate = vi.fn(async () => ({
      invalidated: 1,
      kept: 0,
      resurrected: 0,
      atomsBroken: 1,
      atomsHealed: 0,
    }));
    deps.writeGate.invalidateTemporalAnnotationsForDoc = invalidate;
    const date = "2026-01-01T00:00:00.000Z";
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content,
      content_hash, source_created_at, source_updated_at, ingested_at, updated_at)
      VALUES ('capacity-evidence', 'fictional-provider', 'fictional-notes', 'evidence',
       'Invented deadline', 'The workshop is tomorrow.', 'old-hash', ?, ?, ?, ?)`,
    ).run(date, date, date, date);
    insertTemporalAnnotation(
      db,
      {
        id: "capacity-annotation",
        intervalStartMs: Date.UTC(2026, 0, 2),
        intervalEndMs: Date.UTC(2026, 0, 3) - 1,
        precision: "day",
        canonical: "2026-01-02",
        sentence: "Workshop deadline",
        kind: "deadline",
        documentIds: ["capacity-evidence"],
        createdByRun: "fictional-run",
      },
      Date.parse(date),
    );
    await bootBriefs({ ...deps, canGrow: () => false });
    const after = {
      id: "capacity-evidence",
      providerId: "fictional-provider",
      sourceId: "fictional-notes",
      externalId: "evidence",
      documentType: "note",
      title: "Invented deadline",
      contentHash: "new-hash",
      metadata: {},
      sourceCreatedAt: date,
      sourceUpdatedAt: date,
      people: [],
    };
    bus.emit("document.upserted", {
      before: { ...after, contentHash: "old-hash" },
      after,
      afterContent: "The workshop moved.",
      changedFields: ["contentHash"],
      contentChanged: true,
    });
    expect(invalidate).toHaveBeenCalledWith("capacity-evidence", expect.any(Number));
    const drain = schedule.mock.calls
      .map(([task]) => task)
      .find((task) => task.name === "briefs.wakerDrain");
    expect(drain).toBeDefined();
    await drain.run(undefined, {
      shouldYield: () => false,
      elapsedMs: () => 0,
      signal: new AbortController().signal,
    });
    expect(
      db.prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM cognition_runs").get()!
        .count,
    ).toBe(0);
  });
});

describe("GET /status advertises the brain gate", () => {
  let db: Database.Database;
  let dbPath: string;
  let token: string;
  let sourceRuntimes: Array<{ flushAll(): Promise<void>; dispose(): void }>;

  beforeEach(() => {
    dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(dbPath);
    setLabFlag(db, "tasks", true);
    const dev = createDevice(db, { name: `briefs-gate-${randomUUID()}`, kind: "cli" });
    token = createToken(db, dev.id, [SCOPE_READ]).token;
    sourceRuntimes = [];
  });

  afterEach(async () => {
    // createServer boots experimental built-in sources in the background.
    // Quiesce their seed/reconciliation promises before closing SQLite so a
    // late warning cannot outlive Vitest's console interceptor.
    for (const runtime of sourceRuntimes) {
      await runtime.flushAll();
      runtime.dispose();
    }
    db.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
  });

  function sourceRuntimeHooks() {
    return {
      onOmnesisNotesRuntime: (runtime: { flushAll(): Promise<void>; dispose(): void }) => {
        sourceRuntimes.push(runtime);
      },
      onAgentConversationsRuntime: (runtime: { flushAll(): Promise<void>; dispose(): void }) => {
        sourceRuntimes.push(runtime);
      },
    };
  }

  async function statusBody(app: ReturnType<typeof createServer>): Promise<{
    briefs: { visible: boolean; enabled: boolean; modelAssigned: boolean; active: boolean };
  }> {
    const res = await app.request("/status", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    return res.json();
  }

  it("reports inactive when no gate is wired (test/minimal gateways)", async () => {
    const app = createServer(db, undefined, sourceRuntimeHooks());
    const body = await statusBody(app);
    expect(body.briefs).toEqual({
      visible: false,
      enabled: false,
      modelAssigned: false,
      active: false,
    });
  });

  it("reflects the wired gate verdict per prong", async () => {
    // Prong 1: model assigned, experimental unset.
    let app = createServer(db, undefined, {
      ...sourceRuntimeHooks(),
      getBriefsStatus: () => briefsFeatureStatus(assignedResolver, READY_DEPS),
    });
    expect((await statusBody(app)).brain).toEqual({
      visible: false,
      enabled: false,
      modelAssigned: true,
      active: false,
    });

    // Prong 2: experimental on, no model.
    process.env.OMNESIS_EXPERIMENTAL = "1";
    app = createServer(db, undefined, {
      ...sourceRuntimeHooks(),
      getBriefsStatus: () => briefsFeatureStatus(unassignedResolver, READY_DEPS),
    });
    // The reason rides all the way out to the client, so a surface can say
    // what to fix instead of rendering a feature that does nothing.
    expect((await statusBody(app)).brain).toEqual({
      visible: true,
      enabled: true,
      modelAssigned: false,
      active: false,
      reason: "No model is assigned to this capability.",
    });

    // Both satisfied.
    app = createServer(db, undefined, {
      ...sourceRuntimeHooks(),
      getBriefsStatus: () => briefsFeatureStatus(assignedResolver, READY_DEPS),
    });
    expect((await statusBody(app)).brain).toEqual({
      visible: true,
      enabled: true,
      modelAssigned: true,
      active: true,
    });
    // Apps that predate the Morning brief read `briefs`; it always reads off.
    expect((await statusBody(app)).briefs).toMatchObject({ visible: false, active: false });
  });

  it("never offers Briefs to a 0.6.0 app, whatever the gate's state", async () => {
    // 0.6.0 apps open their Briefs screen from these three fields, and the
    // `/briefs` routes that screen calls are gone.
    const states = [
      { name: "nothing wired", experimental: false, resolver: undefined },
      { name: "model only", experimental: false, resolver: assignedResolver },
      { name: "experimental without model", experimental: true, resolver: unassignedResolver },
      { name: "experimental with model", experimental: true, resolver: assignedResolver },
    ];
    for (const { name, experimental, resolver } of states) {
      if (experimental) process.env.OMNESIS_EXPERIMENTAL = "1";
      else delete process.env.OMNESIS_EXPERIMENTAL;
      const app = createServer(db, undefined, {
        ...sourceRuntimeHooks(),
        ...(resolver && { getBriefsStatus: () => briefsFeatureStatus(resolver, READY_DEPS) }),
      });
      expect((await statusBody(app)).briefs, name).toMatchObject({
        enabled: false,
        visible: false,
        active: false,
      });
    }
  });
});

describe("maintenanceContextBudget", () => {
  const settings = { contextHandoffRatio: 0.6, contextHandoffTokens: 90_000 };
  it("budgets knowledge maintenance runs bound to a batch", () => {
    expect(
      maintenanceContextBudget(
        { kind: "synthesis", payload: { focus: "knowledge-maintenance", batchId: "batch" } },
        settings,
      ),
    ).toEqual({ ratio: 0.6, fallbackTokens: 90_000 });
  });
  it("leaves every other run to its backend's limits", () => {
    for (const run of [
      { kind: "synthesis" as const, payload: { focus: "noticing", date: "2031-04-03" } },
      { kind: "synthesis" as const, payload: { focus: "knowledge-maintenance" } },
      { kind: "data" as const, payload: { docId: "doc_a" } },
    ])
      expect(maintenanceContextBudget(run, settings)).toBeNull();
  });
});

it("a host that supplies no Lab opt-in cannot start Brain with the environment alone", () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  expect(computeBriefsStatus(assignedResolver, READY_DEPS)).toMatchObject({
    enabled: false,
    visible: false,
    active: false,
  });
});
