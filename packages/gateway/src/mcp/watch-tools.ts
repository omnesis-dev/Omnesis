// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import * as z from "zod/v4";
import { createLogger } from "@omnesis/core";
import { watchErrorSummary } from "../subscriptions/connection-watches.js";
import { describeWatchRoute } from "../subscriptions/watch-route.js";
import { MAX_WATCH_THREAD_CHARS } from "../subscriptions/host-watch-agent.js";
import {
  MAX_WATCH_INSTRUCTIONS_CHARS,
  WATCH_PREFER_VALUES,
  type WatchPrefer,
} from "../subscriptions/watch-instructions.js";
import { WATCH_FIRED_EVENT } from "./events/protocol.js";
import {
  chatApprovalCardText,
  chatApprovalOutcomeText,
  offerChatApproval,
  receiveChatApproval,
  type ChatApprovalCallContext,
  type ChatApprovalsBinding,
} from "./chat-approval-tools.js";
import type { McpServer } from "@modelcontextprotocol/server";
import type { PendingFiring } from "./events/poll.js";
import type { WatchRoute } from "../subscriptions/watch-route.js";
import type {
  ConnectionWatchReport,
  ConnectionWatchStart,
  ConnectionWatchView,
  DeliveryTicket,
  WatchInstructionsPatch,
  WatchRouteTest,
} from "../subscriptions/connection-watches.js";

/**
 * Watch tools for an MCP connection granted Watches access: create, list,
 * read, pause or resume, and delete the watches this connection owns, and
 * check for their firings.
 *
 * A watch is a standing question Omnesis evaluates as new data arrives. When
 * it fires, a connection that subscribed to the `omnesis.watch.fired` event
 * is told so, with identifiers only; a connection Omnesis cannot push to
 * finds the firing when it next checks. What the watch saw comes from asking
 * Answer about the firing.
 */

const log = createLogger("gateway:mcp").child("watch-tools");

const WATCHES_INTRO =
  "Use create_watch when the user wants to be told later about something that has not happened yet in their data, " +
  "such as an email, message or event arriving. Write the condition as one plain sentence about the user's data. ";

/**
 * How a client follows a new watch, for any MCP client: compiling takes
 * minutes, so create_watch answers before it is done, and the agent checks
 * back with get_watch.
 */
const WATCHES_FOLLOW_GENERIC =
  "Compiling a condition into a watch runs a model and usually takes one to several minutes, so create_watch usually answers within a few seconds with status compiling and the watch's watchId. " +
  "Do not call create_watch again for it, and never resubmit the condition in other words: that does not start it sooner. " +
  "Check it with get_watch about once a minute until its status is no longer compiling. It may then wait for the user's approval in Omnesis (status pending_approval) before it becomes active, or be refused, with the reason in refusedReason. " +
  "You can create several different watches one after another without waiting: each compiles on its own, and when Omnesis is already compiling several, a new one waits its turn (queuedAhead says how many wait ahead of it) and starts by itself. ";

/**
 * How a session of the Omnesis Claude Code plugin follows a new watch: the
 * plugin follows compilation and approval itself and wakes the session.
 */
const WATCHES_FOLLOW_PLUGIN =
  "You can create several different watches one after another without waiting: each compiles on its own, and when Omnesis is already compiling several, a new one waits its turn and starts by itself. " +
  "The watch may need the user's approval in Omnesis before it starts. Do not poll tools or ask the user to tell you when they approved it: the plugin follows its lifecycle. ";

const WATCHES_SUBSCRIBE =
  "Subscribe to the omnesis.watch.fired event through your client's event subscription (the MCP events/subscribe method, which registers a webhook), or hold an MCP events/stream open for it; when a watch fires, Omnesis sends that event, carrying the watchId and firingId. ";

/** The headers a helper's hand-written `events/poll` or `events/stream` request is refused without. */
const WATCHES_HELPER_HEADERS = `On MCP 2026-07-28 each of the helper's requests needs the HTTP headers MCP-Protocol-Version, Mcp-Method (the method) and Mcp-Name (${WATCH_FIRED_EVENT}). `;

/** How any client that cannot keep a subscription finds its firings. */
const WATCHES_CHECK =
  "Call check_watch_firings whenever you start a run or check in for the user: it lists the firings of your watches you have not asked about yet, each with its watchId and firingId, and answers in a few words when there are none. " +
  "A helper process that runs without a model can poll instead with the MCP events/poll method, using this connection's sign-in or a ticket from get_watch_ticket, and wake you only when a firing comes back. " +
  WATCHES_HELPER_HEADERS;

const WATCHES_PUSH_FALLBACK =
  "If your client cannot receive pushed events, check for firings instead. " + WATCHES_CHECK;

const WATCHES_POLL =
  "This client declared no MCP Events support, so find firings by checking for them. " +
  WATCHES_CHECK;

