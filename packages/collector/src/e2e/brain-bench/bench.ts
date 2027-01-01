// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `BrainBench` — the boot + stimulus half of the brain end-to-end kit.
 *
 * A bench boots a REAL gateway (via {@link SyntheticE2EHarness}) with the
 * whole cognition engine live: intake, queue, rhythm enqueuers, drainer,
 * run driver, tool layer, write gates and cascades all execute. The only
 * substitution is the model itself, wired at the production seam — the
 * `background-agent` inference assignment — so a bench run exercises the
 * same code path an operator's gateway does.
 *
 * Four things are scriptable:
 *  - the Brain's mind: the puppet model (`puppet.ts`) decides each turn
 *    from the run prompt and a behavior table, emitting real tool calls —
 *    cognition runs and note-agent turns alike;
 *  - the interactive agent: the conversation puppet
 *    (`conversation-puppet.ts`) answers conversation turns, the Morning
 *    brief thread included, through the real agent service and toolset;
 *  - the gate roles: `entailment-verifier` gets a verdict server and
 *    `decision` a scripted System One, so the annotation gate, the morning
 *    recheck and the worth gate can be driven into their REJECT and
 *    outage arms;
 *  - time: with `clock: "virtual"` the gateway's cognition clock is driven
 *    by `POST /admin/brain/clock`, so day boundaries, decay windows and
 *    budget resets are crossed deliberately rather than waited out.
 *
 * Assertions live in `obs.ts` (typed reads over the production admin
 * surface) and `snapshot.ts` (normalized whole-state snapshots).
 */

import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import {
  SyntheticE2EHarness,
  type PushDocumentInput,
  type SyntheticHarnessOptions,
} from "../synth-harness.js";
import { openHarnessDb, sleep, waitFor } from "../briefs-scorecard.js";
import { startPuppetModelServer, type PuppetModelServer, type PuppetBehaviors } from "./puppet.js";
import {
  startVerdictServer,
  type VerdictServer,
  type EntailmentPolicy,
} from "./verdict-servers.js";
import {
  startConversationPuppet,
  type ConversationBehavior,
  type ConversationPuppetServer,
} from "./conversation-puppet.js";
import { BrainObs } from "./obs.js";
import { checkpointInitialInventory, type InitialInventoryReport } from "./history.js";
import { readMaintenanceProgress } from "./maintenance-progress.js";
import {
  startDecisionServer,
  type DecisionServer,
  type DecisionServerOptions,
} from "./decision-server.js";

/** The throwaway bearer key the bench hands the gateway for its scripted decision server. */
const BENCH_TYPESAFE_KEY = "bench_typesafe_key_0123456789";

/**
 * Cognition cadences compressed to test speed. Read by the spawned gateway
 * from its inherited env, so this must run before the gateway boots — call
 * it at module scope in a bench test file.
 */
export function compressCognitionCadences(): void {
  process.env.OMNESIS_COGNITION_WAKER_INTERVAL_MS = "100";
  process.env.OMNESIS_COGNITION_WAKER_IDLE_MS = "200";
  process.env.OMNESIS_COGNITION_WAKER_START_DELAY_MS = "300";
  process.env.OMNESIS_COGNITION_DRAIN_INTERVAL_MS = "150";
  process.env.OMNESIS_COGNITION_DRAIN_IDLE_MS = "300";
  process.env.OMNESIS_COGNITION_DRAIN_START_DELAY_MS = "500";
  process.env.OMNESIS_COGNITION_RHYTHM_INTERVAL_MS = "300";
  process.env.OMNESIS_COGNITION_RHYTHM_IDLE_MS = "500";
  process.env.OMNESIS_COGNITION_RHYTHM_START_DELAY_MS = "700";
}

/**
 * The proactive producers, off.
 *
 * A bench asserts on one lane at a time — claim order, a rhythm cadence, a
 * verification pass — and each of these enqueues onto the same run queue the
 * assertion reads. They ship ON, so without this baseline a suite's subject
 * would share its queue with eight other producers and the numbers it counts
 * would depend on which of them happened to fire that tick.
 *
 * A suite that wants one live names it in {@link BrainBenchOptions.brain},
 * which spreads over this. Keep it exhaustive against the shipped defaults: a
 * producer added there without a line here silently rejoins every bench.
 *
 * `mergeAdjudication` and `bootstrap` are deliberately absent — they are not
 * part of this set, ship on for reasons of their own, and the suites that care
 * already opt out by name.
 */
const QUIET_PROACTIVE_LANE: Record<string, unknown> = {
  awarenessAxis: false,
  synthesis: { enabled: false },
  collision: { enabled: false, annotationContradictions: { enabled: false } },
  digest: { enabled: false, push: false },
  reverification: { enabled: false },
  provenanceRecheck: { enabled: false },
  sweepsEnabled: false,
};

