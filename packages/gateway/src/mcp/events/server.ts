// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  callbackEndpointErrorCode,
  canonicalArguments,
  decodeCursor,
  encodeCursor,
  EVENTS_ERROR,
  eventSubscriptionId,
  watchFiredArgumentsSchema,
  watchFiredEventType,
  WATCH_FIRED_EVENT,
  type EventsDialect,
  type WatchFiredArguments,
} from "./protocol.js";
import {
  MAX_WEBHOOKS_PER_CONNECTION,
  recentlyVerified,
  type McpEventRow,
  type WebhookSubscribeInput,
  type WebhookSubscribeResult,
} from "./store.js";
import {
  challengeMatches,
  newChallenge,
  newWebhookMessageId,
  parseWebhookSecret,
  signWebhook,
} from "./webhook-signing.js";
import type { McpToolInvocationSubject } from "../../access/types.js";
import type { HostWatchAgent } from "../../subscriptions/host-watch-agent.js";
import type { Db } from "../../data/types.js";
import type { WebhookTransport } from "./webhook-transport.js";

/**
 * The `events/*` methods on the MCP endpoint that list the event and manage
 * webhooks, for one authenticated connection with watches on, answered in
 * the dialect its client speaks. The endpoint is stateless: a server is built per request, and
 * these handlers keep nothing between requests that the database does not.
 * Firings are pushed to a webhook registered here, or down an `events/stream`
 * the client holds open (see `stream.ts`), or wait for the client's
 * `events/poll` (see `poll.ts`).
 */

/** The writer operations the handlers need. */
export interface McpEventsWriter {
  subscribeWebhook(input: WebhookSubscribeInput): Promise<WebhookSubscribeResult>;
  unsubscribeWebhook(input: { id: string; grantId: string; now: number }): Promise<boolean>;
}

export interface McpEventsConnection {
  grantId: string;
  principalId: string;
  credentialId: string;
  /**
   * The agent host's agent calling, on a connection bound to an agent host.
   * Its webhooks are its own: each receives only its firings, and no other
   * agent can refresh or remove it.
   */
  agent?: HostWatchAgent;
}

/**
 * Whose webhooks a subscription id is scoped to: the connection, and on an
 * agent host the agent, so two agents naming the same URL hold two webhooks.
 */
function webhookOwnerKey(connection: McpEventsConnection): string {
  const { grantId, agent } = connection;
  return agent ? JSON.stringify([grantId, agent.issuer, agent.person, agent.agent]) : grantId;
}

export interface McpEventsHandlerDeps {
  connection: McpEventsConnection;
  /** The dialect the request's client declared. */
  dialect: EventsDialect;
  /** A reader handle; never written through. */
  db: Db;
  writer: McpEventsWriter;
  transport: WebhookTransport;
  /**
   * Admission for a verification challenge, the one thing a subscribe sends
   * to a URL the caller chose. Keyed by the caller and the destination host.
   */
  admitVerification(credentialId: string, host: string): boolean;
  /**
   * Runs a subscribe or unsubscribe inside the connection's invocation audit,
   * so registering an outbound destination is on the access ledger.
   */
  audited?<T>(
    method: string,
    run: () => Promise<T>,
    subjectOf?: (result: T | undefined) => McpToolInvocationSubject | undefined,
  ): Promise<T>;
  now?(): number;
}

const nameField = z.string().min(1).max(200);
const cursorField = z.string().max(64).nullable().optional();
const maxAgeField = z.number().int().nonnegative().optional();

const subscribeParams = z
  .object({
    name: nameField,
    arguments: z.unknown().optional(),
    delivery: z
      .object({
        mode: z.string(),
        url: z.string().max(2048),
        secret: z.string().max(200).optional(),
      })
      .passthrough(),
    cursor: cursorField,
    maxAgeMs: maxAgeField,
    ttlMs: z.number().int().positive().nullable().optional(),
  })
  .passthrough();