const WATCHES_SUBSCRIBE_PLUGIN_NOTE =
  "In Claude Code, the Omnesis plugin holds the stream for you and wakes the session with the firingId. ";

const WATCHES_REST =
  "To learn what happened, call ask_omnesis with a firing's firingId. " +
  "When you create a watch, say in purpose why the user wants it, and in instructions what to do when it fires; the user approves both with the watch. " +
  "Asking about a firing returns the watch's approved instructions and prefer, so a fresh run knows what to do: prefer same_conversation to continue the conversation that made the watch, fresh_run to have each firing start a new run. " +
  "update_watch with instructions or prefer asks the user again; the approved version keeps serving until they decide. " +
  "To have a Claude scheduled task handle a watch's firings, pass deliverTo with the task's API trigger address and token; the user confirms the task when approving the watch, and each firing then fires the task with the firingId to ask about. " +
  "Each watch says in route where its firings go; test_watch_route sends a test firing through it. " +
  "Use list_watches, get_watch, update_watch (pause, resume, or change instructions) and delete_watch to manage watches you created.";

/**
 * Said only to a connection bound to an agent host: target.thread routes a
 * firing among the host's agents and conversations, and any other connection
 * is refused it.
 */
export const WATCHES_HOST_MCP_INSTRUCTIONS =
  "This connection belongs to an agent host: each agent keeps and sees only its own watches; pass target.thread with create_watch and every firing carries the person, the agent and that thread.";

/** What the server tells an MCP client that can receive pushed events about watches. */
export const WATCHES_MCP_INSTRUCTIONS =
  WATCHES_INTRO + WATCHES_FOLLOW_GENERIC + WATCHES_SUBSCRIBE + WATCHES_PUSH_FALLBACK + WATCHES_REST;

/**
 * What the server tells an MCP client that declares no MCP Events support:
 * it learns of firings by checking for them.
 */
export const WATCHES_POLL_MCP_INSTRUCTIONS =
  WATCHES_INTRO + WATCHES_FOLLOW_GENERIC + WATCHES_POLL + WATCHES_REST;

/**
 * What the server tells a session of the Omnesis Claude Code plugin, the
 * client that asks for delivery tickets: its plugin follows each watch.
 */
export const WATCHES_PLUGIN_MCP_INSTRUCTIONS =
  WATCHES_INTRO +
  WATCHES_FOLLOW_PLUGIN +
  WATCHES_SUBSCRIBE +
  WATCHES_SUBSCRIBE_PLUGIN_NOTE +
  WATCHES_REST;

const watchId = z.string().min(1).max(128);

const instructionsField = z
  .string()
  .min(1)
  .max(MAX_WATCH_INSTRUCTIONS_CHARS)
  .refine((value) => value.trim().length > 0, "Instructions must not be blank.");

const preferField = z.enum(WATCH_PREFER_VALUES);

export const createWatchInputSchema = z.strictObject({
  condition: z
    .string()
    .min(1)
    .max(2_000)
    .refine((value) => value.trim().length > 0, "Condition must not be blank.")
    .describe("What to watch for, as one sentence about the user's data."),
  label: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("A short name for the watch, shown to the user and carried in each firing."),
  purpose: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Why the user wants this watch and what you will do when it fires, in one or two sentences. The user sees it when approving the watch, and their privacy policy reads it.",
    ),
  requestId: z
    .string()
    .min(8)
    .max(160)
    .regex(/^[A-Za-z0-9._:-]+$/u)
    .optional()
    .describe(
      "Stable idempotency key. Reuse it when retrying the same request. Without one, Omnesis makes one and returns it.",
    ),
  target: z
    .strictObject({
      thread: z
        .string()
        .min(1)
        .max(MAX_WATCH_THREAD_CHARS)
        .refine((value) => value.trim().length > 0, "Thread must not be blank.")
        .describe(
          "An agent host's own name for the conversation this watch belongs to. Every firing carries it back, so the host can deliver the firing there.",
        ),
    })
    .optional()
    .describe("Where the firings belong, for an agent host that runs many agents."),
  instructions: instructionsField
    .optional()
    .describe(
      "What to do each time the watch fires, for the run that handles the firing. The user approves it with the watch and their privacy policy reads it; asking Omnesis about a firing returns it.",
    ),
  prefer: preferField
    .optional()
    .describe(
      "How a firing should be handled: same_conversation continues the conversation that made the watch, fresh_run starts a new run. A hint the route and your client honour where they can.",
    ),
  deliverTo: z
    .strictObject({
      kind: z.literal("claude_task"),
      url: z
        .string()
        .min(1)
        .max(2_048)
        .describe(
          "The task's API trigger address, exactly https://api.anthropic.com/v1/claude_code/routines/trig_…/fire.",
        ),
      token: z.string().min(1).max(1_024).describe("The task's API trigger token."),
    })
    .optional()
    .describe(
      "A Claude scheduled task that receives each firing instead of your webhook. Only a Claude task's trigger address is accepted; the user confirms it when approving the watch. Omnesis never shows the token again.",
    ),
});

