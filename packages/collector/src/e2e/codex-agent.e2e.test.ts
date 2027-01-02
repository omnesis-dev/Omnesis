// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type CodexLoginFlow, ownedProcessCleanupReceipt } from "@omnesis/core";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { loginPortal, portalJson } from "./mcp-oauth-helper.js";

import { gatewayJson, runAgentTurn, waitForAgentSearchReady } from "./agent-turn-helpers.js";
import { waitForCondition } from "./multi-collector-harness.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import type { BrainTurnInspection } from "@omnesis/gateway/src/agent/brain-turn-inspection.js";

const fakeCodexPath = join(
  import.meta.dirname,
  "../../../agent/src/test-fixtures/fake-codex-app-server.mjs",
);

const ENV_KEYS = [
  "OMNESIS_CODEX_COMMAND",
  "OMNESIS_CODEX_ARGS_JSON",
  "OMNESIS_CODEX_VERSION_ARGS_JSON",
  "OMNESIS_FAKE_CODEX_LOG",
  "OMNESIS_FAKE_CODEX_SCENARIO",
  "OMNESIS_FAKE_CODEX_TOOL",
  "OMNESIS_FAKE_CODEX_QUERY",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "ANTHROPIC_API_KEY",
  "OMNESIS_PRIVATE_TOKEN",
] as const;

