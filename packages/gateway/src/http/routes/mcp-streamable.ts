// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createMcpHandler,
  McpServer,
  ProtocolError,
  type AuthInfo,
  type McpHttpHandler,
} from "@modelcontextprotocol/server";
import { createLogger, readPackageVersion } from "@omnesis/core";
import { tryDeviceId, type DeviceId } from "@omnesis/types";
import { bodyLimit } from "hono/body-limit";
import { resolveRequestOAuthUrls } from "../oauth-request.js";

import { watchRefusalAnswerProjection } from "../watch-refusal-answer.js";
import { registerNotesMcpTool, NOTES_MCP_INSTRUCTIONS } from "../../mcp/notes-server.js";
import { notesRateLimiter } from "../../rate-limit.js";
import {
  boundDirectAuditValue,
  isDirectMcpToolName,
  stripDirectGroupingParams,
} from "../../agent/direct-mcp.js";
import {
  protectedResourceMetadataUrl,
  resolveMcpRequestResource,
} from "../../access/oauth-urls.js";
import {
  createCorpusAuthorization,
  externalAnswerOwnerId,
  parseCorpusAuthorization,
  serializeCorpusAuthorization,
  type CorpusAuthorization,
  type HostAnswerCaller,
} from "../../access/corpus-authorization.js";
import {
  AnswerMcpGatewayError,
  ANSWER_MCP_COMBINED_INSTRUCTIONS,
  ANSWER_MCP_INSTRUCTIONS,
  ANSWER_MCP_SUPPORTED_VERSIONS,
  FIRING_ERROR_MESSAGES,
  registerAnswerMcpTools,
  type FiringErrorCode,
} from "../../mcp/answer-server.js";
import {
  DIRECT_MCP_SUPPORTED_VERSIONS,
  registerDirectMcpTools,
  renderDirectMcpInstructions,
  type DirectMcpServerManifest,
} from "../../mcp/direct-server.js";
import { getMcpAnswerBoundary, submitAnswerBoundaryWithProfile } from "../answer-boundary.js";
import { BadRequestError, ForbiddenError, HttpError } from "../errors.js";
import { eventsCapabilities, registerMcpEventsHandlers } from "../../mcp/events/server.js";
import {
  registerChatApprovalTools,
  type ChatApprovalsBinding,
} from "../../mcp/chat-approval-tools.js";
import {
  envelopeCapabilities,
  EVENTS_ERROR,
  TEST_FIRING_PREFIX,
  requestEventsDialect,
  requestIsWatchesPlugin,
  type EventsDialect,
} from "../../mcp/events/protocol.js";
import {
  checkKeeperFirings,
  KeeperFiringsUnavailable,
  registerEventPollHandler,
  type EventPollWriter,
} from "../../mcp/events/poll.js";
import {
  registerEventStreamHandler,
  type EventStreamAccess,
  type EventStreamScope,
  type EventStreamTiming,
  type EventStreamWriter,
} from "../../mcp/events/stream.js";
import {
  eventTicketById,
  eventTicketUnrevoked,
  findEventTicket,
  TICKET_PREFIX,
} from "../../mcp/events/stream-store.js";
import { connectionGrantLive } from "../../subscriptions/connection-owner.js";
import { watchKeeperLive } from "../../subscriptions/host-watch-agent.js";
import {
  McpWatchToolError,
  registerWatchMcpTools,
  WATCHES_HOST_MCP_INSTRUCTIONS,
  WATCHES_MCP_INSTRUCTIONS,
  WATCHES_PLUGIN_MCP_INSTRUCTIONS,
  WATCHES_POLL_MCP_INSTRUCTIONS,
} from "../../mcp/watch-tools.js";
import {
  ConnectionWatchError,
  watchErrorSummary,
  connectionFiringAnswerRequestId,
  type ConnectionWatchService,
} from "../../subscriptions/connection-watches.js";
import { scope } from "../scope.js";
import {
  DirectMcpBusyError,
  DirectMcpRateLimitError,
  type DirectMcpExecutionBoundary,
} from "../../mcp/direct-execution-boundary.js";
import {
  decodeAgentAppApprovals,
  encodeAgentAppApprovals,
} from "../../access/agent-app-approvals.js";
import { HOST_IDENTITY_HEADER } from "../../access/host-identity.js";
import { AnswerTaskFailedError, type AnswerService } from "../../privacy/answer-service.js";
import { rehydrateAnswerStoreError } from "../../privacy/store.js";
import { clientIp } from "./admin/internals.js";
import { answerProviderUnavailable, mapAnswerError } from "./agent.js";
import type { AppendDirectAuditEventInput } from "../../privacy/store.js";
import type { OmnesisNotesRuntime } from "../../sources/omnesis-notes/index.js";
import type {
  AccessCapability,
  McpAuditCapability,
  HostCallerAudit,
  McpInvocationAuditOutcome,
  McpToolInvocationAuditInput,
  McpToolInvocationSubject,
} from "../../access/types.js";
import type { HostCallAuthority, HostCallAuthorizer } from "../../access/host-call-authority.js";
import type { MiddlewareHandler } from "hono";
import type { Db } from "../../data/types.js";
import type { McpEventsWriter } from "../../mcp/events/server.js";
import type { WebhookTransport } from "../../mcp/events/webhook-transport.js";
import type { AppEnv, AuthContext, PrincipalOAuthAuthContext, RouteApp } from "./types.js";

const MCP_HTTP_BODY_LIMIT_BYTES = 64 * 1024;
const MCP_TOOL_INPUT_ELEMENTS_LIMIT = 10_000;
const DIRECT_MANIFEST_CACHE_MS = 5_000;
const GATEWAY_VERSION = readPackageVersion(import.meta.url);
const log = createLogger("gateway:mcp-http");

export interface McpHttpRuntime {
  close(): Promise<void>;
}

export interface McpStreamableRoutesDeps {
  notesRuntime?: () => OmnesisNotesRuntime;
  directBoundary?: DirectMcpExecutionBoundary;
  /** Stable object whose Answer service is replaced during live model swaps. */
  answerDeps?: { answerService?: AnswerService; disabledReason?: string };
  isAgentIntegrationDevice?: (deviceId: DeviceId) => boolean;
  /** The gateway's public address, read on every request so a saved one applies at once. */
  publicAddress?: import("../../public-address.js").PublicAddressSource;
  additionalOAuthIssuerUrls?: import("../../access/oauth-urls.js").OAuthIssuerSource;
  /** Required final authorization and attribution fence for every corpus result. */
  recordMcpToolInvocation: (input: McpToolInvocationAuditInput) => Promise<void>;
  /**
   * Best-effort Direct transcript writer. Unlike the attribution fence, a
   * transcript outage must never fail the corpus read it describes — the
   * access ledger stays authoritative — so callers swallow its errors after
   * a warning. Absent in tests that do not wire the privacy store.
   */
  recordDirectAuditEvent?: (input: AppendDirectAuditEventInput) => Promise<void>;
  /**
   * Reads an agent host's per-call identity assertion for a connection bound
   * to that host. Every gateway wires it; without it a bound connection's
   * calls release nothing, because the egress fence still refuses them.
   */
  hostCalls?: Pick<HostCallAuthorizer, "authorize">;
  /**
   * The watches a connection owns. A getter, because the service is built
   * after these routes mount; undefined on a gateway with no Watch V2 runtime.
   */
  connectionWatches?: () =>
    import("../../subscriptions/connection-watches.js").ConnectionWatchService | undefined;
  /**
   * MCP Events for connections with Watches access. Absent on a gateway that
   * does not run the event log, which then offers no watch tools either.
   */
  mcpEvents?: McpEventsRouteDeps;
  /**
   * Approvals the owner decides in the agent's client. Absent, a connection's
   * approvals are decided in Omnesis only, whatever its access level says.
   */
  chatApprovals?: () => Omit<ChatApprovalsBinding, "grantId" | "asks"> | undefined;
}

/** The approval-scoped identity of a call: its grant, and the host agent it speaks for. */
function chatApprovalScope(grantId: string, caller: HostAnswerCaller | undefined): string {
  return caller
    ? `${grantId}\u0000${caller.issuer}\u0000${caller.person}\u0000${caller.agent}`
    : grantId;
}

