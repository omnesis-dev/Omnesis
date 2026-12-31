// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildBuiltinTools, UnsupportedSearchFilterError } from "@omnesis/agent";
import { docRefSchema, setLogFile, type ToolResult } from "@omnesis/core";
import { DirectMcpService, DIRECT_MCP_TOOL_NAMES } from "../../agent/direct-mcp.js";
import { recordMcpToolInvocationAudit } from "../../access/store.js";
import { AccessAuthorityChangedError } from "../../access/service.js";
import { runSchemaSetup } from "../../data/schema.js";
import {
  ANSWER_MCP_COMBINED_INSTRUCTIONS,
  ANSWER_MCP_INSTRUCTIONS,
  ANSWER_ERROR_META_KEY,
  ANSWER_PENDING_META_KEY,
  answerOutputSchema,
  askOmnesisInputSchema,
} from "../../mcp/answer-server.js";
import { errorResponse, GatewayTimeoutError, HttpError } from "../errors.js";
import { strictRoute } from "../scope.js";
import { DirectMcpExecutionBoundary } from "../../mcp/direct-execution-boundary.js";
import { fixedPublicAddress } from "../../public-address.js";
import {
  ConnectionWatchError,
  type ConnectionWatchService,
} from "../../subscriptions/connection-watches.js";
import {
  closeEventStream,
  issueEventTicket,
  openEventStream,
  recordStreamDeliveries,
  revokeEventTickets,
} from "../../mcp/events/stream-store.js";
import { AgentError } from "../../agent/service.js";
import { ChatApprovalService } from "../../privacy/chat-approvals.js";
import { APPROVAL_APP_URI } from "../../mcp/chat-approval-tools.js";
import {
  AnswerCapacityError,
  AnswerTaskFailedError,
  AnswerTaskInProgressError,
  type AnswerService,
} from "../../privacy/answer-service.js";
import { AnswerStoreError, type AppendDirectAuditEventInput } from "../../privacy/store.js";
import { TaskExecutionError } from "../../scheduler/types.js";
import { mountMcpStreamableRoutes, type McpStreamableRoutesDeps } from "./mcp-streamable.js";
import type { Db } from "../../data/types.js";
import type { AppEnv, PrincipalOAuthAuthContext } from "./types.js";
import type { DeviceId, Scope, TokenId } from "@omnesis/types";
import type {
  AccessCapability,
  WatchApprovalMode,
  AccessGrantCapability,
  McpToolInvocationAuditInput,
} from "../../access/types.js";
import type { CorpusAuthorization } from "../../access/corpus-authorization.js";
import type { ToolHandle } from "@omnesis/agent";
import type { LabEnabled } from "../../agent/lab-tools.js";

import type { OmnesisNotesRuntime, CaptureNoteInput } from "../../sources/omnesis-notes/index.js";

const notesToken = "notes-token";
const answerToken = "answer-token";
const directToken = "direct-token";
const scopedDirectToken = "scoped-direct-token";
const restrictedDirectToken = "restricted-direct-token";
const unreviewedAnswerToken = "unreviewed-answer-token";
const bothToken = "both-token";
const noCapabilityToken = "no-capability-token";
const agentAnswerToken = "agent-answer-token";
const completionToken = "completion-token";
const mixedCompletionToken = "mixed-completion-token";
const readToken = "read-token";
const watchesToken = "watches-token";
const watchesPolicyToken = "watches-policy-token";
const cardsToken = "cards-token";
const cardLinkToken = "card-link-token";
const onlyOmnesisToken = "only-omnesis-token";
const DEVICE_IDS: Record<string, DeviceId> = {
  [agentAnswerToken]: "22222222-2222-4222-8222-222222222222" as DeviceId,
  [completionToken]: "33333333-3333-4333-8333-333333333333" as DeviceId,
  [mixedCompletionToken]: "55555555-5555-4555-8555-555555555555" as DeviceId,
  [readToken]: "44444444-4444-4444-8444-444444444444" as DeviceId,
};

function capability(
  capabilityValue: AccessCapability,
  watches: WatchApprovalMode = "off",
): AccessGrantCapability {
  return {
    capability: capabilityValue,
    sourceMode: "all",
    sourceIds: [],
    releaseMode: capabilityValue === "answer" ? "reviewed" : null,
    policyFamilyId: capabilityValue === "answer" ? "00000000-0000-4000-8000-000000000001" : null,
    policyRevision: capabilityValue === "answer" ? "default-revision" : null,
    watches,
    privacyPolicy: capabilityValue === "answer" ? "default" : null,
  };
}

function principalAuth(
  token: string,
  capabilities: AccessGrantCapability[],
  executionDeviceId: DeviceId | null = null,
): PrincipalOAuthAuthContext {
  return {
    authMethod: "principal-oauth",
    deviceId: null,
    tokenId: null,
    scopes: ["omnesis:access" as Scope],
    accessTokenId: `${token}-access`,
    principalId: `${token}-principal`,
    principalName: `${token} principal`,
    grantId: `${token}-grant`,
    grantRevision: 1,
    credentialId: `${token}-credential`,
    oauthClientId: `${token}-client`,
    executionDeviceId,
    capabilities,
    expiresAt: Date.now() + 60_000,
  };
}

const PRINCIPAL_AUTH: Record<string, PrincipalOAuthAuthContext> = {
  [notesToken]: principalAuth(notesToken, [capability("notes")]),
  [answerToken]: principalAuth(answerToken, [capability("answer")]),
  [cardsToken]: principalAuth(cardsToken, [
    {
      ...capability("answer"),
      agentAppApprovals: { cards: true, terminal: false, show: "answer" as const },
    },
  ]),
  [cardLinkToken]: principalAuth(cardLinkToken, [
    {
      ...capability("answer"),
      agentAppApprovals: { cards: true, terminal: false, show: "link" as const },
    },
  ]),
  [onlyOmnesisToken]: principalAuth(onlyOmnesisToken, [
    {
      ...capability("answer"),
      agentAppApprovals: { cards: false, terminal: false, show: "answer" as const },
    },
  ]),
  [directToken]: principalAuth(directToken, [capability("direct")]),
  [scopedDirectToken]: principalAuth(scopedDirectToken, [
    {
      ...capability("direct"),
      filterRevision: 1,
      scopePolicies: [
        {
          sourceId: "fictional-mail:alpha",
          audience: { accessLevel: "fictional-level", capability: "direct" },
          rules: [
            {
              match: [{ capability: "membership", field: "extra.labelIds", id: "chosen" }],
              action: "share",
            },
          ],
          otherwise: "hide",
        },
      ],
    },
  ]),
  [restrictedDirectToken]: principalAuth(restrictedDirectToken, [
    {
      capability: "direct",
      sourceMode: "allowlist",
      sourceIds: ["fictional-mail:alpha"],
      releaseMode: null,
      policyFamilyId: null,
      policyRevision: null,
      privacyPolicy: null,
    },
  ]),
  [unreviewedAnswerToken]: principalAuth(unreviewedAnswerToken, [
    {
      capability: "answer",
      sourceMode: "allowlist",
      sourceIds: ["fictional-mail:alpha"],
      releaseMode: "unreviewed",
      policyFamilyId: null,
      policyRevision: null,
      privacyPolicy: null,
    },
  ]),
  [bothToken]: principalAuth(bothToken, [capability("answer"), capability("direct")]),
  [noCapabilityToken]: principalAuth(noCapabilityToken, []),
  [watchesToken]: principalAuth(watchesToken, [capability("answer", "ask")]),
  [watchesPolicyToken]: principalAuth(watchesPolicyToken, [capability("answer", "policy")]),
  [agentAnswerToken]: principalAuth(
    agentAnswerToken,
    [capability("answer")],
    DEVICE_IDS[agentAnswerToken],
  ),
};

function service(
  scopedHandles?: (authorization: CorpusAuthorization) => readonly ToolHandle[],
  canonicalOverrides: readonly ToolHandle[] = [],
  labEnabled?: LabEnabled,
  scopeCapture?: ConstructorParameters<typeof DirectMcpService>[5],
): DirectMcpService {
  return new DirectMcpService(
    DIRECT_MCP_TOOL_NAMES.map(
      (name) =>
        canonicalOverrides.find((handle) => handle.name === name) ?? {
          name,
          description: `Canonical ${name}`,
          schema:
            name === "fetch_many"
              ? z.object({ documents: z.array(z.object({ documentId: z.string() })) }).strict()
              : z.object({ value: z.string().optional() }).strict(),
          invoke: async () => ({
            kind: "structured",
            resultType: "test.result",
            data: { ok: true },
          }),
        },
    ),
    () => Promise.resolve({}),
    scopedHandles,
    labEnabled,
    undefined,
    scopeCapture,
  );
}

function appFixture(
  direct = service(),
  options: {
    answer?: () => Promise<unknown>;
    answerProfile?: unknown;
    answerAvailable?: boolean;
    recordMcpToolInvocation?: (input: McpToolInvocationAuditInput) => Promise<void>;
    recordDirectAuditEvent?: (input: AppendDirectAuditEventInput) => Promise<void>;
    isAgentIntegrationDevice?: (deviceId: DeviceId) => boolean;
    mcpResourceUrls?: readonly string[];
    /** The watches a connection owns; with it, the MCP Events surface is offered too. */
    connectionWatches?: ConnectionWatchService;
    /** Whether the watches Lab feature is on; on unless a test turns it off. */
    watchesEnabled?: boolean;
    /** How each call's agent host identity resolves; unbound when absent. */
    hostCalls?: McpStreamableRoutesDeps["hostCalls"];
    /** A real event log in place of the inert one, for push-stream tests. */
    mcpEvents?: McpStreamableRoutesDeps["mcpEvents"];
    /** Approvals decided in the agent's client, as the gateway wires them. */
    chatApprovals?: McpStreamableRoutesDeps["chatApprovals"];
  } = {},
) {
  const app = strictRoute(new Hono<AppEnv>());
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    c.set("requestId", "mcp-http-test");
    const header = c.req.header("Authorization");
    const token = header?.replace(/^Bearer /, "");
    const principal = token ? PRINCIPAL_AUTH[token] : undefined;
    const scopes: Scope[] | undefined =
      token === completionToken
        ? (["answer:completion"] as Scope[])
        : token === mixedCompletionToken
          ? (["answer:completion", "answer"] as Scope[])
          : token === readToken
            ? (["read"] as Scope[])
            : undefined;
    if (principal || scopes || c.req.header("Cookie") === "portal=valid") {
      if (principal) {
        c.set("auth", principal);
      } else if (scopes) {
        c.set("auth", {
          authMethod: "bearer",
          deviceId: DEVICE_IDS[token!]!,
          tokenId: `${token}-id` as TokenId,
          scopes,
        });
      } else {
        c.set("auth", {
          authMethod: "portal-session",
          deviceId: null,
          tokenId: "portal-id" as TokenId,
          scopes: ["admin"] as Scope[],
          csrfToken: "a".repeat(64),
        });
      }
    }
    return next();
  });
  const answerResponse = {
    status: "released",
    workflowId: "wf-test",
    conversationId: "conv-test",
    taskId: "task-test",
    releaseId: "rel-test",
    answer: "Fictional released answer.",
  } as const;
  const answer = vi.fn(options.answer ?? (async () => answerResponse));
  const getCompletion = vi.fn(async () => answerResponse);
  const recordMcpToolInvocation = vi.fn(
    options.recordMcpToolInvocation ?? (async (_input: McpToolInvocationAuditInput) => {}),
  );
  const recordDirectAuditEvent = vi.fn(
    options.recordDirectAuditEvent ?? (async (_input: AppendDirectAuditEventInput) => {}),
  );
  const recordEgress = vi.fn(
    async (
      _taskId: string,
      _ownerId: string,
      _endpoint: string,
      options: {
        mcpInvocationAudit?: McpToolInvocationAuditInput;
        includeCitations?: boolean;
      } = {},
    ) => {
      const { mcpInvocationAudit } = options;
      // The production Answer store persists this attribution and the privacy
      // egress event in one writer transaction. Keep the route fixture at the
      // same seam so stale-authority tests exercise the real release boundary.
      if (mcpInvocationAudit) await recordMcpToolInvocation(mcpInvocationAudit);
      return {
        response: answerResponse,
        responseJson: JSON.stringify(answerResponse),
      };
    },
  );
  // Mirror the production boundary: a profile is served only when the call
  // opts in with `profiling: true`.
  const answerWithProfile = vi.fn(async (request: unknown) => ({
    response: await answer(),
    profile:
      (request as { profiling?: boolean } | null)?.profiling === true
        ? (options.answerProfile ?? null)
        : null,
  }));
  const getResponse = vi.fn(
    async (
      _taskId: string,
      _ownerId: string,
      _options?: { waitSeconds?: number; signal?: AbortSignal },
    ) => answerResponse,
  );
  const getPendingTask = vi.fn<AnswerService["getPendingTask"]>(() => null);
  const answerService = {
    getPendingTask,
    answer,
    answerWithProfile,
    getResponse,
    getCompletion,
    recordEgress,
  } as unknown as AnswerService;
  const directBoundary = new DirectMcpExecutionBoundary(direct);
  const capture = vi.fn(async (input: CaptureNoteInput, audit?: McpToolInvocationAuditInput) => {
    if (audit) await recordMcpToolInvocation(audit);
    return {
      ...input,
      id: input.id ?? "note-id",
      day: "2026-07-14",
      capturedAt: "2026-07-14T12:00:00.000Z",
      receivedAt: "2026-07-14T12:00:01.000Z",
    };
  });
  const runtime = mountMcpStreamableRoutes(app, {
    notesRuntime: () => ({ capture }) as unknown as OmnesisNotesRuntime,
    directBoundary,
    answerDeps:
      options.answerAvailable === false
        ? { disabledReason: "Injected runtime unavailable." }
        : { answerService },
    isAgentIntegrationDevice:
      options.isAgentIntegrationDevice ?? ((deviceId) => deviceId === DEVICE_IDS[agentAnswerToken]),
    publicAddress: fixedPublicAddress("https://omnesis.test", options.mcpResourceUrls),
    recordMcpToolInvocation,
    recordDirectAuditEvent,
    ...(options.hostCalls ? { hostCalls: options.hostCalls } : {}),
    ...(options.chatApprovals ? { chatApprovals: options.chatApprovals } : {}),
    ...(options.connectionWatches
      ? {
          connectionWatches: () => options.connectionWatches,
          // Only offered, never exercised here unless a test brings a real
          // event log: it has its own tests.
          mcpEvents:
            options.mcpEvents ??
            ({
              db: new Database(":memory:"),
              writer: {},
              transport: {},
              isEnabled: () => options.watchesEnabled ?? true,
              admitVerification: () => true,
            } as never),
        }
      : {}),
  });
  return {
    app,
    runtime,
    answer,
    answerWithProfile,
    getPendingTask,
    getCompletion,
    getResponse,
    recordEgress,
    recordMcpToolInvocation,
    recordDirectAuditEvent,
    capture,
  };
}