export interface BrainBenchOptions {
  /** Override inference at the production seam for alternative model transports. */
  extraInference?: SyntheticHarnessOptions["extraInference"];
  /**
   * Synthetic universe supplying the ambient corpus. Defaults to
   * `loops-test-life` — the Brain's fictional ambient corpus.
   * Its source arrivals also pass through maintenance discovery. Scenarios
   * match their own evidence explicitly; use initialInventory for a corpus
   * that was already present before cognition started.
   */
  universe?: string;
  /**
   * The Brain's scripted mind. Behaviors are matched per run kind; see
   * `puppet-plan.ts` for the DSL. Omit for a bench that only asserts on
   * enqueue-side behavior (the puppet then finishes every run with a
   * no-op final turn).
   */
  behaviors?: PuppetBehaviors;
  /**
   * Directory of `background-agent` replay cassettes to serve INSTEAD of
   * the puppet — a `.jsonl` + `.meta.json` pair per scenario, as built by
   * `scripts/record-brain-scenario.mjs`. Mutually exclusive with `behaviors`.
   * Owner-triggered notes use Agent; assign `agent: "replay"` explicitly for them.
   */
  cassetteDir?: string;
  /**
   * The interactive `agent` role. `"replay"` serves the `agent`-role
   * cassettes of `cassetteDir` (one fixture directory, scenarios split by
   * their `.meta.json` role); a behavior list starts the conversation
   * puppet. `"puppet"` shares the cognition puppet backend for owner-note turns.
   * Omitted → the role is unassigned and owner conversations/notes cannot run.
   */
  agent?: "replay" | "puppet" | { behaviors: readonly ConversationBehavior[] };
  /** False omits the Brain override, leaving it to follow Agent when enabled. */
  brainAgent?: false;
  /** Entailment-gate verdicts. Omitted → the verifier follows Agent, if available. */
  entailment?: EntailmentPolicy;
  /**
   * Scripted decision model. Starts a System One stand-in
   * (`decision-server.ts`) and assigns the `decision` role to
   * `typesafe/<model>` against it — the production TypeSafe client, key
   * lookup and URL policy all run. Omitted → the role is unassigned and the
   * worth gate is absent. Mutually exclusive with `decisionBackend`.
   */
  decision?: DecisionServerOptions;
  /**
   * `"replay"` answers every decision from the universe's recorded decision
   * cassettes (its `decisionCassettes` directory), with no network — the
   * harness's `decisionBackend: "replay"`.
   */
  decisionBackend?: "replay";
  /**
   * `"virtual"` enables the cognition virtual clock so `clock.set()` /
   * `clock.advance()` drive day boundaries. Defaults to `"real"`.
   */
  clock?: "real" | "virtual";
  /** Set the clock before the first scheduler tick, including worker startup. */
  initialClockMs?: number;
  /** Experimental gate. Must be explicit because without it the whole engine is inert. */
  experimental: boolean;
  /** Lab selection; experimental benches otherwise enable all three features. */
  labFeatures?: SyntheticHarnessOptions["labFeatures"];
  /**
   * Merged into the spawned gateway's `brain` config block, over the bench's
   * quiet baseline — so a suite naming a producer here is the only way that
   * producer runs (see {@link QUIET_PROACTIVE_LANE}).
   */
  brain?: Record<string, unknown>;
  /**
   * Extra top-level `omnesis.json` blocks, spread alongside the assembled
   * `brain` block — a `brain` key here is overwritten, so use `brain` above
   * for that.
   */
  extraGatewayConfig?: Record<string, unknown>;
  /**
   * The gateway log file's level. The harness keeps it at `warn`; a test that
   * asserts on an info line (`harness.getGatewayLogPath()`) raises it.
   */
  gatewayLogLevel?: "info" | "debug";
  /** Wire the deterministic fake embedder (needed for semantic reconcile paths). */
  embedder?: boolean;
  /** Wire the fake APNs server (needed to assert morning brief notifications). */
  apns?: boolean;
  /** Sync every universe source at boot so the ambient corpus lands. Defaults to true. */
  syncSources?: boolean;
  /** Existing indexed context predating inventory-aware ingestion; no fabricated coverage. */
  initialInventory?: "pre-existing";
}

/** A queue row seeded directly, for a state no enqueuer produces. */
export interface SeededRun {
  id: string;
  kind: string;
  payload: unknown;
  dedupeKey?: string | null;
  status?: "pending" | "completed" | "failed";
  attempts?: number;
  nextAttemptAt?: number;
  enqueuedAt?: number;
  /** Defaults to `enqueuedAt`; the fold clamp reads it. */
  cycleAnchorAt?: number;
}