/**
 * create_watch as a connection not bound to an agent host sees it: without
 * target, which only an agent host's agent may name.
 */
export const connectionCreateWatchInputSchema = createWatchInputSchema.omit({ target: true });

export const watchIdInputSchema = z.strictObject({ watchId });

export const updateWatchInputSchema = z
  .strictObject({
    watchId,
    paused: z.boolean().optional().describe("true pauses the watch; false resumes it."),
    instructions: instructionsField
      .nullable()
      .optional()
      .describe(
        "New instructions for what to do when the watch fires; null removes them. The user approves the change; until then firings keep the approved instructions.",
      ),
    prefer: preferField
      .nullable()
      .optional()
      .describe("A new prefer; null removes it. Approved with the instructions."),
  })
  .refine(
    (value) =>
      value.paused !== undefined || value.instructions !== undefined || value.prefer !== undefined,
    "Pass paused, instructions or prefer.",
  );

const routeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("watch_hook"),
    format: z.enum(["signed", "claude_task"]),
    host: z.string(),
    suspended: z.boolean(),
  }),
  z.object({ kind: z.literal("webhook"), host: z.string(), suspended: z.boolean() }),
  z.object({
    kind: z.literal("stream"),
    open: z
      .boolean()
      .optional()
      .describe(
        "Whether a stream that receives the watch is open now. Absent for the Omnesis plugin while it is closed: the plugin opens one in the session that created each watch.",
      ),
  }),
  z.object({ kind: z.literal("hook"), host: z.string(), suspended: z.boolean() }),
  z
    .object({ kind: z.literal("poll") })
    .describe("Firings wait for the connection's next check_watch_firings or events/poll."),
  z.object({ kind: z.literal("none") }),
  z
    .object({ kind: z.literal("pending") })
    .describe("While the watch compiles: its route is decided once it is a watch."),
]);

const watchViewSchema = z.object({
  approvalId: z.string().optional(),
  watchId: z.string(),
  condition: z.string(),
  label: z.string().nullable(),
  purpose: z.string().nullable(),
  route: routeSchema.describe("Where this watch's firings go now."),
  deliverTo: z
    .object({
      kind: z.literal("claude_task"),
      triggerId: z.string(),
      confirmed: z.boolean(),
    })
    .nullable()
    .describe(
      "The Claude scheduled task this watch delivers to; until the user confirms it, firings take route.",
    ),
  status: z
    .enum([
      "compiling",
      "refused",
      "pending_approval",
      "active",
      "paused",
      "denied",
      "revoked",
      "expired",
      "held",
    ])
    .describe(
      "compiling while its condition is being compiled, usually one to several minutes; refused when it could not be made into a watch (see refusedReason).",
    ),
  refusedReason: z
    .string()
    .optional()
    .describe("Why it could not be made into a watch, when status is refused."),
  refusalAnswerTaskId: z
    .string()
    .optional()
    .describe("Read the refusal's explanation with get_answer_status and this taskId."),
  queuedAhead: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "While it is compiling but waits for a free compile slot: how many other requests wait ahead of it. It starts by itself.",
    ),
  createdAt: z.string(),
  lastFiredAt: z.string().nullable(),
  firingCount: z.number().int().nonnegative(),
  heldReason: z.string().optional(),
  deniedBy: z
    .enum(["user", "privacy_policy"])
    .optional()
    .describe("Who declined the watch, when status is denied."),
  thread: z.string().nullable().describe("The thread named when the watch was created."),
  instructions: z
    .string()
    .nullable()
    .describe("What to do when the watch fires, as the user approved it."),
  prefer: preferField.nullable().describe("How a firing should be handled, as approved."),
  instructionsChange: z
    .object({
      instructions: z.string().nullable(),
      prefer: preferField.nullable(),
      requestedAt: z.string(),
    })
    .nullable()
    .describe(
      "A change of instructions or prefer waiting for the user's approval; firings keep the approved version until then.",
    ),
});

/**
 * What `create_watch` returns: the watch, or word that it is still compiling.
 * One object schema rather than a union, because a tool's output schema is an
 * object; a compiling answer carries only its status, watch id and request id.
 */
const createWatchOutputSchema = watchViewSchema.partial().extend({
  status: watchViewSchema.shape.status,
  requestId: z.string().optional(),
  next: z
    .string()
    .optional()
    .describe("What to do next while the watch compiles, for a compiling answer."),
});

