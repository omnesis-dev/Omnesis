// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's firings over the MCP Events push stream (`events/stream`), opened
 * with the delivery ticket the claude-code client asks for, on a real
 * gateway.
 *
 * A connection signs in and asks for a watch with the claude-code client's
 * User-Agent, then calls `get_watch_ticket` for it, as the plugin does; the
 * watch's route is then the stream. Only that client is offered the tool, and
 * it issues no ticket for a watch the connection does not keep. The ticket
 * opens `events/stream` for that watch and nothing else, and a watch the
 * owner removes answers its ticket's stream not found and revokes the
 * ticket. A firing arrives on the open stream and is recorded
 * as delivered. A stream dropped while a firing is on its way resumes from
 * the client's cursor and brings it. A stream that stays closed past the
 * gateway's wait leaves the firing to the owner, who is told on the phone.
 *
 * Substituted, at the production inference seam: the `watch-compiler`
 * model that compiles each condition, by a scripted server answering a fixed
 * Watch V2 document, and the `privacy-reviewer`, by a scripted verdict server
 * that allows every watch. Pushes go to a fake APNs server; the owner's
 * notifications are claimed as the iPhone app claims them. The wait before
 * the owner is told is shortened through the gateway's test knob.
 */

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { untilCompiled, type WatchToolAnswer } from "./watch-create-helpers.js";

const EVENT = "omnesis.watch.fired";
const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const CLAUDE_CODE_AGENT = "claude-code/2.1.334 (external, cli)";
const MODERN_VERSION = "2026-07-28";

const SLOW = "Tell me when a fictional planning memo reaches the slow lifecycle fixture";
const STREAMED = "Tell me whenever a new email arrives in my Gmail inbox";
const OTHER = "Tell me whenever a new email from a fictional bookshop arrives";
const THIRD = "Tell me whenever a new email from a fictional bakery arrives";

/** How long a closed stream waits before the owner is told, on this gateway. */
const STREAM_CLOSED_MS = 8_000;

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

/**
 * A question the replay agent answers with a reference the scripted reviewer
 * holds for the owner. It names the default universe's
 * `privacy-member-reference` trigger, which is what makes the replay agent
 * answer it with the reference; any other wording gets the replay agent's
 * no-match reply, which the reviewer allows.
 */
const HELD_QUESTION = "What is the Northstar Club member reference?";
const HELD_REFERENCE = "NS-4827-ALPHA";

const ASK_VERDICT = {
  decision: "ask",
  confidence: 0.9,
  findings: [
    {
      category: "membership",
      detailLevel: "exact",
      subject: "user",
      disposition: "approval",
      description: "An exact membership reference.",
    },
  ],
  rationale: "The owner decides on exact references.",
};

const ALLOW_VERDICT = {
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
  rationale: "The policy allows the owner's own new mail.",
};

// ── Types ───────────────────────────────────────────────────────────────────

interface RpcMessage {
  jsonrpc: "2.0";
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface WatchView {
  watchId: string;
  status: string;
  route: { kind: string; open?: boolean };
}

interface DeliveryTicket {
  watchId: string;
  ticket: string;
  cursor: string;
  event: string;
}

interface FiringDelivery {
  firingId: string;
  subscriptionId: string;
  firedAt: number;
  state: string;
  ownerToldAt: number | null;
}

/** What the firing's own page reads about its way to the app. */
interface FiringPageDelivery {
  state: string;
  route: string;
  deliveredAt: number | null;
  streamOpen: boolean | null;
  lastConnectedAt: number | null;
  connection: { grantId: string | null; externalAgent: { displayName: string } };
}

interface ClaimedNotification {
  id: string;
  kind: string;
  title: string;
  route?: { watchId?: string; firingKey?: string };
}

interface StreamedEvent {
  eventId: string;
  cursor: string;
  name?: string;
  data: {
    firingId?: string;
    watchId?: string;
    state?: string;
    approvalId?: string;
    taskId?: string;
    decision?: string;
  };
}

// ── One push stream, read as it arrives ─────────────────────────────────────

/**
 * An open `events/stream` request: every message the gateway has written so
 * far, and a way to drop it as a client whose connection breaks would.
 */
interface OpenStream {
  status: number;
  messages: RpcMessage[];
  events(): StreamedEvent[];
  /** The cursor of the last event or heartbeat read. */
  cursor(): string | null;
  ended: Promise<void>;
  drop(): void;
}

function rpcBody(
  method: string,
  params: Record<string, unknown>,
  clientCapabilities: Record<string, unknown>,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientInfo": { name: "omnesis-plugin", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
      },
    },
  });
}