export interface McpEventsRouteDeps {
  /** A reader handle for push streams and polls; never written through. */
  db: Db;
  writer: McpEventsWriter & EventStreamWriter & EventPollWriter;
  transport: WebhookTransport;
  /** How often a push stream or a waiting poll looks at the log; the defaults unless a test names less. */
  streamTiming?: EventStreamTiming;
  /** Whether connection watches are switched on (the Watches Lab feature). */
  isEnabled(): boolean;
  /** Admission for webhook verification challenges, by caller and destination host. */
  admitVerification(credentialId: string, host: string): boolean;
}

export function mountMcpStreamableRoutes(
  app: RouteApp,
  deps: McpStreamableRoutesDeps,
): McpHttpRuntime {
  // Every push stream ends when the routes close, so a stopping gateway
  // does not wait on clients that hold one open.
  const shutdown = new AbortController();
  const handler = createUnifiedHandler(deps, shutdown.signal);
  const ticketHandler = deps.mcpEvents
    ? createTicketStreamHandler(deps, deps.mcpEvents, shutdown.signal)
    : null;
  const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
    try {
      await next();
    } finally {
      c.header("Cache-Control", "private, no-store");
      c.header("Pragma", "no-cache");
      c.header("Vary", "Authorization, Origin");
    }
  };
  const rejectBrowserOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (c.req.header("Origin") !== undefined) {
      return c.json({ error: "Browser-origin MCP requests are not accepted." }, 403);
    }
    return next();
  };
  const requireOAuthPrincipal: MiddlewareHandler<AppEnv> = async (c, next) => {
    const auth = c.get("auth") as AuthContext | undefined;
    // A delivery ticket is checked by the handler that serves it.
    if (ticketBearer(c.req.header("Authorization")) !== null && c.req.method === "POST") {
      return next();
    }
    if (auth?.authMethod !== "principal-oauth") {
      return oauthChallenge(
        c,
        deps.publicAddress?.baseUrl(),
        deps.publicAddress?.mcpResourceUrls(),
        c.req.header("Authorization") !== undefined,
        deps.additionalOAuthIssuerUrls,
      );
    }
    return next();
  };
  const requireJson: MiddlewareHandler<AppEnv> = async (c, next) => {
    const mediaType = c.req.header("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (mediaType !== "application/json") {
      return c.json({ error: "MCP requests require application/json." }, 415);
    }
    return next();
  };
  const rejectSessionState: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (
      c.req.header("Mcp-Session-Id") !== undefined ||
      c.req.header("Last-Event-ID") !== undefined
    ) {
      return c.json({ error: "This stateless MCP endpoint accepts no session handles." }, 400);
    }
    return next();
  };
  const limitBody = bodyLimit({
    maxSize: MCP_HTTP_BODY_LIMIT_BYTES,
    onError: (c) => c.json({ error: "MCP request body is too large." }, 413),
  });

  for (const nearMiss of ["/mcp/", "/MCP", "/MCP/"]) {
    app.all(nearMiss, noStore, scope.public(), (c) =>
      c.redirect(new URL("/mcp", c.req.url).toString(), 308),
    );
  }
  for (const retired of ["/mcp/answer", "/mcp/direct"]) {
    app.all(retired, noStore, scope.public(), (c) =>
      c.json(
        {
          error:
            "This MCP endpoint was retired. Configure the single /mcp resource and authorize it with OAuth.",
          replacement: new URL("/mcp", c.req.url).toString(),
        },
        410,
      ),
    );
  }

  app.post(
    "/mcp",
    noStore,
    rejectBrowserOrigin,
    scope.public(),
    requireOAuthPrincipal,
    requireJson,
    rejectSessionState,
    limitBody,
    async (c) => {
      const ticketToken = ticketBearer(c.req.header("Authorization"));
      if (ticketToken !== null) {
        const events = deps.mcpEvents;
        if (!events || !ticketHandler) {
          return c.json({ error: "This gateway offers no push streams." }, 404);
        }
        const ticket = findEventTicket(events.db, ticketToken);
        if (!ticket || ticket.revoked) {
          return c.json(
            { error: "This delivery ticket is not valid.", code: "invalid_ticket" },
            401,
          );
        }
        if (!events.isEnabled()) {
          return c.json({ error: "Watches are off on this gateway.", code: "watches_off" }, 403);
        }
        const response = await ticketHandler.fetch(c.req.raw, {
          authInfo: {
            token: ticket.id,
            clientId: ticket.principalId,
            scopes: ["omnesis:events-ticket"],
            extra: { ticketId: ticket.id },
          },
        });
        return privateResponse(response);
      }
      const auth = c.get("auth") as PrincipalOAuthAuthContext;
      const host: HostCallAuthority = deps.hostCalls
        ? await deps.hostCalls.authorize({
            connectionId: auth.principalId,
            connectionCapabilities: auth.capabilities,
            assertion: c.req.header(HOST_IDENTITY_HEADER),
          })
        : { kind: "unbound" };
      if (host.kind === "refused") {
        log.warn(`Agent host call refused on connection ${auth.principalId}: ${host.reason}`);
        return c.json(
          {
            error: "The agent host's identity for this call was refused.",
            code: "host_identity_refused",
            reason: host.reason,
          },
          403,
        );
      }
      const eventsDialect = await declaredEventsDialectOf(c.req.raw);
      const watchesPlugin = requestIsWatchesPlugin(c.req.header("User-Agent"));
      // Where a delivery ticket is used: the MCP resource this request reached.
      // OAuth's resolver validates configured/local authority and maps
      // reverse-proxy paths; a bare Host header cannot choose an issuer.
      let ticketResource: string | undefined;
      const urls = resolveRequestOAuthUrls(
        c,
        deps.publicAddress?.baseUrl(),
        deps.publicAddress?.mcpResourceUrls(),
        deps.additionalOAuthIssuerUrls,
      );
      const approved = urls && resolveMcpRequestResource(c.req.url, urls.supportedResources);
      if (approved) {
        const resource = new URL(approved);
        resource.search = new URL(c.req.url).search;
        ticketResource = resource.href;
      }
      const response = await handler.fetch(c.req.raw, {
        authInfo: authInfo(
          auth,
          clientIp(c),
          c.get("requestId"),
          host,
          eventsDialect,
          watchesPlugin,
          ticketResource,
        ),
      });
      return privateResponse(response);
    },
  );
  for (const method of ["get", "delete"] as const) {
    app[method]("/mcp", noStore, rejectBrowserOrigin, scope.public(), requireOAuthPrincipal, (c) =>
      c.json({ error: "This stateless MCP endpoint accepts POST only." }, 405, {
        Allow: "POST",
      }),
    );
  }
  return {
    close: async () => {
      shutdown.abort();
      await Promise.all([handler.close(), ticketHandler?.close()]);
    },
  };
}

/** The ticket a request's bearer carries, or null when it carries an OAuth token or none. */
function ticketBearer(header: string | undefined): string | null {
  return header?.startsWith(`Bearer ${TICKET_PREFIX}`) ? header.slice(7) : null;
}

/**
 * Whether a push stream may still receive: Watches on, the connection and
 * its keeper live with Watches in their access, and for a ticket's stream,
 * the ticket unrevoked and its watch still standing. A watch that no longer
 * stands is `ended`; everything else that fails is `held`. A reader-side
 * check, asked at open and periodically.
 */
function streamAccess(
  deps: McpStreamableRoutesDeps,
  events: McpEventsRouteDeps,
  scope: EventStreamScope,
): EventStreamAccess {
  const now = Date.now();
  if (!events.isEnabled()) return "held";
  if (!connectionGrantLive(events.db, scope.grantId, now)) return "held";
  if (!watchKeeperLive(events.db, scope.grantId, scope.agent, now)) return "held";
  if (scope.ticket === null) return "receive";
  if (!eventTicketUnrevoked(events.db, scope.ticket.id)) return "held";
  const watches = deps.connectionWatches?.();
  if (!watches) return "held";
  return (watches.keepsLifecycleWatch?.(scope, scope.ticket.watchId) ??
    watches.keepsStandingWatch(scope, scope.ticket.watchId))
    ? "receive"
    : "ended";
}

/**
 * The MCP server a delivery ticket reaches: `events/stream` and `events/poll`
 * for the ticket's watch and nothing else — no tools, no other method, no
 * other watch.
 */
