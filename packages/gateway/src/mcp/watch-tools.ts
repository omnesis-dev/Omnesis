// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as z from "zod/v4";
import { describeWatchRoute } from "../subscriptions/watch-route.js";
import { MAX_WATCH_THREAD_CHARS } from "../subscriptions/host-watch-agent.js";
import {
  MAX_WATCH_INSTRUCTIONS_CHARS,
  WATCH_PREFER_VALUES,
  type WatchPrefer,
} from "../subscriptions/watch-instructions.js";
import { WATCH_FIRED_EVENT } from "./events/protocol.js";
import type { McpServer } from "@modelcontextprotocol/server";
import type {
  ConnectionWatchStart,
  ConnectionWatchView,
  DeliveryTicket,
  WatchInstructionsPatch,
  WatchRouteTest,
} from "../subscriptions/connection-watches.js";

/**
 * Watch tools for an MCP connection granted Watches access: create, list,
 * read, pause or resume, and delete the watches this connection owns.
 *
 * A watch is a standing question Omnesis evaluates as new data arrives. When
 * it fires, a connection that subscribed to the `omnesis.watch.fired` event
 * is told so, with identifiers only; what the watch saw comes from asking
 * Answer about the firing.
 */

export const WATCHES_MCP_INSTRUCTIONS =
  "Use create_watch when the user wants to be told later about something that has not happened yet in their data, " +
  "such as an email, message or event arriving. Write the condition as one plain sentence about the user's data. " +
  "The watch may need the user's approval in Omnesis before it starts. Do not poll tools or ask the user to tell you when they approved it: the plugin follows its lifecycle. A fallback zero-token Monitor may run `omnesis watches wait <id> --until live --timeout 30m`. " +
  "Subscribe to the omnesis.watch.fired event through your client's event subscription (the MCP events/subscribe method, which registers a webhook), or hold an MCP events/stream open for it; when a watch fires, Omnesis sends that event, carrying the watchId and firingId. In Claude Code, the Omnesis plugin holds the stream for you and wakes the session with the firingId. To learn what happened, " +
  "call ask_omnesis with that firingId. " +
  "When you create a watch, say in purpose why the user wants it, and in instructions what to do when it fires; the user approves both with the watch. " +
  "Asking about a firing returns the watch's approved instructions and prefer, so a fresh run knows what to do: prefer same_conversation to continue the conversation that made the watch, fresh_run to have each firing start a new run. " +
  "update_watch with instructions or prefer asks the user again; the approved version keeps serving until they decide. " +
  "To have a Claude scheduled task handle a watch's firings, pass deliverTo with the task's API trigger address and token; the user confirms the task when approving the watch, and each firing then fires the task with the firingId to ask about. " +
  "Each watch says in route where its firings go; test_watch_route sends a test firing through it. " +
  "On an agent host, each agent keeps and sees only its own watches; pass target.thread with create_watch and every firing carries the person, the agent and that thread. " +
  "Use list_watches, get_watch, update_watch (pause, resume, or change instructions) and delete_watch to manage watches you created.";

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
    .describe("Stable idempotency key. Reuse it when retrying the same request."),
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
  z.object({ kind: z.literal("stream"), open: z.boolean() }),
  z.object({ kind: z.literal("hook"), host: z.string(), suspended: z.boolean() }),
  z.object({ kind: z.literal("none") }),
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
  status: z.enum(["pending_approval", "active", "paused", "denied", "revoked", "expired", "held"]),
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
 * object; a compiling answer carries only its status and request id.
 */
const createWatchOutputSchema = watchViewSchema.partial().extend({
  status: z.enum([
    "compiling",
    "pending_approval",
    "active",
    "paused",
    "denied",
    "revoked",
    "expired",
    "held",
  ]),
  requestId: z.string().optional(),
});

