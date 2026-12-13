// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's own hook on a real gateway: a signed webhook the owner sets on the
 * watch's page, and a Claude scheduled task an agent names with
 * `create_watch`.
 *
 * The owner gives one watch a signed hook. Send test reaches it, a firing it
 * accepts with a 2xx is handled, and once it has failed for longer than the
 * suspension window it is suspended and the owner is told. An agent asks for
 * a second watch that fires a Claude task: the watch waits for the owner
 * although the policy would allow it, the approval names the task by its
 * trigger id, and the owner approves it and picks another connection as the
 * one allowed to ask. Send test fires the task with a test message. A firing
 * answered 429 with Retry-After is sent again and lands; the task's message
 * names only ids, and the allowed connection's question handles the firing.
 * A firing answered 500 is not sent again, and the owner is told.
 *
 * Substituted, at the production seams: the `watch-compiler` model that
 * compiles each condition and the `privacy-reviewer`, by scripted servers;
 * Anthropic's trigger endpoint, by a loopback stand-in the gateway is pointed
 * at with `OMNESIS_TEST_CLAUDE_TASK_TRIGGER_ORIGIN`; the hook's retry and
 * suspension timing, shortened with the test-only timing variables. The agent
 * behind Answer is the universe's replay cassettes. Pushes go to a fake APNs
 * server; the owner's notifications are claimed as the iPhone app claims them.
 */

import "./synth-env.js";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import {
  authorizeMcpClient,
  portalJson,
  portalRequest,
  type AuthorizedMcpClient,
} from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { untilCompiled } from "./watch-create-helpers.js";
import { taskFiringTarget } from "./watch-hook-firing-target.js";

const EVENT = "omnesis.watch.fired";
const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const QUESTION = "When is the Halden Press order due to arrive?";
const SIGNED_CONDITION = "Tell me whenever a new email arrives in my Gmail inbox";
const TASK_CONDITION = "Tell me about each new email so a task can sort it";
const TOKEN = "sk-fictional-trigger-token-0123456789abcdef";
const TRIGGER_ID = "trig_01FictionalSorter";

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

function allow(category: string) {
  return {
    decision: "allow",
    confidence: 0.95,
    findings: [
      {
        category,
        detailLevel: "existence",
        subject: "user",
        disposition: "allow",
        description: `Whether a ${category} event happened.`,
      },
    ],
    rationale: `The policy's rule on ${category} allows this.`,
  };
}

// ── Loopback receivers ──────────────────────────────────────────────────────

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("receiver did not bind");
  return `http://127.0.0.1:${address.port}`;
}

interface SignedPost {
  json: Record<string, unknown>;
}