const unsubscribeParams = z
  .object({
    name: nameField,
    arguments: z.unknown().optional(),
    delivery: z.object({ url: z.string().max(2048) }).passthrough(),
  })
  .passthrough();
const listParams = z.object({ cursor: z.string().optional() }).passthrough().optional();
const anyResult = z.object({}).passthrough();

/**
 * Admission for verification challenges: a few a minute per caller, and per
 * destination host across callers. A challenge is a POST to a URL the caller
 * chose, so it is limited at both ends as well as by the transport's address
 * checks. A refresh of an already-verified URL sends nothing and is not
 * counted.
 */
export function createVerificationAdmission(
  options: { perCaller?: number; perHost?: number; windowMs?: number; now?: () => number } = {},
): (credentialId: string, host: string) => boolean {
  const perCaller = options.perCaller ?? 10;
  const perHost = options.perHost ?? 30;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;
  const windows = new Map<string, { startedAt: number; count: number }>();
  const take = (key: string, limit: number, at: number): boolean => {
    const window = windows.get(key) ?? { startedAt: at, count: 0 };
    window.count += 1;
    windows.set(key, window);
    return window.count <= limit;
  };
  return (credentialId, host) => {
    const at = now();
    for (const [key, window] of windows) {
      if (at - window.startedAt >= windowMs) windows.delete(key);
    }
    const callerAllowed = take(`caller:${credentialId}`, perCaller, at);
    const hostAllowed = take(`host:${host.toLowerCase()}`, perHost, at);
    return callerAllowed && hostAllowed;
  };
}

/** Advertise Events in both spellings: the published extension and ChatGPT's. */
export function eventsCapabilities(): Record<string, unknown> {
  return {
    extensions: { "io.modelcontextprotocol/events": {} },
    events: {},
  };
}