/** Client capabilities that declare MCP Events in the published spelling. */
const DECLARES_EVENTS = { extensions: { "io.modelcontextprotocol/events": {} } };
/** The same declaration in the design-sketch spelling ChatGPT uses. */
const DECLARES_EVENTS_SKETCH = { events: {} };

async function connect(
  app: Hono<AppEnv>,
  token: string,
  protocolVersion: "2026-07-28" | "2025-11-25" = "2026-07-28",
  capabilities?: Record<string, unknown>,
  userAgent?: string,
  requestUrl = "https://omnesis.test/mcp",
) {
  const transport = new StreamableHTTPClientTransport(new URL(requestUrl), {
    authProvider: { token: async () => token },
    onInsufficientScope: "throw",
    fetch: (input, init) => {
      const request = new Request(input, init);
      if (userAgent) request.headers.set("User-Agent", userAgent);
      return app.fetch(request);
    },
  });
  const client =
    protocolVersion === "2026-07-28"
      ? new Client(
          { name: "http-route-test", version: "1.0.0" },
          {
            versionNegotiation: { mode: { pin: protocolVersion } },
            defaultCacheTtlMs: 0,
            ...(capabilities ? { capabilities: capabilities as never } : {}),
          },
        )
      : new Client(
          { name: "http-route-test", version: "1.0.0" },
          {
            supportedProtocolVersions: [protocolVersion],
            versionNegotiation: { mode: "legacy" },
            defaultCacheTtlMs: 0,
          },
        );
  try {
    await client.connect(transport);
    return { client, transport };
  } catch (error) {
    await Promise.allSettled([client.close(), transport.close()]);
    throw error;
  }
}

const signInEnded = () =>
  new AnswerStoreError("sign_in_ended", "MCP authority changed before Answer egress.");