describe("Codex agent backend — spawned gateway E2E", () => {
  const tempDirs = new Map<string, boolean>();
  type Fixture = {
    dir: string;
    logPath: string;
    restoreEnv: () => void;
    harness: SyntheticE2EHarness;
  };
  const retainOnUncertainty = (dir: string, error: unknown) => {
    if (ownedProcessCleanupReceipt(error)) tempDirs.set(dir, true);
  };
  function createFixture(
    prefix: string,
    scenario: string,
    options: ConstructorParameters<typeof SyntheticE2EHarness>[0],
  ): Fixture {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.set(dir, false);
    const logPath = join(dir, "fake-codex.jsonl");
    const restoreEnv = applyCodexEnv(logPath, scenario);
    try {
      return { dir, logPath, restoreEnv, harness: new SyntheticE2EHarness(options) };
    } catch (error) {
      retainOnUncertainty(dir, error);
      restoreEnv();
      throw error;
    }
  }
  async function stopFixture(fixture: Fixture): Promise<void> {
    try {
      await fixture.harness.destroy();
    } catch (error) {
      retainOnUncertainty(fixture.dir, error);
      throw error;
    } finally {
      fixture.restoreEnv();
    }
  }
  afterAll(() => {
    for (const [dir, retained] of tempDirs)
      if (!retained) rmSync(dir, { recursive: true, force: true });
  });

  test(
    "desktop device sign-in assigns answers once and survives a gateway restart",
    async () => {
      const fixture = createFixture("omnesis-device-sign-in-", "tool", {
        gatewayMode: "stable",
        universe: "e2e-minimal",
        extraGatewayEnv: { OMNESIS_FAKE_CODEX_LOGIN_AUTO_COMPLETE: "1" },
      });
      const { harness } = fixture;
      const root = "/admin/inference/codex";
      const model = "gpt-example-frontier";
      const post = { method: "POST", body: "{}" };
      const assignment = { ...post, body: JSON.stringify({ model }) };
      try {
        await harness.start();
        const login = await gatewayJson<CodexLoginFlow>(harness, root + "/login", post);
        expect(login.userCode).toBe("ABCD-12345");
        await waitForCondition(
          async () => {
            const { flow } = await gatewayJson<{ flow: CodexLoginFlow | null }>(
              harness,
              root + "/login",
            );
            expect(flow?.id).toBe(login.id);
            return flow?.status === "complete";
          },
          30_000,
          "device login completion",
        );
        expect(await gatewayJson(harness, root + "/refresh", post)).toMatchObject({
          loggedIn: true,
          models: expect.arrayContaining([model]),
        });
        expect(await gatewayJson(harness, root + "/agent", assignment)).toMatchObject({
          assignment: "codex/" + model,
          allowRemoteInference: true,
        });
        // A second window could still have an empty assignment on screen.
        await expect(gatewayJson(harness, root + "/agent", assignment)).rejects.toThrow(
          "/agent failed: 409",
        );
        await harness.restartGateway();
        expect(await gatewayJson(harness, "/admin/models")).toMatchObject({
          inference: {
            allowRemoteInference: true,
            assignments: { agent: { kind: "codex", model } },
          },
        });
      } catch (error) {
        retainOnUncertainty(fixture.dir, error);
        throw error;
      } finally {
        await stopFixture(fixture);
      }
    },
    2 * gatewayBootBudgetMs() + 90_000,
  );

  test("runs the main Omnesis agent through Codex app-server with dynamic Omnesis tools", async () => {
    const fixture = createFixture("omnesis-codex-e2e-tool-", "tool", {
      gatewayMode: "experimental",
      labFeatures: { brain: true, tasks: true, watches: true },
      universe: "e2e-minimal",
      embedderBackend: "fake",
      extraInference: { assignments: { agent: "codex/gpt-5.4" }, allowRemoteInference: true },
    });
    const { harness, logPath } = fixture;

    try {
      await harness.start();
      await harness.syncAllSources();
      await harness.refreshSearchSnapshot();
      await waitForAgentSearchReady(harness, "marathon training", 90_000);

      const config = await gatewayJson<{ backend: string; enabled: boolean }>(
        harness,
        "/admin/agent/config",
      );
      expect(config).toMatchObject({ backend: "codex", enabled: true });

      const { session, events } = await runAgentTurn(harness, "Find the marathon training plan.");
      expect(session.backend).toBe("codex");
      expect(session.model).toBe("gpt-5.4");

      expect(events.some((event) => event.type === "agent.message.start")).toBe(true);
      const toolStart = events.find((event) => event.type === "agent.tool.start");
      expect(toolStart?.payload.tool).toBe("search_many");
      expect(toolStart?.payload.args).toMatchObject({
        queries: [
          {
            query: "marathon training",
            limit: 3,
          },
        ],
      });
      const toolResult = events.find((event) => event.type === "agent.tool.result");
      expect(
        toolResult?.payload.result,
        `unexpected Codex tool result: ${JSON.stringify(toolResult?.payload.result)}`,
      ).toMatchObject({
        kind: "search.batch",
        items: [
          {
            kind: "search.results",
            query: "marathon training",
          },
        ],
      });
      expect(
        (
          (toolResult?.payload.result as { items?: Array<{ results?: unknown[] }> } | undefined)
            ?.items?.[0]?.results ?? []
        ).length,
      ).toBeGreaterThan(0);
      expect(events.some((event) => event.type === "agent.error")).toBe(false);
      const end = events.find((event) => event.type === "agent.message.end");
      expect(end?.payload.stopReason).toBe("end_turn");

      const logs = readLog(logPath);
      const startup = firstPayload<{
        codexHome: string;
        cwd: string;
        hasOpenAiApiKey: boolean;
        hasCodexApiKey: boolean;
        hasAnthropicApiKey: boolean;
        hasOmnesisPrivateToken: boolean;
      }>(logs, "startup");
      expect(startup.cwd).not.toBe(startup.codexHome);
      expect(startup.cwd).toContain("codex-workspace");
      expect(startup.codexHome).toContain("codex-home");
      expect(startup.hasOpenAiApiKey).toBe(false);
      expect(startup.hasCodexApiKey).toBe(false);
      expect(startup.hasAnthropicApiKey).toBe(false);
      expect(startup.hasOmnesisPrivateToken).toBe(false);

      const threadStart = firstPayload<{ dynamicToolNames: string[] }>(logs, "thread_start");
      expect(threadStart.dynamicToolNames).toContain("search_many");
      expect(threadStart.dynamicToolNames).toContain("watch_create");
      expect(threadStart.dynamicToolNames).toContain("spawn_subagent");
      expect(threadStart.dynamicToolNames).toContain("join_subagents");
    } catch (error) {
      retainOnUncertainty(fixture.dir, error);
      throw error;
    } finally {
      await stopFixture(fixture);
    }
  }, 240_000);

  test(
    "the portal and Codex agree on first-turn highlights for memory and message-only requests",
    async () => {
      const now = "2026-11-03T12:00:00Z";
      const fixture = createFixture("omnesis-codex-orientation-", "no-tool", {
        gatewayMode: "experimental",
        labFeatures: { brain: true, tasks: true },
        universe: "e2e-minimal",
        embedderBackend: "fake",
        extraInference: { assignments: { agent: "codex/gpt-5.4" }, allowRemoteInference: true },
        extraGatewayEnv: {
          OMNESIS_BRIEFS_VIRTUAL_CLOCK: "1",
          OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(Date.parse(now)),
        },
      });
      const { harness, logPath } = fixture;
      const inspections: Promise<BrainTurnInspection>[] = [];
      const stop = new AbortController();
      try {
        await harness.start();
        const owner = await loginPortal(harness);
        const title = "Tune the dulcimer for the studio class";
        await harness.gatewayJson("/tasks", {
          method: "POST",
          body: JSON.stringify({ title, deadline: { type: "by", date: now.slice(0, 10) } }),
        });
        const inspect = async () => {
          const response = await fetch(
            harness.gatewayUrl + "/admin/brain/inspection/chat-context/next",
            {
              method: "POST",
              headers: { Cookie: owner.cookie, "X-Omnesis-CSRF": owner.csrfToken },
              signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60_000)]),
            },
          );
          expect(response.status).toBe(200);
          return (await response.json()) as BrainTurnInspection;
        };
        // Start two fresh chats so prior messages cannot explain what Codex sees.
        let seen = 0;
        const check = async (question: string, omitted: boolean) => {
          const { sessionId } = await portalJson<{ sessionId: string }>(
            harness.gatewayUrl,
            owner,
            "/agent/sessions",
            { timeZone: "UTC" },
          );
          // Exactly one request can be held. The busy response proves the other
          // request is armed before the first message enters the gateway.
          const armed = [inspect(), inspect()];
          inspections.push(...armed);
          expect(await Promise.race(armed)).toEqual({ status: "busy" });
          await portalJson(harness.gatewayUrl, owner, `/agent/sessions/${sessionId}/submissions`, {
            text: question,
            mode: "queue",
            clientMessageId: omitted ? "limited" : "snapshot",
          });
          const result = (await Promise.all(armed)).find((item) => item.status !== "busy");
          if (result?.status !== "ready") throw Error(result?.status ?? "Missing dispatch");
          expect(result).toMatchObject({ omitted, originals: { mode: "none" } });
          const part = (kind: string) => result.sections.find((r) => r.kind === kind)?.text;
          if (omitted) expect(result.sections.map((s) => s.kind)).toEqual(["clock"]);
          else expect(part("highlights")).toContain(title);
          await waitForCondition(
            async () => {
              const controls = await portalJson<{ busy: boolean }>(
                harness.gatewayUrl,
                owner,
                `/agent/sessions/${sessionId}/controls`,
              );
              return controls.busy === false;
            },
            30_000,
            "Codex finished the owner turn",
          );
          const log = readLog(logPath).slice(seen);
          seen += log.length;
          const thread = firstPayload<{
            params: {
              developerInstructions: string;
              ephemeral: boolean;
              dynamicTools: { name: string; description: string }[];
            };
          }>(log, "thread_start");
          const turn = firstPayload<{ params: { input: { text?: string }[] } }>(log, "turn_start");
          expect(thread.params.ephemeral).toBe(true);
          if (omitted) expect(thread.params.developerInstructions).not.toContain(title);
          const recall = thread.params.dynamicTools.find(
            (tool) => tool.name === "knowledge_recall",
          );
          expect(recall?.description).toContain("Use only when lookup is allowed");
          const message = turn.params.input.map((item) => item.text).join("");
          const view = [part("overview"), part("directory"), part("highlights")].join("");
          const tail = [part("profile"), view, part("clock")].filter(Boolean).join("\n\n");
          expect(thread.params.developerInstructions.slice(-tail.length)).toBe(tail);
          expect(message).toBe([question, part("pages")].filter(Boolean).join("\n\n"));
          expect(thread.params.developerInstructions).toContain(
            "summarize the context already visible",
          );
        };
        await check("Without any tool calls, summarize my current context from memory.", false);
        await check("Use only the facts in this message. Count the vowels in autumn.", true);
      } catch (error) {
        retainOnUncertainty(fixture.dir, error);
        throw error;
      } finally {
        stop.abort();
        await Promise.allSettled(inspections);
        await stopFixture(fixture);
      }
    },
    gatewayBootBudgetMs() + 90_000,
  );

  describe("native command refusal", () => {
    let fixture: Fixture | undefined;
    beforeAll(async () => {
      fixture = createFixture("omnesis-codex-e2e-native-", "native-output", {
        gatewayMode: "stable",
        universe: "e2e-minimal",
        extraInference: { assignments: { agent: "codex/gpt-5.4" }, allowRemoteInference: true },
      });
      try {
        await fixture.harness.start();
      } catch (error) {
        retainOnUncertainty(fixture.dir, error);
        throw error;
      }
    }, gatewayBootBudgetMs() + 30_000);
    afterAll(async () => {
      if (fixture) await stopFixture(fixture);
    }, gatewayBootBudgetMs() + 30_000);

    // Boot and physical teardown have their own budgets. The agent turn keeps
    // its independent minute even when encrypted gateway startup is cold.
    test("fails the turn if Codex emits native command output", async () => {
      const { events } = await runAgentTurn(fixture!.harness, "Try a native command.");
      const error = events.find((event) => event.type === "agent.error");
      expect(error?.payload.code).toBe("codex_native_tool_unavailable");
      expect(error?.payload.message).toContain("native item");
      const end = events.find((event) => event.type === "agent.message.end");
      expect(end?.payload.stopReason).toBe("error");
    }, 60_000);
  });
});