/** A document event the bench drives into the gateway. */
export interface BenchDoc {
  externalId: string;
  title: string;
  content: string;
  documentType?: string;
  metadata?: Record<string, unknown>;
  /** Backdates `sourceCreatedAt`/`sourceUpdatedAt` — intake uses the source dates. */
  ageDays?: number;
  /**
   * Absolute source timestamp, in unix ms. Takes precedence over `ageDays`.
   * A virtual-clock suite needs this: `ageDays` is relative to WALL time,
   * while the daily enqueuer selects `source_created_at` against a boundary
   * window the test chose on the cognition clock.
   */
  at?: number;
  sourceId?: string;
  providerId?: string;
}

export class BrainBench {
  readonly harness: SyntheticE2EHarness;
  readonly obs: BrainObs;
  private readonly puppetServer: PuppetModelServer | null;
  private readonly conversationServer: ConversationPuppetServer | null;
  private readonly entailmentServer: VerdictServer | null;
  private readonly decisionServer: DecisionServer | null;
  private readonly virtualClock: boolean;
  private readonly gatewayEnvironment: Record<string, string>;
  readonly initialInventory: InitialInventoryReport | null;
  private db: Database.Database | null = null;

  private constructor(init: {
    harness: SyntheticE2EHarness;
    puppet: PuppetModelServer | null;
    conversation: ConversationPuppetServer | null;
    entailment: VerdictServer | null;
    decision: DecisionServer | null;
    virtualClock: boolean;
    gatewayEnvironment: Record<string, string>;
    initialInventory: InitialInventoryReport | null;
  }) {
    this.harness = init.harness;
    this.puppetServer = init.puppet;
    this.conversationServer = init.conversation;
    this.entailmentServer = init.entailment;
    this.decisionServer = init.decision;
    this.virtualClock = init.virtualClock;
    this.gatewayEnvironment = init.gatewayEnvironment;
    this.lastClockSet = init.virtualClock
      ? Number(init.gatewayEnvironment.OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS)
      : null;
    this.initialInventory = init.initialInventory;
    this.obs = new BrainObs(init.harness);
  }