export interface McpWatchClient {
  /**
   * Whether the client is the Omnesis watches plugin's, which asks for each
   * new watch's delivery ticket and follows its compilation and approval
   * itself.
   */
  plugin: boolean;
  create(input: {
    condition: string;
    label?: string;
    purpose?: string;
    thread?: string;
    deliverTo?: { kind: "claude_task"; url: string; token: string };
    instructions?: string;
    prefer?: WatchPrefer;
    requestId: string;
  }): Promise<ConnectionWatchStart>;
  testRoute(watchId: string): Promise<WatchRouteTest>;
  /** The connection's watches, its create requests still compiling or refused included. */
  list(): Promise<ConnectionWatchReport[]>;
  /** One watch by id, a create request still compiling or refused included. */
  get(watchId: string): Promise<ConnectionWatchReport>;
  setPaused(watchId: string, paused: boolean): Promise<ConnectionWatchView>;
  /** Ask the user to change the watch's instructions; the approved ones keep serving. */
  changeInstructions(watchId: string, patch: WatchInstructionsPatch): Promise<ConnectionWatchView>;
  delete(watchId: string): Promise<void>;
  /** The firings of the connection's watches nobody has asked about yet. */
  checkFirings(watchId?: string): Promise<{ firings: PendingFiring[]; more: boolean }>;
  /**
   * A delivery ticket for one of the connection's watches, for a helper that
   * streams or polls its firings without the connection's sign-in.
   */
  issueTicket(watchId: string): Promise<DeliveryTicket & { resource: string }>;
}

/** A refusal the agent can act on, phrased from fixed sentences only. */
export class McpWatchToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpWatchToolError";
  }
}

const STATUS_TEXT: Record<ConnectionWatchReport["status"], string> = {
  compiling:
    "still compiling; compiling usually takes one to several minutes. Check it again with get_watch in about a minute",
  refused: "refused: it could not be made into a watch",
  pending_approval: "waiting for the user's approval in Omnesis",
  active: "active",
  paused: "paused",
  denied: "denied by the user or their privacy policy",
  revoked: "deleted",
  expired: "expired",
  held: "held: it cannot fire until the problem named in heldReason is fixed",
};

function describe(view: z.infer<typeof watchViewSchema>): string {
  const name = view.label ?? view.condition;
  if (view.status === "compiling" || view.status === "refused") {
    const reason = view.refusedReason ? ` ${view.refusedReason}` : "";
    const explained = view.refusalAnswerTaskId
      ? ` Read its explanation with get_answer_status taskId=${view.refusalAnswerTaskId}.`
      : "";
    return `Watch ${view.watchId} (${name}) is ${statusText(view)}.${queuedText(view.queuedAhead)}${reason}${explained}`;
  }
  const task =
    view.deliverTo && !view.deliverTo.confirmed
      ? ` The Claude scheduled task ${view.deliverTo.triggerId} waits for the user to confirm it in Omnesis; until then, firings take the route named above.`
      : "";
  const change = view.instructionsChange
    ? " A change of its instructions waits for the user's approval; firings keep the approved instructions until then."
    : "";
  const route =
    view.route.kind === "pending"
      ? "Where its firings go is decided once it has compiled."
      : routeSentence(view.route);
  return `Watch ${view.watchId} (${name}) is ${statusText(view)}. ${route}${task}${change}`;
}

type RouteView = z.infer<typeof routeSchema>;

/** A route as one sentence; a stream route without `open` is the plugin's per-session stream. */
function routeSentence(route: Exclude<RouteView, { kind: "pending" }>): string {
  if (route.kind === "stream" && route.open === undefined) {
    return "Firings go to the push stream the Omnesis plugin holds for the session that created the watch; a firing waits while that session is not connected.";
  }
  return describeWatchRoute(route as WatchRoute);
}

/**
 * A watch as this client is told about it. The Omnesis plugin opens a push
 * stream per watch in the session that created it, so whether such a stream
 * is open says nothing about the session asking — a watch made in an earlier
 * session shows its stream closed although this session's watches reach it.
 * The plugin is therefore not told that a stream is closed; a stream that is
 * open now, its own or another session's, is reported open.
 */
function forClient(
  view: z.infer<typeof watchViewSchema>,
  plugin: boolean,
): z.infer<typeof watchViewSchema> {
  if (!plugin || view.route.kind !== "stream" || view.route.open !== false) return view;
  return { ...view, route: { kind: "stream" } };
}

/** What a compiling request waiting for a slot is told; empty for one that is not waiting. */
function queuedText(ahead: number | undefined): string {
  if (ahead === undefined) return "";
  return ahead === 0
    ? " It is queued: it starts as soon as one of the compiles already running finishes."
    : ` It is queued, ${ahead} ahead of it; it starts by itself when its turn comes.`;
}

function statusText(view: Pick<ConnectionWatchReport, "status"> & { deniedBy?: string }): string {
  if (view.status === "denied" && view.deniedBy === "user") return "declined by the user";
  if (view.status === "denied" && view.deniedBy === "privacy_policy")
    return "declined by the user's privacy policy";
  return STATUS_TEXT[view.status];
}