export function registerMcpEventsHandlers(server: McpServer, deps: McpEventsHandlerDeps): void {
  const now = deps.now ?? Date.now;
  const audited = <T>(
    method: string,
    run: () => Promise<T>,
    subjectOf?: (result: T | undefined) => McpToolInvocationSubject | undefined,
  ): Promise<T> => (deps.audited ? deps.audited(method, run, subjectOf) : run());
  /** Which webhook a call names, and which of the connection's watches it covers. */
  const webhookSubject = (
    name: string,
    rawArguments: unknown,
    url: string,
  ): McpToolInvocationSubject | undefined => {
    try {
      const args = eventArguments(name, rawArguments);
      return {
        webhookId: eventSubscriptionId({
          ownerKey: webhookOwnerKey(deps.connection),
          url,
          name: WATCH_FIRED_EVENT,
          canonicalArguments: canonicalArguments(args),
        }),
        ...(args.watchId ? { watchId: args.watchId } : { allWatches: true }),
      };
    } catch {
      return undefined;
    }
  };
  const handle = <S extends z.ZodType>(
    method: string,
    params: S,
    run: (input: z.infer<S>) => Record<string, unknown> | Promise<Record<string, unknown>>,
  ): void => {
    server.server.setRequestHandler(
      method,
      { params, result: anyResult } as never,
      // The SDK hands a custom method's handler its params, already validated
      // against the schema above; the strict parse here is what decides.
      (async (raw: unknown, context: RequestContext) => {
        const parsed = params.safeParse(raw ?? {});
        if (!parsed.success) {
          throw new ProtocolError(EVENTS_ERROR.invalidParams, "Invalid params.");
        }
        const envelope = context.mcpReq?.envelope;
        checkNameHeader(method, parsed.data, envelope, context);
        return run(parsed.data);
      }) as never,
    );
  };

  handle("events/list", listParams, () => ({
    events: [watchFiredEventType()],
  }));

  const dialect = deps.dialect;
  handle("events/subscribe", subscribeParams, (input) =>
    audited(
      "events/subscribe",
      () => subscribe(input),
      () => webhookSubject(input.name, input.arguments, input.delivery.url),
    ),
  );
  const subscribe = async (
    input: z.infer<typeof subscribeParams>,
  ): Promise<Record<string, unknown>> => {
    const args = eventArguments(input.name, input.arguments);
    if (input.delivery.mode !== "webhook") {
      throw new ProtocolError(EVENTS_ERROR.unsupported, "Unsupported delivery mode.", {
        feature: "deliveryMode",
        value: input.delivery.mode,
      });
    }
    const url = input.delivery.url;
    if (!deps.transport.acceptsUrl(url)) {
      throw new ProtocolError(
        EVENTS_ERROR.invalidParams,
        "The callback URL must be an https URL with no credentials or fragment.",
      );
    }
    const secret = input.delivery.secret ?? "";
    if (!parseWebhookSecret(secret)) {
      throw new ProtocolError(
        EVENTS_ERROR.invalidParams,
        "delivery.secret must be whsec_ followed by base64 of 24 to 64 bytes.",
      );
    }
    let cursor: { sequence: number; issuedAt: number } | null = null;
    if (input.cursor !== null && input.cursor !== undefined) {
      cursor = decodeCursor(input.cursor);
      if (!cursor) throw new ProtocolError(EVENTS_ERROR.invalidParams, "Unknown cursor.");
    }
    const argumentsJson = canonicalArguments(args);
    const id = eventSubscriptionId({
      ownerKey: webhookOwnerKey(deps.connection),
      url,
      name: WATCH_FIRED_EVENT,
      canonicalArguments: argumentsJson,
    });
    let verifiedAt = 0;
    if (!recentlyVerified(deps.db, deps.connection.grantId, url, now())) {
      if (!deps.admitVerification(deps.connection.credentialId, new URL(url).hostname)) {
        throw new ProtocolError(
          EVENTS_ERROR.resourceExhausted,
          "Too many new webhook endpoints at once. Try again in a minute.",
          { limit: "verification_rate" },
        );
      }
      await verifyEndpoint(deps.transport, { url, secret, subscriptionId: id, dialect });
      verifiedAt = now();
    }
    const at = now();
    const result = await deps.writer.subscribeWebhook({
      id,
      grantId: deps.connection.grantId,
      principalId: deps.connection.principalId,
      credentialId: deps.connection.credentialId,
      agent: deps.connection.agent ?? null,
      name: WATCH_FIRED_EVENT,
      argumentsJson,
      watchId: args.watchId ?? null,
      url,
      secret,
      dialect,
      cursor,
      ...(input.maxAgeMs === undefined ? {} : { maxAgeMs: input.maxAgeMs }),
      ttlMs: input.ttlMs,
      verifiedAt,
      now: at,
    });
    if (result.outcome === "forbidden") {
      throw new ProtocolError(EVENTS_ERROR.forbidden, "This connection's access was revoked.");
    }
    if (result.outcome === "limit") {
      throw new ProtocolError(EVENTS_ERROR.resourceExhausted, "Too many webhook subscriptions.", {
        limit: "subscriptions",
        max: MAX_WEBHOOKS_PER_CONNECTION,
      });
    }
    return {
      id: result.id,
      refreshBefore: result.refreshBefore === null ? null : iso(result.refreshBefore),
      cursor: encodeCursor({ sequence: result.watermark, issuedAt: at }),
      truncated: result.truncated,
      ...(result.deliveryStatus
        ? {
            deliveryStatus: {
              active: result.deliveryStatus.active,
              lastDeliveryAt:
                result.deliveryStatus.lastDeliveryAt === null
                  ? null
                  : iso(result.deliveryStatus.lastDeliveryAt),
              lastError: result.deliveryStatus.lastError,
              ...(result.deliveryStatus.failedSince === undefined
                ? {}
                : { failedSince: iso(result.deliveryStatus.failedSince) }),
            },
          }
        : {}),
    };
  };

  handle("events/unsubscribe", unsubscribeParams, (input) =>
    audited(
      "events/unsubscribe",
      async () => {
        const args = eventArguments(input.name, input.arguments);
        const id = eventSubscriptionId({
          ownerKey: webhookOwnerKey(deps.connection),
          url: input.delivery.url,
          name: WATCH_FIRED_EVENT,
          canonicalArguments: canonicalArguments(args),
        });
        const removed = await deps.writer.unsubscribeWebhook({
          id,
          grantId: deps.connection.grantId,
          now: now(),
        });
        if (!removed) {
          throw new ProtocolError(EVENTS_ERROR.notFound, "No such subscription.", {
            kind: "subscription",
          });
        }
        return {};
      },
      () => webhookSubject(input.name, input.arguments, input.delivery.url),
    ),
  );
}

