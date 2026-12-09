// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A connected app's watches under the privacy policy, and what becomes of
 * their firings, on a real gateway.
 *
 * A connection whose access level lets watches follow the privacy policy asks
 * for three watches; the policy allows one, asks the owner about one and
 * refuses one, and each approval carries the review that decided it. The
 * allowed watch starts with nowhere to deliver, which the tool answer says
 * and the owner is told. Once the app subscribes, Send test reaches its
 * webhook, a firing is recorded as delivered when the webhook accepts it and
 * as handled when the app asks Omnesis about it, and Audit lists the outcome.
 * A firing with no route is brought to the owner.
 *
 * Substituted, at the production inference seam: the `watch-compiler`
 * model that compiles each condition, by a scripted server answering a fixed
 * Watch V2 document, and the `privacy-reviewer`, by a scripted verdict server
 * that decides each watch by its condition (and allows every Answer). The
 * agent behind Answer is the universe's replay cassettes. Pushes go to a fake
 * APNs server; the owner's notifications are claimed as the iPhone app
 * claims them.
 */

import "./synth-env.js";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { untilCompiled } from "./watch-create-helpers.js";
import type { GatewayRequestError } from "./gateway-request.js";

const EVENT = "omnesis.watch.fired";
const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const QUESTION = "When is the Halden Press order due to arrive?";

/** The three conditions, and what the scripted policy says about each. */
const ALLOWED = "Tell me whenever a new email arrives in my Gmail inbox";
const ASKED = "Tell me when an email from my landlord arrives";
const REFUSED = "Tell me when my neighbour's medical results arrive";
const PURPOSE = "Draft a reply for the owner to review";

/** The line the watch-existence review asks; nothing else carries it. */
const EXISTENCE_QUESTION = "May this external Watch disclose its existence signal?";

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

type Disposition = "allow" | "approval" | "deny";

function verdict(decision: "allow" | "ask" | "deny", disposition: Disposition, category: string) {
  return {
    decision,
    confidence: 0.95,
    findings: [
      {
        category,
        detailLevel: "existence",
        subject: disposition === "allow" ? "user" : "other_person",
        disposition,
        description: `Whether a ${category} event happened.`,
      },
    ],
    rationale: `The policy's rule on ${category} decides this.`,
  };
}

// ── Loopback webhook receiver ───────────────────────────────────────────────