export interface McpWatchClient {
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
  list(): Promise<ConnectionWatchView[]>;
  get(watchId: string): Promise<ConnectionWatchView>;
  setPaused(watchId: string, paused: boolean): Promise<ConnectionWatchView>;
  /** Ask the user to change the watch's instructions; the approved ones keep serving. */
  changeInstructions(watchId: string, patch: WatchInstructionsPatch): Promise<ConnectionWatchView>;
  delete(watchId: string): Promise<void>;
  /**
   * A delivery ticket for one of the connection's watches. Present only for
   * a client whose plugin opens a watch's push stream with one; the
   * `get_watch_ticket` tool exists only then.
   */
  issueTicket?(watchId: string): Promise<DeliveryTicket & { resource: string }>;
}

/** A refusal the agent can act on, phrased from fixed sentences only. */
export class McpWatchToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpWatchToolError";
  }
}

const STATUS_TEXT: Record<ConnectionWatchView["status"], string> = {
  pending_approval: "waiting for the user's approval in Omnesis",
  active: "active",
  paused: "paused",
  denied: "denied by the user or their privacy policy",
  revoked: "deleted",
  expired: "expired",
  held: "held: it cannot fire until the problem named in heldReason is fixed",
};

function describe(view: ConnectionWatchView): string {
  const name = view.label ?? view.condition;
  const task =
    view.deliverTo && !view.deliverTo.confirmed
      ? ` The Claude scheduled task ${view.deliverTo.triggerId} waits for the user to confirm it in Omnesis; until then, firings take the route named above.`
      : "";
  const change = view.instructionsChange
    ? " A change of its instructions waits for the user's approval; firings keep the approved instructions until then."
    : "";
  return `Watch ${view.watchId} (${name}) is ${statusText(view)}. ${describeWatchRoute(view.route)}${task}${change}`;
}

function statusText(view: ConnectionWatchView): string {
  if (view.status === "denied" && view.deniedBy === "user") return "declined by the user";
  if (view.status === "denied" && view.deniedBy === "privacy_policy")
    return "declined by the user's privacy policy";
  return STATUS_TEXT[view.status];
}

/**
 * A new watch as told to a client whose plugin asks for its delivery ticket
 * next: the push stream that ticket opens is its route.
 */
function describeForPlugin(view: ConnectionWatchView): string {
  const when =
    view.status === "pending_approval" ? "Once the user approves it, its firings" : "Its firings";
  return `Watch ${view.watchId} (${view.label ?? view.condition}) is ${statusText(view)}. ${when} are delivered to this session: the Omnesis plugin opens its push stream and wakes this session when it fires.`;
}

