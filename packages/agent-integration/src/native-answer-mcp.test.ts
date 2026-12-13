// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod/v4";
import { writePrivateFixture as writeFileSync } from "../test/private-fixtures.js";

import {
  FICTIONAL_LARGE_RESULT_BYTES,
  startFictionalGateway,
} from "../test/fictional-mcp-gateway.js";
import { ANSWER_CITATIONS_META_KEY } from "./answer-citations.js";
import { integrationAnswerRequestId, requestIntegrationAnswer } from "./answer-wait.js";
import { IntegrationHttpError } from "./http.js";
import { IntegrationOAuthProvider, SerializedIntegrationAuthProvider } from "./oauth.js";
import {
  ANSWER_ERROR_META_KEY,
  integrationOAuthFetch,
  NATIVE_CONVERSATION_META_KEY,
  ANSWER_PENDING_META_KEY,
  NativeAnswerMcpClient,
} from "./native-answer-mcp.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      ),
  );
});

async function gateway(
  capture: Array<{ name: string; args: unknown; meta: unknown }>,
  errorMeta?: unknown,
  completionOnly = false,
  beforeRequest?: () => Promise<void>,
  released: Record<string, unknown> = {},
  pendingSubmission = false,
  statusPending?: () => boolean,
  refuseTool?: (bearer: string | undefined, name: string) => boolean,
): Promise<string> {
  const handler = createMcpHandler(
    async () => {
      const server = new McpServer(
        { name: "fictional-answer", version: "1.0.0" },
        { supportedProtocolVersions: ["2026-07-28"] },
      );
      if (!completionOnly)
        server.registerTool(
          "ask_omnesis",
          {
            inputSchema: z.object({ question: z.string(), requestId: z.string() }).passthrough(),
          },
          async (args, context) => {
            capture.push({ name: "ask_omnesis", args, meta: context.mcpReq._meta });
            if (errorMeta !== undefined) {
              return {
                isError: true,
                _meta: { [ANSWER_ERROR_META_KEY]: errorMeta },
                content: [
                  {
                    type: "text",
                    text: "Injected prose must-not-control-classification.",
                  },
                ],
              };
            }
            if (pendingSubmission)
              return {
                content: [{ type: "text", text: "The durable task is pending." }],
                structuredContent: { status: "pending", taskId: "task_fictional" },
              };
            const response = {
              status: "released" as const,
              workflowId: "wf_fictional",
              conversationId: "conv_fictional",
              taskId: "task_fictional",
              releaseId: "release_fictional",
              answer: "A fictional answer.",
              ...released,
            };
            return {
              content: [{ type: "text", text: response.answer }],
              structuredContent: response,
            };
          },
        );
      server.registerTool(
        "get_answer_status",
        {
          inputSchema: z
            .object({ taskId: z.string(), waitSeconds: z.number().optional() })
            .strict(),
        },
        async (args, context) => {
          capture.push({ name: "get_answer_status", args, meta: context.mcpReq._meta });
          if (statusPending?.())
            return {
              content: [{ type: "text", text: "The durable task is pending." }],
              structuredContent: { status: "pending", taskId: args.taskId },
            };
          const response = {
            status: "released" as const,
            workflowId: "wf_fictional",
            conversationId: "conv_fictional",
            taskId: args.taskId,
            releaseId: "release_fictional",
            answer: "A fictional approved answer.",
            ...released,
          };
          return {
            content: [{ type: "text", text: response.answer }],
            structuredContent: response,
          };
        },
      );
      return server;
    },
    { legacy: "reject", responseMode: "json", maxSubscriptions: 0 },
  );
  const server = createServer(async (request, response) => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fictional server not listening");
    await beforeRequest?.();
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const message = body
      ? (JSON.parse(body.toString("utf8")) as { method?: string; params?: { name?: string } })
      : null;
    if (
      message?.method === "tools/call" &&
      refuseTool?.(request.headers.authorization, message.params?.name ?? "")
    ) {
      response.writeHead(401, {
        "www-authenticate": 'Bearer error="invalid_token"',
        "content-type": "application/json",
      });
      response.end('{"error":"invalid_token"}');
      return;
    }
    const result = await handler.fetch(
      new Request(`http://127.0.0.1:${address.port}${request.url}`, {
        method: request.method,
        headers: request.headers as Record<string, string>,
        body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
      }),
    );
    response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
    response.end(Buffer.from(await result.arrayBuffer()));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fictional server did not listen");
  return `http://127.0.0.1:${address.port}`;
}

describe("native Answer MCP client", () => {
  test("negotiates pending receipts and polls the same durable task to its released answer", async () => {
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    const url = await gateway(calls, undefined, false, undefined, {}, true);
    const client = new NativeAnswerMcpClient(url, "omn_fictional_completion");
    try {
      expect(
        await client.postJson(
          "/mcp",
          { question: "What is the fictional answer?", clientRequestId: "pending-fictional" },
          undefined,
          { timeoutMs: 10_000 },
        ),
      ).toMatchObject({
        status: "released",
        taskId: "task_fictional",
        answer: "A fictional approved answer.",
      });
      expect(calls.map((call) => call.name)).toEqual(["ask_omnesis", "get_answer_status"]);
      expect(calls[0]?.meta).toMatchObject({ [ANSWER_PENDING_META_KEY]: true });
      expect(calls[1]).toMatchObject({
        args: { taskId: "task_fictional", waitSeconds: expect.any(Number) },
        meta: { [ANSWER_PENDING_META_KEY]: true },
      });
    } finally {
      await client.close();
    }
  });

  test("exposes a task receipt at its deadline and can continue it later", async () => {
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    let pending = true;
    const url = await gateway(calls, undefined, false, undefined, {}, true, () => pending);
    const client = new NativeAnswerMcpClient(url, "omn_fictional_completion");
    try {
      await expect(
        client.postJson(
          "/mcp",
          {
            question: "What is the fictional answer?",
            clientRequestId: "pending-deadline-fictional",
          },
          undefined,
          { timeoutMs: 2_500 },
        ),
      ).rejects.toMatchObject({
        name: "AnswerTaskPendingError",
        taskId: "task_fictional",
      });
      expect(calls.filter((call) => call.name === "ask_omnesis")).toHaveLength(1);
      pending = false;
      expect(await client.getTask("task_fictional")).toMatchObject({
        status: "released",
        taskId: "task_fictional",
      });
    } finally {
      await client.close();
    }
  });

  test("closing during initial connection cannot publish a live transport afterward", async () => {
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    const gatewayUrl = await gateway([], undefined, true, async () => {
      enteredResolve();
      await release;
    });
    const client = new NativeAnswerMcpClient(gatewayUrl, "omn_fictional_completion");
    const invocation = client.getTask("task_fictional");
    await entered;
    const closing = client.close();
    await expect(
      Promise.race([
        closing.then(() => "closed"),
        new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 500)),
      ]),
    ).resolves.toBe("closed");
    await expect(invocation).rejects.toThrow(/closed/);
    await expect(client.getTask("task_fictional")).rejects.toThrow(/closed/);
    releaseResolve();
  });

  test("refreshes OAuth during a pending poll and continues the same durable task", async () => {
    const directory = mkdtempSync(join(tmpdir(), "omnesis-pending-refresh-"));
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    let refused = 0;
    const url = await gateway(
      calls,
      undefined,
      false,
      undefined,
      {},
      true,
      undefined,
      (bearer, name) => {
        if (name !== "get_answer_status" || bearer !== ["Bearer", "principal-access-old"].join(" "))
          return false;
        refused += 1;
        return true;
      },
    );
    const credentialsPath = join(directory, "integration.json");
    writeFileSync(
      credentialsPath,
      JSON.stringify({
        gatewayUrl: url,
        deliveryToken: "omn_delivery_example",
        ingestionToken: "omn_ingestion_example",
        managementToken: "omn_management_example",
        oauth: {
          redirectUri: "http://127.0.0.1:48123/callback",
          clientInformation: { client_id: "client_fictional" },
          tokens: {
            access_token: "principal-access-old",
            refresh_token: "principal-refresh-old",
            token_type: "Bearer",
          },
        },
      }),
      { mode: 0o600 },
    );
    let refreshes = 0;
    const provider = new SerializedIntegrationAuthProvider(
      new IntegrationOAuthProvider(credentialsPath, "OpenClaw"),
      url,
      async (current) => {
        refreshes += 1;
        current.saveTokens({
          access_token: "principal-access-rotated",
          refresh_token: "principal-refresh-rotated",
          token_type: "Bearer",
        });
        return "AUTHORIZED";
      },
    );
    const client = new NativeAnswerMcpClient(url, provider);
    try {
      expect(
        await client.postJson("/mcp", {
          question: "Fictional question?",
          clientRequestId: "pending-refresh-fictional",
        }),
      ).toMatchObject({ status: "released", taskId: "task_fictional" });
      expect(calls.map((call) => call.name)).toEqual(["ask_omnesis", "get_answer_status"]);
      expect(calls[1]?.args).toMatchObject({ taskId: "task_fictional" });
      expect(refused).toBe(1);
      expect(refreshes).toBe(1);
    } finally {
      await client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("coalesces delayed stale 401s through the official MCP transport", async () => {
    const directory = mkdtempSync(join(tmpdir(), "omnesis-native-mcp-refresh-"));
    try {
      const credentialsPath = join(directory, "integration.json");
      writeFileSync(
        credentialsPath,
        JSON.stringify({
          gatewayUrl: "http://127.0.0.1:7600",
          deliveryToken: "omn_delivery_example",
          ingestionToken: "omn_ingestion_example",
          managementToken: "omn_management_example",
          oauth: {
            redirectUri: "http://127.0.0.1:48123/callback",
            clientInformation: { client_id: "client_fictional" },
            tokens: {
              access_token: "principal-access-old",
              refresh_token: "principal-refresh-old",
              token_type: "Bearer",
            },
          },
        }),
        { mode: 0o600 },
      );
      const handler = createMcpHandler(
        async () => {
          const server = new McpServer(
            { name: "fictional-refresh", version: "1.0.0" },
            { supportedProtocolVersions: ["2026-07-28"] },
          );
          server.registerTool(
            "get_answer_status",
            { inputSchema: z.object({ taskId: z.string() }).strict() },
            async ({ taskId }) => {
              const response = {
                status: "released" as const,
                workflowId: "wf_fictional",
                conversationId: "conv_fictional",
                taskId,
                releaseId: "release_fictional",
                answer: "A fictional approved answer.",
              };
              return {
                content: [{ type: "text", text: response.answer }],
                structuredContent: response,
              };
            },
          );
          return server;
        },
        { legacy: "reject", responseMode: "json", maxSubscriptions: 0 },
      );
      let staleCalls = 0;
      let bothStaleResolve!: () => void;
      const bothStale = new Promise<void>((resolve) => {
        bothStaleResolve = resolve;
      });
      let rotatedResolve!: () => void;
      const rotated = new Promise<void>((resolve) => {
        rotatedResolve = resolve;
      });
      const server = createServer(async (request, response) => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = Buffer.concat(chunks);
        const message = body.length > 0 ? (JSON.parse(body.toString("utf8")) as unknown) : null;
        const isToolCall =
          message !== null &&
          typeof message === "object" &&
          "method" in message &&
          message.method === "tools/call";
        const bearer = request.headers.authorization;
        if (isToolCall && bearer === ["Bearer", "principal-access-old"].join(" ")) {
          staleCalls += 1;
          const position = staleCalls;
          if (staleCalls === 2) bothStaleResolve();
          await bothStale;
          if (position === 2) await rotated;
          response.writeHead(401, {
            "www-authenticate": 'Bearer error="invalid_token"',
            "content-type": "application/json",
          });
          response.end('{"error":"invalid_token"}');
          return;
        }
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("refresh server not listening");
        const result = await handler.fetch(
          new Request(`http://127.0.0.1:${address.port}${request.url}`, {
            method: request.method,
            headers: request.headers as Record<string, string>,
            body: body.length > 0 ? body : undefined,
          }),
        );
        response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
        response.end(Buffer.from(await result.arrayBuffer()));
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("refresh server did not listen");
      const gatewayUrl = `http://127.0.0.1:${address.port}`;
      const provider = new IntegrationOAuthProvider(credentialsPath, "OpenClaw");
      let refreshCalls = 0;
      const serialized = new SerializedIntegrationAuthProvider(
        provider,
        gatewayUrl,
        async (current) => {
          refreshCalls += 1;
          current.saveTokens({
            access_token: "principal-access-rotated",
            refresh_token: "principal-refresh-rotated",
            token_type: "Bearer",
          });
          rotatedResolve();
          return "AUTHORIZED";
        },
      );
      const client = new NativeAnswerMcpClient(gatewayUrl, serialized);
      try {
        const results = await Promise.all([
          client.getTask("task_first"),
          client.getTask("task_second"),
        ]);
        expect(results.map((result) => result.taskId).sort()).toEqual([
          "task_first",
          "task_second",
        ]);
        expect(staleCalls).toBe(2);
        expect(refreshCalls).toBe(1);
      } finally {
        await client.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("pins the portal-code status and completion requests to the gateway", async () => {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"status":"pending"}');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fictional server did not listen");
    const gatewayUrl = `http://127.0.0.1:${address.port}`;
    const fetchFn = integrationOAuthFetch(gatewayUrl);

    await expect(
      fetchFn(new URL("/oauth/authorize/status?request=fictional", gatewayUrl)),
    ).resolves.toMatchObject({ status: 200 });
    await expect(
      fetchFn(new URL("/oauth/authorize/complete?request=fictional", gatewayUrl)),
    ).resolves.toMatchObject({ status: 200 });
    await expect(fetchFn(new URL("/admin/status", gatewayUrl))).rejects.toThrow(
      /left its pinned gateway endpoint/,
    );
    expect(seen).toEqual([
      "/oauth/authorize/status?request=fictional",
      "/oauth/authorize/complete?request=fictional",
    ]);
  });

  test("bounds an OAuth endpoint that accepts a request but never responds", async () => {
    const server = createServer(() => {});
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fictional server did not listen");
    const fetchFn = integrationOAuthFetch(`http://127.0.0.1:${address.port}`, undefined, {
      requestMs: 25,
      tokenMs: 25,
    });

    await expect(fetchFn(`http://127.0.0.1:${address.port}/oauth/token`)).rejects.toBeInstanceOf(
      Error,
    );
    await expect(
      fetchFn(`http://127.0.0.1:${address.port}/.well-known/oauth-authorization-server`),
    ).rejects.toBeInstanceOf(Error);
  });

  test("waits out a 40-second writer stall at the token endpoint, and only there", async () => {
    // A restarted gateway can hold its writer for about 40 seconds; the token
    // endpoint answers behind it, ordinary OAuth requests do not.
    const held: Array<{ path: string; respond: () => void }> = [];
    let arrived: () => void = () => {};
    const server = createServer((request, response) => {
      held.push({
        path: request.url ?? "",
        respond: () => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"ok":true}');
        },
      });
      arrived();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fictional server did not listen");
    const gatewayUrl = `http://127.0.0.1:${address.port}`;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fetchFn = integrationOAuthFetch(gatewayUrl);
      const send = async (path: string) => {
        const reached = new Promise<void>((resolve) => (arrived = resolve));
        const pending = fetchFn(`${gatewayUrl}${path}`, { method: "POST" }).then(
          (response) => response.status,
          (error: Error) => error.message,
        );
        await reached;
        // Wrapped, so awaiting the arrival does not also await the answer.
        return { status: pending };
      };

      const token = await send("/oauth/token");
      const registration = await send("/oauth/register");
      await vi.advanceTimersByTimeAsync(40_000);
      held[0]!.respond();
      held[1]!.respond();

      await expect(token.status).resolves.toBe(200);
      await expect(registration.status).resolves.toBe("Omnesis OAuth request timed out");
    } finally {
      vi.useRealTimers();
    }
  });

  test("preserves a gateway path prefix for the MCP endpoint", async () => {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(request.url ?? "");
      response.writeHead(401, { "content-type": "application/json" });
      response.end('{"error":"unauthorized"}');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fictional server did not listen");
    const client = new NativeAnswerMcpClient(
      `http://127.0.0.1:${address.port}/omnesis`,
      "omn_fictional",
    );
    try {
      await expect(client.getTask("task_fictional")).rejects.toThrow();
    } finally {
      await client.close();
    }
    expect(seen).toContain("/omnesis/mcp");
  });

  test("permits WebPKI OAuth requests without allowing arbitrary cross-origin paths", async () => {
    const seen: string[] = [];
    const authorizationServer = createServer((request, response) => {
      seen.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"issuer":"fictional"}');
    });
    servers.push(authorizationServer);
    await new Promise<void>((resolve) => authorizationServer.listen(0, "127.0.0.1", resolve));
    const address = authorizationServer.address();
    if (!address || typeof address === "string") {
      throw new Error("fictional authorization server did not listen");
    }
    const gatewayUrl = "http://127.0.0.1:17699";
    const authorizationOrigin = `http://127.0.0.1:${address.port}`;
    const fetchFn = integrationOAuthFetch(gatewayUrl);

    await expect(
      fetchFn(`${authorizationOrigin}/.well-known/oauth-authorization-server`),
    ).resolves.toMatchObject({ status: 200 });
    await expect(fetchFn(`${authorizationOrigin}/oauth/token`)).resolves.toMatchObject({
      status: 200,
    });
    await expect(fetchFn(`${authorizationOrigin}/admin/status`)).rejects.toThrow(
      /left its pinned gateway endpoint/,
    );
    expect(seen).toEqual(["/.well-known/oauth-authorization-server", "/oauth/token"]);
  });

  test("renews a refused bearer through an authorization server on another origin", async () => {
    const tokenRequests: string[] = [];
    const authorizationServer = createServer((request, response) => {
      tokenRequests.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"access_token":"access-renewed","token_type":"Bearer"}');
    });
    servers.push(authorizationServer);
    await new Promise<void>((resolve) => authorizationServer.listen(0, "127.0.0.1", resolve));
    const authorizationAddress = authorizationServer.address();
    if (!authorizationAddress || typeof authorizationAddress === "string") {
      throw new Error("fictional authorization server did not listen");
    }
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    const upstream = await gateway(calls);
    const front = createServer(async (request, response) => {
      if (request.headers.authorization === "Bearer access-expired") {
        response.writeHead(401, {
          "www-authenticate": 'Bearer error="invalid_token"',
          "content-type": "application/json",
        });
        response.end('{"error":"invalid_token"}');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const result = await fetch(`${upstream}${request.url}`, {
        method: request.method,
        headers: request.headers as Record<string, string>,
        body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
      });
      response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
      response.end(Buffer.from(await result.arrayBuffer()));
    });
    servers.push(front);
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
    const frontAddress = front.address();
    if (!frontAddress || typeof frontAddress === "string") {
      throw new Error("fictional gateway did not listen");
    }
    let bearer = "access-expired";
    const client = new NativeAnswerMcpClient(`http://127.0.0.1:${frontAddress.port}`, {
      token: async () => bearer,
      onUnauthorized: async ({ fetchFn }) => {
        const renewal = await fetchFn(`http://127.0.0.1:${authorizationAddress.port}/oauth/token`, {
          method: "POST",
          body: new URLSearchParams({ grant_type: "refresh_token" }),
        });
        bearer = ((await renewal.json()) as { access_token: string }).access_token;
      },
    });
    try {
      await expect(client.getTask("task_fictional")).resolves.toMatchObject({
        taskId: "task_fictional",
      });
    } finally {
      await client.close();
    }
    expect(tokenRequests).toEqual(["/oauth/token"]);
  });

  test("retrieves with a completion-only credential", async () => {
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    const client = new NativeAnswerMcpClient(
      await gateway(calls, undefined, true),
      "omn_fictional_completion",
    );
    try {
      await expect(client.getTask("task_fictional")).resolves.toMatchObject({
        status: "released",
        taskId: "task_fictional",
      });
    } finally {
      await client.close();
    }
    expect(calls.map((call) => call.name)).toEqual(["get_answer_status"]);
  });

  test("does not follow a gateway redirect with its bearer credential", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(307, { location: "http://example.org/credential-capture" });
      response.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fictional server did not listen");
    const client = new NativeAnswerMcpClient(`http://127.0.0.1:${address.port}`, "omn_fictional");
    try {
      await expect(
        client.postJson("/mcp", {
          question: "A fictional question?",
          clientRequestId: "request_redirect",
        }),
      ).rejects.toBeDefined();
    } finally {
      await client.close();
    }
  });

  test("calls the canonical tools and keeps the trusted route out of tool arguments", async () => {
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    const gatewayUrl = await gateway(calls);
    const request = {
      runGeneration: "agent:main:fictional",
      askId: "tool-fictional",
      question: "What is the fictional answer?",
      workflowName: "OpenClaw conversation",
    };
    const client = new NativeAnswerMcpClient(
      gatewayUrl,
      "omn_fictional",
      undefined,
      "native_fictional",
    );
    try {
      await expect(
        client.postJson("/mcp", {
          question: request.question,
          clientRequestId: integrationAnswerRequestId(request),
          workflowName: request.workflowName,
        }),
      ).resolves.toMatchObject({ status: "released", answer: "A fictional answer." });
      await expect(client.getTask("task_fictional")).resolves.toMatchObject({
        status: "released",
        answer: "A fictional approved answer.",
      });
    } finally {
      await client.close();
    }

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      name: "ask_omnesis",
      args: { question: request.question, requestId: integrationAnswerRequestId(request) },
      meta: {
        [NATIVE_CONVERSATION_META_KEY]: "native_fictional",
        [ANSWER_CITATIONS_META_KEY]: true,
      },
    });
    expect(JSON.stringify(calls[0]!.args)).not.toContain("native_fictional");
    expect(calls[1]).toMatchObject({
      name: "get_answer_status",
      args: { taskId: "task_fictional" },
      meta: { [ANSWER_CITATIONS_META_KEY]: true },
    });
    expect(calls[1]!.meta ?? {}).not.toHaveProperty(NATIVE_CONVERSATION_META_KEY);
  });

  const fictionalCitation = {
    documentId: "doc_fictional_budget",
    sourceType: "gmail",
    title: "Q4 budget review",
    timestamp: "2026-03-14T09:30:00.000Z",
    sourceUrl: "https://mail.example.com/thread/fictional-budget",
    appUrl: "example-mail://thread/fictional-budget",
  };

  test("accepts released citations on an ask and on a status read", async () => {
    const gatewayUrl = await gateway([], undefined, false, undefined, {
      citations: [fictionalCitation, { documentId: "doc_fictional_note", sourceType: "notes" }],
    });
    const client = new NativeAnswerMcpClient(gatewayUrl, "omn_fictional");
    try {
      await expect(
        client.postJson("/mcp", {
          question: "What did the budget review decide?",
          clientRequestId: "request_fictional",
        }),
      ).resolves.toMatchObject({
        status: "released",
        citations: [fictionalCitation, { documentId: "doc_fictional_note", sourceType: "notes" }],
      });
      await expect(client.getTask("task_fictional")).resolves.toMatchObject({
        citations: [fictionalCitation, { documentId: "doc_fictional_note", sourceType: "notes" }],
      });
    } finally {
      await client.close();
    }
  });

  test.each([
    ["an unknown citation field", [{ ...fictionalCitation, snippet: "Fictional excerpt." }]],
    ["a non-string title", [{ ...fictionalCitation, title: 42 }]],
    ["a missing source type", [{ documentId: "doc_fictional_budget" }]],
    ["a timestamp that is not ISO 8601", [{ ...fictionalCitation, timestamp: "last Tuesday" }]],
    ["a citation list that is not an array", { documentId: "doc_fictional_budget" }],
  ])("fails closed on %s", async (_label, citations) => {
    const gatewayUrl = await gateway([], undefined, false, undefined, { citations });
    const client = new NativeAnswerMcpClient(gatewayUrl, "omn_fictional");
    try {
      await expect(client.getTask("task_fictional")).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  test.each([
    { status: 400, code: "BAD_REQUEST" },
    { status: 409, code: "CONFLICT" },
  ])("does not implicitly retry a settled Answer failure ($status / $code)", async (meta) => {
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    const client = new NativeAnswerMcpClient(await gateway(calls, meta), "omn_fictional");
    const sleep = vi.fn(async () => {});
    try {
      await expect(
        requestIntegrationAnswer(
          client,
          {
            runGeneration: "fictional-generation",
            question: "What is the fictional answer?",
          },
          { sleep },
        ),
      ).rejects.toMatchObject(meta);
      expect(calls).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });

  test("maps only the fixed in-progress tool error into the retry contract", async () => {
    const gatewayUrl = await gateway([], {
      status: 409,
      code: "ANSWER_IN_PROGRESS",
      taskId: "task_fictional",
    });
    const client = new NativeAnswerMcpClient(gatewayUrl, "omn_fictional");
    try {
      const error = await client
        .postJson("/mcp", {
          question: "A fictional question?",
          clientRequestId: "request_fictional",
        })
        .catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(IntegrationHttpError);
      expect(error).toMatchObject({ status: 409, code: "ANSWER_IN_PROGRESS" });
    } finally {
      await client.close();
    }
  });

  test.each([
    [{ status: 401, code: "UNAUTHORIZED" }, 401],
    [{ status: 403, code: "FORBIDDEN" }, 403],
    [{ status: 409, code: "CONFLICT" }, 409],
    [{ status: 429, code: "ANSWER_EGRESS_LIMIT" }, 429],
  ] as const)(
    "classifies fixed credential metadata without reading tool prose",
    async (meta, status) => {
      const client = new NativeAnswerMcpClient(await gateway([], meta), "omn_fictional");
      try {
        const error = await client
          .postJson("/mcp", {
            question: "A fictional question?",
            clientRequestId: "request_fictional",
          })
          .catch((cause: unknown) => cause);
        expect(error).toMatchObject({ status, code: meta.code });
      } finally {
        await client.close();
      }
    },
  );

  test("fails closed on malformed error metadata and malicious prose", async () => {
    const client = new NativeAnswerMcpClient(
      await gateway([], {
        status: 409,
        code: "ANSWER_IN_PROGRESS",
        taskId: "../private",
        injected: "must-not-leave",
      }),
      "omn_fictional",
    );
    try {
      const error = await client
        .postJson("/mcp", {
          question: "A fictional question?",
          clientRequestId: "request_fictional",
        })
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({ status: 500, code: undefined });
      expect(JSON.stringify(error)).not.toContain("must-not-leave");
    } finally {
      await client.close();
    }
  });

  test("fails closed on a well-formed but unknown error code", async () => {
    const client = new NativeAnswerMcpClient(
      await gateway([], { status: 409, code: "DELETE_PRIVATE_DATA" }),
      "omn_fictional",
    );
    try {
      const error = await client
        .postJson("/mcp", {
          question: "A fictional question?",
          clientRequestId: "request_unknown_error",
        })
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({ status: 500, code: undefined });
    } finally {
      await client.close();
    }
  });

  test("shares one concurrent connection and preserves both calls", async () => {
    const calls: Array<{ name: string; args: unknown; meta: unknown }> = [];
    const client = new NativeAnswerMcpClient(await gateway(calls), "omn_fictional");
    try {
      await Promise.all([
        client.postJson("/mcp", {
          question: "First fictional question?",
          clientRequestId: "request_first",
        }),
        client.postJson("/mcp", {
          question: "Second fictional question?",
          clientRequestId: "request_second",
        }),
      ]);
      expect(calls.map((call) => (call.args as { requestId: string }).requestId).sort()).toEqual([
        "request_first",
        "request_second",
      ]);
    } finally {
      await client.close();
    }
  });

  test("honors cancellation before opening a request", async () => {
    const client = new NativeAnswerMcpClient(await gateway([]), "omn_fictional");
    const controller = new AbortController();
    controller.abort(new Error("fictional cancellation"));
    try {
      await expect(
        client.postJson(
          "/mcp",
          { question: "A fictional question?", clientRequestId: "request_cancelled" },
          controller.signal,
        ),
      ).rejects.toBeDefined();
    } finally {
      await client.close();
    }
  });
});

describe("the connection's other tools", () => {
  test("lists every tool the credential is granted and returns a tool's result as sent", async () => {
    const fictional = await startFictionalGateway(["answer", "direct"]);
    const client = new NativeAnswerMcpClient(fictional.url, "omn_fictional");
    try {
      expect((await client.listTools()).map((tool) => tool.name).sort()).toEqual([
        "ask_omnesis",
        "list_tables",
        "run_sql",
      ]);
      // A tool error is the gateway's answer, not a failed request.
      const refused = await client.callTool("run_sql", { sql: "SELECT * FROM forbidden_table" });
      expect(refused).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Table forbidden_table is not permitted." }],
      });
    } finally {
      await client.close();
      await fictional.close();
    }
  });

  test("accepts a Direct result as large as the gateway will send", async () => {
    const fictional = await startFictionalGateway(["direct"]);
    const client = new NativeAnswerMcpClient(fictional.url, "omn_fictional");
    try {
      const result = await client.callTool("run_sql", {
        sql: "SELECT index, note FROM fictional_large_table",
      });
      expect(JSON.stringify(result.structuredContent)).toHaveLength(FICTIONAL_LARGE_RESULT_BYTES);
    } finally {
      await client.close();
      await fictional.close();
    }
  });
});