/**
 * A new watch as told to a client whose plugin asks for its delivery ticket
 * next: the push stream that ticket opens is its route.
 */
function describeForPlugin(view: z.infer<typeof watchViewSchema>): string {
  const when =
    view.status === "pending_approval" ? "Once the user approves it, its firings" : "Its firings";
  return `Watch ${view.watchId} (${view.label ?? view.condition}) is ${statusText(view)}. ${when} are delivered to this session: the Omnesis plugin opens its push stream and wakes this session when it fires.`;
}

/** One line per receiver a route test reached, or why it reached none. */
function describeRouteTest(watchId: string, test: WatchRouteTest, push: boolean): string {
  if (test.route.kind === "stream") {
    return `Nothing was sent: watch ${watchId}'s firings go to a push stream, which receives firings only. ${describeWatchRoute(test.route)}`;
  }
  if (test.route.kind === "poll") {
    return `Nothing was sent: watch ${watchId}'s firings wait for your next check, which finds firings only. ${describeWatchRoute(test.route)}`;
  }
  if (test.results.length === 0) {
    return test.route.kind === "none"
      ? `Nothing was sent: no route receives watch ${watchId}. ${receiveReminder(watchId, push)}`
      : `Nothing was sent: the route for watch ${watchId} is not taking deliveries now. ${describeWatchRoute(test.route)}`;
  }
  const claudeTask = test.route.kind === "watch_hook" && test.route.format === "claude_task";
  return test.results
    .map((result) =>
      result.delivered
        ? claudeTask
          ? "The test fired the Claude scheduled task; its message says it is a test and names no firing."
          : `The test reached ${result.host}; it is an ${WATCH_FIRED_EVENT} event with test: true.`
        : `The test did not reach ${result.host}: ${result.failure ?? "it failed"}${result.status === undefined ? "" : ` (HTTP ${result.status})`}.`,
    )
    .join("\n");
}

/**
 * A failed watch call as the agent reads it. A refusal carries its own fixed
 * sentences; anything else is unexpected, and is logged with its cause, never
 * the call's arguments, before the agent is told to try again.
 */
function failure(tool: string, error: unknown) {
  if (!(error instanceof McpWatchToolError)) {
    log.warn(`${tool} failed unexpectedly: ${watchErrorSummary(error)}`);
  }
  return {
    content: [
      {
        type: "text" as const,
        text:
          error instanceof McpWatchToolError
            ? error.message
            : "Omnesis could not complete this watch request. Try again later.",
      },
    ],
    isError: true,
  };
}

/**
 * The next step also appears in the structured answer for clients that
 * show only structured content.
 */
function compilingNext(
  started: Extract<ConnectionWatchStart, { status: "compiling" }>,
  plugin: boolean,
): string {
  const queued = queuedText(started.queuedAhead).trim();
  if (plugin) {
    return `${queued ? `${queued} ` : ""}The plugin follows compilation and approval automatically; do not poll or ask the user to report approval. You may create other watches meanwhile.`;
  }
  const follow =
    `Check it with get_watch (watchId ${started.watchId}) about once a minute until its status is no longer compiling; ` +
    "it may then wait for the user's approval in Omnesis (pending_approval) before it becomes active, or be refused with a reason.";
  return (
    `${queued ? `${queued} ` : ""}Compiling runs a model and usually takes one to several minutes. Do not call create_watch again for it, and never with the condition in other words. ${follow} ` +
    `If you must retry this same request, reuse requestId ${started.requestId}. You may create other, different watches meanwhile.`
  );
}

function describeCompiling(
  started: Extract<ConnectionWatchStart, { status: "compiling" }>,
  plugin: boolean,
): string {
  // The separate Claude watch plugin reads a watch id only before " (".
  // Keep that signal even when the watch has yet to finish compiling.
  const host = plugin ? " (plugin)" : "";
  return `Watch ${started.watchId}${host} is compiling. ${compilingNext(started, plugin)}`;
}

const deliveryTicketSchema = z.object({
  watchId: z.string(),
  ticket: z.string(),
  cursor: z.string(),
  event: z.literal(WATCH_FIRED_EVENT),
  resource: z.string().url(),
});

const checkFiringsOutputSchema = z.object({
  firings: z.array(
    z.object({
      watchId: z.string(),
      firingId: z.string(),
      firedAt: z.string(),
      condition: z.string(),
      label: z.string().nullable(),
      matchCount: z.number().int().nonnegative(),
      prefer: preferField.optional(),
      seenBefore: z.boolean(),
    }),
  ),
  more: z.boolean().describe("More firings wait than one check lists; check again after asking."),
});

/**
 * A check as the agent reads it: a few words when nothing waits, so an agent
 * that checks on every run spends almost nothing on an empty inbox.
 */
