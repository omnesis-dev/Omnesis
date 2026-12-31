// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Watches a connected app owns, against a real store.
 *
 * Everything between the connection's request and its event log runs for real
 * — the authoring path, the anchor, the subscription service and its privacy
 * review, the firing mutation and the revocation sweep. Only the compiler (a
 * stub that stamps the request into a fixed watch) and the privacy reviewer's
 * verdict are substituted, because the questions here are about the rows the
 * real code leaves behind.
 *
 * Fixture data is invented — no corpus content.
 */

import SqliteDatabase from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Ontology } from "@omnesis/watch";
import { runSchemaSetup } from "../data/schema.js";
import { createAccessLevel } from "../access/store-levels.js";
import { setHostAgentGrant, setHostIdentityBinding } from "../access/store-host-identity.js";
import { setLabFlag } from "../lab/store.js";
import { setConnectionHook } from "../mcp/events/connection-hook.js";
import {
  confirmWatchHook,
  getWatchHook,
  removeWatchHook,
  setWatchHook,
  watchHookApprovalDestination,
  isAskConnection,
} from "../mcp/events/watch-hook.js";
import { directWriteGate } from "../write-gate.js";
import { authorWatch, retireAuthoredWatch, type AuthorWatchDeps } from "../watch/authoring.js";
import {
  createWakeAnchors,
  readAnchors,
  wakeDelivery,
  type WakeAnchors,
} from "../watch/anchors.js";
import {
  holdUnarmed,
  ANCHOR_CONNECTION_GONE_NOTE,
  driftNote,
  nodeFailedNote,
} from "../watch/health.js";
import { beginAnswerTask, completeAnswerTask } from "../privacy/store.js";
import { InFlightRequests } from "../watch/in-flight-requests.js";
import { PAUSED_BY_AGENT, PAUSED_BY_OWNER, watchPauses } from "../watch/pause.js";
import { watchDisclosureSummaries } from "../watch/disclosure.js";
import { validateConnectionFiringAnswerAuthority } from "./connection-firing-authority.js";
import { CONNECTION_REVOKED_REASON } from "./store-connection-mutations.js";
import {
  ConnectionWatchError,
  ConnectionWatchService,
  CREATE_WAIT_MS,
  MAX_CONNECTION_WATCHES,
  firingEstimateNeedsOwner,
  connectionFiringAnswerRequestId,
  type ConnectionCaller,
  type ConnectionWatchView,
} from "./connection-watches.js";
import { SubscriptionService } from "./service.js";
import { ROUTE_TEST_SPACING_MS } from "./test-spacing.js";
import { decideWatchInstructionsChange, getWatchInstructions } from "./watch-instructions.js";
import type { WatchOwnerSample } from "../watch/owner-sample.js";
import type { HostWatchAgent } from "./host-watch-agent.js";
import type { StoredWatch } from "../watch/definitions.js";
import type { PrivacyReviewRecord } from "@omnesis/types/privacy";
import type Database from "better-sqlite3";

type Db = Database.Database;

const NOW = 1_800_000_000_000;

/** A clock by default, or an item watch with document evidence. */
function compiledWatch(request: string, name: string, onItems = false): unknown {
  return {
    watch: {
      name,
      nl_query: request,
      firing_policy: "stays_active",
      nodes: onItems
        ? [
            {
              id: "tick",
              type: "source.document_item",
              filter: { source: "fictional", changes: ["added"] },
              output_map: {},
            },
          ]
        : [{ id: "tick", type: "source.time", recurring: "0 9 * * *", output_map: {} }],
      sink: { input: "tick", output_map: {} },
    },
  };
}

/** The definition store, in memory, with the methods the code under test calls. */
function memoryDefinitions() {
  const watches = new Map<string, StoredWatch>();
  return {
    watches,
    store: {
      put: (watch: StoredWatch) => void watches.set(watch.id, watch),
      get: (id: string) => watches.get(id) ?? null,
      list: () => [...watches.values()].reverse(),
      remove: (id: string) => watches.delete(id),
      findByRequestKey: (key: string) =>
        [...watches.values()].find((watch) => watch.requestKey === key) ?? null,
      setStatus: (id: string, status: StoredWatch["status"], note: string | null) => {
        const watch = watches.get(id);
        if (watch) watches.set(id, { ...watch, status, note });
      },
    },
  };
}

interface Harness {
  db: Db;
  subscriptions: SubscriptionService;
  anchors: WakeAnchors;
  service: ConnectionWatchService;
  definitions: ReturnType<typeof memoryDefinitions>;
  enabled: boolean;
  verdict: "allow" | "ask";
  now: number;
  /** Compiles wait on this when set, to stand in for a slow model. */
  compileGate: Promise<void> | null;
  /**
   * A stored watch's record is minted only once this settles, when set, as
   * minting waits on its writes and, for some connections, a policy review.
   */
  armGate: Promise<void> | null;
  compileCalls: number;
  compilingChanged: number;
  /** How often the subscription service said the watch approvals changed; the owner's surfaces hear "watches". */
  approvalsChanged: number;
  /** No model is assigned to compile. */
  noCompiler: boolean;
  /** How the next compiles end instead of compiling: a thrown fault or the model's deadline. */
  compileFailure?: "error" | "timed-out";
  /** Whether the gateway still starts compiles; false while it stops. */
  compilesOpen: boolean;
  /** The model ignores a withdrawal and finishes, as a single-shot call in flight does. */
  ignoresWithdrawal: boolean;
  /** Compiles that stopped because their request was withdrawn. */
  compilesStopped: number;
  compileRefusal?: string;
  firingEstimate?: NonNullable<import("@omnesis/watch").LoopBacktest["firingEstimate"]> | null;
  /** Watches the owner was told have nowhere to deliver. */
  noRoute: string[];
  /** The route tests sent, by watch. */
  routeTests: string[];
  /** What each privacy review of a watch was asked, in order. */
  reviews: Array<{ instructions?: unknown }>;
  /** The instruction changes the owner was told about. */
  instructionChanges: Array<{ watchId: string; changeId: string }>;
  /** Watches resumed from the journal's head, in order. */
  skippedToHead: string[];
  /** How often the owner's surfaces were told their decisions changed. */
  decisionsChanged: number;
}

