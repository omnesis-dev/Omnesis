// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Watches a connected app owns.
 *
 * A connection is an MCP client holding an access grant, with no paired
 * device. It asks for a watch in prose, exactly as a paired agent does over
 * `POST /subscriptions`: the same compile, the same definition, the same
 * anchor among the subscriptions, the same approval by the privacy policy or
 * the operator. What differs is where a firing goes. A device is woken over its
 * own connection; a connection is told through its MCP event log, an event that
 * carries identifiers and the connection's own words and nothing from the
 * corpus. It learns what the watch saw by asking Answer about the firing, which
 * is what {@link ConnectionWatchService.authorizeFiringAnswer} admits.
 *
 * A watch is named by its Watch V2 definition id, which stays the same when its
 * anchor is re-minted.
 */

import { createHash, randomUUID } from "node:crypto";
import { assertNever, createLogger } from "@omnesis/core";
import { refusalSentence } from "@omnesis/watch";
import {
  keptWatchLifecycle,
  ownsWatchLifecycle,
  watchCompileEstimateIds,
  watchFiringEstimate,
  type WatchLifecycleInstructions,
  type WatchLifecycleState,
} from "../mcp/events/lifecycle.js";
import { lastAnchorsOwnedBy, wakeDelivery, type AnchorRow } from "../watch/anchors.js";
import { isSpentAnchorStatus, isStandingAnchorStatus } from "../watch/anchor-order.js";
import { ANCHOR_CONNECTION_GONE_NOTE, isUnarmedNote, stoppedCause } from "../watch/health.js";
import { pausedBy, type WatchPauses } from "../watch/pause.js";
import {
  claudeTaskAllowsAsk,
  getWatchHook,
  watchesWithTaskAwaitingOwner,
  type WatchHook,
} from "../mcp/events/watch-hook.js";
import { encodeCursor } from "../mcp/events/protocol.js";
import { liveTicketHolders, type TicketRevokedReason } from "../mcp/events/stream-store.js";
import {
  CLAUDE_TASK_TRIGGER_ORIGIN,
  claudeTaskTriggerId,
  isClaudeTaskToken,
} from "../mcp/events/claude-task.js";
import { LiveCompileTranscripts, type CompileObserver } from "../watch/compile-live.js";
import {
  fallbackExternalAgentIdentity,
  privacyExternalAgentIdentities,
} from "../privacy/presentation.js";
import { connectionGrantLive } from "./connection-owner.js";
import { TestSpacing } from "./test-spacing.js";
import { connectionWatchRoute, type WatchRoute } from "./watch-route.js";
import {
  hostWatchAgentOfColumns,
  MAX_WATCH_THREAD_CHARS,
  hostWatchAgentColumns,
  sameHostWatchAgent,
  watchKeeperLive,
  type HostWatchAgent,
} from "./host-watch-agent.js";
import {
  recentConnectionFiringDeliveries,
  watchStreamPresence,
  type FiringDeliveryView,
} from "./store-firing-delivery.js";
import {
  validateConnectionFiringAnswerAuthority,
  type ConnectionFiringAnswerAuthority,
} from "./connection-firing-authority.js";
import {
  getSubscriptionCompiledPlan,
  listSubscriptionApprovals,
  subscriptionOwnerIdForGrant,
} from "./store-queries.js";
import { isWatchV2Plan } from "./watch-v2-plan.js";
import {
  getWatchInstructions,
  hasWatchInstructions,
  MAX_WATCH_INSTRUCTIONS_CHARS,
  watchesWithInstructions,
  type WatchInstructionsState,
  type WatchInstructionsVersion,
  type WatchPrefer,
} from "./watch-instructions.js";
import { SubscriptionServiceError } from "./service.js";
import { CompileQueue, type CompileQueueLimits } from "./compile-queue.js";
import type { FiringItemReader } from "../watch/firing-items.js";
import type { FiringItem, RefusalCode } from "@omnesis/watch";
import type { SubscriptionService, ConnectionSubscriptionCaller } from "./service.js";
import type { AuthorWatchRequest, AuthorWatchResult } from "../watch/authoring.js";
import type { PrivacyExternalAgentIdentity } from "@omnesis/types/privacy";
import type { StoredWatch, WatchDefinitionStore } from "../watch/definitions.js";
import type { CompilesInFlight } from "../watch/in-flight-requests.js";
import type { McpToolInvocationAuditInput } from "../access/types.js";
import type { RecordedAnswerEgress } from "../privacy/store-types.js";
import type { WriteGate } from "../write-gate.js";
import type { WebhookTestResult } from "../mcp/events/delivery-service.js";
import type { Db } from "../data/types.js";
import type { SubscriptionApprovalDetail } from "@omnesis/types";
import type { WatchOwnerSample } from "../watch/owner-sample.js";

export type { ConnectionFiringAnswerAuthority };

const log = createLogger("gateway:subscriptions").child("connection-watches");

/**
 * How many watches one connection may keep at once.
 *
 * Counted over the watches that still stand — every definition it owns that
 * has not finished, whose record is not denied, revoked or expired — together
 * with the creates of its still compiling.
 */
export const MAX_CONNECTION_WATCHES = 25;

/** The replay rate above which a watch waits for its owner, unless configured. */
export const DEFAULT_AUTO_APPROVED_FIRINGS_PER_DAY = 10;

/**
 * Whether a compile-time firing estimate needs the owner's explicit review:
 * the rate is unknown, above the limit, or could be above it had the
 * historical bodies the replay could not read all matched. Unreadable bodies
 * whose worst case stays within the limit leave the estimate standing.
 */
export function firingEstimateNeedsOwner(
  estimate: { perDay: number | null; unavailableRevisions?: number; ceilingPerDay?: number },
  limit: number,
): boolean {
  if (estimate.perDay === null || estimate.perDay > limit) return true;
  if ((estimate.unavailableRevisions ?? 0) === 0) return false;
  return estimate.ceilingPerDay === undefined || estimate.ceilingPerDay > limit;
}

/** Why a request whose compile a gateway restart cut short has no watch. */
const RESTARTED_WHILE_COMPILING =
  "The gateway restarted before this watch finished compiling. Create a new request.";

/**
 * An unexpected failure of a watch call, for the log: one line of its kind,
 * message and cause, never the call's arguments.
 */
export function watchErrorSummary(error: unknown): string {
  const text =
    error instanceof Error
      ? `${error.name}: ${error.message}${error.cause instanceof Error ? ` (cause ${error.cause.name}: ${error.cause.message})` : ""}`
      : String(error);
  return text.replace(/\s+/gu, " ").slice(0, 500);
}

/** Records and endpoints one sweep pass retires at most. */
const SWEEP_BATCH = 50;

/** The authenticated connection asking. Resolved by the MCP layer from its bearer. */
export interface ConnectionCaller {
  grantId: string;
  principalId: string;
  credentialId: string;
  /** The connection's display name. */
  connectionName: string;
  /**
   * The agent host's agent making the call, verified from the host's
   * assertion, on a connection bound to an agent host. It keeps, reads and
   * asks about only its own watches; a caller without one reaches only the
   * watches no agent keeps.
   */
  agent?: HostWatchAgent;
}

/** A watch's keeper: the connection, and the agent host's agent when one keeps it. */
interface WatchKeeper {
  grantId: string;
  agent: HostWatchAgent | null;
}

function keeperOfCaller(caller: ConnectionCaller): WatchKeeper {
  return { grantId: caller.grantId, agent: caller.agent ?? null };
}

/**
 * The prefix scoping a keeper's request keys. A connection without agents
 * keeps the bare grant, which is what its stored watches' keys carry; each
 * agent of an agent host has its own, so one agent reusing another's request
 * id never collects the other's watch.
 */
function keeperKey(keeper: WatchKeeper): string {
  const base = `grant:${keeper.grantId}`;
  return keeper.agent === null
    ? base
    : `${base}\u0000agent:${keeper.agent.issuer}\u0000${keeper.agent.person}\u0000${keeper.agent.agent}`;
}

/** One watch as its connection reads it: its own words and the lifecycle, nothing else. */
export interface ConnectionWatchView {
  approvalId?: string;
  watchId: string;
  /** The condition, in the words the connection asked in. */
  condition: string;
  label: string | null;
  /** What the connection said it wants the watch for. */
  purpose: string | null;
  status: "pending_approval" | "active" | "paused" | "denied" | "revoked" | "expired" | "held";
  createdAt: string;
  lastFiredAt: string | null;
  firingCount: number;
  /** Where its firings go now. */
  route: WatchRoute;
  /**
   * The Claude scheduled task the watch delivers to, when it has one: one its
   * agent supplied waits for the user to confirm it, and takes no firing
   * until then.
   */
  deliverTo: { kind: "claude_task"; triggerId: string; confirmed: boolean } | null;
  /** Why the gateway stopped it, when `status` is `held`. */
  heldReason?: string;
  /** Who declined it, when `status` is `denied` and that is known. */
  deniedBy?: "user" | "privacy_policy";
  /** The thread the agent named when it asked, carried in every firing. */
  thread: string | null;
  /** What the agent said to do when the watch fires, as approved. */
  instructions: string | null;
  /** Whether a firing should continue the conversation that made the watch or start fresh. */
  prefer: WatchPrefer | null;
  /** A change of the two above the agent asked for, waiting for the user. */
  instructionsChange: {
    instructions: string | null;
    prefer: WatchPrefer | null;
    requestedAt: string;
  } | null;
}

/**
 * What a run woken by one of a watch's firings is told about the watch when
 * it asks about the firing: its own words, never what it saw.
 */
export interface FiringWatchContext {
  watchId: string;
  label: string | null;
  purpose: string | null;
  /** The approved instructions; a change still waiting for the user is not here. */
  instructions: string | null;
  prefer: WatchPrefer | null;
}

/** A change to a watch's instructions: a field left out keeps its value, null clears it. */
export interface WatchInstructionsPatch {
  instructions?: string | null;
  prefer?: WatchPrefer | null;
}

export type ConnectionWatchErrorCode =
  /** The condition could not be compiled; `reasons` say why in a fixed vocabulary. */
  | "unsupported_condition"
  /** Nothing decided about the request: compiling is closed or timed out. Retry. */
  | "busy"
  /** No model is assigned to compile watches; retrying cannot help until the owner assigns one. */
  | "no_compiler"
  /**
   * The request cannot be honoured as asked, and an unchanged retry will not
   * help. The message is a fixed sentence saying why, written for the agent.
   */
  | "conflict"
  /** The request id already names a different watch of this connection. */
  | "request_conflict"
  /** The connection already keeps {@link MAX_CONNECTION_WATCHES} standing watches. */
  | "limit"
  /** A field is out of bounds. */
  | "invalid"
  /** No such watch or firing belongs to this connection. */
  | "not_found"
  /** The watch is still compiling, so only reading or deleting it can act on it yet. */
  | "compiling"
  /** Watches are off, or this connection may not own watches right now. */
  | "unavailable";

export class ConnectionWatchError extends Error {
  override readonly name = "ConnectionWatchError";

  constructor(
    readonly code: ConnectionWatchErrorCode,
    message: string,
    /** For `unsupported_condition`: fixed safe sentences or a freshly released Answer projection. */
    readonly reasons: readonly string[] = [],
    readonly refusalCodes: readonly RefusalCode[] = [],
    readonly refusalAnswerTaskId?: string,
  ) {
    super(message);
  }
}

/** An instruction change waiting for the owner, as a watch row names it. */
export interface WatchInstructionsChangeRef {
  readonly id: string;
  /** ISO time the agent asked. */
  readonly requestedAt: string;
}

/** What the owner did to a connection's watch. */
export type OwnerWatchChange = "paused" | "resumed" | "instructions";

/** What waits for the owner's decision across Watches. */
export interface OwnerPendingDecisions {
  total: number;
  /** New watches waiting for the owner's approval. */
  newWatches: number;
  /** Changes of a watch's instructions an agent asked for. */
  instructionChanges: number;
  /** Approved watches whose delivery still needs a decision. */
  taskConfirmations?: number;
  /** The watches those decisions are about. */
  watchIds: string[];
}

/** A task an Answer about one of this connection's firings started. */
export interface ConnectionFiringTask {
  firingId: string;
  /** The owner the task runs under: the firing's record's own. */
  ownerId: string;
}