  static async start(opts: BrainBenchOptions): Promise<BrainBench> {
    if (opts.initialInventory && (!opts.experimental || opts.syncSources === false))
      throw new Error("Pre-existing inventory requires experimental cognition and source sync");
    if (opts.behaviors && opts.cassetteDir) {
      throw new Error("BrainBench: `behaviors` and `cassetteDir` are mutually exclusive");
    }
    if (opts.decision && opts.decisionBackend) {
      throw new Error("BrainBench: `decision` and `decisionBackend` are mutually exclusive");
    }
    if (opts.agent === "replay" && !opts.cassetteDir) {
      throw new Error('BrainBench: `agent: "replay"` serves the cassettes of `cassetteDir`');
    }
    const virtualClock = opts.clock === "virtual";
    if (
      opts.initialClockMs !== undefined &&
      (!virtualClock ||
        !Number.isSafeInteger(opts.initialClockMs) ||
        opts.initialClockMs <= 0 ||
        !Number.isFinite(new Date(opts.initialClockMs).getTime()))
    )
      throw Error("Initial time requires a virtual clock and positive epoch milliseconds");

    const backends: Record<string, { type: "http"; url: string }> = {};
    const assignments: Record<string, string> = {};

    let puppet: PuppetModelServer | null = null;
    if (opts.cassetteDir) {
      process.env.OMNESIS_AGENT_FIXTURE = opts.cassetteDir;
      assignments["background-agent"] = "replay";
    } else {
      puppet = await startPuppetModelServer({ behaviors: opts.behaviors ?? {} });
      backends.puppet = { type: "http", url: puppet.url };
      assignments["background-agent"] = `puppet/${puppet.modelId}`;
    }

    let entailment: VerdictServer | null = null;
    if (opts.entailment) {
      entailment = await startVerdictServer({ role: "entailment", policy: opts.entailment });
      backends.entailment = { type: "http", url: entailment.url };
      assignments["entailment-verifier"] = `entailment/${entailment.modelId}`;
    }

    let conversation: ConversationPuppetServer | null = null;
    if (opts.agent === "replay") {
      assignments.agent = "replay";
    } else if (opts.agent === "puppet") {
      assignments.agent = assignments["background-agent"]!;
    } else if (opts.agent) {
      conversation = await startConversationPuppet({ behaviors: opts.agent.behaviors });
      backends.conversation = { type: "http", url: conversation.url };
      assignments.agent = `conversation/${conversation.modelId}`;
    }

    if (opts.brainAgent === false) delete assignments["background-agent"];

    let decision: DecisionServer | null = null;
    if (opts.decision) {
      decision = await startDecisionServer(opts.decision);
      assignments.decision = `typesafe/${decision.modelId}`;
    }

    const gatewayEnvironment: Record<string, string> = {
      OMNESIS_BRIEFS_VIRTUAL_CLOCK: virtualClock ? "1" : "0",
      ...(virtualClock
        ? { OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(opts.initialClockMs ?? Date.now()) }
        : {}),
      ...(decision ? { OMNESIS_TYPESAFE_API_KEY: BENCH_TYPESAFE_KEY } : {}),
      // Replayed conversation turns are paced for demos by default.
      ...(opts.agent === "replay" ? { OMNESIS_AGENT_REPLAY_IMMEDIATE: "1" } : {}),
      ...(opts.gatewayLogLevel ? { OMNESIS_LOG_LEVEL: opts.gatewayLogLevel } : {}),
    };
    const harness = new SyntheticE2EHarness({
      gatewayMode: opts.experimental && !opts.initialInventory ? "experimental" : "stable",
      ...(opts.experimental && !opts.initialInventory
        ? { labFeatures: opts.labFeatures ?? { brain: true, tasks: true, watches: true } }
        : {}),
      universe: opts.universe ?? "loops-test-life",
      ...(opts.embedder ? { embedderBackend: "fake" as const } : {}),
      ...(opts.apns ? { apnsBackend: "fake" as const } : {}),
      ...(opts.decisionBackend ? { decisionBackend: opts.decisionBackend } : {}),
      // TypeSafe is an off-host provider, so its assignment resolves only with
      // remote inference allowed; the URL policy still admits the loopback
      // stand-in either way.
      extraGatewayEnv: gatewayEnvironment,
      extraInference: {
        ...opts.extraInference,
        ...(decision ? { allowRemoteInference: true, typesafeUrl: decision.endpoint } : {}),
        backends: { ...backends, ...opts.extraInference?.backends },
        assignments: { ...assignments, ...opts.extraInference?.assignments },
      },
      extraGatewayConfig: {
        ...(opts.extraGatewayConfig ?? {}),
        brain: {
          conversationDebounce: "2s",
          documentUpdateDebounce: "2s",
          // The readiness barrier (how long a data run may wait for a
          // document's derivation stages) is capped like the debounces: the
          // link backfill re-arms on its idle cadence, and a run parked behind
          // it for the production ceiling is invisible to `drainUntilQuiet`'s
          // horizon — a bench would then assert on work the gateway has not
          // done yet. Suites that pin the barrier's own behaviour override it.
          derivationBarrier: "2s",
          ...QUIET_PROACTIVE_LANE,
          ...(opts.brain ?? {}),
        },
      },
    });
    try {
      await harness.start();

      if (opts.syncSources !== false) {
        for (const id of harness.getSourceIds()) {
          await harness.triggerSyncAndWait(id, 60_000);
        }
        await harness.refreshSearchSnapshot();
      }

      let initialInventory: InitialInventoryReport | null = null;
      if (opts.initialInventory) {
        await harness.restartGateway({
          gatewayMode: "experimental",
          labFeatures: opts.labFeatures ?? { brain: true, tasks: true, watches: true },
          whileStopped: () => {
            const db = new Database(harness.getDbPath(), { fileMustExist: true });
            try {
              initialInventory = checkpointInitialInventory(db);
            } finally {
              db.close();
            }
          },
        });
      }
      return new BrainBench({
        harness,
        puppet,
        conversation,
        entailment,
        decision,
        virtualClock,
        gatewayEnvironment,
        initialInventory,
      });
    } catch (error) {
      // A rejected offline fixture boundary must not orphan its gateway or servers.
      await new BrainBench({
        harness,
        puppet,
        conversation,
        entailment,
        decision,
        virtualClock,
        gatewayEnvironment,
        initialInventory: null,
      })
        .destroy()
        .catch(() => {});
      throw error;
    }
  }

  // ── stimulus ──────────────────────────────────────────────────────────────

  /** Ingest a document, driving a create (or, on a repeated externalId, an update). */
  async push(doc: BenchDoc): Promise<void> {
    const at = new Date(doc.at ?? Date.now() - (doc.ageDays ?? 0) * 86_400_000).toISOString();
    const input: PushDocumentInput = {
      externalId: doc.externalId,
      title: doc.title,
      content: doc.content,
      sourceCreatedAt: at,
      sourceUpdatedAt: at,
      ...(doc.documentType ? { documentType: doc.documentType } : {}),
      ...(doc.metadata ? { metadata: doc.metadata } : {}),
      ...(doc.sourceId ? { sourceId: doc.sourceId } : {}),
      ...(doc.providerId ? { providerId: doc.providerId } : {}),
    };
    await this.harness.pushDocument(input);
  }

  async pushAll(docs: readonly BenchDoc[]): Promise<void> {
    for (const doc of docs) await this.push(doc);
  }

  /** Re-push a changed document to exercise durable revision intake. */
  async update(doc: BenchDoc, content: string): Promise<void> {
    await this.push({ ...doc, content });
  }