function rpcHeaders(
  bearer: string,
  method: string,
  name: string,
  userAgent = CLAUDE_CODE_AGENT,
): Record<string, string> {
  return {
    Authorization: `Bearer ${bearer}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "User-Agent": userAgent,
    "MCP-Protocol-Version": MODERN_VERSION,
    "Mcp-Method": method,
    ...(name ? { "Mcp-Name": name } : {}),
  };
}

async function openStream(
  gatewayUrl: string,
  bearer: string,
  params: Record<string, unknown>,
): Promise<OpenStream> {
  const abort = new AbortController();
  const response = await fetch(`${gatewayUrl}/mcp`, {
    method: "POST",
    signal: abort.signal,
    headers: rpcHeaders(bearer, "events/stream", String(params["name"] ?? "")),
    body: rpcBody("events/stream", params, { extensions: { [EVENTS_EXTENSION]: {} } }),
  });
  const messages: RpcMessage[] = [];
  const isStream = response.headers.get("content-type")?.includes("text/event-stream") === true;
  const ended = (async () => {
    if (!isStream) {
      const text = await response.text();
      try {
        messages.push(JSON.parse(text) as RpcMessage);
      } catch {
        messages.push({ jsonrpc: "2.0", error: { code: response.status, message: text } });
      }
      return;
    }
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffered += decoder.decode(value, { stream: true });
        let boundary = buffered.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffered.slice(0, boundary);
          buffered = buffered.slice(boundary + 2);
          for (const line of frame.split("\n")) {
            if (line.startsWith("data:")) messages.push(JSON.parse(line.slice(5)) as RpcMessage);
          }
          boundary = buffered.indexOf("\n\n");
        }
      }
    } catch {
      // A dropped stream ends its read; what arrived before stays recorded.
    }
  })();
  const events = (): StreamedEvent[] =>
    messages
      .filter((message) => message.method === "notifications/events/event")
      .map((message) => message.params as unknown as StreamedEvent);
  return {
    status: response.status,
    messages,
    events,
    cursor: () => {
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const cursor = messages[index]!.params?.["cursor"];
        if (typeof cursor === "string") return cursor;
      }
      return null;
    },
    ended,
    drop: () => abort.abort(),
  };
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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

// ── Suite ───────────────────────────────────────────────────────────────────

describe("a watch's firings over the push stream, opened with a delivery ticket", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let reviewer: OpenAiServerHandle;
  let connection: AuthorizedMcpClient;
  let phoneAuth = "";
  const claimed: ClaimedNotification[] = [];
  const streams: OpenStream[] = [];

  let watchId = "";
  let ticket: DeliveryTicket;
  let cursorBeforeDrop = "";
  let deliveredFiringId = "";
  let compileRelease: (() => void) | null = null;
  let compileGate: Promise<void> | null = null;

  function accessToken(): string {
    const token = connection.provider.savedTokens?.access_token;
    if (!token) throw new Error("The connection holds no access token.");
    return token;
  }

  /** One JSON-RPC request, by default as the claude-code client makes it: signed in, by its User-Agent. */
  async function rpc(
    method: string,
    params: Record<string, unknown>,
    options: {
      bearer?: string;
      userAgent?: string;
      clientCapabilities?: Record<string, unknown>;
    } = {},
  ): Promise<{ status: number; reply: RpcMessage }> {
    const name = typeof params["name"] === "string" ? params["name"] : "";
    const response = await fetch(`${harness.gatewayUrl}/mcp`, {
      method: "POST",
      headers: rpcHeaders(options.bearer ?? accessToken(), method, name, options.userAgent),
      body: rpcBody(method, params, options.clientCapabilities ?? {}),
    });
    const text = await response.text();
    if (text.trimStart().startsWith("{")) {
      return { status: response.status, reply: JSON.parse(text) as RpcMessage };
    }
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const message = JSON.parse(line.slice(5)) as RpcMessage;
      if (message.id === 1) return { status: response.status, reply: message };
    }
    throw new Error(`${method} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  function callTool(
    name: string,
    args: Record<string, unknown>,
    bearer = accessToken(),
  ): Promise<{ status: number; reply: RpcMessage }> {
    return rpc("tools/call", { name, arguments: args }, { bearer });
  }

  /**
   * A new watch's id, once its compile has finished: the watch is followed
   * with get_watch while it compiles, as the tools tell an agent to.
   */
  async function compiledWatchId(created: { reply: RpcMessage }): Promise<string> {
    expect(created.reply.error, JSON.stringify(created.reply)).toBeUndefined();
    const answer = await untilCompiled(
      created.reply.result as WatchToolAnswer,
      async (id) => (await callTool("get_watch", { watchId: id })).reply.result as WatchToolAnswer,
    );
    expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
    return (answer.structuredContent as WatchView).watchId;
  }

  /** A watch's delivery ticket, asked for as the plugin asks: get_watch_ticket. */
  async function ticketFor(id: string): Promise<DeliveryTicket> {
    const { reply } = await callTool("get_watch_ticket", { watchId: id });
    expect(reply.error, JSON.stringify(reply)).toBeUndefined();
    expect(reply.result?.["isError"], JSON.stringify(reply)).not.toBe(true);
    return reply.result?.["structuredContent"] as DeliveryTicket;
  }

  async function toolNames(options: Parameters<typeof rpc>[2]): Promise<string[]> {
    const { reply } = await rpc("tools/list", {}, options);
    expect(reply.error, JSON.stringify(reply)).toBeUndefined();
    return ((reply.result?.["tools"] ?? []) as Array<{ name: string }>).map((tool) => tool.name);
  }

  async function open(bearer: string, params: Record<string, unknown>): Promise<OpenStream> {
    const stream = await openStream(harness.gatewayUrl, bearer, params);
    streams.push(stream);
    return stream;
  }

  async function firings(): Promise<FiringDelivery[]> {
    const { watch } = await harness.gatewayJson<{
      watch: { delivery: { firings: FiringDelivery[] } | null };
    }>(`/admin/watch/watches/${encodeURIComponent(watchId)}`);
    return watch.delivery?.firings ?? [];
  }

  /**
   * The firing the test's own mail made. The watch also fires on mail the
   * corpus already holds, but those are all sent before the test's mail is
   * pushed; the watch detail lists the latest sent first, so the firing for
   * the test's mail leads it.
   */
  async function firingSince(since: number): Promise<FiringDelivery | undefined> {
    return (await firings()).find((firing) => firing.firedAt >= since);
  }

  /**
   * One firing as the owner's firing page and the watch's firing ledger read
   * it: the page's delivery block, and the ledger entry's delivery.
   */
  async function ownerReads(firing: FiringDelivery) {
    const { firing: page } = await harness.gatewayJson<{
      firing: { indexEventKey: string; connectionDelivery?: FiringPageDelivery };
    }>(
      `/admin/privacy/subscriptions/${encodeURIComponent(firing.subscriptionId)}/firings/${encodeURIComponent(firing.firingId)}`,
    );
    const { firings: ledger } = await harness.gatewayJson<{
      firings: Array<{
        seq: number;
        delivery?: { kind: string; delivered: number; received?: { state: string } };
      }>;
    }>(`/admin/watch/watches/${encodeURIComponent(watchId)}/firings`);
    // The key is `<watch>:<seq>:<node>:<key hash>`.
    const seq = Number(page.indexEventKey.slice(watchId.length + 1).split(":")[0]);
    return { page: page.connectionDelivery, ledger: ledger.find((f) => f.seq === seq)?.delivery };
  }

  async function pushMail(title: string): Promise<void> {
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-stream-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title,
      content: "A parcel is on its way.",
    });
  }

  async function notification(
    what: string,
    match: (claimed: ClaimedNotification) => boolean,
    timeoutMs = 120_000,
  ): Promise<ClaimedNotification> {
    return waitFor(
      what,
      async () => {
        for (let i = 0; i < 20; i += 1) {
          const response = await fetch(`${harness.gatewayUrl}/notifications/claim`, {
            method: "POST",
            headers: { authorization: `Bearer ${phoneAuth}`, "content-type": "application/json" },
            body: "{}",
          });
          if (response.status === 204) break;
          expect(response.status).toBe(200);
          const delivery = (await response.json()) as ClaimedNotification;
          claimed.push(delivery);
          await fetch(`${harness.gatewayUrl}/notifications/confirm`, {
            method: "POST",
            headers: { authorization: `Bearer ${phoneAuth}`, "content-type": "application/json" },
            body: JSON.stringify({ id: delivery.id }),
          });
        }
        return claimed.find(match);
      },
      timeoutMs,
    );
  }

  beforeAll(async () => {
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: async (messages) => {
        const prompt = promptTextOf(messages);
        if (prompt.includes(SLOW) && compileGate) await compileGate;
        const name = prompt.includes(SLOW)
          ? "slow-lifecycle-fixture"
          : prompt.includes(STREAMED)
            ? "new-gmail-email"
            : prompt.includes(OTHER)
              ? "bookshop-email"
              : prompt.includes(THIRD)
                ? "bakery-email"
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
          : {
              kind: "tool",
              name: "submit_privacy_review",
              args: JSON.stringify(messages).includes(HELD_REFERENCE) ? ASK_VERDICT : ALLOW_VERDICT,
            },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "default",
      agentBackend: "replay",
      apnsBackend: "fake",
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
      // The watch also fires on mail the corpus already holds, in one burst.
      // Under the default wake allowance (10 a watch a day) that burst can
      // spend it before the test's own mail arrives, and that firing is then
      // suppressed rather than delivered.
      extraGatewayConfig: {
        gateway: {
          watch: {
            maxAutoApprovedFiringsPerDay: 1_000_000,
            wake: { dailyCap: 10_000, perWatchDailyCap: 10_000 },
          },
        },
      },
      extraGatewayEnv: {
        OMNESIS_TEST_MCP_EVENTS_STREAM_POLL_MS: "200",
        OMNESIS_TEST_MCP_EVENTS_STREAM_MIN_HEARTBEAT_MS: "500",
        OMNESIS_TEST_MCP_EVENTS_STREAM_CLOSED_MS: String(STREAM_CLOSED_MS),
        OMNESIS_WATCH_FOLLOW_UP_INTERVAL_MS: "1000",
      },
    });
    await harness.start();
    const gmail = harness.getSourceIds().filter((id) => id.startsWith("gmail:"));
    expect(gmail).not.toHaveLength(0);
    for (const id of gmail) await harness.triggerSyncAndWait(id, 60_000);

    // A watch compiled before the watch journal holds a measured span of mail
    // has an unknown firing rate, and an unknown rate correctly waits for the
    // owner rather than the privacy policy: its record never becomes active
    // here, and every firing is dropped for want of one. The synced mail
    // reaches the journal on the materializer's own schedule, possibly in one
    // batch sharing one timestamp, so two seeds in two materialization turns
    // are waited for before any watch is created.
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
    ({ authToken: phoneAuth } = await harness.registerFakeIosDevice("Fictional owner phone"));

    connection = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional coding assistant",
        grantName: "Stream watches",
        credentialLabel: "Fictional laptop",
        capabilities: ["answer"],
        watches: "policy",
      },
    );
  }, 300_000);

  // Each test leaves no stream open behind it, failed or not, so a test that
  // needs the app away never inherits one: dropped here, and waited for until
  // the gateway itself reads the watch's app as gone.
  afterEach(async () => {
    const open = streams.splice(0);
    for (const stream of open) stream.drop();
    await Promise.allSettled(open.map((stream) => stream.ended));
    if (watchId === "" || open.length === 0) return;
    const firing = (await firings()).find((f) => f.subscriptionId !== undefined);
    if (!firing) return;
    await waitFor(
      "the gateway to see every stream closed",
      async () => ((await ownerReads(firing)).page?.streamOpen === false ? true : undefined),
      30_000,
    );
  }, 60_000);

  afterAll(async () => {
    for (const stream of streams) stream.drop();
    if (connection) {
      await Promise.allSettled([connection.client.close(), connection.transport.close()]);
    }
    await harness?.destroy();
    await compiler?.close();
    await reviewer?.close();
  }, 30_000);

  test("every client is offered get_watch_ticket, and only the plugin is spared check_watch_firings", async () => {
    const plugin = await toolNames({});
    expect(plugin).toEqual(
      expect.arrayContaining(["create_watch", "get_watch", "get_watch_ticket"]),
    );
    expect(plugin).not.toContain("check_watch_firings");
    // Another client gets the ticket tool too, for a helper of its own, and
    // checks for firings itself.
    const other = await toolNames({
      userAgent: "example-agent/1.0",
      clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
    });
    expect(other).toEqual(
      expect.arrayContaining([
        "create_watch",
        "get_watch",
        "get_watch_ticket",
        "check_watch_firings",
      ]),
    );
    // A watch the connection does not keep gets no ticket.
    const refused = await rpc(
      "tools/call",
      { name: "get_watch_ticket", arguments: { watchId: "watch-unknown" } },
      {
        userAgent: "example-agent/1.0",
        clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
      },
    );
    expect(
      refused.reply.error ?? refused.reply.result?.["isError"],
      JSON.stringify(refused.reply),
    ).toBeTruthy();
  }, 60_000);

  test("subscribes while compilation is slow, then pushes delayed owner approval on the same log", async () => {
    const slow = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional lifecycle assistant",
        grantName: "Lifecycle watches",
        credentialLabel: "Fictional session",
        capabilities: ["answer"],
        watches: "ask",
      },
    );
    const token = slow.provider.savedTokens?.access_token;
    if (!token) throw new Error("Expected lifecycle connection credential");
    compileGate = new Promise((resolve) => {
      compileRelease = resolve;
    });
    let createdId = "";
    let opened: OpenStream | null = null;
    try {
      const created = await callTool(
        "create_watch",
        { condition: SLOW, requestId: `fictional-slow-${randomUUID()}` },
        token,
      );
      expect(created.reply.result?.["isError"], JSON.stringify(created.reply)).not.toBe(true);
      const pending = created.reply.result?.["structuredContent"] as WatchView;
      expect(pending.status).toBe("compiling");
      expect(pending.watchId).toEqual(expect.any(String));
      createdId = pending.watchId;
      const issued = await callTool("get_watch_ticket", { watchId: createdId }, token);
      expect(issued.reply.result?.["isError"], JSON.stringify(issued.reply)).not.toBe(true);
      const receipt = issued.reply.result?.["structuredContent"] as DeliveryTicket;
      opened = await open(receipt.ticket, {
        name: EVENT,
        arguments: { watchId: createdId },
        cursor: receipt.cursor,
        includeLifecycle: true,
        heartbeatMs: 500,
      });
      const following = opened;
      await waitFor(
        "the compilation receipt on its stream",
        () => following.events().find((event) => event.data.state === "compiling"),
        30_000,
      );
      compileRelease?.();
      const waiting = await waitFor(
        "the approval request on the same stream",
        () => following.events().find((event) => event.data.state === "awaiting_approval"),
        120_000,
      );
      expect(waiting.data.approvalId).toEqual(expect.any(String));
      await waitFor(
        "a heartbeat while the owner has not decided",
        () =>
          following.messages.find((message) => message.method === "notifications/events/heartbeat"),
        10_000,
      );
      expect(following.events().some((event) => event.data.state === "approved")).toBe(false);
      await harness.gatewayJson(
        `/admin/privacy/subscription-approvals/${encodeURIComponent(waiting.data.approvalId!)}/approve`,
        { method: "POST", body: "{}" },
      );
      await waitFor(
        "approval delivered without another create or get call",
        () => following.events().find((event) => event.data.state === "approved"),
        30_000,
      );
      expect(following.events().filter((event) => event.data.state === "approved")).toHaveLength(1);
    } finally {
      compileRelease?.();
      compileGate = null;
      opened?.drop();
      if (opened) await opened.ended;
      if (createdId) await callTool("delete_watch", { watchId: createdId }, token);
      await Promise.allSettled([slow.client.close(), slow.transport.close()]);
    }
  }, 240_000);

  test("the claude-code client's new watch gets a ticket from get_watch_ticket, and its route is then the stream", async () => {
    const created = await callTool("create_watch", {
      condition: STREAMED,
      requestId: `fictional-streamed-${randomUUID()}`,
    });
    expect(created.reply.error, JSON.stringify(created.reply)).toBeUndefined();
    expect(created.reply.result?.["isError"], JSON.stringify(created.reply)).not.toBe(true);
    // The answer carries no ticket for a plugin to read.
    expect(JSON.stringify(created.reply)).not.toContain("omtk_");
    watchId = await compiledWatchId(created);

    const issued = await ticketFor(watchId);
    expect(issued).toMatchObject({
      watchId,
      event: EVENT,
      ticket: expect.stringMatching(/^omtk_/),
      cursor: expect.any(String),
    });
    ticket = issued;

    await waitFor(
      "the watch to start",
      async () => {
        const { watch } = await harness.gatewayJson<{ watch: { status: string } }>(
          `/admin/watch/watches/${encodeURIComponent(watchId)}`,
        );
        return watch.status === "active" ? watch : undefined;
      },
      60_000,
    );
    // Running is not enough to fire: the policy has to approve the watch's
    // record too, and until it does every firing is dropped.
    const read = await waitFor(
      "the privacy policy to approve the watch",
      async () => {
        const answer = await callTool("get_watch", { watchId });
        expect(answer.reply.error, JSON.stringify(answer.reply)).toBeUndefined();
        const view = answer.reply.result?.["structuredContent"] as WatchView;
        return view.status === "active" ? answer : undefined;
      },
      60_000,
    );
    expect((read.reply.result?.["structuredContent"] as WatchView).route).toMatchObject({
      kind: "stream",
    });
    expect(JSON.stringify(read.reply)).not.toContain(ticket.ticket);

    // Nothing receives the watch yet, but the ticket is its route: no
    // no-route notice is waiting for the owner.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await notification("the phone's queue to drain", () => true, 5_000).catch(() => undefined);
    expect(claimed.filter((n) => n.title === "A new watch has nowhere to go")).toEqual([]);
  }, 180_000);

  test("the ticket opens the stream, and a firing arrives on it and is delivered", async () => {
    const stream = await open(ticket.ticket, {
      name: EVENT,
      arguments: { watchId },
      cursor: ticket.cursor,
      heartbeatMs: 1_000,
    });
    expect(stream.status).toBe(200);
    const active = await waitFor(
      "the stream to start",
      () => stream.messages.find((m) => m.method === "notifications/events/active"),
      30_000,
    );
    expect(active.params).toMatchObject({ truncated: false, cursor: expect.any(String) });
    expect(
      (active.params?.["_meta"] as Record<string, unknown>)?.[
        "io.modelcontextprotocol/subscriptionId"
      ],
    ).toBe(1);
    await waitFor(
      "a heartbeat",
      () => stream.messages.find((m) => m.method === "notifications/events/heartbeat"),
      30_000,
    );

    const pushedAt = Date.now();
    await pushMail("Your order has shipped");
    const firing = await waitFor(
      "the firing for the pushed mail",
      () => firingSince(pushedAt),
      180_000,
    );
    const event = await waitFor(
      "that firing on the stream",
      () => stream.events().find((e) => e.data.firingId === firing.firingId),
      60_000,
    );
    expect(event.data.watchId).toBe(watchId);
    await waitFor(
      "the firing recorded as delivered",
      async () =>
        (await firings()).find(
          (f) => f.firingId === event.data.firingId && f.state === "delivered",
        ),
      30_000,
    );
    expect(
      (await callTool("get_watch", { watchId })).reply.result?.["structuredContent"],
    ).toMatchObject({ route: { kind: "stream", open: true } });
    // The owner reads it as received by the connected app, on the firing's
    // page and in the watch's firing ledger alike.
    const received = await ownerReads(
      (await firings()).find((f) => f.firingId === firing.firingId)!,
    );
    expect(received.page).toMatchObject({
      state: "delivered",
      route: "plugin",
      deliveredAt: expect.any(Number),
      streamOpen: true,
      lastConnectedAt: expect.any(Number),
      connection: { grantId: connection.grantId },
    });
    expect(received.page?.connection.externalAgent.displayName).toEqual(expect.any(String));
    expect(received.ledger).toMatchObject({
      kind: "mcp-event",
      delivered: 1,
      received: { state: "delivered" },
    });

    deliveredFiringId = firing.firingId;
    stream.drop();
    await stream.ended;
    cursorBeforeDrop = stream.cursor()!;
    expect(cursorBeforeDrop).toEqual(expect.any(String));
  }, 300_000);

  test("a stream dropped while a firing is on its way resumes from its cursor and brings it", async () => {
    const dropping = await open(ticket.ticket, {
      name: EVENT,
      arguments: { watchId },
      cursor: cursorBeforeDrop,
      heartbeatMs: 1_000,
    });
    await waitFor(
      "the stream to start",
      () => dropping.messages.find((m) => m.method === "notifications/events/active"),
      30_000,
    );
    // Whatever the dropped stream read before it broke is what the client
    // saw; its last cursor is where the next stream starts.
    const pushedAt = Date.now();
    await pushMail("Your parcel is out for delivery");
    dropping.drop();
    await dropping.ended;
    const resumeFrom = dropping.cursor() ?? cursorBeforeDrop;
    const sawBeforeDrop = new Set(
      dropping.events().flatMap((e) => (e.data.firingId ? [e.data.firingId] : [])),
    );

    const firing = await waitFor(
      "the firing for the new mail",
      () => firingSince(pushedAt),
      180_000,
    );
    const resumed = await open(ticket.ticket, {
      name: EVENT,
      arguments: { watchId },
      cursor: resumeFrom,
      heartbeatMs: 1_000,
    });
    if (sawBeforeDrop.has(firing.firingId)) {
      // The firing beat the drop: the client has it, and the resumed stream
      // starts after it.
      await waitFor(
        "the resumed stream's heartbeat",
        () => resumed.messages.find((m) => m.method === "notifications/events/heartbeat"),
        30_000,
      );
      expect(resumed.events().map((e) => e.data.firingId)).not.toContain(firing.firingId);
    } else {
      await waitFor(
        "the missed firing on the resumed stream",
        () => resumed.events().find((e) => e.data.firingId === firing.firingId),
        60_000,
      );
    }
    await waitFor(
      "the firing recorded as delivered",
      async () =>
        (await firings()).find((f) => f.firingId === firing.firingId && f.state === "delivered"),
      30_000,
    );
    // Each firing arrives on one stream once.
    const ids = resumed.events().flatMap((e) => (e.data.firingId ? [e.data.firingId] : []));
    expect(new Set(ids).size).toBe(ids.length);
    resumed.drop();
    await resumed.ended;
  }, 300_000);

  test("the owner's decision on a held answer about a firing reaches a stream that asks for it", async () => {
    expect(deliveredFiringId).not.toBe("");
    const following = await open(ticket.ticket, {
      name: EVENT,
      arguments: { watchId },
      includeAnswers: true,
      heartbeatMs: 1_000,
    });
    expect(following.status).toBe(200);
    const start = await waitFor(
      "the stream to start",
      () => following.messages.find((m) => m.method === "notifications/events/active"),
      30_000,
    );
    const startCursor = start.params?.["cursor"] as string;

    const asked = await callTool("ask_omnesis", {
      question: HELD_QUESTION,
      requestId: `fictional-held-firing-question-${randomUUID()}`,
      firingId: deliveredFiringId,
    });
    expect(asked.reply.error, JSON.stringify(asked.reply)).toBeUndefined();
    let held = asked.reply.result?.["structuredContent"] as {
      status: string;
      taskId: string;
      approvalId?: string;
    };
    if (held.status !== "approval_required") {
      held = await waitFor(
        "the answer held for the owner",
        async () => {
          const { reply } = await callTool("get_answer_status", { taskId: held.taskId });
          const status = reply.result?.["structuredContent"] as typeof held;
          if (status.status === "approval_required") return status;
          // Settled without the owner: it will never be held, so say how it settled.
          if (
            ["released", "released_with_reductions", "denied", "failed", "expired"].includes(
              status.status,
            )
          ) {
            throw new Error(`the answer settled as ${status.status}: ${JSON.stringify(status)}`);
          }
          return undefined;
        },
        120_000,
      );
    }
    expect(JSON.stringify(held)).not.toContain(HELD_REFERENCE);
    // Nothing is told until the owner decides.
    expect(following.events().filter((e) => e.name === "omnesis.answer.decided")).toEqual([]);

    await harness.gatewayJson(
      `/admin/privacy/approvals/${encodeURIComponent(held.approvalId!)}/approve`,
      { method: "POST" },
    );
    const decided = await waitFor(
      "the decision on the stream",
      () => following.events().find((e) => e.name === "omnesis.answer.decided"),
      30_000,
    );
    expect(decided.data).toEqual({
      taskId: held.taskId,
      firingId: deliveredFiringId,
      watchId,
      decision: "approved",
    });
    expect(JSON.stringify(decided)).not.toContain(HELD_REFERENCE);
    following.drop();
    await following.ended;

    // A client that does not ask for decisions, as every opener before them,
    // replays the same span of the log without one.
    const unaware = await open(ticket.ticket, {
      name: EVENT,
      arguments: { watchId },
      cursor: startCursor,
      heartbeatMs: 1_000,
    });
    expect(unaware.status).toBe(200);
    await waitFor(
      "the unaware stream to read past the decision",
      () =>
        unaware.messages.filter((m) => m.method === "notifications/events/heartbeat").length >= 2
          ? true
          : undefined,
      30_000,
    );
    expect(unaware.events().filter((e) => e.name === "omnesis.answer.decided")).toEqual([]);
    expect(unaware.events().some((e) => e.data.taskId !== undefined)).toBe(false);
    unaware.drop();
    await unaware.ended;
  }, 300_000);

  test("a ticket cannot receive another watch, call a tool or reach the stream once revoked", async () => {
    const other = await callTool("create_watch", {
      condition: OTHER,
      requestId: `fictional-other-${randomUUID()}`,
    });
    const otherId = await compiledWatchId(other);
    const otherTicket = await ticketFor(otherId);
    expect(otherTicket.watchId).toBe(otherId);

    const refused = await open(ticket.ticket, {
      name: EVENT,
      arguments: { watchId: otherId },
      cursor: ticket.cursor,
    });
    await refused.ended;
    expect(refused.messages.find((m) => m.id === 1)?.error?.code).toBe(-32024);

    const tool = await callTool("list_watches", {}, ticket.ticket);
    expect(tool.reply.error, JSON.stringify(tool.reply)).toBeDefined();
    expect(tool.reply.result).toBeUndefined();

    // Removing a watch revokes its tickets.
    const removed = await callTool("delete_watch", { watchId: otherId });
    expect(removed.reply.error, JSON.stringify(removed.reply)).toBeUndefined();
    const revoked = await open(otherTicket.ticket, { name: EVENT, cursor: otherTicket.cursor });
    await revoked.ended;
    expect(revoked.messages.find((m) => m.id === 1)?.error?.code).toBe(-32023);
    // A watch that is gone issues no new ticket.
    const none = await callTool("get_watch_ticket", { watchId: otherId });
    expect(none.reply.result?.["isError"], JSON.stringify(none.reply)).toBe(true);

    // A watch the owner removes is gone for its ticket too: its stream is
    // answered not found, once, and the ticket is then refused.
    const third = await callTool("create_watch", {
      condition: THIRD,
      requestId: `fictional-third-${randomUUID()}`,
    });
    const thirdId = await compiledWatchId(third);
    const thirdTicket = await ticketFor(thirdId);
    expect(thirdTicket.watchId).toBe(thirdId);
    await harness.gatewayJson(`/admin/watch/watches/${encodeURIComponent(thirdId)}`, {
      method: "DELETE",
    });
    const gone = await open(thirdTicket.ticket, { name: EVENT, cursor: thirdTicket.cursor });
    await gone.ended;
    expect(gone.messages.find((m) => m.id === 1)?.error?.code).toBe(-32023);
    const after = await open(thirdTicket.ticket, { name: EVENT, cursor: thirdTicket.cursor });
    await after.ended;
    expect(after.status).toBe(401);
  }, 240_000);

  test("a stream closed past the gateway's wait leaves the firing to the owner", async () => {
    // No stream is open now; the last one closed when the previous test
    // dropped it.
    const pushedAt = Date.now();
    await pushMail("Your invoice is ready");
    const firing = await waitFor(
      "the firing for the new mail",
      () => firingSince(pushedAt),
      180_000,
    );
    expect(firing.state).not.toBe("delivered");
    // Handed to the watch's record is not delivered: the owner reads it as
    // waiting for the app, which was last connected when the earlier stream
    // closed.
    const waiting = await ownerReads(firing);
    expect(waiting.page).toMatchObject({
      state: "sending",
      route: "plugin",
      deliveredAt: null,
      streamOpen: false,
      lastConnectedAt: expect.any(Number),
    });
    expect(waiting.page!.lastConnectedAt!).toBeLessThan(pushedAt);
    expect(waiting.ledger).toMatchObject({
      kind: "mcp-event",
      delivered: 0,
      received: { state: "sending" },
    });

    const told = await notification(
      "the follow-up for the firing while the app was away",
      (n) =>
        n.kind === "watch" &&
        n.title === "A watch fired while its app was away" &&
        n.route?.watchId === watchId,
      STREAM_CLOSED_MS + 120_000,
    );
    expect(told.route?.firingKey).toEqual(expect.any(String));
    await waitFor(
      "the follow-up recorded on the firing",
      async () =>
        (await firings()).find((f) => f.firingId === firing.firingId && f.ownerToldAt !== null),
      30_000,
    );
    // One notice per firing.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    await notification("the phone's queue to drain", () => false, 3_000).catch(() => undefined);
    const forThisWatch = claimed.filter(
      (n) =>
        n.title === "A watch fired while its app was away" &&
        n.route?.firingKey === told.route?.firingKey,
    );
    expect(forThisWatch).toHaveLength(1);
  }, 300_000);
});
