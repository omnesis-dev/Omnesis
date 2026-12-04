// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Watches kept by the agents of an agent host, on a real gateway.
 *
 * One connection is bound to a fictional agent host that calls for two
 * agents acting for the same person. Each agent asks for a watch, naming its
 * own thread. Agent A registers its own webhook; agent B registers none, so
 * its firings go to the hook the owner set on the connection. A new email
 * fires both watches: each firing reaches only its own agent's receiver and
 * names the person, the agent and the thread. Agent B cannot read A's watch
 * or ask about A's firing. Denying agent A holds only A's watch; granting it
 * again resumes it.
 *
 * Substituted, at the production inference seam: the `watch-compiler`
 * model that compiles each condition, by a scripted server answering a fixed
 * Watch V2 document, and the `privacy-reviewer`, by a scripted verdict server
 * that allows everything. The agent behind Answer is the universe's replay
 * cassettes. Both receivers are loopback servers in this test.
 */

import "./synth-env.js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { FictionalAgentHost } from "@omnesis/gateway/src/access/host-identity-test-host.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, portalJson, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

const EVENT = "omnesis.watch.fired";
const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const PERSON = "maya.reeves@example.com";
const AGENT_A = "instance:planner-a";
const AGENT_B = "instance:scribe-b";
const THREAD_A = "thread-planner-0001";
const THREAD_B = "thread-scribe-0002";
const CONDITION_A = "Tell me whenever a new email arrives in my Gmail inbox";
const CONDITION_B = "Tell me when any new Gmail email lands";
const QUESTION = "When is the Halden Press order due to arrive?";

/** Answer over every source, keeping watches the privacy policy decides. */
const WATCHING_RULES = [
  {
    capability: "answer" as const,
    sources: { mode: "all" as const, sourceIds: [] },
    release: { mode: "unreviewed" as const },
    watches: "policy" as const,
  },
];

