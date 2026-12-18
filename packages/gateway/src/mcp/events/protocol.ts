// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { canonicalJson } from "@omnesis/core";
import * as z from "zod/v4";

/**
 * The wire vocabulary of the MCP Events extension as this gateway speaks it.
 *
 * Delivery is pushed, two ways: to a webhook the client registered, or down
 * an `events/stream` response the client holds open, opened with the
 * connection's sign-in or with a delivery ticket for one watch. A client
 * Omnesis cannot push to polls instead, with `events/poll` (sign-in or
 * ticket) or the `check_watch_firings` tool.
 *
 * Two dialects are live, and a client says which it speaks in the per-request
 * capabilities of the 2026-07-28 envelope. The extension as published declares
 * `extensions["io.modelcontextprotocol/events"]`; it numbers a callback failure
 * `-32027` and gives every delivered message its own `webhook-id`. The earlier
 * design sketch, which ChatGPT implements, declares a top-level `events`; it
 * numbers the same failure `-32015` and uses the event's `eventId` as the
 * `webhook-id`. A request that declares neither, including every request on an
 * older revision, which carries no envelope, does not support Events.
 */

export const EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";
export const WATCH_FIRED_EVENT = "omnesis.watch.fired";

/** The prefix of a delivery test's firing id; no stored firing has it. */
export const TEST_FIRING_PREFIX = "test_";

export type EventsDialect = "mcp" | "chatgpt";

/** JSON-RPC error codes the extension defines, by name. */
export const EVENTS_ERROR = {
  invalidParams: -32602,
  notFound: -32023,
  forbidden: -32024,
  resourceExhausted: -32025,
  unsupported: -32026,
} as const;

/** The callback-failure code, which the two dialects number differently. */
export function callbackEndpointErrorCode(dialect: EventsDialect): number {
  return dialect === "mcp" ? -32027 : -32015;
}

/** Fixed failure categories; never raw endpoint responses. */
export type CallbackFailure =
  "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

/**
 * The Events dialect a request's client declares in its per-request
 * capabilities, or null when it declares none.
 */
export function declaredEventsDialect(capabilities: unknown): EventsDialect | null {
  if (typeof capabilities !== "object" || capabilities === null) return null;
  const declared = capabilities as Record<string, unknown>;
  const extensions = declared["extensions"];
  if (
    typeof extensions === "object" &&
    extensions !== null &&
    EVENTS_EXTENSION_ID in (extensions as Record<string, unknown>)
  ) {
    return "mcp";
  }
  return typeof declared["events"] === "object" && declared["events"] !== null ? "chatgpt" : null;
}

/**
 * Clients known to support MCP Events that do not declare it per request,
 * recognised by their User-Agent. ChatGPT subscribes to events but announces
 * only other extensions, so without this it would be treated as a client that
 * cannot be pushed to. Claude Code declares no Events support of its own; its
 * Omnesis plugin asks `get_watch_ticket` for a delivery ticket after each
 * watch it creates, holds an `events/stream` open with it, and follows each
 * watch's compilation and approval itself, so the server speaks to it as the
 * plugin.
 */
const KNOWN_EVENTS_CLIENTS: readonly {
  userAgentPrefix: string;
  dialect: EventsDialect;
  watchesPlugin: boolean;
}[] = [
  { userAgentPrefix: "openai-mcp/", dialect: "chatgpt", watchesPlugin: false },
  { userAgentPrefix: "claude-code/", dialect: "mcp", watchesPlugin: true },
];

function knownEventsClient(userAgent: string | undefined) {
  const agent = userAgent?.trim().toLowerCase() ?? "";
  return KNOWN_EVENTS_CLIENTS.find((client) => agent.startsWith(client.userAgentPrefix));
}

/**
 * Whether a request comes from the Omnesis watches plugin's client: one whose
 * plugin asks for each new watch's delivery ticket, holds its push stream and
 * follows its lifecycle, so its agent is told not to follow watches itself.
 */
export function requestIsWatchesPlugin(userAgent: string | undefined): boolean {
  return knownEventsClient(userAgent)?.watchesPlugin ?? false;
}