export interface ConnectionWatchServiceDeps {
  readonly notifyPendingApprovals?: () => Promise<void>;
  readonly maxAutoApprovedFiringsPerDay?: () => number;
  /** Internal lookup only, after the connection has been authorized. */
  readonly firingFocus?: {
    refs: (watchId: string, eventKey: string) => readonly FiringItem[];
    read: FiringItemReader;
  };
  /** Owner-authorized projection only; never used in MCP responses or events. */
  readonly ownerWatchSample?: (seq: number) => WatchOwnerSample | null;
  readonly db: Db;
  readonly writeGate: Pick<
    WriteGate,
    | "retireConnectionSubscriptions"
    | "finalizeConnectionFiringAnswerEgress"
    | "proposeWatchHook"
    | "saveWatchInstructions"
    | "requestWatchInstructionsChange"
    | "removeWatchInstructions"
    | "removeWatchHook"
    | "issueMcpEventTicket"
    | "revokeMcpEventTickets"
  > &
    Partial<Pick<WriteGate, "recordWatchLifecycle" | "removeWatchCompileEstimate">>;
  /** A thunk: the subscription service is built after this one. */
  readonly subscriptions: () => SubscriptionService | undefined;
  readonly definitions: Pick<WatchDefinitionStore, "list" | "get" | "findByRequestKey">;
  /** The same authoring path every other asker compiles through. */
  readonly authorWatch: (input: AuthorWatchRequest) => Promise<AuthorWatchResult>;
  /** Remove a watch definition and the runtime state it leaves. */
  readonly retireWatch: (watchId: string) => Promise<void>;
  /**
   * Stop a running watch whose connection may not own watches right now, and
   * say why on the watch. Only a running watch is stopped, so a hold somebody
   * else wrote first keeps its own reason.
   */
  readonly hold?: (watchId: string, note: string) => Promise<void>;
  /**
   * Send one delivery test of a watch's event to every webhook that receives
   * it, now; absent where nothing can send one.
   */
  readonly sendRouteTest?: (input: {
    grantId: string;
    agent: HostWatchAgent | null;
    watchId: string;
    condition: string;
    label: string | null;
    thread: string | null;
  }) => Promise<WebhookTestResult[]>;
  /**
   * Tell the owner that a watch just created started with no route, so its
   * firings would reach no agent. Called once per created watch that runs.
   */
  readonly onCreatedWithoutRoute?: (watchId: string) => Promise<void>;
  /** How long a watch whose ticket follows may wait for a route; {@link NO_ROUTE_GRACE_MS} by default. */
  readonly noRouteGraceMs?: number;
  /** Tell the owner an agent asked to change what one of its watches does when it fires. */
  readonly onInstructionsChangeRequested?: (change: {
    watchId: string;
    changeId: string;
  }) => Promise<void>;
  /**
   * Tell the owner's surfaces that what waits for their decision changed: an
   * agent asked to change a watch's instructions, or withdrew a change.
   */
  readonly onOwnerDecisionsChanged?: () => void;
  /**
   * Tell the owner's surfaces that the requests still compiling changed: one
   * was asked for, started after waiting, or settled.
   */
  readonly onCompilingChanged?: () => void;
  /** How many compiles run at once; {@link COMPILE_QUEUE_LIMITS} by default. */
  readonly compileLimits?: Partial<CompileQueueLimits>;
  /**
   * Pause and resume a watch's definition, which is what the runtime reads.
   * Absent where no runtime runs watches; pausing then refuses.
   */
  readonly pauses?: WatchPauses;
  /** Whether Watches is enabled in Omnesis Lab. */
  readonly enabled: () => boolean;
  /**
   * The origin a Claude task's trigger address must have: Anthropic's, unless
   * a test gateway named a loopback stand-in at start.
   */
  readonly claudeTaskOrigin?: string;
  /** Whether the gateway is still willing to start a compile. */
  readonly compiles?: Pick<CompilesInFlight, "open">;
  readonly now?: () => number;
}

const MAX_CONDITION_CHARS = 4_000;
/**
 * How long `start` waits for a compile before answering that it is still
 * compiling. A compile runs a model and usually takes one to several minutes;
 * agents give up on a tool call long before that, and one that gives up asks
 * again, often in other words. Answering within a few seconds with the watch's
 * id lets the agent follow the compile with `get_watch` instead, and a compile
 * that does finish this fast is still answered with its watch.
 */
export const CREATE_WAIT_MS = 3_000;
/**
 * How long a watch whose client's plugin asks for a delivery ticket after
 * creating it may run without a route before the owner is told.
 */
export const NO_ROUTE_GRACE_MS = 2 * 60_000;
/** How long a finished compile's outcome is kept for the retry that collects it. */
const SETTLED_KEEP_MS = 10 * 60_000;

/** A connection watch's route and latest firings, as the owner's watch page shows them. */
export interface ConnectionWatchDelivery {
  firingEstimate?: SubscriptionApprovalDetail["firingEstimate"] | null;
  route: WatchRoute;
  /** The watch's own hook, an agent's unconfirmed task included; null when it has none. */
  hook: WatchHook | null;
  /** The connection that keeps the watch, which a Claude task's asking defaults to. */
  grantId: string;
  /**
   * For a push-stream route: when a session that receives the watch was last
   * connected — now while one is — or null when none was in the last week.
   * What a firing still sending waits for. Absent for any other route.
   */
  lastConnectedAt?: number | null;
  firings: FiringDeliveryView[];
}

/** A Claude scheduled task an agent asks a watch to deliver to. */
export interface ClaudeTaskDestination {
  kind: "claude_task";
  /** The task's API trigger address. */
  url: string;
  /** The task's bearer token. Stored for sending, never shown or logged. */
  token: string;
}

/** What a route test did: the route it used and each receiver's answer. */
export interface WatchRouteTest {
  route: WatchRoute;
  results: WebhookTestResult[];
}

/** What a connection asks for when it creates a watch. */
export interface WatchRefusalCandidate {
  watchId: string;
  requestId: string;
  condition: string;
  purpose?: string;
  candidate: string;
}

export interface ConnectionWatchCreateInput {
  prepareRefusalAnswer?: (candidate: WatchRefusalCandidate) => Promise<string | null>;
  readRefusalAnswer?: (taskId: string) => Promise<string | null>;
  condition: string;
  label?: string;
  purpose?: string;
  /** The host's name for the conversation an agent host's agent asks from. */
  thread?: string;
  /** A Claude scheduled task to deliver to, which the owner confirms. */
  deliverTo?: ClaudeTaskDestination;
  /** What to do when the watch fires, approved with the watch. */
  instructions?: string;
  /** How a run woken by a firing should start, approved with the watch. */
  prefer?: WatchPrefer;
  /**
   * The client's plugin asks for a delivery ticket right after the watch is
   * made, so a watch without a route is reported to the owner only if it
   * still has none once {@link NO_ROUTE_GRACE_MS} has passed.
   */
  ticketFollows?: boolean;
  idempotencyKey: string;
}

/**
 * A receive-only bearer that opens `events/stream` for one watch's firings,
 * and the cursor its first stream starts from, including the compilation
 * receipts that preceded ticket issuance.
 */
export interface DeliveryTicket {
  watchId: string;
  ticket: string;
  cursor: string;
}

/**
 * What `start` hands back: the watch, or word that it is still compiling.
 *
 * `queuedAhead` is present while the request waits for a compile slot: how
 * many other requests wait ahead of it.
 */
export type ConnectionWatchStart =
  | { status: "ready"; watch: ConnectionWatchView }
  | { status: "compiling"; requestId: string; watchId: string; queuedAhead?: number };

/**
 * A create request that has not become a watch, as its connection reads it
 * by the watch id `start` answered with: still compiling, or refused while
 * compiling. Its fields are the ones a watch has, as far as the request
 * knows them; nothing about it fires or has a route yet.
 */
export interface ConnectionWatchRequestView extends Omit<
  ConnectionWatchView,
  "status" | "approvalId" | "heldReason" | "deniedBy" | "route"
> {
  status: "compiling" | "refused";
  /**
   * `pending` while it compiles: its route is decided once it is a watch.
   * `none` once refused: nothing will ever be delivered.
   */
  route: { kind: "pending" } | { kind: "none" };
  /** Why it was refused, in fixed sentences, when `status` is `refused`. */
  refusedReason?: string;
  /** The Answer task that explains a refusal, read with `get_answer_status`. */
  refusalAnswerTaskId?: string;
  /** While it waits for a compile slot: how many other requests wait ahead of it. */
  queuedAhead?: number;
}

/** What a connection reads about one of its watches, or a create request of its that has none yet. */
export type ConnectionWatchReport = ConnectionWatchView | ConnectionWatchRequestView;

interface CompileInFlight {
  watchId: string;
  conversationKey?: string;
  keeper: WatchKeeper;
  promise: Promise<ConnectionWatchView>;
  requestId: string;
  conditionKey: string;
  grantId: string;
  condition: string;
  label: string | null;
  purpose: string | null;
  thread: string | null;
  /** The instructions and prefer the request asked for, which the watch is reviewed with. */
  version: WatchInstructionsVersion;
  startedAt: number;
  settledAt: number | null;
  /**
   * Aborted when its connection deletes it while it compiles: the compile
   * stops and gives up its slot, whatever it made is removed at once, and
   * nothing about it is published.
   */
  withdrawal: AbortController;
}

/** A watch as the owner's Audit page names it. */
export interface WatchDescription {
  watchId: string;
  condition: string;
  label: string | null;
}

/** A connection's request still compiling, for the owner's Watches page. */
export interface CompilingWatchRequest {
  conversationKey?: string;
  grantId: string;
  requestId: string;
  /** The id the watch will keep once compiled. */
  watchId: string;
  condition: string;
  label: string | null;
  startedAt: number;
  /** While it waits for a compile slot: how many other requests wait ahead of it. */
  queuedAhead?: number;
}
const MAX_LABEL_CHARS = 200;
const MAX_PURPOSE_CHARS = 500;
/** How many of a watch's latest firings its page shows. */
const RECENT_FIRINGS = 10;

/**
 * A connection's request as the owner's watch page reads it while it has no
 * watch: still compiling, or refused while compiling.
 */
export interface OwnerCompilingWatch {
  id: string;
  name: string;
  status: "compiling" | "refused";
  /** When it was asked for, which the watch keeps once compiled. */
  addedAt: string;
  condition: string;
  label: string | null;
  purpose: string | null;
  instructions: string | null;
  prefer: WatchInstructionsVersion["prefer"];
  requestId: string;
  externalAgent: PrivacyExternalAgentIdentity;
  /** The ledger run the compile is stored under once it settles. */
  compile: { runId: string | null; startedAt: number };
  refusedReason?: string;
  /** While it waits for a compile slot: how many other requests wait ahead of it. */
  queuedAhead?: number;
}

export class ConnectionWatchService {
  private readonly now: () => number;
  /** What each request is compiling, as it happens, for the owner's watch page. */
  readonly liveCompiles: LiveCompileTranscripts;
  /**
   * Creates each connection has in flight, counted against its limit while
   * they compile. Taken and returned synchronously around the await, so two
   * creates racing on one gateway cannot both pass a limit one of them fills.
   */
  private readonly creating = new Map<string, number>();
  private readonly creatingWatchIds = new Set<string>();
  /** Compiles in progress or recently finished, by request key and by sentence. */
  private readonly compiles = new Map<string, CompileInFlight>();
  private readonly compilesByCondition = new Map<string, string>();
  /** The compiles that run at once, and the order the rest wait in. */
  private readonly compileQueue: CompileQueue;
  /** Route tests of each watch, spaced. */
  private readonly routeTests = new TestSpacing();
  /**
   * The request keys of creates carrying a destination while they compile.
   * The watch's record is made before the destination can be stored against
   * the watch, and it must already wait for the owner then.
   */
  private readonly destinationsCompiling = new Set<string>();
  /**
   * The instructions of creates while they compile, by request key. The
   * watch's record is reviewed before the instructions can be stored against
   * the watch, and the review reads them.
   */
  private readonly instructionsCompiling = new Map<string, WatchInstructionsVersion>();

  constructor(private readonly deps: ConnectionWatchServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.liveCompiles = new LiveCompileTranscripts(this.now);
    this.compileQueue = new CompileQueue(deps.compileLimits, ({ waiting, started }) => {
      for (const watchId of started) this.liveCompiles.queued(watchId, null);
      for (const [watchId, ahead] of waiting) this.liveCompiles.queued(watchId, ahead);
      if (started.length > 0 || waiting.size > 0) this.deps.onCompilingChanged?.();
    });
  }