/** One line per receiver a route test reached, or why it reached none. */
function describeRouteTest(watchId: string, test: WatchRouteTest): string {
  if (test.route.kind === "stream") {
    return `Nothing was sent: watch ${watchId}'s firings go to a push stream, which receives firings only. ${describeWatchRoute(test.route)}`;
  }
  if (test.results.length === 0) {
    return test.route.kind === "none"
      ? `Nothing was sent: no route receives watch ${watchId}. ${subscribeReminder(watchId)}`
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

function failure(error: unknown) {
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

const deliveryTicketSchema = z.object({
  watchId: z.string(),
  ticket: z.string(),
  cursor: z.string(),
  event: z.literal(WATCH_FIRED_EVENT),
  resource: z.string().url(),
});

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
 * Said with every watch create_watch returns. A watch reaches its agent only
 * through a webhook the agent registered, and agents have been seen creating a
 * watch and never subscribing, which leaves it firing to nobody.
 */
function subscribeReminder(watchId: string): string {
  return (
    `It reaches you only through a webhook or a push stream: unless one you hold already covers all your watches, ` +
    `subscribe to the ${WATCH_FIRED_EVENT} event for watchId ${watchId} through your client's event subscription (the MCP events/subscribe method), or open an MCP events/stream for it.`
  );
}

const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const readAnnotations = { ...writeAnnotations, readOnlyHint: true };

export function registerWatchMcpTools(server: McpServer, client: McpWatchClient): void {
  server.registerTool(
    "create_watch",
    {
      title: "WATCHES — Create a watch",
      description:
        "Ask Omnesis to watch the user's incoming data for a condition and emit an omnesis.watch.fired event each time it is met. " +
        "Compiling a condition runs a model and can take a minute or more. If it is not done within about 20 seconds this returns status compiling: " +
        "call create_watch again with the same requestId and condition to collect the watch; that never starts a second compile. " +
        "The watch may wait for the user's approval in Omnesis. To be woken when it fires, subscribe to the omnesis.watch.fired event through your client's event subscription (the MCP events/subscribe method), or hold an MCP events/stream open for it.",
      inputSchema: createWatchInputSchema,
      outputSchema: createWatchOutputSchema,
      annotations: writeAnnotations,
    },
    async (args) => {
      try {
        const started = await client.create({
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
          requestId: args.requestId,
        });
        if (started.status === "compiling") {
          return {
            content: [
              {
                type: "text" as const,
                text: `Watch ${started.watchId} is compiling. The plugin follows compilation and approval automatically; do not poll or ask the user to report approval.`,
              },
            ],
            structuredContent: {
              status: "compiling" as const,
              requestId: started.requestId,
              watchId: started.watchId,
            },
          };
        }
        const parsed = watchViewSchema.parse(started.watch);
        // The plugin asks for the delivery ticket next, and the push stream
        // that ticket opens is the route; say so now rather than "none".
        const forPlugin =
          parsed.route.kind === "none" && parsed.deliverTo === null && client.issueTicket;
        const watch = forPlugin
          ? { ...parsed, route: { kind: "stream" as const, open: false } }
          : parsed;
        return {
          content: [
            {
              type: "text" as const,
              text: forPlugin
                ? describeForPlugin(watch)
                : watch.route.kind !== "none" || watch.deliverTo !== null
                  ? describe(watch)
                  : `${describe(watch)} ${subscribeReminder(watch.watchId)}`,
            },
          ],
          structuredContent: watch,
        };
      } catch (error) {
        return failure(error);
      }
    },
  );
  const issueTicket = client.issueTicket?.bind(client);
  if (issueTicket) {
    server.registerTool(
      "get_watch_ticket",
      {
        title: "WATCHES — Get a watch's delivery ticket",
        description:
          "For the omnesis-watches Claude Code plugin, which calls it itself after create_watch and hides it from the model. " +
          "Issues a receive-only ticket that opens the MCP events/stream for one of your watches.",
        inputSchema: watchIdInputSchema,
        outputSchema: deliveryTicketSchema,
        annotations: { ...writeAnnotations, idempotentHint: false },
      },
      async ({ watchId: id }) => {
        try {
          const issued = await issueTicket(id);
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
          return failure(error);
        }
      },
    );
  }
  server.registerTool(
    "list_watches",
    {
      title: "WATCHES — List your watches",
      description: "List your watches, with their status.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ watches: z.array(watchViewSchema) }),
      annotations: readAnnotations,
    },
    async () => {
      try {
        const watches = (await client.list()).map((watch) => watchViewSchema.parse(watch));
        const text =
          watches.length === 0
            ? "This connection has no watches."
            : watches.map((view) => describe(view)).join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { watches } };
      } catch (error) {
        return failure(error);
      }
    },
  );
  server.registerTool(
    "get_watch",
    {
      title: "WATCHES — Get a watch",
      description: "Read one of your watches.",
      inputSchema: watchIdInputSchema,
      outputSchema: watchViewSchema,
      annotations: readAnnotations,
    },
    async ({ watchId: id }) => {
      try {
        const view = watchViewSchema.parse(await client.get(id));
        return {
          content: [{ type: "text" as const, text: describe(view) }],
          structuredContent: view,
        };
      } catch (error) {
        return failure(error);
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
          content: [{ type: "text" as const, text: describeRouteTest(id, test) }],
          structuredContent: test,
        };
      } catch (error) {
        return failure(error);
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
    async ({ watchId: id, paused, instructions, prefer }) => {
      try {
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
        view = watchViewSchema.parse(view);
        return {
          content: [{ type: "text" as const, text: describe(view) }],
          structuredContent: view,
        };
      } catch (error) {
        return failure(error);
      }
    },
  );
  server.registerTool(
    "delete_watch",
    {
      title: "WATCHES — Delete a watch",
      description: "Delete one of your watches. It stops firing at once.",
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
        return failure(error);
      }
    },
  );
}