function describeCheck(checked: { firings: PendingFiring[]; more: boolean }): string {
  if (checked.firings.length === 0) return "No new firings.";
  const lines = checked.firings.map(
    (firing) =>
      `- ${firing.label ?? firing.condition} (watch ${firing.watchId}) fired at ${firing.firedAt}: ask_omnesis with firingId ${firing.firingId}${firing.seenBefore ? " (seen before)" : ""}`,
  );
  const more = checked.more ? "\nMore firings wait; check again after asking about these." : "";
  return `${checked.firings.length === 1 ? "1 firing" : `${checked.firings.length} firings`} to handle. For each, call ask_omnesis with its firingId to learn what happened and what to do:\n${lines.join("\n")}${more}`;
}

const routeTestOutputSchema = z.object({
  route: routeSchema,
  results: z.array(
    z.object({
      host: z.string(),
      delivered: z.boolean(),
      failure: z.string().optional(),
      status: z.number().int().optional(),
    }),
  ),
});

/**
 * Said with a watch create_watch returns while nothing receives it. Agents
 * have been seen creating a watch and never subscribing or checking, which
 * leaves it firing to nobody but the owner.
 */
function receiveReminder(watchId: string, push: boolean): string {
  const check =
    "call check_watch_firings whenever you start a run or check in for the user, or poll with the MCP events/poll method";
  return push
    ? `Unless a subscription you hold already covers all your watches, ` +
        `subscribe to the ${WATCH_FIRED_EVENT} event for watchId ${watchId} through your client's event subscription (the MCP events/subscribe method) or open an MCP events/stream for it; if your client cannot receive pushed events, ${check}.`
    : `To learn when it fires, ${check}; until you have checked once, the user is told about its firings instead.`;
}

const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const readAnnotations = { ...writeAnnotations, readOnlyHint: true };