describe("gateway-hosted Streamable HTTP MCP", () => {
  it.each(["2025-11-25", "2026-07-28"] as const)(
    "preserves old Direct search fields over MCP %s while exposing additive graph context",
    async (protocolVersion) => {
      const legacyDocument = {
        documentId: "agreement_example",
        sourceType: "files",
        sourceId: "files:example",
        title: "Equipment agreement",
        snippet: "Fictional equipment terms.",
        url: "https://example.org/agreement",
        appUrl: "https://example.org/app/agreement",
      };
      const provenance = {
        summary: "Matching extracted text also appears in an archived copy.",
        copies: [
          { documentId: legacyDocument.documentId, sourceId: legacyDocument.sourceId },
          {
            documentId: "archive_example",
            sourceId: "files:example",
            url: "https://example.org/archive",
          },
        ],
        paths: [],
        truncated: false,
        stopReasons: [],
        modelContext: {
          facts: ["Matching extracted text also appears in [D2]. File bytes may differ."],
          documents: [
            { ref: "D1", documentId: legacyDocument.documentId, sourceId: legacyDocument.sourceId },
            {
              ref: "D2",
              documentId: "archive_example",
              sourceId: "files:example",
              url: "https://example.org/archive",
            },
          ],
          limits: [],
        },
      };
      const canonical: ToolResult = {
        kind: "search.batch",
        items: [
          {
            kind: "search.results",
            query: "equipment",
            durationMs: 2,
            candidates: 4,
            results: [{ ...legacyDocument, provenance }],
          },
        ],
      };
      const direct = new DirectMcpService(
        DIRECT_MCP_TOOL_NAMES.map((name) => ({
          name,
          description: `Canonical ${name}`,
          schema:
            name === "fetch_many"
              ? z.object({ documents: z.array(z.object({ documentId: z.string() })) }).strict()
              : z.object({ value: z.string().optional() }).strict(),
          invoke: async () => canonical,
        })),
        () => Promise.resolve({}),
      );
      const { app, runtime } = appFixture(direct);
      closeables.push(runtime);
      const { client, transport } = await connect(app, directToken, protocolVersion);
      closeables.push(client, transport);
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(
        DIRECT_MCP_TOOL_NAMES,
      );
      const result = await client.callTool({
        name: "search_many",
        arguments: { value: "equipment" },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual(canonical);
      // A pre-provenance reader strips the unknown optional field, while
      // preserving the canonical fields it uses for fetches and citations.
      const oldSearch = z.object({
        kind: z.literal("search.results"),
        query: z.string(),
        durationMs: z.number(),
        candidates: z.number().optional(),
        results: z.array(docRefSchema.omit({ provenance: true })),
      });
      const oldBatch = z.object({ kind: z.literal("search.batch"), items: z.array(oldSearch) });
      const decoded = oldBatch.parse(result.structuredContent);
      expect(decoded.items[0].results).toEqual([legacyDocument]);
      expect(decoded.items[0].candidates).toBe(4);
    },
  );
  const closeables: Array<{ close(): Promise<void> }> = [];
  let previousExperimental: string | undefined;

  beforeEach(() => {
    previousExperimental = process.env.OMNESIS_EXPERIMENTAL;
    process.env.OMNESIS_EXPERIMENTAL = "0";
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.allSettled(closeables.splice(0).map((value) => value.close()));
    if (previousExperimental === undefined) delete process.env.OMNESIS_EXPERIMENTAL;
    else process.env.OMNESIS_EXPERIMENTAL = previousExperimental;
  });

  it("refreshes the same client's Direct catalogue for rapid Lab changes, including instruction-only dependencies", async () => {
    const flags = {
      brain: false,
      tasks: false,
      watches: false,
      recordings: false,
      realtimeCalling: false,
    };
    const direct = service(undefined, [], (id) => flags[id]);
    vi.spyOn(direct, "instructions").mockImplementation(
      async () => `Fictional direct instructions: watches=${flags.watches}`,
    );
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);
    const names = async () =>
      (await client.listTools(undefined, { cacheMode: "refresh" })).tools.map((tool) => tool.name);
    expect(await names()).not.toContain("list_loops");
    flags.brain = true;
    flags.tasks = true;
    expect(await names()).toContain("list_loops");
    flags.tasks = false;
    expect(await names()).not.toContain("list_loops");
    flags.tasks = true;
    expect(await names()).toContain("list_loops");
    // Watches do not change Direct's tool names, but still invalidate cached
    // instructions so additional Lab-dependent guidance cannot stay stale.
    flags.watches = true;
    const fresh = await connect(app, directToken);
    closeables.push(fresh.client, fresh.transport);
    expect(fresh.client.getInstructions()).toContain("watches=true");
  });

  it("rebuilds a suspended Direct catalogue after Lab changes without another request", async () => {
    const flags = {
      brain: true,
      tasks: true,
      watches: false,
      recordings: false,
      realtimeCalling: false,
    };
    const direct = service(undefined, [], (id) => flags[id]);
    let resolveOld!: (instructions: string) => void;
    const instructions = vi
      .spyOn(direct, "instructions")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue("Current fictional task-free Direct instructions.");
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);
    const pending = connect(app, directToken);
    await vi.waitFor(() => expect(instructions).toHaveBeenCalledTimes(1));
    flags.tasks = false;
    resolveOld("Obsolete fictional instructions with task tools.");
    const { client, transport } = await pending;
    closeables.push(client, transport);
    expect(client.getInstructions()).toContain("Current fictional task-free Direct instructions.");
    expect(client.getInstructions()).not.toContain("Obsolete");
    expect(
      (await client.listTools(undefined, { cacheMode: "refresh" })).tools.map((tool) => tool.name),
    ).not.toContain("list_loops");
    expect(instructions).toHaveBeenCalledTimes(2);
  });

  it("keeps a fresh Direct catalogue cached when an older instruction load fails", async () => {
    const flags = {
      brain: false,
      tasks: false,
      watches: false,
      recordings: false,
      realtimeCalling: false,
    };
    const direct = service(undefined, [], (id) => flags[id]);
    let rejectOld!: (error: Error) => void;
    const instructions = vi
      .spyOn(direct, "instructions")
      .mockImplementationOnce(
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectOld = reject;
          }),
      )
      .mockResolvedValue("Current fictional Direct instructions.");
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);
    const stale = connect(app, directToken);
    await vi.waitFor(() => expect(instructions).toHaveBeenCalledTimes(1));
    flags.brain = true;
    flags.tasks = true;
    const fresh = await connect(app, directToken);
    closeables.push(fresh.client, fresh.transport);
    rejectOld(new Error("Fictional old catalogue read failed"));
    const staleConnection = await stale;
    closeables.push(staleConnection.client, staleConnection.transport);
    expect(staleConnection.client.getInstructions()).toContain("currently unavailable");
    expect(
      (await fresh.client.listTools(undefined, { cacheMode: "refresh" })).tools.map(
        (tool) => tool.name,
      ),
    ).toContain("list_loops");
    expect(instructions).toHaveBeenCalledTimes(2);
  });

  it("delegates bounded waiting and records one audited egress per status tool call", async () => {
    const { app, runtime, getResponse, recordEgress, recordMcpToolInvocation } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    const result = await client.callTool({
      name: "get_answer_status",
      arguments: { taskId: "task-test", waitSeconds: 30 },
    });
    expect(result.structuredContent).toMatchObject({ status: "released" });
    expect(getResponse).toHaveBeenCalledTimes(1);
    expect(getResponse).toHaveBeenCalledWith("task-test", expect.any(String), {
      waitSeconds: 30,
      signal: expect.any(AbortSignal),
      onStage: expect.any(Function),
    });
    expect(recordEgress).toHaveBeenCalledTimes(1);
    expect(recordMcpToolInvocation).toHaveBeenCalledTimes(1);
    expect(recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "get_answer_status", requireActiveAuthority: true }),
    );
  });

  it("rechecks authority after a waiting status read before releasing the answer", async () => {
    let active = true;
    let finishRead: (() => void) | undefined;
    let markReadStarted: (() => void) | undefined;
    const readGate = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markReadStarted = resolve;
    });
    const { app, runtime, getResponse, recordMcpToolInvocation } = appFixture(service(), {
      recordMcpToolInvocation: async (input) => {
        if (input.requireActiveAuthority && !active)
          throw new Error("Fictional revoked authority.");
      },
    });
    const originalRead = getResponse.getMockImplementation()!;
    getResponse.mockImplementation(async (...args) => {
      markReadStarted?.();
      await readGate;
      return originalRead(...args);
    });
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    const pending = client.callTool({
      name: "get_answer_status",
      arguments: { taskId: "task-test", waitSeconds: 30 },
    });
    await started;
    active = false;
    finishRead?.();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Fictional released answer.");
    expect(recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ requireActiveAuthority: true }),
    );
    expect(recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ requireActiveAuthority: false }),
    );
  });

  it.each(
    [false, true].flatMap((pendingDeclared) => [
      { pendingDeclared, code: "http_api_error", status: 503 },
      { pendingDeclared, code: "anthropic_api_error", status: 500 },
    ]),
  )(
    "describes a provider outage without changing settled error metadata ($code / pending: $pendingDeclared)",
    async ({ pendingDeclared, code, status }) => {
      const fixture = appFixture();
      closeables.push(fixture.runtime);
      const { client, transport } = await connect(fixture.app, answerToken);
      closeables.push(client, transport);
      fixture.answerWithProfile.mockRejectedValueOnce(
        new AgentError(code, "Fictional private provider diagnostic", {
          status,
          code: "service_overloaded",
        }),
      );
      const result = await client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What is the fictional answer?", requestId: "overload-example" },
        ...(pendingDeclared ? { _meta: { [ANSWER_PENDING_META_KEY]: true } } : {}),
      });
      expect(result.isError).toBe(true);
      expect(result._meta?.[ANSWER_ERROR_META_KEY]).toEqual({
        status: 400,
        code: "BAD_REQUEST",
      });
      expect(JSON.stringify(result)).not.toContain("Fictional private provider diagnostic");
      expect(JSON.stringify(result)).not.toContain("service_overloaded");
      expect(JSON.stringify(result)).not.toContain("Answer capacity");
      expect(result.content).toEqual([
        {
          type: "text",
          text: "Omnesis could not complete this answer because its model provider is unavailable. No answer was released.",
        },
      ]);
      expect(fixture.recordEgress).not.toHaveBeenCalled();
      expect(fixture.answerWithProfile).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    "reports a failed task without changing the status wire shape (%s)",
    async (pendingDeclared) => {
      const fixture = appFixture();
      closeables.push(fixture.runtime);
      const { client, transport } = await connect(fixture.app, answerToken);
      closeables.push(client, transport);
      fixture.getResponse.mockRejectedValueOnce(new AnswerTaskFailedError());
      const result = await client.callTool({
        name: "get_answer_status",
        arguments: { taskId: "task-test" },
        ...(pendingDeclared ? { _meta: { [ANSWER_PENDING_META_KEY]: true } } : {}),
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      expect(result._meta?.[ANSWER_ERROR_META_KEY]).toEqual({ status: 409, code: "CONFLICT" });
      expect(JSON.stringify(result)).toContain("failed without releasing an answer");
      expect(fixture.getPendingTask).not.toHaveBeenCalled();
      expect(fixture.recordEgress).not.toHaveBeenCalled();
      expect(fixture.answerWithProfile).not.toHaveBeenCalled();
    },
  );

  it("keeps actual Answer capacity distinct from a provider outage", async () => {
    const fixture = appFixture();
    closeables.push(fixture.runtime);
    const { client, transport } = await connect(fixture.app, answerToken);
    closeables.push(client, transport);
    fixture.answerWithProfile.mockRejectedValueOnce(new AnswerCapacityError());
    const result = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is fictional?", requestId: "capacity-example" },
    });
    expect(result._meta?.[ANSWER_ERROR_META_KEY]).toEqual({ status: 503, code: "ANSWER_CAPACITY" });
    expect(JSON.stringify(result)).toContain("Answer capacity");
    expect(fixture.recordEgress).not.toHaveBeenCalled();
  });

  it("returns pending while generation is running, with a current-authority audit", async () => {
    const fixture = appFixture();
    closeables.push(fixture.runtime);
    const { client, transport } = await connect(fixture.app, answerToken);
    closeables.push(client, transport);
    fixture.getResponse.mockResolvedValueOnce(null as never);
    fixture.getPendingTask.mockReturnValueOnce({ status: "pending", taskId: "task-test" });
    const pending = await client.callTool({
      name: "get_answer_status",
      arguments: { taskId: "task-test", waitSeconds: 1 },
      _meta: { [ANSWER_PENDING_META_KEY]: true },
    });
    expect(pending.structuredContent).toEqual({ status: "pending", taskId: "task-test" });
    expect(fixture.recordEgress).not.toHaveBeenCalled();
    expect(fixture.getResponse).toHaveBeenCalledWith(
      "task-test",
      expect.any(String),
      expect.objectContaining({ waitSeconds: 1, waitForGeneration: true }),
    );
    expect(fixture.recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "get_answer_status", requireActiveAuthority: true }),
    );
  });

  it.each([
    ["the Answer boundary", () => signInEnded()],
    ["a firing's boundary", () => new TaskExecutionError("fictional.release", signInEnded())],
  ])("says a finished answer is kept when the sign-in ended (%s)", async (_name, failure) => {
    const fixture = appFixture();
    closeables.push(fixture.runtime);
    const { client, transport } = await connect(fixture.app, answerToken);
    closeables.push(client, transport);
    fixture.recordEgress.mockRejectedValueOnce(failure());
    const ask = {
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "outlived-sign-in" },
    };
    const refused = await client.callTool(ask);
    expect(refused.isError).toBe(true);
    expect(refused._meta?.[ANSWER_ERROR_META_KEY]).toEqual({ status: 500, code: "INTERNAL_ERROR" });
    expect(JSON.stringify(refused)).toContain("retry with the same requestId");
    // A connection that was revoked learns neither the answer nor its task.
    expect(JSON.stringify(refused)).not.toContain("Fictional released answer.");
    expect(JSON.stringify(refused)).not.toContain("task-test");
    const collected = await client.callTool(ask);
    expect(collected.structuredContent).toMatchObject({ answer: "Fictional released answer." });
  });

  it("logs where an unexpected Answer failure was raised, never its message, and no cancelled call", async () => {
    const directory = mkdtempSync(join(tmpdir(), "omnesis-answer-log-"));
    const logFile = join(directory, "gateway.log");
    setLogFile(logFile);
    try {
      const fixture = appFixture();
      closeables.push(fixture.runtime);
      const { client, transport } = await connect(fixture.app, answerToken);
      closeables.push(client, transport);
      const ask = (requestId: string) =>
        client.callTool({
          name: "ask_omnesis",
          arguments: { question: "What is the fictional answer?", requestId },
        });

      const cancelled = new Error("the fictional caller left");
      cancelled.name = "AbortError";
      fixture.recordEgress.mockRejectedValueOnce(cancelled);
      expect((await ask("log-cancelled")).isError).toBe(true);
      expect(existsSync(logFile) ? readFileSync(logFile, "utf8") : "").not.toContain(
        "Answer over MCP failed",
      );

      // A message of several lines, one of them shaped like a stack frame.
      fixture.recordEgress.mockRejectedValueOnce(
        new TypeError("bad row\n    at a private place:10:30"),
      );
      const failed = await ask("log-unexpected");
      expect(failed.isError).toBe(true);
      expect(JSON.stringify(failed)).not.toContain("a private place");
      const logged = readFileSync(logFile, "utf8");
      expect(logged).toMatch(/Answer over MCP failed: TypeError at .*mcp-streamable\.test\.ts/);
      expect(logged).not.toContain("bad row");
      expect(logged).not.toContain("a private place");
    } finally {
      setLogFile(null);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not release a pending task receipt when authority changed", async () => {
    const fixture = appFixture(service(), {
      answer: async () => {
        throw new AnswerTaskInProgressError("task-test");
      },
      recordMcpToolInvocation: async (input) => {
        if (input.requireActiveAuthority) throw new AccessAuthorityChangedError();
      },
    });
    closeables.push(fixture.runtime);
    const { client, transport } = await connect(fixture.app, answerToken);
    closeables.push(client, transport);
    const pending = await client.callTool({
      name: "ask_omnesis",
      _meta: { [ANSWER_PENDING_META_KEY]: true },
      arguments: { question: "What is the fictional answer?", requestId: "pending-revoked" },
    });
    expect(pending.isError).toBe(true);
    expect(pending.structuredContent).toBeUndefined();
    expect(JSON.stringify(pending)).not.toContain("task-test");
    expect(fixture.recordEgress).not.toHaveBeenCalled();
  });

  it.each([answerToken, agentAnswerToken])(
    "returns a durable pending receipt before a slow reviewed answer finishes for %s",
    async (token) => {
      const fixture = appFixture();
      closeables.push(fixture.runtime);
      const { client, transport } = await connect(fixture.app, token);
      closeables.push(client, transport);
      let finish!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      const implementation = fixture.answerWithProfile.getMockImplementation()!;
      fixture.answerWithProfile.mockImplementation(async (request) => {
        (request as { onTaskStarted: (taskId: string) => void }).onTaskStarted("task-test");
        started();
        await gate;
        return implementation(request);
      });
      vi.useFakeTimers();
      try {
        const submission = client.callTool({
          name: "ask_omnesis",
          _meta: { [ANSWER_PENDING_META_KEY]: true },
          arguments: { question: "What is the fictional answer?", requestId: "slow-unfiltered" },
        });
        await began;
        await vi.advanceTimersByTimeAsync(30_000);
        const pending = await submission;
        expect(pending.isError).not.toBe(true);
        expect(pending.structuredContent).toEqual({ status: "pending", taskId: "task-test" });
        expect(fixture.recordEgress).not.toHaveBeenCalled();
        expect(fixture.recordMcpToolInvocation).toHaveBeenCalledWith(
          expect.objectContaining({ tool: "ask_omnesis", requireActiveAuthority: true }),
        );
        finish();
        await gate;
        vi.useRealTimers();
        const released = await client.callTool({
          name: "get_answer_status",
          _meta: { [ANSWER_PENDING_META_KEY]: true },
          arguments: { taskId: "task-test", waitSeconds: 1 },
        });
        expect(released.structuredContent).toMatchObject({ status: "released" });
        expect(fixture.recordEgress).toHaveBeenCalledTimes(1);
      } finally {
        finish();
        vi.useRealTimers();
      }
    },
  );

  it.each(
    [answerToken, agentAnswerToken].flatMap((token) =>
      [undefined, false, "true", 1].map((pendingMeta) => ({ token, pendingMeta })),
    ),
  )(
    "keeps the synchronous contract without literal opt-in ($token / $pendingMeta)",
    async ({ token, pendingMeta }) => {
      const fixture = appFixture();
      closeables.push(fixture.runtime);
      const { client, transport } = await connect(fixture.app, token);
      closeables.push(client, transport);
      let finish!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const began = new Promise<void>((resolve) => {
        started = resolve;
      });
      const implementation = fixture.answerWithProfile.getMockImplementation()!;
      let completion: Promise<unknown> | undefined;
      fixture.answerWithProfile.mockImplementation(async (request) => {
        started();
        await gate;
        return implementation(request);
      });
      vi.useFakeTimers();
      try {
        let settled = false;
        const submission = client
          .callTool({
            name: "ask_omnesis",
            ...(pendingMeta === undefined
              ? {}
              : { _meta: { [ANSWER_PENDING_META_KEY]: pendingMeta } }),
            arguments: { question: "What is the fictional answer?", requestId: "legacy-native" },
          })
          .then((result) => {
            settled = true;
            return result;
          });
        completion = submission;
        await began;
        expect(fixture.answerWithProfile.mock.calls[0]![0]).not.toHaveProperty("onTaskStarted");
        await vi.advanceTimersByTimeAsync(30_000);
        expect(settled).toBe(false);
        expect(fixture.recordEgress).not.toHaveBeenCalled();
        finish();
        const reply = (await submission).structuredContent;
        const legacyReleased = z
          .object({
            status: z.literal("released"),
            workflowId: z.string(),
            conversationId: z.string(),
            taskId: z.string(),
            releaseId: z.string(),
            answer: z.string(),
          })
          .strict();
        expect(legacyReleased.safeParse(reply).success).toBe(true);
      } finally {
        finish();
        await completion?.catch(() => undefined);
        vi.useRealTimers();
      }
      fixture.getResponse.mockResolvedValueOnce(null as never);
      const runningStatus = await client.callTool({
        name: "get_answer_status",
        arguments: { taskId: "task-test", waitSeconds: 30 },
        ...(pendingMeta === undefined ? {} : { _meta: { [ANSWER_PENDING_META_KEY]: pendingMeta } }),
      });
      expect(runningStatus.isError).toBe(true);
      expect(runningStatus._meta?.[ANSWER_ERROR_META_KEY]).toMatchObject({ status: 409 });
      expect(fixture.getPendingTask).not.toHaveBeenCalled();
    },
  );

  it("serves Answer with experimental mode disabled and preserves the released result", async () => {
    const { app, runtime, recordEgress, recordMcpToolInvocation } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    expect(client.getProtocolEra()).toBe("modern");
    expect(client.getInstructions()).toBe(ANSWER_MCP_INSTRUCTIONS);
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toEqual(["ask_omnesis", "get_answer_status"]);
    expect(tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "ask_omnesis",
          annotations: expect.objectContaining({
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          }),
        }),
        expect.objectContaining({
          name: "get_answer_status",
          annotations: expect.objectContaining({
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          }),
        }),
      ]),
    );
    const result = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "request-http-test" },
    });
    expect(result.structuredContent).toMatchObject({
      status: "released",
      answer: "Fictional released answer.",
    });
    expect(recordMcpToolInvocation).toHaveBeenCalledWith({
      accessTokenId: `${answerToken}-access`,
      principalId: `${answerToken}-principal`,
      grantId: `${answerToken}-grant`,
      grantRevision: 1,
      credentialId: `${answerToken}-credential`,
      oauthClientId: `${answerToken}-client`,
      capability: "answer",
      tool: "ask_omnesis",
      outcome: "ok",
      requestId: "mcp-http-test",
      sourceMode: "all",
      requireActiveAuthority: true,
    });
    expect(recordEgress).toHaveBeenCalledWith("task-test", expect.any(String), "/mcp", {
      mcpInvocationAudit: expect.objectContaining({
        accessTokenId: `${answerToken}-access`,
        capability: "answer",
        tool: "ask_omnesis",
        requireActiveAuthority: true,
      }),
      // A generic MCP client validates against the output schema, so it
      // receives citations unasked. Its authority is its grant; no device
      // authority rides along.
      includeCitations: true,
    });
  });

  it("returns the timing profile in _meta only when ask_omnesis opts in", async () => {
    const profile = { version: 1, totalWallMs: 7, note: "fictional profile" };
    const { app, runtime, answerWithProfile } = appFixture(service(), {
      answerProfile: profile,
    });
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    const profiled = await client.callTool({
      name: "ask_omnesis",
      arguments: {
        question: "What is the fictional answer?",
        requestId: "request-http-profiled",
        profiling: true,
      },
    });
    expect(profiled.structuredContent).toMatchObject({ status: "released" });
    expect(answerWithProfile).toHaveBeenCalledWith(expect.objectContaining({ profiling: true }));
    expect(
      (profiled._meta as Record<string, unknown> | undefined)?.["dev.omnesis/profile"],
    ).toEqual(profile);

    const plain = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "request-http-plain" },
    });
    expect(plain.structuredContent).toMatchObject({ status: "released" });
    expect(
      (plain._meta as Record<string, unknown> | undefined)?.["dev.omnesis/profile"],
    ).toBeUndefined();
  });

  it.each([
    [
      "Answer",
      answerToken,
      "ask_omnesis",
      { question: "What is the fictional answer?", requestId: "stale-answer-authority" },
    ],
    ["Direct", directToken, "run_sql", { value: "SELECT 1" }],
  ] as const)(
    "fails closed when %s authority changes before egress",
    async (_lane, token, tool, args) => {
      const recordMcpToolInvocation = vi.fn(async (input: McpToolInvocationAuditInput) => {
        if (input.requireActiveAuthority) throw new Error("Fictional stale authority.");
      });
      const { app, runtime } = appFixture(service(), { recordMcpToolInvocation });
      closeables.push(runtime);
      const { client, transport } = await connect(app, token);
      closeables.push(client, transport);

      const result = await client.callTool({ name: tool, arguments: args });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Fictional released answer.");
      expect(JSON.stringify(result)).not.toContain('"ok":true');
      expect(recordMcpToolInvocation).toHaveBeenCalledWith(
        expect.objectContaining({ requireActiveAuthority: true }),
      );
    },
  );

  describe("watch tools and MCP Events for a connection", () => {
    const WATCH_TOOLS = [
      "create_watch",
      "list_watches",
      "get_watch",
      "update_watch",
      "delete_watch",
    ];
    const anyWatchService = {} as unknown as ConnectionWatchService;

    async function toolsAndCapabilities(
      token: string,
      options: Parameters<typeof appFixture>[1] = {},
      declared: Record<string, unknown> | null = DECLARES_EVENTS,
      protocolVersion: "2026-07-28" | "2025-11-25" = "2026-07-28",
      userAgent?: string,
    ) {
      const built = appFixture(service(), options);
      closeables.push(built.runtime);
      const { client, transport } = await connect(
        built.app,
        token,
        protocolVersion,
        declared ?? undefined,
        userAgent,
      );
      closeables.push(client, transport);
      const listed = (await client.listTools()).tools;
      return {
        tools: listed.map((tool) => tool.name),
        inputProperties: Object.fromEntries(
          listed.map((tool) => [
            tool.name,
            Object.keys((tool.inputSchema as { properties?: object }).properties ?? {}),
          ]),
        ),
        capabilities: client.getServerCapabilities() as Record<string, unknown> | undefined,
        instructions: client.getInstructions() ?? "",
      };
    }

    it("offers the watch tools and the Events extension with watches on Answer and the Lab feature", async () => {
      for (const token of [watchesToken, watchesPolicyToken]) {
        const { tools, capabilities, instructions } = await toolsAndCapabilities(token, {
          connectionWatches: anyWatchService,
        });
        expect(tools).toEqual(expect.arrayContaining(["ask_omnesis", ...WATCH_TOOLS]));
        expect(capabilities?.["extensions"]).toEqual({ "io.modelcontextprotocol/events": {} });
        expect(instructions).toContain("create_watch");
      }
    });

    it("accepts the design-sketch declaration ChatGPT uses", async () => {
      const { tools } = await toolsAndCapabilities(
        watchesToken,
        { connectionWatches: anyWatchService },
        DECLARES_EVENTS_SKETCH,
      );
      expect(tools).toEqual(expect.arrayContaining(WATCH_TOOLS));
    });

    it("offers the tools to a client that declares no Events support, and tells it to check for firings", async () => {
      const { tools, capabilities, instructions } = await toolsAndCapabilities(
        watchesToken,
        { connectionWatches: anyWatchService },
        null,
      );
      expect(tools).toEqual(
        expect.arrayContaining(["ask_omnesis", ...WATCH_TOOLS, "check_watch_firings"]),
      );
      expect(capabilities?.["extensions"]).toEqual({ "io.modelcontextprotocol/events": {} });
      expect(instructions).toContain("create_watch");
      expect(instructions).toContain("This client declared no MCP Events support");
      expect(instructions).toContain("check_watch_firings");
      expect(instructions).not.toContain("events/subscribe method, which registers a webhook");
      expect(instructions).not.toContain("Watches access is granted but currently unavailable");
    });

    it("offers the tools to ChatGPT, which delivers Events without declaring them, by its User-Agent", async () => {
      for (const userAgent of ["openai-mcp/1.0.0", "openai-mcp/1.0.0 (Codex)"]) {
        const { tools } = await toolsAndCapabilities(
          watchesToken,
          { connectionWatches: anyWatchService },
          null,
          "2026-07-28",
          userAgent,
        );
        expect(tools).toEqual(expect.arrayContaining(WATCH_TOOLS));
        const { instructions } = await toolsAndCapabilities(
          watchesToken,
          { connectionWatches: anyWatchService },
          null,
          "2026-07-28",
          userAgent,
        );
        expect(instructions).toContain("events/subscribe method, which registers a webhook");
      }
    });

    it("offers the tools to the claude-code client, whose plugin holds a push stream, by its User-Agent", async () => {
      const { tools } = await toolsAndCapabilities(
        watchesToken,
        { connectionWatches: anyWatchService },
        null,
        "2026-07-28",
        "claude-code/2.1.334 (external, cli)",
      );
      expect(tools).toEqual(expect.arrayContaining([...WATCH_TOOLS, "get_watch_ticket"]));
    });

    it("offers get_watch_ticket and check_watch_firings to every client with watches", async () => {
      for (const declared of [DECLARES_EVENTS, null]) {
        const { tools, instructions } = await toolsAndCapabilities(
          watchesToken,
          { connectionWatches: anyWatchService },
          declared,
        );
        expect(tools).toEqual(
          expect.arrayContaining([...WATCH_TOOLS, "get_watch_ticket", "check_watch_firings"]),
        );
        // Only the plugin's session is told that its plugin follows each watch.
        expect(instructions).not.toContain("the plugin follows its lifecycle");
      }
    });

    it.each([
      { requestUrl: "https://omnesis.test/mcp", resource: "https://omnesis.test/mcp" },
      {
        requestUrl: "https://omnesis.test/mcp?tenant=fictional",
        resource: "https://omnesis.test/mcp?tenant=fictional",
      },
      { requestUrl: "https://unconfigured.example.org/mcp", resource: null },
    ])(
      "binds an issued ticket to configured request resource $requestUrl",
      async ({ requestUrl, resource }) => {
        const asked: Array<{ grantId: string; watchId: string }> = [];
        const built = appFixture(service(), {
          connectionWatches: {
            issueTicket: async (caller: { grantId: string }, watchId: string) => {
              asked.push({ grantId: caller.grantId, watchId });
              return { watchId, ticket: `omtk_${"c".repeat(43)}`, cursor: "c1_1_fictional" };
            },
          } as unknown as ConnectionWatchService,
        });
        closeables.push(built.runtime);
        const { client, transport } = await connect(
          built.app,
          watchesToken,
          "2026-07-28",
          undefined,
          "claude-code/2.1.334 (external, cli)",
          requestUrl,
        );
        closeables.push(client, transport);
        const result = await client.callTool({
          name: "get_watch_ticket",
          arguments: { watchId: "watch-7" },
        });
        if (resource === null) {
          expect(result.isError).toBe(true);
          expect(asked).toEqual([]);
          return;
        }
        expect(result.isError, JSON.stringify(result)).not.toBe(true);
        expect(asked).toEqual([{ grantId: expect.any(String), watchId: "watch-7" }]);
        expect(result.structuredContent).toEqual({
          watchId: "watch-7",
          ticket: `omtk_${"c".repeat(43)}`,
          cursor: "c1_1_fictional",
          event: "omnesis.watch.fired",
          resource,
        });
        expect(built.recordMcpToolInvocation).toHaveBeenCalledWith(
          expect.objectContaining({ tool: "get_watch_ticket", subject: { watchId: "watch-7" } }),
        );
      },
    );

    it("does not treat an unknown User-Agent as able to receive Events: it checks for firings", async () => {
      const { tools, instructions } = await toolsAndCapabilities(
        watchesToken,
        { connectionWatches: anyWatchService },
        null,
        "2026-07-28",
        "example-agent/2.0 (mentions openai-mcp/1.0)",
      );
      expect(tools).toEqual(expect.arrayContaining([...WATCH_TOOLS, "check_watch_firings"]));
      expect(instructions).toContain("This client declared no MCP Events support");
    });

    it("offers the tools to a client on an older revision, which cannot declare per request, as one that checks", async () => {
      const { tools, instructions } = await toolsAndCapabilities(
        watchesToken,
        { connectionWatches: anyWatchService },
        DECLARES_EVENTS,
        "2025-11-25",
      );
      expect(tools).toEqual(expect.arrayContaining([...WATCH_TOOLS, "check_watch_firings"]));
      expect(instructions).toContain("This client declared no MCP Events support");
    });

    it("offers create_watch's target and the agent-host guidance only to a connection bound to an agent host", async () => {
      const plain = await toolsAndCapabilities(watchesToken, {
        connectionWatches: anyWatchService,
      });
      expect(plain.inputProperties["create_watch"]).not.toContain("target");
      expect(plain.instructions).not.toContain("target.thread");
      expect(plain.instructions).not.toContain("agent host");
      const bound = await toolsAndCapabilities(watchesToken, {
        connectionWatches: anyWatchService,
        hostCalls: { authorize: async () => ({ kind: "unidentified" }) },
      });
      expect(bound.inputProperties["create_watch"]).toContain("target");
      expect(bound.instructions).toContain("pass target.thread with create_watch");
    });

    it("offers instructions and prefer on create_watch and update_watch only with the Lab feature", async () => {
      const on = await toolsAndCapabilities(watchesToken, { connectionWatches: anyWatchService });
      expect(on.inputProperties["create_watch"]).toEqual(
        expect.arrayContaining(["instructions", "prefer"]),
      );
      expect(on.inputProperties["update_watch"]).toEqual(
        expect.arrayContaining(["paused", "instructions", "prefer"]),
      );
      const off = await toolsAndCapabilities(watchesToken, {
        connectionWatches: anyWatchService,
        watchesEnabled: false,
      });
      for (const properties of Object.values(off.inputProperties)) {
        expect(properties).not.toContain("instructions");
        expect(properties).not.toContain("prefer");
      }
    });

    it("offers neither while the Lab feature is off, and says Watches is unavailable", async () => {
      const { tools, capabilities, instructions } = await toolsAndCapabilities(watchesToken, {
        connectionWatches: anyWatchService,
        watchesEnabled: false,
      });
      expect(tools).not.toEqual(expect.arrayContaining(["create_watch"]));
      expect(capabilities?.["extensions"]).toBeUndefined();
      expect(instructions).toContain("Watches access is granted but currently unavailable");
    });

    it("serves ask_omnesis without firingId or watch to a connection that cannot ask about firings", async () => {
      // The base tool, registered alone: what a connection without Watches
      // has always been served.
      const reference = new McpServer({ name: "reference", version: "1" });
      reference.registerTool(
        "ask_omnesis",
        { inputSchema: askOmnesisInputSchema, outputSchema: answerOutputSchema },
        async () => ({ content: [] }),
      );
      const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
      await reference.connect(serverSide);
      const referenceClient = new Client({ name: "reference", version: "1" });
      await referenceClient.connect(clientSide);
      closeables.push(referenceClient, reference);
      const base = (await referenceClient.listTools()).tools[0]!;

      async function askOmnesis(token: string, options: Parameters<typeof appFixture>[1]) {
        const built = appFixture(service(), options);
        closeables.push(built.runtime);
        const { client, transport } = await connect(
          built.app,
          token,
          "2026-07-28",
          DECLARES_EVENTS,
        );
        closeables.push(client, transport);
        const tool = (await client.listTools()).tools.find((each) => each.name === "ask_omnesis")!;
        return { tool, client, answer: built.answer };
      }

      const without = [
        await askOmnesis(answerToken, {}),
        await askOmnesis(watchesToken, {
          connectionWatches: anyWatchService,
          watchesEnabled: false,
        }),
      ];
      for (const { tool, client, answer } of without) {
        expect(tool.inputSchema).toStrictEqual(base.inputSchema);
        expect(tool.outputSchema).toStrictEqual(base.outputSchema);
        expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain("firingId");
        // An argument the tool does not declare is refused before any run.
        const refused = await client.callTool({
          name: "ask_omnesis",
          arguments: { question: "What landed?", requestId: "k", firingId: "sf-any" },
        });
        expect(refused.isError).toBe(true);
        expect(answer).not.toHaveBeenCalled();
      }

      const { tool: withFirings } = await askOmnesis(watchesToken, {
        connectionWatches: anyWatchService,
      });
      expect(Object.keys(withFirings.inputSchema.properties ?? {})).toContain("firingId");
      expect(JSON.stringify(withFirings.outputSchema)).toContain('"watch"');
    });

    it("offers neither when Answer cannot run, since a firing is only explained by Answer", async () => {
      const { tools, capabilities } = await toolsAndCapabilities(watchesToken, {
        connectionWatches: anyWatchService,
        answerAvailable: false,
      });
      expect(tools).not.toEqual(expect.arrayContaining(["create_watch"]));
      expect(capabilities?.["extensions"]).toBeUndefined();
    });

    it("refuses an event subscription a bound connection's host sent without an identity, as it refuses a tool call", async () => {
      const built = appFixture(service(), {
        connectionWatches: anyWatchService,
        hostCalls: { authorize: async () => ({ kind: "unidentified" }) },
      });
      closeables.push(built.runtime);
      const send = async (method: string, params: Record<string, unknown>) => {
        const response = await built.app.request("https://omnesis.test/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${watchesToken}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": method,
            ...(typeof params["name"] === "string" ? { "Mcp-Name": params["name"] } : {}),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { name: "fixture-host", version: "1" },
                "io.modelcontextprotocol/clientCapabilities": DECLARES_EVENTS,
              },
            },
          }),
        });
        const text = await response.text();
        const line = text.split("\n").find((entry) => entry.startsWith("data:"));
        return JSON.parse(line ? line.slice(5) : text) as {
          result?: Record<string, unknown>;
          error?: { code: number; message: string };
        };
      };

      const refusal =
        "This connection is bound to an agent host, so every tool call needs the host's identity assertion.";
      const subscribed = await send("events/subscribe", {
        name: "omnesis.watch.fired",
        arguments: {},
        delivery: { mode: "webhook", url: "https://agents.example.com/hook" },
      });
      expect(subscribed.error).toMatchObject({ code: -32024, message: refusal });
      const unsubscribed = await send("events/unsubscribe", {
        name: "omnesis.watch.fired",
        arguments: {},
        delivery: { mode: "webhook", url: "https://agents.example.com/hook" },
      });
      expect(unsubscribed.error).toMatchObject({ code: -32024, message: refusal });
      // The refusal is on the access ledger like a refused tool call.
      expect(built.recordMcpToolInvocation).toHaveBeenCalledWith(
        expect.objectContaining({ tool: "events/subscribe", outcome: "refused" }),
      );
      // Naming the event types, like listing tools, needs no identity.
      expect((await send("events/list", {})).result?.["events"]).toHaveLength(1);
    });

    it("offers neither to a connection whose Answer rule has watches off", async () => {
      const { tools, capabilities } = await toolsAndCapabilities(answerToken, {
        connectionWatches: anyWatchService,
      });
      expect(tools).not.toEqual(expect.arrayContaining(["create_watch"]));
      expect(capabilities?.["extensions"]).toBeUndefined();
    });
  });

  describe("a delivery ticket", () => {
    let db: Db;
    let watchesOn: boolean;
    let watchStands: boolean;
    let token: string;

    beforeEach(() => {
      db = new Database(":memory:");
      runSchemaSetup(db);
      db.prepare(
        "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('principal-t', 'events-agent', 'interactive', 0, 0)",
      ).run();
      db.prepare(
        "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES ('grant-t', 'principal-t', 'Northstar', 0, 0)",
      ).run();
      db.prepare(
        `INSERT INTO access_grant_capabilities
           (grant_id, capability, source_mode, source_ids, release_mode, policy_family_id, watches)
         VALUES ('grant-t', 'answer', 'all', '[]', 'unreviewed', NULL, 'ask')`,
      ).run();
      watchesOn = true;
      watchStands = true;
      token = issueEventTicket(db, {
        grantId: "grant-t",
        watchId: "watch-1",
        agent: null,
        now: Date.now(),
      }).token;
    });
    afterEach(() => db.close());

    function built() {
      const fixture = appFixture(service(), {
        connectionWatches: {
          keepsStandingWatch: (_keeper: unknown, watchId: string) =>
            watchStands && watchId === "watch-1",
        } as unknown as ConnectionWatchService,
        mcpEvents: {
          db,
          writer: {
            openMcpEventStream: async (input) => openEventStream(db, input),
            closeMcpEventStream: async (input) => closeEventStream(db, input),
            recordMcpStreamDeliveries: async (input) => recordStreamDeliveries(db, input),
            revokeMcpEventTickets: async (input) => revokeEventTickets(db, input),
          } as never,
          transport: {} as never,
          isEnabled: () => watchesOn,
          admitVerification: () => true,
          streamTiming: {
            pollMs: 10,
            recheckMs: 10,
            defaultHeartbeatMs: 1_000,
            minHeartbeatMs: 1_000,
            maxHeartbeatMs: 1_000,
          },
        },
      });
      closeables.push(fixture.runtime);
      return fixture;
    }

    /** One request with the ticket, read until its first message. */
    async function send(
      app: Hono<AppEnv>,
      method: string,
      params: Record<string, unknown>,
      bearer = token,
    ): Promise<{ status: number; first: Record<string, unknown> | null }> {
      const abort = new AbortController();
      const response = await app.request("https://omnesis.test/mcp", {
        method: "POST",
        signal: abort.signal,
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": method,
          ...(typeof params["name"] === "string" ? { "Mcp-Name": params["name"] } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientInfo": { name: "omnesis-plugin", version: "1" },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      });
      if (!response.headers.get("content-type")?.includes("text/event-stream")) {
        return {
          status: response.status,
          first: (await response.json()) as Record<string, unknown>,
        };
      }
      const reader = response.body!.getReader();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
        const line = text.split("\n").find((entry) => entry.startsWith("data:"));
        if (line && text.includes("\n\n")) {
          abort.abort();
          await reader.cancel().catch(() => {});
          return { status: response.status, first: JSON.parse(line.slice(5)) };
        }
      }
      return { status: response.status, first: null };
    }

    it("opens events/stream for its own watch", async () => {
      const { first } = await send(built().app, "events/stream", {
        name: "omnesis.watch.fired",
      });
      expect(first).toMatchObject({ method: "notifications/events/active" });
    });

    it("cannot receive another watch, call a tool or ask anything", async () => {
      const { app } = built();
      const other = await send(app, "events/stream", {
        name: "omnesis.watch.fired",
        arguments: { watchId: "watch-2" },
      });
      expect(other.first).toMatchObject({ error: { code: -32024 } });
      for (const [method, params] of [
        ["tools/list", {}],
        ["tools/call", { name: "ask_omnesis", arguments: { question: "Anything new?" } }],
        ["events/subscribe", { name: "omnesis.watch.fired" }],
      ] as const) {
        const reply = await send(app, method, params);
        expect(reply.first?.["error"], method).toBeDefined();
        expect(reply.first?.["result"], method).toBeUndefined();
      }
    });

    it("is refused once revoked, unknown, or while Watches is off", async () => {
      const { app } = built();
      watchesOn = false;
      expect((await send(app, "events/stream", { name: "omnesis.watch.fired" })).status).toBe(403);
      watchesOn = true;
      revokeEventTickets(db, { scope: { kind: "all" }, reason: "watches_off", now: Date.now() });
      expect((await send(app, "events/stream", { name: "omnesis.watch.fired" })).status).toBe(401);
      expect(
        (
          await send(
            app,
            "events/stream",
            { name: "omnesis.watch.fired" },
            `omtk_${"b".repeat(43)}`,
          )
        ).status,
      ).toBe(401);
    });

    it("answers not found once its watch has ended, and is then revoked", async () => {
      const { app } = built();
      watchStands = false;
      const { first } = await send(app, "events/stream", { name: "omnesis.watch.fired" });
      expect(first).toMatchObject({ error: { code: -32023 } });
      expect(db.prepare("SELECT revoked_reason FROM mcp_event_tickets").all()).toEqual([
        { revoked_reason: "watch_ended" },
      ]);
      expect((await send(app, "events/stream", { name: "omnesis.watch.fired" })).status).toBe(401);
    });

    it("is refused once its connection is revoked", async () => {
      const { app } = built();
      db.prepare("UPDATE access_grants SET revoked_at = 1 WHERE id = 'grant-t'").run();
      const { first } = await send(app, "events/stream", { name: "omnesis.watch.fired" });
      expect(first).toMatchObject({ error: { code: -32024 } });
    });
  });

  describe("an Answer about a connection's watch firing", () => {
    const authority = {
      ownerId: "access-grant:watches-token-grant",
      workflowId: "wf-firing",
      watchId: "watch-fictional",
      evidence: {
        kind: "observation" as const,
        firingEvidence: {
          kind: "watch-v2" as const,
          conditionSummary: "A fictional readout lands.",
          firedAt: 1,
        },
      },
    };
    const releasedFiringAnswer = {
      status: "released",
      workflowId: "wf-firing",
      conversationId: "conv-firing",
      taskId: "task-test",
      releaseId: "rel-firing",
      answer: "Fictional firing answer.",
    } as const;

    function watches(overrides: Partial<Record<keyof ConnectionWatchService, unknown>> = {}) {
      return {
        prepareFiringAnswer: vi.fn((_caller: unknown, firingId: string) => {
          if (firingId !== "sf-mine") {
            throw new ConnectionWatchError("not_found", "No such firing.");
          }
          return { ...authority, answerEvidence: authority.evidence.firingEvidence };
        }),
        conversationInWorkflow: vi.fn(
          (conversationId: string, workflowId: string) =>
            conversationId === "conv-firing" && workflowId === "wf-firing",
        ),
        firingTask: vi.fn((_caller: unknown, taskId: string) =>
          taskId === "task-firing" ? { firingId: "sf-mine", ownerId: authority.ownerId } : null,
        ),
        finalizeFiringAnswerEgress: vi.fn(async () => ({
          response: releasedFiringAnswer,
          responseJson: JSON.stringify(releasedFiringAnswer),
        })),
        firingWatchContext: vi.fn((watchId: string) => ({
          watchId,
          label: "Readout",
          purpose: "Keep the fictional ledger current.",
          instructions: "Add the readout to the ledger and post a summary.",
          prefer: "fresh_run" as const,
        })),
        ...overrides,
      };
    }

    async function fixture(connection: ReturnType<typeof watches>) {
      const built = appFixture(service(), {
        connectionWatches: connection as unknown as ConnectionWatchService,
      });
      closeables.push(built.runtime);
      const { client, transport } = await connect(
        built.app,
        watchesToken,
        "2026-07-28",
        DECLARES_EVENTS,
      );
      closeables.push(client, transport);
      return { ...built, client };
    }

    it("keeps the particular message inside the reviewed Answer boundary", async () => {
      const answerEvidence = {
        kind: "documents",
        documentIds: ["d1"],
        firedAt: 1234,
        conditionSummary: "An update",
        matchedItems: [
          {
            docId: "d1",
            at: "2027-01-01T00:00:00Z",
            author: "Jamie",
            excerpt: "Private rehearsal update.",
          },
        ],
      };
      const connection = watches({
        prepareFiringAnswer: vi.fn(async () => ({ ...authority, answerEvidence })),
      });
      const { client, answerWithProfile } = await fixture(connection);
      const result = await client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What landed?", requestId: "item-query", firingId: "sf-mine" },
      });
      expect(
        (answerWithProfile.mock.calls[0] as unknown as [Record<string, unknown>])[0],
      ).toMatchObject({ firingEvidence: answerEvidence });
      expect(result.structuredContent).toMatchObject({ answer: "Fictional firing answer." });
      expect(JSON.stringify(result)).not.toContain("Private rehearsal update.");
    });

    it("runs in the firing's workflow under its owner, and releases through the firing's boundary", async () => {
      const connection = watches();
      const { client, answerWithProfile, recordEgress } = await fixture(connection);

      const first = await client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What landed?", requestId: "client-key-1", firingId: "sf-mine" },
      });
      const repeat = await client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What landed?", requestId: "client-key-2", firingId: "sf-mine" },
      });

      expect(first.structuredContent).toMatchObject({
        answer: "Fictional firing answer.",
        // The watch's approved words come back with the answer, for a fresh run.
        watch: {
          watchId: "watch-fictional",
          label: "Readout",
          instructions: "Add the readout to the ledger and post a summary.",
          prefer: "fresh_run",
        },
      });
      expect(JSON.stringify(first.content)).toContain(
        "Add the readout to the ledger and post a summary.",
      );
      expect(connection.firingWatchContext).toHaveBeenCalledWith("watch-fictional");
      expect(repeat.structuredContent).toMatchObject({ answer: "Fictional firing answer." });
      expect(answerWithProfile).toHaveBeenCalledTimes(2);
      const [request] = answerWithProfile.mock.calls[0] as unknown as [Record<string, unknown>];
      const [again] = answerWithProfile.mock.calls[1] as unknown as [Record<string, unknown>];
      expect(request).toMatchObject({
        ownerId: authority.ownerId,
        workflowId: authority.workflowId,
        subscriptionFiringId: "sf-mine",
        firingEvidence: authority.evidence.firingEvidence,
      });
      // The client's key is not the firing ask's identity, so a repeat collapses.
      expect(request.clientRequestId).toMatch(/^subscription_/);
      expect(again.clientRequestId).toBe(request.clientRequestId);
      expect(recordEgress).not.toHaveBeenCalled();
      expect(connection.finalizeFiringAnswerEgress).toHaveBeenCalledWith(
        expect.objectContaining({ grantId: "watches-token-grant" }),
        expect.objectContaining({
          firingId: "sf-mine",
          taskId: "task-test",
          mcpInvocationAudit: expect.objectContaining({
            tool: "ask_omnesis",
            requireActiveAuthority: true,
          }),
        }),
      );
    });

    it("is not found for a firing this connection does not own", async () => {
      const connection = watches();
      const { client, answerWithProfile } = await fixture(connection);

      const result = await client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What landed?", requestId: "client-key", firingId: "sf-theirs" },
      });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('"status":404');
      expect(answerWithProfile).not.toHaveBeenCalled();
      // A caller the firing's authority refuses never reads the watch's instructions.
      expect(connection.firingWatchContext).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain("ledger");
    });

    it("refuses a workflow or conversation that is not the firing's own", async () => {
      const { client, answerWithProfile } = await fixture(watches());

      for (const extra of [{ workflowId: "wf-elsewhere" }, { conversationId: "conv-elsewhere" }]) {
        const result = await client.callTool({
          name: "ask_omnesis",
          arguments: { question: "What landed?", requestId: "k", firingId: "sf-mine", ...extra },
        });
        expect(result.isError).toBe(true);
      }
      expect(answerWithProfile).not.toHaveBeenCalled();
    });

    it("keeps the answer in when access is withdrawn before it is released", async () => {
      const connection = watches({
        finalizeFiringAnswerEgress: vi.fn(async () => {
          throw new ConnectionWatchError(
            "unavailable",
            "This firing can no longer be asked about.",
          );
        }),
      });
      const { client } = await fixture(connection);

      const result = await client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What landed?", requestId: "k", firingId: "sf-mine" },
      });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Fictional firing answer.");
      expect(JSON.stringify(result)).not.toContain("Fictional released answer.");
    });

    it("reads a firing-bound task's status under the firing's owner and boundary", async () => {
      const connection = watches();
      const { client, getResponse, recordEgress } = await fixture(connection);

      const result = await client.callTool({
        name: "get_answer_status",
        arguments: { taskId: "task-firing" },
      });

      expect(result.structuredContent).toMatchObject({ answer: "Fictional firing answer." });
      expect(getResponse).toHaveBeenCalledWith("task-firing", authority.ownerId);
      expect(recordEgress).not.toHaveBeenCalled();
      expect(connection.finalizeFiringAnswerEgress).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ firingId: "sf-mine", taskId: "task-firing" }),
      );
    });
  });
  it.each(["audit", "transcript"] as const)(
    "checks filtered Direct provenance after the final asynchronous %s write",
    async (stage) => {
      let current = true;
      const assertCurrent = vi.fn(() => {
        if (!current) throw new Error("Invented native facts changed.");
      });
      const invoke = vi.fn(() =>
        Promise.resolve({
          kind: "structured" as const,
          resultType: "test.result",
          data: { ok: true },
        }),
      );
      const handle: ToolHandle = {
        name: "search_many",
        description: "Invented scoped read",
        schema: z.object({ value: z.string() }),
        invoke,
      };
      const direct = service(
        () => [handle],
        [],
        undefined,
        () => ({
          observer: { recordDocuments() {}, markComplete() {} },
          assertCurrent,
        }),
      );
      const mutate = async () => {
        await Promise.resolve();
        current = false;
      };
      const { app, runtime } = appFixture(direct, {
        ...(stage === "audit"
          ? { recordMcpToolInvocation: mutate }
          : { recordDirectAuditEvent: mutate }),
      });
      closeables.push(runtime);
      const { client, transport } = await connect(app, scopedDirectToken);
      closeables.push(client, transport);
      const result = await client.callTool({
        name: "search_many",
        arguments: { value: "Invented query" },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain('"ok":true');
      expect(invoke).toHaveBeenCalledOnce();
      expect(assertCurrent).toHaveBeenCalledOnce();
    },
  );

  it("records a Direct transcript with grouping keys stripped from tool args", async () => {
    const { app, runtime, recordDirectAuditEvent } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);

    const result = await client.callTool({
      name: "run_sql",
      arguments: { value: "SELECT 1", conversationId: "conv_fictional" },
    });

    expect(result.isError).toBeFalsy();
    expect(recordDirectAuditEvent).toHaveBeenCalledOnce();
    expect(recordDirectAuditEvent).toHaveBeenCalledWith({
      ownerId: `principal:${directToken}-principal`,
      principalId: `${directToken}-principal`,
      credentialId: `${directToken}-credential`,
      grantId: `${directToken}-grant`,
      conversationId: "conv_fictional",
      tool: "run_sql",
      outcome: "ok",
      requestId: "mcp-http-test",
      args: { value: "SELECT 1" },
      result: { kind: "structured", resultType: "test.result", data: { ok: true } },
      now: expect.any(Number),
    });
  });

  it("records refused Direct outcomes without failing the protocol envelope", async () => {
    const refusing = new DirectMcpService(
      DIRECT_MCP_TOOL_NAMES.map((name) => ({
        name,
        description: `Canonical ${name}`,
        schema:
          name === "fetch_many"
            ? z.object({ documents: z.array(z.object({ documentId: z.string() })) }).strict()
            : z.object({ value: z.string().optional() }).strict(),
        invoke: async () => ({
          kind: "error",
          code: "fictional_refusal",
          message: "Fictional refusal.",
        }),
      })),
      () => Promise.resolve({}),
    );
    const { app, runtime, recordDirectAuditEvent } = appFixture(refusing);
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);

    const result = await client.callTool({ name: "run_sql", arguments: { value: "SELECT 1" } });

    expect(JSON.stringify(result)).toContain("tool_failed");
    expect(recordDirectAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "run_sql", outcome: "refused" }),
    );
  });

  it("keeps serving Direct reads when the transcript writer is down", async () => {
    const { app, runtime, recordDirectAuditEvent } = appFixture(service(), {
      recordDirectAuditEvent: async () => {
        throw new Error("Fictional transcript outage.");
      },
    });
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);

    const result = await client.callTool({ name: "run_sql", arguments: { value: "SELECT 1" } });

    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result)).toContain('"ok":true');
    expect(recordDirectAuditEvent).toHaveBeenCalledOnce();
  });

  it("binds private native metadata only for an authenticated agent integration", async () => {
    const auditDb = new Database(":memory:") as unknown as Db;
    auditDb.pragma("foreign_keys = ON");
    runSchemaSetup(auditDb);
    const { app, runtime, answerWithProfile, recordMcpToolInvocation } = appFixture(service(), {
      recordMcpToolInvocation: async (input) => {
        recordMcpToolInvocationAudit(auditDb, input);
      },
    });
    closeables.push(runtime);
    const ordinary = await connect(app, answerToken);
    closeables.push(ordinary.client, ordinary.transport);
    const refused = await ordinary.client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "ordinary-route" },
      _meta: { "dev.omnesis/nativeConversationId": "native_fictional" },
    });
    expect(refused.isError).toBe(true);
    expect(answerWithProfile).not.toHaveBeenCalled();
    expect(recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ capability: "answer", outcome: "refused" }),
    );
    const refusedAudit = auditDb
      .prepare("SELECT detail FROM access_audit_events WHERE event_type = 'mcp-tool-invoked'")
      .get() as { detail: string };
    expect(JSON.parse(refusedAudit.detail)).toMatchObject({
      capability: "answer",
      tool: "ask_omnesis",
      outcome: "refused",
    });

    const integration = await connect(app, agentAnswerToken);
    closeables.push(integration.client, integration.transport);
    const released = await integration.client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "native-route" },
      _meta: { "dev.omnesis/nativeConversationId": "native_fictional" },
    });
    expect(released.isError).not.toBe(true);
    expect(answerWithProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        completionRoute: {
          integrationDeviceId: DEVICE_IDS[agentAnswerToken],
          nativeConversationId: "native_fictional",
        },
      }),
    );
    auditDb.close();
  });

  it("gives a bound integration citations only once it declares it accepts them", async () => {
    const { app, runtime, recordEgress } = appFixture(service());
    closeables.push(runtime);
    const integration = await connect(app, agentAnswerToken);
    closeables.push(integration.client, integration.transport);

    await integration.client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "undeclared" },
    });
    expect(recordEgress.mock.calls.at(-1)?.[3]).not.toHaveProperty("includeCitations");

    await integration.client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "declared" },
      _meta: { "dev.omnesis/answerCitations": true },
    });
    expect(recordEgress.mock.calls.at(-1)?.[3]).toMatchObject({ includeCitations: true });

    await integration.client.callTool({
      name: "get_answer_status",
      arguments: { taskId: "task-test" },
      _meta: { "dev.omnesis/answerCitations": true },
    });
    expect(recordEgress.mock.calls.at(-1)?.[3]).toMatchObject({ includeCitations: true });
  });

  it("refuses native completion routing after the operational device is revoked", async () => {
    const { app, runtime, answerWithProfile } = appFixture(service(), {
      isAgentIntegrationDevice: () => false,
    });
    closeables.push(runtime);
    const integration = await connect(app, agentAnswerToken);
    closeables.push(integration.client, integration.transport);
    const refused = await integration.client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "revoked-route" },
      _meta: { "dev.omnesis/nativeConversationId": "native_fictional" },
    });
    expect(refused.isError).toBe(true);
    expect(answerWithProfile).not.toHaveBeenCalled();
  });

  it("rejects a one-task operational completion bearer at the principal-only MCP boundary", async () => {
    const { app, runtime, getCompletion, recordMcpToolInvocation } = appFixture();
    closeables.push(runtime);
    await expect(connect(app, completionToken)).rejects.toThrow();
    expect(getCompletion).not.toHaveBeenCalled();
    expect(recordMcpToolInvocation).not.toHaveBeenCalled();
  });

  it("rejects a completion credential combined with broader authority", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);
    await expect(connect(app, mixedCompletionToken)).rejects.toThrow();
  });

  it("refuses excessive nested tool inputs within the HTTP byte limit before invocation", async () => {
    const invoke = vi.fn(async (): Promise<ToolResult> => ({
      kind: "structured",
      resultType: "test.result",
      data: { ok: true },
    }));
    const direct = service(undefined, [
      {
        name: "search_many",
        description: "Search fictional numeric values",
        schema: z.object({ values: z.array(z.number()) }).strict(),
        invoke,
      },
    ]);
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);
    const oversized = { values: Array.from({ length: 10_001 }, () => 0) };
    expect(JSON.stringify(oversized).length).toBeLessThan(64 * 1024);
    const refused = await client.callTool({ name: "search_many", arguments: oversized });
    expect(refused.isError).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    const accepted = await client.callTool({ name: "search_many", arguments: { values: [1] } });
    expect(accepted.isError).not.toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it.each(["2025-11-25", "2026-07-28"] as const)(
    "isolates concurrent repeated requests from different principals over MCP %s",
    async (protocolVersion) => {
      const { app, runtime } = appFixture();
      closeables.push(runtime);
      const [all, restricted] = await Promise.all([
        connect(app, directToken, protocolVersion),
        connect(app, restrictedDirectToken, protocolVersion),
      ]);
      closeables.push(all.client, all.transport, restricted.client, restricted.transport);
      for (let round = 0; round < 2; round++) {
        const [allTools, restrictedTools] = await Promise.all([
          all.client.listTools(),
          restricted.client.listTools(),
        ]);
        expect(allTools.tools.map((tool) => tool.name)).toEqual(DIRECT_MCP_TOOL_NAMES);
        expect(restrictedTools.tools.map((tool) => tool.name)).toEqual([
          "search_many",
          "fetch_many",
          "lookup_document_by_url",
          "run_sql",
          "list_tables",
          "list_sources",
        ]);
        expect(all.client.getInstructions()).not.toContain(
          "restricted to selected source instances",
        );
        expect(restricted.client.getInstructions()).toContain(
          "restricted to selected source instances",
        );
      }
    },
  );

  it("serves Direct with experimental mode disabled", async () => {
    const { app, runtime, recordMcpToolInvocation } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(
      DIRECT_MCP_TOOL_NAMES,
    );
    const result = await client.callTool({ name: "run_sql", arguments: { value: "SELECT 1" } });
    expect(result.structuredContent).toMatchObject({ kind: "structured", data: { ok: true } });
    expect(recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({
        principalId: `${directToken}-principal`,
        capability: "direct",
        tool: "run_sql",
        outcome: "ok",
        sourceMode: "all",
      }),
    );
  });

  it("advertises only the pre-filterable tool subset to a restricted Direct grant", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, restrictedDirectToken);
    closeables.push(client, transport);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "search_many",
      "fetch_many",
      "lookup_document_by_url",
      "run_sql",
      "list_tables",
      "list_sources",
    ]);
    expect(client.getInstructions()).toContain("restricted to selected source instances");
    expect(client.getInstructions()).toContain("sql_not_permitted");
  });

  it("tells a restricted Direct grant which filter its search refused", async () => {
    const scoped = buildBuiltinTools({
      experimental: false,
      ports: {
        search: {
          search: async () => {
            throw new UnsupportedSearchFilterError(
              ["by:maya"],
              "This grant is restricted to selected sources, and the by:maya filter is not " +
                "available to it. Remove it and search by text, source, type or date.",
            );
          },
        },
        document: { fetch: async () => null },
        documentByUrl: { lookup: async (url) => ({ url, durationMs: 0 }) },
      },
    });
    // The canonical surface is complete; only the authorized scoped search is substituted.
    const { app, runtime } = appFixture(service(() => scoped, scoped));
    closeables.push(runtime);
    const { client, transport } = await connect(app, restrictedDirectToken);
    closeables.push(client, transport);
    const result = await client.callTool({
      name: "search_many",
      arguments: { queries: [{ query: "budget by:maya" }] },
    });
    expect(result.structuredContent).toMatchObject({
      kind: "search.batch",
      items: [
        {
          kind: "error",
          code: "unsupported_filter",
          message: expect.stringContaining("the by:maya filter is not available"),
        },
      ],
    });
  });

  it("binds even unreviewed Answer generation and durable ownership to its source scope", async () => {
    const { app, runtime, answerWithProfile } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, unreviewedAnswerToken);
    closeables.push(client, transport);
    const result = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "scoped-answer" },
    });
    expect(result.isError).not.toBe(true);
    expect(answerWithProfile).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: expect.stringContaining(
          "grant:unreviewed-answer-token-grant:credential:unreviewed-answer-token-credential:answer-scope:",
        ),
        corpusAuthorization: expect.objectContaining({
          sourceMode: "allowlist",
          sourceIds: ["fictional-mail:alpha"],
          releaseMode: "unreviewed",
        }),
      }),
    );
  });

  it("combines Answer and Direct tools when the principal grant has both capabilities", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, bothToken);
    closeables.push(client, transport);
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "ask_omnesis",
      "get_answer_status",
      ...DIRECT_MCP_TOOL_NAMES,
    ]);
    expect(client.getInstructions()).toContain(ANSWER_MCP_COMBINED_INSTRUCTIONS);
    expect(client.getInstructions()).not.toContain("This server exposes no direct corpus");
    const answerResult = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: "both-answer" },
    });
    expect(answerResult.structuredContent).toMatchObject({ status: "released" });
    const directResult = await client.callTool({
      name: "run_sql",
      arguments: { value: "SELECT 1" },
    });
    expect(directResult.structuredContent).toMatchObject({
      kind: "structured",
      data: { ok: true },
    });
  });

  it("keeps Direct usable when a combined grant's Answer runtime is unavailable", async () => {
    const { app, runtime } = appFixture(service(), { answerAvailable: false });
    closeables.push(runtime);
    const { client, transport } = await connect(app, bothToken);
    closeables.push(client, transport);

    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(
      DIRECT_MCP_TOOL_NAMES,
    );
    expect(client.getInstructions()).toContain(
      "Answer access is granted but currently unavailable on this gateway.",
    );
    await expect(
      client.callTool({ name: "run_sql", arguments: { value: "SELECT 1" } }),
    ).resolves.toMatchObject({ structuredContent: { data: { ok: true } } });
  });

  it("keeps Answer usable when a combined grant's Direct catalogue is unavailable", async () => {
    const direct = service();
    vi.spyOn(direct, "instructions").mockRejectedValue(
      new Error("fictional Direct catalogue failure"),
    );
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);
    const { client, transport } = await connect(app, bothToken);
    closeables.push(client, transport);

    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "ask_omnesis",
      "get_answer_status",
    ]);
    expect(client.getInstructions()).toContain(
      "Direct access is granted but currently unavailable on this gateway.",
    );
    await expect(
      client.callTool({
        name: "ask_omnesis",
        arguments: { question: "What is the fictional answer?", requestId: "partial-answer" },
      }),
    ).resolves.toMatchObject({ structuredContent: { status: "released" } });
  });

  it("keeps the MCP protocol available with an actionable empty catalogue when a granted runtime is unavailable", async () => {
    const { app, runtime } = appFixture(service(), { answerAvailable: false });
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);

    expect((await client.listTools()).tools).toEqual([]);
    expect(client.getInstructions()).toContain(
      "Answer access is granted but currently unavailable on this gateway.",
    );
  });

  it("captures notes with trusted principal attribution without enabling corpus reads", async () => {
    const { app, runtime, capture, recordMcpToolInvocation } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, notesToken);
    closeables.push(client, transport);
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toEqual(["add_note"]);
    expect(tools[0]!.inputSchema.required).toContain("id");
    expect(tools[0]!.annotations?.idempotentHint).toBe(true);
    expect(client.getInstructions()).toContain("receipt echoes it as captureId");
    const result = await client.callTool({
      name: "add_note",
      arguments: {
        id: "10000000-0000-4000-8000-000000000001",
        text: "Remember the fictional garden plan.",
        capturedAt: "2026-07-14T12:00:00Z",
        capturedTimeZoneId: "Europe/London",
        capturedUtcOffsetSeconds: 3600,
        latitude: 51,
        longitude: 0,
        placeName: "Example garden",
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      id: expect.any(String),
      captureId: "10000000-0000-4000-8000-000000000001",
      day: "2026-07-14",
      capturedAt: "2026-07-14T12:00:00.000Z",
      receivedAt: "2026-07-14T12:00:01.000Z",
    });
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: "mcp",
        text: "Remember the fictional garden plan.",
        latitude: 51,
        longitude: 0,
        capturedTimeZoneId: "Europe/London",
        capturedUtcOffsetSeconds: 3600,
        captureContext: {
          principalId: "notes-token-principal",
          principalName: "notes-token principal",
          grantId: "notes-token-grant",
          grantRevision: 1,
          credentialId: "notes-token-credential",
          oauthClientId: "notes-token-client",
          requestId: "mcp-http-test",
        },
      }),
      expect.objectContaining({ capability: "notes", requireActiveAuthority: true }),
    );
    expect(recordMcpToolInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ capability: "notes", tool: "add_note", outcome: "ok" }),
    );
  });

  it("does not allow Answer or Direct access to add notes without a Notes grant", async () => {
    const { app, runtime, capture } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, bothToken);
    closeables.push(client, transport);
    await expect(
      client.callTool({ name: "add_note", arguments: { text: "Fictional note" } }),
    ).rejects.toThrow("not found");
    expect(capture).not.toHaveBeenCalled();
  });

  it.each([
    { text: "Note", id: undefined },
    { text: " " },
    { text: "x".repeat(8193) },
    { text: "Note", principalName: "Forged" },
    { text: "Note", surface: "portal" },
    { text: "Note", deviceId: "forged" },
    { text: "Note", capturedTimeZoneId: "Europe/London" },
    { text: "Note", latitude: 10 },
    { text: "Note", placeName: "Unknown" },
    { text: "Note", id: "not-a-uuid" },
  ])("rejects invalid or forged capture metadata %j", async (args) => {
    const { app, runtime, capture } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, notesToken);
    closeables.push(client, transport);
    const result = await client.callTool({
      name: "add_note",
      arguments: { id: "10000000-0000-4000-8000-000000000001", ...args },
    });
    expect(result.isError).toBe(true);
    expect(capture).not.toHaveBeenCalled();
  });

  it("rejects an OAuth principal whose grant has no MCP capability", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);
    await expect(connect(app, noCapabilityToken)).rejects.toThrow();
  });

  it("challenges non-OAuth access and rejects browser-origin and stateful access", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);

    const missingBearer = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(missingBearer.status).toBe(401);
    expect(missingBearer.headers.get("cache-control")).toBe("private, no-store");
    expect(missingBearer.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://omnesis.test/.well-known/oauth-protected-resource/mcp", scope="omnesis:access"',
    );

    const legacyDeviceBearer = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${readToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(legacyDeviceBearer.status).toBe(401);
    expect(legacyDeviceBearer.headers.get("www-authenticate")).toContain('scope="omnesis:access"');
    expect(legacyDeviceBearer.headers.get("www-authenticate")).toContain('error="invalid_token"');

    const browser = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${answerToken}`,
        Origin: "https://example.org",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(browser.status).toBe(403);
    expect(browser.headers.get("cache-control")).toBe("private, no-store");

    const cookieOnly = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: { Cookie: "portal=valid", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(cookieOnly.status).toBe(401);

    const invalidBearerWithCookie = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer invalid-token",
        Cookie: "portal=valid",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(invalidBearerWithCookie.status).toBe(401);

    const stateful = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${answerToken}`,
        "Content-Type": "application/json",
        "Mcp-Session-Id": "session-not-accepted",
      },
      body: "{}",
    });
    expect(stateful.status).toBe(400);

    const oversized = await app.request("https://omnesis.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${answerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ padding: "x".repeat(65 * 1024) }),
    });
    expect(oversized.status).toBe(413);

    const get = await app.request("https://omnesis.test/mcp", {
      headers: { Authorization: `Bearer ${answerToken}` },
    });
    expect(get.status).toBe(405);
    expect(get.headers.get("mcp-session-id")).toBeNull();
  });

  it("redirects common MCP path typos and explains retired capability URLs", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);

    for (const path of ["/mcp/", "/MCP"]) {
      const response = await app.request(`https://omnesis.test${path}`, {
        method: "POST",
        redirect: "manual",
      });
      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe("https://omnesis.test/mcp");
    }
    for (const path of ["/mcp/answer", "/mcp/direct"]) {
      const response = await app.request(`https://omnesis.test${path}`, { method: "POST" });
      expect(response.status).toBe(410);
      expect(await response.json()).toMatchObject({
        replacement: "https://omnesis.test/mcp",
      });
    }
  });

  it("challenges each configured transport with its exact protected-resource metadata", async () => {
    const privateResource = "https://private.example.net:7600/mcp";
    const { app, runtime } = appFixture(service(), { mcpResourceUrls: [privateResource] });
    closeables.push(runtime);

    const response = await app.request(privateResource, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://private.example.net:7600/.well-known/oauth-protected-resource/mcp", scope="omnesis:access"',
    );

    const unknown = await app.request("https://unknown.example.net/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(unknown.status).toBe(404);
  });

  it("serves the advertised 2025 Streamable HTTP transport path", async () => {
    const { app, runtime } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken, "2025-11-25");
    closeables.push(client, transport);
    expect(client.getProtocolEra()).toBe("legacy");
    expect(client.getNegotiatedProtocolVersion()).toBe("2025-11-25");
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "ask_omnesis",
      "get_answer_status",
    ]);
  });

  it.each([
    [new GatewayTimeoutError("Fictional timeout."), "timed_out"],
    [new Error("Fictional internal failure."), "failed"],
  ] as const)("classifies Answer boundary failures durably as %s", async (error, outcome) => {
    const auditDb = new Database(":memory:") as unknown as Db;
    auditDb.pragma("foreign_keys = ON");
    runSchemaSetup(auditDb);
    const { app, runtime } = appFixture(service(), {
      answer: async () => {
        throw error;
      },
      recordMcpToolInvocation: async (input) => {
        recordMcpToolInvocationAudit(auditDb, input);
      },
    });
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    const result = await client.callTool({
      name: "ask_omnesis",
      arguments: { question: "What is the fictional answer?", requestId: `audit-${outcome}` },
    });
    expect(result.isError).toBe(true);
    const rows = auditDb
      .prepare("SELECT detail FROM access_audit_events WHERE event_type = 'mcp-tool-invoked'")
      .all() as Array<{ detail: string }>;
    expect(rows.map((row) => JSON.parse(row.detail))).toEqual([
      expect.objectContaining({ capability: "answer", tool: "ask_omnesis", outcome }),
    ]);
    auditDb.close();
  });

  it("durably classifies a disconnected Answer invocation as cancelled", async () => {
    const auditDb = new Database(":memory:") as unknown as Db;
    auditDb.pragma("foreign_keys = ON");
    runSchemaSetup(auditDb);
    const { app, runtime } = appFixture(service(), {
      answer: () =>
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("Fictional work stopped after disconnect.")), 25);
        }),
      recordMcpToolInvocation: async (input) => {
        recordMcpToolInvocationAudit(auditDb, input);
      },
    });
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    const abort = new AbortController();
    const invocation = client.callTool(
      {
        name: "ask_omnesis",
        arguments: { question: "What is the fictional answer?", requestId: "audit-cancelled" },
      },
      { signal: abort.signal },
    );
    setTimeout(() => abort.abort(), 5);
    await expect(invocation).rejects.toBeDefined();

    const deadline = Date.now() + 1_000;
    let detail: Record<string, unknown> | null = null;
    while (!detail && Date.now() < deadline) {
      const row = auditDb
        .prepare("SELECT detail FROM access_audit_events WHERE event_type = 'mcp-tool-invoked'")
        .get() as { detail: string } | undefined;
      if (row) detail = JSON.parse(row.detail) as Record<string, unknown>;
      else await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(detail).toMatchObject({
      capability: "answer",
      tool: "ask_omnesis",
      outcome: "cancelled",
    });
    auditDb.close();
  });

  it("classifies a late successful settlement as cancelled after disconnect", async () => {
    const auditDb = new Database(":memory:") as unknown as Db;
    auditDb.pragma("foreign_keys = ON");
    runSchemaSetup(auditDb);
    const response = {
      status: "released",
      workflowId: "wf-late",
      conversationId: "conv-late",
      taskId: "task-late",
      releaseId: "rel-late",
      answer: "Fictional late answer.",
    } as const;
    const { app, runtime } = appFixture(service(), {
      answer: () => new Promise((resolve) => setTimeout(() => resolve(response), 25)),
      recordMcpToolInvocation: async (input) => {
        recordMcpToolInvocationAudit(auditDb, input);
      },
    });
    closeables.push(runtime);
    const { client, transport } = await connect(app, answerToken);
    closeables.push(client, transport);
    const abort = new AbortController();
    const invocation = client.callTool(
      {
        name: "ask_omnesis",
        arguments: { question: "What is the fictional answer?", requestId: "audit-late-cancel" },
      },
      { signal: abort.signal },
    );
    setTimeout(() => abort.abort(), 5);
    await expect(invocation).rejects.toBeDefined();

    const deadline = Date.now() + 1_000;
    let detail: Record<string, unknown> | null = null;
    while (!detail && Date.now() < deadline) {
      const row = auditDb
        .prepare("SELECT detail FROM access_audit_events WHERE event_type = 'mcp-tool-invoked'")
        .get() as { detail: string } | undefined;
      if (row) detail = JSON.parse(row.detail) as Record<string, unknown>;
      else await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(detail).toMatchObject({ outcome: "cancelled", tool: "ask_omnesis" });
    auditDb.close();
  });

  it("isolates Direct rate budgets by credential rather than shared proxy address", async () => {
    process.env.OMNESIS_EXPERIMENTAL = "1";
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    const { app, runtime } = appFixture();
    closeables.push(runtime);
    const { client, transport } = await connect(app, directToken);
    closeables.push(client, transport);
    for (let index = 0; index < 120; index += 1) {
      const result = await client.callTool({
        name: "run_sql",
        arguments: { value: `SELECT ${index}` },
      });
      expect(result.isError).not.toBe(true);
    }
    const exhausted = await client.callTool({
      name: "run_sql",
      arguments: { value: "SELECT 121" },
    });
    expect(exhausted.isError).toBe(true);
    const sibling = await connect(app, bothToken);
    closeables.push(sibling.client, sibling.transport);
    const independent = await sibling.client.callTool({
      name: "run_sql",
      arguments: { value: "SELECT 1" },
    });
    expect(independent.isError).not.toBe(true);
  });

  it("refreshes the bounded Direct instruction snapshot after its short TTL", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const direct = service();
    vi.spyOn(direct, "instructions")
      .mockResolvedValueOnce("First fictional catalogue.")
      .mockResolvedValueOnce("Second fictional catalogue.");
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);

    const first = await connect(app, directToken);
    expect(first.client.getInstructions()).toContain("First fictional catalogue.");
    await first.client.close();
    await first.transport.close();

    now += 5_001;
    const second = await connect(app, directToken);
    closeables.push(second.client, second.transport);
    expect(second.client.getInstructions()).toContain("Second fictional catalogue.");
  });

  it("retries Direct instruction loading after a transient catalogue failure", async () => {
    const direct = service();
    vi.spyOn(direct, "instructions")
      .mockRejectedValueOnce(new Error("fictional transient catalogue failure"))
      .mockResolvedValueOnce("Recovered fictional catalogue.");
    const { app, runtime } = appFixture(direct);
    closeables.push(runtime);

    const unavailable = await connect(app, directToken);
    expect((await unavailable.client.listTools()).tools.map((tool) => tool.name)).toEqual(
      DIRECT_MCP_TOOL_NAMES,
    );
    expect(unavailable.client.getInstructions()).toContain(
      "Direct access is granted but currently unavailable on this gateway.",
    );
    await unavailable.client.close();
    await unavailable.transport.close();
    const recovered = await connect(app, directToken);
    closeables.push(recovered.client, recovered.transport);
    expect(recovered.client.getInstructions()).toContain("Recovered fictional catalogue.");
  });

  describe("create_watch for a watch that exists, whatever happens after", () => {
    const COMPILING = {
      status: "compiling" as const,
      requestId: "fictional-request-1",
      watchId: "watch-compiling",
    };

    async function createWith(
      options: Parameters<typeof appFixture>[1],
      userAgent?: string,
    ): Promise<{
      result: Awaited<ReturnType<Client["callTool"]>>;
      instructions: string;
      recordMcpToolInvocation: ReturnType<typeof appFixture>["recordMcpToolInvocation"];
    }> {
      const built = appFixture(service(), options);
      closeables.push(built.runtime);
      const { client, transport } = await connect(
        built.app,
        watchesToken,
        "2026-07-28",
        DECLARES_EVENTS,
        userAgent,
      );
      closeables.push(client, transport);
      const result = await client.callTool({
        name: "create_watch",
        arguments: { condition: "A fictional invoice arrives.", requestId: "fictional-request-1" },
      });
      return {
        result,
        instructions: client.getInstructions() ?? "",
        recordMcpToolInvocation: built.recordMcpToolInvocation,
      };
    }

    it("answers with the compiling watch when the bearer expired while the create ran", async () => {
      // The production failure: a create waits on its compile, the
      // connection's short-lived access token expires meanwhile, and the
      // ledger's live-authority check then refused the already-made watch's
      // answer with a generic error, unlogged and unrecorded.
      const { result, recordMcpToolInvocation } = await createWith({
        connectionWatches: { start: async () => COMPILING } as unknown as ConnectionWatchService,
        recordMcpToolInvocation: async (input) => {
          if (input.requireActiveAuthority) throw new AccessAuthorityChangedError();
        },
      });

      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      expect(result.structuredContent).toEqual({
        ...COMPILING,
        next: expect.stringContaining("get_watch (watchId watch-compiling)"),
      });
      expect(JSON.stringify(result.content)).toContain("Watch watch-compiling is compiling.");
      expect(recordMcpToolInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: "create_watch",
          outcome: "ok",
          requireActiveAuthority: false,
          subject: { watchId: "watch-compiling", compiling: true },
        }),
      );
    });

    it("answers with the watch, and logs, when its call cannot be recorded at all", async () => {
      const { result } = await createWith({
        connectionWatches: { start: async () => COMPILING } as unknown as ConnectionWatchService,
        recordMcpToolInvocation: async () => {
          throw new Error("Fictional ledger outage.");
        },
      });

      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ watchId: "watch-compiling" });
    });

    it("records an unexpected failure before any watch exists as a failed call", async () => {
      const { result, recordMcpToolInvocation } = await createWith({
        connectionWatches: {
          start: async () => {
            throw new Error("Fictional writer failure.");
          },
        } as unknown as ConnectionWatchService,
      });

      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Fictional writer failure.");
      expect(recordMcpToolInvocation).toHaveBeenCalledWith(
        expect.objectContaining({ tool: "create_watch", outcome: "failed" }),
      );
    });

    it("still releases a delivery ticket only while the call's authority holds", async () => {
      const built = appFixture(service(), {
        connectionWatches: {
          issueTicket: async (_caller: unknown, watchId: string) => ({
            watchId,
            ticket: `omtk_${"d".repeat(43)}`,
            cursor: "c1_1_fictional",
          }),
        } as unknown as ConnectionWatchService,
        recordMcpToolInvocation: async (input) => {
          if (input.requireActiveAuthority) throw new AccessAuthorityChangedError();
        },
      });
      closeables.push(built.runtime);
      const { client, transport } = await connect(
        built.app,
        watchesToken,
        "2026-07-28",
        undefined,
        "claude-code/2.1.334 (external, cli)",
      );
      closeables.push(client, transport);
      const result = await client.callTool({
        name: "get_watch_ticket",
        arguments: { watchId: "watch-7" },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain("omtk_");
    });

    it("tells any client to follow the compile with get_watch, and only the plugin's session that its plugin follows it", async () => {
      const generic = await createWith({
        connectionWatches: { start: async () => COMPILING } as unknown as ConnectionWatchService,
      });
      const genericText = JSON.stringify(generic.result.content);
      expect(genericText).toContain("get_watch");
      expect(genericText).toContain("one to several minutes");
      expect(genericText).not.toContain("plugin");
      expect(generic.instructions).toContain("Check it with get_watch about once a minute");
      expect(generic.instructions).not.toContain("plugin follows");
      expect(generic.instructions).not.toContain("omnesis watches wait");

      const plugin = await createWith(
        {
          connectionWatches: {
            start: async () => COMPILING,
          } as unknown as ConnectionWatchService,
        },
        "claude-code/2.1.334 (external, cli)",
      );
      expect(JSON.stringify(plugin.result.content)).toContain(
        "The plugin follows compilation and approval automatically",
      );
      expect(plugin.instructions).toContain("the plugin follows its lifecycle");
      expect(plugin.instructions).not.toMatch(/\bomnesis watch/u);
    });
  });

  describe("a watch request the service cannot honour as asked", () => {
    async function pauseFailingWith(error: ConnectionWatchError) {
      const built = appFixture(service(), {
        connectionWatches: {
          setPaused: async () => {
            throw error;
          },
        } as unknown as ConnectionWatchService,
      });
      closeables.push(built.runtime);
      const { client, transport } = await connect(
        built.app,
        watchesToken,
        "2026-07-28",
        DECLARES_EVENTS,
      );
      closeables.push(client, transport);
      return client.callTool({
        name: "update_watch",
        arguments: { watchId: "watch-fictional", paused: true },
      });
    }

    it("tells the agent why, in the service's own sentence", async () => {
      const result = await pauseFailingWith(
        new ConnectionWatchError("conflict", "Only an approved watch can be paused or resumed."),
      );
      expect(result.isError).toBe(true);
      const text = JSON.stringify(result.content);
      expect(text).toContain("Only an approved watch can be paused or resumed.");
      expect(text).not.toContain("requestId");
    });

    it("keeps the request id sentence for a request id that names another watch", async () => {
      const result = await pauseFailingWith(
        new ConnectionWatchError(
          "request_conflict",
          "This request id already names a different watch.",
        ),
      );
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain(
        "This requestId already names a different watch. Use a new requestId.",
      );
    });

    it("says a watch still compiling cannot change yet", async () => {
      const result = await pauseFailingWith(
        new ConnectionWatchError("compiling", "This watch is still compiling."),
      );
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("This watch is still compiling");
    });
  });
});