interface ReceivedPost {
  path: string;
  json: Record<string, unknown>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function signed(secret: string, req: IncomingMessage, body: string): boolean {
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

async function startReceiver(secret: string): Promise<{
  origin: string;
  posts: ReceivedPost[];
  close(): Promise<void>;
}> {
  const posts: ReceivedPost[] = [];
  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(body) as Record<string, unknown>;
      } catch {
        // Kept empty; the assertions say what was expected.
      }
      const valid = signed(secret, req, body);
      if (valid) posts.push({ path: req.url ?? "/", json });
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
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

interface RpcReply {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}

interface WatchView {
  watchId: string;
  status: string;
  route: { kind: string; host?: string };
}

interface ApprovalDetail {
  id: string;
  subscriptionId: string;
  integration: { clientName?: string | null; connectionName?: string | null };
  status: string;
  condition: { description: string };
  connection: { grantId: string } | null;
  privacyReview: {
    findings: Array<{ category: string; disposition: string }>;
    rationale: string;
  } | null;
  resolvedBy: "policy" | "owner" | "operator" | null;
  firingEstimate?: { perDay: number | null; requiresOwnerApproval: boolean };
}

interface FiringDelivery {
  firingId: string;
  subscriptionId: string;
  firedAt: number;
  state: string;
  ownerToldAt: number | null;
}

interface WatchDetail {
  status?: string;
  delivery: { route: { kind: string; host?: string }; firings: FiringDelivery[] } | null;
}

interface ClaimedNotification {
  id: string;
  kind: string;
  title: string;
  route?: { watchId?: string; firingKey?: string };
}

async function callTool(
  connection: AuthorizedMcpClient,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return (await connection.client.callTool({ name, arguments: args })) as ToolResult;
}

function textOf(result: ToolResult): string {
  const content = Array.isArray(result.content) ? (result.content as Array<{ text?: string }>) : [];
  return content.map((part) => part.text ?? "").join("\n");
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

describe("a connection's watches under the privacy policy, and their firings", () => {
  const secret = `whsec_${randomBytes(32).toString("base64")}`;
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let reviewer: OpenAiServerHandle;
  let receiver: Awaited<ReturnType<typeof startReceiver>>;
  let connection: AuthorizedMcpClient;
  let phoneAuth = "";
  /** Every notification the owner's phone has claimed so far. */
  const claimed: ClaimedNotification[] = [];
  const reviewedConditions: string[] = [];

  let allowedId = "";
  let firingId = "";

  async function approvalFor(condition: string): Promise<ApprovalDetail | undefined> {
    const { approvals } = await harness.gatewayJson<{ approvals: Array<{ id: string }> }>(
      "/admin/privacy/subscription-approvals",
    );
    for (const { id } of approvals) {
      const { approval } = await harness.gatewayJson<{ approval: ApprovalDetail }>(
        `/admin/privacy/subscription-approvals/${encodeURIComponent(id)}`,
      );
      if (approval.connection?.grantId === connection.grantId) {
        if (approval.condition.description === condition) return approval;
      }
    }
    return undefined;
  }

  /** Claim what the phone has waiting, and find the first notification `match` accepts. */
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

  /** One `events/*` call, as a client declaring the published Events extension makes it. */
  async function eventsRpc(method: string, params: Record<string, unknown>): Promise<RpcReply> {
    const token = connection.provider.savedTokens?.access_token;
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
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "fictional-mail-client", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { [EVENTS_EXTENSION]: {} },
            },
          },
        },
      }),
    });
    const text = await response.text();
    if (text.trimStart().startsWith("{")) return JSON.parse(text) as RpcReply;
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const message = JSON.parse(line.slice(5)) as RpcReply & { id?: unknown };
      if (message.id === 1) return message;
    }
    throw new Error(`${method} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  async function watchDetail(watchId: string): Promise<WatchDetail> {
    const { watch } = await harness.gatewayJson<{ watch: WatchDetail }>(
      `/admin/watch/watches/${encodeURIComponent(watchId)}`,
    );
    return watch;
  }

  /** The firings the receiver has been sent, oldest first; Send tests left out. */
  function firingIdsPosted(): string[] {
    return receiver.posts
      .filter((post) => post.json["name"] === EVENT)
      .map((post) => post.json["data"] as { firingId?: string; test?: boolean })
      .filter((data) => !data.test && typeof data.firingId === "string")
      .map((data) => data.firingId as string);
  }

  async function firingView(watchId: string, id: string) {
    return (await watchDetail(watchId)).delivery?.firings.find((firing) => firing.firingId === id);
  }

  /**
   * The firing the test's own mail made. The watch also fires on mail the corpus
   * already holds, and those firings carry that mail's old dates; the detail
   * lists the latest-dated first, so the test's mail, dated now, leads it.
   */
  async function firingSince(watchId: string, since: number) {
    return (await watchDetail(watchId)).delivery?.firings.find((firing) => firing.firedAt >= since);
  }

  async function pushMail(title: string): Promise<void> {
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-delivery-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title,
      content: "A parcel is on its way.",
    });
  }

  beforeAll(async () => {
    receiver = await startReceiver(secret);
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        const prompt = promptTextOf(messages);
        const name = prompt.includes(ALLOWED)
          ? "new-gmail-email"
          : prompt.includes(ASKED)
            ? "landlord-email"
            : prompt.includes(REFUSED)
              ? "neighbour-results"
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
      respond: (messages) => {
        // A turn carrying a tool result is the reviewer reading back its own
        // accepted submission; prose ends it.
        if (messages.some((message) => message.role === "tool")) {
          return { kind: "text", text: "Recorded." };
        }
        const prompt = promptTextOf(messages);
        if (!prompt.includes(EXISTENCE_QUESTION)) {
          return {
            kind: "tool",
            name: "submit_privacy_review",
            args: verdict("allow", "allow", "delivery schedule"),
          };
        }
        const condition = [ALLOWED, ASKED, REFUSED].find((c) => prompt.includes(c));
        if (condition) reviewedConditions.push(condition);
        const args =
          condition === ALLOWED
            ? verdict("allow", "allow", "new mail")
            : condition === REFUSED
              ? verdict("deny", "deny", "another person's health")
              : verdict("ask", "approval", "private correspondence");
        return { kind: "tool", name: "submit_privacy_review", args };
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
      extraGatewayEnv: {
        OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS: receiver.origin,
        OMNESIS_MCP_EVENTS_DELIVERY_INTERVAL_MS: "500",
        OMNESIS_MCP_EVENTS_DELIVERY_IDLE_MS: "1000",
        OMNESIS_MCP_EVENTS_DELIVERY_START_DELAY_MS: "1000",
        OMNESIS_MCP_EVENTS_SWEEP_INTERVAL_MS: "1000",
        OMNESIS_WATCH_FOLLOW_UP_INTERVAL_MS: "1000",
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
    ({ authToken: phoneAuth } = await harness.registerFakeIosDevice("Fictional owner phone"));

    connection = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional mail assistant",
        grantName: "Mail watches",
        credentialLabel: "Fictional mail desktop",
        capabilities: ["answer"],
        watches: "policy",
        clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
      },
    );
  }, 300_000);

  afterAll(async () => {
    if (connection) {
      await Promise.allSettled([connection.client.close(), connection.transport.close()]);
    }
    await harness?.destroy();
    await compiler?.close();
    await reviewer?.close();
    await receiver?.close();
  }, 30_000);

  test("the policy allows a watch, which starts at once and says it has nowhere to go", async () => {
    const created = await untilCompiled(
      await callTool(connection, "create_watch", {
        condition: ALLOWED,
        purpose: PURPOSE,
        requestId: `fictional-allowed-${randomUUID()}`,
      }),
      (watchId) => callTool(connection, "get_watch", { watchId }),
    );
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const view = created.structuredContent as WatchView;
    allowedId = view.watchId;
    expect(view.route).toEqual({ kind: "none" });
    expect(textOf(created)).toContain("Nothing receives this watch's firings yet");

    const active = await waitFor(
      "the allowed watch to start",
      async () => {
        const got = (await callTool(connection, "get_watch", { watchId: allowedId }))
          .structuredContent as WatchView;
        return got.status === "active" ? got : undefined;
      },
      60_000,
    );
    expect(active.watchId).toBe(allowedId);

    const approval = await waitFor("its approval", () => approvalFor(ALLOWED), 30_000);
    expect(approval).toMatchObject({ status: "approved", resolvedBy: "policy" });
    expect(reviewedConditions).toContain(ALLOWED);
    expect(approval.firingEstimate?.perDay).toEqual(expect.any(Number));
    expect(approval.firingEstimate?.perDay).toBeLessThanOrEqual(10_000);
    expect(approval.firingEstimate?.requiresOwnerApproval).toBe(false);
    expect(approval.privacyReview?.findings).toEqual([
      expect.objectContaining({ category: "new mail", disposition: "allow" }),
    ]);

    const told = await notification(
      "the no-route notice",
      (n) => n.kind === "watch" && n.title === "A new watch has nowhere to go",
    );
    expect(told.route).toMatchObject({ watchId: allowedId });
    expect(told.route?.firingKey).toBeUndefined();
  }, 300_000);

  test("the policy asks the owner about a watch, and the owner decides", async () => {
    const created = await callTool(connection, "create_watch", {
      condition: ASKED,
      requestId: `fictional-asked-${randomUUID()}`,
    });
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const watchId = (created.structuredContent as WatchView).watchId;

    const pending = await waitFor(
      "the asked watch's review",
      async () => {
        const approval = await approvalFor(ASKED);
        return approval?.privacyReview ? approval : undefined;
      },
      60_000,
    );
    expect(pending).toMatchObject({ status: "pending", resolvedBy: null });
    // Named as the Audit names the connection: the app it signed in from and
    // its installation, which a client draws the agent's logo from.
    expect(pending.integration).toMatchObject({
      clientName: "Omnesis MCP E2E client",
      connectionName: "Fictional mail desktop",
    });
    const { approvals: listed } = await harness.gatewayJson<{
      approvals: Array<{ id: string; integration: { clientName?: string | null } }>;
    }>("/admin/privacy/subscription-approvals");
    expect(listed.find((row) => row.id === pending.id)?.integration.clientName).toBe(
      "Omnesis MCP E2E client",
    );
    expect(pending.privacyReview?.findings).toEqual([
      expect.objectContaining({ category: "private correspondence", disposition: "approval" }),
    ]);
    expect((await callTool(connection, "get_watch", { watchId })).structuredContent).toMatchObject({
      status: "pending_approval",
    });

    await harness.gatewayJson(
      `/admin/privacy/subscription-approvals/${encodeURIComponent(pending.id)}/deny`,
      { method: "POST", body: "{}" },
    );
    const decided = await approvalFor(ASKED);
    expect(decided?.status).toBe("denied");
    expect(decided?.resolvedBy).not.toBeNull();
    expect(decided?.resolvedBy).not.toBe("policy");
    // The review that asked stays on the decided request.
    expect(decided?.privacyReview?.findings[0]?.disposition).toBe("approval");
  }, 180_000);

  test("the policy refuses a watch, with its reasons on record", async () => {
    const created = await callTool(connection, "create_watch", {
      condition: REFUSED,
      requestId: `fictional-refused-${randomUUID()}`,
    });
    const refused = await waitFor(
      "the refused watch's decision",
      async () => {
        const approval = await approvalFor(REFUSED);
        return approval?.status === "denied" ? approval : undefined;
      },
      60_000,
    );
    expect(refused.resolvedBy).toBe("policy");
    expect(refused.privacyReview?.findings).toEqual([
      expect.objectContaining({ category: "another person's health", disposition: "deny" }),
    ]);
    if (!created.isError) {
      const watchId = (created.structuredContent as WatchView).watchId;
      const got = await callTool(connection, "get_watch", { watchId });
      expect((got.structuredContent as WatchView | undefined)?.status).not.toBe("active");
    }
  }, 180_000);

  test("once the app subscribes, Send test reaches its webhook from the app and the owner", async () => {
    const subscribed = await eventsRpc("events/subscribe", {
      name: EVENT,
      arguments: { watchId: allowedId },
      delivery: { mode: "webhook", url: `${receiver.origin}/hooks/mail`, secret },
    });
    expect(subscribed.error, JSON.stringify(subscribed)).toBeUndefined();

    const routed = (await callTool(connection, "get_watch", { watchId: allowedId }))
      .structuredContent as WatchView;
    expect(routed.route).toMatchObject({ kind: "webhook", host: new URL(receiver.origin).host });

    const before = receiver.posts.length;
    const appTest = await callTool(connection, "test_watch_route", { watchId: allowedId });
    expect(appTest.isError, JSON.stringify(appTest)).not.toBe(true);
    expect(appTest.structuredContent).toMatchObject({
      results: [expect.objectContaining({ delivered: true })],
    });

    // Tests of one watch are spaced apart, whoever sends them, so the owner's
    // is refused until the app's has had its few seconds.
    const { test: ownerTest } = await waitFor(
      "the owner's Send test, once the app's spacing has passed",
      async () => {
        try {
          return await harness.gatewayJson<{
            test: { results: Array<{ delivered: boolean }> };
          }>(`/admin/watch/watches/${encodeURIComponent(allowedId)}/route-test`, {
            method: "POST",
            body: "{}",
          });
        } catch (error) {
          if ((error as GatewayRequestError).status === 429) return undefined;
          throw error;
        }
      },
      30_000,
    );
    expect(ownerTest.results).toEqual([expect.objectContaining({ delivered: true })]);
    const tests = receiver.posts
      .slice(before)
      .filter(
        (post) => post.json["name"] === EVENT && (post.json["data"] as { test?: boolean })?.test,
      );
    expect(tests).toHaveLength(2);
  }, 120_000);

  test("a firing is delivered, then handled once the app asks about it", async () => {
    const pushedAt = Date.now();
    await pushMail("Your order has shipped");
    firingId = await waitFor(
      "the firing for the pushed mail",
      async () => (await firingSince(allowedId, pushedAt))?.firingId,
      180_000,
    );
    await waitFor(
      "its event at the app",
      () => firingIdsPosted().includes(firingId) || undefined,
      60_000,
    );

    const delivered = await waitFor(
      "the firing recorded as delivered",
      async () => {
        const firing = await firingView(allowedId, firingId);
        return firing?.state === "delivered" ? firing : undefined;
      },
      60_000,
    ).catch(async (error: unknown) => {
      throw new Error(
        `${String(error)}; firing ${firingId}; posted ${JSON.stringify(firingIdsPosted())}; ` +
          `${JSON.stringify((await watchDetail(allowedId)).delivery)}`,
      );
    });
    expect(
      delivered.ownerToldAt,
      JSON.stringify((await watchDetail(allowedId)).delivery),
    ).toBeNull();

    const answered = await callTool(connection, "ask_omnesis", {
      question: QUESTION,
      requestId: `fictional-firing-question-${randomUUID()}`,
      firingId,
    });
    expect(answered.isError, JSON.stringify(answered)).not.toBe(true);
    const handled = await waitFor(
      "the firing recorded as handled",
      async () => {
        const firing = await firingView(allowedId, firingId);
        return firing?.state === "handled" ? firing : undefined;
      },
      60_000,
    );
    // The firing's own page says the same: the app received it, its agent
    // asked about it and what it asked, and which connection it was.
    const { firing: page } = await harness.gatewayJson<{
      firing: {
        connectionDelivery?: Record<string, unknown>;
        answerTasks: Array<{ question?: string }>;
      };
    }>(
      `/admin/privacy/subscriptions/${encodeURIComponent(handled.subscriptionId)}/firings/${encodeURIComponent(firingId)}`,
    );
    expect(page.connectionDelivery).toMatchObject({
      state: "handled",
      route: "webhook",
      deliveredAt: expect.any(Number),
      handledAt: expect.any(Number),
      streamOpen: null,
      connection: { grantId: connection.grantId },
    });
    expect(page.answerTasks).toEqual([expect.objectContaining({ question: QUESTION })]);

    // The feed shows the firing's delivery once. The agent asking about it is
    // its Answer, which the Answer audit links to the firing, so the feed adds
    // no second "handled" row for the same act.
    const { items } = await harness.gatewayJson<{
      items: Array<{ kind: string; outcome?: string; watchId?: string; firingId?: string }>;
    }>("/admin/watch/agents/activity?limit=50");
    expect(items).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "delivery", firingId })]),
    );
    expect(items.filter((item) => item.kind === "outcome" && item.outcome === "handled")).toEqual(
      [],
    );

    // Opened from the watch, the feed holds that watch's rows alone, and says
    // it applied the filter.
    const forWatch = await harness.gatewayJson<{
      watchId?: string;
      items: Array<{ kind: string; watchId?: string | null; subject?: { watchId?: string } }>;
    }>(`/admin/watch/agents/activity?limit=50&watchId=${encodeURIComponent(allowedId)}`);
    expect(forWatch.watchId).toBe(allowedId);
    expect(forWatch.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "delivery", firingId })]),
    );
    for (const item of forWatch.items) {
      expect(item.kind === "call" ? item.subject?.watchId : item.watchId).toBe(allowedId);
    }
  }, 300_000);

  test("a firing with nowhere to go is brought to the owner", async () => {
    const removed = await eventsRpc("events/unsubscribe", {
      name: EVENT,
      arguments: { watchId: allowedId },
      delivery: { url: `${receiver.origin}/hooks/mail` },
    });
    expect(removed.error, JSON.stringify(removed)).toBeUndefined();

    const pushedAt = Date.now();
    await pushMail("Your weekly newsletter");
    const unrouted = await waitFor(
      "the pushed mail's firing, with no route",
      async () => {
        const firing = await firingSince(allowedId, pushedAt);
        return firing?.state === "no_route" ? firing : undefined;
      },
      180_000,
    ).catch(async (error: unknown) => {
      const detail = await watchDetail(allowedId);
      const trace = await harness
        .gatewayJson<{ records: unknown[] }>(
          `/admin/watch/watches/${encodeURIComponent(allowedId)}/trace?limit=15`,
        )
        .catch((traceError: unknown) => ({ records: [String(traceError)] }));
      throw new Error(
        `${String(error)}; watch ${detail.status}, posts ${receiver.posts.length}; ` +
          `${JSON.stringify(detail.delivery)}; trace ${JSON.stringify(trace.records)}`,
      );
    });
    const told = await notification(
      "the follow-up for the unrouted firing",
      (n) => n.kind === "watch" && n.title === "A watch fired with nowhere to go",
    );
    expect(told.route).toMatchObject({ watchId: allowedId, firingKey: expect.any(String) });
    await waitFor(
      "the follow-up recorded on the firing",
      async () => {
        const firing = (await watchDetail(allowedId)).delivery?.firings.find(
          (candidate) => candidate.firingId === unrouted.firingId,
        );
        return firing?.ownerToldAt ? firing : undefined;
      },
      30_000,
    );
  }, 300_000);
});
