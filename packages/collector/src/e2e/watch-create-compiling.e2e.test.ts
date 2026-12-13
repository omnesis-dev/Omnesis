// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Creating a watch whose compile takes minutes, from an MCP client that is
 * not the watch-following plugin, on a real gateway.
 *
 * Compiling runs a model that usually takes one to several minutes, far
 * longer than an agent waits on a tool call. The client is answered within
 * seconds that the watch is compiling, with its id, and told to follow it
 * with `get_watch`; reading it shows `compiling`, then the approval it waits
 * for. While it compiles, a reworded `create_watch` starts no second watch:
 * it is answered with the compiling one. Deleting a watch while it compiles
 * removes whatever the compile makes. A session the plugin holds keeps the
 * plugin's own wording, since its plugin follows the watch itself.
 *
 * Substituted, at the production inference seam: the `watch-compiler` model,
 * by a scripted server that holds the compile of a slow condition until the
 * test lets it go and answers a fixed Watch V2 document; the privacy reviewer,
 * by the universe's replay cassettes. Watches wait for the owner's approval.
 */

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import {
  promptTextOf,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import { authorizeMcpClient, type AuthorizedMcpClient } from "./mcp-oauth-helper.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { untilCompiled, type WatchToolAnswer } from "./watch-create-helpers.js";

const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const CLAUDE_CODE_AGENT = "claude-code/2.1.334 (external, cli)";
const MODERN_VERSION = "2026-07-28";

/** Held by the scripted compiler until the test releases it. */
const SLOW =
  "Tell me when the median nightly fictional recovery score is at least a fifth below its four-week baseline on two nights in a row";
/** A second watch, asked for while the first compiles. */
const REWORDED =
  "Alert me if my fictional recovery score median drops 20 percent under the 28-night baseline for two consecutive nights";
/** A third, which fills the connection's compile slots. */
const THIRD = "Tell me when a fictional invoice from a bakery arrives";
/** A fourth, which waits for a free slot. */
const FOURTH = "Tell me when a fictional ticket for a concert arrives";
/** Another slow condition, deleted while it compiles. */
const UNWANTED = "Tell me when a fictional parcel from a garden shop is out for delivery";
/** A quick condition, for the watch created once the slow one is gone. */
const WANTED = "Tell me whenever a new email arrives in my Gmail inbox";
/** Held too, for the plugin's session. */
const PLUGIN_SLOW = "Tell me when a fictional planning memo for the plugin session arrives";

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

interface WatchView {
  watchId: string;
  status: string;
  requestId?: string;
  queuedAhead?: number;
  condition?: string;
}

interface RpcMessage {
  jsonrpc: "2.0";
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function textOf(answer: WatchToolAnswer): string {
  const content = Array.isArray(answer.content) ? (answer.content as Array<{ text?: string }>) : [];
  return content.map((part) => part.text ?? "").join("\n");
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

/** A gate the scripted compiler waits on for one condition. */
function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

describe("a watch that compiles for minutes, from a client without the plugin", () => {
  let harness: SyntheticE2EHarness;
  let compiler: OpenAiServerHandle;
  let agent: AuthorizedMcpClient;
  const gates = new Map<string, ReturnType<typeof gate>>();
  /** Compile requests the scripted model received, by condition. */
  const compiled = new Map<string, number>();

  async function callTool(name: string, args: Record<string, unknown>): Promise<WatchToolAnswer> {
    return (await agent.client.callTool({ name, arguments: args })) as WatchToolAnswer;
  }

  /** One JSON-RPC request with the connection's bearer, as the plugin's client sends it. */
  async function pluginRpc(method: string, params: Record<string, unknown>): Promise<RpcMessage> {
    const token = agent.provider.savedTokens?.access_token;
    if (!token) throw new Error("The connection holds no access token.");
    const name = typeof params["name"] === "string" ? params["name"] : "";
    const response = await fetch(`${harness.gatewayUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": CLAUDE_CODE_AGENT,
        "MCP-Protocol-Version": MODERN_VERSION,
        "Mcp-Method": method,
        ...(name ? { "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
            "io.modelcontextprotocol/clientInfo": { name: "omnesis-plugin", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { [EVENTS_EXTENSION]: {} },
            },
          },
        },
      }),
    });
    const text = await response.text();
    if (text.trimStart().startsWith("{")) return JSON.parse(text) as RpcMessage;
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const message = JSON.parse(line.slice(5)) as RpcMessage;
      if (message.id === 1) return message;
    }
    throw new Error(`${method} returned HTTP ${response.status}: ${text.slice(0, 300)}`);
  }

  /** An `initialize` as the plugin's client sends it, known by its User-Agent. */
  async function pluginInitialize(): Promise<RpcMessage> {
    const token = agent.provider.savedTokens?.access_token;
    if (!token) throw new Error("The connection holds no access token.");
    const response = await fetch(`${harness.gatewayUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": CLAUDE_CODE_AGENT,
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "omnesis-plugin", version: "1" },
        },
      }),
    });
    const text = await response.text();
    const line = text.trimStart().startsWith("{")
      ? text
      : (text
          .split("\n")
          .find((candidate) => candidate.startsWith("data:"))
          ?.slice(5) ?? text);
    return JSON.parse(line) as RpcMessage;
  }

  /** The operator's list of watches: what was really made. */
  async function operatorWatchIds(): Promise<string[]> {
    const { watches } = await harness.gatewayJson<{ watches: Array<{ id: string }> }>(
      "/admin/watch/watches",
    );
    return watches.map((watch) => watch.id);
  }

  beforeAll(async () => {
    for (const condition of [SLOW, REWORDED, THIRD, FOURTH, UNWANTED, PLUGIN_SLOW])
      gates.set(condition, gate());
    compiler = await startOpenAiServer({
      modelId: "scripted-watch-compiler",
      respond: async (messages) => {
        const prompt = promptTextOf(messages);
        const condition = [SLOW, REWORDED, UNWANTED, WANTED, PLUGIN_SLOW, THIRD, FOURTH].find(
          (each) => prompt.includes(each),
        );
        if (condition === undefined) return { kind: "text", text: "Nothing to do." };
        compiled.set(condition, (compiled.get(condition) ?? 0) + 1);
        await gates.get(condition)?.promise;
        const name = `fixture-${[SLOW, REWORDED, UNWANTED, WANTED, PLUGIN_SLOW, THIRD, FOURTH].indexOf(condition)}`;
        return {
          kind: "text",
          text: `\`\`\`json\n${JSON.stringify(compiledWatch(name), null, 2)}\n\`\`\``,
        };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { watches: true },
      universe: "default",
      agentBackend: "replay",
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
    });
    await harness.start();
    agent = await authorizeMcpClient(
      {
        gatewayUrl: harness.gatewayUrl,
        apiKey: harness.apiKey,
        gatewayLogPath: harness.getGatewayLogPath(),
      },
      {
        principalName: "Fictional recovery assistant",
        grantName: "Recovery watches",
        credentialLabel: "Fictional agent runner",
        capabilities: ["answer"],
        watches: "ask",
        clientCapabilities: { extensions: { [EVENTS_EXTENSION]: {} } },
      },
    );
  }, 300_000);

  afterAll(async () => {
    for (const each of gates.values()) each.release();
    if (agent) await Promise.allSettled([agent.client.close(), agent.transport.close()]);
    await harness?.destroy();
    await compiler?.close();
  }, 30_000);

  test("is answered within seconds with its id, followed with get_watch, and never made twice", async () => {
    // Every client is told that compiling takes minutes and to follow it with get_watch.
    const instructions = agent.client.getInstructions() ?? "";
    expect(instructions).toContain("one to several minutes");
    expect(instructions).toContain("Check it with get_watch about once a minute");
    expect(instructions).not.toContain("the plugin follows");
    const described = (await agent.client.listTools()).tools.find(
      (tool) => tool.name === "create_watch",
    );
    expect(described?.description).toContain("get_watch about once a minute");

    // No requestId: one is made and returned.
    const startedAt = Date.now();
    const created = await callTool("create_watch", { condition: SLOW, label: "Recovery dip" });
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    expect(created.isError, JSON.stringify(created)).not.toBe(true);
    const compiling = created.structuredContent as WatchView;
    expect(compiling).toMatchObject({ status: "compiling", watchId: expect.any(String) });
    expect(compiling.requestId).toMatch(/^req-/u);
    expect(textOf(created)).toMatch(new RegExp(`^Watch ${compiling.watchId} is compiling\\.`));
    expect(textOf(created)).toContain("one to several minutes");
    expect(textOf(created)).toContain("get_watch");
    expect(textOf(created)).not.toContain("plugin");

    const read = await callTool("get_watch", { watchId: compiling.watchId });
    expect(read.isError, JSON.stringify(read)).not.toBe(true);
    expect(read.structuredContent).toMatchObject({
      watchId: compiling.watchId,
      status: "compiling",
      condition: SLOW,
      label: "Recovery dip",
    });
    const listed = await callTool("list_watches", {});
    expect(listed.structuredContent).toMatchObject({
      watches: [expect.objectContaining({ watchId: compiling.watchId, status: "compiling" })],
    });

    // Other watches asked for while the first compiles compile beside it.
    const ask = async (condition: string, name: string) => {
      const answer = await callTool("create_watch", {
        condition,
        requestId: `fictional-${name}-${randomUUID()}`,
      });
      expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
      return answer;
    };
    const second = await ask(REWORDED, "second");
    const secondView = second.structuredContent as WatchView;
    expect(secondView).toMatchObject({ status: "compiling" });
    expect(secondView.watchId).not.toBe(compiling.watchId);
    expect(secondView).not.toHaveProperty("queuedAhead");
    await waitForCompile(REWORDED);
    const third = await ask(THIRD, "third");
    expect(third.structuredContent).not.toHaveProperty("queuedAhead");
    await waitForCompile(THIRD);

    // Beyond what one connection compiles at once, a request waits its turn and says so.
    const fourth = await ask(FOURTH, "fourth");
    const fourthView = fourth.structuredContent as WatchView;
    expect(fourthView).toMatchObject({ status: "compiling", queuedAhead: 0 });
    expect(textOf(fourth)).toContain("It is queued");
    expect(textOf(fourth)).not.toMatch(/\bomnesis watch/u);
    expect(compiled.get(FOURTH) ?? 0).toBe(0);
    expect(
      (await callTool("get_watch", { watchId: fourthView.watchId })).structuredContent,
    ).toMatchObject({ status: "compiling", queuedAhead: 0 });

    // The owner sees every compile of the connection, the waiting one marked.
    const ids = [
      compiling.watchId,
      secondView.watchId,
      (third.structuredContent as WatchView).watchId,
      fourthView.watchId,
    ];
    const { requests } = await harness.gatewayJson<{
      requests: Array<{ watchId?: string; status: string; queuedAhead?: number }>;
    }>("/admin/watch/agents/requests");
    expect(
      requests
        .filter((request) => request.status === "compiling")
        .map((request) => [request.watchId, request.queuedAhead]),
    ).toEqual(ids.map((id, index) => [id, index === 3 ? 0 : undefined]));
    const live = await harness.gatewayJson<Record<string, unknown>>(
      `/admin/watch/watches/${fourthView.watchId}/compile`,
    );
    expect(live).toMatchObject({ state: "compiling", queuedAhead: 0, entries: [] });

    // The first compile ends; the same id now reads as waiting for the owner,
    // and the waiting request starts.
    gates.get(SLOW)!.release();
    const settled = await untilCompiled(created, (id) => callTool("get_watch", { watchId: id }));
    expect(settled.isError, JSON.stringify(settled)).not.toBe(true);
    expect(settled.structuredContent).toMatchObject({
      watchId: compiling.watchId,
      status: "pending_approval",
    });
    expect(compiled.get(SLOW)).toBe(1);
    expect(await operatorWatchIds()).toContain(compiling.watchId);
    await waitForCompile(FOURTH);
    const started = await harness.gatewayJson<Record<string, unknown>>(
      `/admin/watch/watches/${fourthView.watchId}/compile`,
    );
    expect(started).not.toHaveProperty("queuedAhead");
    expect(started).toMatchObject({ model: expect.stringContaining("scripted-watch-compiler") });

    for (const condition of [REWORDED, THIRD, FOURTH]) gates.get(condition)!.release();
    for (const answer of [second, third, fourth]) {
      const done = await untilCompiled(answer, (id) => callTool("get_watch", { watchId: id }));
      expect(done.structuredContent).toMatchObject({ status: "pending_approval" });
    }
    expect(compiled.get(REWORDED)).toBe(1);
    expect(new Set(ids).size).toBe(4);

    for (const id of ids) {
      expect((await callTool("delete_watch", { watchId: id })).isError).not.toBe(true);
    }
  }, 240_000);

  test("a watch deleted while it compiles is never made, and another can start at once", async () => {
    const created = await callTool("create_watch", {
      condition: UNWANTED,
      requestId: `fictional-unwanted-${randomUUID()}`,
    });
    const unwanted = created.structuredContent as WatchView;
    expect(unwanted.status).toBe("compiling");
    await waitForCompile(UNWANTED);

    const deleted = await callTool("delete_watch", { watchId: unwanted.watchId });
    expect(deleted.isError, JSON.stringify(deleted)).not.toBe(true);
    const gone = await callTool("get_watch", { watchId: unwanted.watchId });
    expect(gone.isError).toBe(true);

    const wanted = await callTool("create_watch", {
      condition: WANTED,
      requestId: `fictional-wanted-${randomUUID()}`,
    });
    expect(wanted.structuredContent).not.toHaveProperty("queuedAhead");
    const settled = await untilCompiled(wanted, (id) => callTool("get_watch", { watchId: id }));
    const kept = settled.structuredContent as WatchView;
    expect(kept.status).toBe("pending_approval");

    // The unwanted compile finishes after all: what it made is removed.
    gates.get(UNWANTED)!.release();
    await waitFor("the deleted watch's compile to finish", async () => {
      const report = await harness.gatewayJson<{ compiles: { running: number } }>(
        "/admin/watch/report",
      );
      return report.compiles.running === 0 ? true : undefined;
    });
    await waitFor("what the deleted watch's compile made to be removed", async () =>
      (await operatorWatchIds()).includes(unwanted.watchId) ? undefined : true,
    );
    const listed = (await callTool("list_watches", {})).structuredContent as {
      watches: WatchView[];
    };
    expect(listed.watches.map((watch) => watch.watchId)).toEqual([kept.watchId]);
    expect((await callTool("delete_watch", { watchId: kept.watchId })).isError).not.toBe(true);
  }, 240_000);

  test("the plugin's session keeps the plugin's wording", async () => {
    const initialized = await pluginInitialize();
    const instructions = String(initialized.result?.["instructions"] ?? "");
    expect(instructions).toContain("the plugin follows its lifecycle");
    expect(instructions).not.toContain("Check it with get_watch about once a minute");

    const created = await pluginRpc("tools/call", {
      name: "create_watch",
      arguments: { condition: PLUGIN_SLOW, requestId: `fictional-plugin-${randomUUID()}` },
    });
    expect(created.error, JSON.stringify(created)).toBeUndefined();
    const answer = created.result as WatchToolAnswer;
    expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
    const compiling = answer.structuredContent as WatchView;
    expect(compiling.status).toBe("compiling");
    expect(textOf(answer)).toBe(
      `Watch ${compiling.watchId} (plugin) is compiling. The plugin follows compilation and approval automatically; do not poll or ask the user to report approval. You may create other watches meanwhile.`,
    );
    gates.get(PLUGIN_SLOW)!.release();
    await untilCompiled(answer, (id) => callTool("get_watch", { watchId: id }));
    expect((await callTool("delete_watch", { watchId: compiling.watchId })).isError).not.toBe(true);
  }, 240_000);

  /** Wait until the scripted compiler has been asked to compile a condition. */
  async function waitForCompile(condition: string): Promise<void> {
    await waitFor(`the compile of "${condition}" to start`, () =>
      (compiled.get(condition) ?? 0) > 0 ? true : undefined,
    );
  }
});