function createTicketStreamHandler(
  deps: McpStreamableRoutesDeps,
  events: McpEventsRouteDeps,
  shutdown: AbortSignal,
): McpHttpHandler {
  return createMcpHandler(
    async ({ authInfo: auth }) => {
      const ticketId = auth ? optionalStringExtra(auth, "ticketId") : null;
      const ticket = ticketId ? eventTicketById(events.db, ticketId) : null;
      if (!ticket) throw new ForbiddenError("A delivery ticket is required.");
      const server = new McpServer(
        { name: "omnesis", version: GATEWAY_VERSION },
        {
          capabilities: eventsCapabilities(),
          supportedProtocolVersions: [...ANSWER_MCP_SUPPORTED_VERSIONS],
        },
      );
      const scope: EventStreamScope = {
        grantId: ticket.grantId,
        agent: ticket.agent,
        ticket: { id: ticket.id, watchId: ticket.watchId },
      };
      const readDeps = {
        db: events.db,
        writer: events.writer,
        scope,
        access: () => streamAccess(deps, events, scope),
        keepsWatch: (watchId: string) =>
          deps
            .connectionWatches?.()
            ?.keepsStandingWatch({ grantId: ticket.grantId, agent: ticket.agent }, watchId) ??
          false,
        shutdown,
        ...(events.streamTiming ? { timing: events.streamTiming } : {}),
      };
      registerEventStreamHandler(server, readDeps);
      registerEventPollHandler(server, readDeps);
      return server;
    },
    {
      legacy: "stateless",
      responseMode: "sse",
      maxRequestBodySize: MCP_HTTP_BODY_LIMIT_BYTES,
      maxSubscriptions: 0,
      onerror: (error) => log.warn(`MCP push stream protocol error (${error.name})`),
    },
  );
}