describe("approvals in the agent's client over /mcp", () => {
  const closeables: Array<{ close(): Promise<void> | void }> = [];
  afterEach(async () => {
    await Promise.allSettled(closeables.splice(0).map((each) => each.close()));
  });

  const chatApprovals = () => ({
    service: new ChatApprovalService({ adapters: [], watchApprovalNeedsPasskey: () => false }),
    linkUrl: (link: string) => `https://omnesis.test/portal/approval-link#${link}`,
    omnesisUrl: () => undefined,
  });

  async function offered(token: string, withService = true) {
    const built = appFixture(service(), withService ? { chatApprovals } : {});
    closeables.push(built.runtime);
    const { client, transport } = await connect(built.app, token);
    closeables.push(client, transport);
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    const card = await client
      .readResource({ uri: APPROVAL_APP_URI })
      .then(() => true)
      .catch(() => false);
    return { tools, card };
  }

  it("offers the approval card and its tools to a form-mode level", async () => {
    const { tools, card } = await offered(cardsToken);
    expect(tools).toEqual(
      expect.arrayContaining(["ask_omnesis", "show_approval", "decide_approval", "approval_state"]),
    );
    expect(card).toBe(true);
  });

  it("offers a level that shows only a link a card that cannot decide", async () => {
    const { tools, card } = await offered(cardLinkToken);
    expect(tools).toEqual(expect.arrayContaining(["show_approval", "approval_state"]));
    expect(tools).not.toContain("decide_approval");
    expect(card).toBe(true);
  });

  it("offers neither card nor tools to a level whose approvals are only in Omnesis", async () => {
    const { tools, card } = await offered(onlyOmnesisToken);
    expect(tools).toContain("ask_omnesis");
    expect(tools).not.toContain("show_approval");
    expect(tools).not.toContain("decide_approval");
    expect(card).toBe(false);
  });

  it("offers nothing on a gateway that does not run the service", async () => {
    const { tools, card } = await offered(cardsToken, false);
    expect(tools).not.toContain("show_approval");
    expect(card).toBe(false);
  });
});
