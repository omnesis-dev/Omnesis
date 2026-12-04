// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A connection's watch's instructions on a real gateway: what the agent says
 * to do when the watch fires, and whether a woken run continues its
 * conversation or starts fresh.
 *
 * An agent creates a watch with instructions. The privacy review reads them
 * with the condition and purpose, the watch's approval shows them, and
 * `get_watch` returns them. A firing's payload carries the preference but
 * never the instructions; asking Omnesis about the firing returns them with
 * the purpose, to the keeping connection only: another connection's question
 * is refused and learns nothing. The agent asks to change them; the owner is
 * told, and until the owner approves, the approved version keeps answering.
 * Approving swaps in the change, and keeping the current version after a
 * later change leaves the approved one in place.
 *
 * Substituted, at the production seams: the `watch-compiler` model that
 * compiles each condition and the `privacy-reviewer`, by scripted servers
 * that allow everything and record what they were asked. The agent behind
 * Answer is the universe's replay cassettes. Firings reach a loopback signed
 * receiver the owner sets as the watch's hook. Pushes go to a fake APNs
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
import { authorizeMcpClient, portalJson, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const QUESTION = "When is the Halden Press order due to arrive?";
const CONDITION = "Tell me whenever a new email arrives so I can file invoices";
const PURPOSE = "File fictional invoices as they arrive";
const FIRST = "File the invoice under Bills and add its due date to the fictional budget sheet.";
const SECOND = "File the invoice under Bills. Skip the budget sheet.";
const THIRD = "Forward every invoice to the fictional archive.";

const COMPILED = {
  decision: "compile",
  watch: {
    name: "file-new-invoices",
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
  rationale: "The policy's rule on new mail allows this.",
};

// ── Loopback receiver ───────────────────────────────────────────────────────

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

interface Post {
  raw: string;
  json: { data?: Record<string, unknown> };
}

/** A signed receiver: checks each post with the secret the owner was shown, and keeps it. */
async function startSignedReceiver() {
  const state = { secret: "", posts: [] as Post[] };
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
      if (!valid) {
        res.writeHead(401);
        res.end();
        return;
      }
      state.posts.push({ raw: body, json: JSON.parse(body) as Post["json"] });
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

// ── Helpers ─────────────────────────────────────────────────────────────────

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}

interface WatchView {
  watchId: string;
  status: string;
  instructions: string | null;
  prefer: string | null;
  instructionsChange: { instructions: string | null; prefer: string | null } | null;
}

interface FiringWatch {
  watchId: string;
  purpose: string | null;
  instructions: string | null;
  prefer: string | null;
}

interface InstructionsDocument {
  instructions: string | null;
  prefer: string | null;
  change: { id: string; instructions: string | null; prefer: string | null } | null;
}

interface ClaimedNotification {
  id: string;
  kind: string;
  title: string;
  body?: string;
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

describe("a connection's watch keeps instructions the owner approves", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let reviewer: OpenAiServerHandle;
  let receiver: Awaited<ReturnType<typeof startSignedReceiver>>;
  let keeper: AuthorizedMcpClient;
  /** Another connection of the same owner, which must learn nothing about the watch. */
  let other: AuthorizedMcpClient;
  let phoneAuth = "";
  const claimed: ClaimedNotification[] = [];
  const reviewPrompts: string[] = [];

  let watchId = "";
  let firstFiringId = "";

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

  async function pushMail(title: string): Promise<void> {
    const sourceId = harness.getSourceIds().find((id) => id.startsWith("gmail:"))!;
    await harness.pushDocument({
      externalId: `fictional-instructions-mail-${randomUUID()}`,
      sourceId,
      providerId: "google",
      documentType: "email",
      title,
      content: "An invoice is attached.",
    });
  }

  /** The next firing the hook receives after `before` posts, with its payload. */
  async function nextFiring(before: number): Promise<Post> {
    return waitFor(
      "a firing at the watch's hook",
      () =>
        receiver.state.posts
          .slice(before)
          .find((post) => typeof post.json.data?.["firingId"] === "string"),
      180_000,
    );
  }

  async function ask(connection: AuthorizedMcpClient, firingId: string): Promise<ToolResult> {
    return callTool(connection, "ask_omnesis", {
      question: QUESTION,
      requestId: `fictional-instructions-question-${randomUUID()}`,
      firingId,
    });
  }

  function firingWatch(result: ToolResult): FiringWatch {
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    return (result.structuredContent as { watch: FiringWatch }).watch;
  }

  async function ownerInstructions(): Promise<InstructionsDocument> {
    return portalJson<InstructionsDocument>(
      harness.gatewayUrl,
      keeper.portal,
      `/admin/watch/watches/${encodeURIComponent(watchId)}/instructions`,
    );
  }

  beforeAll(async () => {
    receiver = await startSignedReceiver();
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) =>
        promptTextOf(messages).includes(CONDITION)
          ? { kind: "text", text: `\`\`\`json\n${JSON.stringify(COMPILED, null, 2)}\n\`\`\`` }
          : { kind: "text", text: "Nothing to do." },
    });
    reviewer = await startOpenAiServer({
      modelId: "scripted-privacy-reviewer",
      respond: (messages) => {
        if (messages.some((message) => message.role === "tool")) {
          return { kind: "text", text: "Recorded." };
        }
        reviewPrompts.push(promptTextOf(messages));
        return { kind: "tool", name: "submit_privacy_review", args: ALLOW };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "default",
      agentBackend: "replay",
      apnsBackend: "fake",
      // The watch also fires on mail the corpus already holds, in one burst.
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
          { method: "POST", body: JSON.stringify({ dsl: { watch: COMPILED.watch }, days: 90 }) },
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
    keeper = await authorizeMcpClient(gateway, {
      principalName: "Fictional invoice assistant",
      grantName: "Invoice watches",
      credentialLabel: "Fictional invoice desktop",
      capabilities: ["answer"],
      watches: "policy",
      clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
    });
    other = await authorizeMcpClient(gateway, {
      principalName: "Fictional research assistant",
      grantName: "Research answers",
      credentialLabel: "Fictional research laptop",
      capabilities: ["answer"],
      watches: "policy",
      // It declares the events extension too, so it is offered the watch tools and its reads
      // reach the scoping this suite checks, not a missing tool.
      clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
    });
  }, 300_000);

  afterAll(async () => {
    for (const client of [keeper, other]) {
      if (client) await Promise.allSettled([client.client.close(), client.transport.close()]);
    }
    await harness?.destroy();
    await compiler?.close();
    await reviewer?.close();
    await receiver?.close();
  }, 30_000);

  test("instructions saved with a watch are reviewed, shown on its approval and returned by get_watch", async () => {
    const tooLong = await callTool(keeper, "create_watch", {
      condition: CONDITION,
      requestId: `fictional-too-long-${randomUUID()}`,
      instructions: "x".repeat(2_001),
    });
    expect(tooLong.isError).toBe(true);

    const created = await callTool(keeper, "create_watch", {
      condition: CONDITION,
      purpose: PURPOSE,
      instructions: FIRST,
      prefer: "same_conversation",
      requestId: `fictional-instructions-${randomUUID()}`,
    });
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    watchId = (created.structuredContent as WatchView).watchId;
    const view = await waitFor(
      "the watch to start",
      async () => {
        const got = (await callTool(keeper, "get_watch", { watchId }))
          .structuredContent as WatchView;
        return got.status === "active" ? got : undefined;
      },
      60_000,
    );
    expect(view).toMatchObject({
      instructions: FIRST,
      prefer: "same_conversation",
      instructionsChange: null,
    });

    // The privacy review read the instructions with the condition.
    expect(reviewPrompts.some((prompt) => prompt.includes(FIRST))).toBe(true);

    const approval = await waitFor(
      "the watch's approval",
      async () => {
        const { approvals } = await harness.gatewayJson<{ approvals: Array<{ id: string }> }>(
          "/admin/privacy/subscription-approvals",
        );
        for (const { id } of approvals) {
          const { approval: detail } = await harness.gatewayJson<{
            approval: {
              condition: { description: string };
              firingEstimate?: { perDay: number | null; requiresOwnerApproval: boolean };
              instructions?: { instructions: string | null; prefer: string | null };
            };
          }>(`/admin/privacy/subscription-approvals/${encodeURIComponent(id)}`);
          if (detail.condition.description === CONDITION) return detail;
        }
        return undefined;
      },
      60_000,
    );
    expect(approval.instructions).toEqual({ instructions: FIRST, prefer: "same_conversation" });
    expect(approval.firingEstimate?.perDay).toEqual(expect.any(Number));
    expect(approval.firingEstimate?.perDay).toBeLessThanOrEqual(10_000);
    expect(approval.firingEstimate?.requiresOwnerApproval).toBe(false);

    // The other connection does not see the watch at all.
    const elsewhere = await callTool(other, "get_watch", { watchId });
    expect(elsewhere.isError).toBe(true);
    expect(JSON.stringify(elsewhere)).not.toContain(FIRST);
  }, 300_000);

  test("a firing carries the preference but not the instructions, which only the keeper's question returns", async () => {
    const made = await portalJson<{ secret: string }>(
      harness.gatewayUrl,
      keeper.portal,
      `/admin/watch/watches/${encodeURIComponent(watchId)}/hook`,
      { format: "signed", url: `${receiver.origin}/hooks/watch` },
      "PUT",
    );
    receiver.state.secret = made.secret;

    const before = receiver.state.posts.length;
    await pushMail("Invoice INV-1001 is ready");
    const post = await nextFiring(before);
    expect(post.json.data).toMatchObject({ watchId, prefer: "same_conversation" });
    expect(post.raw).not.toContain(FIRST);
    expect(post.raw).not.toContain("Bills");
    firstFiringId = String(post.json.data!["firingId"]);

    const answered = await ask(keeper, firstFiringId);
    expect(firingWatch(answered)).toMatchObject({
      watchId,
      purpose: PURPOSE,
      instructions: FIRST,
      prefer: "same_conversation",
    });
    expect(textOf(answered)).toContain(FIRST);

    const refused = await ask(other, firstFiringId);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).not.toContain(FIRST);
    expect(JSON.stringify(refused)).not.toContain(PURPOSE);
  }, 300_000);

  test("a change waits for the owner while the approved version keeps answering, and approving swaps it in", async () => {
    const changed = await callTool(keeper, "update_watch", {
      watchId,
      instructions: SECOND,
      prefer: "fresh_run",
    });
    expect(changed.isError, JSON.stringify(changed)).not.toBe(true);
    expect(changed.structuredContent).toMatchObject({
      instructions: FIRST,
      prefer: "same_conversation",
      instructionsChange: { instructions: SECOND, prefer: "fresh_run" },
    });

    const told = await notification(
      "the change notice",
      (n) => n.kind === "watch" && n.title === "An agent asks to change a watch's instructions",
    );
    expect(told.route).toMatchObject({ watchId });
    expect(JSON.stringify(told)).not.toContain(SECOND);

    // Until the owner decides, the approved version answers.
    expect(firingWatch(await ask(keeper, firstFiringId))).toMatchObject({
      instructions: FIRST,
      prefer: "same_conversation",
    });

    const waiting = await ownerInstructions();
    expect(waiting).toMatchObject({
      instructions: FIRST,
      prefer: "same_conversation",
      change: { instructions: SECOND, prefer: "fresh_run" },
    });
    const approved = await portalJson<InstructionsDocument>(
      harness.gatewayUrl,
      keeper.portal,
      `/admin/watch/watches/${encodeURIComponent(watchId)}/instructions/decide`,
      { changeId: waiting.change!.id, decision: "approve" },
      "POST",
    );
    expect(approved).toEqual({ instructions: SECOND, prefer: "fresh_run", change: null });

    const before = receiver.state.posts.length;
    await pushMail("Invoice INV-1002 is ready");
    const post = await nextFiring(before);
    expect(post.json.data).toMatchObject({ watchId, prefer: "fresh_run" });
    expect(post.raw).not.toContain(SECOND);
    expect(firingWatch(await ask(keeper, String(post.json.data!["firingId"])))).toMatchObject({
      instructions: SECOND,
      prefer: "fresh_run",
    });
  }, 300_000);

  test("keeping the current version drops a later change", async () => {
    const changed = await callTool(keeper, "update_watch", { watchId, instructions: THIRD });
    expect(changed.isError, JSON.stringify(changed)).not.toBe(true);
    const waiting = await ownerInstructions();
    expect(waiting.change).toMatchObject({ instructions: THIRD, prefer: "fresh_run" });
    const kept = await portalJson<InstructionsDocument>(
      harness.gatewayUrl,
      keeper.portal,
      `/admin/watch/watches/${encodeURIComponent(watchId)}/instructions/decide`,
      { changeId: waiting.change!.id, decision: "keep" },
      "POST",
    );
    expect(kept).toEqual({ instructions: SECOND, prefer: "fresh_run", change: null });
    const view = (await callTool(keeper, "get_watch", { watchId })).structuredContent as WatchView;
    expect(view).toMatchObject({
      instructions: SECOND,
      prefer: "fresh_run",
      instructionsChange: null,
    });
    expect(firingWatch(await ask(keeper, firstFiringId))).toMatchObject({ instructions: SECOND });
  }, 300_000);
});