export function registerWatchMcpTools(
  server: McpServer,
  client: McpWatchClient,
  options: {
    push: boolean;
    /** Whether the connection is bound to an agent host, whose agents may name a thread. */
    hostBound?: boolean;
    /**
     * Offers what waits on a watch (its approval, its agent's task, a change
     * of its instructions) for the owner to decide in the agent's client.
     */
    approvals?: ChatApprovalsBinding | undefined;
  } = { push: true },
): void {
  // The Omnesis plugin follows each watch itself; every other client follows
  // it with get_watch.
  const { plugin } = client;
  const { push, hostBound = false, approvals } = options;

  type WatchView = z.infer<typeof watchViewSchema>;
  /**
   * A watch result: what waits on the watch is asked about in the client
   * once, or offered on the approval card. `note` follows the description.
   */
  async function watchResult(view: WatchView, context: ChatApprovalCallContext, note = "") {
    const result = (extra: string) => ({
      content: [{ type: "text" as const, text: `${describe(view)}${extra}` }],
      structuredContent: view,
    });
    if (!approvals) return result(note);
    const pending = await approvals.service.forWatch(approvals.grantId, {
      watchId: view.watchId,
      approvalId: view.approvalId,
    });
    if (pending.length === 0) return result(note);
    return (
      offerChatApproval(approvals, context, pending, view.watchId) ??
      result(`${note}${chatApprovalCardText(approvals, context, pending)}`)
    );
  }
  /**
   * The answer to a form a watch tool asked for: the watch as it stands now,
   * read instead of repeating the call's action. Null for any other call.
   */
  async function receivedWatch(context: ChatApprovalCallContext) {
    const received = await receiveChatApproval(approvals, context);
    if (!received) return null;
    const view = forClient(watchViewSchema.parse(await client.get(received.subject)), plugin);
    return watchResult(
      view,
      context,
      received.outcome ? ` ${chatApprovalOutcomeText(received.outcome)}` : "",
    );
  }
  server.registerTool(
    "create_watch",
    {
      title: "WATCHES — Create a watch",
      description:
        "Ask Omnesis to watch the user's incoming data for a condition and emit an omnesis.watch.fired event each time it is met. " +
        "Compiling a condition runs a model and usually takes one to several minutes, so this usually answers within a few seconds with status compiling and the watch's watchId. " +
        (plugin
          ? "The Omnesis plugin follows compilation and approval for you. "
          : "Then check it with get_watch about once a minute until it is no longer compiling; do not call create_watch again for it, and never reword the condition to retry. ") +
        "Several different watches may compile at once; beyond what Omnesis compiles together, a new one waits its turn (queuedAhead) and starts by itself. " +
        "The watch may wait for the user's approval in Omnesis. " +
        (push
          ? "To be woken when it fires, subscribe to the omnesis.watch.fired event through your client's event subscription (the MCP events/subscribe method), or hold an MCP events/stream open for it; a client that cannot receive pushed events calls check_watch_firings instead."
          : "To learn when it fires, call check_watch_firings whenever you start a run or check in for the user."),
      // A connection not bound to an agent host is not offered target at all:
      // its plain schema refuses the key. The handler reads the host form,
      // whose fields are a superset of the plain one's.
      inputSchema: hostBound
        ? createWatchInputSchema
        : (connectionCreateWatchInputSchema as unknown as typeof createWatchInputSchema),
      outputSchema: createWatchOutputSchema,
      annotations: writeAnnotations,
    },
    async (args, context) => {
      try {
        const answered = await receivedWatch(context);
        if (answered) return answered;
      } catch (error) {
        return failure("create_watch", error);
      }
      const requestId = args.requestId ?? `req-${randomUUID()}`;
      let started: ConnectionWatchStart;
      try {
        started = await client.create({
          condition: args.condition.trim(),
          ...(args.label ? { label: args.label.trim() } : {}),
          ...(args.purpose ? { purpose: args.purpose.trim() } : {}),
          ...(args.target ? { thread: args.target.thread.trim() } : {}),
          ...(args.instructions ? { instructions: args.instructions.trim() } : {}),
          ...(args.prefer ? { prefer: args.prefer } : {}),
          ...(args.deliverTo
            ? {
                deliverTo: {
                  kind: "claude_task" as const,
                  url: args.deliverTo.url.trim(),
                  token: args.deliverTo.token.trim(),
                },
              }
            : {}),
          requestId,
        });
      } catch (error) {
        return failure("create_watch", error);
      }
      try {
        if (started.status === "compiling") {
          return {
            content: [{ type: "text" as const, text: describeCompiling(started, plugin) }],
            structuredContent: {
              status: "compiling" as const,
              requestId: started.requestId,
              watchId: started.watchId,
              ...(started.queuedAhead === undefined ? {} : { queuedAhead: started.queuedAhead }),
              next: compilingNext(started, plugin),
            },
          };
        }
        const parsed = watchViewSchema.parse(started.watch);
        // The plugin asks for the delivery ticket next, and the push stream
        // that ticket opens is the route; say so now rather than "none".
        const forPlugin = parsed.route.kind === "none" && parsed.deliverTo === null && plugin;
        const watch = forPlugin
          ? { ...parsed, route: { kind: "stream" as const } }
          : forClient(parsed, plugin);
        if (forPlugin)
          return {
            content: [{ type: "text" as const, text: describeForPlugin(watch) }],
            structuredContent: watch,
          };
        return await watchResult(
          watch,
          context,
          watch.route.kind !== "none" || watch.deliverTo !== null
            ? ""
            : ` ${receiveReminder(watch.watchId, push)}`,
        );
      } catch (error) {
        // The watch exists: answer with its id and status rather than an
        // error, which would have the agent make it again.
        const watchId = started.status === "compiling" ? started.watchId : started.watch.watchId;
        const status = started.status === "compiling" ? "compiling" : started.watch.status;
        log.warn(`create_watch could not describe watch ${watchId}: ${watchErrorSummary(error)}`);
        return {
          content: [
            {
              type: "text" as const,
              text: `Watch ${watchId} was created; its status is ${status}. Check it with get_watch.`,
            },
          ],
          structuredContent: { status, watchId, requestId },
        };
      }
    },
  );
  // The Claude Code plugin brings firings to the session itself.
  if (!client.plugin)
    server.registerTool(
      "check_watch_firings",
      {
        title: "WATCHES — Check for firings",
        description:
          "List the firings of your watches you have not asked Omnesis about yet, oldest first, from the last seven days. " +
          "Call it whenever you start a run or check in for the user. For each firing, call ask_omnesis with its firingId to learn what happened and the watch's approved instructions; a firing you have asked about is no longer listed. " +
          "seenBefore is true for a firing an earlier check or delivery already handed you.",
        inputSchema: z.strictObject({
          watchId: watchId
            .optional()
            .describe("Only this watch's firings. Omit for all your watches."),
        }),
        outputSchema: checkFiringsOutputSchema,
        annotations: { ...writeAnnotations, idempotentHint: true },
      },
      async ({ watchId: id }) => {
        try {
          const checked = await client.checkFirings(id);
          return {
            content: [{ type: "text" as const, text: describeCheck(checked) }],
            structuredContent: checked,
          };
        } catch (error) {
          return failure("check_watch_firings", error);
        }
      },
    );
  server.registerTool(
    "get_watch_ticket",
    {
      title: "WATCHES — Get a watch's delivery ticket",
      description:
        "Issue a receive-only ticket for one of your watches, for a helper process that receives its firings without this connection's sign-in, such as a scheduled script with no model in it. " +
        "The helper sends MCP events/poll (or holds events/stream open) at the returned resource with the ticket as its bearer token, starting from the returned cursor; the ticket reads that watch's firings and nothing else. " +
        WATCHES_HELPER_HEADERS +
        "Call it once for each helper and keep the ticket: a watch holds at most four, and each new one revokes the oldest. " +
        "The Omnesis Claude Code plugin calls it itself after create_watch.",
      inputSchema: watchIdInputSchema,
      outputSchema: deliveryTicketSchema,
      annotations: { ...writeAnnotations, idempotentHint: false },
    },
    async ({ watchId: id }) => {
      try {
        const issued = await client.issueTicket(id);
        const ticket = {
          watchId: issued.watchId,
          ticket: issued.ticket,
          cursor: issued.cursor,
          event: WATCH_FIRED_EVENT,
          resource: issued.resource,
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(ticket) }],
          structuredContent: ticket,
        };
      } catch (error) {
        return failure("get_watch_ticket", error);
      }
    },
  );
  server.registerTool(
    "list_watches",
    {
      title: "WATCHES — List your watches",
      description:
        "List your watches, with their status, including any still compiling (status compiling) or recently refused while compiling (status refused).",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ watches: z.array(watchViewSchema) }),
      annotations: readAnnotations,
    },
    async () => {
      try {
        const watches = (await client.list()).map((watch) =>
          forClient(watchViewSchema.parse(watch), plugin),
        );
        const text =
          watches.length === 0
            ? "This connection has no watches."
            : watches.map((view) => describe(view)).join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { watches } };
      } catch (error) {
        return failure("list_watches", error);
      }
    },
  );
  server.registerTool(
    "get_watch",
    {
      title: "WATCHES — Get a watch",
      description:
        "Read one of your watches by the watchId create_watch returned, including one still compiling. " +
        "Status compiling means its condition is still being compiled, which usually takes one to several minutes: check again in about a minute. " +
        "It then reads pending_approval while it waits for the user in Omnesis, active once it runs, or refused with refusedReason.",
      inputSchema: watchIdInputSchema,
      outputSchema: watchViewSchema,
      annotations: readAnnotations,
    },
    async ({ watchId: id }, context) => {
      try {
        const answered = await receivedWatch(context);
        if (answered) return answered;
        const view = forClient(watchViewSchema.parse(await client.get(id)), plugin);
        return await watchResult(view, context);
      } catch (error) {
        return failure("get_watch", error);
      }
    },
  );
  server.registerTool(
    "test_watch_route",
    {
      title: "WATCHES — Test where a watch's firings go",
      description:
        "Send one test firing of a watch you created through its route now, and report whether the receiver accepted it. " +
        "The test is an omnesis.watch.fired event with test: true; nothing happened, so there is nothing to ask Omnesis about it.",
      inputSchema: watchIdInputSchema,
      outputSchema: routeTestOutputSchema,
      annotations: { ...writeAnnotations, idempotentHint: false, openWorldHint: true },
    },
    async ({ watchId: id }) => {
      try {
        const test = await client.testRoute(id);
        return {
          content: [{ type: "text" as const, text: describeRouteTest(id, test, push) }],
          structuredContent: test,
        };
      } catch (error) {
        return failure("test_watch_route", error);
      }
    },
  );
  server.registerTool(
    "update_watch",
    {
      title: "WATCHES — Pause, resume or change a watch's instructions",
      description:
        "Pause or resume one of your watches, or change its instructions or prefer. A change of instructions or prefer waits for the user's approval in Omnesis; until they approve it, firings and ask_omnesis keep the approved version, and if they keep it, it stays. " +
        "To change what a watch looks for, delete it and create a new one.",
      inputSchema: updateWatchInputSchema,
      outputSchema: watchViewSchema,
      annotations: writeAnnotations,
    },
    async ({ watchId: id, paused, instructions, prefer }, context) => {
      try {
        const answered = await receivedWatch(context);
        if (answered) return answered;
        let view: ConnectionWatchView | null = null;
        if (instructions !== undefined || prefer !== undefined) {
          view = await client.changeInstructions(id, {
            ...(instructions === undefined
              ? {}
              : { instructions: instructions === null ? null : instructions.trim() }),
            ...(prefer === undefined ? {} : { prefer }),
          });
        }
        if (paused !== undefined) view = await client.setPaused(id, paused);
        if (view === null) throw new McpWatchToolError("Pass paused, instructions or prefer.");
        return await watchResult(forClient(watchViewSchema.parse(view), plugin), context);
      } catch (error) {
        return failure("update_watch", error);
      }
    },
  );
  server.registerTool(
    "delete_watch",
    {
      title: "WATCHES — Delete a watch",
      description:
        "Delete one of your watches. It stops firing at once. A watch still compiling is deleted too: whatever its compile makes is removed.",
      inputSchema: watchIdInputSchema,
      outputSchema: z.object({ watchId: z.string(), deleted: z.literal(true) }),
      annotations: { ...writeAnnotations, destructiveHint: true },
    },
    async ({ watchId: id }) => {
      try {
        await client.delete(id);
        return {
          content: [{ type: "text" as const, text: `Watch ${id} was deleted.` }],
          structuredContent: { watchId: id, deleted: true as const },
        };
      } catch (error) {
        return failure("delete_watch", error);
      }
    },
  );
}