interface RequestContext {
  mcpReq?: { envelope?: unknown };
  http?: { req?: { headers?: { get(name: string): string | null } } };
}

/** Methods whose Streamable HTTP request must name the event in `Mcp-Name`. */
const NAMED_METHODS = new Set(["events/subscribe", "events/unsubscribe"]);

/**
 * A 2026-07-28 request must mirror `params.name` in its `Mcp-Name` header so
 * intermediaries can route on it. Older clients, ChatGPT among them, send no
 * per-request envelope and are not held to it.
 */
function checkNameHeader(
  method: string,
  params: unknown,
  envelope: unknown,
  context: RequestContext,
): void {
  if (!NAMED_METHODS.has(method) || envelope === undefined || envelope === null) return;
  const headers = context.http?.req?.headers;
  if (!headers) return;
  const name = (params as { name?: unknown }).name;
  if (headers.get("mcp-name") !== name) {
    throw new ProtocolError(-32020, "The Mcp-Name header must match params.name.");
  }
}

function eventArguments(name: string, raw: unknown): WatchFiredArguments {
  if (name !== WATCH_FIRED_EVENT) {
    throw new ProtocolError(EVENTS_ERROR.notFound, "Unknown event.", { kind: "event" });
  }
  const parsed = watchFiredArgumentsSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new ProtocolError(EVENTS_ERROR.invalidParams, "Invalid event arguments.");
  }
  return parsed.data;
}

/** An event as every delivery mode carries it. */
export function occurrence(event: McpEventRow): Record<string, unknown> {
  return {
    eventId: event.eventId,
    name: event.name,
    timestamp: iso(event.occurredAt),
    data: event.data,
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Prove the endpoint wants these deliveries before any are sent: POST a
 * signed, single-use challenge and require it answered. Without this, a
 * client could point the gateway's deliveries at somebody else's URL.
 */
async function verifyEndpoint(
  transport: WebhookTransport,
  input: { url: string; secret: string; subscriptionId: string; dialect: EventsDialect },
): Promise<void> {
  const challenge = newChallenge();
  const body = JSON.stringify({ type: "verification", challenge });
  const webhookId = newWebhookMessageId("verification");
  const timestamp = Math.floor(Date.now() / 1000);
  const result = await transport.post(
    input.url,
    {
      "webhook-id": webhookId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signWebhook({
        secrets: [input.secret],
        webhookId,
        timestampSeconds: timestamp,
        body,
      }),
      "X-MCP-Subscription-Id": input.subscriptionId,
    },
    body,
  );
  const fail = (reason: string): never => {
    throw new ProtocolError(
      callbackEndpointErrorCode(input.dialect),
      "The callback endpoint failed verification.",
      { reason },
    );
  };
  if (!result.ok) return fail(result.failure);
  if (!answersChallenge(challenge, body, result.body)) fail("challenge_failed");
}

/**
 * Whether a verification response answers the challenge the way a receiver
 * that checked the signature does: a JSON object carrying the challenge and
 * nothing of the envelope it was sent in. A server that reflects any request
 * back returns the envelope itself, `type` included, so it would otherwise
 * pass without ever holding the secret.
 */
export function answersChallenge(challenge: string, sent: string, received: Buffer): boolean {
  const text = received.toString("utf8");
  if (text.trim() === sent) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  if ("type" in parsed) return false;
  return challengeMatches(challenge, (parsed as { challenge?: unknown }).challenge);
}