function createUnifiedHandler(
  deps: McpStreamableRoutesDeps,
  shutdown: AbortSignal,
): McpHttpHandler {
  const captureLimiter = notesRateLimiter();
  const directManifests = new Map<
    string,
    { loadedAt: number; revision: string; value: Promise<DirectMcpServerManifest> }
  >();
  const loadDirectManifest = (
    authorization: CorpusAuthorization,
  ): Promise<DirectMcpServerManifest> | null => {
    const boundary = deps.directBoundary;
    if (!boundary) return null;
    const revision = boundary.catalogRevision();
    const now = Date.now();
    for (const [digest, entry] of directManifests) {
      if (now - entry.loadedAt >= DIRECT_MANIFEST_CACHE_MS) directManifests.delete(digest);
    }
    const cached = directManifests.get(authorization.digest);
    if (
      cached &&
      cached.revision === revision &&
      now - cached.loadedAt < DIRECT_MANIFEST_CACHE_MS
    ) {
      return cached.value;
    }
    const value: Promise<DirectMcpServerManifest> = Promise.all([
      Promise.resolve(boundary.manifest(authorization)),
      boundary.instructions(authorization),
    ])
      .then(([tools, instructions]) => {
        // Instructions can await catalogue I/O; a Lab toggle during that wait
        // must not publish the earlier inventory or instructions.
        if (boundary.catalogRevision() !== revision) return loadDirectManifest(authorization)!;
        return { tools: [...tools], instructions };
      })
      .catch((error: unknown) => {
        if (directManifests.get(authorization.digest)?.value === value)
          directManifests.delete(authorization.digest);
        throw error;
      });
    directManifests.set(authorization.digest, { loadedAt: now, revision, value });
    return value;
  };

  return createMcpHandler(
    async ({ authInfo: auth }) => {
      if (!auth) throw new ForbiddenError("A bearer credential is required.");
      const hasAnswer = boolExtra(auth, "answer");
      const hasDirect = boolExtra(auth, "direct");
      const hasNotes = boolExtra(auth, "notes");
      const hasWatches = boolExtra(auth, "watches");
      if (!hasAnswer && !hasDirect && !hasNotes && !hasWatches) {
        throw new ForbiddenError("The Access Grant has no MCP capability.");
      }
      const answerAuthorization = hasAnswer
        ? authorizationExtra(auth, "answerAuthorization", "answer")
        : null;
      const directAuthorization = hasDirect
        ? authorizationExtra(auth, "directAuthorization", "direct")
        : null;

      const answerService = hasAnswer ? deps.answerDeps?.answerService : undefined;
      let manifest: DirectMcpServerManifest | null = null;
      let directUnavailable = false;
      if (hasDirect) {
        const manifestPromise = loadDirectManifest(directAuthorization!);
        if (!deps.directBoundary || !manifestPromise) {
          directUnavailable = true;
        } else {
          try {
            manifest = await manifestPromise;
          } catch (error) {
            directUnavailable = true;
            log.warn(
              `Direct MCP catalogue unavailable: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
      const answerAvailable = hasAnswer && answerService !== undefined;
      const directAvailable = hasDirect && !directUnavailable && manifest !== null;
      const notesAvailable = hasNotes && deps.notesRuntime !== undefined;
      // Watches need Answer: a firing tells the agent only that something
      // happened, and asking Answer about it is how it learns what.
      const watchService = hasWatches ? deps.connectionWatches?.() : undefined;
      // Watches are offered to every connection whose access includes them,
      // whatever its client supports. A client that declares MCP Events in
      // this request, or a known client that supports them without declaring
      // it (see requestEventsDialect), is told to subscribe; any other client
      // is told to check for firings (check_watch_firings, events/poll), and
      // its firings wait for its next check. The capability is advertised to
      // every such connection, so a client that waits to see it before
      // declaring its own support can.
      const eventsDialect = optionalStringExtra(auth, "eventsDialect") as EventsDialect | null;
      const watchesPlugin = optionalStringExtra(auth, "watchesPlugin") === "true";
      // A connection bound to an agent host, whether or not this call carried
      // the host's identity: only its agents may name a thread for a watch.
      const watchesHostBound =
        hostAnswerCallerExtra(auth) !== undefined ||
        optionalStringExtra(auth, "hostIdentity") === "missing";
      const watchesAvailable =
        hasWatches &&
        answerAvailable &&
        watchService !== undefined &&
        deps.mcpEvents !== undefined &&
        deps.mcpEvents.isEnabled();
      // How the access level lets this connection's approvals be decided in
      // its client; a level that turned both ways off, or a gateway without
      // the service, offers neither.
      const agentApp = decodeAgentAppApprovals(
        optionalStringExtra(auth, "agentAppApprovals") ?? undefined,
      );
      const chatApprovalDeps = deps.chatApprovals?.();
      const chatApprovals: ChatApprovalsBinding | undefined =
        chatApprovalDeps && answerAvailable && (agentApp?.cards || agentApp?.terminal)
          ? {
              ...chatApprovalDeps,
              grantId: chatApprovalScope(stringExtra(auth, "grantId"), hostAnswerCallerExtra(auth)),
              asks: agentApp,
            }
          : undefined;
      const unavailable = [
        hasNotes && !notesAvailable ? "Notes" : null,
        hasWatches && !watchesAvailable ? "Watches" : null,
        hasAnswer && !answerAvailable ? "Answer" : null,
        hasDirect && !directAvailable ? "Direct" : null,
      ].filter((value): value is string => value !== null);
      const instructions = renderUnifiedInstructions({
        hasNotes: notesAvailable,
        hasWatches: watchesAvailable,
        watchesForPlugin: watchesPlugin,
        watchesPush: eventsDialect !== null,
        watchesHostBound,
        hasAnswer: answerAvailable,
        hasDirect: directAvailable,
        directInstructions: manifest?.instructions,
        approvalsInChat: chatApprovals?.asks.cards === true,
        unavailable,
      });
      const server = new McpServer(
        { name: "omnesis", version: GATEWAY_VERSION },
        {
          capabilities: {
            tools: { listChanged: false },
            ...(chatApprovals?.asks.cards ? { resources: { listChanged: false } } : {}),
            ...(watchesAvailable ? eventsCapabilities() : {}),
          },
          maxToolInputElements: MCP_TOOL_INPUT_ELEMENTS_LIMIT,
          instructions,
          supportedProtocolVersions: [
            ...new Set([...ANSWER_MCP_SUPPORTED_VERSIONS, ...DIRECT_MCP_SUPPORTED_VERSIONS]),
          ],
        },
      );

      const tokenIdentity = stringExtra(auth, "tokenIdentity");
      const ownerId = answerAuthorization
        ? externalAnswerOwnerId(answerAuthorization, hostAnswerCallerExtra(auth))
        : `principal:${stringExtra(auth, "principalId")}`;
      const executionDeviceId = tryDeviceId(optionalStringExtra(auth, "executionDeviceId") ?? "");
      const activeExecutionDeviceId =
        executionDeviceId && deps.isAgentIntegrationDevice?.(executionDeviceId)
          ? executionDeviceId
          : null;

      // A generic MCP client validates against the advertised output schema
      // and so receives citations unasked; a bound native integration only
      // once it declares it understands them (see ANSWER_CITATIONS_META_KEY).
      const includeCitations = (citationsDeclared: boolean | undefined) =>
        !activeExecutionDeviceId || citationsDeclared === true;
      const includePending = (pendingDeclared: boolean | undefined) => pendingDeclared === true;

      // On a connection bound to an agent host, the verified agent keeps its
      // own watches: every watch call, event subscription and question about
      // a firing reaches only what that agent keeps.
      const hostCaller = hostAnswerCallerExtra(auth);
      const watchAgent = hostCaller
        ? { issuer: hostCaller.issuer, person: hostCaller.person, agent: hostCaller.agent }
        : undefined;
      const connectionCaller = {
        grantId: stringExtra(auth, "grantId"),
        principalId: stringExtra(auth, "principalId"),
        credentialId: stringExtra(auth, "credentialId"),
        connectionName: stringExtra(auth, "principalName"),
        ...(watchAgent ? { agent: watchAgent } : {}),
      };
      // A question about a firing reaches the watch service from a connection
      // that keeps watches, or from one that only has Answer: the owner may
      // have allowed it to ask about the firings of a watch's Claude task. The
      // service decides which firings either may ask about.
      const firingService =
        watchesAvailable && watchService
          ? watchService
          : answerAvailable && deps.mcpEvents?.isEnabled()
            ? deps.connectionWatches?.()
            : undefined;
      /** The watch service, for a question about one of this connection's firings. */
      const firingWatches = (): ConnectionWatchService => {
        // Such a connection is offered no `firingId`, so it has no firing.
        if (!firingService) throw firingError(404, "FIRING_NOT_FOUND");
        return firingService;
      };
      /** A firing refusal as the agent reads it: whose it is, or that it is closed. */
      const firingRefusal = (error: unknown): never => {
        if (error instanceof ConnectionWatchError && error.code === "not_found") {
          throw firingError(404, "FIRING_NOT_FOUND");
        }
        if (error instanceof ConnectionWatchError) {
          throw firingError(503, "FIRING_UNAVAILABLE");
        }
        throw error;
      };
      /**
       * The release of an Answer about one of this connection's firings: the
       * firing's authority, the task's binding to it and the MCP invocation's
       * own authority are checked again in the transaction that records the
       * egress, so access withdrawn while the turn ran keeps the answer in.
       */
      const firingRelease =
        (
          service: ConnectionWatchService,
          firingId: string,
          egressAudit: McpToolInvocationAuditInput | undefined,
          citations: boolean,
        ) =>
        async (taskId: string) => {
          try {
            return await service.finalizeFiringAnswerEgress(connectionCaller, {
              firingId,
              taskId,
              ...(egressAudit ? { mcpInvocationAudit: egressAudit } : {}),
              ...(citations ? { includeCitations: true } : {}),
            });
          } catch (error) {
            return firingRefusal(error);
          }
        };

      /**
       * A question about one of this connection's watch firings.
       *
       * It runs in the firing's own workflow, under the firing's record's
       * owner, reading only the evidence the firing was approved to disclose,
       * and leaves through the firing's boundary. Its request id is derived
       * from the firing, the question, the conversation and the connection's
       * access, so a repeat collapses onto the turn already running.
       */
      const askAboutFiring = async (
        firingId: string,
        input: Parameters<Parameters<typeof registerAnswerMcpTools>[1]["submit"]>[0],
        options: Parameters<Parameters<typeof registerAnswerMcpTools>[1]["submit"]>[1],
        egressAudit: McpToolInvocationAuditInput | undefined,
      ) => {
        if (firingId.startsWith(TEST_FIRING_PREFIX)) {
          throw firingError(404, "FIRING_TEST");
        }
        const service = firingWatches();
        if (!answerService || !answerAuthorization) {
          throw new ForbiddenError("Asking about a watch firing requires Answer access.");
        }
        let authority: Awaited<ReturnType<ConnectionWatchService["prepareFiringAnswer"]>>;
        try {
          authority = await service.prepareFiringAnswer(connectionCaller, firingId);
        } catch (error) {
          return firingRefusal(error);
        }
        if (input.workflowId !== undefined && input.workflowId !== authority.workflowId) {
          throw new BadRequestError(
            "A question about a firing runs in that firing's own workflow; leave workflowId out.",
          );
        }
        if (
          input.conversationId !== undefined &&
          !service.conversationInWorkflow(input.conversationId, authority.workflowId)
        ) {
          throw new BadRequestError(
            "That conversation is not about this firing; leave conversationId out to start one.",
          );
        }
        if (input.nativeConversationId !== undefined) {
          throw new BadRequestError("A question about a firing cannot name a native conversation.");
        }
        const citations = includeCitations(options?.citationsDeclared);
        const { egress, profile } = await submitAnswerBoundaryWithProfile(
          answerService,
          authority.ownerId,
          {
            subscriptionFiringId: firingId,
            firingEvidence: authority.answerEvidence,
            question: input.question,
            clientRequestId: connectionFiringAnswerRequestId({
              firingId,
              question: input.question,
              conversationId: input.conversationId,
              authorizationDigest: answerAuthorization.digest,
              approvalMode: input.approval ?? "never",
            }),
            workflowId: authority.workflowId,
            ...(input.conversationId ? { conversationId: input.conversationId } : {}),
            approvalMode: input.approval ?? "never",
            corpusAuthorization: answerAuthorization,
            ...(input.profiling ? { profiling: true as const } : {}),
            onStage: options?.onStage,
          },
          "/mcp",
          options?.signal,
          {
            allowPending: includePending(options?.pendingDeclared),
            release: firingRelease(service, firingId, egressAudit, citations),
            ...(citations ? { includeCitations: true } : {}),
          },
        );
        if (egress.response.status === "pending") return { response: egress.response, profile };
        // Read once the firing's authority admitted this caller, which is
        // what decides who may read a watch's instructions.
        const watch = service.firingWatchContext(authority.watchId);
        return { response: egress.response, profile, ...(watch ? { watch } : {}) };
      };

      if (answerAvailable && answerService) {
        registerAnswerMcpTools(
          server,
          {
            async submit(input, options) {
              return auditedInvocation(
                deps,
                auth,
                "answer",
                "ask_omnesis",
                options?.signal,
                async (egressAudit) => {
                  try {
                    if (input.nativeConversationId && !activeExecutionDeviceId) {
                      throw new ForbiddenError(
                        "Native Answer routes require a bound agent integration.",
                      );
                    }
                    if (input.firingId !== undefined) {
                      return await askAboutFiring(input.firingId, input, options, egressAudit);
                    }
                    const { egress, profile } = await submitAnswerBoundaryWithProfile(
                      answerService,
                      ownerId,
                      {
                        question: input.question,
                        clientRequestId: input.clientRequestId,
                        ...(input.workflowId ? { workflowId: input.workflowId } : {}),
                        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
                        ...(input.workflowName ? { workflowName: input.workflowName } : {}),
                        ...(input.workflowPurpose
                          ? { workflowPurpose: input.workflowPurpose }
                          : {}),
                        approvalMode: input.approval ?? "never",
                        corpusAuthorization: answerAuthorization!,
                        ...(input.profiling ? { profiling: true as const } : {}),
                        onStage: options?.onStage,
                        ...(input.nativeConversationId && activeExecutionDeviceId
                          ? {
                              completionRoute: {
                                integrationDeviceId: activeExecutionDeviceId,
                                nativeConversationId: input.nativeConversationId,
                              },
                            }
                          : {}),
                      },
                      "/mcp",
                      options?.signal,
                      {
                        allowPending: includePending(options?.pendingDeclared),
                        ...(egressAudit ? { mcpInvocationAudit: egressAudit } : {}),
                        ...(includeCitations(options?.citationsDeclared)
                          ? { includeCitations: true }
                          : {}),
                      },
                    );
                    if (answerAuthorization?.scopePolicies.length)
                      answerService.assertTaskScopeCurrent(
                        egress.response.taskId,
                        answerAuthorization,
                      );
                    return { response: egress.response, profile };
                  } catch (error) {
                    throw asAnswerHttpError(error);
                  }
                },
                undefined,
                (result) => result.response.status !== "pending",
              );
            },
            async getTask(taskId, options) {
              return auditedInvocation(
                deps,
                auth,
                "answer",
                "get_answer_status",
                options?.signal,
                async (egressAudit) => {
                  try {
                    const citations = includeCitations(options?.citationsDeclared);
                    // A task about one of this connection's firings runs under
                    // the firing's own owner, and leaves only through the
                    // firing's boundary.
                    const firingTask = firingService
                      ? firingService.firingTask(connectionCaller, taskId)
                      : null;
                    const egress = await getMcpAnswerBoundary(
                      answerService,
                      taskId,
                      firingTask?.ownerId ?? ownerId,
                      options?.signal,
                      {
                        allowPending: includePending(options?.pendingDeclared),
                        ...(options?.waitSeconds ? { waitSeconds: options.waitSeconds } : {}),
                        onStage: options?.onStage,
                        ...(citations ? { includeCitations: true } : {}),
                        ...(firingTask && firingService
                          ? {
                              release: firingRelease(
                                firingService,
                                firingTask.firingId,
                                egressAudit,
                                citations,
                              ),
                            }
                          : egressAudit
                            ? { mcpInvocationAudit: egressAudit }
                            : {}),
                      },
                    );
                    // A firing's task is released through the firing's own
                    // boundary; every other task is checked against this
                    // connection's filters as they stand now.
                    if (!firingTask && answerAuthorization?.scopePolicies.length)
                      answerService.assertTaskScopeCurrent(
                        egress.response.taskId,
                        answerAuthorization,
                      );
                    return egress.response;
                  } catch (error) {
                    throw asAnswerHttpError(error);
                  }
                },
                undefined,
                (result) => result.status !== "pending",
              );
            },
          },
          { firings: firingService !== undefined, approvals: chatApprovals },
        );
      }
      if (chatApprovals?.asks.cards) registerChatApprovalTools(server, chatApprovals);

      if (directAvailable && manifest && deps.directBoundary) {
        registerDirectMcpTools(
          server,
          {
            async callTool(name, args, options) {
              if (!isDirectMcpToolName(name)) throw new Error("Unexpected Omnesis Direct tool.");
              const signal = options?.signal ?? new AbortController().signal;
              const requestId = stringExtra(auth, "requestId");
              // Grouping keys ride along for the transcript only; the
              // service strips them before the canonical handles run.
              const { grouping, args: toolArgs } = stripDirectGroupingParams(args);
              const transcriptBase = {
                ownerId,
                tool: name,
                requestId,
                args: toolArgs,
                ...(grouping.conversationId ? { conversationId: grouping.conversationId } : {}),
                ...(grouping.workflowId ? { workflowId: grouping.workflowId } : {}),
              };
              const scopeCapture = deps.directBoundary!.captureScope(directAuthorization!);
              try {
                const result = await auditedInvocation(
                  deps,
                  auth,
                  "direct",
                  name,
                  signal,
                  () =>
                    deps.directBoundary!.invoke(name, toolArgs, {
                      clientIp: stringExtra(auth, "clientIp"),
                      requestId,
                      tokenId: tokenIdentity,
                      deviceId: activeExecutionDeviceId,
                      admissionKey: stringExtra(auth, "credentialId"),
                      signal,
                      ...(options?.timeZone ? { timeZone: options.timeZone } : {}),
                      rateAlreadyCharged: false,
                      authorization: directAuthorization!,
                      ...(scopeCapture ? { scopeReads: scopeCapture.observer } : {}),
                    }),
                  (result) => (result.kind === "error" ? "refused" : "ok"),
                );
                await recordDirectTranscript(deps, auth, {
                  ...transcriptBase,
                  outcome: result.kind === "error" ? "refused" : "ok",
                  result,
                });
                scopeCapture?.assertCurrent();
                return result;
              } catch (error) {
                await recordDirectTranscript(deps, auth, {
                  ...transcriptBase,
                  outcome: invocationFailureOutcome(error, signal),
                });
                throw error;
              }
            },
          },
          manifest,
        );
      }
      if (watchesAvailable && watchService && deps.mcpEvents) {
        /**
         * One watch tool call, recorded on the access ledger.
         *
         * A watch call's result is the connection's own watch — its words,
         * ids and status, nothing from the corpus — and the call has already
         * acted by the time it is recorded: a create can take seconds, and
         * the bearer that was live when it arrived may have expired since.
         * So its row is recorded without re-checking that authority, and a
         * row that cannot be written at all is logged without taking back an
         * answer whose action already happened; an agent told that a create
         * failed makes the watch again. The one exception is a delivery
         * ticket, a credential, which is released only once its row is
         * written by authority that still holds.
         */
        const watchCall = async <T>(
          tool: string,
          run: () => Promise<T>,
          subjectOf?: (result: T | undefined) => McpToolInvocationSubject | undefined,
          releasesCredential = false,
        ): Promise<T> => {
          let ran: { value: T } | undefined;
          try {
            return await auditedInvocation(
              deps,
              auth,
              "watches",
              tool,
              undefined,
              async () => {
                try {
                  const value = await run();
                  ran = { value };
                  return value;
                } catch (error) {
                  throw asWatchToolError(error);
                }
              },
              () => "ok",
              false,
              subjectOf,
              releasesCredential,
            );
          } catch (error) {
            if (ran === undefined || releasesCredential) throw error;
            log.warn(
              `Watch tool ${tool} acted but its call was not recorded: ${watchErrorSummary(error)}`,
            );
            return ran.value;
          }
        };
        const events = deps.mcpEvents;
        const streamScope: EventStreamScope = {
          grantId: connectionCaller.grantId,
          agent: watchAgent ?? null,
          ticket: null,
        };
        const readDeps = {
          db: events.db,
          writer: events.writer,
          scope: streamScope,
          // A bound connection's call without its host's identity reaches no
          // agent's firings, and none of the connection's own either.
          access: (): EventStreamAccess =>
            optionalStringExtra(auth, "hostIdentity") === "missing"
              ? "held"
              : streamAccess(deps, events, streamScope),
          keepsWatch: (watchId: string) => watchService.keepsStandingWatch(streamScope, watchId),
          shutdown,
          ...(events.streamTiming ? { timing: events.streamTiming } : {}),
        };
        registerWatchMcpTools(
          server,
          {
            plugin: watchesPlugin,
            create: (input) =>
              watchCall(
                "create_watch",
                () =>
                  watchService.start(connectionCaller, {
                    ...(answerService && answerAuthorization
                      ? (watchRefusalAnswerProjection({
                          service: answerService,
                          ownerId,
                          authorization: answerAuthorization,
                        }) ?? {})
                      : {}),
                    condition: input.condition,
                    ...(input.label ? { label: input.label } : {}),
                    ...(input.purpose ? { purpose: input.purpose } : {}),
                    ...(input.thread ? { thread: input.thread } : {}),
                    ...(input.deliverTo ? { deliverTo: input.deliverTo } : {}),
                    ...(input.instructions ? { instructions: input.instructions } : {}),
                    ...(input.prefer ? { prefer: input.prefer } : {}),
                    ...(watchesPlugin ? { ticketFollows: true } : {}),
                    idempotencyKey: input.requestId,
                  }),
                (started) =>
                  started?.status === "ready"
                    ? { watchId: started.watch.watchId }
                    : started?.status === "compiling"
                      ? { watchId: started.watchId, compiling: true }
                      : undefined,
              ),
            list: () =>
              watchCall("list_watches", async () => watchService.listAll(connectionCaller)),
            get: (watchId) =>
              watchCall(
                "get_watch",
                async () => watchService.read(connectionCaller, watchId),
                () => ({ watchId }),
              ),
            testRoute: (watchId) =>
              watchCall(
                "test_watch_route",
                () => watchService.testRoute(connectionCaller, watchId),
                () => ({ watchId }),
              ),
            setPaused: (watchId, paused) =>
              watchCall(
                "update_watch",
                () => watchService.setPaused(connectionCaller, watchId, paused),
                () => ({ watchId, paused }),
              ),
            changeInstructions: (watchId, patch) =>
              watchCall(
                "update_watch",
                () => watchService.changeInstructions(connectionCaller, watchId, patch),
                () => ({ watchId, instructionsChange: true }),
              ),
            delete: (watchId) =>
              watchCall(
                "delete_watch",
                () => watchService.delete(connectionCaller, watchId),
                () => ({ watchId }),
              ),
            checkFirings: (watchId) =>
              watchCall(
                "check_watch_firings",
                async () => {
                  if (
                    watchId !== undefined &&
                    !watchService.keepsStandingWatch(streamScope, watchId)
                  )
                    throw new McpWatchToolError("No such watch.");
                  try {
                    return await checkKeeperFirings(readDeps, watchId ? { watchId } : {});
                  } catch (error) {
                    if (error instanceof KeeperFiringsUnavailable) {
                      throw new McpWatchToolError(
                        "This connection may not receive watch firings now. Try again later.",
                      );
                    }
                    throw error;
                  }
                },
                () => (watchId ? { watchId } : undefined),
              ),
            issueTicket: async (watchId: string) => {
              const resource = optionalStringExtra(auth, "ticketResource");
              if (!resource) throw new Error("The ticket's MCP resource is not configured.");
              const ticket = await watchCall(
                "get_watch_ticket",
                () => watchService.issueTicket(connectionCaller, watchId),
                () => (watchesPlugin ? { watchId } : { watchId, fromModel: true }),
                true,
              );
              return { ...ticket, resource };
            },
          },
          { push: eventsDialect !== null, hostBound: watchesHostBound, approvals: chatApprovals },
        );
        registerEventStreamHandler(server, readDeps);
        registerEventPollHandler(server, readDeps);
        // A client that declares no Events support but calls the methods the
        // capability advertises is answered in the published extension's
        // dialect.
        registerMcpEventsHandlers(server, {
          dialect: eventsDialect ?? "mcp",
          connection: {
            grantId: connectionCaller.grantId,
            principalId: connectionCaller.principalId,
            credentialId: connectionCaller.credentialId,
            ...(watchAgent ? { agent: watchAgent } : {}),
          },
          db: events.db,
          writer: events.writer,
          transport: events.transport,
          admitVerification: (credentialId, host) => events.admitVerification(credentialId, host),
          // Registering or removing an outbound destination is recorded on the
          // access ledger like a tool call, and refused like one when a bound
          // connection's call carries no identity from its agent host. Listing
          // the event types, like listing tools, needs none.
          audited: async (method, run, subjectOf) => {
            try {
              return await auditedInvocation(
                deps,
                auth,
                "watches",
                method,
                undefined,
                run,
                () => "ok",
                false,
                subjectOf,
              );
            } catch (error) {
              if (error instanceof HostIdentityRequiredError) {
                throw new ProtocolError(EVENTS_ERROR.forbidden, error.message);
              }
              throw error;
            }
          },
        });
      }
      if (notesAvailable) {
        registerNotesMcpTool(server, async (input, signal) => {
          return auditedInvocation(
            deps,
            auth,
            "notes",
            "add_note",
            signal,
            async (audit) => {
              signal.throwIfAborted();
              const credentialId = stringExtra(auth, "credentialId");
              if (captureLimiter.consume(credentialId)) throw new DirectMcpRateLimitError();
              const principalId = stringExtra(auth, "principalId");
              const entry = await deps.notesRuntime!().capture(
                {
                  ...input,
                  surface: "mcp",
                  ...(activeExecutionDeviceId ? { deviceId: activeExecutionDeviceId } : {}),
                  captureContext: {
                    principalId,
                    principalName: stringExtra(auth, "principalName"),
                    grantId: stringExtra(auth, "grantId"),
                    grantRevision: parsePositiveIntegerExtra(auth, "grantRevision"),
                    credentialId,
                    oauthClientId: stringExtra(auth, "oauthClientId"),
                    requestId: stringExtra(auth, "requestId"),
                  },
                },
                audit,
              );
              return {
                id: entry.id,
                captureId: input.id,
                day: entry.day,
                capturedAt: entry.capturedAt,
                receivedAt: entry.receivedAt,
              };
            },
            undefined,
            true,
          );
        });
      }
      return server;
    },
    {
      legacy: "stateless",
      // Always establish the SSE response promptly. Answer calls may remain in
      // progress for minutes while the privacy gate or a human decision runs;
      // an early streaming response prevents hosted clients from treating that
      // healthy silence as a dead HTTP request.
      responseMode: "sse",
      maxRequestBodySize: MCP_HTTP_BODY_LIMIT_BYTES,
      maxSubscriptions: 0,
      onerror: (error) => log.warn(`MCP HTTP protocol error (${error.name})`),
    },
  );
}

/**
 * The MCP Events dialect this request's client speaks: what it declares in
 * the per-request capabilities of the body's envelope, or what a known
 * client's User-Agent implies. Null for any other client, which includes
 * every unrecognised client on a revision before 2026-07-28.
 * The body was size-limited before this, so parsing a copy of it is cheap.
 */
async function declaredEventsDialectOf(request: Request): Promise<EventsDialect | null> {
  const userAgent = request.headers.get("User-Agent") ?? undefined;
  try {
    const message: unknown = await request.clone().json();
    return requestEventsDialect(envelopeCapabilities(message), userAgent);
  } catch {
    return requestEventsDialect(undefined, userAgent);
  }
}

function authInfo(
  auth: AuthContext,
  clientIpValue: string,
  requestId: string,
  host: HostCallAuthority = { kind: "unbound" },
  eventsDialect: EventsDialect | null = null,
  watchesPlugin = false,
  ticketResource?: string,
): AuthInfo {
  if (auth.authMethod === "principal-oauth") {
    const identity = {
      principalId: auth.principalId,
      grantId: auth.grantId,
      grantRevision: auth.grantRevision,
      credentialId: auth.credentialId,
      accessTokenId: auth.accessTokenId,
    };
    // A verified host caller gets the connection's grant cut down to its own
    // and its delegators' grants; an unidentified call through a bound
    // connection keeps the connection's grant only to list tools.
    const capabilities = host.kind === "authorized" ? host.capabilities : auth.capabilities;
    const answerAuthorization = createCorpusAuthorization(identity, capabilities, "answer");
    const directAuthorization = createCorpusAuthorization(identity, capabilities, "direct");
    const hasNotes = capabilities.some((rule) => rule.capability === "notes");
    const hasWatches = capabilities.some(
      (rule) => rule.capability === "answer" && rule.watches !== "off",
    );
    const agentAppApprovals = capabilities.find(
      (rule) => rule.capability === "answer",
    )?.agentAppApprovals;
    return {
      token: auth.accessTokenId,
      clientId: auth.principalId,
      scopes: ["omnesis:access"],
      extra: {
        tokenIdentity: auth.accessTokenId,
        principalId: auth.principalId,
        principalName: auth.principalName,
        grantId: auth.grantId,
        grantRevision: String(auth.grantRevision),
        credentialId: auth.credentialId,
        oauthClientId: auth.oauthClientId,
        notes: String(hasNotes),
        watches: String(hasWatches),
        ...(eventsDialect ? { eventsDialect } : {}),
        ...(watchesPlugin ? { watchesPlugin: "true" } : {}),
        ...(ticketResource ? { ticketResource } : {}),
        answer: String(answerAuthorization !== null),
        direct: String(directAuthorization !== null),
        ...(agentAppApprovals
          ? { agentAppApprovals: encodeAgentAppApprovals(agentAppApprovals) }
          : {}),
        ...(answerAuthorization
          ? { answerAuthorization: serializeCorpusAuthorization(answerAuthorization) }
          : {}),
        ...(directAuthorization
          ? { directAuthorization: serializeCorpusAuthorization(directAuthorization) }
          : {}),
        ...(auth.executionDeviceId ? { executionDeviceId: auth.executionDeviceId } : {}),
        ...(host.kind === "authorized"
          ? {
              hostCaller: JSON.stringify(host.audit),
              hostAnswerCaller: JSON.stringify({
                issuer: host.caller.issuer,
                person: host.caller.person,
                agent: host.caller.agent,
              } satisfies HostAnswerCaller),
            }
          : {}),
        ...(host.kind === "unidentified" ? { hostIdentity: "missing" } : {}),
        clientIp: clientIpValue,
        requestId,
      },
    };
  }
  throw new ForbiddenError("An OAuth principal credential is required.");
}

async function auditedInvocation<T>(
  deps: McpStreamableRoutesDeps,
  auth: AuthInfo,
  capability: McpAuditCapability,
  tool: string,
  signal: AbortSignal | undefined,
  invoke: (egressAudit?: McpToolInvocationAuditInput) => Promise<T>,
  classify: (result: T) => McpInvocationAuditOutcome = () => "ok",
  auditAtEgress: boolean | ((result: T) => boolean) = false,
  /** What the call was about, from what it named or, on success, returned. */
  subjectOf?: (result: T | undefined) => McpToolInvocationSubject | undefined,
  /**
   * Whether a successful result is released only while the call's authority
   * still holds. Every corpus result is; a call whose result carries nothing
   * from the corpus may record its row without that check.
   */
  releaseNeedsAuthority = true,
): Promise<T> {
  const principalId = optionalStringExtra(auth, "principalId");
  if (!principalId) throw new ForbiddenError("Authenticated MCP principal identity is missing.");
  const auditBase = {
    accessTokenId: stringExtra(auth, "tokenIdentity"),
    principalId,
    grantId: stringExtra(auth, "grantId"),
    grantRevision: parsePositiveIntegerExtra(auth, "grantRevision"),
    credentialId: stringExtra(auth, "credentialId"),
    oauthClientId: stringExtra(auth, "oauthClientId"),
    capability,
    tool,
    requestId: stringExtra(auth, "requestId"),
    sourceMode:
      capability === "notes" || capability === "watches"
        ? ("all" as const)
        : (authorizationExtra(auth, `${capability}Authorization`, capability)
            .sourceMode as McpToolInvocationAuditInput["sourceMode"]),
    ...hostCallerExtra(auth),
  };
  let result: T;
  try {
    if (optionalStringExtra(auth, "hostIdentity") === "missing") {
      throw new HostIdentityRequiredError();
    }
    result = await invoke(
      auditAtEgress
        ? {
            ...auditBase,
            outcome: "ok",
            requireActiveAuthority: true,
          }
        : undefined,
    );
  } catch (error) {
    try {
      const subject = subjectOf?.(undefined);
      await deps.recordMcpToolInvocation({
        ...auditBase,
        outcome: invocationFailureOutcome(error, signal),
        requireActiveAuthority: false,
        ...(subject ? { subject } : {}),
      });
    } catch (auditError) {
      // Refused/cancelled/failed calls release no corpus data, so an audit
      // outage must not replace the useful protocol error with a storage
      // failure. These diagnostic outcomes are explicitly best effort. A
      // successful corpus result below remains fail-closed until its audit is
      // durable, which is the security boundary this ledger guarantees.
      log.warn(
        `Failed to persist MCP refusal audit: ${auditError instanceof Error ? auditError.message : String(auditError)}`,
      );
    }
    throw error;
  }
  // A successful corpus read is not released until its durable attribution
  // row lands. Keep this outside the invocation catch so a writer outage does
  // not generate a misleading second "failed invocation" audit attempt.
  if (!auditAtEgress || (typeof auditAtEgress === "function" && !auditAtEgress(result))) {
    const subject = subjectOf?.(result);
    await deps.recordMcpToolInvocation({
      ...auditBase,
      outcome: signal?.aborted ? "cancelled" : classify(result),
      requireActiveAuthority: releaseNeedsAuthority,
      ...(subject ? { subject } : {}),
    });
  }
  return result;
}

/**
 * Best-effort Direct transcript write. The access-ledger row written by
 * `auditedInvocation` stays the authoritative record; a transcript outage
 * warns and yields rather than failing the corpus read it describes.
 *
 * Cost: one awaited writer op per tool call, serialized behind the ledger
 * op above — the read pays a writer-queue wait (unlike Answer, which
 * batches one audit op per task). Kept awaited on purpose: a dropped
 * transcript write would silently hole the audit trail this exists to
 * keep. If Direct volume ever makes the wait visible, batch per request
 * rather than weakening to fire-and-forget.
 */
async function recordDirectTranscript(
  deps: McpStreamableRoutesDeps,
  auth: AuthInfo,
  input: {
    ownerId: string;
    tool: string;
    outcome: McpInvocationAuditOutcome;
    requestId: string;
    args: Record<string, unknown>;
    result?: unknown;
    conversationId?: string;
    workflowId?: string;
  },
): Promise<void> {
  if (!deps.recordDirectAuditEvent) return;
  const principalId = optionalStringExtra(auth, "principalId");
  if (!principalId) return;
  try {
    // Bound here, on the reader, so the single writer only serializes small
    // normalized values; the store re-applies the same bound as a backstop.
    // Bound inside the try so an unserializable value can never mask the
    // tool error this recorder is reporting on.
    const args = boundDirectAuditValue(input.args);
    const result = input.result === undefined ? undefined : boundDirectAuditValue(input.result);
    await deps.recordDirectAuditEvent({
      ownerId: input.ownerId,
      principalId,
      credentialId: stringExtra(auth, "credentialId"),
      grantId: stringExtra(auth, "grantId"),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      tool: input.tool,
      outcome: input.outcome,
      requestId: input.requestId,
      args,
      ...(result === undefined ? {} : { result }),
      now: Date.now(),
    });
  } catch (error) {
    log.warn(
      `Failed to persist Direct transcript event: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** A tool call through a connection bound to an agent host arrived without the host's assertion. */
class HostIdentityRequiredError extends ForbiddenError {
  constructor() {
    super(
      "This connection is bound to an agent host, so every tool call needs the host's identity assertion.",
    );
    this.name = "HostIdentityRequiredError";
  }
}

function hostCallerExtra(auth: AuthInfo): { hostCaller?: HostCallerAudit } {
  const serialized = optionalStringExtra(auth, "hostCaller");
  if (!serialized) return {};
  try {
    return { hostCaller: JSON.parse(serialized) as HostCallerAudit };
  } catch {
    throw new ForbiddenError("Authenticated MCP request context is incomplete.");
  }
}

function hostAnswerCallerExtra(auth: AuthInfo): HostAnswerCaller | undefined {
  const serialized = optionalStringExtra(auth, "hostAnswerCaller");
  if (!serialized) return undefined;
  try {
    const parsed = JSON.parse(serialized) as Partial<HostAnswerCaller>;
    if (
      typeof parsed.issuer === "string" &&
      typeof parsed.person === "string" &&
      typeof parsed.agent === "string"
    ) {
      return { issuer: parsed.issuer, person: parsed.person, agent: parsed.agent };
    }
  } catch {
    // Falls through to the refusal below.
  }
  throw new ForbiddenError("Authenticated MCP request context is incomplete.");
}

function parsePositiveIntegerExtra(auth: AuthInfo, key: string): number {
  const value = Number.parseInt(stringExtra(auth, key), 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ForbiddenError("Authenticated MCP request context is incomplete.");
  }
  return value;
}

function invocationFailureOutcome(
  error: unknown,
  signal: AbortSignal | undefined,
): McpInvocationAuditOutcome {
  if (signal?.aborted) return "cancelled";
  if (error instanceof Error && error.name === "NoteCaptureAuthorizationError") return "refused";
  if (error instanceof McpWatchToolError) return "refused";
  if (error instanceof DirectMcpRateLimitError || error instanceof DirectMcpBusyError) {
    return "refused";
  }
  if (error instanceof AnswerMcpGatewayError) {
    if (error.status === 504) return "timed_out";
    return error.status < 500 ? "refused" : "failed";
  }
  if (error instanceof HttpError && error.status === 504) return "timed_out";
  if (error instanceof HttpError && error.status < 500) return "refused";
  return "failed";
}

const CHAT_APPROVALS_MCP_INSTRUCTIONS =
  "When an Omnesis result names an approvalTicket, call show_approval with it so the user can approve or deny in this conversation; they may also decide in Omnesis. " +
  "Only the user decides: never approve on their behalf.";

function renderUnifiedInstructions(input: {
  hasNotes?: boolean;
  hasWatches?: boolean;
  /** The session is the Omnesis plugin's, which follows each watch itself. */
  watchesForPlugin?: boolean;
  /** The client can receive pushed events; one that cannot checks for firings. */
  watchesPush?: boolean;
  /** The connection is bound to an agent host, whose agents may name a thread. */
  watchesHostBound?: boolean;
  hasAnswer: boolean;
  hasDirect: boolean;
  directInstructions?: string;
  /** The connection may offer its approvals for the user to decide in this client. */
  approvalsInChat?: boolean;
  unavailable?: string[];
}): string {
  const answerInstructions = input.hasAnswer
    ? input.hasDirect || input.hasNotes
      ? ANSWER_MCP_COMBINED_INSTRUCTIONS
      : ANSWER_MCP_INSTRUCTIONS
    : null;
  const directInstructions =
    input.hasDirect && input.directInstructions
      ? renderDirectMcpInstructions(input.directInstructions)
      : null;
  const unavailable = input.unavailable?.length
    ? `${input.unavailable.join(" and ")} access is granted but currently unavailable on this gateway.`
    : null;
  return [
    answerInstructions,
    directInstructions,
    input.hasNotes ? NOTES_MCP_INSTRUCTIONS : null,
    input.hasWatches
      ? input.watchesForPlugin
        ? WATCHES_PLUGIN_MCP_INSTRUCTIONS
        : input.watchesPush === false
          ? WATCHES_POLL_MCP_INSTRUCTIONS
          : WATCHES_MCP_INSTRUCTIONS
      : null,
    input.hasWatches && input.watchesHostBound ? WATCHES_HOST_MCP_INSTRUCTIONS : null,
    input.approvalsInChat ? CHAT_APPROVALS_MCP_INSTRUCTIONS : null,
    unavailable,
  ]
    .filter((value): value is string => value !== null)
    .join("\n\n");
}

function oauthChallenge(
  c: Parameters<MiddlewareHandler<AppEnv>>[0],
  publicBaseUrl?: string,
  mcpResourceUrls?: readonly string[],
  rejectedToken = false,
  additionalOAuthIssuerUrls?: import("../../access/oauth-urls.js").OAuthIssuerSource,
) {
  const urls = resolveRequestOAuthUrls(
    c,
    publicBaseUrl,
    mcpResourceUrls,
    additionalOAuthIssuerUrls,
  );
  if (!urls) {
    return c.json({ error: "OAuth requires gateway.publicBaseUrl for non-loopback access." }, 503);
  }
  const requestResource = resolveMcpRequestResource(c.req.url, urls.supportedResources);
  if (!requestResource) {
    return c.json({ error: "This MCP resource URL is not configured on the gateway." }, 404);
  }
  c.header(
    "WWW-Authenticate",
    `Bearer resource_metadata="${protectedResourceMetadataUrl(requestResource)}", scope="omnesis:access"${rejectedToken ? ', error="invalid_token"' : ""}`,
  );
  return c.json({ error: "OAuth authorization is required." }, 401);
}

function privateResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  headers.set("Vary", "Authorization, Origin");
  headers.delete("Mcp-Session-Id");
  headers.delete("ETag");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function stringExtra(auth: AuthInfo, key: string): string {
  const value = auth.extra?.[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ForbiddenError("Authenticated MCP request context is incomplete.");
  }
  return value;
}

function optionalStringExtra(auth: AuthInfo, key: string): string | null {
  const value = auth.extra?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function authorizationExtra(
  auth: AuthInfo,
  key: string,
  capability: Exclude<AccessCapability, "notes">,
): CorpusAuthorization {
  let authorization: CorpusAuthorization;
  try {
    authorization = parseCorpusAuthorization(stringExtra(auth, key));
  } catch {
    throw new ForbiddenError("Authenticated MCP request context is incomplete.");
  }
  if (authorization.capability !== capability) {
    throw new ForbiddenError("Authenticated MCP request context is incomplete.");
  }
  return authorization;
}

function boolExtra(auth: AuthInfo, key: string): boolean {
  return stringExtra(auth, key) === "true";
}

/**
 * A watch failure as the agent sees it: fixed sentences only. Compiler prose
 * can quote the corpus, so a refusal carries the closed vocabulary of reasons
 * the watch service built, and nothing else.
 */
function asWatchToolError(error: unknown): unknown {
  if (!(error instanceof ConnectionWatchError)) return error;
  switch (error.code) {
    case "unsupported_condition":
      return new McpWatchToolError(
        [
          "That condition could not be turned into a watch.",
          ...error.reasons,
          ...(error.refusalAnswerTaskId
            ? [`Read its explanation with get_answer_status taskId=${error.refusalAnswerTaskId}.`]
            : []),
        ].join(" "),
      );
    case "no_compiler":
      return new McpWatchToolError(
        "Omnesis has no model assigned to compile watches. Ask the user to assign a model to Watch compiler or the interactive Agent in Omnesis (Settings, Models), then try again. Retrying before that will not help.",
      );
    case "busy":
      return new McpWatchToolError(
        "Omnesis could not compile the watch right now. Try again in a minute with the same requestId.",
      );
    case "request_conflict":
      return new McpWatchToolError(
        "This requestId already names a different watch. Use a new requestId.",
      );
    case "conflict":
      // The watch service's own fixed sentences, saying why the request cannot
      // be honoured as asked.
      return new McpWatchToolError(error.message);
    case "limit":
      return new McpWatchToolError(
        "This connection has reached its limit of watches. Delete one before creating another.",
      );
    case "invalid":
      // The watch service's own fixed sentences, naming the field to fix.
      return new McpWatchToolError(error.message);
    case "not_found":
      return new McpWatchToolError("No watch with that id belongs to this connection.");
    case "compiling":
      return new McpWatchToolError(
        "This watch is still compiling, which usually takes one to several minutes. Check it with get_watch about once a minute and try again once it is no longer compiling.",
      );
    case "unavailable":
      return new McpWatchToolError("Watches are not available for this connection right now.");
  }
}

/** A refused question about a firing, carrying the code its fixed sentence is read by. */
function firingError(status: number, code: FiringErrorCode): HttpError {
  return new HttpError(status, code, FIRING_ERROR_MESSAGES[code]);
}

/** The firing boundary commits through its own writer op, which leaves the store's error as a cause. */
function answerSignInEnded(error: unknown): boolean {
  const stored =
    rehydrateAnswerStoreError(error) ??
    (error instanceof Error ? rehydrateAnswerStoreError(error.cause) : null);
  return stored?.code === "sign_in_ended";
}

/** An error's type and the call that raised it, without its message. */
function errorOrigin(error: unknown): string {
  if (!(error instanceof Error)) return "a thrown value that is not an Error";
  const { name, message, stack = "" } = error;
  // The stack opens with the message, whose lines can look like frames.
  const messageAt = stack.indexOf(message);
  if (messageAt < 0) return name;
  const frames = stack.slice(messageAt + message.length).split("\n");
  const frame = frames.find((line) => /^\s+at /.test(line));
  return frame ? `${name} ${frame.trim()}` : name;
}

function asAnswerHttpError(error: unknown): AnswerMcpGatewayError {
  // An access token lives for minutes and an answer can outlast it. Installed
  // integrations retry a 5xx with the same request id, which collects the
  // finished answer, and settle on a 409, so this stays a plain 500 for them.
  if (answerSignInEnded(error)) {
    log.info("An Answer was finished but not released: the connection's sign-in ended meanwhile");
    return new AnswerMcpGatewayError(500, "INTERNAL_ERROR", null, "sign_in_ended");
  }
  const normalized = mapAnswerError(error);
  const mapped =
    normalized instanceof HttpError
      ? normalized
      : new HttpError(500, "INTERNAL_ERROR", "Internal server error");
  const detail =
    mapped.detail && typeof mapped.detail === "object" && !Array.isArray(mapped.detail)
      ? (mapped.detail as Readonly<Record<string, unknown>>)
      : null;
  const failure =
    error instanceof AnswerTaskFailedError
      ? "task_failed"
      : answerProviderUnavailable(error)
        ? "provider_unavailable"
        : undefined;
  // The caller is told only that the gateway failed, so where it failed is kept
  // here. Not the message: it can quote the question or the answer.
  if (mapped.status === 500 && !(error instanceof Error && error.name === "AbortError")) {
    log.error(`Answer over MCP failed: ${errorOrigin(error)}`);
  }
  return new AnswerMcpGatewayError(mapped.status, mapped.code, detail, failure);
}
