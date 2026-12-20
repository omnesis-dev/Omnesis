// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An agent's watch request that needs the owner, decided through the approval
 * hook on a real gateway.
 *
 * A connected app creates a watch with a Claude task. Its expected activity
 * keeps it from starting on the privacy policy alone, so the portal marks it
 * as needing the owner. The hook receives that same request, with the
 * estimate and the reason in its review, and the Claude task as its own
 * approval; approving both through the hook starts the watch and confirms the
 * task, exactly as the portal or a phone would.
 *
 * Substituted, at the production seams: the `watch-compiler` model and the
 * `privacy-reviewer`, by scripted servers that allow everything. The hook
 * service is a loopback HTTPS recipient in bearer mode; Anthropic's trigger
 * endpoint is a loopback stand-in that is never fired here.
 */

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer, type Server } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { APNS_WAKE_PAYLOAD } from "@omnesis/core/push";
import { generateSelfSigned } from "@omnesis/gateway/src/tls.js";
import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { verifiedLoopbackFetch } from "./verified-tls-fetch.js";
import { untilCompiled } from "./watch-create-helpers.js";
import type {
  ApprovalHookEvent,
  ApprovalHookSettledEvent,
} from "@omnesis/gateway/src/privacy/approval-hook.js";
import type { AddressInfo } from "node:net";

const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const CONDITION = "Tell me about each new email so a fictional task can file it";
const TOKEN = "sk-fictional-trigger-token-0123456789abcdef";
const TRIGGER_ID = "trig_01FictionalFiler";
const CALLBACK_PATH = "/privacy/approval-hook/decisions";