  /**
   * Create a watch, answering within {@link CREATE_WAIT_MS} either way.
   *
   * A compile still running then is left to finish, and the answer carries
   * the watch id it will have, which `read` follows. A repeat of a request
   * still compiling, under its own id or with the same sentence under a new
   * one, joins that compile instead of starting another; once it finishes, a
   * repeat collects its outcome, refusal included.
   *
   * A connection may have several requests compiling at once. A bounded
   * number compile together (see {@link CompileQueue}); the rest wait their
   * turn, and the answer says how many wait ahead. A request whose watch
   * already exists is answered with that watch as always.
   *
   * A failure after the watch was made answers with the watch, never an
   * error: the agent would otherwise make it again.
   */
  async start(
    caller: ConnectionCaller,
    input: ConnectionWatchCreateInput,
    waitMs: number = CREATE_WAIT_MS,
  ): Promise<ConnectionWatchStart> {
    this.forgetSettledCompiles();
    // Checked before joining a compile already in flight, so a request that
    // only shares its condition with an earlier one is refused on its own terms.
    this.validateCreate(caller, input);
    const keeper = keeperOfCaller(caller);
    const scope = keeperKey(keeper);
    const requestKey = `${scope}\u0000${input.idempotencyKey}`;
    // A retry under a new requestId joins the compile of the same condition
    // only when it names the same destination; a different task is a
    // different request.
    // The same holds for different instructions.
    const destination =
      input.deliverTo === undefined &&
      input.instructions === undefined &&
      input.prefer === undefined
        ? ""
        : createHash("sha256")
            .update(
              JSON.stringify([
                input.deliverTo?.url ?? null,
                input.deliverTo?.token ?? null,
                input.instructions?.trim() ?? null,
                input.prefer ?? null,
              ]),
            )
            .digest("hex");
    const conditionKey = `${scope}\u0000${input.condition.trim().toLowerCase()}\u0000${destination}`;
    const conversationKey = input.thread
      ? createHash("sha256").update(`${scope}\u0000${input.thread}`).digest("hex")
      : undefined;
    let entry =
      this.compiles.get(requestKey) ??
      this.compiles.get(this.compilesByCondition.get(conditionKey) ?? "");
    if (entry === undefined) {
      const made = this.deps.definitions.findByRequestKey(requestKey)?.id;
      const reserved = made ?? randomUUID();
      const created: CompileInFlight = {
        watchId: reserved,
        keeper,
        ...(conversationKey ? { conversationKey } : {}),
        promise: Promise.resolve() as unknown as Promise<ConnectionWatchView>,
        requestId: input.idempotencyKey,
        conditionKey,
        grantId: caller.grantId,
        condition: input.condition.trim(),
        label: input.label?.trim() || null,
        purpose: input.purpose?.trim() || null,
        thread: input.thread?.trim() || null,
        version: {
          instructions: input.instructions?.trim() || null,
          prefer: input.prefer ?? null,
        },
        startedAt: this.now(),
        settledAt: null,
        withdrawal: new AbortController(),
      };
      // Only a request that will compile is shown compiling.
      const observe = made === undefined ? this.liveCompiles.start(reserved) : undefined;
      created.promise = this.create(
        caller,
        input,
        reserved,
        conversationKey,
        created.withdrawal.signal,
        created.startedAt,
        observe,
      );
      const settled = (): void => {
        created.settledAt = this.now();
        if (observe) this.liveCompiles.finish(reserved, this.settledStatus(keeper, reserved));
        this.deps.onCompilingChanged?.();
      };
      created.promise.then(settled, settled);
      this.compiles.set(requestKey, created);
      this.compilesByCondition.set(conditionKey, requestKey);
      entry = created;
    }
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
      timer.unref?.();
    });
    try {
      const created = await Promise.race([entry.promise, waited]);
      if (created !== null) return { status: "ready", watch: created };
      const ahead = this.compileQueue.ahead(entry.watchId);
      return {
        status: "compiling",
        requestId: entry.requestId,
        watchId: entry.watchId,
        ...(ahead === null ? {} : { queuedAhead: ahead }),
      };
    } catch (error) {
      if (!(error instanceof ConnectionWatchError)) {
        log.warn(`Creating watch ${entry.watchId} failed: ${watchErrorSummary(error)}`);
        const made = this.deps.definitions.get(entry.watchId);
        if (made && ownedBy(made, keeper)) {
          return { status: "ready", watch: this.viewOne(keeper, made) };
        }
        throw error;
      }
      if (
        error instanceof ConnectionWatchError &&
        error.refusalAnswerTaskId &&
        input.readRefusalAnswer
      ) {
        const reason = await input.readRefusalAnswer(error.refusalAnswerTaskId).catch(() => null);
        if (reason)
          throw new ConnectionWatchError(
            error.code,
            error.message,
            [reason],
            error.refusalCodes,
            error.refusalAnswerTaskId,
          );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Every connection's request still compiling, oldest first.
   *
   * Held in memory only: a compile does not survive a restart, so a request
   * that was compiling when the gateway stopped is simply gone, and its agent
   * asks again.
   */
  compiling(): CompilingWatchRequest[] {
    return [...this.compiles.values()]
      .filter((entry) => entry.settledAt === null)
      .sort((a, b) => a.startedAt - b.startedAt)
      .map(({ grantId, requestId, watchId, condition, label, startedAt, conversationKey }) => {
        const ahead = this.compileQueue.ahead(watchId);
        return {
          ...(conversationKey ? { conversationKey } : {}),
          grantId,
          requestId,
          watchId,
          condition,
          label,
          startedAt,
          ...(ahead === null ? {} : { queuedAhead: ahead }),
        };
      });
  }

  /**
   * A connection's request that has no watch, for the owner: still compiling,
   * or refused while compiling for as long as it is remembered. Null for
   * anything else, a request that became a watch included.
   */
  ownerCompiling(watchId: string): OwnerCompilingWatch | null {
    if (this.deps.definitions.get(watchId)) return null;
    const entry = [...this.compiles.values()].find((each) => each.watchId === watchId);
    if (!entry) return null;
    const view = this.requestView(entry.keeper, watchId);
    if (!view) return null;
    const ownerId = subscriptionOwnerIdForGrant(entry.grantId);
    return {
      id: watchId,
      name: view.label ?? view.condition,
      status: view.status,
      addedAt: view.createdAt,
      condition: view.condition,
      label: view.label,
      purpose: view.purpose,
      instructions: view.instructions,
      prefer: view.prefer,
      requestId: entry.requestId,
      externalAgent:
        privacyExternalAgentIdentities(this.deps.db, [ownerId]).get(ownerId) ??
        fallbackExternalAgentIdentity(),
      compile: {
        runId: this.liveCompiles.read(watchId)?.runId ?? null,
        startedAt: entry.startedAt,
      },
      ...(view.refusedReason ? { refusedReason: view.refusedReason } : {}),
      ...(view.queuedAhead === undefined ? {} : { queuedAhead: view.queuedAhead }),
    };
  }

  /** A settled request's status as the owner reads it: its watch's, or why it has none. */
  private settledStatus(keeper: WatchKeeper, watchId: string): string | null {
    try {
      const watch = this.deps.definitions.get(watchId);
      if (watch) return this.viewOne(keeper, watch).status;
      return this.requestView(keeper, watchId)?.status ?? null;
    } catch (error) {
      log.warn(`Could not read watch ${watchId} after it compiled: ${watchErrorSummary(error)}`);
      return null;
    }
  }

  /**
   * A create request of this keeper's that has no watch, as `read` reports
   * it: still compiling, or refused while compiling, restart included. Null
   * for anything else, a request whose watch exists or was deleted included.
   */
  private requestView(keeper: WatchKeeper, watchId: string): ConnectionWatchRequestView | null {
    const scope = keeperKey(keeper);
    const entry = [...this.compiles.values()].find(
      (each) => each.watchId === watchId && keeperKey(each.keeper) === scope,
    );
    const base = (condition: string, startedAt: number) => ({
      watchId,
      condition,
      label: entry?.label ?? null,
      purpose: entry?.purpose ?? null,
      createdAt: new Date(startedAt).toISOString(),
      lastFiredAt: null,
      firingCount: 0,
      route: { kind: "none" } as const,
      deliverTo: null,
      thread: entry?.thread ?? null,
      instructions: entry?.version.instructions ?? null,
      prefer: entry?.version.prefer ?? null,
      instructionsChange: null,
    });
    if (entry && entry.settledAt === null) {
      const ahead = this.compileQueue.ahead(watchId);
      return {
        ...base(entry.condition, entry.startedAt),
        route: { kind: "pending" },
        status: "compiling",
        ...(ahead === null ? {} : { queuedAhead: ahead }),
      };
    }
    const last = keptWatchLifecycle(this.deps.db, keeper, watchId);
    if (!last) return null;
    // A compile with no outcome on record that no longer runs here was cut
    // short by a restart.
    const cutShort =
      (last.state === "compiling" || last.state === "compiled") &&
      entry === undefined &&
      !this.creatingWatchIds.has(watchId);
    if (last.state !== "refused" && !cutShort) return null;
    return {
      ...base(entry?.condition ?? last.label ?? "", entry?.startedAt ?? last.firstAt),
      status: "refused",
      refusedReason: cutShort
        ? RESTARTED_WHILE_COMPILING
        : (last.reason ?? "The watch could not be created."),
      ...(last.refusalAnswerTaskId ? { refusalAnswerTaskId: last.refusalAnswerTaskId } : {}),
    };
  }

  /**
   * Stop a request of this keeper's still compiling: a waiting one never
   * starts, and a running one's compile is stopped and gives up its slot to
   * the next in line; whatever it made before it stopped is removed. False
   * when the keeper has no such request.
   */
  private async withdrawCompile(keeper: WatchKeeper, watchId: string): Promise<boolean> {
    const scope = keeperKey(keeper);
    for (const [key, entry] of this.compiles) {
      if (entry.watchId !== watchId || entry.settledAt !== null) continue;
      if (keeperKey(entry.keeper) !== scope) continue;
      entry.withdrawal.abort();
      this.compileQueue.withdraw(watchId);
      this.compiles.delete(key);
      if (this.compilesByCondition.get(entry.conditionKey) === key) {
        this.compilesByCondition.delete(entry.conditionKey);
      }
      await this.lifecycle(keeper, watchId, "ended", entry.label);
      log.info(`Watch ${watchId} was deleted by its connection while it compiled`);
      return true;
    }
    return false;
  }

  /**
   * A watch as the owner's Audit page names it: its condition and label, or
   * null for a watch that is gone. For the owner only, so it reads any
   * connection's watch.
   */
  describe(watchId: string): WatchDescription | null {
    const watch = this.deps.definitions.get(watchId);
    if (!watch) return null;
    const declared = wakeDelivery(watch.dsl);
    return {
      watchId: watch.id,
      condition: requestOf(watch) ?? watch.name,
      label: declared?.kind === "connection" ? declared.label : null,
    };
  }

  /** Drop compile outcomes nobody has come back for. */
  private forgetSettledCompiles(): void {
    const cutoff = this.now() - SETTLED_KEEP_MS;
    for (const [key, entry] of this.compiles) {
      if (entry.settledAt !== null && entry.settledAt < cutoff) {
        this.compiles.delete(key);
        if (this.compilesByCondition.get(entry.conditionKey) === key) {
          this.compilesByCondition.delete(entry.conditionKey);
        }
      }
    }
  }

  /** Refuse a create request that can never succeed, with the reason as the agent should read it. */
  private validateCreate(
    caller: ConnectionCaller,
    input: ConnectionWatchCreateInput,
  ): {
    keeper: ReturnType<typeof keeperOfCaller>;
    condition: string;
    label: string | undefined;
    purpose: string | undefined;
    thread: string | undefined;
    version: WatchInstructionsVersion;
  } {
    const keeper = keeperOfCaller(caller);
    const condition = input.condition.trim();
    const label = input.label?.trim();
    const purpose = input.purpose?.trim();
    const thread = input.thread?.trim();
    if (condition.length === 0 || condition.length > MAX_CONDITION_CHARS) {
      throw new ConnectionWatchError(
        "invalid",
        `A condition is 1 to ${MAX_CONDITION_CHARS} characters.`,
      );
    }
    if (label !== undefined && (label.length === 0 || label.length > MAX_LABEL_CHARS)) {
      throw new ConnectionWatchError("invalid", `A label is 1 to ${MAX_LABEL_CHARS} characters.`);
    }
    if (purpose !== undefined && (purpose.length === 0 || purpose.length > MAX_PURPOSE_CHARS)) {
      throw new ConnectionWatchError(
        "invalid",
        `A purpose is 1 to ${MAX_PURPOSE_CHARS} characters.`,
      );
    }
    if (
      thread !== undefined &&
      (thread.length === 0 || thread.length > MAX_WATCH_THREAD_CHARS || keeper.agent === null)
    ) {
      throw new ConnectionWatchError(
        "invalid",
        keeper.agent === null
          ? "A thread is named only by an agent host's agent."
          : `A thread is 1 to ${MAX_WATCH_THREAD_CHARS} characters.`,
      );
    }
    if (input.idempotencyKey.length === 0 || input.idempotencyKey.length > 200) {
      throw new ConnectionWatchError("invalid", "A requestId is 1 to 200 characters.");
    }
    const deliverTo = input.deliverTo;
    if (deliverTo !== undefined) {
      const origin = this.deps.claudeTaskOrigin ?? CLAUDE_TASK_TRIGGER_ORIGIN;
      if (claudeTaskTriggerId(deliverTo.url, origin) === null) {
        throw new ConnectionWatchError(
          "invalid",
          `deliverTo accepts only a Claude scheduled task's API trigger address, exactly ${origin}/v1/claude_code/routines/trig_…/fire.`,
        );
      }
      if (!isClaudeTaskToken(deliverTo.token)) {
        throw new ConnectionWatchError(
          "invalid",
          "deliverTo.token must be the task's API token: 16 to 1024 visible characters with no spaces.",
        );
      }
    }
    const version: WatchInstructionsVersion = {
      instructions: validInstructions(input.instructions),
      prefer: input.prefer ?? null,
    };
    return { keeper, condition, label, purpose, thread, version };
  }

  /**
   * Compile a condition into a watch this connection owns, waiting for the
   * compile to finish; `start` is what answers an agent.
   *
   * Idempotent on `idempotencyKey` within the connection: a retry returns the
   * watch the first call made rather than compiling a second one. The record
   * then waits for the privacy policy or the operator, as an agent's request
   * does; the returned status says which.
   */
  async create(
    caller: ConnectionCaller,
    input: ConnectionWatchCreateInput,
    reservedWatchId: string = randomUUID(),
    conversationKey?: string,
    /** Aborted when the connection deletes the request while it compiles. */
    withdrawal: AbortSignal = new AbortController().signal,
    /** When the request was made; the watch is dated by it. */
    requestedAt: number = this.now(),
    /** Told the compile's progress, for the owner's live view of it. */
    observeCompile?: CompileObserver,
  ): Promise<ConnectionWatchView> {
    this.requireAvailable(caller);
    const { keeper, condition, label, purpose, thread, version } = this.validateCreate(
      caller,
      input,
    );
    const deliverTo = input.deliverTo;
    const withdrawn = (): boolean => withdrawal.aborted;
    // Scoped to the keeper, because the key is a name the client chose and two
    // connections, or two agents of one host, can choose the same one.
    const requestKey = `${keeperKey(keeper)}\u0000${input.idempotencyKey}`;
    const retried = this.deps.definitions.findByRequestKey(requestKey);
    if (retried === null) {
      const inFlight = this.creating.get(caller.grantId) ?? 0;
      if (this.standingWatchCount(caller.grantId) + inFlight >= MAX_CONNECTION_WATCHES) {
        throw new ConnectionWatchError(
          "limit",
          `A connection keeps at most ${MAX_CONNECTION_WATCHES} watches that have not ended, including any still being created. Delete one first.`,
        );
      }
      if (this.deps.compiles && !this.deps.compiles.open) {
        throw new ConnectionWatchError(
          "busy",
          "This gateway is restarting and did not start compiling. Ask again in a moment.",
        );
      }
      this.creating.set(caller.grantId, inFlight + 1);
    }
    if (deliverTo !== undefined) this.destinationsCompiling.add(requestKey);
    if (hasWatchInstructions(version)) this.instructionsCompiling.set(requestKey, version);
    let result: AuthorWatchResult | undefined;
    let releaseSlot: (() => void) | undefined;
    try {
      if (retried === null) this.creatingWatchIds.add(reservedWatchId);
      if (retried === null) {
        await this.lifecycle(keeper, reservedWatchId, "compiling", label ?? condition);
        // Deleted while its log was written: it never joins the line, and its
        // log ends again, after the entry that landed late.
        if (withdrawn()) {
          await this.lifecycle(keeper, reservedWatchId, "ended", label ?? condition);
          throw new ConnectionWatchError("not_found", "This watch was deleted while it compiled.");
        }
        // A retry of a request that already made its watch compiles nothing,
        // so only a new request waits for a slot.
        const slot = await this.compileQueue.acquire(reservedWatchId, caller.grantId);
        if ("withdrawn" in slot) {
          throw new ConnectionWatchError("not_found", "This watch was deleted while it compiled.");
        }
        releaseSlot = slot.release;
        // A deletion frees the slot at once, for the next in line, rather
        // than when the stopped compile has finished unwinding.
        withdrawal.addEventListener("abort", slot.release, { once: true });
        if (withdrawn()) {
          throw new ConnectionWatchError("not_found", "This watch was deleted while it compiled.");
        }
        if (this.deps.compiles && !this.deps.compiles.open) {
          throw new ConnectionWatchError(
            "busy",
            "This gateway is restarting and did not start compiling. Ask again in a moment.",
          );
        }
      }
      result = await this.deps.authorWatch({
        watchId: reservedWatchId,
        onFiringEstimate: async (watchId, estimate) => {
          await this.deps.writeGate.recordWatchLifecycle?.({
            ...keeper,
            watchId,
            state: "compiled",
            label: label ?? condition,
            firingEstimate: estimate
              ? {
                  perDay: estimate.perDay,
                  basis: estimate.basis,
                  samples: estimate.samples.map(({ seq }) => ({ seq })),
                  ...(estimate.unavailableRevisions
                    ? { unavailableRevisions: estimate.unavailableRevisions }
                    : {}),
                  ...(estimate.ceilingPerDay !== undefined
                    ? { ceilingPerDay: estimate.ceilingPerDay }
                    : {}),
                  ...(estimate.shortWindowDays !== undefined
                    ? { shortWindowDays: estimate.shortWindowDays }
                    : {}),
                }
              : { perDay: null, basis: "firings", samples: [] },
            now: this.now(),
          });
        },
        ...(conversationKey ? { conversationKey } : {}),
        request: condition,
        delivery: {
          kind: "mcp-event",
          wake: {
            kind: "connection",
            grantId: caller.grantId,
            ...(keeper.agent ? { agent: keeper.agent } : {}),
          },
          ...(label === undefined ? {} : { label }),
          ...(purpose === undefined ? {} : { purpose }),
          ...(thread === undefined ? {} : { thread }),
        },
        authoredBy: "integration",
        requestKey,
        requestedAt: new Date(requestedAt).toISOString(),
        ...(retried === null && observeCompile ? { observeCompile } : {}),
        signal: withdrawal,
      });
      // Only the request that made the watch proposes its task: a retry of a
      // request that already made it never puts a task back after the owner
      // removed one, or swaps in another while the owner is reading.
      if (
        retried === null &&
        deliverTo !== undefined &&
        !withdrawn() &&
        (result.status === "installed" || result.status === "unarmed")
      ) {
        await this.proposeDestination(keeper.grantId, result.watch.id, deliverTo, purpose);
      }
      if (
        hasWatchInstructions(version) &&
        !withdrawn() &&
        (result.status === "installed" || result.status === "unarmed")
      ) {
        await this.deps.writeGate.saveWatchInstructions({
          grantId: keeper.grantId,
          watchId: result.watch.id,
          version,
          now: this.now(),
        });
      }
    } catch (error) {
      // A request its connection deleted already ended on its log.
      if (!withdrawn() && this.deps.definitions.findByRequestKey(requestKey) === null) {
        await this.lifecycle(
          keeper,
          reservedWatchId,
          "refused",
          label ?? condition,
          "The gateway could not finish creating this watch. Try again later.",
        ).catch(() => undefined);
      }
      throw error;
    } finally {
      // Settled either way: a compile that timed out installed nothing, and a
      // retry carries its destination and instructions again.
      if (releaseSlot) {
        withdrawal.removeEventListener("abort", releaseSlot);
        releaseSlot();
      }
      this.creatingWatchIds.delete(reservedWatchId);
      this.destinationsCompiling.delete(requestKey);
      this.instructionsCompiling.delete(requestKey);
      if (retried === null) {
        const left = (this.creating.get(caller.grantId) ?? 1) - 1;
        if (left > 0) this.creating.set(caller.grantId, left);
        else this.creating.delete(caller.grantId);
      }
    }
    if (withdrawn()) {
      if (result.status === "installed" || result.status === "unarmed") {
        await this.delete(caller, result.watch.id).catch((error: unknown) => {
          log.warn(
            `Could not remove watch ${result.watch.id}, deleted while it compiled: ${watchErrorSummary(error)}`,
          );
        });
      }
      throw new ConnectionWatchError("not_found", "This watch was deleted while it compiled.");
    }
    const refusalAnswerTaskId =
      result.status === "refused" && input.prepareRefusalAnswer
        ? await input
            .prepareRefusalAnswer({
              watchId: reservedWatchId,
              requestId: input.idempotencyKey,
              condition,
              ...(purpose ? { purpose } : {}),
              candidate: result.reasons.join(" "),
            })
            .catch(() => null)
        : null;
    if (result.status !== "installed" && result.status !== "unarmed") {
      const reason =
        result.status === "refused"
          ? result.codes.map(refusalSentence).join(" ")
          : result.status === "no-compiler"
            ? "No model is assigned to compile watches."
            : result.status === "timed-out"
              ? "The compiler did not finish in time."
              : "The watch could not be installed.";
      await this.lifecycle(
        keeper,
        reservedWatchId,
        "refused",
        label ?? condition,
        reason,
        undefined,
        refusalAnswerTaskId ?? undefined,
      );
    }
    switch (result.status) {
      case "timed-out":
        throw new ConnectionWatchError(
          "busy",
          "The model did not finish compiling this watch in time. Try again.",
        );
      case "no-compiler":
        throw new ConnectionWatchError(
          "no_compiler",
          "This gateway has no model assigned for compiling watches.",
        );
      case "refused":
        // Raw compiler prose stays private. The request-safe vocabulary is the
        // fallback; start() can project the separately reviewed Answer only
        // at the actual response boundary.
        log.warn(
          `Refused a connection's watch (${result.codes.join(", ")}): ${result.reasons.join("; ")}`,
        );
        throw new ConnectionWatchError(
          "unsupported_condition",
          "That condition could not be compiled into a watch.",
          result.codes.map(refusalSentence),
          result.codes,
          refusalAnswerTaskId ?? undefined,
        );
      // Only this request's own deletion withdraws its compile, and that is
      // answered above; the arm is here for completeness.
      case "withdrawn":
        throw new ConnectionWatchError("not_found", "This watch was deleted while it compiled.");
      case "conflict":
        if (result.reason === "disabled") {
          throw new ConnectionWatchError("unavailable", "Watches are unavailable.");
        }
        throw new ConnectionWatchError(
          "request_conflict",
          "This request id already names a different watch.",
        );
      case "unarmed":
      case "installed": {
        const created = this.viewOne(keeper, result.watch);

        await this.publishLifecycleChanges();
        // Only a running watch has firings to lose; one that waits for the
        // owner or was refused is not worth a notification.
        if (retried === null && created.status === "active" && created.route.kind === "none") {
          this.tellOwnerNoRouteLater(keeper, created.watchId);
        }
        return created;
      }
    }
  }

  /**
   * Store the Claude task an agent supplied, waiting for the owner. A watch
   * that already has a hook keeps it: an agent's destination never replaces
   * one, and a retry of the same create finds its own.
   */
  private async proposeDestination(
    grantId: string,
    watchId: string,
    deliverTo: ClaudeTaskDestination,
    purpose: string | undefined,
  ): Promise<void> {
    const result = await this.deps.writeGate.proposeWatchHook({
      grantId,
      watchId,
      url: deliverTo.url,
      token: deliverTo.token,
      purpose: purpose ?? null,
      now: this.now(),
    });
    if (result.outcome === "proposed") {
      log.info(`Watch ${watchId} has a Claude task from its agent, waiting for the owner`);
    }
  }

  /**
   * Whether a watch carries a Claude task its agent supplied that the owner
   * has not confirmed, or one it is still being created with. Its record
   * then waits for the owner, never the privacy policy.
   */
  destinationAwaitsOwner(watchId: string): boolean {
    const estimate = watchFiringEstimate(this.deps.db, watchId);
    if (estimate && firingEstimateNeedsOwner(estimate, this.autoApproveLimit())) return true;
    const requestKey = this.deps.definitions.get(watchId)?.requestKey;
    if (requestKey && this.destinationsCompiling.has(requestKey)) return true;
    return getWatchHook(this.deps.db, watchId, this.now())?.awaitingOwner === true;
  }

  /**
   * Tell the owner about a watch without a route once the grace for its
   * plugin's ticket has passed, unless it has a route by then or no longer
   * runs.
   */
  private tellOwnerNoRouteLater(keeper: WatchKeeper, watchId: string): void {
    if (!this.deps.onCreatedWithoutRoute) return;
    const timer = setTimeout(() => {
      try {
        const watch = this.deps.definitions.get(watchId);
        if (!watch || !ownedBy(watch, keeper)) return;
        const later = this.viewOne(keeper, watch);
        if (later.status === "active" && later.route.kind === "none")
          this.tellOwnerNoRoute(watchId);
      } catch (error) {
        log.warn(
          `Could not check watch ${watchId} for a route: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }, this.deps.noRouteGraceMs ?? NO_ROUTE_GRACE_MS);
    timer.unref?.();
  }

  private tellOwnerNoRoute(watchId: string): void {
    const notify = this.deps.onCreatedWithoutRoute;
    if (!notify) return;
    notify(watchId).catch((error: unknown) => {
      log.warn(
        `Could not tell the owner that watch ${watchId} has no route: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** Every watch this caller keeps, newest first. */
  list(caller: ConnectionCaller): ConnectionWatchView[] {
    this.requireEnabled();
    const keeper = keeperOfCaller(caller);
    const records = this.records(keeper);
    const fired = this.firingStats(keeper.grantId);
    return this.ownedWatches(keeper).map((watch) =>
      view(
        watch,
        records.get(watch.id) ?? null,
        fired.get(watch.id),
        this.routeOf(keeper, watch.id),
        getWatchHook(this.deps.db, watch.id, this.now()),
        getWatchInstructions(this.deps.db, watch.id),
      ),
    );
  }

  /** One watch this caller keeps; `not_found` for anything else, another agent's included. */
  get(caller: ConnectionCaller, watchId: string): ConnectionWatchView {
    this.requireEnabled();
    const keeper = keeperOfCaller(caller);
    return this.viewOne(keeper, this.owned(keeper, watchId));
  }

  /**
   * One of this caller's watches by the id `start` answered with, whether it
   * is a watch yet or not: a request still compiling reads as `compiling`,
   * and one refused while compiling as `refused` with its reason. What its
   * agent follows a compile with.
   */
  read(caller: ConnectionCaller, watchId: string): ConnectionWatchReport {
    this.requireEnabled();
    const keeper = keeperOfCaller(caller);
    const watch = this.deps.definitions.get(watchId);
    if (watch && ownedBy(watch, keeper) && !this.stillCreating(keeper, watchId)) {
      return this.viewOne(keeper, watch);
    }
    const request = this.requestView(keeper, watchId);
    if (!request) throw new ConnectionWatchError("not_found", "No such watch.");
    return request;
  }

  /**
   * Whether this keeper's create request for the watch has not settled yet.
   *
   * A create stores the watch before it mints the record that carries it,
   * and minting takes writes of its own, and a policy review for a
   * connection the policy decides for. Read in between, the watch has no
   * record and would look held for want of one, a state its agent would act
   * on although nothing has failed. Until the request settles, the watch
   * reads as the request: still compiling.
   */
  private stillCreating(keeper: WatchKeeper, watchId: string): boolean {
    const scope = keeperKey(keeper);
    for (const entry of this.compiles.values()) {
      if (
        entry.watchId === watchId &&
        entry.settledAt === null &&
        keeperKey(entry.keeper) === scope
      )
        return true;
    }
    return false;
  }

  /**
   * Every watch this caller keeps, after its create requests that have no
   * watch yet: those still compiling, and those refused recently enough to
   * be remembered here. Newest first.
   */
  listAll(caller: ConnectionCaller): ConnectionWatchReport[] {
    const keeper = keeperOfCaller(caller);
    const watches = this.list(caller).filter((watch) => !this.stillCreating(keeper, watch.watchId));
    const scope = keeperKey(keeper);
    const shown = new Set(watches.map((watch) => watch.watchId));
    const requests = [...this.compiles.values()]
      .filter((entry) => keeperKey(entry.keeper) === scope && !shown.has(entry.watchId))
      .sort((a, b) => b.startedAt - a.startedAt)
      .flatMap((entry) => {
        const request = this.requestView(keeper, entry.watchId);
        return request ? [request] : [];
      });
    return [...requests, ...watches];
  }

  /**
   * Send a test of one of this connection's watches through its route now,
   * and say what happened. A watch with no route sends nothing.
   */
  async testRoute(caller: ConnectionCaller, watchId: string): Promise<WatchRouteTest> {
    this.requireAvailable(caller);
    const keeper = keeperOfCaller(caller);
    return this.sendTest(keeper, this.viewOne(keeper, this.owned(keeper, watchId)));
  }

  private async sendTest(keeper: WatchKeeper, watch: ConnectionWatchView): Promise<WatchRouteTest> {
    const { grantId } = keeper;
    // A revoked connection's webhook gets nothing, a test included; a push
    // stream and a poll carry firings only.
    if (
      watch.route.kind === "none" ||
      watch.route.kind === "stream" ||
      watch.route.kind === "poll" ||
      !this.deps.sendRouteTest ||
      !connectionGrantLive(this.deps.db, grantId, this.now())
    ) {
      return { route: watch.route, results: [] };
    }
    if (!this.routeTests.take(watch.watchId, this.now())) {
      throw new ConnectionWatchError(
        "busy",
        "A test of this watch was just sent. Try again in a few seconds.",
      );
    }
    const results = await this.deps.sendRouteTest({
      grantId,
      agent: keeper.agent,
      watchId: watch.watchId,
      condition: watch.condition,
      label: watch.label,
      thread: watch.thread,
    });
    return { route: this.routeOf(keeper, watch.watchId), results };
  }

  /**
   * Pause or resume a watch at its agent's request.
   *
   * The pause is held on the watch itself, so a paused watch matches nothing
   * and the owner's surfaces read the same state the agent does. Resuming
   * continues from now. An agent cannot resume a watch its owner paused, and
   * resuming needs the approval it already had to still stand.
   *
   * Resuming also re-arms a watch Omnesis held because its record could not be
   * made — watches were off on the connection for a while, say — once the
   * connection may own watches again.
   */
  async setPaused(
    caller: ConnectionCaller,
    watchId: string,
    paused: boolean,
  ): Promise<ConnectionWatchView> {
    this.requireAvailable(caller);
    const keeper = keeperOfCaller(caller);
    let watch = this.owned(keeper, watchId);
    if (!paused && watch.status === "paused" && isUnarmedNote(watch.note)) {
      watch = await this.rearm(keeper, watch);
    }
    const anchor = this.records(keeper).get(watchId);
    if (anchor === undefined || (anchor.status !== "active" && anchor.status !== "paused")) {
      throw new ConnectionWatchError(
        "conflict",
        "Only an approved watch can be paused or resumed.",
      );
    }
    const pauses = this.deps.pauses;
    if (!pauses) {
      throw new ConnectionWatchError(
        "unavailable",
        "Watches cannot be paused on this gateway now.",
      );
    }
    if (paused) {
      await pauses.pause(watchId, "agent");
      // The record carries the agent's pause too: a gateway that reads the
      // pause from the record alone still sees it, and where Omnesis holds the
      // watch for another reason the record keeps the agent's wish once that
      // hold lifts.
      if (anchor.status === "active") await this.setAnchorStatus(keeper, anchor, "paused");
    } else {
      if (pausedBy(watch) === "owner") {
        throw new ConnectionWatchError(
          "conflict",
          "The user paused this watch in Omnesis; only they can resume it.",
        );
      }
      // The record carries the agent's pause beside the watch's.
      if (anchor.status === "paused") await this.setAnchorStatus(keeper, anchor, "active");
      const outcome = await pauses.resume(watchId, "agent");
      if (outcome === "owner-paused") {
        throw new ConnectionWatchError(
          "conflict",
          "The user paused this watch in Omnesis; only they can resume it.",
        );
      }
    }
    const latest = this.deps.definitions.get(watchId) ?? watch;
    await this.publishLifecycle(keeper, latest);
    return this.viewOne(keeper, latest);
  }

  /** Move a watch's record to `active` or `paused`, as the connection that keeps it. */
  private async setAnchorStatus(
    keeper: WatchKeeper,
    anchor: AnchorRow,
    status: "active" | "paused",
  ): Promise<void> {
    try {
      await this.subscriptionService().update(
        {
          kind: "connection",
          grantId: keeper.grantId,
          ...(keeper.agent ? { agent: keeper.agent } : {}),
        },
        anchor.subscriptionId,
        { expectedRevision: anchor.revision, status },
      );
    } catch (error) {
      throw mapSubscriptionError(error);
    }
  }

  /**
   * The owner changed one of a connection's watches — paused or resumed it,
   * or decided a change of its instructions — from any surface: tell the
   * agent that keeps it. A watch no connection keeps has nobody to tell.
   */
  async ownerChanged(watchId: string, change: OwnerWatchChange): Promise<void> {
    const keeper = this.keeperOf(watchId);
    const watch = this.deps.definitions.get(watchId);
    if (!keeper || !watch) return;
    // The owner resuming a watch resumes it for its agent too, so the agent's
    // pause its record carries is lifted with it. Any other change leaves the
    // record as it is.
    if (change === "resumed" && watch.status === "active") {
      const anchor = this.records(keeper).get(watchId);
      if (anchor?.status === "paused") await this.setAnchorStatus(keeper, anchor, "active");
    }
    await this.publishLifecycle(keeper, watch);
  }

  /**
   * Instruction changes waiting for the owner, by watch, for the owner's list
   * and pages: the same ones the pending-decisions count holds, so a list never
   * shows a change the badge does not count.
   */
  ownerInstructionChanges(): Map<string, WatchInstructionsChangeRef> {
    const now = this.now();
    const rows = this.deps.db
      .prepare<[], { watch_id: string; change_id: string; change_requested_at: number }>(
        `SELECT watch_id, change_id, change_requested_at FROM watch_instructions
          WHERE change_id IS NOT NULL`,
      )
      .all()
      .filter((row) => this.ownerChangeDecidable(row.watch_id, now));
    return new Map(
      rows.map((row) => [
        row.watch_id,
        { id: row.change_id, requestedAt: new Date(row.change_requested_at).toISOString() },
      ]),
    );
  }

  /**
   * Whether the owner can still decide a change or task waiting on `watchId`. A change
   * on a watch that is gone or retired, or whose connection or keeper is gone,
   * cannot be; the sweep forgets it.
   */
  private ownerChangeDecidable(watchId: string, now: number): boolean {
    const watch = this.deps.definitions.get(watchId);
    if (!watch || watch.status === "retired") return false;
    const keeper = this.keeperOf(watchId);
    return (
      keeper !== null &&
      connectionGrantLive(this.deps.db, keeper.grantId, now) &&
      watchKeeperLive(this.deps.db, keeper.grantId, keeper.agent, now)
    );
  }

  /**
   * Ask the user to change what one of this caller's watches does when it
   * fires. Fields left out keep what the latest version says — the change
   * already waiting, or else the approved one — and null clears one.
   *
   * Only an approved watch takes a change: one still waiting for approval is
   * reviewed with the instructions it was asked with. The change waits for
   * the user, and the approved version keeps serving firings until they
   * decide; a change that says what the approved version says withdraws one
   * that waited.
   */
  async changeInstructions(
    caller: ConnectionCaller,
    watchId: string,
    patch: WatchInstructionsPatch,
  ): Promise<ConnectionWatchView> {
    this.requireAvailable(caller);
    const keeper = keeperOfCaller(caller);
    const watch = this.owned(keeper, watchId);
    const record = this.records(keeper).get(watchId);
    if (record === undefined || (record.status !== "active" && record.status !== "paused")) {
      throw new ConnectionWatchError(
        "conflict",
        record?.status === "pending_approval"
          ? "This watch still waits for the user's approval. Change its instructions once it is approved."
          : "Only an approved watch can have its instructions changed.",
      );
    }
    const state = getWatchInstructions(this.deps.db, watchId);
    const base = state?.change ?? state?.current ?? { instructions: null, prefer: null };
    const version: WatchInstructionsVersion = {
      instructions:
        patch.instructions === undefined
          ? base.instructions
          : validInstructions(patch.instructions),
      prefer: patch.prefer === undefined ? base.prefer : patch.prefer,
    };
    const result = await this.deps.writeGate.requestWatchInstructionsChange({
      grantId: keeper.grantId,
      watchId,
      version,
      now: this.now(),
    });
    const change = result.outcome === "requested" ? result.state.change : null;
    if (change !== null) {
      log.info(`Watch ${watchId} has an instructions change waiting for the owner`);
      const notify = this.deps.onInstructionsChangeRequested;
      notify?.({ watchId, changeId: change.id }).catch((error: unknown) => {
        log.warn(
          `Could not tell the owner that watch ${watchId} asks to change its instructions: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
    // Either way what waits for the owner may have changed: a change that
    // says what the approved version says withdraws one that waited.
    this.deps.onOwnerDecisionsChanged?.();
    await this.publishLifecycle(keeper, watch);
    return this.viewOne(keeper, watch);
  }

  /**
   * The instructions the privacy policy and the owner review with a watch's
   * record: those stored for the watch, or those of the create still
   * compiling it. Null when it has none. A reader.
   */
  instructionsForReview(watchId: string): WatchInstructionsVersion | null {
    const stored = getWatchInstructions(this.deps.db, watchId);
    if (stored) return hasWatchInstructions(stored.current) ? stored.current : null;
    const requestKey = this.deps.definitions.get(watchId)?.requestKey;
    return requestKey ? (this.instructionsCompiling.get(requestKey) ?? null) : null;
  }

  /**
   * What a caller already allowed to ask about one of a watch's firings is
   * told about the watch: its label and purpose, and the approved
   * instructions and preference. The firing's authority decides who may ask;
   * this only reads. Null for a watch no connection keeps.
   */
  firingWatchContext(watchId: string): FiringWatchContext | null {
    const watch = this.deps.definitions.get(watchId);
    const declared = watch ? wakeDelivery(watch.dsl) : null;
    if (declared?.kind !== "connection") return null;
    const current = getWatchInstructions(this.deps.db, watchId)?.current;
    return {
      watchId,
      label: declared.label,
      purpose: declared.purpose,
      instructions: current?.instructions ?? null,
      prefer: current?.prefer ?? null,
    };
  }

  /**
   * For the owner's watch page: a connection's watch's instructions, the
   * approved version and a change that waits. Null for a watch no connection
   * keeps; a state with nothing in it for one that has no instructions.
   */
  ownerInstructions(watchId: string): WatchInstructionsState | null {
    if (this.keeperOf(watchId) === null) return null;
    return (
      getWatchInstructions(this.deps.db, watchId) ?? {
        current: { instructions: null, prefer: null },
        change: null,
      }
    );
  }

  /** A pending subscription already asks for the task in the same review.
   * Only surface a separate decision once the subscription was approved. */
  ownerTaskConfirmations(): Map<string, string> {
    const tasks = new Map<string, string>();
    const now = this.now();
    const byKeeper = new Map<string, Map<string, AnchorRow>>();
    for (const watchId of watchesWithTaskAwaitingOwner(this.deps.db)) {
      if (!this.ownerChangeDecidable(watchId, now)) continue;
      const keeper = this.keeperOf(watchId);
      if (!keeper) continue;
      const key = keeperKey(keeper);
      const records = byKeeper.get(key) ?? this.records(keeper);
      byKeeper.set(key, records);
      const status = records.get(watchId)?.status;
      if (status !== "active" && status !== "paused") continue;
      const hook = getWatchHook(this.deps.db, watchId, now);
      if (hook?.awaitingOwner) tasks.set(watchId, hook.id);
    }
    return tasks;
  }

  /**
   * What waits for the owner's decision across Watches: new watches waiting
   * for approval and instruction changes agents asked for, with the watches
   * they are about. Each kind is read up to `limit`.
   */
  ownerPendingDecisions(limit = 100): OwnerPendingDecisions {
    const watchIds = new Set<string>();
    const approvals = listSubscriptionApprovals(
      this.deps.db,
      "pending",
      this.now(),
      "decidable",
      limit,
    );
    // Only an approval for a watch is a decision about Watches; other
    // subscriptions wait on the owner elsewhere.
    let newWatches = 0;
    for (const approval of approvals) {
      const plan = getSubscriptionCompiledPlan(
        this.deps.db,
        approval.subscriptionId,
        approval.revision,
      );
      if (plan && isWatchV2Plan(plan)) {
        newWatches += 1;
        watchIds.add(plan.predicate.watchId);
      }
    }
    const now = this.now();
    const changes = this.deps.db
      .prepare<[number], { watch_id: string }>(
        "SELECT watch_id FROM watch_instructions WHERE change_id IS NOT NULL ORDER BY watch_id LIMIT ?",
      )
      .all(limit)
      .map((row) => row.watch_id)
      .filter((watchId) => this.ownerChangeDecidable(watchId, now));
    for (const watchId of changes) watchIds.add(watchId);
    const tasks = [...this.ownerTaskConfirmations().keys()].slice(0, limit);
    for (const watchId of tasks) watchIds.add(watchId);
    return {
      total: newWatches + changes.length + tasks.length,
      ...(tasks.length ? { taskConfirmations: tasks.length } : {}),
      newWatches,
      instructionChanges: changes.length,
      watchIds: [...watchIds],
    };
  }

  /**
   * Whether this keeper keeps a watch that has not ended, one still compiling
   * included: what a delivery ticket for it, and a push stream or poll
   * narrowed to it, rest on. A reader.
   */
  keepsStandingWatch(
    keeper: { grantId: string; agent: HostWatchAgent | null },
    watchId: string,
  ): boolean {
    const watch = this.deps.definitions.get(watchId);
    if (watch !== null && watch !== undefined) {
      return ownedBy(watch, keeper) ? this.standing(keeper, watch) : false;
    }
    // A compile that settled made a watch, or nothing; only a running one stands in for it.
    return [...this.compiles.values()].some(
      (entry) =>
        entry.watchId === watchId &&
        entry.settledAt === null &&
        keeperKey(entry.keeper) === keeperKey(keeper),
    );
  }

  /** A ticket may receive its terminal receipt after the watch stops evaluating. */
  keepsLifecycleWatch(keeper: WatchKeeper, watchId: string): boolean {
    return (
      this.keepsStandingWatch(keeper, watchId) ||
      [...this.compiles.values()].some(
        (entry) => entry.watchId === watchId && keeperKey(entry.keeper) === keeperKey(keeper),
      ) ||
      ownsWatchLifecycle(this.deps.db, keeper, watchId, this.now())
    );
  }

  private async lifecycle(
    keeper: WatchKeeper,
    watchId: string,
    state: WatchLifecycleState,
    label: string | null,
    reason?: string,
    approvalId?: string,
    refusalAnswerTaskId?: string,
  ): Promise<void> {
    await this.deps.writeGate.recordWatchLifecycle?.({
      ...keeper,
      watchId,
      state,
      label,
      ...(reason ? { reason } : {}),
      ...(approvalId ? { approvalId } : {}),
      ...(refusalAnswerTaskId ? { refusalAnswerTaskId } : {}),
      now: this.now(),
    });
  }

  ownerFiringEstimate(watchId: string): SubscriptionApprovalDetail["firingEstimate"] | null {
    const estimate = watchFiringEstimate(this.deps.db, watchId);
    if (!estimate) return null;
    const samples = [...new Set(estimate.samples.map(({ seq }) => seq))].slice(0, 5).map((seq) => {
      try {
        const document = this.deps.ownerWatchSample?.(seq);
        return { seq, ...(document ?? {}) };
      } catch {
        // An unavailable historical sample must not hide the approval itself.
        return { seq };
      }
    });
    return {
      ...estimate,
      samples,
      watchId,
      autoApprovedPerDay: this.autoApproveLimit(),
      requiresOwnerApproval: firingEstimateNeedsOwner(estimate, this.autoApproveLimit()),
    };
  }

  private autoApproveLimit(): number {
    return this.deps.maxAutoApprovedFiringsPerDay?.() ?? DEFAULT_AUTO_APPROVED_FIRINGS_PER_DAY;
  }

  /** Owner-only lifecycle read for a bounded zero-token command-line wait. */
  ownerLifecycle(watchId: string): { watchId: string; state: string; reason?: string } | null {
    const keeper = this.keeperOf(watchId);
    const watch = this.deps.definitions.get(watchId);
    if (keeper && watch) {
      const current = this.viewOne(keeper, watch);
      return {
        watchId,
        state:
          current.status === "active"
            ? "approved"
            : current.status === "pending_approval"
              ? "awaiting_approval"
              : current.status,
      };
    }
    const row = this.deps.db
      .prepare<[string], { data_json: string }>(
        "SELECT data_json FROM mcp_events WHERE watch_id = ? AND event_name = 'omnesis.watch.lifecycle' ORDER BY sequence DESC LIMIT 1",
      )
      .get(watchId);
    if (!row) return null;
    const data = JSON.parse(row.data_json) as { state: string; reason?: string };
    return { watchId, state: data.state, ...(data.reason ? { reason: data.reason } : {}) };
  }

  /** Publish owner and privacy-policy transitions without involving an agent model. */
  async publishLifecycleChanges(): Promise<void> {
    for (const watch of this.deps.definitions.list()) {
      const keeper = this.keeperOf(watch.id);
      if (keeper) await this.publishLifecycle(keeper, watch);
    }
    void this.deps
      .notifyPendingApprovals?.()
      .catch(() =>
        log.warn(
          "Could not queue owner watch approvals; the pending decisions remain available in Watches",
        ),
      );
  }

  /**
   * Record where one watch stands now on its keeper's event log, unless that
   * is what the log already says. The plugin following the watch learns of
   * each transition from it, without a model turn.
   */
  private async publishLifecycle(keeper: WatchKeeper, watch: StoredWatch): Promise<void> {
    const current = this.viewOne(keeper, watch);
    const instructions = this.instructionsStanding(watch.id);
    const { state, reason } = lifecycleOf(current, pausedBy(watch), instructions);
    await this.deps.writeGate.recordWatchLifecycle?.({
      ...keeper,
      watchId: watch.id,
      state,
      label: current.label ?? current.condition,
      ...(reason ? { reason } : {}),
      ...(current.approvalId ? { approvalId: current.approvalId } : {}),
      ...(instructions ? { instructions } : {}),
      now: this.now(),
    });
  }

  /**
   * Where a watch's instructions stand: a change waiting for the owner, or
   * the owner's latest decision on one; null when nobody asked for a change.
   */
  private instructionsStanding(watchId: string): WatchLifecycleInstructions | null {
    if (getWatchInstructions(this.deps.db, watchId)?.change) return "pending";
    // Read through the decisions' partial index, which holds only these rows.
    const decided = this.deps.db
      .prepare<[string], { event_type: string }>(
        `SELECT event_type FROM access_audit_events
          WHERE event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept')
            AND json_extract(detail, '$.watchId') = ?
          ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      )
      .get(watchId);
    if (!decided) return null;
    return decided.event_type === "watch-instructions-change-approved" ? "approved" : "kept";
  }

  /** Who declined a watch's record, from its latest denied approval. */
  private deniedBy(subscriptionId: string): ConnectionWatchView["deniedBy"] | undefined {
    const row = this.deps.db
      .prepare<[string], { resolved_by: string | null; resolved_by_hook: number }>(
        `SELECT resolved_by, resolved_by_hook FROM subscription_approvals
          WHERE subscription_id = ? AND status = 'denied'
          ORDER BY resolved_at DESC, id DESC LIMIT 1`,
      )
      .get(subscriptionId);
    if (!row) return undefined;
    if (row.resolved_by_hook === 1) return "user";
    if (row.resolved_by === "policy") return "privacy_policy";
    return row.resolved_by === null ? undefined : "user";
  }

  private standing(keeper: WatchKeeper, watch: StoredWatch): boolean {
    if (watch.status === "retired") return false;
    const record = this.records(keeper).get(watch.id);
    return record === undefined || !isSpentAnchorStatus(record.status);
  }

  /**
   * A delivery ticket for one of this caller's standing watches, for a helper
   * that streams or polls the watch's firings without the connection's
   * sign-in. `not_found` for a watch the caller does not keep, as `get`
   * answers.
   */
  async issueTicket(caller: ConnectionCaller, watchId: string): Promise<DeliveryTicket> {
    this.requireAvailable(caller);
    const keeper = keeperOfCaller(caller);
    const stored = this.deps.definitions.get(watchId);
    if (stored) {
      const watch = this.owned(keeper, watchId);
      if (!this.standing(keeper, watch))
        throw new ConnectionWatchError(
          "invalid",
          "This watch has ended, so it has no firings to receive.",
        );
    } else if (!this.isCompiling(keeper, watchId)) {
      throw new ConnectionWatchError("not_found", "No such watch.");
    }
    return this.mintTicket(keeper, watchId);
  }

  private async mintTicket(keeper: WatchKeeper, watchId: string): Promise<DeliveryTicket> {
    const now = this.now();
    const issued = await this.deps.writeGate.issueMcpEventTicket({
      grantId: keeper.grantId,
      watchId,
      agent: keeper.agent,
      now,
    });
    const first = this.deps.db
      .prepare<[string, string], { sequence: number }>(
        "SELECT sequence FROM mcp_events WHERE access_grant_id = ? AND watch_id = ? ORDER BY sequence LIMIT 1",
      )
      .get(keeper.grantId, watchId);
    return {
      watchId,
      ticket: issued.token,
      cursor: encodeCursor({ sequence: first ? first.sequence - 1 : issued.head, issuedAt: now }),
    };
  }

  /** Withdraw the watch: revoke its record, then remove its definition. */
  /**
   * Delete one of this caller's watches, or withdraw a create request of its
   * still compiling, by the watch id `start` answered with.
   */
  async delete(caller: ConnectionCaller, watchId: string): Promise<void> {
    this.requireEnabled();
    const keeper = keeperOfCaller(caller);
    const existing = this.deps.definitions.get(watchId);
    if (!(existing && ownedBy(existing, keeper)) && (await this.withdrawCompile(keeper, watchId))) {
      return;
    }
    this.owned(keeper, watchId);
    const anchor = this.records(keeper).get(watchId);
    if (anchor !== undefined && isStandingAnchorStatus(anchor.status)) {
      try {
        await this.subscriptionService().revoke(subscriptionCaller(caller), anchor.subscriptionId);
      } catch (error) {
        throw mapSubscriptionError(error);
      }
    }
    // After the revoke, not before: a revoke that failed must leave the watch
    // whole, and the record is the authority on whether it did.
    await this.retire(watchId, "watch_removed");
  }

  /** Remove a watch's definition, and the delivery tickets that open its stream. */
  private async retire(watchId: string, reason: TicketRevokedReason): Promise<void> {
    const keeper = this.keeperOf(watchId);
    if (keeper)
      await this.lifecycle(keeper, watchId, "ended", this.describe(watchId)?.label ?? null);
    await this.deps.retireWatch(watchId);
    await this.deps.writeGate.removeWatchCompileEstimate?.({ watchId });
    if (reason !== "watch_removed" && reason !== "watch_ended")
      await this.deps.writeGate.revokeMcpEventTickets({
        scope: { kind: "watch", watchId },
        reason,
        now: this.now(),
      });
    await this.deps.writeGate.removeWatchInstructions({ watchId });
  }

  /**
   * Whether this connection may ask Answer about one firing, and what that
   * Answer may start from.
   *
   * A reader-side check of everything the firing's disclosure rests on, made
   * at the moment of asking: the firing belongs to a record this connection
   * owns, the connection may still own watches, the record is active on the
   * revision that fired and its watch is not paused, its approval stands, the firing was not blocked, and
   * every document it named still exists. Anything else is `not_found` for a
   * firing the connection does not own and `unavailable` for one it does.
   */
  authorizeFiringAnswer(
    caller: ConnectionCaller,
    firingId: string,
  ): ConnectionFiringAnswerAuthority {
    this.requireEnabled();
    const result = validateConnectionFiringAnswerAuthority(
      this.deps.db,
      keeperOfCaller(caller),
      firingId,
      this.now(),
    );
    switch (result.outcome) {
      case "authorized": {
        // A watch paused on purpose answers nothing about its firings until
        // it is resumed, as a record paused for it did.
        const watch = this.deps.definitions.get(result.authority.watchId);
        if (watch && pausedBy(watch) !== null) {
          throw new ConnectionWatchError(
            "unavailable",
            "This firing can no longer be asked about.",
          );
        }
        return result.authority;
      }
      case "not_found":
        throw new ConnectionWatchError("not_found", "No such firing.");
      case "unavailable":
        throw new ConnectionWatchError("unavailable", "This firing can no longer be asked about.");
      default:
        return assertNever(result);
    }
  }

  /** Resolve the exact items after authorization. Never put these on the public wake. */
  async prepareFiringAnswer(caller: ConnectionCaller, firingId: string) {
    const authority = this.authorizeFiringAnswer(caller, firingId);
    const evidence = authority.evidence;
    const focus = this.deps.firingFocus;
    if (evidence.kind === "observation")
      return { ...authority, answerEvidence: evidence.firingEvidence };
    const { conditionSummary, firedAt, documentIds } = evidence;
    const documents = { kind: "documents" as const, conditionSummary, firedAt, documentIds };
    const admitted = new Set(evidence.documentIds);
    const refs = focus?.refs(authority.watchId, evidence.eventKey);
    if (!focus || !refs?.length) return { ...authority, answerEvidence: documents };
    const unavailable = () =>
      new ConnectionWatchError("unavailable", "The matching items are no longer available.");
    if (refs.some((ref) => !admitted.has(ref.docId))) throw unavailable();
    const items = await focus.read(refs, { originalDocumentOnly: true });
    const current = this.authorizeFiringAnswer(caller, firingId);
    if (
      current.watchId !== authority.watchId ||
      current.evidence.kind !== "documents" ||
      current.evidence.eventKey !== evidence.eventKey ||
      current.evidence.documentIds.length !== admitted.size ||
      current.evidence.documentIds.some((id) => !admitted.has(id)) ||
      items.length !== refs.length
    )
      throw unavailable();
    const matchedItems = items.map(({ docId, id, at, author, excerpt }, i) => {
      const ref = refs[i];
      if (!ref || ref.id !== id || ref.docId !== docId || ref.at !== at || !excerpt.trim())
        throw unavailable();
      return { docId, at, author, excerpt };
    });
    return { ...current, answerEvidence: { ...documents, matchedItems } };
  }

  /**
   * Whether a client-named conversation belongs to the workflow every Answer
   * about a firing runs in. A question about a firing continues only that
   * firing's own conversations.
   */
  conversationInWorkflow(conversationId: string, workflowId: string): boolean {
    return (
      this.deps.db
        .prepare<[string, string], { found: number }>(
          "SELECT 1 AS found FROM answer_conversations WHERE id = ? AND workflow_id = ?",
        )
        .get(conversationId, workflowId) !== undefined
    );
  }

  /**
   * The firing an Answer task was started about, when this caller may ask
   * about it — one of its own watches' firings, or one of a watch whose Claude
   * task the owner allowed it to ask about; null for any other task. A
   * reader-side lookup that decides only which owner to read the task under —
   * its release is checked again by {@link finalizeFiringAnswerEgress}.
   */
  firingTask(caller: ConnectionCaller, taskId: string): ConnectionFiringTask | null {
    const row = this.deps.db
      .prepare<
        [string],
        {
          subscription_firing_id: string;
          owner_id: string;
          access_grant_id: string | null;
          host_issuer: string | null;
          host_person: string | null;
          host_agent: string | null;
          event_watch_id: string | null;
        }
      >(
        `SELECT t.subscription_firing_id, t.owner_id, s.access_grant_id,
                s.host_issuer, s.host_person, s.host_agent,
                (SELECT ev.watch_id FROM mcp_events ev WHERE ev.firing_id = f.id) AS event_watch_id
           FROM answer_tasks t
           JOIN subscription_firings f ON f.id = t.subscription_firing_id
           JOIN subscriptions s ON s.id = f.subscription_id
          WHERE t.id = ?`,
      )
      .get(taskId);
    if (!row || row.access_grant_id === null) return null;
    const ownerId = subscriptionOwnerIdForGrant(row.access_grant_id);
    if (row.owner_id !== ownerId) return null;
    const keeper =
      row.access_grant_id === caller.grantId &&
      sameHostWatchAgent(hostWatchAgentOfColumns(row), caller.agent ?? null);
    const allowedByTask =
      !keeper &&
      caller.agent === undefined &&
      row.event_watch_id !== null &&
      claudeTaskAllowsAsk(this.deps.db, row.event_watch_id, caller.grantId);
    return keeper || allowedByTask ? { firingId: row.subscription_firing_id, ownerId } : null;
  }

  /**
   * Release an Answer about one of this connection's firings.
   *
   * The firing's authority, the task's binding to that firing, the MCP
   * invocation's own authority and the egress ledger are settled in one writer
   * transaction. Null when the task has not reached a release decision.
   */
  async finalizeFiringAnswerEgress(
    caller: ConnectionCaller,
    input: {
      firingId: string;
      taskId: string;
      includeCitations?: boolean;
      mcpInvocationAudit?: McpToolInvocationAuditInput;
    },
  ): Promise<RecordedAnswerEgress | null> {
    this.requireEnabled();
    const result = await this.deps.writeGate.finalizeConnectionFiringAnswerEgress({
      grantId: caller.grantId,
      ...(caller.agent ? { agent: caller.agent } : {}),
      firingId: input.firingId,
      taskId: input.taskId,
      egressId: `egress_${randomUUID()}`,
      recordedAt: this.now(),
      ...(input.mcpInvocationAudit ? { mcpInvocationAudit: input.mcpInvocationAudit } : {}),
      ...(input.includeCitations ? { includeCitations: true } : {}),
    });
    switch (result.outcome) {
      case "recorded":
        return result.egress;
      case "task_unreleased":
        return null;
      case "not_found":
      case "task_scope_mismatch":
        throw new ConnectionWatchError("not_found", "No such firing.");
      case "unavailable":
        throw new ConnectionWatchError("unavailable", "This firing can no longer be asked about.");
      default:
        return assertNever(result);
    }
  }

  /**
   * Bring connections' watches into line with their access.
   *
   * A connection whose grant or principal is revoked or expired is gone: its
   * records are revoked, its event endpoints terminated, and its watches
   * removed. A connection whose grant stands but whose Answer rule no longer
   * has watches on is not gone — an operator editing a level can turn them on
   * again — so its watches are only held with a note saying so. Its records
   * and endpoints are left alone; its firings and deliveries are refused at
   * use. Once the connection may own watches again, the pass resumes every
   * watch it held for that reason.
   *
   * A watch an agent host's agent keeps follows that agent's own access the
   * same way: while the agent is denied, has no grant, or its level cut by the
   * connection's has watches off, its watches are held and nobody else's are;
   * once its access has watches again — the owner lifting a denial, say — the
   * pass resumes them, exactly as it resumes a connection's. A watch the
   * agent paused itself is its own decision and stays paused either way.
   *
   * One bounded pass, for a periodic caller. Nothing waits on it to be safe —
   * every use already checks access at that moment — so a pass that leaves
   * work behind only leaves it for the next. Returns how many records and
   * endpoints it retired.
   */
  async sweepRevokedConnections(): Promise<number> {
    const now = this.now();
    const result = await this.deps.writeGate.retireConnectionSubscriptions({
      now,
      limit: SWEEP_BATCH,
    });
    const removals = new Set<string>();
    const currentRevision = this.deps.db.prepare<[string], { current_revision: number }>(
      "SELECT current_revision FROM subscriptions WHERE id = ?",
    );
    for (const subscriptionId of result.revokedSubscriptionIds) {
      const revision = currentRevision.get(subscriptionId)?.current_revision;
      const plan =
        revision === undefined
          ? null
          : getSubscriptionCompiledPlan(this.deps.db, subscriptionId, revision);
      if (plan && isWatchV2Plan(plan)) removals.add(plan.predicate.watchId);
    }
    // A watch whose record was never minted — its connection went before it
    // was — has no record to revoke, and is found by its definition. Each
    // keeper is asked once per pass, however many watches it has.
    const keepers = new Map<string, "gone" | "held" | "live">();
    const holds: string[] = [];
    const resumes: Array<{ keeper: WatchKeeper; watch: StoredWatch }> = [];
    // Records an agent paused while the pause lived on the record alone. The
    // watch kept matching then; the pause is copied onto the watch, and the
    // record keeps it too.
    const recordPauses: Array<{ anchor: AnchorRow }> = [];
    const recordsOf = new Map<string, Map<string, AnchorRow>>();
    for (const watch of this.deps.definitions.list()) {
      const declared = wakeDelivery(watch.dsl);
      if (declared?.kind !== "connection") continue;
      const keeper: WatchKeeper = { grantId: declared.grantId, agent: declared.agent };
      const key = keeperKey(keeper);
      let state = keepers.get(key);
      if (state === undefined) {
        state = !connectionGrantLive(this.deps.db, keeper.grantId, now)
          ? "gone"
          : watchKeeperLive(this.deps.db, keeper.grantId, keeper.agent, now)
            ? "live"
            : "held";
        keepers.set(key, state);
      }
      if (state === "gone") removals.add(watch.id);
      else if (state === "held" && watch.status === "active") holds.push(watch.id);
      else if (state === "live" && watch.status === "active" && this.deps.pauses) {
        let records = recordsOf.get(key);
        if (records === undefined) {
          records = this.records(keeper);
          recordsOf.set(key, records);
        }
        const anchor = records.get(watch.id);
        if (anchor?.status === "paused") recordPauses.push({ anchor });
      } else if (
        state === "live" &&
        watch.status === "paused" &&
        watch.note === ANCHOR_CONNECTION_GONE_NOTE &&
        watch.requestKey !== null
      ) {
        resumes.push({ keeper, watch });
      }
    }
    for (const watchId of removals) {
      try {
        await this.retire(watchId, "connection_gone");
      } catch (error) {
        log.warn(
          `could not remove watch ${watchId} of a connection that is gone: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (this.deps.hold) {
      for (const watchId of holds) {
        try {
          await this.deps.hold(watchId, ANCHOR_CONNECTION_GONE_NOTE);
        } catch (error) {
          log.warn(
            `could not hold watch ${watchId} of a connection whose watches are off: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    }
    let resumed = 0;
    for (const { keeper, watch } of resumes) {
      try {
        await this.rearm(keeper, watch);
        resumed += 1;
      } catch (error) {
        log.warn(
          `could not resume watch ${watch.id} of a connection whose watches are on again: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    for (const { anchor } of recordPauses) {
      try {
        await this.deps.pauses?.pause(anchor.watchId, "agent");
      } catch (error) {
        log.warn(
          `could not move the pause of watch ${anchor.watchId} onto the watch: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    await this.publishLifecycleChanges();
    const orphanedEstimates = watchCompileEstimateIds(this.deps.db)
      .filter((id) => !this.creatingWatchIds.has(id) && !this.deps.definitions.get(id))
      .slice(0, SWEEP_BATCH);
    for (const watchId of orphanedEstimates)
      await this.deps.writeGate.removeWatchCompileEstimate?.({ watchId });
    const orphanedHooks = await this.retireOrphanedHooks(now);
    const endedTickets = await this.retireEndedTickets(now);
    const orphanedInstructions = await this.forgetOrphanedInstructions();
    const retired =
      result.revokedSubscriptionIds.length +
      result.terminatedEndpoints +
      orphanedHooks +
      endedTickets +
      orphanedInstructions;
    if (retired > 0 || removals.size > 0 || holds.length > 0 || resumed > 0) {
      log.info(
        `retired ${result.revokedSubscriptionIds.length} record(s), ${result.terminatedEndpoints} event endpoint(s) and ${removals.size} watch(es) of connections that are gone; held ${holds.length} and resumed ${resumed} watch(es) of connections whose watches were turned off or on`,
      );
    }
    return retired;
  }

  /**
   * Revoke the delivery tickets of watches that no longer stand — deleted by
   * the owner, expired, or ended any other way — so a helper holding one is
   * told the watch is gone instead of waiting for it to come back. Returns
   * how many it revoked.
   */
  private async retireEndedTickets(now: number): Promise<number> {
    let revoked = 0;
    for (const holder of liveTicketHolders(this.deps.db)) {
      if (!connectionGrantLive(this.deps.db, holder.grantId, now)) {
        revoked += await this.deps.writeGate.revokeMcpEventTickets({
          scope: { kind: "connection", grantId: holder.grantId },
          reason: "connection_gone",
          now,
        });
        continue;
      }
      const compiling = [...this.compiles.values()].some(
        (entry) => entry.watchId === holder.watchId && entry.settledAt === null,
      );
      if (!this.deps.definitions.get(holder.watchId) && !compiling) {
        const last = this.ownerLifecycle(holder.watchId);
        if (!last || !["refused", "denied", "ended"].includes(last.state)) {
          await this.lifecycle(
            holder,
            holder.watchId,
            last?.state === "compiling" ? "refused" : "ended",
            null,
            last?.state === "compiling" ? RESTARTED_WHILE_COMPILING : undefined,
          );
        }
      }
      if (this.keepsLifecycleWatch(holder, holder.watchId)) continue;
      revoked += await this.deps.writeGate.revokeMcpEventTickets({
        scope: { kind: "watch", watchId: holder.watchId },
        reason: "watch_ended",
        now,
      });
    }
    return revoked;
  }

  /**
   * Remove the hooks of watches that are gone, whichever path removed them,
   * so an address and its secret or token are not kept for a watch that no
   * longer fires. Returns how many it removed.
   */
  private async retireOrphanedHooks(now: number): Promise<number> {
    // At most one live hook per watch, so this is bounded by the watches kept.
    const hooked = this.deps.db
      .prepare<[], { watch_id: string }>(
        `SELECT watch_id FROM mcp_event_subscriptions
          WHERE watch_id IS NOT NULL AND terminated_at IS NULL`,
      )
      .all();
    let removed = 0;
    for (const { watch_id: watchId } of hooked) {
      if (this.deps.definitions.get(watchId)) continue;
      if (
        await this.deps.writeGate.removeWatchHook({
          watchId,
          reason: "the watch was removed",
          actorTokenId: null,
          now,
        })
      ) {
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Forget the instructions of watches that are gone, whichever path removed
   * them, so an agent's text is not kept for a watch that no longer fires.
   * Returns how many it forgot.
   */
  private async forgetOrphanedInstructions(): Promise<number> {
    let removed = 0;
    for (const watchId of watchesWithInstructions(this.deps.db)) {
      if (this.deps.definitions.get(watchId)) continue;
      if (await this.deps.writeGate.removeWatchInstructions({ watchId })) removed += 1;
    }
    return removed;
  }

  private requireEnabled(): void {
    if (!this.deps.enabled()) {
      throw new ConnectionWatchError("unavailable", "Watches are off on this gateway.");
    }
  }

  private requireAvailable(caller: ConnectionCaller): void {
    this.requireEnabled();
    if (!watchKeeperLive(this.deps.db, caller.grantId, caller.agent, this.now())) {
      throw new ConnectionWatchError(
        "unavailable",
        caller.agent
          ? "This agent is not allowed to keep watches. Its access level needs Answer with watches on."
          : "This connection is not allowed to keep watches. Its access level needs Answer with watches on.",
      );
    }
  }

  private subscriptionService(): SubscriptionService {
    const service = this.deps.subscriptions();
    if (!service) throw new ConnectionWatchError("unavailable", "Watches are unavailable.");
    return service;
  }

  /** The watches whose delivery block names this keeper, newest first. */
  private ownedWatches(keeper: WatchKeeper): StoredWatch[] {
    return this.deps.definitions.list().filter((watch) => ownedBy(watch, keeper));
  }

  /** One watch this keeper owns; any other, another agent's included, is not found. */
  private owned(keeper: WatchKeeper, watchId: string): StoredWatch {
    const watch = this.deps.definitions.get(watchId);
    if (!watch || !ownedBy(watch, keeper)) {
      if (this.isCompiling(keeper, watchId)) {
        throw new ConnectionWatchError("compiling", "This watch is still compiling.");
      }
      throw new ConnectionWatchError("not_found", "No such watch.");
    }
    return watch;
  }

  /** Whether this keeper has a create request for this watch id still compiling. */
  private isCompiling(keeper: WatchKeeper, watchId: string): boolean {
    const scope = keeperKey(keeper);
    for (const entry of this.compiles.values()) {
      if (
        entry.settledAt === null &&
        entry.watchId === watchId &&
        keeperKey(entry.keeper) === scope
      )
        return true;
    }
    return false;
  }

  /** The last record each of this keeper's watches held, by watch. */
  private records(keeper: WatchKeeper): Map<string, AnchorRow> {
    return lastAnchorsOwnedBy(this.deps.db, {
      kind: "connection",
      grantId: keeper.grantId,
      ...(keeper.agent ? { agent: keeper.agent } : {}),
    });
  }

  /**
   * How many of this connection's watches still stand, whichever of its
   * agents keeps them: not finished, and not left behind a record that was
   * denied, revoked or expired. The limit is the connection's, so an agent
   * host with many agents shares it.
   */
  private standingWatchCount(grantId: string): number {
    const byKeeper = new Map<string, Map<string, AnchorRow>>();
    return this.deps.definitions.list().filter((watch) => {
      const declared = wakeDelivery(watch.dsl);
      if (declared?.kind !== "connection" || declared.grantId !== grantId) return false;
      if (watch.status === "retired") return false;
      const keeper: WatchKeeper = { grantId, agent: declared.agent };
      const key = keeperKey(keeper);
      let records = byKeeper.get(key);
      if (records === undefined) {
        records = this.records(keeper);
        byKeeper.set(key, records);
      }
      const record = records.get(watch.id);
      return record === undefined || !isSpentAnchorStatus(record.status);
    }).length;
  }

  /** How often each of this connection's watches fired, and when last; one grouped read. */
  private firingStats(grantId: string, watchId?: string): Map<string, FiringStats> {
    const rows =
      watchId === undefined
        ? this.deps.db
            .prepare<[string], FiringStatsRow>(
              `SELECT watch_id, COUNT(*) AS count, MAX(occurred_at) AS last FROM mcp_events
                WHERE access_grant_id = ? AND firing_id IS NOT NULL GROUP BY watch_id`,
            )
            .all(grantId)
        : this.deps.db
            .prepare<[string, string], FiringStatsRow>(
              `SELECT watch_id, COUNT(*) AS count, MAX(occurred_at) AS last FROM mcp_events
                WHERE access_grant_id = ? AND watch_id = ? AND firing_id IS NOT NULL GROUP BY watch_id`,
            )
            .all(grantId, watchId);
    return new Map(rows.map((row) => [row.watch_id, { count: row.count, last: row.last }]));
  }

  private viewOne(keeper: WatchKeeper, watch: StoredWatch): ConnectionWatchView {
    const anchor = this.records(keeper).get(watch.id) ?? null;
    const result = view(
      watch,
      anchor,
      this.firingStats(keeper.grantId, watch.id).get(watch.id),
      this.routeOf(keeper, watch.id),
      getWatchHook(this.deps.db, watch.id, this.now()),
      getWatchInstructions(this.deps.db, watch.id),
    );
    const approval =
      anchor && result.status === "pending_approval"
        ? this.deps.db
            .prepare<[string, number], { id: string }>(
              "SELECT id FROM subscription_approvals WHERE subscription_id = ? AND revision = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
            )
            .get(anchor.subscriptionId, anchor.revision)
        : null;
    const deniedBy =
      anchor && result.status === "denied" ? this.deniedBy(anchor.subscriptionId) : undefined;
    return {
      ...result,
      ...(approval ? { approvalId: approval.id } : {}),
      ...(deniedBy ? { deniedBy } : {}),
    };
  }

  /**
   * For the owner's watch page: where a connection's watch delivers its
   * firings now, and what became of its latest ones. Null for a watch no
   * connection keeps.
   */
  ownerDelivery(watchId: string): ConnectionWatchDelivery | null {
    const keeper = this.keeperOf(watchId);
    if (keeper === null) return null;
    const route = this.routeOf(keeper, watchId);
    return {
      firingEstimate: this.ownerFiringEstimate(watchId),
      route,
      hook: getWatchHook(this.deps.db, watchId, this.now()),
      grantId: keeper.grantId,
      ...(route.kind === "stream"
        ? {
            lastConnectedAt: watchStreamPresence(this.deps.db, {
              grantId: keeper.grantId,
              watchId,
              host: hostWatchAgentColumns(keeper.agent),
              now: this.now(),
            }).lastConnectedAt,
          }
        : {}),
      firings: recentConnectionFiringDeliveries(this.deps.db, {
        grantId: keeper.grantId,
        watchId,
        limit: RECENT_FIRINGS,
      }),
    };
  }

  /**
   * What became of a connection watch's latest `limit` firings, by the watch
   * firing's key: whether the app received each and its agent asked about it.
   * Empty for a watch no connection keeps.
   */
  ownerFiringReceipts(watchId: string, limit: number): Map<string, FiringDeliveryView> {
    const keeper = this.keeperOf(watchId);
    if (keeper === null) return new Map();
    return new Map(
      recentConnectionFiringDeliveries(this.deps.db, {
        grantId: keeper.grantId,
        watchId,
        limit,
      }).flatMap((view) =>
        view.indexEventKey === undefined ? [] : [[view.indexEventKey, view] as const],
      ),
    );
  }

  /**
   * The owner's Send test: a test event through the watch's route now, as
   * the connection's own `test_watch_route` sends it. Null for a watch no
   * connection keeps.
   */
  async ownerTestRoute(watchId: string): Promise<WatchRouteTest | null> {
    this.requireEnabled();
    const keeper = this.keeperOf(watchId);
    if (keeper === null) return null;
    return this.sendTest(keeper, this.viewOne(keeper, this.owned(keeper, watchId)));
  }

  /** The origin a Claude task's trigger address must have on this gateway. */
  get claudeTaskOrigin(): string {
    return this.deps.claudeTaskOrigin ?? CLAUDE_TASK_TRIGGER_ORIGIN;
  }

  /**
   * What the owner's hook for a connection's watch needs to know about the
   * watch: the connection that keeps it, and its label and purpose, which a
   * Claude task's message names. Null for a watch no connection keeps.
   */
  hookSubject(watchId: string): {
    grantId: string;
    label: string | null;
    purpose: string | null;
  } | null {
    const watch = this.deps.definitions.get(watchId);
    const declared = watch ? wakeDelivery(watch.dsl) : null;
    return declared?.kind === "connection"
      ? { grantId: declared.grantId, label: declared.label, purpose: declared.purpose }
      : null;
  }

  private keeperOf(watchId: string): WatchKeeper | null {
    const watch = this.deps.definitions.get(watchId);
    const declared = watch ? wakeDelivery(watch.dsl) : null;
    return declared?.kind === "connection"
      ? { grantId: declared.grantId, agent: declared.agent }
      : null;
  }

  /** Where a watch of this keeper sends its firings now. */
  private routeOf(keeper: WatchKeeper, watchId: string): WatchRoute {
    return connectionWatchRoute(this.deps.db, { ...keeper, watchId, now: this.now() });
  }

  /**
   * Arm a watch Omnesis held for want of a record, through the same authoring
   * path that made it: a retry of its own request finds the stored watch and
   * mints its record, which lifts the hold.
   */
  private async rearm(keeper: WatchKeeper, watch: StoredWatch): Promise<StoredWatch> {
    if (watch.requestKey === null) {
      throw new ConnectionWatchError("conflict", "This watch cannot be resumed; create it again.");
    }
    const declared = wakeDelivery(watch.dsl);
    const label = declared?.kind === "connection" ? declared.label : null;
    const purpose = declared?.kind === "connection" ? declared.purpose : null;
    const thread = declared?.kind === "connection" ? declared.thread : null;
    const result = await this.deps.authorWatch({
      request: requestOf(watch) ?? watch.name,
      delivery: {
        kind: "mcp-event",
        wake: {
          kind: "connection",
          grantId: keeper.grantId,
          ...(keeper.agent ? { agent: keeper.agent } : {}),
        },
        ...(label === null ? {} : { label }),
        ...(purpose === null ? {} : { purpose }),
        ...(thread === null ? {} : { thread }),
      },
      authoredBy: "integration",
      requestKey: watch.requestKey,
    });
    if (result.status !== "installed") {
      throw new ConnectionWatchError(
        "unavailable",
        "This watch could not be resumed yet. Try again in a moment.",
      );
    }
    return result.watch;
  }
}

interface FiringStats {
  count: number;
  last: number | null;
}

interface FiringStatsRow extends FiringStats {
  watch_id: string;
}

/** The connection as the subscription service names a caller. */
function subscriptionCaller(caller: ConnectionCaller): ConnectionSubscriptionCaller {
  return {
    kind: "connection",
    grantId: caller.grantId,
    ...(caller.agent ? { agent: caller.agent } : {}),
  };
}

/** Whether a watch's delivery block names exactly this keeper: its connection, and its agent or none. */
function ownedBy(watch: StoredWatch, keeper: WatchKeeper): boolean {
  const declared = wakeDelivery(watch.dsl);
  return (
    declared?.kind === "connection" &&
    declared.grantId === keeper.grantId &&
    sameHostWatchAgent(declared.agent, keeper.agent)
  );
}

/** The request a watch was compiled from: the connection's own words. */
function requestOf(watch: StoredWatch): string | null {
  const query = (watch.dsl as { watch?: { nl_query?: unknown } } | null)?.watch?.nl_query;
  return typeof query === "string" && query.trim().length > 0 ? query.trim() : null;
}

/** One watch as its connection reads it. */
function view(
  watch: StoredWatch,
  record: AnchorRow | null,
  fired: FiringStats | undefined,
  route: WatchRoute,
  hook: WatchHook | null,
  instructions: WatchInstructionsState | null,
): ConnectionWatchView {
  const declared = wakeDelivery(watch.dsl);
  const change = instructions?.change ?? null;
  return {
    watchId: watch.id,
    condition: requestOf(watch) ?? watch.name,
    label: declared?.kind === "connection" ? declared.label : null,
    purpose: declared?.kind === "connection" ? declared.purpose : null,
    ...statusOf(watch, record?.status ?? null),
    createdAt: watch.addedAt,
    lastFiredAt: fired?.last == null ? null : new Date(fired.last).toISOString(),
    firingCount: fired?.count ?? 0,
    route,
    deliverTo:
      hook?.format === "claude_task" && hook.triggerId !== null
        ? { kind: "claude_task", triggerId: hook.triggerId, confirmed: !hook.awaitingOwner }
        : null,
    thread: declared?.kind === "connection" ? declared.thread : null,
    instructions: instructions?.current.instructions ?? null,
    prefer: instructions?.current.prefer ?? null,
    instructionsChange:
      change === null
        ? null
        : {
            instructions: change.instructions,
            prefer: change.prefer,
            requestedAt: new Date(change.requestedAt).toISOString(),
          },
  };
}

/**
 * Instructions as given, trimmed; null when none were given. Blank or longer
 * than {@link MAX_WATCH_INSTRUCTIONS_CHARS} is refused.
 */
function validInstructions(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WATCH_INSTRUCTIONS_CHARS) {
    throw new ConnectionWatchError(
      "invalid",
      `Instructions are 1 to ${MAX_WATCH_INSTRUCTIONS_CHARS} characters.`,
    );
  }
  return trimmed;
}

/**
 * Why a held watch is held, in one of a few fixed sentences.
 *
 * Never the watch's own note: notes are written for the operator and can name
 * nodes, diagnostic codes and the gateway's internals, none of which is the
 * connected app's to read.
 */
const HELD_REASONS = {
  connection:
    "Watches are off for its connection or its agent, or it lost Answer access; it resumes once they are on again.",
  drifted:
    "Omnesis paused it because the data it reads changed shape; the user can resume it in Omnesis.",
  unminted: "Omnesis could not finish setting it up; resuming it tries again.",
  owner: "The user paused it in Omnesis; only they can resume it.",
  other: "Omnesis paused it.",
} as const;

/**
 * The status a connection reads, from the definition and its record.
 *
 * A definition the runtime stopped is `held`, whatever its record says, because
 * it evaluates nothing. A retired one has finished — its horizon passed, or it
 * fired the one time it was written to — and reads as `expired`.
 */
function statusOf(
  watch: StoredWatch,
  recordStatus: string | null,
): Pick<ConnectionWatchView, "status" | "heldReason"> {
  // A pause somebody chose. The agent's own reads as paused, which it can
  // undo; the owner's holds the watch until the owner resumes it.
  const paused = pausedBy(watch);
  if (paused !== null && recordStatus !== null && !isSpentAnchorStatus(recordStatus)) {
    return paused === "agent"
      ? { status: "paused" }
      : { status: "held", heldReason: HELD_REASONS.owner };
  }
  switch (stoppedCause(watch, false)) {
    case "retired":
      return { status: "expired" };
    case "unarmed":
      return {
        status: "held",
        heldReason:
          watch.note === ANCHOR_CONNECTION_GONE_NOTE
            ? HELD_REASONS.connection
            : HELD_REASONS.unminted,
      };
    case "drifted":
      return { status: "held", heldReason: HELD_REASONS.drifted };
    case "failed":
    case "held":
      return { status: "held", heldReason: HELD_REASONS.other };
    case null:
      break;
  }
  switch (recordStatus) {
    case "pending_approval":
    case "active":
    case "paused":
    case "denied":
    case "revoked":
    case "expired":
      return { status: recordStatus };
    default:
      return { status: "held", heldReason: HELD_REASONS.unminted };
  }
}

/**
 * The sentence a lifecycle event carries for where a watch's instructions
 * stand. The plugin shows it to the owner on the session's status line, so it
 * speaks to them.
 */
const INSTRUCTIONS_REASONS: Record<WatchLifecycleInstructions, string> = {
  pending: "Change awaiting your approval.",
  approved: "You approved its new instructions.",
  kept: "You kept its current instructions.",
};

/**
 * The lifecycle state and reason an agent's plugin is told for a watch, from
 * the view its agent reads. Every reason is a fixed sentence.
 */
export function lifecycleOf(
  view: Pick<ConnectionWatchView, "status" | "heldReason" | "deniedBy">,
  paused: "owner" | "agent" | null,
  instructions: WatchLifecycleInstructions | null,
): { state: WatchLifecycleState; reason?: string } {
  const reasons: string[] = [];
  let state: WatchLifecycleState;
  switch (view.status) {
    case "pending_approval":
      state = "awaiting_approval";
      break;
    case "active":
      state = "approved";
      break;
    case "denied":
      state = "denied";
      reasons.push(
        view.deniedBy === "user"
          ? "The owner declined this watch."
          : view.deniedBy === "privacy_policy"
            ? "The privacy policy declined this watch."
            : "The owner or privacy policy declined this watch.",
      );
      break;
    case "paused":
      state = "paused";
      reasons.push("Paused at the agent's request.");
      break;
    case "held":
      state = "paused";
      reasons.push(
        paused === "owner" ? "The owner paused it." : (view.heldReason ?? HELD_REASONS.other),
      );
      break;
    case "revoked":
    case "expired":
      state = "ended";
      break;
    default:
      return assertNever(view.status);
  }
  if (instructions && state !== "denied" && state !== "ended") {
    reasons.push(INSTRUCTIONS_REASONS[instructions]);
  }
  return reasons.length ? { state, reason: reasons.join(" ") } : { state };
}

/**
 * The client request id of an Answer about a connection's firing.
 *
 * Derived rather than taken from the client, so a repeat of the identical
 * question about the identical firing, in the same conversation and under the
 * same access, collapses onto the turn already running instead of starting a
 * second one. The access is part of it because the task's answer was made
 * under that scope: after the connection's access changes, the same question
 * is a new one. So is the approval mode: a question refused for want of an
 * approval can be asked again with one allowed.
 */
export function connectionFiringAnswerRequestId(input: {
  firingId: string;
  question: string;
  conversationId: string | undefined;
  authorizationDigest: string;
  approvalMode: "allow" | "never";
}): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        input.firingId,
        input.question,
        input.conversationId ?? null,
        input.authorizationDigest,
        input.approvalMode,
      ]),
      "utf8",
    )
    .digest("hex");
  return `subscription_${digest.slice(0, 48)}`;
}

function mapSubscriptionError(error: unknown): Error {
  if (!(error instanceof SubscriptionServiceError)) return error as Error;
  if (error.code === "not_found") return new ConnectionWatchError("not_found", "No such watch.");
  if (error.code === "watch_unavailable" || error.code === "semantic_unavailable") {
    return new ConnectionWatchError("unavailable", error.message);
  }
  return new ConnectionWatchError("conflict", error.message);
}