  /** Delete a document through the production route (cascades run for real). */
  async deleteDoc(docId: string): Promise<void> {
    const res = await this.harness.gatewayFetch(`/documents/${docId}`, { method: "DELETE" });
    if (!res.ok) {
      // The gateway answers a 500 with only a request id; its log holds the stack.
      const body = await res.text();
      let logged = "";
      try {
        const lines = readFileSync(this.harness.getGatewayLogPath(), "utf8").split("\n");
        const mentions = (line: string) => line.includes(`/documents/${docId}`);
        const unhandled = lines.findLastIndex(
          (line) => mentions(line) && line.includes("unhandled"),
        );
        const at = unhandled >= 0 ? unhandled : lines.findLastIndex(mentions);
        // The error line carries the stack on the lines after it.
        if (at >= 0) logged = lines.slice(at, at + 25).join("\n");
      } catch {
        logged = "(gateway log unreadable)";
      }
      throw new Error(
        `delete /documents/${docId} failed: ${res.status} ${body}${logged ? `\n${logged}` : ""}`,
      );
    }
  }

  // ── time ──────────────────────────────────────────────────────────────────

  /** The bench-owned initial or explicitly set instant restored before each restart. */
  private lastClockSet: number | null = null;

  readonly clock = {
    /**
     * The gateway's current cognition instant, in unix ms.
     *
     * The route reports `now` as an ISO string, so it is parsed here rather
     * than in every caller — arithmetic on the raw field silently produces a
     * string concatenation the POST then rejects.
     */
    now: async (): Promise<{ virtual: boolean; now: number }> => {
      const raw = await this.harness.gatewayJson<{ virtual: boolean; now: number | string }>(
        "/admin/brain/clock",
      );
      const ms = typeof raw.now === "number" ? raw.now : Date.parse(raw.now);
      if (!Number.isFinite(ms)) {
        throw new Error(`/admin/brain/clock returned an unreadable instant: ${String(raw.now)}`);
      }
      return { virtual: raw.virtual, now: ms };
    },
    /** Set the virtual clock to an absolute instant. */
    set: async (at: number | Date): Promise<void> => {
      this.requireVirtualClock();
      const ms = at instanceof Date ? at.getTime() : at;
      await this.harness.gatewayJson("/admin/brain/clock", {
        method: "POST",
        body: JSON.stringify({ now: ms }),
      });
      this.lastClockSet = ms;
    },
    /** Advance the virtual clock by a delta, returning the new instant. */
    advance: async (ms: number): Promise<number> => {
      this.requireVirtualClock();
      const current = await this.clock.now();
      const next = current.now + ms;
      await this.clock.set(next);
      return next;
    },
    /** Advance whole days, landing past the configured daily boundary hour. */
    advanceDays: async (days: number): Promise<number> => this.clock.advance(days * 86_400_000),
    /** Local midnight of the day containing `ms`, matching the daily boundary's own arithmetic. */
    localMidnight: (ms: number): number => {
      const d = new Date(ms);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    },
    /** `YYYY-MM-DD` in gateway-local time — the day key the rhythm markers use. */
    localDay: (ms: number): string => {
      const d = new Date(ms);
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    },
  };

  /**
   * Restart with the saved virtual instant in place before maintenance starts.
   * Rewinding after boot could strand admissions due at the newer boot clock.
   */
  async restartGateway(
    options: { signal?: "SIGTERM" | "SIGKILL"; whileStopped?: () => void } = {},
  ): Promise<void> {
    if (this.virtualClock && this.lastClockSet !== null)
      this.gatewayEnvironment.OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS = String(this.lastClockSet);
    await this.harness.restartGateway(options);
    this.db?.close();
    this.db = null;
  }

  private requireVirtualClock(): void {
    if (!this.virtualClock) {
      throw new Error('BrainBench: clock control requires `clock: "virtual"`');
    }
  }

  // ── draining ──────────────────────────────────────────────────────────────

