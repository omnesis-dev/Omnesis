// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Watches an MCP connection owns, told through MCP Events, on a real gateway.
 *
 * A connection signed in over OAuth with Answer and watches on asks for a watch in
 * a sentence, registers webhooks in both Events dialects, hears a signed event
 * when the watch fires, asks Answer about that firing, and is told its webhook
 * is over once its access is revoked. Only two things are substituted:
 *
 * - the `watch-compiler` model that compiles the sentence, by a scripted
 *   OpenAI-compatible server at the production inference seam (the same seam
 *   the Brain Bench uses), which answers the compile with a fixed Watch V2
 *   document; the gateway's real compile port, validator, backtest, authoring
 *   path and anchor do the rest;
 * - the agent and privacy reviewer behind Answer, by the universe's replay
 *   cassettes, as the other MCP suites do.
 *
 * The webhook receiver is a loopback HTTP server the gateway is told to trust
 * through `OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS`; every POST it gets is
 * checked against its Standard Webhooks signature.
 */

import "./synth-env.js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { ANSWER_TOOL_NAMES } from "./mcp-tool-names.js";
import {
  startOpenAiServer,
  type OpenAiServerHandle,
  promptTextOf,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, revokeAccess, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { untilCompiled } from "./watch-create-helpers.js";

const CONDITION = "Tell me whenever a new email arrives in my Gmail inbox";
const LABEL = "New mail";
/** The mail the test pushes to make the watch fire. */
const OWN_MAIL_TITLE = "Your Studio Northstar order has shipped";
/** A second condition for the delete path; its scripted compile reuses the first graph under another name. */
const SECOND_CONDITION = "Tell me when an email with an invoice attached arrives";
const WATCH_TOOLS = ["create_watch", "delete_watch", "get_watch", "list_watches", "update_watch"];
const EVENT = "omnesis.watch.fired";
const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
/** The replay cassettes this question and its reviews route to (see mcp-answer). */
const QUESTION = "When is the Halden Press order due to arrive?";
const RELEASED_ANSWER =
  "The Halden Press order is booked for delivery on Thursday 14 May.\n" +
  "The courier is Ridgeway Logistics.\n" +
  "Someone at Halden Press is expecting the pallet at the loading bay.";

/** What the scripted compiler answers: a watch over every new Gmail email. */
const COMPILED_WATCH = {
  decision: "compile",
  watch: {
    name: "new-gmail-email",
    firing_policy: "stays_active",
    nodes: [
      {
        id: "mail",
        type: "source.document_event",
        filter: { source: "gmail", event: ["created"], documentType: "email" },
        output_map: { doc_id: "$e.docId" },
      },
    ],
    sink: { input: "mail", output_map: { doc_id: "$n.mail.doc_id" } },
  },
};

const SECOND_COMPILED_WATCH = {
  ...COMPILED_WATCH,
  watch: { ...COMPILED_WATCH.watch, name: "gmail-email-with-invoice" },
};

// ── Loopback webhook receiver ───────────────────────────────────────────────

interface ReceivedPost {
  path: string;
  headers: Record<string, string>;
  body: string;
  json: Record<string, unknown>;
  signatureValid: boolean;
}

interface WebhookReceiver {
  origin: string;
  posts: ReceivedPost[];
  /** Register the secret a path's deliveries must be signed with. */
  expectSecret(path: string, secret: string): void;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Standard Webhooks: HMAC-SHA256 over `id.timestamp.body` with the decoded whsec_ key. */
function signatureMatches(secret: string, headers: Record<string, string>, body: string): boolean {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signatures = headers["webhook-signature"];
  if (!id || !timestamp || !signatures) return false;
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`, "utf8").digest("base64")}`;
  return signatures.split(" ").includes(expected);
}

async function startWebhookReceiver(): Promise<WebhookReceiver> {
  const posts: ReceivedPost[] = [];
  const secrets = new Map<string, string>();
  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers[name] = value;
      }
      const path = req.url ?? "/";
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(body) as Record<string, unknown>;
      } catch {
        // Kept as an empty object; the assertions say what was expected.
      }
      const secret = secrets.get(path);
      const signatureValid = secret !== undefined && signatureMatches(secret, headers, body);
      posts.push({ path, headers, body, json, signatureValid });
      res.writeHead(200, { "Content-Type": "application/json" });
      // A receiver proves it wants deliveries by echoing the challenge, and
      // only when the challenge was signed with the secret it registered.
      res.end(
        JSON.stringify(
          json["type"] === "verification" && signatureValid ? { challenge: json["challenge"] } : {},
        ),
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("receiver did not bind");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    posts,
    expectSecret: (path, secret) => secrets.set(path, secret),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

function newSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

// ── Raw Events JSON-RPC ─────────────────────────────────────────────────────

type Dialect = "mcp" | "chatgpt";

interface RpcResponse {
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * One `events/*` call as a client of each dialect makes it. Both send the
 * 2026-07-28 per-request envelope and declare Events in it: the published
 * extension under `extensions`, ChatGPT's design-sketch dialect as a
 * top-level `events`. `"none"` declares nothing.
 */
async function eventsRpc(
  gatewayUrl: string,
  connection: AuthorizedMcpClient,
  method: string,
  params: Record<string, unknown>,
  dialect: Dialect | "none",
  /** The `Mcp-Name` header to send instead of `params.name`. */
  mcpName?: string,
  userAgent?: string,
): Promise<RpcResponse> {
  const token = connection.provider.savedTokens?.access_token;
  if (!token) throw new Error("The connection holds no access token.");
  const declared =
    dialect === "mcp"
      ? { extensions: { [EVENTS_EXTENSION]: {} } }
      : dialect === "chatgpt"
        ? { events: {} }
        : {};
  const response = await fetch(`${gatewayUrl}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      "Mcp-Name": mcpName ?? String(params["name"] ?? ""),
      ...(userAgent ? { "User-Agent": userAgent } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "fictional-events-client", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": declared,
        },
      },
    }),
  });
  const text = await response.text();
  if (text.trimStart().startsWith("{")) return JSON.parse(text) as RpcResponse;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const message = JSON.parse(line.slice(5)) as RpcResponse & { id?: unknown };
    if (message.id === 1) return message;
  }
  throw new Error(`events call ${method} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

interface WatchView {
  watchId: string;
  condition: string;
  label: string | null;
  status: string;
  firingCount: number;
}

async function callTool(
  connection: AuthorizedMcpClient,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError?: boolean; structuredContent?: unknown; content?: unknown }> {
  return (await connection.client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: unknown;
  };
}

/** A tool call the gateway refused, whether as a tool error or a protocol error. */
async function expectRefused(call: Promise<{ isError?: boolean }>): Promise<void> {
  let result: { isError?: boolean } | undefined;
  try {
    result = await call;
  } catch {
    return;
  }
  expect(result.isError, JSON.stringify(result)).toBe(true);
}

async function waitFor<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

// ── Suite ───────────────────────────────────────────────────────────────────

describe("MCP connection watches and MCP Events — spawned gateway", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let receiver: WebhookReceiver;
  let compileRequests = 0;
  /** Answer with watches: owns the watch. */
  let owner: AuthorizedMcpClient;
  /** Answer with watches too, but a different connection. */
  let neighbour: AuthorizedMcpClient;
  /** Answer only. */
  let answerOnly: AuthorizedMcpClient;
  /** Answer with watches, from a client that declares no Events support. */
  let undeclared: AuthorizedMcpClient;

  let watchId = "";
  let subscriptionId = "";
  const mcpHook = { path: "/hooks/mcp", secret: newSecret() };
  const chatgptHook = { path: "/hooks/chatgpt", secret: newSecret() };
  let mcpSubscription: { id: string } = { id: "" };
  let chatgptSubscriptionId = "";
  let fired: { eventId: string; firingId: string } = { eventId: "", firingId: "" };

  /** The server capabilities an `initialize` returns on the wire, unparsed. */
  async function initializeCapabilities(
    connection: AuthorizedMcpClient,
  ): Promise<Record<string, unknown> | undefined> {
    const token = connection.provider.savedTokens?.access_token;
    const response = await fetch(`${harness.gatewayUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "fictional-events-client", version: "1" },
        },
      }),
    });
    const text = await response.text();
    const line = text.trimStart().startsWith("{")
      ? text
      : text
          .split("\n")
          .find((candidate) => candidate.startsWith("data:"))!
          .slice(5);
    const initialized = JSON.parse(line) as RpcResponse;
    expect(initialized.error, JSON.stringify(initialized)).toBeUndefined();
    return initialized.result?.["capabilities"] as Record<string, unknown> | undefined;
  }

  /** Approve the pending watch of a connection, as the owner does from the portal. */
  async function approveConnectionWatch(grantId: string): Promise<void> {
    const pending = await waitFor(
      "the watch's approval",
      async () => {
        const { approvals } = await harness.gatewayJson<{
          approvals: Array<{ id: string; subscriptionId: string }>;
        }>("/admin/privacy/subscription-approvals?status=pending");
        for (const approval of approvals) {
          const { approval: detail } = await harness.gatewayJson<{
            approval: { connection: { grantId: string } | null };
          }>(`/admin/privacy/subscription-approvals/${encodeURIComponent(approval.id)}`);
          if (detail.connection?.grantId === grantId) return approval;
        }
        return undefined;
      },
      60_000,
    );
    await harness.gatewayJson(
      `/admin/privacy/subscription-approvals/${encodeURIComponent(pending.id)}/approve`,
      { method: "POST", body: "{}" },
    );
  }

  /** One MCP request with a delivery ticket as the bearer, at the ticket's resource. */
  async function ticketRpc(
    ticket: string,
    resource: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<RpcResponse> {
    const response = await fetch(`${harness.gatewayUrl}${new URL(resource).pathname}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ticket}`,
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
            "io.modelcontextprotocol/clientInfo": { name: "fictional-poll-script", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    const text = await response.text();
    if (text.trimStart().startsWith("{")) return JSON.parse(text) as RpcResponse;
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const message = JSON.parse(line.slice(5)) as RpcResponse & { id?: unknown };
      if (message.id === 1) return message;
    }
    throw new Error(
      `ticket call ${method} returned HTTP ${response.status}: ${text.slice(0, 300)}`,
    );
  }

  beforeAll(async () => {
    receiver = await startWebhookReceiver();
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        // Only the compiles of this suite's two conditions are answered with a watch;
        // anything else the background role is asked gets an inert reply.
        const prompt = promptTextOf(messages);
        const compiled = prompt.includes(CONDITION)
          ? COMPILED_WATCH
          : prompt.includes(SECOND_CONDITION)
            ? SECOND_COMPILED_WATCH
            : null;
        if (compiled === null) return { kind: "text", text: "Nothing to do." };
        compileRequests += 1;
        return {
          kind: "text",
          text: `\`\`\`json\n${JSON.stringify(compiled, null, 2)}\n\`\`\``,
        };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "default",
      agentBackend: "replay",
      // The watches also fire on mail the corpus already holds, in one burst.
      // Under the default wake allowance (10 a watch a day) that burst can
      // spend it before the test's own mail arrives, and that firing is then
      // suppressed rather than delivered.
      extraGatewayConfig: {
        gateway: { watch: { wake: { dailyCap: 10_000, perWatchDailyCap: 10_000 } } },
      },
      extraInference: {
        backends: { "watch-compiler": { type: "http", url: compiler.url } },
        assignments: {
          "privacy-reviewer": "replay",
          "watch-compiler": `watch-compiler/${compiler.modelId}`,
        },
      },
      extraGatewayEnv: {
        OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS: receiver.origin,
        OMNESIS_MCP_EVENTS_DELIVERY_INTERVAL_MS: "500",
        OMNESIS_MCP_EVENTS_DELIVERY_IDLE_MS: "1000",
        OMNESIS_MCP_EVENTS_DELIVERY_START_DELAY_MS: "1000",
        OMNESIS_MCP_EVENTS_SWEEP_INTERVAL_MS: "1000",
      },
    });
    await harness.start();
    // The Answer cassettes cite synthetic Gmail messages, resolved from the corpus.
    const gmail = harness.getSourceIds().filter((id) => id.startsWith("gmail:"));
    expect(gmail).not.toHaveLength(0);
    for (const id of gmail) await harness.triggerSyncAndWait(id, 60_000);

    const gateway = {
      gatewayUrl: harness.gatewayUrl,
      apiKey: harness.apiKey,
      gatewayLogPath: harness.getGatewayLogPath(),
    };
    const declaresEvents = { extensions: { [EVENTS_EXTENSION]: {} } };
    owner = await authorizeMcpClient(gateway, {
      principalName: "Fictional inbox assistant",
      grantName: "Inbox watches",
      credentialLabel: "Fictional inbox desktop",
      capabilities: ["answer"],
      watches: "ask",
      clientCapabilities: declaresEvents,
    });
    neighbour = await authorizeMcpClient(gateway, {
      principalName: "Fictional travel assistant",
      grantName: "Travel watches",
      credentialLabel: "Fictional travel laptop",
      capabilities: ["answer"],
      watches: "ask",
      clientCapabilities: declaresEvents,
    });
    undeclared = await authorizeMcpClient(gateway, {
      principalName: "Fictional chat-only assistant",
      grantName: "Chat-only watches",
      credentialLabel: "Fictional chat browser",
      capabilities: ["answer"],
      watches: "ask",
    });
    answerOnly = await authorizeMcpClient(gateway, {
      principalName: "Fictional answers-only assistant",
      grantName: "Answers only",
      credentialLabel: "Fictional answers tablet",
      capabilities: ["answer"],
    });
  }, 300_000);

  afterAll(async () => {
    for (const connection of [owner, neighbour, answerOnly, undeclared]) {
      if (connection) {
        await Promise.allSettled([connection.client.close(), connection.transport.close()]);
      }
    }
    await harness?.destroy();
    await compiler?.close();
    await receiver?.close();
  }, 30_000);

  test("offers watch tools and Events only to a connection with watches on", async () => {
    const ownerTools = (await owner.client.listTools()).tools.map((tool) => tool.name);
    expect(ownerTools).toEqual(expect.arrayContaining(["ask_omnesis", ...WATCH_TOOLS]));
    // The SDK client keeps only the spelling the published extension uses; an
    // initialize on the wire shows both, ChatGPT's top-level `events` too.
    expect(owner.client.getServerCapabilities()).toMatchObject({
      extensions: { [EVENTS_EXTENSION]: {} },
    });
    expect((await initializeCapabilities(owner)) ?? {}).toMatchObject({
      extensions: { [EVENTS_EXTENSION]: {} },
      events: {},
    });
    const listed = await eventsRpc(harness.gatewayUrl, owner, "events/list", {}, "mcp");
    expect(listed.result?.["events"]).toEqual([
      expect.objectContaining({ name: EVENT, delivery: ["webhook", "push", "poll"] }),
    ]);
    // A webhook, a push stream (events/stream) or a poll (events/poll).
    const polled = await eventsRpc(
      harness.gatewayUrl,
      owner,
      "events/poll",
      { name: EVENT, cursor: null },
      "mcp",
    );
    expect(polled.error, JSON.stringify(polled)).toBeUndefined();
    expect(polled.result).toMatchObject({ events: [], cursor: expect.stringMatching(/^c1_/) });

    // A connection with watches on whose client declares no Events support
    // keeps watches too, and finds their firings by polling.
    const undeclaredTools = (await undeclared.client.listTools()).tools.map((tool) => tool.name);
    expect(undeclaredTools).toEqual(
      expect.arrayContaining([
        "ask_omnesis",
        ...WATCH_TOOLS,
        "check_watch_firings",
        "get_watch_ticket",
      ]),
    );
    const undeclaredList = await eventsRpc(
      harness.gatewayUrl,
      undeclared,
      "events/list",
      {},
      "none",
    );
    expect(undeclaredList.result?.["events"], JSON.stringify(undeclaredList)).toEqual([
      expect.objectContaining({ name: EVENT, delivery: ["webhook", "push", "poll"] }),
    ]);

    // ChatGPT uses Events without declaring them, and is recognised by its
    // User-Agent instead: the same undeclared request lists the event in the
    // dialect ChatGPT speaks.
    const recognised = await eventsRpc(
      harness.gatewayUrl,
      undeclared,
      "events/list",
      {},
      "none",
      undefined,
      "openai-mcp/1.0.0 (Codex)",
    );
    expect(recognised.result?.["events"], JSON.stringify(recognised)).toEqual([
      expect.objectContaining({ name: EVENT, delivery: ["webhook", "push", "poll"] }),
    ]);

    const plainTools = (await answerOnly.client.listTools()).tools.map((tool) => tool.name);
    expect(plainTools).toEqual(ANSWER_TOOL_NAMES);
    const plainCapabilities = (await initializeCapabilities(answerOnly)) ?? {};
    expect(plainCapabilities["tools"]).toBeDefined();
    expect(plainCapabilities["events"]).toBeUndefined();
    expect(
      (plainCapabilities["extensions"] as Record<string, unknown> | undefined)?.[EVENTS_EXTENSION],
    ).toBeUndefined();
    const refused = await eventsRpc(harness.gatewayUrl, answerOnly, "events/list", {}, "mcp");
    expect(refused.error, JSON.stringify(refused)).toBeDefined();
  }, 60_000);

  test("create_watch compiles through the background model and waits for approval", async () => {
    const requestId = `fictional-inbox-${randomUUID()}`;
    const created = await untilCompiled(
      await callTool(owner, "create_watch", { condition: CONDITION, label: LABEL, requestId }),
      (id) => callTool(owner, "get_watch", { watchId: id }),
    );
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const view = created.structuredContent as WatchView;
    expect(view).toMatchObject({ condition: CONDITION, label: LABEL, firingCount: 0 });
    expect(compileRequests, "the compile never reached the scripted model").toBeGreaterThan(0);
    watchId = view.watchId;

    // A retry with the same requestId is the same watch.
    const retried = await callTool(owner, "create_watch", {
      condition: CONDITION,
      label: LABEL,
      requestId,
    });
    expect((retried.structuredContent as WatchView).watchId).toBe(watchId);

    // The record lands pending: a connection's watch waits for the owner, who
    // approves it as they would from the portal.
    const pending = await waitFor(
      "the watch's approval",
      async () => {
        const { approvals } = await harness.gatewayJson<{
          approvals: Array<{ id: string; subscriptionId: string }>;
        }>("/admin/privacy/subscription-approvals?status=pending");
        for (const approval of approvals) {
          const { approval: detail } = await harness.gatewayJson<{
            approval: { connection: { grantId: string } | null };
          }>(`/admin/privacy/subscription-approvals/${encodeURIComponent(approval.id)}`);
          if (detail.connection?.grantId === owner.grantId) return approval;
        }
        return undefined;
      },
      60_000,
    );
    subscriptionId = pending.subscriptionId;
    const before = await callTool(owner, "get_watch", { watchId });
    expect((before.structuredContent as WatchView).status).toBe("pending_approval");
    await harness.gatewayJson(
      `/admin/privacy/subscription-approvals/${encodeURIComponent(pending.id)}/approve`,
      { method: "POST", body: "{}" },
    );

    const got = await callTool(owner, "get_watch", { watchId });
    expect(got.structuredContent).toMatchObject({ watchId, status: "active", label: LABEL });
    const listed = await callTool(owner, "list_watches", {});
    expect((listed.structuredContent as { watches: WatchView[] }).watches).toEqual([
      expect.objectContaining({ watchId, status: "active", condition: CONDITION }),
    ]);

    // Another connection with watches on sees none of it and cannot touch it.
    const theirs = await callTool(neighbour, "list_watches", {});
    expect((theirs.structuredContent as { watches: WatchView[] }).watches).toEqual([]);
    await expectRefused(callTool(neighbour, "get_watch", { watchId }));
    await expectRefused(callTool(neighbour, "update_watch", { watchId, paused: true }));
    await expectRefused(callTool(neighbour, "delete_watch", { watchId }));
    const still = await callTool(owner, "get_watch", { watchId });
    expect((still.structuredContent as WatchView).status).toBe("active");
  }, 300_000);

  test("events/subscribe verifies each dialect's endpoint before registering it", async () => {
    receiver.expectSecret(mcpHook.path, mcpHook.secret);
    receiver.expectSecret(chatgptHook.path, chatgptHook.secret);

    const mcp = await eventsRpc(
      harness.gatewayUrl,
      owner,
      "events/subscribe",
      {
        name: EVENT,
        arguments: { watchId },
        delivery: {
          mode: "webhook",
          url: `${receiver.origin}${mcpHook.path}`,
          secret: mcpHook.secret,
        },
      },
      "mcp",
    );
    expect(mcp.error, JSON.stringify(mcp)).toBeUndefined();
    expect(mcp.result).toMatchObject({
      id: expect.stringMatching(/^sub_/),
      refreshBefore: expect.any(String),
      cursor: expect.stringMatching(/^c1_/),
    });
    mcpSubscription = { id: mcp.result!["id"] as string };
    expect(mcp.result!["cursor"]).toEqual(expect.stringMatching(/^c1_/));
    const mcpChallenge = receiver.posts.find(
      (post) => post.path === mcpHook.path && post.json["type"] === "verification",
    );
    expect(mcpChallenge?.signatureValid, "the challenge was not signed with the secret").toBe(true);
    expect(mcpChallenge?.headers["x-mcp-subscription-id"]).toBe(mcpSubscription.id);

    const chatgpt = await eventsRpc(
      harness.gatewayUrl,
      owner,
      "events/subscribe",
      {
        name: EVENT,
        delivery: {
          mode: "webhook",
          url: `${receiver.origin}${chatgptHook.path}`,
          secret: chatgptHook.secret,
        },
      },
      "chatgpt",
    );
    expect(chatgpt.error, JSON.stringify(chatgpt)).toBeUndefined();
    chatgptSubscriptionId = chatgpt.result!["id"] as string;
    expect(
      receiver.posts.some(
        (post) =>
          post.path === chatgptHook.path &&
          post.json["type"] === "verification" &&
          post.signatureValid,
      ),
    ).toBe(true);

    // A plain-HTTP callback outside the trusted origins is refused outright.
    const untrusted = await eventsRpc(
      harness.gatewayUrl,
      owner,
      "events/subscribe",
      {
        name: EVENT,
        delivery: { mode: "webhook", url: "http://127.0.0.1:9/hooks", secret: newSecret() },
      },
      "mcp",
    );
    expect(untrusted.error?.code).toBe(-32602);
  }, 60_000);

  test("a firing reaches both webhooks signed", async () => {
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-watch-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title: OWN_MAIL_TITLE,
      content: "The Studio Northstar parcel left the warehouse this morning.",
    });

    // The watch also fires on mail the corpus already holds. A connection's
    // firing is stamped with when the watch noticed it, and that backlog can be
    // noticed in the same pass as the pushed mail, so neither the time nor the
    // event log's order tells the firings apart. The test follows the one whose
    // evidence is its own mail: asking about another would hand the replay agent
    // that mail's text, which can route it to an unrelated cassette.
    const checked = new Set<string>();
    const ownFiringId = await waitFor(
      "the firing for the pushed mail",
      async () => {
        const { watch } = await harness.gatewayJson<{
          watch: {
            delivery: { firings: Array<{ firingId: string; subscriptionId: string }> } | null;
          };
        }>(`/admin/watch/watches/${encodeURIComponent(watchId)}`);
        const subscriptionId = watch.delivery?.firings[0]?.subscriptionId;
        if (subscriptionId === undefined) return undefined;
        // Every firing of this watch reaches its MCP webhook, so the receiver
        // holds the ids of firings the watch's ten most recent no longer list.
        const firingIds = new Set([
          ...watch.delivery!.firings.map((firing) => firing.firingId),
          ...receiver.posts.flatMap((post) => {
            const data = post.json["data"] as { watchId?: string; firingId?: string } | undefined;
            return post.path === mcpHook.path && data?.watchId === watchId && data.firingId
              ? [data.firingId]
              : [];
          }),
        ]);
        for (const firingId of firingIds) {
          if (checked.has(firingId)) continue;
          const { firing } = await harness.gatewayJson<{
            firing: { evidenceDocuments: Array<{ title: string }> };
          }>(
            `/admin/privacy/subscriptions/${encodeURIComponent(subscriptionId)}/firings/${encodeURIComponent(firingId)}`,
          );
          if (firing.evidenceDocuments.some((document) => document.title === OWN_MAIL_TITLE)) {
            return firingId;
          }
          checked.add(firingId);
        }
        return undefined;
      },
      180_000,
    );
    const mcpEvent = await waitFor(
      "the event delivery to the MCP webhook",
      () =>
        receiver.posts.find(
          (post) =>
            post.path === mcpHook.path &&
            post.json["name"] === EVENT &&
            (post.json["data"] as { firingId?: string } | undefined)?.firingId === ownFiringId,
        ),
      120_000,
    );
    expect(mcpEvent.signatureValid, "the event was not signed with the secret").toBe(true);
    expect(mcpEvent.headers["x-mcp-subscription-id"]).toBe(mcpSubscription.id);
    expect(Number(mcpEvent.headers["webhook-timestamp"])).toBeGreaterThan(Date.now() / 1000 - 600);
    expect(mcpEvent.json).toMatchObject({
      eventId: expect.any(String),
      name: EVENT,
      timestamp: expect.any(String),
      cursor: expect.stringMatching(/^c1_/),
      data: {
        watchId,
        firingId: expect.any(String),
        condition: CONDITION,
        label: LABEL,
        matchCount: expect.any(Number),
      },
    });
    const data = mcpEvent.json["data"] as { firingId: string };
    fired = { eventId: mcpEvent.json["eventId"] as string, firingId: data.firingId };
    // Identifiers only: nothing the watch matched travels in the event.
    expect(mcpEvent.body).not.toContain("Studio Northstar");
    // The published dialect gives each message its own id.
    expect(mcpEvent.headers["webhook-id"]).not.toBe(fired.eventId);

    const chatgptEvent = await waitFor(
      "the event delivery to the ChatGPT webhook",
      () =>
        receiver.posts.find(
          (post) => post.path === chatgptHook.path && post.json["eventId"] === fired.eventId,
        ),
      60_000,
    );
    expect(chatgptEvent.signatureValid).toBe(true);
    expect(chatgptEvent.headers["x-mcp-subscription-id"]).toBe(chatgptSubscriptionId);
    // The ChatGPT dialect's message id is the event's own.
    expect(chatgptEvent.headers["webhook-id"]).toBe(fired.eventId);

    // Nothing reached the neighbour's connection: it registered no webhook,
    // and the event belongs to the owner's connection alone.
    expect(receiver.posts.filter((post) => post.json["eventId"] === fired.eventId)).toHaveLength(2);

    const counted = await callTool(owner, "get_watch", { watchId });
    expect((counted.structuredContent as WatchView).firingCount).toBeGreaterThanOrEqual(1);
  }, 300_000);

  test("ask_omnesis answers about the firing only for the connection that owns it", async () => {
    const answered = await callTool(owner, "ask_omnesis", {
      question: QUESTION,
      requestId: `fictional-firing-question-${randomUUID()}`,
      firingId: fired.firingId,
    });
    expect(answered.isError, JSON.stringify(answered)).not.toBe(true);
    const outcome = answered.structuredContent as { status?: string; approvalId?: string };
    if (outcome.status === "approval_required" && outcome.approvalId) {
      // Held for the owner: say what the review saw, so a failure in CI
      // carries its reason.
      const held = await harness.gatewayJson<unknown>(
        `/admin/privacy/approvals/${encodeURIComponent(outcome.approvalId)}`,
      );
      throw new Error(`the firing's answer was held for approval: ${JSON.stringify(held)}`);
    }
    expect(answered.structuredContent).toMatchObject({
      status: "released_with_reductions",
      answer: RELEASED_ANSWER,
    });

    await expectRefused(
      callTool(answerOnly, "ask_omnesis", {
        question: QUESTION,
        requestId: `fictional-firing-question-${randomUUID()}`,
        firingId: fired.firingId,
      }),
    );
    await expectRefused(
      callTool(neighbour, "ask_omnesis", {
        question: QUESTION,
        requestId: `fictional-firing-question-${randomUUID()}`,
        firingId: fired.firingId,
      }),
    );
  }, 180_000);

  test("the owner pauses and resumes its watch", async () => {
    const paused = await callTool(owner, "update_watch", { watchId, paused: true });
    expect(paused.isError, JSON.stringify(paused)).not.toBe(true);
    expect(paused.structuredContent).toMatchObject({ watchId, status: "paused" });
    expect(
      ((await callTool(owner, "get_watch", { watchId })).structuredContent as WatchView).status,
    ).toBe("paused");
    const resumed = await callTool(owner, "update_watch", { watchId, paused: false });
    expect(resumed.isError, JSON.stringify(resumed)).not.toBe(true);
    expect(resumed.structuredContent).toMatchObject({ watchId, status: "active" });
  }, 60_000);

  test("events/unsubscribe removes a webhook once", async () => {
    const params = {
      name: EVENT,
      delivery: { url: `${receiver.origin}${chatgptHook.path}` },
    };
    // A 2026-07-28 request names its event in Mcp-Name, and must name it right.
    const misnamed = await eventsRpc(
      harness.gatewayUrl,
      owner,
      "events/unsubscribe",
      params,
      "mcp",
      "fictional.other.event",
    );
    expect(misnamed.error?.code, JSON.stringify(misnamed)).toBe(-32020);

    const removed = await eventsRpc(harness.gatewayUrl, owner, "events/unsubscribe", params, "mcp");
    expect(removed.error, JSON.stringify(removed)).toBeUndefined();
    // Nothing but the 2026-07-28 result envelope comes back.
    expect(removed.result).toMatchObject({ resultType: "complete" });
    const again = await eventsRpc(harness.gatewayUrl, owner, "events/unsubscribe", params, "mcp");
    expect(again.error).toMatchObject({ code: -32023, data: { kind: "subscription" } });
  }, 60_000);

  test("the owner deletes a watch, and it is gone for the operator too", async () => {
    const created = await untilCompiled(
      await callTool(owner, "create_watch", {
        condition: SECOND_CONDITION,
        requestId: `fictional-invoice-${randomUUID()}`,
      }),
      (id) => callTool(owner, "get_watch", { watchId: id }),
    );
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const doomed = (created.structuredContent as WatchView).watchId;
    expect(doomed).not.toBe(watchId);
    const operatorWatches = async () =>
      (
        await harness.gatewayJson<{ watches: Array<{ id: string }> }>("/admin/watch/watches")
      ).watches.map((watch) => watch.id);
    expect(await operatorWatches()).toContain(doomed);

    const deleted = await callTool(owner, "delete_watch", { watchId: doomed });
    expect(deleted.isError, JSON.stringify(deleted)).not.toBe(true);
    expect(deleted.structuredContent).toEqual({ watchId: doomed, deleted: true });
    const listed = await callTool(owner, "list_watches", {});
    expect(
      (listed.structuredContent as { watches: WatchView[] }).watches.map((view) => view.watchId),
    ).toEqual([watchId]);
    expect(await operatorWatches()).not.toContain(doomed);
    expect(await operatorWatches()).toContain(watchId);
    await expectRefused(callTool(owner, "get_watch", { watchId: doomed }));
  }, 300_000);

  test("a client Omnesis cannot push to finds its firings by polling, with its sign-in or a ticket", async () => {
    const start = await eventsRpc(
      harness.gatewayUrl,
      undeclared,
      "events/poll",
      { name: EVENT, cursor: null },
      "none",
    );
    expect(start.error, JSON.stringify(start)).toBeUndefined();
    const cursor = start.result!["cursor"] as string;

    const created = await untilCompiled(
      await callTool(undeclared, "create_watch", {
        condition: CONDITION,
        label: LABEL,
        requestId: `fictional-polling-${randomUUID()}`,
      }),
      (id) => callTool(undeclared, "get_watch", { watchId: id }),
    );
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const polledWatchId = (created.structuredContent as WatchView).watchId;
    await approveConnectionWatch(undeclared.grantId);

    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-polled-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title: OWN_MAIL_TITLE,
      content: "The Studio Northstar parcel reached the depot this afternoon.",
    });

    // A model checks with check_watch_firings; a firing nobody asked about
    // stays listed, and says it was seen once it has been handed over.
    let lastCheck: unknown = null;
    const first = await waitFor(
      "a firing listed by check_watch_firings",
      async () => {
        const checked = await callTool(undeclared, "check_watch_firings", {});
        expect(checked.isError, JSON.stringify(checked)).not.toBe(true);
        lastCheck = checked.structuredContent;
        const { firings } = checked.structuredContent as {
          firings: Array<{ watchId: string; firingId: string; seenBefore: boolean }>;
        };
        return firings.length > 0 ? firings : undefined;
      },
      180_000,
    ).catch(async (error: unknown) => {
      const { watch } = await harness.gatewayJson<{ watch: unknown }>(
        `/admin/watch/watches/${encodeURIComponent(polledWatchId)}`,
      );
      throw new Error(
        `${String(error)}; last check ${JSON.stringify(lastCheck)}; watch ${JSON.stringify(watch).slice(0, 3000)}`,
      );
    });
    expect(first[0]).toMatchObject({ watchId: polledWatchId, seenBefore: false });
    const again = (await callTool(undeclared, "check_watch_firings", {})).structuredContent as {
      firings: Array<{ firingId: string; seenBefore: boolean }>;
    };
    expect(again.firings.find((firing) => firing.firingId === first[0]!.firingId)).toMatchObject({
      seenBefore: true,
    });

    // A keeper that polls is its watch's route, which the operator sees.
    const { watch } = await harness.gatewayJson<{
      watch: { delivery: { route: { kind: string } } | null };
    }>(`/admin/watch/watches/${encodeURIComponent(polledWatchId)}`);
    expect(watch.delivery?.route.kind).toBe("poll");

    // A script polls from its cursor with the same sign-in and gets the
    // firing events, oldest first.
    const polled = await eventsRpc(
      harness.gatewayUrl,
      undeclared,
      "events/poll",
      { name: EVENT, cursor, waitMs: 5_000 },
      "none",
    );
    expect(polled.error, JSON.stringify(polled)).toBeUndefined();
    const events = polled.result!["events"] as Array<{
      data: { watchId: string; firingId: string };
    }>;
    expect(events.map((event) => event.data.firingId)).toContain(first[0]!.firingId);
    expect(events.every((event) => event.data.watchId === polledWatchId)).toBe(true);

    // Or with a receive-only ticket for this one watch, and no sign-in.
    const issued = await callTool(undeclared, "get_watch_ticket", { watchId: polledWatchId });
    expect(issued.isError, JSON.stringify(issued)).not.toBe(true);
    const ticket = issued.structuredContent as { ticket: string; resource: string };
    expect(ticket.ticket).toMatch(/^omtk_/);
    const ticketPoll = await ticketRpc(ticket.ticket, ticket.resource, "events/poll", {
      name: EVENT,
      cursor,
    });
    expect(ticketPoll.error, JSON.stringify(ticketPoll)).toBeUndefined();
    expect(
      (ticketPoll.result!["events"] as Array<{ data: { firingId: string } }>).map(
        (event) => event.data.firingId,
      ),
    ).toContain(first[0]!.firingId);
    // The ticket receives and nothing else.
    const toolCall = await ticketRpc(ticket.ticket, ticket.resource, "tools/list", {});
    expect(toolCall.result?.["tools"] ?? []).toEqual([]);

    // The owner's connection never sees this connection's firings.
    const theirs = (await callTool(neighbour, "check_watch_firings", {})).structuredContent as {
      firings: unknown[];
    };
    expect(theirs.firings).toEqual([]);
  }, 300_000);

  test("revoking the connection terminates its MCP webhook and retires its watch", async () => {
    const before = receiver.posts.length;
    await revokeAccess(harness.gatewayUrl, owner.portal, { kind: "grant", id: owner.grantId });

    // The sweep runs from the delivery drain, every second in this suite.
    const terminated = await waitFor(
      "the terminated envelope",
      () =>
        receiver.posts
          .slice(before)
          .find((post) => post.path === mcpHook.path && post.json["type"] === "terminated"),
      30_000,
    );
    expect(terminated.signatureValid).toBe(true);
    expect(terminated.headers["x-mcp-subscription-id"]).toBe(mcpSubscription.id);
    expect(terminated.json).toMatchObject({
      type: "terminated",
      error: { code: -32024 },
    });

    const { subscription } = await harness.gatewayJson<{ subscription: { status: string } }>(
      `/admin/privacy/subscriptions/${encodeURIComponent(subscriptionId)}`,
    );
    expect(subscription.status).toBe("revoked");
    await waitFor(
      "the watch definition's removal",
      async () => {
        const { watches } = await harness.gatewayJson<{ watches: Array<{ id: string }> }>(
          "/admin/watch/watches",
        );
        return watches.some((watch) => watch.id === watchId) ? undefined : true;
      },
      30_000,
    );
    // A ChatGPT endpoint has no control envelope; it is simply no longer sent to.
    expect(
      receiver.posts
        .slice(before)
        .filter((post) => post.path === chatgptHook.path && post.json["type"] === "terminated"),
    ).toEqual([]);
  }, 90_000);
});