function seedConnection(
  db: Db,
  grantId: string,
  name: string,
  rules: { watches?: boolean | "policy"; answer?: boolean } = {},
): ConnectionCaller {
  const principalId = `principal-${grantId}`;
  db.prepare(
    `INSERT INTO access_principals (id, name, kind, created_at, updated_at)
     VALUES (?, ?, 'interactive', ?, ?)`,
  ).run(principalId, name, NOW, NOW);
  db.prepare(
    `INSERT INTO access_grants (id, principal_id, name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(grantId, principalId, name, NOW, NOW);
  if (rules.answer ?? true) {
    db.prepare(
      `INSERT INTO access_grant_capabilities
         (grant_id, capability, source_mode, source_ids, release_mode, policy_family_id, watches)
       VALUES (?, 'answer', 'all', '[]', 'unreviewed', NULL, ?)`,
    ).run(grantId, rules.watches === "policy" ? "policy" : (rules.watches ?? true) ? "ask" : "off");
  }
  return { grantId, principalId, credentialId: `credential-${grantId}`, connectionName: name };
}

/**
 * Create a connection's watch and approve it as the owner would from the
 * portal: a connection's watch always waits for the owner.
 */
async function createApproved(
  h: Harness,
  caller: ConnectionCaller,
  input: Parameters<ConnectionWatchService["create"]>[1],
): Promise<ConnectionWatchView> {
  const view = await h.service.create(caller, input);
  h.db
    .prepare(
      "INSERT OR IGNORE INTO devices (id, name, kind, paired_at) VALUES ('device-owner', 'Owner phone', 'ios', 1)",
    )
    .run();
  for (const approval of h.subscriptions.listApprovals()) {
    if (approval.status !== "pending") continue;
    await h.subscriptions.resolveApproval(
      { deviceId: "device-owner", tokenId: null },
      approval.id,
      "approve",
    );
  }
  return h.service.get(caller, view.watchId);
}

function seedEndpoint(
  db: Db,
  input: { id: string; grantId: string; dialect: "mcp" | "chatgpt"; watchId?: string },
): void {
  db.prepare(
    `INSERT INTO mcp_event_subscriptions
       (id, access_grant_id, principal_id, credential_id, event_name, arguments_json, url,
        secret, dialect, start_sequence, verified_at, created_at, updated_at)
     VALUES (?, ?, 'principal', 'credential', 'omnesis.watch.fired', ?, 'https://hooks.example.com/in',
             'whsec_fictional', ?, 0, ?, ?, ?)`,
  ).run(
    input.id,
    input.grantId,
    JSON.stringify(input.watchId === undefined ? {} : { watchId: input.watchId }),
    input.dialect,
    NOW,
    NOW,
    NOW,
  );
}

function setup(
  options: {
    noRouteGraceMs?: number;
    ownerWatchSample?: (seq: number) => WatchOwnerSample | null;
    onItems?: boolean;
    firingFocus?: ConstructorParameters<typeof ConnectionWatchService>[0]["firingFocus"];
    compileLimits?: { perConnection?: number; total?: number };
  } = {},
): Harness {
  const db = new SqliteDatabase(":memory:");
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
  const definitions = memoryDefinitions();
  let sequence = 0;
  let watchSequence = 0;
  const harness = {
    db,
    definitions,
    enabled: true,
    verdict: "allow",
    now: NOW,
    compileGate: null,
    armGate: null,
    compileCalls: 0,
    noCompiler: false,
    compilesOpen: true,
    ignoresWithdrawal: false,
    compilesStopped: 0,
    firingEstimate: { perDay: 0, basis: "firings", samples: [] },
    noRoute: [] as string[],
    routeTests: [] as string[],
    reviews: [],
    instructionChanges: [],
    skippedToHead: [],
    decisionsChanged: 0,
    compilingChanged: 0,
    approvalsChanged: 0,
  } as Partial<Harness> as Harness;
  harness.subscriptions = new SubscriptionService({
    db,
    writeGate: directWriteGate(db),
    policyStore: {
      get: () =>
        Promise.resolve({
          policy: "# Fictional",
          generation: 1,
          digest: "a-fictional-digest",
          revision: "policy-a",
          updatedAt: 1,
          schema: null,
        }),
    },
    now: () => harness.now,
    id: () => `fictional-${++sequence}`,
    onApprovalsChanged: () => {
      harness.approvalsChanged += 1;
    },
    watchDestinationAwaitsOwner: (watchId) => harness.service.destinationAwaitsOwner(watchId),
    watchFiringEstimate: (watchId) => harness.service.ownerFiringEstimate(watchId),
    watchDestination: (watchId) => watchHookApprovalDestination(db, watchId, harness.now),
    watchInstructions: (watchId) => harness.service.instructionsForReview(watchId),
    isAskConnection: (grantId) => isAskConnection(db, grantId, harness.now),
    confirmWatchDestination: ({ watchId, askGrantId, actorTokenId }) =>
      Promise.resolve(
        confirmWatchHook(db, { watchId, askGrantId, actorTokenId, now: harness.now }) !== null,
      ),
    reviewWatchExistence: (input) => {
      harness.reviews.push(input);
      return Promise.resolve({
        decision: harness.verdict,
        review: {
          review: {
            recipeVersion: "privacy-reviewer-test",
            provider: "test",
            model: "test",
            confidence: 1,
            policyRevision: "policy-a",
            findings: [],
            rationale: "Synthetic policy decision.",
          },
        },
      } as never);
    },
  });
  const holdStore = {
    get: definitions.store.get,
    setStatus: definitions.store.setStatus,
  };
  const authoring: AuthorWatchDeps = {
    enabled: () => harness.enabled,
    definitions: definitions.store as unknown as AuthorWatchDeps["definitions"],
    inFlight: new InFlightRequests(),
    forget: () => {},
    journal: { head: () => 10 } as unknown as AuthorWatchDeps["journal"],
    // A real ontology, because installing a compiled watch validates it to
    // record what it reads. With no sources, nothing here is recorded.
    ontology: () =>
      Promise.resolve(
        Ontology.parse({ fingerprint: "fp", sources: [], analyticsTables: [], people: [] }),
      ),
    compile: async ({ request, observe, signal }) => {
      harness.compileCalls += 1;
      if (harness.noCompiler) return { status: "no-model" as const };
      // What a real compile tells its observer: its run, the prompt, then how it ended.
      observe?.begin(`run_fake_${harness.compileCalls}`);
      observe?.event({
        type: "agent.user.message",
        payload: { sessionId: "fake", userMessageId: "u1", text: request },
      });
      if (harness.compileGate) {
        const stopped =
          signal && !harness.ignoresWithdrawal
            ? new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()))
            : new Promise<void>(() => {});
        await Promise.race([harness.compileGate, stopped]);
      }
      if (signal?.aborted && !harness.ignoresWithdrawal) {
        harness.compilesStopped += 1;
        observe?.settled("withdrawn");
        return { status: "withdrawn" as const, compileRunId: null };
      }
      if (harness.compileFailure === "error") throw new Error("Fictional backend fault.");
      if (harness.compileFailure === "timed-out") {
        observe?.settled("timed_out");
        return { status: "timed-out" as const, compileRunId: null };
      }
      observe?.settled(harness.compileRefusal ? "refused" : "compiled");
      if (harness.compileRefusal)
        return {
          status: "refused" as const,
          reasons: [harness.compileRefusal],
          codes: ["unsupported_condition" as const],
          compileRunId: null,
        };
      return {
        status: "compiled" as const,
        document: compiledWatch(request, `connection-watch-${++watchSequence}`, options.onItems),
        diagnostics: [],
        backtest: harness.firingEstimate
          ? {
              watch: "planning",
              events: 100,
              days: 1,
              firings: 100,
              reachByNode: {},
              totalReaches: 0,
              firingEstimate: harness.firingEstimate,
            }
          : null,
        compileRunId: null,
      };
    },
    writes: { run: (fn) => fn() } as AuthorWatchDeps["writes"],
    setWakeAnchor: async (watchId, asker) => {
      if (harness.armGate) await harness.armGate;
      return harness.anchors.set(watchId, asker);
    },
  };
  harness.anchors = createWakeAnchors({
    db,
    subscriptions: () => harness.subscriptions,
    definition: definitions.store.get,
    hold: (watchId, note) => {
      holdUnarmed(holdStore, watchId, note);
      return Promise.resolve();
    },
    removeWatch: (watchId) => retireAuthoredWatch(authoring, watchId),
    now: () => harness.now,
  });
  harness.service = new ConnectionWatchService({
    ownerWatchSample: options.ownerWatchSample,
    firingFocus: options.firingFocus,
    db,
    writeGate: directWriteGate(db),
    subscriptions: () => harness.subscriptions,
    definitions: definitions.store as unknown as ConstructorParameters<
      typeof ConnectionWatchService
    >[0]["definitions"],
    authorWatch: (input) => authorWatch(authoring, input),
    retireWatch: (watchId) => retireAuthoredWatch(authoring, watchId),
    hold: (watchId, note) => {
      holdUnarmed(holdStore, watchId, note);
      return Promise.resolve();
    },
    onCreatedWithoutRoute: (watchId) => {
      harness.noRoute.push(watchId);
      return Promise.resolve();
    },
    ...(options.noRouteGraceMs === undefined ? {} : { noRouteGraceMs: options.noRouteGraceMs }),
    onInstructionsChangeRequested: (change) => {
      harness.instructionChanges.push(change);
      return Promise.resolve();
    },
    sendRouteTest: (input) => {
      harness.routeTests.push(input.watchId);
      return Promise.resolve([{ host: "hooks.example.com", delivered: true }]);
    },
    pauses: watchPauses({
      definitions: holdStore,
      writes: { run: (fn) => fn() },
      reactivate: () => {},
      skipToHead: (watchId) => harness.skippedToHead.push(watchId),
    }),
    onOwnerDecisionsChanged: () => {
      harness.decisionsChanged += 1;
    },
    onCompilingChanged: () => {
      harness.compilingChanged += 1;
    },
    ...(options.compileLimits ? { compileLimits: options.compileLimits } : {}),
    compiles: {
      get open() {
        return harness.compilesOpen;
      },
    },
    enabled: () => harness.enabled,
    now: () => harness.now,
  });
  return harness;
}

/** Fire a watch's anchor the way the wake port does, with the thread its delivery block names. */
async function fire(h: Harness, watchId: string, key: string, label?: string) {
  const anchor = h.anchors.anchorFor(watchId);
  if (!anchor) return { fired: false };
  const definition = h.definitions.watches.get(watchId);
  const declared = definition ? wakeDelivery(definition.dsl) : null;
  const thread = declared?.kind === "connection" ? declared.thread : null;
  return h.subscriptions.fireWatchV2Anchor({
    ...(thread === null ? {} : { thread }),
    subscriptionId: anchor.subscriptionId,
    revision: anchor.revision,
    eventKey: `${watchId}:${key}:sink:hash`,
    evidenceDocumentIds: [],
    observation: { reading: 42 },
    ...(label === undefined ? {} : { label }),
    firedAt: h.now,
  });
}

/** The status of a watch's record, whatever it is; `anchorFor` sees only a live one. */
function anchorStatus(h: Harness, watchId: string): string | undefined {
  return readAnchors(h.db).get(watchId)?.status;
}

/** The latest lifecycle event a watch's keeper was told. */
function lastLifecycle(h: Harness, watchId: string): Record<string, unknown> | undefined {
  const row = h.db
    .prepare<[string], { data_json: string }>(
      `SELECT data_json FROM mcp_events WHERE watch_id = ? AND event_name = 'omnesis.watch.lifecycle'
        ORDER BY sequence DESC LIMIT 1`,
    )
    .get(watchId);
  return row ? (JSON.parse(row.data_json) as Record<string, unknown>) : undefined;
}

function events(h: Harness, grantId: string) {
  return h.db
    .prepare<
      [string],
      { sequence: number; event_id: string; watch_id: string; firing_id: string; data_json: string }
    >(
      `SELECT sequence, event_id, watch_id, firing_id, data_json FROM mcp_events
        WHERE access_grant_id = ? AND firing_id IS NOT NULL ORDER BY sequence`,
    )
    .all(grantId);
}

function deliveries(h: Harness) {
  return h.db
    .prepare<
      [],
      {
        event_subscription_id: string;
        event_sequence: number | null;
        kind: string;
        webhook_id: string;
        control_json: string | null;
        status: string;
      }
    >(
      `SELECT event_subscription_id, event_sequence, kind, webhook_id, control_json, status
         FROM mcp_event_deliveries ORDER BY created_at, event_subscription_id, kind`,
    )
    .all();
}

const answerReview: PrivacyReviewRecord = {
  recipeVersion: "privacy-reviewer-v2",
  provider: "fictional-provider",
  model: "fictional-reviewer",
  confidence: 0.99,
  policyRevision: "policy-a",
  findings: [],
  rationale: "Allowed by the fictional policy fixture.",
};

/** An Answer task that has been released, as the Answer service leaves one. */
function releasedTask(
  h: Harness,
  input: { taskId: string; ownerId: string; workflowId: string; firingId?: string },
): void {
  const disclosureRevision =
    h.db
      .prepare<[string], { revision: number }>(
        "SELECT revision FROM answer_workflow_disclosure WHERE workflow_id = ?",
      )
      .get(input.workflowId)?.revision ?? 0;
  const task = beginAnswerTask(h.db, {
    ownerId: input.ownerId,
    workflowId: input.workflowId,
    clientRequestId: `request-${input.taskId}`,
    question: "What did the fictional readout say?",
    ...(input.firingId === undefined ? {} : { subscriptionFiringId: input.firingId }),
    ids: {
      workflowId: `unused-workflow-${input.taskId}`,
      conversationId: `conversation-${input.taskId}`,
      taskId: input.taskId,
    },
    now: h.now,
    workflowExpiresAt: h.now + 60_000,
  });
  completeAnswerTask(h.db, {
    taskId: task.taskId,
    ownerId: input.ownerId,
    review: answerReview,
    now: h.now,
    outcome: {
      kind: "release",
      releaseId: `release-${input.taskId}`,
      answer: "A wholly fictional readout landed.",
      citations: [],
      expectedDisclosureRevision: disclosureRevision,
    },
  });
}

function egressRows(h: Harness) {
  return h.db
    .prepare<[], { task_id: string; endpoint: string; subscription_firing_id: string | null }>(
      "SELECT task_id, endpoint, subscription_firing_id FROM answer_egress_events ORDER BY task_id",
    )
    .all();
}

describe("a connected app's watches", () => {
  let h: Harness;
  let maya: ConnectionCaller;
  let jamie: ConnectionCaller;

  beforeEach(() => {
    h = setup();
    maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
    jamie = seedConnection(h.db, "grant-jamie", "Jamie's assistant");
  });
  afterEach(() => h.db.close());

  it("creates a watch the owner approves, owned by the connection", async () => {
    const view = await createApproved(h, maya, {
      condition: "Tell me when the quarterly readout lands.",
      label: "Readout",
      idempotencyKey: "req-1",
    });

    expect(view).toMatchObject({
      condition: "Tell me when the quarterly readout lands.",
      label: "Readout",
      status: "active",
      firingCount: 0,
      lastFiredAt: null,
    });
    const record = h.db
      .prepare<[], { integration_device_id: string | null; access_grant_id: string | null }>(
        "SELECT integration_device_id, access_grant_id FROM subscriptions",
      )
      .get();
    expect(record).toEqual({ integration_device_id: null, access_grant_id: "grant-maya" });
    const grant = h.db
      .prepare<[], { access_grant_id: string | null }>(
        "SELECT access_grant_id FROM subscription_grants",
      )
      .get();
    expect(grant?.access_grant_id).toBe("grant-maya");
  });

  it("lists a watch waiting for the owner as pending approval, joined to its approval, and tells the owner's surfaces when it is asked for and decided", async () => {
    const before = h.approvalsChanged;
    const view = await h.service.create(maya, {
      condition: "Tell me when a fictional invoice arrives.",
      idempotencyKey: "req-pending",
    });
    expect(view.status).toBe("pending_approval");
    expect(h.approvalsChanged).toBeGreaterThan(before);
    const [approval] = h.subscriptions.listApprovals("pending");
    // What the apps read from the watch listing, and join on.
    expect(watchDisclosureSummaries(h.db).get(view.watchId)).toMatchObject({
      status: "pending_approval",
      subscriptionId: approval!.subscriptionId,
    });
    // Every compile of every connection is listed while it runs.
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    for (const [caller, key] of [
      [maya, "m-1"],
      [maya, "m-2"],
      [jamie, "j-1"],
    ] as const) {
      await h.service.start(
        caller,
        { condition: `A fictional ${key} arrives.`, idempotencyKey: key },
        10,
      );
    }
    expect(h.service.compiling().map((each) => [each.grantId, each.requestId])).toEqual([
      ["grant-maya", "m-1"],
      ["grant-maya", "m-2"],
      ["grant-jamie", "j-1"],
    ]);
    release();
    h.compileGate = null;

    const decided = h.approvalsChanged;
    h.db
      .prepare(
        "INSERT OR IGNORE INTO devices (id, name, kind, paired_at) VALUES ('device-owner', 'Owner phone', 'ios', 1)",
      )
      .run();
    await h.subscriptions.resolveApproval(
      { deviceId: "device-owner", tokenId: null },
      approval!.id,
      "approve",
    );
    expect(h.approvalsChanged).toBeGreaterThan(decided);
    expect(watchDisclosureSummaries(h.db).get(view.watchId)?.status).toBe("active");
    await vi.waitFor(() => expect(h.service.compiling()).toEqual([]));
  });

  it("leaves a watch waiting for the owner even where the policy would allow it, and across the operator-watch healer", async () => {
    // The privacy policy would allow it, but a connection's watch is the owner's to approve.
    h.verdict = "allow";
    const view = await h.service.create(maya, {
      condition: "Tell me when a fictional invoice arrives.",
      idempotencyKey: "req-1",
    });

    expect(view.status).toBe("pending_approval");
    // The healer self-approves only what the operator wrote. A connection's
    // request is nobody's agreement yet.
    await h.subscriptions.reapplyOperatorApprovals();
    expect(h.service.get(maya, view.watchId).status).toBe("pending_approval");
  });

  it("names the route a watch takes, and tells the owner once about one that runs with none", async () => {
    // A watch waiting for the owner has no firings to lose yet.
    const waiting = await h.service.create(maya, {
      condition: "A parcel ships.",
      idempotencyKey: "waiting",
    });
    expect(waiting.status).toBe("pending_approval");
    expect(h.noRoute).toEqual([]);

    // The privacy policy lets this one start at once, with nowhere to go.
    h.db
      .prepare(
        "UPDATE access_grant_capabilities SET watches = 'policy' WHERE grant_id = 'grant-maya'",
      )
      .run();
    h.verdict = "allow";
    const created = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    expect(created.status).toBe("active");
    expect(created.route).toEqual({ kind: "none" });
    await h.service.create(maya, { condition: "A readout lands.", idempotencyKey: "k" });
    expect(h.noRoute).toEqual([]);

    seedEndpoint(h.db, { id: "ep", grantId: "grant-maya", dialect: "mcp" });
    expect(h.service.get(maya, created.watchId).route).toEqual({
      kind: "webhook",
      host: "hooks.example.com",
      suspended: false,
    });
    h.db.prepare("UPDATE mcp_event_subscriptions SET suspended_at = ?").run(NOW);
    expect(h.service.get(maya, created.watchId).route).toMatchObject({ suspended: true });
  });

  it("sends a route test only where a route exists, for the connection and for the owner", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    expect(await h.service.testRoute(maya, view.watchId)).toEqual({
      route: { kind: "none" },
      results: [],
    });
    expect(h.routeTests).toEqual([]);

    seedEndpoint(h.db, { id: "ep", grantId: "grant-maya", dialect: "mcp" });
    expect((await h.service.testRoute(maya, view.watchId)).results).toEqual([
      { host: "hooks.example.com", delivered: true },
    ]);
    // Tests of one watch are spaced, whoever asks.
    await expect(h.service.ownerTestRoute(view.watchId)).rejects.toMatchObject({ code: "busy" });
    h.now += ROUTE_TEST_SPACING_MS;
    expect((await h.service.ownerTestRoute(view.watchId))?.results).toHaveLength(1);
    expect(h.routeTests).toEqual([view.watchId, view.watchId]);

    // A revoked connection's webhook gets no test, from the owner either.
    h.now += ROUTE_TEST_SPACING_MS;
    h.db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-maya'").run(h.now);
    expect((await h.service.ownerTestRoute(view.watchId))?.results).toEqual([]);
    expect(h.routeTests).toHaveLength(2);
    await expect(h.service.testRoute(jamie, view.watchId)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await h.service.ownerTestRoute("no-such-watch")).toBeNull();
  });

  it("shows the owner each firing's route and what became of it", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    expect(await fire(h, view.watchId, "1")).toEqual({ fired: true });
    seedEndpoint(h.db, { id: "ep", grantId: "grant-maya", dialect: "mcp" });
    h.now += 1_000;
    expect(await fire(h, view.watchId, "2")).toEqual({ fired: true });

    const delivery = h.service.ownerDelivery(view.watchId);
    expect(delivery?.route).toMatchObject({ kind: "webhook" });
    expect(delivery?.firings.map((firing) => firing.state)).toEqual(["sending", "no_route"]);
    expect(h.service.ownerDelivery("no-such-watch")).toBeNull();
  });

  it("converges a retried request on the watch it already made", async () => {
    const first = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    const again = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });

    expect(again.watchId).toBe(first.watchId);
    expect(h.service.list(maya)).toHaveLength(1);
  });

  it("keeps one connection's watches out of another's reach", async () => {
    const mine = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    // The same client-chosen key from another connection is a different request.
    const theirs = await createApproved(h, jamie, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });

    expect(theirs.watchId).not.toBe(mine.watchId);
    expect(h.service.list(maya).map((watch) => watch.watchId)).toEqual([mine.watchId]);
    expect(h.service.list(jamie).map((watch) => watch.watchId)).toEqual([theirs.watchId]);
    expect(() => h.service.get(jamie, mine.watchId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    await expect(h.service.setPaused(jamie, mine.watchId, true)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(h.service.delete(jamie, mine.watchId)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(h.service.get(maya, mine.watchId).status).toBe("active");
  });

  it("pauses and resumes the watch itself, which the owner's surfaces read", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });

    expect((await h.service.setPaused(maya, view.watchId, true)).status).toBe("paused");
    expect(h.definitions.watches.get(view.watchId)).toMatchObject({
      status: "paused",
      note: PAUSED_BY_AGENT,
    });
    // The record carries the pause too, so a gateway that reads it from the
    // record alone still sees it.
    expect(anchorStatus(h, view.watchId)).toBe("paused");
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      state: "paused",
      reason: "Paused at the agent's request.",
    });

    expect((await h.service.setPaused(maya, view.watchId, false)).status).toBe("active");
    expect(h.definitions.watches.get(view.watchId)).toMatchObject({ status: "active", note: null });
    expect(anchorStatus(h, view.watchId)).toBe("active");
    // Resumed from now: what arrived while it was paused is passed over.
    expect(h.skippedToHead).toEqual([view.watchId]);
    expect(lastLifecycle(h, view.watchId)).toMatchObject({ state: "approved" });
    expect(lastLifecycle(h, view.watchId)).not.toHaveProperty("reason");
  });

  it("never lets an agent resume a watch its owner paused", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    await h.service.setPaused(maya, view.watchId, true);
    // The owner pausing a watch its agent paused takes the pause over.
    h.definitions.store.setStatus(view.watchId, "paused", PAUSED_BY_OWNER);
    await h.service.ownerChanged(view.watchId, "paused");

    expect(h.service.get(maya, view.watchId)).toMatchObject({
      status: "held",
      heldReason: "The user paused it in Omnesis; only they can resume it.",
    });
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      state: "paused",
      reason: "The owner paused it.",
    });
    await expect(h.service.setPaused(maya, view.watchId, false)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(h.definitions.watches.get(view.watchId)?.status).toBe("paused");
    expect(h.skippedToHead).toEqual([]);
  });

  it("copies a pause an older gateway kept on the record onto the watch, keeping the record's", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    h.db.prepare("UPDATE subscriptions SET status = 'paused'").run();
    expect(h.service.get(maya, view.watchId).status).toBe("paused");

    await h.service.sweepRevokedConnections();

    expect(h.definitions.watches.get(view.watchId)).toMatchObject({
      status: "paused",
      note: PAUSED_BY_AGENT,
    });
    // Kept, so a rollback to that gateway still finds the agent's pause.
    expect(anchorStatus(h, view.watchId)).toBe("paused");
    expect(h.service.get(maya, view.watchId).status).toBe("paused");
    // A second pass finds nothing more to do.
    await h.service.sweepRevokedConnections();
    expect(anchorStatus(h, view.watchId)).toBe("paused");

    expect((await h.service.setPaused(maya, view.watchId, false)).status).toBe("active");
    expect(anchorStatus(h, view.watchId)).toBe("active");
    expect(h.definitions.watches.get(view.watchId)?.status).toBe("active");
  });

  it("lifts the record's pause only when the owner resumes the watch", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    h.db.prepare("UPDATE subscriptions SET status = 'paused'").run();

    // Deciding a change of instructions, or a pause, is not a resume.
    await h.service.ownerChanged(view.watchId, "instructions");
    expect(anchorStatus(h, view.watchId)).toBe("paused");
    await h.service.ownerChanged(view.watchId, "paused");
    expect(anchorStatus(h, view.watchId)).toBe("paused");

    await h.service.ownerChanged(view.watchId, "resumed");

    expect(anchorStatus(h, view.watchId)).toBe("active");
    expect(h.service.get(maya, view.watchId).status).toBe("active");
  });

  it("keeps the agent's pause on the record when the owner takes it over, until the owner resumes", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    await h.service.setPaused(maya, view.watchId, true);
    h.definitions.store.setStatus(view.watchId, "paused", PAUSED_BY_OWNER);
    await h.service.ownerChanged(view.watchId, "paused");
    expect(anchorStatus(h, view.watchId)).toBe("paused");
    expect(h.service.get(maya, view.watchId).status).toBe("held");

    h.definitions.store.setStatus(view.watchId, "active", null);
    await h.service.ownerChanged(view.watchId, "resumed");

    expect(anchorStatus(h, view.watchId)).toBe("active");
    expect(h.service.get(maya, view.watchId).status).toBe("active");
  });

  it("refuses to answer about a firing while its watch is paused", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    await fire(h, view.watchId, "1");
    const [event] = events(h, "grant-maya");
    expect(() => h.service.authorizeFiringAnswer(maya, event!.firing_id)).not.toThrow();
    await h.service.setPaused(maya, view.watchId, true);
    expect(() => h.service.authorizeFiringAnswer(maya, event!.firing_id)).toThrow(
      expect.objectContaining({ code: "unavailable" }),
    );
    await h.service.setPaused(maya, view.watchId, false);
    expect(() => h.service.authorizeFiringAnswer(maya, event!.firing_id)).not.toThrow();
  });

  it("deletes a watch: its record is revoked and its definition removed", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });

    await h.service.delete(maya, view.watchId);

    expect(h.definitions.watches.has(view.watchId)).toBe(false);
    expect(h.service.list(maya)).toEqual([]);
    const status = h.db
      .prepare<[], { status: string }>("SELECT status FROM subscriptions")
      .get()?.status;
    expect(status).toBe("revoked");
  });

  it("refuses a connection more watches than the limit, but not a retry of one it has", async () => {
    for (let i = 0; i < MAX_CONNECTION_WATCHES; i += 1) {
      await h.service.create(maya, { condition: `Readout ${i} lands.`, idempotencyKey: `k-${i}` });
    }

    await expect(
      h.service.create(maya, { condition: "One more.", idempotencyKey: "k-over" }),
    ).rejects.toMatchObject({ code: "limit" });
    await expect(
      h.service.create(maya, { condition: "Readout 0 lands.", idempotencyKey: "k-0" }),
    ).resolves.toMatchObject({ condition: "Readout 0 lands." });
  });

  it("is unavailable while Watches is off, and to a connection without Watches and Answer", async () => {
    const noAnswer = seedConnection(h.db, "grant-david", "David's assistant", { answer: false });
    await expect(
      h.service.create(noAnswer, { condition: "A readout lands.", idempotencyKey: "k" }),
    ).rejects.toMatchObject({ code: "unavailable" });

    h.enabled = false;
    expect(() => h.service.list(maya)).toThrow(ConnectionWatchError);
    await expect(
      h.service.create(maya, { condition: "A readout lands.", idempotencyKey: "k" }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("writes a firing to the connection's event log and queues it to each endpoint that wants it", async () => {
    const view = await createApproved(h, maya, {
      condition: "Tell me when the readout lands.",
      label: "Readout",
      idempotencyKey: "k",
    });
    const other = await createApproved(h, maya, {
      condition: "Tell me when a parcel ships.",
      idempotencyKey: "k-2",
    });
    seedEndpoint(h.db, { id: "ep-all-mcp", grantId: "grant-maya", dialect: "mcp" });
    seedEndpoint(h.db, { id: "ep-all-chatgpt", grantId: "grant-maya", dialect: "chatgpt" });
    seedEndpoint(h.db, {
      id: "ep-other-watch",
      grantId: "grant-maya",
      dialect: "mcp",
      watchId: other.watchId,
    });
    seedEndpoint(h.db, { id: "ep-ended", grantId: "grant-maya", dialect: "mcp" });
    h.db
      .prepare("UPDATE mcp_event_subscriptions SET terminated_at = 1 WHERE id = 'ep-ended'")
      .run();
    seedEndpoint(h.db, { id: "ep-lapsed", grantId: "grant-maya", dialect: "mcp" });
    h.db
      .prepare("UPDATE mcp_event_subscriptions SET refresh_before = ? WHERE id = 'ep-lapsed'")
      .run(NOW - 1);
    seedEndpoint(h.db, { id: "ep-jamie", grantId: "grant-jamie", dialect: "mcp" });

    expect(await fire(h, view.watchId, "1", "Readout")).toEqual({ fired: true });

    const [event] = events(h, "grant-maya");
    expect(event?.watch_id).toBe(view.watchId);
    expect(event?.event_id).toMatch(/^evt_[A-Za-z0-9_-]+$/);
    expect(JSON.parse(event!.data_json)).toEqual({
      watchId: view.watchId,
      firingId: event!.firing_id,
      firedAt: new Date(NOW).toISOString(),
      condition: "Tell me when the readout lands.",
      label: "Readout",
      matchCount: 0,
    });
    expect(events(h, "grant-jamie")).toEqual([]);
    const queued = deliveries(h);
    expect(queued.map((row) => row.event_subscription_id).sort()).toEqual([
      "ep-all-chatgpt",
      "ep-all-mcp",
    ]);
    expect(queued.every((row) => row.kind === "event" && row.status === "pending")).toBe(true);
    expect(queued.find((row) => row.event_subscription_id === "ep-all-chatgpt")?.webhook_id).toBe(
      event!.event_id,
    );
    expect(queued.find((row) => row.event_subscription_id === "ep-all-mcp")?.webhook_id).toMatch(
      /^msg_/,
    );
    // No device outbox row for a connection's firing.
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM subscription_deliveries").get()).toEqual({
      n: 0,
    });
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      firingCount: 1,
      lastFiredAt: new Date(NOW).toISOString(),
    });
    // A replay of the same firing writes nothing more.
    expect(await fire(h, view.watchId, "1", "Readout")).toEqual({ fired: false });
    expect(events(h, "grant-maya")).toHaveLength(1);
  });

  it("focuses Answer on the approved item and rechecks authority after reading it", async () => {
    const ref = { id: "m2", docId: "d1", at: "2027-02-01T12:00:00Z" };
    const refs = vi.fn(() => [ref]);
    const item = { ...ref, author: "Jamie", excerpt: "Join at noon." };
    const read = vi.fn(() => [item]);
    const fixture = setup({ onItems: true, firingFocus: { refs, read } });
    try {
      const service = fixture.service;
      const owner = seedConnection(fixture.db, "grant-focus", "Project assistant");
      const view = await createApproved(fixture, owner, {
        condition: "New update",
        idempotencyKey: "update",
      });
      const anchor = fixture.anchors.anchorFor(view.watchId)!;
      fixture.db
        .prepare(
          `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES ('d1','fictional','fictional:team','update','Team','Join at noon.','hash',?,?,?,?)`,
        )
        .run(ref.at, ref.at, ref.at, ref.at);
      const eventKey = `${view.watchId}:12:tick:k:0`;
      await fixture.subscriptions.fireWatchV2Anchor({
        subscriptionId: anchor.subscriptionId,
        revision: anchor.revision,
        eventKey,
        evidenceDocumentIds: ["d1"],
        firedAt: NOW,
      });
      const firingId = events(fixture, "grant-focus")[0]!.firing_id;
      await expect(service.prepareFiringAnswer(jamie, firingId)).rejects.toThrow(/No such/);
      expect(refs).not.toHaveBeenCalled();
      expect(await service.prepareFiringAnswer(owner, firingId)).toMatchObject({
        answerEvidence: {
          matchedItems: [{ author: item.author, excerpt: item.excerpt, at: ref.at, docId: "d1" }],
        },
      });
      expect(refs).toHaveBeenCalledWith(view.watchId, eventKey);
      expect(read).toHaveBeenCalledWith([ref], { originalDocumentOnly: true });
      refs.mockReturnValueOnce([{ ...ref, docId: "d2" }]);
      await expect(service.prepareFiringAnswer(owner, firingId)).rejects.toThrow(/no longer/);
      expect(read).toHaveBeenCalledTimes(1);
      read.mockReturnValueOnce([{ ...item, excerpt: "" }]);
      await expect(service.prepareFiringAnswer(owner, firingId)).rejects.toThrow(/no longer/);
      read.mockImplementationOnce(() => {
        fixture.db.prepare("DELETE FROM documents WHERE id='d1'").run();
        return [item];
      });
      await expect(service.prepareFiringAnswer(owner, firingId)).rejects.toThrow(/no longer/);
    } finally {
      fixture.db.close();
    }
  });

  it("authorizes an Answer about a firing only for the connection that owns it", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    await fire(h, view.watchId, "1");
    const firingId = events(h, "grant-maya")[0]!.firing_id;

    const authority = h.service.authorizeFiringAnswer(maya, firingId);
    expect(authority).toMatchObject({
      ownerId: "access-grant:grant-maya",
      watchId: view.watchId,
      evidence: {
        kind: "observation",
        firingEvidence: {
          kind: "watch-v2",
          conditionSummary: "A readout lands.",
          firedAt: NOW,
          observation: { reading: 42 },
        },
      },
    });
    expect(() => h.service.authorizeFiringAnswer(jamie, firingId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(() => h.service.authorizeFiringAnswer(maya, "sf_unknown")).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );

    await h.service.setPaused(maya, view.watchId, true);
    expect(() => h.service.authorizeFiringAnswer(maya, firingId)).toThrow(
      expect.objectContaining({ code: "unavailable" }),
    );
  });

  it("refuses firings and answers the moment access is revoked, and the sweep retires the rest", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    const kept = await createApproved(h, jamie, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    seedEndpoint(h.db, { id: "ep-mcp", grantId: "grant-maya", dialect: "mcp" });
    seedEndpoint(h.db, { id: "ep-chatgpt", grantId: "grant-maya", dialect: "chatgpt" });
    seedEndpoint(h.db, { id: "ep-jamie", grantId: "grant-jamie", dialect: "mcp" });
    await fire(h, view.watchId, "1");
    const firingId = events(h, "grant-maya")[0]!.firing_id;

    h.db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-maya'").run(NOW);

    // Fail-closed at use, before any sweep has run.
    expect(await fire(h, view.watchId, "2")).toEqual({ fired: false });
    expect(events(h, "grant-maya")).toHaveLength(1);
    expect(() => h.service.authorizeFiringAnswer(maya, firingId)).toThrow(
      expect.objectContaining({ code: "unavailable" }),
    );

    expect(await h.service.sweepRevokedConnections()).toBe(3);

    const record = h.db
      .prepare<[string], { status: string; revoked_reason: string | null }>(
        "SELECT status, revoked_reason FROM subscriptions WHERE access_grant_id = ?",
      )
      .get("grant-maya");
    expect(record).toEqual({ status: "revoked", revoked_reason: CONNECTION_REVOKED_REASON });
    expect(h.definitions.watches.has(view.watchId)).toBe(false);
    const endpoints = h.db
      .prepare<[], { id: string; terminated_reason: string | null }>(
        "SELECT id, terminated_reason FROM mcp_event_subscriptions ORDER BY id",
      )
      .all();
    expect(endpoints).toEqual([
      { id: "ep-chatgpt", terminated_reason: "access revoked" },
      { id: "ep-jamie", terminated_reason: null },
      { id: "ep-mcp", terminated_reason: "access revoked" },
    ]);
    const rows = deliveries(h);
    // The event queued before revocation is cancelled on both endpoints.
    expect(rows.filter((row) => row.kind === "event").map((row) => row.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    // Only the standard MCP webhook is told it is over.
    const terminated = rows.filter((row) => row.kind === "terminated");
    expect(terminated).toHaveLength(1);
    expect(terminated[0]).toMatchObject({ event_subscription_id: "ep-mcp", status: "pending" });
    expect(terminated[0]!.webhook_id).toMatch(/^msg_terminated_/);
    expect(JSON.parse(terminated[0]!.control_json!)).toEqual({
      type: "terminated",
      error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } },
    });
    // The other connection is untouched, and a second pass finds nothing.
    expect(h.service.get(jamie, kept.watchId).status).toBe("active");
    expect(await h.service.sweepRevokedConnections()).toBe(0);
  });

  it("holds the watches of a connection whose watches are turned off, and resumes them once they are on", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    seedEndpoint(h.db, { id: "ep-mcp", grantId: "grant-maya", dialect: "mcp" });
    const setWatches = (mode: "off" | "ask") =>
      h.db
        .prepare(
          "UPDATE access_grant_capabilities SET watches = ? WHERE grant_id = 'grant-maya' AND capability = 'answer'",
        )
        .run(mode);
    setWatches("off");

    // Refused at use, before any sweep has run.
    expect(await fire(h, view.watchId, "1")).toEqual({ fired: false });
    // The sweep retires nothing: the grant stands, and the operator may give
    // the access back.
    expect(await h.service.sweepRevokedConnections()).toBe(0);
    expect(
      h.db
        .prepare<[], { status: string; revoked_reason: string | null }>(
          "SELECT status, revoked_reason FROM subscriptions",
        )
        .get(),
    ).toEqual({ status: "active", revoked_reason: null });
    expect(
      h.db
        .prepare<[], { terminated_at: number | null }>(
          "SELECT terminated_at FROM mcp_event_subscriptions WHERE id = 'ep-mcp'",
        )
        .get(),
    ).toEqual({ terminated_at: null });
    expect(deliveries(h).filter((row) => row.kind === "terminated")).toEqual([]);
    // The watch is held with the note that says how to bring it back, and the
    // connection reads a fixed sentence rather than that note.
    expect(h.definitions.watches.get(view.watchId)).toMatchObject({
      status: "paused",
      note: ANCHOR_CONNECTION_GONE_NOTE,
    });
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      status: "held",
      heldReason:
        "Watches are off for its connection or its agent, or it lost Answer access; it resumes once they are on again.",
    });
    await expect(h.service.setPaused(maya, view.watchId, false)).rejects.toMatchObject({
      code: "unavailable",
    });

    // The operator turns watches back on; the next pass resumes the watch
    // without the connection asking.
    setWatches("ask");
    expect(await h.service.sweepRevokedConnections()).toBe(0);
    expect(h.definitions.watches.get(view.watchId)).toMatchObject({
      status: "active",
      note: null,
    });
    expect(h.service.get(maya, view.watchId).status).toBe("active");
    expect(await fire(h, view.watchId, "2")).toEqual({ fired: true });
    expect(await h.service.sweepRevokedConnections()).toBe(0);
    expect(h.definitions.watches.get(view.watchId)?.status).toBe("active");
  });

  it("lets a connection resume a held watch itself once its watches are on again", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    const setWatches = (mode: "off" | "policy") =>
      h.db
        .prepare(
          "UPDATE access_grant_capabilities SET watches = ? WHERE grant_id = 'grant-maya' AND capability = 'answer'",
        )
        .run(mode);
    setWatches("off");
    await h.service.sweepRevokedConnections();
    expect(h.definitions.watches.get(view.watchId)?.status).toBe("paused");

    setWatches("policy");
    expect((await h.service.setPaused(maya, view.watchId, false)).status).toBe("active");
    expect(h.definitions.watches.get(view.watchId)).toMatchObject({ status: "active", note: null });
    expect(await fire(h, view.watchId, "2")).toEqual({ fired: true });
  });

  it("does not resume a watch the connection or the operator paused for another reason", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    h.definitions.store.setStatus(view.watchId, "paused", "Paused by the operator.");
    expect(await h.service.sweepRevokedConnections()).toBe(0);
    expect(h.definitions.watches.get(view.watchId)?.status).toBe("paused");
  });

  it("retires everything a connection held once its grant expires", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    seedEndpoint(h.db, { id: "ep-chatgpt", grantId: "grant-maya", dialect: "chatgpt" });
    h.db.prepare("UPDATE access_grants SET expires_at = ? WHERE id = 'grant-maya'").run(NOW);

    expect(await h.service.sweepRevokedConnections()).toBe(2);
    expect(h.definitions.watches.has(view.watchId)).toBe(false);
    expect(
      h.db
        .prepare<[], { terminated_reason: string | null }>(
          "SELECT terminated_reason FROM mcp_event_subscriptions",
        )
        .get(),
    ).toEqual({ terminated_reason: "access revoked" });
  });

  it("tells a connection why a watch is held in fixed sentences, never its note", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    const held = (note: string) => {
      h.definitions.store.setStatus(view.watchId, "paused", note);
      return h.service.get(maya, view.watchId);
    };

    expect(held(driftNote("unknown-field:fictional_metric"))).toEqual(
      expect.objectContaining({
        status: "held",
        heldReason:
          "Omnesis paused it because the data it reads changed shape; the user can resume it in Omnesis.",
      }),
    );
    const failed = held(nodeFailedNote("fictional-node", "timeout"));
    expect(failed.heldReason).toBe("Omnesis paused it.");
    expect(JSON.stringify(failed)).not.toContain("fictional-node");
    expect(held("held by an operator").heldReason).toBe(
      "The user paused it in Omnesis; only they can resume it.",
    );
  });

  it("counts only the watches that still stand against the limit", async () => {
    const made = [];
    for (let i = 0; i < MAX_CONNECTION_WATCHES; i += 1) {
      made.push(
        await h.service.create(maya, {
          condition: `Readout ${i} lands.`,
          idempotencyKey: `k-${i}`,
        }),
      );
    }
    await expect(
      h.service.create(maya, { condition: "One more.", idempotencyKey: "k-over" }),
    ).rejects.toMatchObject({ code: "limit" });

    // A watch that has finished no longer counts.
    h.definitions.store.setStatus(made[0]!.watchId, "retired", null);
    await expect(
      h.service.create(maya, { condition: "One more.", idempotencyKey: "k-over" }),
    ).resolves.toMatchObject({ condition: "One more." });
  });

  it("answers that a slow compile is still running, and lets retries join it instead of compiling again", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const request = { condition: "A fictional invoice arrives.", idempotencyKey: "first" };

    const first = await h.service.start(maya, request, 10);
    expect(first).toMatchObject({ status: "compiling", requestId: "first" });
    // The same request, and the same sentence under a new id, join the running compile.
    expect(await h.service.start(maya, request, 10)).toMatchObject({
      status: "compiling",
      requestId: "first",
    });
    expect(
      await h.service.start(
        maya,
        { condition: " a fictional invoice ARRIVES. ", idempotencyKey: "second" },
        10,
      ),
    ).toMatchObject({ status: "compiling", requestId: "first" });
    expect(h.compileCalls).toBe(1);

    release();
    const ready = await h.service.start(maya, request, 1_000);
    expect(ready).toMatchObject({
      status: "ready",
      watch: { condition: "A fictional invoice arrives." },
    });
    expect(h.compileCalls).toBe(1);
    expect(h.service.list(maya)).toHaveLength(1);
  });

  it("answers within a few seconds while a compile runs, which usually takes minutes", () => {
    expect(CREATE_WAIT_MS).toBeLessThanOrEqual(5_000);
  });

  it("compiles several requests of one connection at once and queues the rest in order", async () => {
    h.db.close();
    h = setup({ compileLimits: { perConnection: 2, total: 3 } });
    maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
    jamie = seedConnection(h.db, "grant-jamie", "Jamie's assistant");
    const queued = h;
    let release!: () => void;
    queued.compileGate = new Promise((resolve) => (release = resolve));
    const conditions = [
      "A fictional invoice arrives.",
      "A fictional parcel arrives.",
      "A fictional receipt arrives.",
      "A fictional ticket arrives.",
    ];
    const started = [];
    for (const [index, condition] of conditions.entries()) {
      started.push(
        await queued.service.start(maya, { condition, idempotencyKey: `k-${index}` }, 10),
      );
    }
    // Two compile; the third and fourth wait, in the order they were asked.
    expect(started.map((each) => each.status)).toEqual([
      "compiling",
      "compiling",
      "compiling",
      "compiling",
    ]);
    expect(started[0]).not.toHaveProperty("queuedAhead");
    expect(started[1]).not.toHaveProperty("queuedAhead");
    expect(started[2]).toMatchObject({ queuedAhead: 0 });
    expect(started[3]).toMatchObject({ queuedAhead: 1 });
    expect(queued.compileCalls).toBe(2);
    const ids = started.map((each) => (each.status === "compiling" ? each.watchId : ""));
    expect(queued.service.read(maya, ids[3]!)).toMatchObject({
      status: "compiling",
      queuedAhead: 1,
    });
    expect(queued.service.compiling().map((each) => each.queuedAhead)).toEqual([
      undefined,
      undefined,
      0,
      1,
    ]);
    // The live view of a waiting request says so, and has nothing in it yet.
    expect(queued.service.liveCompiles.read(ids[2]!)).toMatchObject({
      state: "compiling",
      queuedAhead: 0,
      entries: [],
    });
    // Another connection's request starts in the slot left in total.
    const other = await queued.service.start(
      jamie,
      { condition: "A fictional parcel arrives.", idempotencyKey: "jamie" },
      10,
    );
    expect(other).not.toHaveProperty("queuedAhead");
    expect(queued.compileCalls).toBe(3);

    release();
    queued.compileGate = null;
    await vi.waitFor(() => expect(queued.service.list(maya)).toHaveLength(4));
    expect(
      queued.service
        .list(maya)
        .map((watch) => watch.condition)
        .sort(),
    ).toEqual([...conditions].sort());
    expect(queued.service.compiling()).toEqual([]);
    expect(queued.service.liveCompiles.read(ids[3]!)).not.toHaveProperty("queuedAhead");
    expect(queued.compilingChanged).toBeGreaterThan(0);
  });

  it("drops a waiting request its connection deletes, and starts the next in its place", async () => {
    h.db.close();
    h = setup({ compileLimits: { perConnection: 1, total: 1 } });
    maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
    jamie = seedConnection(h.db, "grant-jamie", "Jamie's assistant");
    const queued = h;
    let release!: () => void;
    queued.compileGate = new Promise((resolve) => (release = resolve));
    const running = await queued.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "running" },
      10,
    );
    const unwanted = await queued.service.start(
      maya,
      { condition: "A fictional parcel arrives.", idempotencyKey: "unwanted" },
      10,
    );
    const next = await queued.service.start(
      maya,
      { condition: "A fictional receipt arrives.", idempotencyKey: "next" },
      10,
    );
    if (unwanted.status !== "compiling" || next.status !== "compiling")
      throw new Error("expected compiling");
    expect(unwanted.queuedAhead).toBe(0);
    expect(next.queuedAhead).toBe(1);
    await queued.service.delete(maya, unwanted.watchId);
    expect(lastLifecycle(queued, unwanted.watchId)).toMatchObject({ state: "ended" });
    expect(queued.service.read(maya, next.watchId)).toMatchObject({ queuedAhead: 0 });

    release();
    queued.compileGate = null;
    await vi.waitFor(() => expect(queued.service.list(maya)).toHaveLength(2));
    expect(queued.compileCalls).toBe(2);
    expect(running.status).toBe("compiling");
    expect(
      queued.service
        .list(maya)
        .map((watch) => watch.condition)
        .sort(),
    ).toEqual(["A fictional invoice arrives.", "A fictional receipt arrives."]);
  });

  it("reads a request still compiling, then the watch it became, by the id it answered with", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      {
        condition: "A fictional invoice arrives.",
        label: "Invoices",
        purpose: "File invoices as they come.",
        instructions: "  Add each invoice to the ledger.  ",
        prefer: "fresh_run",
        idempotencyKey: "slow",
      },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    // While it compiles, the watch reads back what was asked and a route still to come.
    expect(h.service.read(maya, started.watchId)).toMatchObject({
      watchId: started.watchId,
      status: "compiling",
      condition: "A fictional invoice arrives.",
      label: "Invoices",
      purpose: "File invoices as they come.",
      instructions: "Add each invoice to the ledger.",
      prefer: "fresh_run",
      firingCount: 0,
      route: { kind: "pending" },
    });
    expect(h.service.listAll(maya)).toEqual([
      expect.objectContaining({ watchId: started.watchId, status: "compiling" }),
    ]);
    // Nobody else reads it.
    expect(() => h.service.read(jamie, started.watchId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    const requestedAt = h.service.read(maya, started.watchId).createdAt;
    expect(requestedAt).toBe(new Date(h.now).toISOString());

    // The compile takes minutes; the watch stays dated by the request.
    h.now += 5 * 60_000;
    release();
    await vi.waitFor(() =>
      expect(h.service.read(maya, started.watchId).status).toBe("pending_approval"),
    );
    expect(h.service.read(maya, started.watchId).createdAt).toBe(requestedAt);
    expect(h.service.listAll(maya)).toEqual([
      expect.objectContaining({ watchId: started.watchId, status: "pending_approval" }),
    ]);
  });

  it("reads a stored watch as compiling until its record is minted, never as held", async () => {
    let release!: () => void;
    h.armGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "arming" },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected the create to be in flight");
    // The compile is done and the watch stored; its record waits on its review.
    await vi.waitFor(() => expect(h.definitions.watches.has(started.watchId)).toBe(true));
    expect(anchorStatus(h, started.watchId)).toBeUndefined();
    expect(h.service.read(maya, started.watchId)).toMatchObject({
      watchId: started.watchId,
      status: "compiling",
    });
    expect(h.service.listAll(maya)).toEqual([
      expect.objectContaining({ watchId: started.watchId, status: "compiling" }),
    ]);

    release();
    await vi.waitFor(() =>
      expect(h.service.read(maya, started.watchId).status).toBe("pending_approval"),
    );
    expect(h.service.listAll(maya)).toEqual([
      expect.objectContaining({ watchId: started.watchId, status: "pending_approval" }),
    ]);
  });

  it("shows the owner a request while it compiles, live, until it is a watch", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      {
        condition: "A fictional invoice arrives.",
        label: "Invoices",
        instructions: "Add each invoice to the ledger.",
        idempotencyKey: "live",
      },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    // The compiling list names the id the watch will keep.
    expect(h.service.compiling()).toEqual([
      expect.objectContaining({ requestId: "live", watchId: started.watchId }),
    ]);
    expect(h.service.ownerCompiling(started.watchId)).toMatchObject({
      id: started.watchId,
      name: "Invoices",
      status: "compiling",
      addedAt: new Date(h.now).toISOString(),
      condition: "A fictional invoice arrives.",
      instructions: "Add each invoice to the ledger.",
      requestId: "live",
      externalAgent: expect.objectContaining({ displayName: expect.any(String) }),
      compile: { runId: "run_fake_1", startedAt: h.now },
    });
    const heard: string[] = [];
    h.service.liveCompiles.subscribe(started.watchId, (signal) =>
      heard.push(
        signal.kind === "done"
          ? `done:${signal.done.watchStatus}`
          : signal.kind === "entry"
            ? signal.entry.kind
            : `queue:${signal.queuedAhead}`,
      ),
    );
    expect(h.service.liveCompiles.read(started.watchId)?.entries).toEqual([
      expect.objectContaining({ seq: 1, kind: "request", text: "A fictional invoice arrives." }),
    ]);

    release();
    await vi.waitFor(() => expect(heard).toEqual(["done:pending_approval"]));
    expect(h.service.liveCompiles.read(started.watchId)).toMatchObject({
      state: "done",
      outcome: "compiled",
      watchStatus: "pending_approval",
    });
    // A watch now: the owner reads the watch itself, not the request.
    expect(h.service.ownerCompiling(started.watchId)).toBeNull();
  });

  it("ends the live view of a request refused while compiling with its refusal", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    h.compileRefusal = "A fictional compiler explanation that stays private.";
    const started = await h.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "live-refused" },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    release();
    await vi.waitFor(() =>
      expect(h.service.liveCompiles.read(started.watchId)).toMatchObject({
        state: "done",
        outcome: "refused",
        watchStatus: "refused",
      }),
    );
    expect(h.service.ownerCompiling(started.watchId)).toMatchObject({
      status: "refused",
      refusedReason: expect.any(String),
    });
  });

  it("reads a request refused while compiling as refused, with its reason", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    h.compileRefusal = "A fictional compiler explanation that stays private.";
    const started = await h.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "refused" },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    release();
    await vi.waitFor(() => expect(h.service.read(maya, started.watchId).status).toBe("refused"));
    const refused = h.service.read(maya, started.watchId);
    expect(refused).toMatchObject({ status: "refused", refusedReason: expect.any(String) });
    expect(JSON.stringify(refused)).not.toContain(h.compileRefusal);
    expect(h.service.listAll(maya)).toEqual([
      expect.objectContaining({ watchId: started.watchId, status: "refused" }),
    ]);
  });

  it("reads a request a restart cut short as refused, saying to create a new one", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "cut-short" },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    // A gateway started afresh over the same database knows no compile.
    const restarted = new ConnectionWatchService({
      ...(h.service as unknown as { deps: ConstructorParameters<typeof ConnectionWatchService>[0] })
        .deps,
    });
    expect(restarted.read(maya, started.watchId)).toMatchObject({
      status: "refused",
      refusedReason: expect.stringContaining("restarted before this watch finished compiling"),
    });
    release();
  });

  it("deletes a request still compiling: what it makes is removed, and another can start at once", async () => {
    // A model call that cannot be stopped finishes, and its watch is removed.
    h.ignoresWithdrawal = true;
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "unwanted" },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    await h.service.delete(maya, started.watchId);
    expect(lastLifecycle(h, started.watchId)).toMatchObject({ state: "ended" });
    expect(() => h.service.read(maya, started.watchId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );

    const wanted = await h.service.start(
      maya,
      { condition: "A fictional parcel arrives.", idempotencyKey: "wanted" },
      10,
    );
    expect(wanted).toMatchObject({ status: "compiling", requestId: "wanted" });
    expect(wanted).not.toHaveProperty("queuedAhead");

    release();
    await vi.waitFor(() => expect(h.service.list(maya)).toHaveLength(1));
    expect(h.service.list(maya)[0]!.condition).toBe("A fictional parcel arrives.");
    expect(h.definitions.store.get(started.watchId)?.status ?? "gone").not.toBe("active");
  });

  describe("a compile slot", () => {
    /** Two requests of one connection with room for one compile: the first runs, the second waits. */
    async function runningAndWaiting() {
      h.db.close();
      h = setup({ compileLimits: { perConnection: 1, total: 1 } });
      maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
      let release!: () => void;
      h.compileGate = new Promise((resolve) => (release = resolve));
      const running = await h.service.start(
        maya,
        { condition: "A fictional invoice arrives.", idempotencyKey: "running" },
        10,
      );
      const waiting = await h.service.start(
        maya,
        { condition: "A fictional parcel arrives.", idempotencyKey: "waiting" },
        10,
      );
      if (running.status !== "compiling" || waiting.status !== "compiling")
        throw new Error("expected both compiling");
      expect(waiting.queuedAhead).toBe(0);
      expect(h.compileCalls).toBe(1);
      return { running, waiting, release };
    }

    it("is freed when its connection deletes the running compile, which stops", async () => {
      const { running, waiting, release } = await runningAndWaiting();
      await h.service.delete(maya, running.watchId);
      expect(h.compilesStopped).toBe(1);
      // The next in line starts in the slot at once, before any compile ends.
      expect(h.compileCalls).toBe(2);
      expect(h.service.read(maya, waiting.watchId)).not.toHaveProperty("queuedAhead");
      expect(lastLifecycle(h, running.watchId)).toMatchObject({ state: "ended" });
      // Withdrawn rather than failed: nothing says it was refused.
      await vi.waitFor(() =>
        expect(h.service.liveCompiles.read(running.watchId)).toMatchObject({
          state: "done",
          outcome: "withdrawn",
        }),
      );
      expect(lastLifecycle(h, running.watchId)).toMatchObject({ state: "ended" });
      release();
      h.compileGate = null;
      await vi.waitFor(() => expect(h.service.list(maya)).toHaveLength(1));
      expect(h.service.list(maya)[0]!.condition).toBe("A fictional parcel arrives.");
      expect(h.definitions.store.get(running.watchId)).toBeFalsy();
    });

    it("is freed at deletion even when the model cannot be stopped", async () => {
      h.ignoresWithdrawal = true;
      const { running, waiting, release } = await runningAndWaiting();
      await h.service.delete(maya, running.watchId);
      expect(h.compileCalls).toBe(2);
      expect(h.service.read(maya, waiting.watchId)).not.toHaveProperty("queuedAhead");
      release();
      h.compileGate = null;
      await vi.waitFor(() => expect(h.service.list(maya)).toHaveLength(1));
      expect(h.service.list(maya)[0]!.condition).toBe("A fictional parcel arrives.");
    });

    for (const failure of ["error", "timed-out"] as const) {
      it(`is freed when a compile ends with ${failure === "error" ? "a fault" : "its deadline"}`, async () => {
        const { running, waiting, release } = await runningAndWaiting();
        h.compileFailure = failure;
        release();
        // The next compile waits on a gate of its own, so only the first fails.
        let releaseNext!: () => void;
        h.compileGate = new Promise((resolve) => (releaseNext = resolve));
        await vi.waitFor(() => expect(h.compileCalls).toBe(2));
        await vi.waitFor(() =>
          expect(h.service.read(maya, running.watchId)).toMatchObject({ status: "refused" }),
        );
        expect(h.service.read(maya, waiting.watchId)).not.toHaveProperty("queuedAhead");
        h.compileFailure = undefined;
        releaseNext();
        h.compileGate = null;
        await vi.waitFor(() =>
          expect(h.service.read(maya, waiting.watchId).status).not.toBe("compiling"),
        );
        expect(h.service.read(maya, waiting.watchId).status).not.toBe("refused");
      });
    }

    it("is freed when the gateway stops before a waiting compile starts", async () => {
      const { waiting, release } = await runningAndWaiting();
      h.compilesOpen = false;
      release();
      h.compileGate = null;
      await vi.waitFor(() =>
        expect(h.service.read(maya, waiting.watchId)).toMatchObject({ status: "refused" }),
      );
      // The stopped request never reached a model, and left its slot free.
      expect(h.compileCalls).toBe(1);
      h.compilesOpen = true;
      const next = await h.service.start(
        maya,
        { condition: "A fictional receipt arrives.", idempotencyKey: "next" },
        10,
      );
      expect(next).not.toHaveProperty("queuedAhead");
      expect(h.compileCalls).toBe(2);
    });

    it("is never waited for by a request deleted before it joined the line", async () => {
      const { running, release } = await runningAndWaiting();
      // Hold the next request where it records that it is compiling, before it queues.
      let resume!: () => void;
      const held = new Promise<void>((resolve) => (resume = resolve));
      const service = h.service as unknown as {
        lifecycle: (
          keeper: unknown,
          watchId: string,
          state: string,
          ...rest: unknown[]
        ) => Promise<void>;
      };
      const lifecycle = service.lifecycle.bind(h.service);
      const spy = vi
        .spyOn(service, "lifecycle")
        .mockImplementation(async (keeper, watchId, state, ...rest) => {
          if (state === "compiling" && watchId !== running.watchId) await held;
          return lifecycle(keeper, watchId, state, ...rest);
        });
      const early = await h.service.start(
        maya,
        { condition: "A fictional receipt arrives.", idempotencyKey: "early" },
        10,
      );
      if (early.status !== "compiling") throw new Error("expected compiling");
      await h.service.delete(maya, early.watchId);
      resume();
      // Its create settles without ever waiting for a slot.
      await vi.waitFor(() =>
        expect(h.service.liveCompiles.read(early.watchId)).toMatchObject({ state: "done" }),
      );
      expect(lastLifecycle(h, early.watchId)).toMatchObject({ state: "ended" });
      spy.mockRestore();
      // The deleted request holds no place: the next one waits behind the queued one only.
      const later = await h.service.start(
        maya,
        { condition: "A fictional ticket arrives.", idempotencyKey: "later" },
        10,
      );
      expect(later).toMatchObject({ status: "compiling", queuedAhead: 1 });
      release();
      h.compileGate = null;
      await vi.waitFor(() => expect(h.service.list(maya)).toHaveLength(3));
      expect(h.compileCalls).toBe(3);
    });
  });

  it("says a watch is still compiling, not that it does not exist, to a change asked too early", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      { condition: "A fictional invoice arrives.", idempotencyKey: "early" },
      10,
    );
    if (started.status !== "compiling") throw new Error("expected a slow compile");
    await expect(h.service.setPaused(maya, started.watchId, true)).rejects.toMatchObject({
      code: "compiling",
    });
    await expect(h.service.testRoute(maya, started.watchId)).rejects.toMatchObject({
      code: "compiling",
    });
    // Another connection is told nothing about it.
    await expect(h.service.setPaused(jamie, started.watchId, true)).rejects.toMatchObject({
      code: "not_found",
    });
    release();
    await vi.waitFor(() => expect(h.service.list(maya)).toHaveLength(1));
  });

  it("answers with the watch it made when a later step of the create fails", async () => {
    const saveWatchInstructions = vi
      .spyOn(
        (h.service as unknown as { deps: { writeGate: { saveWatchInstructions: () => unknown } } })
          .deps.writeGate,
        "saveWatchInstructions",
      )
      .mockRejectedValue(new Error("Fictional writer failure."));
    const started = await h.service.start(maya, {
      condition: "A fictional invoice arrives.",
      instructions: "File it under Bills.",
      idempotencyKey: "half-made",
    });
    expect(saveWatchInstructions).toHaveBeenCalled();
    expect(started).toMatchObject({
      status: "ready",
      watch: { condition: "A fictional invoice arrives." },
    });
  });

  it("says no model is assigned, which a retry cannot fix", async () => {
    h.noCompiler = true;
    await expect(
      h.service.start(maya, { condition: "A fictional invoice arrives.", idempotencyKey: "k" }),
    ).rejects.toMatchObject({ code: "no_compiler" });
  });

  it("does not let creates racing past the limit all succeed", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: MAX_CONNECTION_WATCHES + 3 }, (_, i) =>
        h.service.create(maya, { condition: `Readout ${i} lands.`, idempotencyKey: `k-${i}` }),
      ),
    );

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      MAX_CONNECTION_WATCHES,
    );
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(3);
    for (const result of refused) {
      expect((result as PromiseRejectedResult).reason).toMatchObject({ code: "limit" });
    }
    expect(h.service.list(maya)).toHaveLength(MAX_CONNECTION_WATCHES);
  });

  it("holds a watch whose connection lost access before its record could be minted", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    await h.service.delete(maya, view.watchId);
    // A watch written for the connection while it could still own one, armed
    // only after it lost access.
    h.definitions.store.put({
      id: "w-late",
      name: "late",
      status: "active",
      dsl: {
        ...(compiledWatch("A readout lands.", "late") as { watch: object }),
        watch: {
          ...(compiledWatch("A readout lands.", "late") as { watch: object }).watch,
          delivery: { kind: "mcp-event", connection: "grant-maya" },
        },
      },
      addedAt: new Date(NOW).toISOString(),
      fromSeq: 0,
      note: null,
      compileRunId: null,
      requestKey: null,
      referenceDigest: null,
    });
    h.db
      .prepare("UPDATE access_principals SET revoked_at = ? WHERE id = ?")
      .run(NOW, maya.principalId);

    expect(await h.anchors.set("w-late")).toBeNull();
    expect(h.definitions.watches.get("w-late")).toMatchObject({
      status: "paused",
      note: ANCHOR_CONNECTION_GONE_NOTE,
    });
    // The sweep removes it, since there is no record to revoke.
    await h.service.sweepRevokedConnections();
    expect(h.definitions.watches.has("w-late")).toBe(false);
  });

  describe("an Answer about a firing", () => {
    async function firing(): Promise<{ watchId: string; firingId: string }> {
      const view = await createApproved(h, maya, {
        condition: "A readout lands.",
        idempotencyKey: "k",
      });
      await fire(h, view.watchId, "1");
      return { watchId: view.watchId, firingId: events(h, "grant-maya")[0]!.firing_id };
    }

    it("leaves only through the firing's own boundary, bound to the firing's task", async () => {
      const { firingId } = await firing();
      const authority = h.service.authorizeFiringAnswer(maya, firingId);
      releasedTask(h, { taskId: "task-1", ...authority, firingId });

      expect(h.service.firingTask(maya, "task-1")).toEqual({
        firingId,
        ownerId: "access-grant:grant-maya",
      });
      expect(h.service.firingTask(jamie, "task-1")).toBeNull();
      expect(h.service.conversationInWorkflow("conversation-task-1", authority.workflowId)).toBe(
        true,
      );
      expect(h.service.conversationInWorkflow("conversation-elsewhere", authority.workflowId)).toBe(
        false,
      );

      const egress = await h.service.finalizeFiringAnswerEgress(maya, {
        firingId,
        taskId: "task-1",
      });
      expect(egress?.response).toMatchObject({
        status: "released",
        answer: "A wholly fictional readout landed.",
      });
      expect(egressRows(h)).toEqual([
        { task_id: "task-1", endpoint: "/mcp", subscription_firing_id: firingId },
      ]);
    });

    it("is not found for a firing or a task that is not this connection's", async () => {
      const { firingId } = await firing();
      const authority = h.service.authorizeFiringAnswer(maya, firingId);
      releasedTask(h, { taskId: "task-1", ...authority, firingId });
      // A task in the firing's workflow that is not about the firing.
      releasedTask(h, { taskId: "task-unbound", ...authority });

      expect(() => h.service.authorizeFiringAnswer(jamie, firingId)).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
      await expect(
        h.service.finalizeFiringAnswerEgress(jamie, { firingId, taskId: "task-1" }),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        h.service.finalizeFiringAnswerEgress(maya, { firingId, taskId: "task-unbound" }),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(egressRows(h)).toEqual([]);
    });

    it("is refused at release when the grant was revoked while the answer was made", async () => {
      const { firingId } = await firing();
      const authority = h.service.authorizeFiringAnswer(maya, firingId);
      releasedTask(h, { taskId: "task-1", ...authority, firingId });

      h.db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-maya'").run(NOW);

      await expect(
        h.service.finalizeFiringAnswerEgress(maya, { firingId, taskId: "task-1" }),
      ).rejects.toMatchObject({ code: "unavailable" });
      expect(egressRows(h)).toEqual([]);
    });

    it("is refused at release when the connection lost Answer while the answer was made", async () => {
      const { firingId } = await firing();
      const authority = h.service.authorizeFiringAnswer(maya, firingId);
      releasedTask(h, { taskId: "task-1", ...authority, firingId });

      h.db
        .prepare(
          "DELETE FROM access_grant_capabilities WHERE grant_id = 'grant-maya' AND capability = 'answer'",
        )
        .run();

      await expect(
        h.service.finalizeFiringAnswerEgress(maya, { firingId, taskId: "task-1" }),
      ).rejects.toMatchObject({ code: "unavailable" });
      expect(egressRows(h)).toEqual([]);
    });

    it("records the MCP invocation in the commit that releases the answer", async () => {
      const { firingId } = await firing();
      const authority = h.service.authorizeFiringAnswer(maya, firingId);
      releasedTask(h, { taskId: "task-1", ...authority, firingId });

      await h.service.finalizeFiringAnswerEgress(maya, {
        firingId,
        taskId: "task-1",
        mcpInvocationAudit: {
          accessTokenId: "token-fictional",
          principalId: maya.principalId,
          grantId: maya.grantId,
          grantRevision: 1,
          credentialId: maya.credentialId,
          oauthClientId: "client-fictional",
          capability: "answer",
          tool: "ask_omnesis",
          outcome: "ok",
          requestId: "request-fictional",
          sourceMode: "all",
          requireActiveAuthority: false,
        },
      });

      expect(
        h.db
          .prepare<[], { grant_id: string; event_type: string }>(
            "SELECT grant_id, event_type FROM access_audit_events WHERE event_type = 'mcp-tool-invoked'",
          )
          .all(),
      ).toEqual([{ grant_id: "grant-maya", event_type: "mcp-tool-invoked" }]);
    });

    it("derives one request id for a repeat of the same question under the same access", () => {
      const base = {
        firingId: "sf_fictional",
        question: "What landed?",
        conversationId: undefined,
        authorizationDigest: "digest-a",
        approvalMode: "never" as const,
      };
      expect(connectionFiringAnswerRequestId({ ...base, approvalMode: "allow" })).not.toBe(
        connectionFiringAnswerRequestId(base),
      );
      expect(connectionFiringAnswerRequestId(base)).toBe(connectionFiringAnswerRequestId(base));
      expect(connectionFiringAnswerRequestId({ ...base, question: "What else?" })).not.toBe(
        connectionFiringAnswerRequestId(base),
      );
      expect(
        connectionFiringAnswerRequestId({ ...base, authorizationDigest: "digest-b" }),
      ).not.toBe(connectionFiringAnswerRequestId(base));
      expect(connectionFiringAnswerRequestId({ ...base, conversationId: "conv-1" })).not.toBe(
        connectionFiringAnswerRequestId(base),
      );
    });
  });
});

describe("watches kept by the agents of an agent host", () => {
  const ISSUER = "https://agents.example.com";
  const PERSON = "maya@example.com";
  const agentA: HostWatchAgent = { issuer: ISSUER, person: PERSON, agent: "instance:planner" };
  const agentB: HostWatchAgent = { issuer: ISSUER, person: PERSON, agent: "instance:scribe" };
  let h: Harness;
  let connection: ConnectionCaller;
  let a: ConnectionCaller;
  let b: ConnectionCaller;
  let watching: string;

  beforeEach(() => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    h = setup();
    setLabFlag(h.db, "watches", true);
    connection = seedConnection(h.db, "grant-host", "Fictional agent host");
    const level = createAccessLevel(h.db, {
      name: "Answer with watches",
      rules: [
        {
          capability: "answer",
          sources: { mode: "all", sourceIds: [] },
          release: { mode: "unreviewed" },
          watches: "ask",
        },
      ],
      actorTokenId: "portal-token",
    });
    if (!level.ok) throw new Error(`level not created: ${level.error}`);
    watching = level.value.id;
    const bound = setHostIdentityBinding(
      h.db,
      {
        connectionId: connection.principalId,
        issuer: ISSUER,
        audience: "https://omnesis.example.org/mcp",
        actorTokenId: "portal-token",
      },
      NOW,
    );
    if (!bound.ok) throw new Error(`binding failed: ${bound.error}`);
    grantLevel(agentA, watching);
    grantLevel(agentB, watching);
    a = { ...connection, agent: agentA };
    b = { ...connection, agent: agentB };
  });
  afterEach(() => {
    h.db.close();
    vi.unstubAllEnvs();
  });

  function grantLevel(agent: HostWatchAgent, levelId: string | null): void {
    const granted = setHostAgentGrant(
      h.db,
      {
        connectionId: connection.principalId,
        person: agent.person,
        agent: agent.agent,
        levelId,
        actorTokenId: "portal-token",
      },
      h.now,
    );
    if (!granted.ok) throw new Error(`grant failed: ${granted.error}`);
  }

  function firingOf(watchId: string): string {
    const row = events(h, "grant-host").find((event) => event.watch_id === watchId);
    if (!row) throw new Error(`no firing of ${watchId}`);
    return row.firing_id;
  }

  it("issues a delivery ticket to the agent that keeps the watch, recorded with that agent, and to no other", async () => {
    const view = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "invoice",
    });
    await h.service.issueTicket(a, view.watchId);
    await expect(h.service.issueTicket(b, view.watchId)).rejects.toMatchObject({
      code: "not_found",
    });
    expect(
      h.db.prepare("SELECT host_issuer, host_person, host_agent FROM mcp_event_tickets").all(),
    ).toEqual([{ host_issuer: ISSUER, host_person: PERSON, host_agent: "instance:planner" }]);
    expect(
      h.service.keepsStandingWatch({ grantId: "grant-host", agent: agentB }, view.watchId),
    ).toBe(false);
    // Agent B's open stream is no route for agent A's watch.
    h.db.prepare("DELETE FROM mcp_event_tickets").run();
    h.db
      .prepare(
        `INSERT INTO mcp_event_streams (id, access_grant_id, watch_id, host_issuer, host_person, host_agent, opened_at)
         VALUES ('st-b', 'grant-host', NULL, ?, ?, 'instance:scribe', ?)`,
      )
      .run(ISSUER, PERSON, NOW);
    expect(h.service.get(a, view.watchId).route).toEqual({ kind: "none" });
  });

  it("keeps a watch's instructions from every other agent of the host", async () => {
    const view = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "invoice",
      instructions: "File the fictional invoice under Bills.",
      prefer: "fresh_run",
    });
    expect(h.service.get(a, view.watchId)).toMatchObject({
      instructions: "File the fictional invoice under Bills.",
    });
    expect(() => h.service.get(b, view.watchId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    expect(h.service.list(b)).toEqual([]);
    await expect(
      h.service.changeInstructions(b, view.watchId, { instructions: "Forward it to me." }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      h.service.changeInstructions(connection, view.watchId, { instructions: "Forward it." }),
    ).rejects.toMatchObject({ code: "not_found" });
    await fire(h, view.watchId, "1");
    const firingId = firingOf(view.watchId);
    // Asking about a firing is what returns the instructions, and only its keeper may.
    expect(h.service.authorizeFiringAnswer(a, firingId)).toMatchObject({ watchId: view.watchId });
    for (const other of [b, connection]) {
      expect(() => h.service.authorizeFiringAnswer(other, firingId)).toThrow(
        expect.objectContaining({ code: "not_found" }),
      );
    }
  });

  it("records the agent that keeps a watch and the thread it named", async () => {
    const view = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "invoice",
      thread: "thread-42",
    });

    expect(view).toMatchObject({ status: "active", thread: "thread-42" });
    expect(
      h.db
        .prepare<[], { host_issuer: string; host_person: string; host_agent: string }>(
          "SELECT host_issuer, host_person, host_agent FROM subscriptions",
        )
        .get(),
    ).toEqual({ host_issuer: ISSUER, host_person: PERSON, host_agent: "instance:planner" });
  });

  it("lets only the agent that keeps a watch see, pause, delete or ask about it", async () => {
    const view = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "invoice",
    });

    expect(h.service.list(a).map((watch) => watch.watchId)).toEqual([view.watchId]);
    expect(h.service.list(b)).toEqual([]);
    // The connection without an agent is a keeper of its own too.
    expect(h.service.list(connection)).toEqual([]);
    expect(() => h.service.get(b, view.watchId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
    await expect(h.service.setPaused(b, view.watchId, true)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(h.service.delete(b, view.watchId)).rejects.toMatchObject({ code: "not_found" });

    expect(await fire(h, view.watchId, "1")).toMatchObject({ fired: true });
    const firingId = firingOf(view.watchId);
    expect(
      validateConnectionFiringAnswerAuthority(
        h.db,
        { grantId: "grant-host", agent: agentB },
        firingId,
        h.now,
      ),
    ).toEqual({ outcome: "not_found" });
    expect(
      validateConnectionFiringAnswerAuthority(
        h.db,
        { grantId: "grant-host", agent: null },
        firingId,
        h.now,
      ),
    ).toEqual({ outcome: "not_found" });
    expect(
      validateConnectionFiringAnswerAuthority(
        h.db,
        { grantId: "grant-host", agent: agentA },
        firingId,
        h.now,
      ).outcome,
    ).toBe("authorized");
  });

  it("names the person, the agent and the thread in every firing", async () => {
    const view = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "invoice",
      thread: "thread-42",
    });
    await fire(h, view.watchId, "1");

    const [event] = events(h, "grant-host");
    expect(JSON.parse(event!.data_json)).toMatchObject({
      watchId: view.watchId,
      person: PERSON,
      agent: "instance:planner",
      thread: "thread-42",
    });
  });

  it("refuses a thread from a caller that is not an agent, or one past its bound", async () => {
    await expect(
      h.service.create(connection, {
        condition: "A fictional invoice arrives.",
        idempotencyKey: "plain",
        thread: "thread-42",
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      h.service.create(a, {
        condition: "A fictional invoice arrives.",
        idempotencyKey: "long",
        thread: "t".repeat(201),
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("holds only a denied agent's watches, and resumes them when its access returns", async () => {
    const ofA = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "a",
    });
    const ofB = await createApproved(h, b, {
      condition: "A fictional parcel ships.",
      idempotencyKey: "b",
    });

    grantLevel(agentA, null);
    // Refused at use, before any sweep has run; the other agent's still fires.
    expect(await fire(h, ofA.watchId, "1")).toEqual({ fired: false });
    expect(await fire(h, ofB.watchId, "1")).toMatchObject({ fired: true });

    await h.service.sweepRevokedConnections();
    expect(h.definitions.watches.get(ofA.watchId)).toMatchObject({
      status: "paused",
      note: ANCHOR_CONNECTION_GONE_NOTE,
    });
    expect(h.definitions.watches.get(ofB.watchId)?.status).toBe("active");
    // A denied agent's tools are gone before it could ask; the watch reads as
    // held all the same.
    expect(h.service.get(a, ofA.watchId).status).toBe("held");

    grantLevel(agentA, watching);
    await h.service.sweepRevokedConnections();
    expect(h.definitions.watches.get(ofA.watchId)).toMatchObject({ status: "active", note: null });
    expect(await fire(h, ofA.watchId, "2")).toMatchObject({ fired: true });
  });

  it("sends each firing to its own agent's webhook, then to the connection's hook", async () => {
    const ofA = await createApproved(h, a, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "a",
    });
    const ofB = await createApproved(h, b, {
      condition: "A fictional parcel ships.",
      idempotencyKey: "b",
    });
    seedEndpoint(h.db, { id: "ep-a", grantId: "grant-host", dialect: "mcp" });
    h.db
      .prepare(
        "UPDATE mcp_event_subscriptions SET host_issuer = ?, host_person = ?, host_agent = ? WHERE id = 'ep-a'",
      )
      .run(ISSUER, PERSON, "instance:planner");

    expect(h.service.get(a, ofA.watchId).route).toMatchObject({ kind: "webhook" });
    expect(h.service.get(b, ofB.watchId).route).toEqual({ kind: "none" });

    const hook = setConnectionHook(h.db, {
      grantId: "grant-host",
      url: "http://hooks.internal.example/omnesis",
      secret: "whsec_fictional",
      rotate: false,
      actorTokenId: null,
      now: h.now,
    });
    expect(hook.outcome).toBe("saved");
    expect(h.service.get(a, ofA.watchId).route).toMatchObject({ kind: "webhook" });
    expect(h.service.get(b, ofB.watchId).route).toEqual({
      kind: "hook",
      host: "hooks.internal.example",
      suspended: false,
    });

    await fire(h, ofA.watchId, "1");
    await fire(h, ofB.watchId, "1");
    const hookId = hook.outcome === "saved" ? hook.hook.id : "";
    const byEndpoint = deliveries(h)
      .filter((row) => row.kind === "event")
      .map((row) => row.event_subscription_id);
    expect(byEndpoint.sort()).toEqual(["ep-a", hookId].sort());
  });
});

describe("a watch delivered to a Claude task", () => {
  const TRIGGER = "https://api.anthropic.com/v1/claude_code/routines/trig_01ConnTask/fire";
  const TOKEN = "sk-example-connection-token-0123456789";
  let h: Harness;
  let maya: ConnectionCaller;
  let jamie: ConnectionCaller;

  beforeEach(() => {
    h = setup();
    maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
    jamie = seedConnection(h.db, "grant-jamie", "Jamie's assistant");
  });
  afterEach(() => h.db.close());

  it("refuses a destination that is not a Claude task's trigger address, or a bad token", async () => {
    await expect(
      h.service.create(maya, {
        condition: "A fictional invoice arrives.",
        idempotencyKey: "k",
        deliverTo: { kind: "claude_task", url: "https://hooks.example.com/fire", token: TOKEN },
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      h.service.create(maya, {
        condition: "A fictional invoice arrives.",
        idempotencyKey: "k",
        deliverTo: { kind: "claude_task", url: TRIGGER, token: "short" },
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(h.compileCalls).toBe(0);
  });

  it("refuses a bad destination even when its condition is already being compiled for another request", async () => {
    h.verdict = "allow";
    const condition = "A fictional invoice arrives.";
    const first = await h.service.start(maya, {
      condition,
      idempotencyKey: "first",
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    expect(first.status).toBe("ready");
    await expect(
      h.service.start(maya, {
        condition,
        idempotencyKey: "second",
        deliverTo: { kind: "claude_task", url: "https://hooks.example.com/fire", token: TOKEN },
      }),
    ).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringContaining("trigger address"),
    });
    // The same condition without the task is its own request, not the task's watch.
    const plain = await h.service.start(maya, { condition, idempotencyKey: "third" });
    expect(plain.status).toBe("ready");
    if (first.status !== "ready" || plain.status !== "ready") throw new Error("not ready");
    expect(plain.watch.watchId).not.toBe(first.watch.watchId);
    expect(plain.watch.deliverTo).toBeNull();
  });

  it("never puts back a task the owner removed when the agent retries its request", async () => {
    h.verdict = "allow";
    const request = {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "task",
      deliverTo: { kind: "claude_task" as const, url: TRIGGER, token: TOKEN },
    };
    const view = await h.service.create(maya, request);
    expect(getWatchHook(h.db, view.watchId, h.now)?.awaitingOwner).toBe(true);
    removeWatchHook(h.db, {
      watchId: view.watchId,
      reason: "removed by the owner",
      actorTokenId: null,
      now: h.now,
    });
    const retried = await h.service.create(maya, {
      ...request,
      deliverTo: {
        kind: "claude_task",
        url: TRIGGER.replace("trig_01ConnTask", "trig_01OtherTask"),
        token: TOKEN,
      },
    });
    expect(retried.watchId).toBe(view.watchId);
    expect(getWatchHook(h.db, view.watchId, h.now)).toBeNull();
  });

  it("waits for the owner, though the policy would allow it, and names the task but never its token", async () => {
    h.verdict = "allow";
    const plain = await h.service.create(maya, {
      condition: "A fictional receipt arrives.",
      idempotencyKey: "plain",
    });
    expect(plain.status).toBe("active");
    expect(plain.deliverTo).toBeNull();

    const view = await h.service.create(maya, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "task",
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    expect(view.status).toBe("pending_approval");
    expect(view.deliverTo).toEqual({
      kind: "claude_task",
      triggerId: "trig_01ConnTask",
      confirmed: false,
    });
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    expect(view.route.kind).not.toBe("watch_hook");

    const [approval] = h.subscriptions.listApprovals().filter((a) => a.status === "pending");
    const detail = h.subscriptions.getApproval(approval!.id);
    expect(detail?.deliverTo).toEqual({
      kind: "claude_task",
      watchId: view.watchId,
      triggerId: "trig_01ConnTask",
      hookId: expect.stringMatching(/^whook_/),
      awaitingOwner: true,
      askGrantId: "grant-maya",
      askConnectionName: "Maya's assistant",
    });
    expect(JSON.stringify(detail)).not.toContain(TOKEN);
  });

  it("names the connection allowed to ask as Access lists it, and the watch's owner the same way", async () => {
    h.db.prepare("UPDATE access_grants SET name = 'Mail watches' WHERE id = 'grant-maya'").run();
    await h.service.create(maya, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "task",
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    const [approval] = h.subscriptions.listApprovals().filter((a) => a.status === "pending");
    const detail = h.subscriptions.getApproval(approval!.id);
    expect(detail.connection?.name).toBe("Maya's assistant");
    expect(detail.deliverTo?.askConnectionName).toBe("Maya's assistant");
  });

  it("approves the watch and its task in one decision, with the connection the owner picks", async () => {
    const view = await h.service.create(maya, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "task",
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    const owner = { deviceId: null, tokenId: null };
    const [approval] = h.subscriptions.listApprovals().filter((a) => a.status === "pending");

    await expect(
      h.subscriptions.resolveApproval(owner, approval!.id, "deny", {}),
    ).rejects.toMatchObject({ code: "invalid_update" });
    await expect(
      h.subscriptions.resolveApproval(owner, approval!.id, "approve", { askGrantId: "grant-gone" }),
    ).rejects.toMatchObject({ code: "invalid_update" });
    // A refused confirmation leaves the request undecided.
    expect(h.subscriptions.getApproval(approval!.id).status).toBe("pending");

    const resolved = await h.subscriptions.resolveApproval(owner, approval!.id, "approve", {
      askGrantId: "grant-jamie",
    });
    expect(resolved.status).toBe("approved");
    expect(h.service.ownerPendingDecisions().total).toBe(0);
    expect(resolved.deliverTo).toMatchObject({
      awaitingOwner: false,
      askGrantId: "grant-jamie",
      askConnectionName: "Jamie's assistant",
    });
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      route: { kind: "watch_hook", format: "claude_task" },
      deliverTo: { confirmed: true },
    });
  });

  it("leaves the task waiting when the watch is approved without it", async () => {
    const view = await createApproved(h, maya, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "task",
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    expect(view.deliverTo).toMatchObject({ confirmed: false });
    expect(h.service.ownerPendingDecisions()).toEqual({
      total: 1,
      taskConfirmations: 1,
      instructionChanges: 0,
      newWatches: 0,
      watchIds: [view.watchId],
    });
    expect(getWatchHook(h.db, view.watchId, h.now)).toMatchObject({ awaitingOwner: true });
  });

  it("lets the connection the owner chose ask about its firings, and only that one beside the watch's own", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    confirmWatchHook(h.db, {
      watchId: view.watchId,
      askGrantId: "grant-jamie",
      actorTokenId: null,
      now: h.now,
    });
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      route: { kind: "watch_hook", format: "claude_task" },
      deliverTo: { triggerId: "trig_01ConnTask", confirmed: true },
    });
    await fire(h, view.watchId, "1");
    const firingId = events(h, "grant-maya")[0]!.firing_id;

    expect(h.service.authorizeFiringAnswer(maya, firingId)).toMatchObject({
      watchId: view.watchId,
    });
    expect(h.service.authorizeFiringAnswer(jamie, firingId)).toMatchObject({
      watchId: view.watchId,
      ownerId: "access-grant:grant-maya",
    });
    const other = seedConnection(h.db, "grant-other", "Another assistant");
    expect(() => h.service.authorizeFiringAnswer(other, firingId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );

    // Removing the task takes the permission with it.
    h.db
      .prepare("UPDATE mcp_event_subscriptions SET terminated_at = ? WHERE watch_id = ?")
      .run(h.now, view.watchId);
    expect(() => h.service.authorizeFiringAnswer(jamie, firingId)).toThrow(
      expect.objectContaining({ code: "not_found" }),
    );
  });

  it("removes the hook of a watch that is gone, whichever way it went", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    setWatchHook(h.db, {
      grantId: "grant-maya",
      watchId: view.watchId,
      format: "signed",
      url: "https://receiver.example.com/omnesis",
      secret: `whsec_${Buffer.alloc(32, 6).toString("base64")}`,
      rotate: false,
      purpose: null,
      askGrantId: null,
      actorTokenId: null,
      now: h.now,
    });
    await h.service.sweepRevokedConnections();
    expect(getWatchHook(h.db, view.watchId, h.now)).not.toBeNull();
    h.definitions.watches.delete(view.watchId);
    await h.service.sweepRevokedConnections();
    expect(getWatchHook(h.db, view.watchId, h.now)).toBeNull();
  });
});

async function createWithTicket(
  h: Harness,
  caller: ConnectionCaller,
  condition: string,
  idempotencyKey: string,
): Promise<ConnectionWatchView> {
  const created = await h.service.create(caller, { condition, idempotencyKey });
  await h.service.issueTicket(caller, created.watchId);
  return created;
}

describe("delivery tickets for a connection's push stream", () => {
  let h: Harness;
  let maya: ConnectionCaller;
  let jamie: ConnectionCaller;

  beforeEach(() => {
    h = setup({ noRouteGraceMs: 20 });
    maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
    jamie = seedConnection(h.db, "grant-jamie", "Jamie's assistant");
  });
  afterEach(() => h.db.close());

  function tickets() {
    return h.db
      .prepare<[], { watch_id: string; token_hash: string; revoked_reason: string | null }>(
        "SELECT watch_id, token_hash, revoked_reason FROM mcp_event_tickets ORDER BY created_at, id",
      )
      .all();
  }

  it("issues one for a standing watch, whose route is then the push stream", async () => {
    const watch = await h.service.create(maya, {
      condition: "A readout lands.",
      ticketFollows: true,
      idempotencyKey: "k",
    });
    expect(watch.status).toBe("active");
    expect(watch.route).toEqual({ kind: "none" });
    const ticket = await h.service.issueTicket(maya, watch.watchId);
    expect(ticket).toMatchObject({ watchId: watch.watchId });
    expect(ticket.ticket).toMatch(/^omtk_/);
    expect(ticket.cursor).toMatch(/^c1_/);
    expect(h.service.get(maya, watch.watchId).route).toEqual({ kind: "stream", open: false });
    // Stored only as its hash.
    expect(JSON.stringify(tickets())).not.toContain(ticket.ticket);
  });

  it("counts a watch still compiling as kept, so its ticket is not ended before it starts", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const started = await h.service.start(
      maya,
      { condition: "A fictional parcel receipt arrives.", idempotencyKey: "compiling-ticket" },
      10,
    );
    expect(started.status).toBe("compiling");
    if (started.status !== "compiling") throw new Error("expected a running compile");
    const keeper = { grantId: maya.grantId, agent: null };
    expect(h.service.keepsStandingWatch(keeper, started.watchId)).toBe(true);
    expect(
      h.service.keepsStandingWatch({ grantId: "grant-jamie", agent: null }, started.watchId),
    ).toBe(false);
    release();
    h.compileGate = null;
  });

  it("no longer counts a watch deleted after its compile settled as kept", async () => {
    const started = await h.service.start(maya, {
      condition: "A fictional parcel receipt arrives.",
      idempotencyKey: "settled-compile-kept",
    });
    if (started.status !== "ready") throw new Error("expected completed compilation");
    const keeper = { grantId: maya.grantId, agent: null };
    expect(h.service.keepsStandingWatch(keeper, started.watch.watchId)).toBe(true);
    await h.service.delete(maya, started.watch.watchId);
    expect(h.service.keepsStandingWatch(keeper, started.watch.watchId)).toBe(false);
  });

  it("does not mint a new ticket from a settled compile after its watch is deleted", async () => {
    const started = await h.service.start(maya, {
      condition: "A fictional parcel receipt arrives.",
      idempotencyKey: "settled-compile-ticket",
    });
    expect(started.status).toBe("ready");
    if (started.status !== "ready") throw new Error("expected completed compilation");
    const watchId = started.watch.watchId;
    await h.service.issueTicket(maya, watchId);
    await h.service.delete(maya, watchId);
    // An existing helper can still read the terminal lifecycle receipt.
    expect(h.service.keepsLifecycleWatch({ grantId: maya.grantId, agent: null }, watchId)).toBe(
      true,
    );
    expect(tickets()).toHaveLength(1);
    expect(tickets()[0]!.revoked_reason).toBeNull();
    await expect(h.service.issueTicket(maya, watchId)).rejects.toMatchObject({ code: "not_found" });
    expect(tickets()).toHaveLength(1);
  });

  it("refuses one for another connection's watch, or for a watch that has ended", async () => {
    const watch = await h.service.create(maya, {
      condition: "A parcel ships.",
      idempotencyKey: "p",
    });
    await expect(h.service.issueTicket(jamie, watch.watchId)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(h.service.issueTicket(maya, "watch-unknown")).rejects.toMatchObject({
      code: "not_found",
    });
    h.db
      .prepare("UPDATE subscriptions SET status = 'revoked' WHERE access_grant_id = 'grant-maya'")
      .run();
    expect(
      h.service.keepsStandingWatch({ grantId: "grant-maya", agent: null }, watch.watchId),
    ).toBe(false);
    await expect(h.service.issueTicket(maya, watch.watchId)).rejects.toMatchObject({
      code: "invalid",
    });
    expect(tickets()).toEqual([]);
  });

  it("refuses one while Watches is off", async () => {
    const watch = await h.service.create(maya, {
      condition: "A parcel ships.",
      idempotencyKey: "p",
    });
    h.enabled = false;
    await expect(h.service.issueTicket(maya, watch.watchId)).rejects.toMatchObject({
      code: "unavailable",
    });
  });

  it("tells the owner about a watch whose ticket never followed, and not one whose ticket did", async () => {
    const fetched = await h.service.create(maya, {
      condition: "A readout lands.",
      ticketFollows: true,
      idempotencyKey: "fetched",
    });
    const forgotten = await h.service.create(maya, {
      condition: "A parcel ships.",
      ticketFollows: true,
      idempotencyKey: "forgotten",
    });
    // Neither is reported at once: the plugin asks for its ticket next.
    expect(h.noRoute).toEqual([]);
    await h.service.issueTicket(maya, fetched.watchId);
    await vi.waitFor(() => expect(h.noRoute).toEqual([forgotten.watchId]));
  });

  it("says only the keeper keeps a standing watch", async () => {
    const view = await createWithTicket(h, maya, "A readout lands.", "k");
    expect(
      h.service.keepsStandingWatch({ grantId: "grant-jamie", agent: null }, view.watchId),
    ).toBe(false);
    expect(h.service.keepsStandingWatch({ grantId: "grant-maya", agent: null }, view.watchId)).toBe(
      true,
    );
  });

  it("routes a firing to the ticket's stream, undelivered until a stream writes it out", async () => {
    const view = await createWithTicket(h, maya, "A readout lands.", "k");
    expect(await fire(h, view.watchId, "1")).toEqual({ fired: true });
    const firing = h.db
      .prepare<[], { delivery_route: string; delivered_at: number | null }>(
        "SELECT delivery_route, delivered_at FROM subscription_firings",
      )
      .get();
    expect(firing).toEqual({ delivery_route: "plugin", delivered_at: null });
    expect(h.service.ownerDelivery(view.watchId)?.firings.map((f) => f.state)).toEqual(["sending"]);
    // It waits for a session, and none has connected yet.
    expect(h.service.ownerDelivery(view.watchId)).toMatchObject({
      route: { kind: "stream", open: false },
      lastConnectedAt: null,
    });
    const ticketId = h.db.prepare<[], { id: string }>("SELECT id FROM mcp_event_tickets").get()!.id;
    h.db
      .prepare(
        "INSERT INTO mcp_event_streams (id, access_grant_id, ticket_id, watch_id, opened_at, closed_at) VALUES ('st-gone', 'grant-maya', ?, ?, ?, ?)",
      )
      .run(ticketId, view.watchId, NOW - 60_000, NOW - 30_000);
    expect(h.service.ownerDelivery(view.watchId)?.lastConnectedAt).toBe(NOW - 30_000);
    // Nothing is queued for a webhook.
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM mcp_event_deliveries").get()).toEqual({ n: 0 });
  });

  it("puts the keeper's own webhooks ahead of its stream", async () => {
    const view = await createWithTicket(h, maya, "A readout lands.", "k");
    seedEndpoint(h.db, { id: "ep", grantId: "grant-maya", dialect: "mcp" });
    expect(h.service.get(maya, view.watchId).route).toMatchObject({ kind: "webhook" });
  });

  it("puts the owner's connection hook ahead of a ticket, open stream or not, but behind an open sign-in stream", async () => {
    const view = await createWithTicket(h, maya, "A readout lands.", "k");
    expect(h.service.get(maya, view.watchId).route).toEqual({ kind: "stream", open: false });
    const hook = setConnectionHook(h.db, {
      grantId: "grant-maya",
      url: "https://hook.example.com/in",
      secret: "whsec_fictional",
      rotate: false,
      actorTokenId: null,
      now: h.now,
    });
    expect(hook.outcome).toBe("saved");
    expect(h.service.get(maya, view.watchId).route).toMatchObject({ kind: "hook" });
    // A client given a ticket that it streams with still yields to the hook.
    const ticketId = h.db.prepare<[], { id: string }>("SELECT id FROM mcp_event_tickets").get()!.id;
    h.db
      .prepare(
        "INSERT INTO mcp_event_streams (id, access_grant_id, ticket_id, watch_id, opened_at) VALUES ('st-t', 'grant-maya', ?, ?, ?)",
      )
      .run(ticketId, view.watchId, NOW);
    expect(h.service.get(maya, view.watchId).route).toMatchObject({ kind: "hook" });
    // A stream opened with the connection's sign-in is the keeper's own
    // choice, like a webhook: it takes the firing while it is open.
    h.db
      .prepare(
        "INSERT INTO mcp_event_streams (id, access_grant_id, watch_id, opened_at) VALUES ('st-s', 'grant-maya', NULL, ?)",
      )
      .run(NOW);
    expect(h.service.get(maya, view.watchId).route).toEqual({ kind: "stream", open: true });
    h.db.prepare("UPDATE mcp_event_streams SET closed_at = ? WHERE id = 'st-s'").run(NOW);
    expect(h.service.get(maya, view.watchId).route).toMatchObject({ kind: "hook" });
    // Without the hook, the ticket's open stream is the route.
    h.db.prepare("DELETE FROM mcp_event_subscriptions WHERE registered_by = 'owner'").run();
    expect(h.service.get(maya, view.watchId).route).toEqual({ kind: "stream", open: true });
  });

  it("names an open sign-in stream as the route only while it is open", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    h.db
      .prepare(
        "INSERT INTO mcp_event_streams (id, access_grant_id, watch_id, opened_at) VALUES ('st', 'grant-maya', NULL, ?)",
      )
      .run(NOW);
    expect(h.service.get(maya, view.watchId).route).toEqual({ kind: "stream", open: true });
    h.db.prepare("UPDATE mcp_event_streams SET closed_at = ?").run(NOW);
    expect(h.service.get(maya, view.watchId).route).toEqual({ kind: "none" });
  });

  it("revokes, in the reconcile pass, the tickets of a watch removed another way or whose record ended", async () => {
    const expired = await createWithTicket(h, maya, "A parcel ships.", "1");
    // Its record ends before the other watches have one.
    h.db.prepare("UPDATE subscriptions SET status = 'expired'").run();
    const removed = await createWithTicket(h, maya, "A readout lands.", "2");
    const standing = await createWithTicket(h, maya, "A fictional invoice arrives.", "3");
    // Removed by the owner's own route, which goes around this service.
    h.definitions.watches.delete(removed.watchId);
    await h.service.sweepRevokedConnections();
    const reasons = Object.fromEntries(tickets().map((t) => [t.watch_id, t.revoked_reason]));
    expect(reasons).toEqual({
      [expired.watchId]: null,
      [removed.watchId]: null,
      [standing.watchId]: null,
    });
  });

  it("revokes a watch's tickets when the watch is deleted or its connection is gone", async () => {
    const one = await createWithTicket(h, maya, "A readout lands.", "1");
    const two = await createWithTicket(h, maya, "A parcel ships.", "2");
    await h.service.delete(maya, one.watchId);
    const reasons = () => Object.fromEntries(tickets().map((t) => [t.watch_id, t.revoked_reason]));
    expect(reasons()).toEqual({ [one.watchId]: null, [two.watchId]: null });
    h.db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-maya'").run(NOW);
    await h.service.sweepRevokedConnections();
    expect(reasons()).toEqual({
      [one.watchId]: "connection_gone",
      [two.watchId]: "connection_gone",
    });
  });
});

describe("a watch's instructions", () => {
  const INSTRUCTIONS = "Add the readout to the fictional ledger and post a summary.";
  let h: Harness;
  let maya: ConnectionCaller;
  let jamie: ConnectionCaller;

  beforeEach(() => {
    h = setup();
    maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
    jamie = seedConnection(h.db, "grant-jamie", "Jamie's assistant");
  });
  afterEach(() => h.db.close());

  function decide(watchId: string, decision: "approve" | "keep") {
    const change = getWatchInstructions(h.db, watchId)?.change;
    if (!change) throw new Error("no change waits");
    return decideWatchInstructionsChange(h.db, {
      watchId,
      changeId: change.id,
      decision,
      actorTokenId: null,
      now: h.now,
    });
  }

  it("keeps the instructions and prefer a watch is created with, and shows them on its approval", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: `  ${INSTRUCTIONS}  `,
      prefer: "fresh_run",
    });
    expect(view).toMatchObject({
      status: "pending_approval",
      instructions: INSTRUCTIONS,
      prefer: "fresh_run",
      instructionsChange: null,
    });
    const [approval] = h.subscriptions.listApprovals("pending");
    expect(h.subscriptions.getApproval(approval!.id).instructions).toEqual({
      instructions: INSTRUCTIONS,
      prefer: "fresh_run",
    });
    // A retry of the same create keeps what the first saved.
    await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
      prefer: "fresh_run",
    });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM watch_instructions").get()).toEqual({ n: 1 });
  });

  it("leaves a watch with none saying none, on the view and on its approval", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    expect(view).toMatchObject({ instructions: null, prefer: null, instructionsChange: null });
    const [approval] = h.subscriptions.listApprovals("pending");
    expect(h.subscriptions.getApproval(approval!.id)).not.toHaveProperty("instructions");
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM watch_instructions").get()).toEqual({ n: 0 });
  });

  it("refuses blank instructions or ones past the cap", async () => {
    for (const instructions of ["   ", "x".repeat(2_001)]) {
      await expect(
        h.service.create(maya, {
          condition: "A readout lands.",
          idempotencyKey: "k",
          instructions,
        }),
      ).rejects.toMatchObject({ code: "invalid" });
    }
  });

  it("gives them to the privacy policy's review as the watch is created", async () => {
    const policy = seedConnection(h.db, "grant-policy", "Policy assistant", { watches: "policy" });
    h.verdict = "ask";
    await h.service.create(policy, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
      prefer: "same_conversation",
    });
    expect(h.reviews).toHaveLength(1);
    expect(h.reviews[0]!.instructions).toEqual({
      instructions: INSTRUCTIONS,
      prefer: "same_conversation",
    });
  });

  it("keeps serving the approved version while a change waits, and swaps it only once approved", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
      prefer: "same_conversation",
    });
    const changed = await h.service.changeInstructions(maya, view.watchId, {
      instructions: "Archive the readout instead.",
    });
    expect(changed).toMatchObject({
      instructions: INSTRUCTIONS,
      prefer: "same_conversation",
      instructionsChange: {
        instructions: "Archive the readout instead.",
        // A field left out keeps what the approved version says.
        prefer: "same_conversation",
      },
    });
    expect(h.instructionChanges).toEqual([
      { watchId: view.watchId, changeId: getWatchInstructions(h.db, view.watchId)!.change!.id },
    ]);
    // Firings and questions about them read the approved version meanwhile.
    expect(h.service.firingWatchContext(view.watchId)).toEqual({
      watchId: view.watchId,
      label: null,
      purpose: null,
      instructions: INSTRUCTIONS,
      prefer: "same_conversation",
    });

    // A second change builds on the one that waits, and replaces it.
    await h.service.changeInstructions(maya, view.watchId, { prefer: "fresh_run" });
    expect(h.service.get(maya, view.watchId).instructionsChange).toMatchObject({
      instructions: "Archive the readout instead.",
      prefer: "fresh_run",
    });

    expect(decide(view.watchId, "approve")).toMatchObject({ outcome: "approved" });
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      instructions: "Archive the readout instead.",
      prefer: "fresh_run",
      instructionsChange: null,
    });
    expect(h.service.firingWatchContext(view.watchId)).toMatchObject({
      instructions: "Archive the readout instead.",
      prefer: "fresh_run",
    });
  });

  it("keeps the approved version when the owner declines a change", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    await h.service.changeInstructions(maya, view.watchId, { instructions: null });
    expect(h.service.get(maya, view.watchId).instructionsChange).toMatchObject({
      instructions: null,
    });
    expect(decide(view.watchId, "keep")).toMatchObject({ outcome: "kept" });
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      instructions: INSTRUCTIONS,
      instructionsChange: null,
    });
  });

  it("tells the agent's plugin and the owner's surfaces where a change stands", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    expect(lastLifecycle(h, view.watchId)).not.toHaveProperty("instructions");
    const told = h.decisionsChanged;
    await h.service.changeInstructions(maya, view.watchId, {
      instructions: "Archive the readout instead.",
    });
    expect(h.decisionsChanged).toBe(told + 1);
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      state: "approved",
      instructions: "pending",
      reason: "Change awaiting your approval.",
    });
    const change = getWatchInstructions(h.db, view.watchId)!.change!;
    expect(h.service.ownerInstructionChanges().get(view.watchId)).toEqual({
      id: change.id,
      requestedAt: new Date(change.requestedAt).toISOString(),
    });
    expect(h.service.ownerPendingDecisions()).toEqual({
      total: 1,
      newWatches: 0,
      instructionChanges: 1,
      watchIds: [view.watchId],
    });

    decide(view.watchId, "approve");
    await h.service.ownerChanged(view.watchId, "instructions");
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      state: "approved",
      instructions: "approved",
      reason: "You approved its new instructions.",
    });
    expect(h.service.ownerPendingDecisions().total).toBe(0);

    h.now += 1;
    await h.service.changeInstructions(maya, view.watchId, { instructions: "Something else." });
    decide(view.watchId, "keep");
    await h.service.ownerChanged(view.watchId, "instructions");
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      instructions: "kept",
      reason: "You kept its current instructions.",
    });
  });

  it("says who declined a watch: the owner, or the privacy policy", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    h.db
      .prepare(
        "INSERT OR IGNORE INTO devices (id, name, kind, paired_at) VALUES ('device-owner', 'Owner phone', 'ios', 1)",
      )
      .run();
    const [approval] = h.subscriptions.listApprovals();
    await h.subscriptions.resolveApproval(
      { deviceId: "device-owner", tokenId: null },
      approval!.id,
      "deny",
    );
    await h.service.publishLifecycleChanges();
    expect(h.service.get(maya, view.watchId)).toMatchObject({
      status: "denied",
      deniedBy: "user",
    });
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      state: "denied",
      reason: "The owner declined this watch.",
    });

    h.db.prepare("UPDATE subscription_approvals SET resolved_by = 'policy'").run();
    await h.service.publishLifecycleChanges();
    expect(h.service.get(maya, view.watchId).deniedBy).toBe("privacy_policy");
    expect(lastLifecycle(h, view.watchId)).toMatchObject({
      reason: "The privacy policy declined this watch.",
    });
  });

  it("counts new watches waiting for the owner among the pending decisions", async () => {
    const view = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    expect(h.service.ownerPendingDecisions()).toEqual({
      total: 1,
      newWatches: 1,
      instructionChanges: 0,
      watchIds: [view.watchId],
    });
  });

  it("counts only approvals about a watch among the pending decisions", async () => {
    await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    // An approval whose plan names no watch waits on the owner elsewhere.
    h.db
      .prepare(
        `UPDATE subscription_revisions
            SET compiled_plan_json = json_set(compiled_plan_json, '$.predicate.kind', 'not-a-watch')`,
      )
      .run();
    expect(h.service.ownerPendingDecisions()).toEqual({
      total: 0,
      newWatches: 0,
      instructionChanges: 0,
      watchIds: [],
    });
  });

  it("leaves out an instruction change whose connection is gone", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    await h.service.changeInstructions(maya, view.watchId, { instructions: "Something else." });
    expect(h.service.ownerPendingDecisions().instructionChanges).toBe(1);
    expect(h.service.ownerInstructionChanges().has(view.watchId)).toBe(true);

    h.db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-maya'").run(h.now);

    // The owner's list and pages leave it out as the count does.
    expect(h.service.ownerInstructionChanges().has(view.watchId)).toBe(false);

    expect(h.service.ownerPendingDecisions()).toEqual({
      total: 0,
      newWatches: 0,
      instructionChanges: 0,
      watchIds: [],
    });
  });

  it("decides only the change the owner read", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    await h.service.changeInstructions(maya, view.watchId, { instructions: "First change." });
    const read = getWatchInstructions(h.db, view.watchId)!.change!.id;
    await h.service.changeInstructions(maya, view.watchId, { instructions: "Second change." });
    expect(
      decideWatchInstructionsChange(h.db, {
        watchId: view.watchId,
        changeId: read,
        decision: "approve",
        actorTokenId: null,
        now: h.now,
      }),
    ).toEqual({ outcome: "none" });
    expect(h.service.get(maya, view.watchId).instructions).toBe(INSTRUCTIONS);
  });

  it("withdraws a waiting change that the agent takes back", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    await h.service.changeInstructions(maya, view.watchId, { instructions: "Something else." });
    await h.service.changeInstructions(maya, view.watchId, { instructions: INSTRUCTIONS });
    expect(h.service.get(maya, view.watchId).instructionsChange).toBeNull();
    expect(h.instructionChanges).toHaveLength(1);
  });

  it("says why a pause cannot be honoured, in a sentence for the agent", async () => {
    const pending = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
    });
    await expect(h.service.setPaused(maya, pending.watchId, true)).rejects.toMatchObject({
      code: "conflict",
      message: "Only an approved watch can be paused or resumed.",
    });
  });

  it("reports Watches turned off while a create compiled as unavailable, not as a request id clash", async () => {
    let release!: () => void;
    h.compileGate = new Promise((resolve) => (release = resolve));
    const creating = h.service.create(maya, {
      condition: "A fictional invoice arrives.",
      idempotencyKey: "lab-off",
    });
    const settled = expect(creating).rejects.toMatchObject({ code: "unavailable" });
    await vi.waitFor(() => expect(h.compileCalls).toBeGreaterThan(0));
    h.enabled = false;
    release();
    await settled;
  });

  it("takes no change while the watch waits for approval, nor from another connection", async () => {
    const pending = await h.service.create(maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    await expect(
      h.service.changeInstructions(maya, pending.watchId, { instructions: "Sooner." }),
    ).rejects.toMatchObject({ code: "conflict" });
    const view = await createApproved(h, maya, {
      condition: "A parcel ships.",
      idempotencyKey: "k-2",
    });
    await expect(
      h.service.changeInstructions(jamie, view.watchId, { instructions: "Mine now." }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      h.service.changeInstructions(maya, view.watchId, { instructions: "x".repeat(2_001) }),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(getWatchInstructions(h.db, view.watchId)).toBeNull();
  });

  it("is unavailable while Watches is off", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    h.enabled = false;
    await expect(
      h.service.changeInstructions(maya, view.watchId, { instructions: "Later." }),
    ).rejects.toMatchObject({ code: "unavailable" });
    await expect(
      h.service.create(maya, {
        condition: "A parcel ships.",
        idempotencyKey: "k-2",
        instructions: INSTRUCTIONS,
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("carries the approved prefer in a firing's event, never the instructions", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
      prefer: "fresh_run",
    });
    await h.service.changeInstructions(maya, view.watchId, { prefer: "same_conversation" });
    await fire(h, view.watchId, "1");
    const [event] = events(h, "grant-maya");
    expect(JSON.parse(event!.data_json)).toMatchObject({ prefer: "fresh_run" });
    expect(event!.data_json).not.toContain("ledger");
  });

  it("forgets them with the watch, and the sweep forgets those of a watch gone another way", async () => {
    const view = await createApproved(h, maya, {
      condition: "A readout lands.",
      idempotencyKey: "k",
      instructions: INSTRUCTIONS,
    });
    await h.service.delete(maya, view.watchId);
    expect(getWatchInstructions(h.db, view.watchId)).toBeNull();

    const other = await createApproved(h, maya, {
      condition: "A parcel ships.",
      idempotencyKey: "k-2",
      instructions: INSTRUCTIONS,
    });
    h.definitions.watches.delete(other.watchId);
    await h.service.sweepRevokedConnections();
    expect(getWatchInstructions(h.db, other.watchId)).toBeNull();
  });
});

describe("push lifecycle while compiling", () => {
  it("issues a scoped ticket before the model finishes and preserves approval transitions", async () => {
    const h = setup();
    try {
      const maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
      const other = seedConnection(h.db, "grant-other", "Other assistant");
      let release!: () => void;
      h.compileGate = new Promise((resolve) => {
        release = resolve;
      });
      const input = {
        condition: "A fictional planning memo arrives.",
        idempotencyKey: "lifecycle-slow",
      };
      const start = await h.service.start(maya, input, 5);
      expect(start.status).toBe("compiling");
      if (start.status !== "compiling") throw new Error("expected slow compilation");
      const ticket = await h.service.issueTicket(maya, start.watchId);
      expect(ticket.watchId).toBe(start.watchId);
      await expect(h.service.issueTicket(other, start.watchId)).rejects.toMatchObject({
        code: "not_found",
      });
      release();
      const ready = await h.service.start(maya, input, 1_000);
      expect(ready).toMatchObject({
        status: "ready",
        watch: { watchId: start.watchId, status: "pending_approval", firingCount: 0 },
      });
      const states = () =>
        h.db
          .prepare<[string], { data_json: string }>(
            "SELECT data_json FROM mcp_events WHERE watch_id = ? AND event_name = 'omnesis.watch.lifecycle' ORDER BY sequence",
          )
          .all(start.watchId)
          .map((row) => JSON.parse(row.data_json).state);
      expect(states()).toEqual(["compiling", "compiled", "awaiting_approval"]);
      const approval = h.subscriptions.listApprovals()[0]!;
      h.db
        .prepare(
          "INSERT INTO devices (id, name, kind, paired_at) VALUES ('device-owner', 'Owner phone', 'ios', 1)",
        )
        .run();
      await h.subscriptions.resolveApproval(
        { deviceId: "device-owner", tokenId: null },
        approval.id,
        "approve",
      );
      await h.service.publishLifecycleChanges();
      expect(states().at(-1)).toBe("approved");
      await h.service.publishLifecycleChanges();
      expect(states().filter((state) => state === "approved")).toHaveLength(1);
    } finally {
      h.db.close();
    }
  });
});

describe("replay rate owner confirmation", () => {
  for (const estimate of [
    {
      perDay: 20,
      basis: "firings" as const,
      samples: [{ seq: 12, detail: "fictional corpus sample" }],
    },
    { perDay: 1, basis: "nominations" as const, samples: [], unavailableRevisions: 2 },
  ]) {
    it(`holds ${estimate.perDay}/day with ${estimate.unavailableRevisions ?? 0} unavailable revisions before policy approval`, async () => {
      const h = setup();
      try {
        const maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
        h.firingEstimate = estimate;
        const watch = await h.service.create(maya, {
          condition: "A planning memo arrives.",
          idempotencyKey: "rate-confirmation",
        });
        expect(watch.status).toBe("pending_approval");
        const approval = h.subscriptions.getApproval(h.subscriptions.listApprovals()[0]!.id);
        expect(approval.firingEstimate).toMatchObject({
          watchId: watch.watchId,
          perDay: estimate.perDay,
          requiresOwnerApproval: true,
        });
        expect(JSON.stringify(approval.firingEstimate)).not.toContain("fictional corpus sample");
        expect(watch).not.toHaveProperty("firingEstimate");
      } finally {
        h.db.close();
      }
    });
  }

  it("leaves a quiet complete replay eligible for ordinary policy approval", async () => {
    const h = setup();
    try {
      const maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
      h.firingEstimate = { perDay: 1, basis: "firings", samples: [] };
      const watch = await h.service.create(maya, {
        condition: "A planning memo arrives.",
        idempotencyKey: "quiet-rate",
      });
      expect(watch.status).toBe("active");
    } finally {
      h.db.close();
    }
  });

  it("gives webhook clients time to subscribe before warning that no route exists", async () => {
    const h = setup({ noRouteGraceMs: 20 });
    try {
      const maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
      const watch = await h.service.create(maya, {
        condition: "A planning memo arrives.",
        idempotencyKey: "late-webhook",
      });
      expect(watch.status).toBe("active");
      expect(h.noRoute).toEqual([]);
      seedEndpoint(h.db, { id: "ep-late", grantId: "grant-maya", dialect: "chatgpt" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(h.noRoute).toEqual([]);
    } finally {
      h.db.close();
    }
  });
});

it("hydrates matching sample documents only for owner approval and watch detail", async () => {
  const sampleTitle = "Fictional depot receipt";
  const sourceId = "example:depot";
  const docId = "d1e2f3a4-0000-4000-8000-000000000001";
  const lookedUp: number[] = [];
  const h = setup({
    ownerWatchSample: (seq) => {
      lookedUp.push(seq);
      return seq === 7 ? { docId, sourceId, title: sampleTitle } : null;
    },
  });
  try {
    const caller = seedConnection(h.db, "grant-example", "Fictional assistant", {
      watches: "policy",
    });
    h.firingEstimate = {
      perDay: 20,
      basis: "firings",
      samples: [{ seq: 7 }, { seq: 7 }, { seq: 8 }],
    };
    const watch = await h.service.create(caller, {
      condition: "A depot receipt arrives.",
      idempotencyKey: "owner-samples",
    });
    const approval = h.subscriptions.getApproval(h.subscriptions.listApprovals()[0]!.id);
    expect(approval.firingEstimate?.samples).toEqual([
      { seq: 7, docId, sourceId, title: sampleTitle },
      { seq: 8 },
    ]);
    expect(h.service.ownerDelivery(watch.watchId)?.firingEstimate?.samples).toEqual(
      approval.firingEstimate?.samples,
    );
    expect(lookedUp).toEqual([7, 8, 7, 8]);
    expect(JSON.stringify(watch)).not.toContain(sampleTitle);
    expect(JSON.stringify(h.service.get(caller, watch.watchId))).not.toContain(sampleTitle);
    const events = h.db
      .prepare("SELECT data_json FROM mcp_events WHERE watch_id = ?")
      .all(watch.watchId);
    expect(JSON.stringify(events)).not.toContain(sampleTitle);
    expect(JSON.stringify(events)).not.toContain(docId);
    expect(JSON.stringify(events)).not.toContain(sourceId);
  } finally {
    h.db.close();
  }
});

describe("unknown replay forecast", () => {
  it("requires the owner's decision when compilation had no usable replay, which the hook can give", async () => {
    const h = setup();
    try {
      const maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
      h.firingEstimate = null;
      const watch = await h.service.create(maya, {
        condition: "A planning memo arrives.",
        idempotencyKey: "unknown-rate",
      });
      expect(watch.status).toBe("pending_approval");
      const approval = h.subscriptions.getApproval(h.subscriptions.listApprovals()[0]!.id);
      expect(approval.firingEstimate).toMatchObject({
        perDay: null,
        autoApprovedPerDay: 10,
        requiresOwnerApproval: true,
      });
      const hook = h.subscriptions.getApprovalHookState(approval.id);
      await h.subscriptions.resolveApprovalFromHook(approval.id, "approve", hook.snapshot);
      expect(h.subscriptions.getApproval(approval.id)).toMatchObject({
        status: "approved",
        resolvedBy: "hook",
      });
    } finally {
      h.db.close();
    }
  });

  it("lets a bounded handful of unreadable revisions stand, and holds an unbounded or large one", async () => {
    const cases = [
      // Two unreadable revisions that could at most add a fraction of a firing a day.
      { ceilingPerDay: 0.1, owner: false, status: "active" },
      // Had they all matched, the rate could exceed the limit.
      { ceilingPerDay: 12, owner: true, status: "pending_approval" },
      // A stateful watch: no bound, so the rate is unknown.
      { ceilingPerDay: undefined, owner: true, status: "pending_approval" },
    ] as const;
    for (const [index, { ceilingPerDay, owner, status }] of cases.entries()) {
      const h = setup();
      try {
        const maya = seedConnection(h.db, "grant-maya", "Maya's assistant", { watches: "policy" });
        h.firingEstimate = {
          perDay: 0,
          basis: "firings",
          samples: [],
          unavailableRevisions: 2,
          ...(ceilingPerDay === undefined ? {} : { ceilingPerDay }),
        };
        const watch = await h.service.create(maya, {
          condition: "A planning memo arrives.",
          idempotencyKey: `unreadable-${index}`,
        });
        expect(watch.status).toBe(status);
        expect(h.service.ownerFiringEstimate(watch.watchId)).toMatchObject({
          unavailableRevisions: 2,
          requiresOwnerApproval: owner,
        });
      } finally {
        h.db.close();
      }
    }
  });
});

describe("firingEstimateNeedsOwner", () => {
  it("asks for the owner only when the rate is unknown, too high, or could be too high", () => {
    expect(firingEstimateNeedsOwner({ perDay: null }, 10)).toBe(true);
    expect(firingEstimateNeedsOwner({ perDay: 11 }, 10)).toBe(true);
    expect(firingEstimateNeedsOwner({ perDay: 10 }, 10)).toBe(false);
    expect(firingEstimateNeedsOwner({ perDay: 0, unavailableRevisions: 2 }, 10)).toBe(true);
    expect(
      firingEstimateNeedsOwner({ perDay: 0, unavailableRevisions: 2, ceilingPerDay: 0.05 }, 10),
    ).toBe(false);
    expect(
      firingEstimateNeedsOwner({ perDay: 0, unavailableRevisions: 2, ceilingPerDay: 10 }, 10),
    ).toBe(false);
    expect(
      firingEstimateNeedsOwner({ perDay: 9, unavailableRevisions: 40, ceilingPerDay: 10.5 }, 10),
    ).toBe(true);
  });
});

describe("privacy-safe compiler refusal explanations", () => {
  it("projects a prepared reason only at the returning tool boundary and keeps raw prose out of events", async () => {
    const h = setup();
    try {
      const maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
      h.compileRefusal = "A fictional confidential compiler explanation.";
      const prepareRefusalAnswer = vi.fn().mockResolvedValue("task-refusal-fictional");
      const readRefusalAnswer = vi
        .fn()
        .mockResolvedValue("The source does not publish the requested field.");
      await expect(
        h.service.start(maya, {
          condition: "A planning memo arrives.",
          idempotencyKey: "reason-explanation",
          prepareRefusalAnswer,
          readRefusalAnswer,
        }),
      ).rejects.toMatchObject({
        reasons: ["The source does not publish the requested field."],
        refusalAnswerTaskId: "task-refusal-fictional",
      });
      expect(prepareRefusalAnswer).toHaveBeenCalledWith(
        expect.objectContaining({ candidate: h.compileRefusal }),
      );
      const receipts = JSON.stringify(h.db.prepare("SELECT data_json FROM mcp_events").all());
      expect(receipts).not.toContain(h.compileRefusal);
      expect(receipts).not.toContain("The source does not publish the requested field.");
      expect(receipts).toContain("task-refusal-fictional");
    } finally {
      h.db.close();
    }
  });

  it("prepares a slow refusal for its pushed task handle without recording a phantom tool egress", async () => {
    const h = setup();
    try {
      const maya = seedConnection(h.db, "grant-maya", "Maya's assistant");
      h.compileRefusal = "A fictional confidential compiler explanation.";
      let release!: () => void;
      h.compileGate = new Promise((resolve) => {
        release = resolve;
      });
      const prepareRefusalAnswer = vi.fn().mockResolvedValue("task-refusal-slow");
      const readRefusalAnswer = vi.fn().mockResolvedValue("Reviewed explanation");
      const started = await h.service.start(
        maya,
        {
          condition: "A planning memo arrives.",
          idempotencyKey: "reason-slow",
          prepareRefusalAnswer,
          readRefusalAnswer,
        },
        5,
      );
      expect(started.status).toBe("compiling");
      if (started.status !== "compiling") throw new Error("Expected slow compiler");
      await h.service.issueTicket(maya, started.watchId);
      release();
      await vi.waitFor(() =>
        expect(h.service.ownerLifecycle(started.watchId)?.state).toBe("refused"),
      );
      expect(prepareRefusalAnswer).toHaveBeenCalledTimes(1);
      expect(readRefusalAnswer).not.toHaveBeenCalled();
    } finally {
      h.db.close();
    }
  });
});

describe("owner-only replay evidence", () => {
  it.each(["pending_approval", "denied", "active"] as const)(
    "keeps replay evidence private when the watch is %s",
    async (status) => {
      const h = setup();
      try {
        const caller = seedConnection(h.db, "grant-private-replay", "Fictional assistant", {
          watches: "policy",
        });
        const estimate = {
          perDay: 37.625,
          basis: "nominations" as const,
          samples: [{ seq: 724 }],
          unavailableRevisions: 2,
        };
        h.firingEstimate = estimate;
        const created = await h.service.create(caller, {
          condition: "A planning memo arrives.",
          idempotencyKey: "private-replay",
        });
        const approval = h.subscriptions.listApprovals()[0]!;
        if (status !== "pending_approval") {
          h.db
            .prepare(
              "INSERT INTO devices (id, name, kind, paired_at) VALUES ('device-replay-owner', 'Owner phone', 'ios', 1)",
            )
            .run();
          await h.subscriptions.resolveApproval(
            { deviceId: "device-replay-owner", tokenId: null },
            approval.id,
            status === "active" ? "approve" : "deny",
          );
        }
        const view = h.service.get(caller, created.watchId);
        expect(view.status).toBe(status);
        for (const external of [created, view, h.service.list(caller)]) {
          expect(JSON.stringify(external)).not.toMatch(
            /"firingEstimate"|"perDay"|"samples"|"unavailableRevisions"/,
          );
        }
        const owner = h.service.ownerDelivery(created.watchId);
        expect(owner?.firingEstimate).toMatchObject(estimate);
        expect(h.subscriptions.getApproval(approval.id).firingEstimate).toMatchObject(estimate);
        const events = h.db
          .prepare("SELECT data_json FROM mcp_events WHERE watch_id = ?")
          .all(created.watchId);
        expect(JSON.stringify(events)).not.toMatch(
          /"firingEstimate"|"perDay"|"samples"|"unavailableRevisions"/,
        );
      } finally {
        h.db.close();
      }
    },
  );
});