  /**
   * Wait until the cognition queue is empty and nothing is executing.
   *
   * A fixed overall deadline bounds the wait. Run settlement or a change in
   * durable pending work resets the stall timer. Failures report actual queue
   * and maintenance contents rather than treating unfinished work as quiet.
   */
  async drainUntilQuiet(
    opts: { timeoutMs?: number; stallMs?: number; includeUpcoming?: boolean } = {},
  ): Promise<void> {
    const timeoutMs = opts.timeoutMs ?? 90_000;
    const stallMs = opts.stallMs ?? 20_000;
    // `queuedRuns` counts only runs already DUE, so a run inside its debounce
    // window is invisible to it. Wait for those too by default — otherwise a
    // bench with a non-trivial debounce races straight past its own run and
    // asserts on a gateway that has not acted yet. A test that deliberately
    // parks work in the future (a scheduled follow-up, a decay check) opts out.
    const includeUpcoming = opts.includeUpcoming ?? true;
    const hardDeadline = Date.now() + timeoutMs;
    let lastSettled = -1;
    let lastMaintenanceSignature: string | null = null;
    let lastProgressAt = Date.now();

    for (;;) {
      const pulse = await this.obs.pulse();
      const settled = pulse.counts.totalRuns - pulse.counts.queuedRuns;
      if (settled !== lastSettled) {
        lastSettled = settled;
        lastProgressAt = Date.now();
      }
      const debounced = includeUpcoming ? await this.debouncedRunCount() : 0;
      const maintenanceProgress = await this.pendingKnowledgeProgress(includeUpcoming);
      const maintenance = maintenanceProgress.pending;
      // Durable intake and bounded cascades can advance before an agent run exists.
      if (maintenanceProgress.signature !== lastMaintenanceSignature) {
        lastMaintenanceSignature = maintenanceProgress.signature;
        lastProgressAt = Date.now();
      }
      // Include buffered wakes for gateways using the fallback queue.
      const idle =
        pulse.counts.queuedRuns === 0 &&
        pulse.counts.bufferedWakes === 0 &&
        pulse.runningRuns.length === 0 &&
        debounced === 0 &&
        maintenance === 0;
      if (idle) {
        // One more settle interval, so a run enqueued by the run that just
        // finished (feedback, notes compaction, scheduled follow-ups) is
        // observed rather than raced past.
        await sleep(600);
        const confirm = await this.obs.pulse();
        const stillDebounced = includeUpcoming ? await this.debouncedRunCount() : 0;
        const stillMaintenance = await this.pendingKnowledgeCount(includeUpcoming);
        if (
          confirm.counts.queuedRuns === 0 &&
          confirm.counts.bufferedWakes === 0 &&
          confirm.runningRuns.length === 0 &&
          stillDebounced === 0 &&
          stillMaintenance === 0
        ) {
          return;
        }
        continue;
      }
      // Under a frozen virtual clock a run deferred a few seconds ahead (a
      // preflight that found its inputs changing, a retry backoff) never
      // becomes due. When nothing else is left, move the clock to the time
      // the run is waiting for, as wall time would.
      if (
        this.virtualClock &&
        includeUpcoming &&
        debounced > 0 &&
        maintenance === 0 &&
        pulse.counts.queuedRuns === 0 &&
        pulse.counts.bufferedWakes === 0 &&
        pulse.runningRuns.length === 0
      ) {
        const due = await this.nextImminentRunAt();
        if (due !== null) {
          await this.clock.set(due);
          continue;
        }
      }
      const now = Date.now();
      if (now > hardDeadline || now - lastProgressAt > stallMs) {
        const runs = await this.obs.runs({ limit: 20 });
        const detail = runs.items
          .map((r) => `${r.kind}/${r.status} attempts=${r.attempts} ${r.lastError ?? ""}`)
          .join("; ");
        const buffers = this.sql
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_work'")
          .get()
          ? JSON.stringify({
              work: this.sql
                .prepare(
                  "SELECT subject_id,reason,status,tier,due_at,last_error FROM knowledge_work WHERE status IN ('pending','batched') LIMIT 20",
                )
                .all(),
              changes: this.sql.prepare("SELECT * FROM knowledge_changes LIMIT 20").all(),
              owners: this.sql.prepare("SELECT * FROM knowledge_owner_changes LIMIT 20").all(),
              cascades: this.sql.prepare("SELECT * FROM knowledge_cascade_jobs LIMIT 20").all(),
              cleanup: this.sql
                .prepare("SELECT * FROM knowledge_projection_cleanup LIMIT 20")
                .all(),
            })
          : "{}";
        const refusals = await Promise.all(
          runs.items
            .filter((run) => run.status === "pending" && run.attempts > 0)
            .slice(0, 6)
            .map(async (run) => ({
              runId: run.id,
              tools: (await this.obs.executedTools(run.id))
                .filter((step) => step.result?.kind === "error")
                .slice(-6)
                .map((step) => ({
                  tool: step.tool,
                  code: step.result?.code,
                  message: step.result?.message,
                })),
            })),
        );
        throw new Error(
          `brain queue did not drain (queued=${pulse.counts.queuedRuns}, bufferedWakes=${pulse.counts.bufferedWakes}, running=${pulse.runningRuns.length}, debounced=${debounced}, maintenance=${maintenance}, failed24h=${pulse.counts.failedRuns24h}): ${detail}; buffers=${buffers}; refusals=${JSON.stringify(refusals)}`,
        );
      }
      await sleep(250);
    }
  }

  /** Engine buffers precede cognition-run enqueue and must participate in settle probes. */
  private async pendingKnowledgeCount(includeUpcoming: boolean): Promise<number> {
    return (await this.pendingKnowledgeProgress(includeUpcoming)).pending;
  }

  private async pendingKnowledgeProgress(includeUpcoming: boolean) {
    const status = await this.obs.status();
    if (!status.experimental || !status.brain.active) return { pending: 0, signature: "inactive" };
    if (
      !this.sql
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_work'")
        .get()
    )
      return { pending: 0, signature: "absent" };
    const { now } = await this.clock.now();
    const horizon = now + (includeUpcoming ? 15_000 : 0);
    return readMaintenanceProgress(this.sql, horizon);
  }