function compiledWatch(name: string): Record<string, unknown> {
  return {
    decision: "compile",
    watch: {
      name,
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
}

const ALLOW = {
  decision: "allow",
  confidence: 0.95,
  findings: [
    {
      category: "new mail",
      detailLevel: "existence",
      subject: "user",
      disposition: "allow",
      description: "Whether a new email arrived.",
    },
  ],
  rationale: "The fictional policy allows new-mail signals.",
};

// ── Loopback receivers ──────────────────────────────────────────────────────

interface ReceivedPost {
  path: string;
  json: Record<string, unknown>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function signedBy(secret: string, req: IncomingMessage, body: string): boolean {
  const id = req.headers["webhook-id"];
  const timestamp = req.headers["webhook-timestamp"];
  const signatures = req.headers["webhook-signature"];
  if (typeof id !== "string" || typeof timestamp !== "string" || typeof signatures !== "string") {
    return false;
  }
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const expected = `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`, "utf8").digest("base64")}`;
  return signatures.split(" ").includes(expected);
}

/** A receiver that accepts a POST to a path only when it is signed with that path's secret. */
async function startReceiver(): Promise<{
  origin: string;
  posts: ReceivedPost[];
  secrets: Map<string, string>;
  close(): Promise<void>;
}> {
  const posts: ReceivedPost[] = [];
  const secrets = new Map<string, string>();
  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(body) as Record<string, unknown>;
      } catch {
        // Kept empty; the assertions say what was expected.
      }
      const path = req.url ?? "/";
      const secret = secrets.get(path);
      const valid = secret !== undefined && signedBy(secret, req, body);
      if (valid) posts.push({ path, json });
      res.writeHead(valid ? 200 : 401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(json["type"] === "verification" ? { challenge: json["challenge"] } : {}),
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("receiver did not bind");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    posts,
    secrets,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// ── The agent host ──────────────────────────────────────────────────────────

interface ToolResponse {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}

interface WatchView {
  watchId: string;
  status: string;
  thread: string | null;
  route: { kind: string; host?: string };
}

/**
 * The agent host's one MCP session. Each tool call carries an assertion for
 * the agent making it, as the real host attaches one.
 */
class HostSession {
  private next: string | null = null;
  readonly client: Client;
  readonly transport: StreamableHTTPClientTransport;

  constructor(
    gatewayUrl: string,
    authorized: AuthorizedMcpClient,
    private readonly host: FictionalAgentHost,
    private readonly audience: string,
  ) {
    this.transport = new StreamableHTTPClientTransport(new URL(`${gatewayUrl}/mcp`), {
      authProvider: authorized.provider,
      onInsufficientScope: "throw",
      fetch: (url, init) => {
        const assertion = this.next;
        if (assertion && typeof init?.body === "string" && isToolCall(init.body)) {
          this.next = null;
          const headers = new Headers(init.headers);
          headers.set("X-Agent-Host-Identity", assertion);
          return fetch(url, { ...init, headers });
        }
        return fetch(url, init);
      },
    });
    // Watch tools are offered only to a client that declares MCP Events.
    this.client = new Client(
      { name: "fictional-agent-host", version: "1.0.0" },
      {
        versionNegotiation: { mode: { pin: "2026-07-28" } },
        defaultCacheTtlMs: 0,
        capabilities: { extensions: { [EVENTS_EXTENSION]: {} } } as never,
      },
    );
  }

  connect(): Promise<void> {
    return this.client.connect(this.transport);
  }

  mint(agent: string): string {
    return this.host.mint({ audience: this.audience, person: PERSON, agents: [agent] });
  }

  call(agent: string, name: string, args: Record<string, unknown>): Promise<ToolResponse> {
    this.next = this.mint(agent);
    return this.client.callTool({ name, arguments: args }) as Promise<ToolResponse>;
  }

  async close(): Promise<void> {
    await Promise.allSettled([this.client.close(), this.transport.close()]);
  }
}

function isToolCall(body: string): boolean {
  try {
    return (JSON.parse(body) as { method?: unknown }).method === "tools/call";
  } catch {
    return false;
  }
}

function textOf(result: ToolResponse): string {
  return (result.content ?? []).map((part) => part.text ?? "").join("\n");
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

describe("watches kept by the agents of an agent host", () => {
  const agentSecret = `whsec_${randomBytes(32).toString("base64")}`;
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let reviewer: OpenAiServerHandle;
  let receiver: Awaited<ReturnType<typeof startReceiver>>;
  let host: FictionalAgentHost;
  let authorized: AuthorizedMcpClient;
  let session: HostSession;
  let audience: string;
  let watchingLevel = "";
  let watchA = "";
  let watchB = "";
  let firingA = "";

  async function grant(agent: string, levelId: string | null): Promise<void> {
    await portalJson(
      harness.gatewayUrl,
      authorized.portal,
      `/admin/access/connections/${authorized.principalId}/host-agents`,
      { person: PERSON, agent, levelId },
      "PUT",
    );
  }

  /**
   * One `events/*` call as one agent of the host, as a client declaring the
   * Events extension makes it; with no agent, it carries no identity at all.
   */
  async function eventsRpc(
    agent: string | null,
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
    const token = authorized.provider.savedTokens?.access_token;
    if (!token) throw new Error("The connection holds no access token.");
    const response = await fetch(`${harness.gatewayUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        "Mcp-Name": String(params["name"] ?? ""),
        ...(agent ? { "X-Agent-Host-Identity": session.mint(agent) } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "fictional-agent-host", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { [EVENTS_EXTENSION]: {} },
            },
          },
        },
      }),
    });
    const text = await response.text();
    if (text.trimStart().startsWith("{")) return JSON.parse(text) as { result?: unknown };
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const message = JSON.parse(line.slice(5)) as { id?: unknown; result?: unknown };
      if (message.id === 1) return message;
    }
    throw new Error(`${method} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  async function watchStatus(watchId: string): Promise<string> {
    const { watch } = await harness.gatewayJson<{ watch: { status: string } }>(
      `/admin/watch/watches/${encodeURIComponent(watchId)}`,
    );
    return watch.status;
  }

  async function pushMail(title: string): Promise<void> {
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-agent-host-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title,
      content: "A parcel is on its way.",
    });
  }

  /** The real (not test) firings a path received for a watch. */
  function firingsAt(path: string, watchId: string): Array<Record<string, unknown>> {
    return receiver.posts
      .filter((post) => post.path === path && post.json["name"] === EVENT)
      .map((post) => post.json["data"] as Record<string, unknown>)
      .filter((data) => !data["test"] && data["watchId"] === watchId);
  }

  async function create(agent: string, condition: string, thread: string): Promise<WatchView> {
    const created = await session.call(agent, "create_watch", {
      condition,
      requestId: `fictional-${agent.replace(/\W/gu, "-")}-${randomUUID()}`,
      target: { thread },
    });
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const view = created.structuredContent as WatchView;
    const active = await waitFor(
      `${agent}'s watch to start`,
      async () => {
        const got = (await session.call(agent, "get_watch", { watchId: view.watchId }))
          .structuredContent as WatchView | undefined;
        return got?.status === "active" ? got : undefined;
      },
      90_000,
    );
    const { watch } = await harness.gatewayJson<{
      watch: {
        delivery?: { firingEstimate?: { perDay: number | null; requiresOwnerApproval: boolean } };
      };
    }>(`/admin/watch/watches/${encodeURIComponent(active.watchId)}`);
    expect(watch.delivery?.firingEstimate?.perDay).toEqual(expect.any(Number));
    expect(watch.delivery?.firingEstimate?.perDay).toBeLessThanOrEqual(10_000);
    expect(watch.delivery?.firingEstimate?.requiresOwnerApproval).toBe(false);
    return active;
  }

  beforeAll(async () => {
    receiver = await startReceiver();
    receiver.secrets.set("/hooks/agent-a", agentSecret);
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        const prompt = promptTextOf(messages);
        const name = prompt.includes(CONDITION_A)
          ? "planner-gmail"
          : prompt.includes(CONDITION_B)
            ? "scribe-gmail"
            : null;
        if (name === null) return { kind: "text", text: "Nothing to do." };
        return {
          kind: "text",
          text: `\`\`\`json\n${JSON.stringify(compiledWatch(name), null, 2)}\n\`\`\``,
        };
      },
    });
    reviewer = await startOpenAiServer({
      modelId: "scripted-privacy-reviewer",
      respond: (messages) =>
        messages.some((message) => message.role === "tool")
          ? { kind: "text", text: "Recorded." }
          : { kind: "tool", name: "submit_privacy_review", args: ALLOW },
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
        gateway: {
          watch: {
            maxAutoApprovedFiringsPerDay: 10_000,
            wake: { dailyCap: 10_000, perWatchDailyCap: 10_000 },
          },
        },
      },
      extraInference: {
        backends: {
          "watch-compiler": { type: "http", url: compiler.url },
          verdicts: { type: "http", url: reviewer.url },
        },
        assignments: {
          "privacy-reviewer": `verdicts/${reviewer.modelId}`,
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
    const gmail = harness.getSourceIds().filter((id) => id.startsWith("gmail:"));
    expect(gmail).not.toHaveLength(0);
    for (const id of gmail) await harness.triggerSyncAndWait(id, 60_000);

    // A bootstrap batch can share one observation timestamp. Seed two distinct
    // materialization turns so policy tests have a measured rate, not an
    // unknown rate that correctly requires a separate owner decision.
    async function replayHistory() {
      try {
        return await harness.gatewayJson<{ window: { events: number; observedMs: number } }>(
          "/admin/watch/preflight",
          {
            method: "POST",
            body: JSON.stringify({
              dsl: { watch: compiledWatch("fixture-history")["watch"] },
              days: 90,
            }),
          },
        );
      } catch {
        return undefined;
      }
    }
    await pushMail("Fictional replay seed one");
    await waitFor(
      "the first replay seed to materialize",
      async () => {
        const report = await replayHistory();
        return report && report.window.events > 0 ? report : undefined;
      },
      60_000,
    );
    await pushMail("Fictional replay seed two");
    await waitFor(
      "a measured replay observation span",
      async () => {
        const report = await replayHistory();
        return report && report.window.observedMs > 0 ? report : undefined;
      },
      60_000,
    );

    host = new FictionalAgentHost();
    await host.start();
    audience = `${harness.gatewayUrl}/mcp`;
    authorized = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional agent host",
        grantName: "Agent host watches",
        credentialLabel: "Fictional agent host",
        capabilities: ["answer"],
        rules: WATCHING_RULES,
      },
    );
    await portalJson(
      harness.gatewayUrl,
      authorized.portal,
      `/admin/access/connections/${authorized.principalId}/host-identity`,
      { issuer: host.issuer, audience: `${audience}/` },
      "PUT",
    );
    watchingLevel = (
      await portalJson<{ level: { id: string } }>(
        harness.gatewayUrl,
        authorized.portal,
        "/admin/access/levels",
        { name: "Fictional watching agent", rules: WATCHING_RULES },
      )
    ).level.id;
    await grant(AGENT_A, watchingLevel);
    await grant(AGENT_B, watchingLevel);

    session = new HostSession(harness.gatewayUrl, authorized, host, audience);
    await session.connect();
  }, 300_000);

  afterAll(async () => {
    await session?.close();
    if (authorized) {
      await Promise.allSettled([authorized.client.close(), authorized.transport.close()]);
    }
    await host?.stop();
    await harness?.destroy();
    await compiler?.close();
    await reviewer?.close();
    await receiver?.close();
  }, 30_000);

  test("each agent keeps its own watch, with its thread, out of the other's reach", async () => {
    const a = await create(AGENT_A, CONDITION_A, THREAD_A);
    const b = await create(AGENT_B, CONDITION_B, THREAD_B);
    watchA = a.watchId;
    watchB = b.watchId;
    expect(a.thread).toBe(THREAD_A);
    expect(b.thread).toBe(THREAD_B);

    const listedA = (await session.call(AGENT_A, "list_watches", {})).structuredContent as {
      watches: WatchView[];
    };
    expect(listedA.watches.map((watch) => watch.watchId)).toEqual([watchA]);

    const peek = await session.call(AGENT_B, "get_watch", { watchId: watchA });
    expect(peek.isError).toBe(true);
    expect(JSON.stringify(peek)).not.toContain(CONDITION_A);
    const pause = await session.call(AGENT_B, "update_watch", { watchId: watchA, paused: true });
    expect(pause.isError).toBe(true);
    const remove = await session.call(AGENT_B, "delete_watch", { watchId: watchA });
    expect(remove.isError).toBe(true);
    expect(await watchStatus(watchA)).toBe("active");
  }, 300_000);

  test("refuses an event subscription that carries no identity from the host", async () => {
    const refused = await eventsRpc(null, "events/subscribe", {
      name: EVENT,
      arguments: {},
      delivery: {
        mode: "webhook",
        url: `${receiver.origin}/hooks/unidentified`,
        secret: agentSecret,
      },
    });
    expect(refused.result).toBeUndefined();
    expect(refused.error).toMatchObject({
      code: -32024,
      message: expect.stringContaining("needs the host's identity assertion"),
    });
    expect(receiver.posts.some((post) => post.path === "/hooks/unidentified")).toBe(false);
  });

  test("each firing reaches only its own agent's receiver, naming the person, agent and thread", async () => {
    const subscribed = await eventsRpc(AGENT_A, "events/subscribe", {
      name: EVENT,
      arguments: {},
      delivery: { mode: "webhook", url: `${receiver.origin}/hooks/agent-a`, secret: agentSecret },
    });
    expect(subscribed.error, JSON.stringify(subscribed)).toBeUndefined();

    const hook = await portalJson<{ secret: string; hook: { host: string } }>(
      harness.gatewayUrl,
      authorized.portal,
      `/admin/access/connections/${authorized.principalId}/hook`,
      { url: `${receiver.origin}/hooks/connection` },
      "PUT",
    );
    expect(hook.secret).toMatch(/^whsec_/u);
    receiver.secrets.set("/hooks/connection", hook.secret);

    const routedA = (await session.call(AGENT_A, "get_watch", { watchId: watchA }))
      .structuredContent as WatchView;
    const routedB = (await session.call(AGENT_B, "get_watch", { watchId: watchB }))
      .structuredContent as WatchView;
    expect(routedA.route.kind).toBe("webhook");
    expect(routedB.route.kind).toBe("hook");

    await pushMail("Your order has shipped");
    const [deliveredA] = await waitFor(
      "agent A's firing at its webhook",
      () => {
        const got = firingsAt("/hooks/agent-a", watchA);
        return got.length > 0 ? got : undefined;
      },
      180_000,
    );
    const [deliveredB] = await waitFor(
      "agent B's firing at the connection's hook",
      () => {
        const got = firingsAt("/hooks/connection", watchB);
        return got.length > 0 ? got : undefined;
      },
      180_000,
    );
    expect(deliveredA).toMatchObject({ person: PERSON, agent: AGENT_A, thread: THREAD_A });
    expect(deliveredB).toMatchObject({ person: PERSON, agent: AGENT_B, thread: THREAD_B });
    // Neither receiver got the other agent's firing.
    expect(firingsAt("/hooks/agent-a", watchB)).toEqual([]);
    expect(firingsAt("/hooks/connection", watchA)).toEqual([]);
    firingA = String(deliveredA!["firingId"]);
  }, 300_000);

  test("only the agent that keeps a watch may ask about its firing", async () => {
    const refused = await session.call(AGENT_B, "ask_omnesis", {
      question: QUESTION,
      requestId: `fictional-b-asks-${randomUUID()}`,
      firingId: firingA,
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("No firing with that id");

    const answered = await session.call(AGENT_A, "ask_omnesis", {
      question: QUESTION,
      requestId: `fictional-a-asks-${randomUUID()}`,
      firingId: firingA,
    });
    expect(answered.isError, JSON.stringify(answered)).not.toBe(true);
  }, 180_000);

  test("denying an agent holds only its watches, and granting it again resumes them", async () => {
    await grant(AGENT_A, null);
    await waitFor(
      "agent A's watch to be held",
      async () => ((await watchStatus(watchA)) === "paused" ? true : undefined),
      60_000,
    );
    expect(await watchStatus(watchB)).toBe("active");

    const before = firingsAt("/hooks/agent-a", watchA).length;
    await pushMail("Your invoice is ready");
    await waitFor(
      "agent B's second firing",
      () => (firingsAt("/hooks/connection", watchB).length >= 2 ? true : undefined),
      180_000,
    );
    expect(firingsAt("/hooks/agent-a", watchA)).toHaveLength(before);

    await grant(AGENT_A, watchingLevel);
    await waitFor(
      "agent A's watch to resume",
      async () => ((await watchStatus(watchA)) === "active" ? true : undefined),
      60_000,
    );
    await pushMail("Your parcel was delivered");
    await waitFor(
      "agent A's firing after it resumed",
      () => (firingsAt("/hooks/agent-a", watchA).length > before ? true : undefined),
      180_000,
    );
  }, 600_000);
});