/** A signed receiver: checks each post with the secret the owner was shown, answers 200 or 503. */
async function startSignedReceiver() {
  const state = { secret: "", failing: false, posts: [] as SignedPost[], refused: 0 };
  const server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      const id = String(req.headers["webhook-id"] ?? "");
      const timestamp = String(req.headers["webhook-timestamp"] ?? "");
      const key = Buffer.from(state.secret.slice("whsec_".length), "base64");
      const expected = `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`, "utf8").digest("base64")}`;
      const valid =
        state.secret !== "" &&
        String(req.headers["webhook-signature"] ?? "")
          .split(" ")
          .includes(expected);
      if (!valid || state.failing) {
        state.refused += 1;
        res.writeHead(valid ? 503 : 401);
        res.end();
        return;
      }
      state.posts.push({ json: JSON.parse(body) as Record<string, unknown> });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    })();
  });
  const origin = await listen(server);
  return {
    origin,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface TaskPost {
  path: string;
  authorization: string;
  contentType: string;
  text: string;
}

/**
 * One scripted reply. With `when`, it answers only a request that matches, so
 * a firing on other mail sent at the same moment cannot take it.
 */
interface ScriptedReply {
  status: number;
  headers?: Record<string, string>;
  when?: (text: string) => Promise<boolean>;
}

/** A stand-in for Anthropic's trigger endpoint: answers from a script, then 200. */
async function startTriggerStandIn() {
  const state = {
    posts: [] as TaskPost[],
    script: [] as ScriptedReply[],
  };
  const server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      let text = "";
      try {
        text = String((JSON.parse(body) as { text?: unknown }).text ?? "");
      } catch {
        // Kept empty; the assertions say what was expected.
      }
      state.posts.push({
        path: req.url ?? "/",
        authorization: String(req.headers.authorization ?? ""),
        contentType: String(req.headers["content-type"] ?? ""),
        text,
      });
      let next: ScriptedReply = { status: 200 };
      for (const [index, reply] of state.script.entries()) {
        if (reply.when && !(await reply.when(text))) continue;
        state.script.splice(index, 1);
        next = reply;
        break;
      }
      res.writeHead(next.status, { "Content-Type": "application/json", ...(next.headers ?? {}) });
      res.end(next.status === 200 ? JSON.stringify({ type: "routine_fire", id: "fire_1" }) : "{}");
    })();
  });
  const origin = await listen(server);
  return {
    origin,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}

interface WatchView {
  watchId: string;
  status: string;
  route: { kind: string; format?: string };
  deliverTo: { kind: string; triggerId: string; confirmed: boolean } | null;
}

interface HookView {
  format: string;
  triggerId: string | null;
  awaitingOwner: boolean;
  askGrantId: string | null;
  suspended: boolean;
}

interface FiringDelivery {
  firingId: string;
  firedAt: number;
  state: string;
  ownerToldAt: number | null;
}

interface ClaimedNotification {
  id: string;
  kind: string;
  title: string;
  route?: { watchId?: string };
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

describe("a watch's own hook: a signed webhook, and a Claude scheduled task", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let reviewer: OpenAiServerHandle;
  let receiver: Awaited<ReturnType<typeof startSignedReceiver>>;
  let trigger: Awaited<ReturnType<typeof startTriggerStandIn>>;
  let connection: AuthorizedMcpClient;
  /** A second connection, the one the owner lets ask about the task's firings. */
  let taskConnection: AuthorizedMcpClient;
  let phoneAuth = "";
  const claimed: ClaimedNotification[] = [];

  let signedId = "";
  let taskId = "";
  let triggerUrl = "";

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

  async function firings(watchId: string): Promise<FiringDelivery[]> {
    const { watch } = await harness.gatewayJson<{
      watch: { delivery: { firings: FiringDelivery[] } | null };
    }>(`/admin/watch/watches/${encodeURIComponent(watchId)}`);
    return watch.delivery?.firings ?? [];
  }

  /**
   * A firing noticed after the boundary. Historical corpus mail can be noticed
   * in the same batch, so this does not identify the test's own pushed mail.
   */
  async function firingSince(watchId: string, since: number) {
    return (await firings(watchId)).find((firing) => firing.firedAt >= since);
  }

  async function hookOf(watchId: string): Promise<HookView | null> {
    const { hook } = await portalJson<{ hook: HookView | null }>(
      harness.gatewayUrl,
      connection.portal,
      `/admin/watch/watches/${encodeURIComponent(watchId)}/hook`,
    );
    return hook;
  }

  async function pushMail(title: string): Promise<void> {
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-hook-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title,
      content: "A parcel is on its way.",
    });
  }

  beforeAll(async () => {
    receiver = await startSignedReceiver();
    trigger = await startTriggerStandIn();
    triggerUrl = `${trigger.origin}/v1/claude_code/routines/${TRIGGER_ID}/fire`;
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) => {
        const prompt = promptTextOf(messages);
        const name = prompt.includes(SIGNED_CONDITION)
          ? "new-gmail-email"
          : prompt.includes(TASK_CONDITION)
            ? "sort-new-email"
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
        if (messages.some((message) => message.role === "tool")) {
          return { kind: "text", text: "Recorded." };
        }
        // The policy allows every watch and every Answer: anything that waits
        // for the owner here waits because of its destination.
        return { kind: "tool", name: "submit_privacy_review", args: allow("new mail") };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "default",
      agentBackend: "replay",
      apnsBackend: "fake",
      // The watches also fire on mail the corpus already holds, in one burst.
      // Under the default daily allowances that burst can spend a watch's day
      // before the test's own mail arrives, and that firing is then suppressed
      // rather than sent to its hook.
      extraGatewayConfig: {
        gateway: {
          watch: {
            maxAutoApprovedFiringsPerDay: 10_000,
            wake: { dailyCap: 10_000, perWatchDailyCap: 10_000 },
            delivery: { dailyCap: 10_000, perWatchDailyCap: 10_000 },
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
        OMNESIS_TEST_CLAUDE_TASK_TRIGGER_ORIGIN: trigger.origin,
        OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS: `${receiver.origin},${trigger.origin}`,
        OMNESIS_TEST_MCP_EVENTS_HOOK_RETRY_DELAYS_MS: "1000,1000,1000,1000,1000,1000,1000",
        OMNESIS_TEST_MCP_EVENTS_SUSPEND_AFTER_MS: "3000",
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

    const gateway = {
      gatewayUrl: harness.gatewayUrl,
      apiKey: harness.apiKey,
      gatewayLogPath: harness.getGatewayLogPath(),
    };
    connection = await authorizeMcpClient(gateway, {
      principalName: "Fictional mail assistant",
      grantName: "Mail watches",
      credentialLabel: "Fictional mail desktop",
      capabilities: ["answer"],
      watches: "policy",
      clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
    });
    taskConnection = await authorizeMcpClient(gateway, {
      principalName: "Fictional task connector",
      grantName: "Task answers",
      credentialLabel: "Fictional task runner",
      capabilities: ["answer"],
    });
  }, 300_000);

  afterAll(async () => {
    for (const client of [connection, taskConnection]) {
      if (client) await Promise.allSettled([client.client.close(), client.transport.close()]);
    }
    await harness?.destroy();
    await compiler?.close();
    await reviewer?.close();
    await receiver?.close();
    await trigger?.close();
  }, 30_000);

  test("a signed hook set by the owner takes Send test, and a 2xx handles a firing", async () => {
    const created = await callTool(connection, "create_watch", {
      condition: SIGNED_CONDITION,
      requestId: `fictional-signed-${randomUUID()}`,
    });
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    signedId = (created.structuredContent as WatchView).watchId;
    await waitFor(
      "the signed watch to start",
      async () => {
        const got = (await callTool(connection, "get_watch", { watchId: signedId }))
          .structuredContent as WatchView;
        return got.status === "active" ? got : undefined;
      },
      60_000,
    );

    const made = await portalJson<{ secret: string; hook: HookView }>(
      harness.gatewayUrl,
      connection.portal,
      `/admin/watch/watches/${encodeURIComponent(signedId)}/hook`,
      { format: "signed", url: `${receiver.origin}/hooks/watch` },
      "PUT",
    );
    expect(made.secret).toMatch(/^whsec_/u);
    receiver.state.secret = made.secret;
    expect(JSON.stringify(await hookOf(signedId))).not.toContain(made.secret);
    const routed = (await callTool(connection, "get_watch", { watchId: signedId }))
      .structuredContent as WatchView;
    expect(routed.route).toMatchObject({ kind: "watch_hook", format: "signed" });

    const tested = await portalJson<{ result: { delivered: boolean } }>(
      harness.gatewayUrl,
      connection.portal,
      `/admin/watch/watches/${encodeURIComponent(signedId)}/hook/test`,
      {},
      "POST",
    );
    expect(tested.result.delivered).toBe(true);
    expect(receiver.state.posts.at(-1)?.json).toMatchObject({
      name: EVENT,
      data: { test: true },
    });

    await pushMail("Your order has shipped");
    const handled = await waitFor(
      "the firing handled on the hook's 2xx",
      async () => (await firings(signedId)).find((firing) => firing.state === "handled"),
      180_000,
    );
    expect(
      receiver.state.posts.some(
        (post) => (post.json["data"] as { firingId?: string }).firingId === handled.firingId,
      ),
    ).toBe(true);
  }, 300_000);

  test("a signed hook that keeps failing is suspended, and the owner is told", async () => {
    receiver.state.failing = true;
    await pushMail("Your weekly newsletter");
    const told = await notification(
      "the suspension notice",
      (n) => n.kind === "watch" && n.title === "A watch's hook stopped answering",
    );
    expect(told.route).toMatchObject({ watchId: signedId });
    expect((await hookOf(signedId))?.suspended).toBe(true);
    receiver.state.failing = false;
  }, 300_000);

  test("an agent's Claude task waits for the owner, who approves it with another connection allowed to ask", async () => {
    const created = await untilCompiled(
      await callTool(connection, "create_watch", {
        condition: TASK_CONDITION,
        requestId: `fictional-task-${randomUUID()}`,
        deliverTo: { kind: "claude_task", url: triggerUrl, token: TOKEN },
      }),
      async (watchId) => callTool(connection, "get_watch", { watchId }),
    );
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    expect(JSON.stringify(created)).not.toContain(TOKEN);
    expect(textOf(created)).toContain(TRIGGER_ID);
    taskId = (created.structuredContent as WatchView).watchId;

    // A destination elsewhere than the trigger endpoint is a tool error.
    const refused = await callTool(connection, "create_watch", {
      condition: TASK_CONDITION,
      requestId: `fictional-refused-${randomUUID()}`,
      deliverTo: { kind: "claude_task", url: `${receiver.origin}/fire`, token: TOKEN },
    });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("trigger address");

    const approval = await waitFor(
      "the task watch's approval",
      async () => {
        const { approvals } = await harness.gatewayJson<{ approvals: Array<{ id: string }> }>(
          "/admin/privacy/subscription-approvals",
        );
        for (const { id } of approvals) {
          const { approval: detail } = await harness.gatewayJson<{
            approval: {
              id: string;
              status: string;
              condition: { description: string };
              firingEstimate?: { perDay: number | null; requiresOwnerApproval: boolean };
              deliverTo?: { triggerId: string; awaitingOwner: boolean; watchId: string };
            };
          }>(`/admin/privacy/subscription-approvals/${encodeURIComponent(id)}`);
          if (detail.condition.description === TASK_CONDITION && detail.deliverTo) return detail;
        }
        return undefined;
      },
      60_000,
    );
    // The policy allows everything here; the task is what holds it.
    expect(approval.status).toBe("pending");
    expect(approval.firingEstimate?.perDay).toEqual(expect.any(Number));
    expect(approval.firingEstimate?.perDay).toBeLessThanOrEqual(10_000);
    expect(approval.firingEstimate?.requiresOwnerApproval).toBe(false);
    expect(approval.deliverTo).toMatchObject({
      triggerId: TRIGGER_ID,
      awaitingOwner: true,
      watchId: taskId,
    });
    expect(JSON.stringify(approval)).not.toContain(TOKEN);

    // One decision approves the watch and its task, as the portal and the
    // phone apps send it, naming the connection allowed to ask.
    const resolved = await portalJson<{
      approval: { status: string; deliverTo?: Record<string, unknown> };
    }>(
      harness.gatewayUrl,
      connection.portal,
      `/admin/privacy/subscription-approvals/${encodeURIComponent(approval.id)}/resolve`,
      { decision: "approve", confirmTask: { askGrantId: taskConnection.grantId } },
      "POST",
    );
    expect(resolved.approval.status).toBe("approved");
    expect(resolved.approval.deliverTo).toMatchObject({
      triggerId: TRIGGER_ID,
      awaitingOwner: false,
      askGrantId: taskConnection.grantId,
    });
    const confirmed = await portalJson<{ hook: HookView | null }>(
      harness.gatewayUrl,
      connection.portal,
      `/admin/watch/watches/${encodeURIComponent(taskId)}/hook`,
      undefined,
      "GET",
    );
    expect(confirmed.hook).toMatchObject({
      format: "claude_task",
      triggerId: TRIGGER_ID,
      awaitingOwner: false,
      askGrantId: taskConnection.grantId,
    });
    const view = await waitFor(
      "the task watch to start",
      async () => {
        const got = (await callTool(connection, "get_watch", { watchId: taskId }))
          .structuredContent as WatchView;
        return got.status === "active" ? got : undefined;
      },
      60_000,
    );
    expect(view.route).toMatchObject({ kind: "watch_hook", format: "claude_task" });
    expect(view.deliverTo).toMatchObject({ triggerId: TRIGGER_ID, confirmed: true });
  }, 300_000);

  test("Send test fires the task with a message that says it is a test", async () => {
    const before = trigger.state.posts.length;
    const tested = await portalJson<{ result: { delivered: boolean } }>(
      harness.gatewayUrl,
      connection.portal,
      `/admin/watch/watches/${encodeURIComponent(taskId)}/hook/test`,
      {},
      "POST",
    );
    expect(tested.result.delivered).toBe(true);
    const [post] = trigger.state.posts.slice(before);
    expect(post).toMatchObject({
      path: `/v1/claude_code/routines/${TRIGGER_ID}/fire`,
      authorization: `Bearer ${TOKEN}`,
    });
    expect(post!.contentType).toContain("application/json");
    expect(post!.text).toContain("test message");
    expect(post!.text).not.toContain("firingId");

    // Tests of one watch are spaced.
    const again = await portalRequest(
      harness.gatewayUrl,
      connection.portal,
      "POST",
      `/admin/watch/watches/${encodeURIComponent(taskId)}/hook/test`,
      {},
    );
    expect(again.status).toBe(429);
  }, 120_000);

  test("a 429 is retried after Retry-After, and the allowed connection's question handles the firing", async () => {
    const pushedAt = Date.now();
    const target = taskFiringTarget(async (id) =>
      (await firings(taskId)).some(
        (firing) => firing.firingId === id && firing.firedAt >= pushedAt,
      ),
    );
    trigger.state.script.push({
      status: 429,
      headers: { "Retry-After": "1" },
      when: target.matches,
    });
    await pushMail("Your invoice is ready");
    const firingId = await waitFor(
      "the actual firing selected for the scripted 429",
      () => target.firingId,
      120_000,
    );
    const posts = await waitFor(
      "the firing sent again after the 429",
      () => {
        const got = trigger.state.posts.filter((post) =>
          post.text.includes(`firingId "${firingId}"`),
        );
        return got.length >= 2 ? got : undefined;
      },
      120_000,
    ).catch(async (error: unknown) => {
      const sent = trigger.state.posts.map(
        (post) => /firingId "([^"]+)"/u.exec(post.text)?.[1] ?? "(other)",
      );
      throw new Error(
        `${String(error)}; firing ${firingId}; script left ${trigger.state.script.length}; ` +
          `sent ${JSON.stringify(sent)}; ${JSON.stringify(await firings(taskId))}`,
      );
    });
    expect(posts[0]!.text).toBe(posts[1]!.text);
    expect(posts[0]!.text).toContain(taskId);
    // Ids only: nothing the watch saw.
    expect(posts[0]!.text).not.toContain("Your invoice is ready");
    expect(posts[0]!.text).not.toContain("A parcel is on its way.");

    const delivered = await waitFor(
      "the firing recorded as delivered",
      async () =>
        (await firings(taskId)).find(
          (firing) => firing.firingId === firingId && firing.state === "delivered",
        ),
      60_000,
    );
    expect(delivered.ownerToldAt).toBeNull();

    const answered = await callTool(taskConnection, "ask_omnesis", {
      question: QUESTION,
      requestId: `fictional-task-question-${randomUUID()}`,
      firingId,
    });
    expect(answered.isError, JSON.stringify(answered)).not.toBe(true);
    await waitFor(
      "the firing handled by the allowed connection",
      async () =>
        (await firings(taskId)).find(
          (firing) => firing.firingId === firingId && firing.state === "handled",
        ),
      60_000,
    );
  }, 300_000);

  test("a 500 is not sent again, and the owner is told the firing was not delivered", async () => {
    const before = trigger.state.posts.length;
    const pushedAt = Date.now();
    const target = taskFiringTarget(async (id) =>
      (await firings(taskId)).some(
        (firing) => firing.firingId === id && firing.firedAt >= pushedAt,
      ),
    );
    trigger.state.script.push({
      status: 500,
      when: target.matches,
    });
    await pushMail("Your subscription renews soon");
    const gaveUp = await waitFor(
      "the firing given up on",
      async () => {
        const firing = (await firings(taskId)).find((item) => item.firingId === target.firingId);
        return firing?.state === "gave_up" ? firing : undefined;
      },
      180_000,
    );
    const told = await notification(
      "the not-delivered follow-up",
      (n) =>
        n.kind === "watch" &&
        n.title === "A watch firing was not delivered" &&
        n.route?.watchId === taskId,
    );
    expect(told.route).toMatchObject({ watchId: taskId });
    // Several retry windows later, the stand-in still saw that firing once.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    const sent = trigger.state.posts
      .slice(before)
      .filter((post) => post.text.includes(`firingId "${gaveUp.firingId}"`));
    expect(sent).toHaveLength(1);
  }, 300_000);
});