  /**
   * Pending runs whose turn is imminent — inside a debounce or a retry
   * backoff, rather than deliberately parked days out.
   *
   * The horizon is what separates the two: a debounce is seconds, a scheduled
   * follow-up or decay check is hours. Comparing against the COGNITION clock
   * matters under a virtual clock, where wall time and the queue's own notion
   * of "now" diverge by design.
   */
  private async debouncedRunCount(horizonMs = 15_000): Promise<number> {
    const { now } = await this.clock.now();
    const row = this.sql
      .prepare<[number], { n: number }>(
        "SELECT COUNT(*) AS n FROM cognition_runs WHERE status = 'pending' AND next_attempt_at <= ?",
      )
      .get(now + horizonMs);
    return row?.n ?? 0;
  }

  /**
   * The earliest retry time of a pending run that is not yet due but falls
   * inside the debounce horizon, in cognition-clock ms; null when none.
   */
  private async nextImminentRunAt(horizonMs = 15_000): Promise<number | null> {
    const { now } = await this.clock.now();
    const row = this.sql
      .prepare<[number, number], { at: number | null }>(
        "SELECT MIN(next_attempt_at) AS at FROM cognition_runs WHERE status = 'pending' AND next_attempt_at > ? AND next_attempt_at <= ?",
      )
      .get(now, now + horizonMs);
    return row?.at ?? null;
  }

  /**
   * Push documents and drain — the common stimulus/settle pairing. Returns
   * the gateway document ids in push order.
   */
  async pushAndSettle(docs: readonly BenchDoc[]): Promise<string[]> {
    await this.pushAll(docs);
    await this.drainUntilQuiet();
    const ids: string[] = [];
    for (const doc of docs) {
      ids.push(await this.docId(doc.externalId));
    }
    return ids;
  }

  // ── probes ────────────────────────────────────────────────────────────────

  /** Read-only SQLite handle over the spawned gateway's database. */
  get sql(): Database.Database {
    this.db ??= openHarnessDb(this.harness);
    return this.db;
  }

  /**
   * Run `fn` against a WRITABLE handle on the gateway's database.
   *
   * The gateway owns the WAL, so this is for bounded, deliberate injections
   * only — seeding a crashed run, arranging a merge candidate, clearing a
   * rhythm marker. Several states the bench must cover (a run whose candidate
   * settled, an attempts-exhausted row) are unreachable through the enqueuers
   * by construction, and this is the only way to arrange them.
   *
   * `fn` runs in one IMMEDIATE transaction. A deferred one that reads before
   * it writes fails with SQLITE_BUSY, without waiting out the busy timeout,
   * when the gateway's writer commits in between.
   */
  withWriteHandle<T>(fn: (db: Database.Database) => T): T {
    const db = new Database(this.harness.getDbPath(), { fileMustExist: true });
    db.pragma("busy_timeout = 10000");
    try {
      return db.transaction(() => fn(db)).immediate();
    } finally {
      db.close();
    }
  }

  /**
   * Seed a queue row directly. Returns the run id.
   *
   * Prefer driving a real enqueuer; reach for this when the state under test
   * is one no enqueuer produces — a crashed run, an attempts-exhausted row, a
   * candidate that settled before its run executed.
   */
  seedRun(run: SeededRun): string {
    return this.seedRuns([run])[0]!;
  }