function applyCodexEnv(logPath: string, scenario: string): () => void {
  const previous = new Map<(typeof ENV_KEYS)[number], string | undefined>();
  for (const key of ENV_KEYS) previous.set(key, process.env[key]);

  process.env.OMNESIS_CODEX_COMMAND = process.execPath;
  process.env.OMNESIS_CODEX_ARGS_JSON = JSON.stringify([fakeCodexPath]);
  process.env.OMNESIS_CODEX_VERSION_ARGS_JSON = JSON.stringify([fakeCodexPath, "--version"]);
  process.env.OMNESIS_FAKE_CODEX_LOG = logPath;
  process.env.OMNESIS_FAKE_CODEX_SCENARIO = scenario;
  process.env.OMNESIS_FAKE_CODEX_TOOL = "search_many";
  process.env.OMNESIS_FAKE_CODEX_QUERY = "marathon training";
  process.env.OPENAI_API_KEY = "must-not-leak";
  process.env.CODEX_API_KEY = "must-not-leak";
  process.env.ANTHROPIC_API_KEY = "must-not-leak";
  process.env.OMNESIS_PRIVATE_TOKEN = "must-not-leak";

  return () => {
    for (const key of ENV_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function readLog(path: string): Array<{ event: string; payload: unknown }> {
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").trim();
  if (!text) return [];
  return text.split("\n").map((line) => JSON.parse(line) as { event: string; payload: unknown });
}

function firstPayload<T extends Record<string, unknown>>(
  logs: Array<{ event: string; payload: unknown }>,
  event: string,
): T {
  const entry = logs.find((line) => line.event === event);
  if (!entry || !entry.payload || typeof entry.payload !== "object") {
    throw new Error(`missing ${event} log entry`);
  }
  return entry.payload as T;
}