const COMPILED = {
  decision: "compile",
  watch: {
    name: "file-new-email",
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

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
}

async function waitFor<T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 60_000,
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

describe("a watch request that needs the owner, through the approval hook", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let reviewer: OpenAiServerHandle;
  let recipient: Server;
  let trigger: HttpServer;
  let connection: AuthorizedMcpClient;
  let directory: string;
  let callbackFetch: typeof fetch;
  let hookToken = "";
  const events: ApprovalHookEvent[] = [];
  const settled: ApprovalHookSettledEvent[] = [];

  async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    return (await connection.client.callTool({ name, arguments: args })) as ToolResult;
  }

  async function decide(event: ApprovalHookEvent, decision: "approve" | "deny") {
    const response = await callbackFetch(harness.gatewayUrl + CALLBACK_PATH, {
      method: "POST",
      headers: { Authorization: `Bearer ${hookToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...event.decisionContext, decision, timestamp: Date.now() }),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "omnesis-hook-watches-"));
    const tls = await generateSelfSigned();
    const ca = join(directory, "recipient-ca.pem");
    await writeFile(ca, tls.cert, { mode: 0o600 });
    recipient = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as
          ApprovalHookEvent | ApprovalHookSettledEvent;
        if (payload.type === "approval.pending") events.push(payload);
        if (payload.type === "approval.settled") settled.push(payload);
        res.writeHead(204).end();
      })().catch(() => res.writeHead(500).end());
    });
    await new Promise<void>((resolve) => recipient.listen(0, "127.0.0.1", resolve));
    const recipientUrl = `https://localhost:${(recipient.address() as AddressInfo).port}/events`;
    trigger = createHttpServer((_req, res) => res.writeHead(200).end("{}"));
    await new Promise<void>((resolve) => trigger.listen(0, "127.0.0.1", resolve));
    const triggerOrigin = `http://127.0.0.1:${(trigger.address() as AddressInfo).port}`;

    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: (messages) =>
        promptTextOf(messages).includes(CONDITION)
          ? { kind: "text", text: `\`\`\`json\n${JSON.stringify(COMPILED, null, 2)}\n\`\`\`` }
          : { kind: "text", text: "Nothing to do." },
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
      apnsBackend: "fake",
      // With no automatic allowance, any measured or unknown rate needs the
      // owner, so the request waits for a decision whatever the replay saw.
      extraGatewayConfig: { gateway: { watch: { maxAutoApprovedFiringsPerDay: 0 } } },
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
        NODE_EXTRA_CA_CERTS: ca,
        NODE_TLS_REJECT_UNAUTHORIZED: "1",
        OMNESIS_TEST_CLAUDE_TASK_TRIGGER_ORIGIN: triggerOrigin,
        OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS: triggerOrigin,
      },
    });
    await harness.start();
    callbackFetch = verifiedLoopbackFetch(
      harness.gatewayUrl,
      await readFile(join(harness.getConfigDir(), "tls", "cert.pem"), "utf8"),
      fetch,
    );
    hookToken = (
      await harness.gatewayJson<{ bearerToken: string }>("/admin/privacy/approval-hook", {
        method: "PUT",
        body: JSON.stringify({ url: recipientUrl }),
      })
    ).bearerToken;
    connection = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional filing assistant",
        grantName: "Filing watches",
        credentialLabel: "Fictional filing desktop",
        capabilities: ["answer"],
        watches: "policy",
        clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
      },
    );
  }, 300_000);

  afterAll(async () => {
    if (connection)
      await Promise.allSettled([connection.client.close(), connection.transport.close()]);
    await harness?.destroy();
    await compiler?.close();
    await reviewer?.close();
    for (const server of [recipient, trigger]) {
      if (!server) continue;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  }, 30_000);

  test("the hook gets the request with the app's warning and the task as its own approval, and approves both", async () => {
    const capabilities = { watchApprovalNotifications: true };
    const ios = await harness.registerFakeIosDevice("Fictional review phone", capabilities);
    const android = await harness.gatewayJson<{ token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "Fictional review tablet",
        kind: "android",
        scopes: ["admin", "push:claim"],
        capabilities,
      }),
    });
    const legacy = await harness.registerFakeIosDevice("Fictional legacy phone");
    const claim = (token: string, supported = true) =>
      fetch(harness.gatewayUrl + "/notifications/claim", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(supported ? { "X-Omnesis-Watch-Approval-Notifications": "1" } : {}),
        },
        body: "{}",
        signal: AbortSignal.timeout(10_000),
      });
    const created = await untilCompiled(
      await callTool("create_watch", {
        condition: CONDITION,
        requestId: `fictional-hook-watch-${randomUUID()}`,
        deliverTo: {
          kind: "claude_task",
          url: `http://127.0.0.1:${(trigger.address() as AddressInfo).port}/v1/claude_code/routines/${TRIGGER_ID}/fire`,
          token: TOKEN,
        },
      }),
      async (watchId) => callTool("get_watch", { watchId }),
    );
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const watchId = (created.structuredContent as { watchId: string }).watchId;

    const approval = await waitFor("the watch's approval", async () => {
      const { approvals } = await harness.gatewayJson<{ approvals: Array<{ id: string }> }>(
        "/admin/privacy/subscription-approvals",
      );
      for (const { id } of approvals) {
        const { approval: detail } = await harness.gatewayJson<{
          approval: {
            id: string;
            status: string;
            condition: { description: string };
            firingEstimate?: { requiresOwnerApproval: boolean };
          };
        }>(`/admin/privacy/subscription-approvals/${encodeURIComponent(id)}`);
        if (detail.condition.description === CONDITION) return detail;
      }
      return undefined;
    });
    expect(approval.status).toBe("pending");
    expect(approval.firingEstimate?.requiresOwnerApproval).toBe(true);

    // A carrier learns only that the app should wake. Each eligible phone
    // independently claims the same review that the portal and hook see.
    const wake = await waitFor("the owner's watch wake", () =>
      harness.getApnsPushes().find((push) => push.deviceToken === ios.token),
    );
    expect(wake.payload).toEqual(APNS_WAKE_PAYLOAD);
    for (const token of [ios.authToken, android.token]) {
      const response = await claim(token);
      expect(response.status).toBe(200);
      const delivery: unknown = await response.json();
      expect(delivery).toMatchObject({
        kind: "privacy-approval",
        route: { kind: "privacy-approval", approvalKind: "watch", approvalId: approval.id },
      });
      expect(JSON.stringify(delivery)).not.toContain(TOKEN);
    }
    expect((await claim(legacy.authToken)).status).toBe(204);

    const request = await waitFor("the hook to receive the watch request", () =>
      events.find((event) => event.kind === "subscription" && event.approvalId === approval.id),
    );
    expect(request.review.text).toContain("Expected activity:");
    expect(request.review.text).toMatch(
      /Needs your approval: (how often it would fire is unknown|it would fire more often than the automatic approval limit of 0 a day)/,
    );
    expect(JSON.stringify(request)).not.toContain(TOKEN);

    const task = await waitFor("the hook to receive the Claude task", () =>
      events.find((event) => event.kind === "watch-task"),
    );
    expect(task.review.title).toBe("Confirm Claude task");
    expect(task.review.text).toContain(TRIGGER_ID);
    expect(JSON.stringify(task)).not.toContain(TOKEN);

    const delayed = await harness.registerFakeIosDevice("Fictional late phone", capabilities);
    expect(await decide(request, "approve")).toEqual({
      status: 200,
      body: { status: "resolved", approvalId: approval.id },
    });
    const decided = await harness.gatewayJson<{
      approval: { status: string; resolvedBy: string };
    }>(`/admin/privacy/subscription-approvals/${encodeURIComponent(approval.id)}`);
    expect(decided.approval).toMatchObject({ status: "approved", resolvedBy: "hook" });

    expect(await harness.gatewayJson("/admin/watch/pending-decisions")).toMatchObject({
      total: 1,
      newWatches: 0,
      taskConfirmations: 1,
      watchIds: [watchId],
    });
    await waitFor("a separate task wake", () =>
      harness.getApnsPushes().find((push) => push.deviceToken === delayed.token),
    );
    for (const token of [ios.authToken, android.token]) {
      const next = await claim(token);
      expect(next.status).toBe(200);
      expect(await next.json()).toMatchObject({ kind: "watch", route: { kind: "watch", watchId } });
    }
    expect((await claim(legacy.authToken, false)).status).toBe(204);

    expect(await decide(task, "approve")).toEqual({
      status: 200,
      body: { status: "resolved", approvalId: task.approvalId },
    });
    const { hook } = await harness.gatewayJson<{
      hook: { format: string; awaitingOwner: boolean; triggerId: string };
    }>(`/admin/watch/watches/${encodeURIComponent(watchId)}/hook`);
    expect(hook).toMatchObject({
      format: "claude_task",
      awaitingOwner: false,
      triggerId: TRIGGER_ID,
    });
    expect(await harness.gatewayJson("/admin/watch/pending-decisions")).toMatchObject({
      total: 0,
      watchIds: [],
    });
    expect((await claim(delayed.authToken)).status).toBe(204);
    // A client that never learned about watch approvals still receives its usual messages.
    await harness.gatewayJson(`/admin/push/test?deviceId=${legacy.deviceId}`, { method: "POST" });
    const diagnostic = await claim(legacy.authToken, false);
    expect(diagnostic.status).toBe(200);
    expect(await diagnostic.json()).toMatchObject({ kind: "diagnostic" });
    // A retried confirmation changes nothing: the task no longer waits.
    expect((await decide(task, "approve")).status).toBe(410);

    const view = await waitFor("the watch to start", async () => {
      const got = (await callTool("get_watch", { watchId })).structuredContent as {
        status: string;
        deliverTo: { confirmed: boolean } | null;
      };
      return got.status === "active" ? got : undefined;
    });
    expect(view.deliverTo).toMatchObject({ confirmed: true });

    // The service hears that neither request waits any more. The task's own
    // record went with its decision, so only that it is closed is known.
    await waitFor("both requests to be reported settled", () =>
      settled.length >= 2 ? settled : undefined,
    );
    expect(settled).toHaveLength(2);
    for (const [event, status] of [
      [request, "approved"],
      [task, "closed"],
    ] as const)
      expect(settled).toContainEqual({
        version: 1,
        type: "approval.settled",
        kind: event.kind,
        approvalId: event.approvalId,
        disclosureDigest: event.disclosureDigest,
        receipt: event.receipt,
        status,
      });
  }, 300_000);
});