  /**
   * Seed several queue rows in ONE transaction, so they all become claimable
   * at the same instant.
   *
   * Row-at-a-time seeding is not equivalent: the drainer ticks every few
   * hundred milliseconds, so it can claim a partial backlog between inserts —
   * which quietly invalidates any assertion about claim ORDER or concurrency,
   * the very things a seeded backlog exists to test.
   */
  seedRuns(runs: readonly SeededRun[]): string[] {
    const fallback = Date.now();
    this.withWriteHandle((db) => {
      const insert = db.prepare(
        `INSERT INTO cognition_runs (
           id, kind, payload_json, dedupe_key, status, attempts,
           next_attempt_at, enqueued_at, cycle_anchor_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      db.transaction(() => {
        for (const run of runs) {
          const at = run.enqueuedAt ?? fallback;
          insert.run(
            run.id,
            run.kind,
            JSON.stringify(run.payload ?? {}),
            run.dedupeKey ?? null,
            run.status ?? "pending",
            run.attempts ?? 0,
            run.nextAttemptAt ?? at,
            at,
            // The enqueuers stamp this, and a fold clamps the new due time to
            // `cycle_anchor_at + maxDefer`. Left at its DEFAULT 0, a seeded row
            // that later gets folded becomes instantly due instead of
            // respecting its debounce.
            run.cycleAnchorAt ?? at,
          );
        }
      })();
    });
    return runs.map((r) => r.id);
  }

  /** The raw queue row, with unix-ms fields the rendered DTO turns into ISO. */
  runRow(id: string): Record<string, unknown> | undefined {
    return this.sql.prepare("SELECT * FROM cognition_runs WHERE id = ?").get(id) as
      Record<string, unknown> | undefined;
  }

  /**
   * The payload a run was enqueued with. `obs.runs()` exposes only a rendered
   * `trigger`, so anything that asserts on the enqueuer's own arithmetic — a
   * daily window, a bootstrap doc id, a sweep's steering snapshot — reads it
   * from here.
   */
  runPayload(id: string): unknown {
    const row = this.sql
      .prepare<[string], { payload_json: string | null }>(
        "SELECT payload_json FROM cognition_runs WHERE id = ?",
      )
      .get(id);
    return row?.payload_json ? JSON.parse(row.payload_json) : null;
  }

  /** Fold keys of every still-pending run — the enqueue-side probe. */
  pendingDedupeKeys(): string[] {
    return this.sql
      .prepare<[], { dedupe_key: string }>(
        "SELECT dedupe_key FROM cognition_runs WHERE status = 'pending' AND dedupe_key IS NOT NULL",
      )
      .all()
      .map((r) => r.dedupe_key);
  }

  /**
   * The rhythm engine's due-gate markers. Every periodic lane records its
   * progress here, and the marker is written LAST — so a marker moving is
   * proof the pass's enqueues already landed, which is the only non-racy way
   * to observe an enqueuer from outside.
   */
  readonly markers = {
    get: (key: string): string | undefined =>
      (
        this.sql.prepare("SELECT value FROM cognition_engine_state WHERE key = ?").get(key) as
          { value: string } | undefined
      )?.value,
    /** Clear a marker so a due-gated pass re-arms without waiting out its cadence. */
    clear: (key: string): void => {
      this.withWriteHandle((db) => {
        db.prepare("DELETE FROM cognition_engine_state WHERE key = ?").run(key);
      });
    },
    /** Wait until a marker satisfies `predicate` — i.e. until its pass has run. */
    waitFor: async (
      key: string,
      predicate: (value: string | undefined) => boolean,
      timeoutMs = 60_000,
    ): Promise<string | undefined> =>
      waitFor(
        () => `engine-state marker ${key} (currently ${String(this.markers.get(key))})`,
        () => (predicate(this.markers.get(key)) ? { value: this.markers.get(key) } : null),
        timeoutMs,
      ).then((r) => r.value),
  };

  /** Patch the gateway's live config — several knobs are read per tick. */
  async patchConfig(patch: Record<string, unknown>): Promise<void> {
    await this.harness.gatewayJson("/admin/config", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  /** Resolve a pushed document's gateway id, waiting for ingestion to land. */
  async docId(externalId: string): Promise<string> {
    return waitFor(
      `document ${externalId} to be ingested`,
      () =>
        this.sql
          .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
          .get(externalId)?.id ?? null,
      30_000,
    );
  }

  /** Every completion request the puppet served, in order. */
  /**
   * Open or close a provider outage on the puppet backend — see
   * `PuppetModelServer.refuseWith`. The lever a test pulls to assert what the
   * brain does when the model is unreachable rather than merely unhelpful.
   */
  refuseModelWith(status: number | null, message?: string): void {
    if (!this.puppetServer) throw new Error("BrainBench: no puppet model is running");
    this.puppetServer.refuseWith(status, message);
  }

  get puppetCalls() {
    if (!this.puppetServer) throw new Error("BrainBench: no puppet model is running");
    return this.puppetServer.calls;
  }

  /** Every entailment verdict served, in order. */
  get entailmentCalls() {
    if (!this.entailmentServer) throw new Error("BrainBench: no entailment verifier is running");
    return this.entailmentServer.calls;
  }

  /** Open or close a provider outage on the configured entailment verifier. */
  refuseEntailmentWith(status: number | null, message?: string): void {
    if (!this.entailmentServer) throw new Error("BrainBench: no entailment verifier is running");
    this.entailmentServer.refuseWith(status, message);
  }

  /** Every conversation turn the conversation puppet served, in order. */
  get conversationCalls() {
    if (!this.conversationServer) throw new Error("BrainBench: no conversation puppet is running");
    return this.conversationServer.calls;
  }

  /** The scripted decision model, for assertions on what the worth gate asked. */
  get decision(): DecisionServer {
    if (!this.decisionServer) throw new Error("BrainBench: no decision server is running");
    return this.decisionServer;
  }

  async destroy(): Promise<void> {
    this.db?.close();
    this.db = null;
    await this.harness?.destroy();
    await this.puppetServer?.close();
    await this.conversationServer?.close();
    await this.entailmentServer?.close();
    await this.decisionServer?.close();
  }
}

export { sleep, waitFor };