/**
 * The Events dialect a request's client speaks: what it declares, or failing
 * that, what a known client's User-Agent implies. Null when neither applies.
 */
export function requestEventsDialect(
  capabilities: unknown,
  userAgent: string | undefined,
): EventsDialect | null {
  const declared = declaredEventsDialect(capabilities);
  if (declared) return declared;
  return knownEventsClient(userAgent)?.dialect ?? null;
}

/** The per-request capabilities a JSON-RPC message carries in its envelope. */
export function envelopeCapabilities(message: unknown): unknown {
  if (typeof message !== "object" || message === null) return undefined;
  const params = (message as { params?: unknown }).params;
  if (typeof params !== "object" || params === null) return undefined;
  const meta = (params as { _meta?: unknown })._meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  return (meta as Record<string, unknown>)["io.modelcontextprotocol/clientCapabilities"];
}

/** What a subscriber may narrow the event to. */
export const watchFiredArgumentsSchema = z
  .object({ watchId: z.string().min(1).max(128).optional() })
  .strict();
export type WatchFiredArguments = z.infer<typeof watchFiredArgumentsSchema>;

/**
 * The one event type this gateway offers: a watch the connection owns fired.
 *
 * The payload is identifiers and the connection's own words — never what the
 * watch matched. Details come from asking Answer about the firing, which is
 * reviewed and recorded like any other answer.
 */
export function watchFiredEventType() {
  return {
    name: WATCH_FIRED_EVENT,
    description:
      "One of your watches fired. The payload names the watch and the firing; to learn what happened, and the watch's approved instructions, call ask_omnesis with the firingId.",
    delivery: ["webhook", "push", "poll"],
    inputSchema: {
      type: "object",
      properties: {
        watchId: {
          type: "string",
          description: "Only this watch's firings. Omit to receive every watch you own.",
        },
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        watchId: { type: "string" },
        firingId: { type: "string" },
        firedAt: { type: "string", format: "date-time" },
        condition: { type: "string", description: "The condition as you wrote it." },
        label: { type: ["string", "null"] },
        matchCount: { type: "integer", minimum: 0 },
        prefer: {
          type: "string",
          enum: ["same_conversation", "fresh_run"],
          description:
            "How the watch's agent asked for a firing to be handled: continue the conversation that made the watch, or start a new run. Absent when it said neither.",
        },
        test: {
          type: "boolean",
          description:
            "true for a delivery test: nothing happened, and asking Omnesis about its firingId says so.",
        },
      },
      required: ["watchId", "firingId", "firedAt", "condition", "matchCount"],
    },
  };
}

/**
 * Event-log positions as opaque cursors. A cursor carries the position and
 * when it was issued, so one older than the log's retention reads as a gap.
 */
export function encodeCursor(position: { sequence: number; issuedAt: number }): string {
  return `c1_${position.sequence.toString(36)}_${Math.floor(position.issuedAt).toString(36)}`;
}

/** The position a cursor names; null for one this gateway never issued. */
export function decodeCursor(cursor: string): { sequence: number; issuedAt: number } | null {
  const match = /^c1_([0-9a-z]{1,12})_([0-9a-z]{1,12})$/u.exec(cursor);
  if (!match) return null;
  const sequence = Number.parseInt(match[1]!, 36);
  const issuedAt = Number.parseInt(match[2]!, 36);
  return Number.isSafeInteger(sequence) && sequence >= 0 && Number.isSafeInteger(issuedAt)
    ? { sequence, issuedAt }
    : null;
}

/** Arguments in the form subscriptions are keyed and compared by. */
export function canonicalArguments(args: WatchFiredArguments): string {
  return canonicalJson(args.watchId === undefined ? {} : { watchId: args.watchId });
}

/**
 * The deterministic subscription id over the spec's key: (principal, url,
 * name, arguments). The principal here is the connection's access grant,
 * because that is what a subscription's events belong to. A routing handle,
 * not a capability.
 */
export function eventSubscriptionId(input: {
  ownerKey: string;
  url: string;
  name: string;
  canonicalArguments: string;
}): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([input.ownerKey, input.url, input.name, input.canonicalArguments]),
      "utf8",
    )
    .digest("hex");
  return `sub_${digest.slice(0, 32)}`;
}
