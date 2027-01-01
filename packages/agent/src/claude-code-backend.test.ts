// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  CLAUDE_CODE_MAX_REFUSED_TOOL_CALLS,
  CLAUDE_CODE_MCP_OUTPUT_TOKENS,
  CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS,
  CLAUDE_CODE_TOOL_RESULT_FILE_CHARS,
  ClaudeCodeBackend,
  ClaudeCodeRuntime,
  buildClaudeCodeEnv,
  claudeCodeSessionArgs,
  claudeCodeToolNamingNote,
  claudeCodeUserContent,
  convertToolsToMcp,
  findManagedPolicyConflict,
  isSupportedClaudeCodeVersion,
  parseClaudeCodeAuthStatus,
  parseClaudeCodeModels,
  parseClaudeCodeUsage,
  parseClaudeCodeVersion,
  resolveClaudeCodeCommand,
} from "./claude-code-backend.js";
import { agentFailureScope } from "./http-error.js";
import { setActivityMarker } from "./activity.js";
import { CitationReads } from "./tools/citation-reads.js";
import { createFetchManyTool } from "./tools/fetch-many.js";
import { createAnnotateManyTool } from "./tools/annotate-many.js";
import { dispatchContext } from "./backend.js";
import type { DocumentPort } from "./tools/types.js";
import type { ToolHandle, TurnInput } from "./backend.js";
import type { AgentEvent, ToolResult } from "@omnesis/core";

const fakeClaude = fileURLToPath(new URL("./test-fixtures/fake-claude-code.mjs", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-claude-code-"));
  dirs.push(dir);
  return dir;
}

function tool(name: string, fn: (args: unknown) => ToolResult): ToolHandle {
  return asyncTool(name, (args) => Promise.resolve(fn(args)));
}

function asyncTool(name: string, invoke: ToolHandle["invoke"]): ToolHandle {
  return {
    name,
    description: `synthetic ${name}`,
    schema: z.object({ query: z.string() }),
    invoke,
  };
}

const input = (overrides: Partial<TurnInput> = {}): TurnInput => ({
  sessionId: "session_synthetic",
  messageId: "message_synthetic",
  history: [],
  userMessage: "Find the synthetic budget review.",
  tools: [],
  systemPrompt: "You are the Omnesis agent.",
  ...overrides,
});

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

function setup(
  env: Record<string, string> = {},
  idleTimeoutMs?: number,
  managedSettingsDirs: string[] = [],
) {
  const dir = scratch();
  const recordPath = join(dir, "record.jsonl");
  const runtime = new ClaudeCodeRuntime({
    workspaceDir: join(dir, "workspace"),
    command: fakeClaude,
    startupTimeoutMs: 5_000,
    managedSettingsDirs,
    passEnvPrefixes: ["OMNESIS_FAKE_CLAUDE_"],
    ...(idleTimeoutMs ? { idleTimeoutMs } : {}),
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      OMNESIS_FAKE_CLAUDE_RECORD: recordPath,
      ANTHROPIC_API_KEY: "must-not-leak",
      ANTHROPIC_AUTH_TOKEN: "must-not-leak",
      OMNESIS_PRIVATE_TOKEN: "must-not-leak",
      CLAUDE_CONFIG_DIR: join(dir, "claude-config"),
      ...env,
    },
  });
  const records = () =>
    readFileSync(recordPath, "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            args: string[];
            envKeys: string[];
            env: Record<string, string>;
            received: Array<Record<string, unknown>>;
          },
      );
  return { dir, runtime, records };
}

const types = (events: AgentEvent[]) => events.map((event) => event.type);
const text = (events: AgentEvent[]) =>
  events
    .filter((e) => e.type === "agent.text.delta")
    .map((e) => (e.payload as { delta: string }).delta)
    .join("");
const end = (events: AgentEvent[]) =>
  events.find((e) => e.type === "agent.message.end")?.payload as {
    stopReason: string;
    usage?: Record<string, number>;
    context: Record<string, unknown>;
    failure?: { code: string; message: string; backend: string; model: string; retryable: boolean };
  };

describe("Claude Code session lockdown", () => {
  it("removes every built-in tool and loads none of the operator's customizations", () => {
    const args = claudeCodeSessionArgs({ hasTools: true, model: "sonnet", effort: "low" });
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value("--tools")).toBe("");
    expect(value("--setting-sources")).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--disable-slash-commands");
    expect(args).toContain("--no-session-persistence");
    expect(value("--permission-mode")).toBe("dontAsk");
    expect(value("--permission-prompts")).toBe("none");
    expect(value("--allowedTools")).toBe("mcp__omnesis__*");
    expect(JSON.parse(value("--settings"))).toEqual({
      disableAllHooks: true,
      enabledPlugins: {
        "cc-plugin-agents-md@builtin": false,
        "cc-plugin-plugin-authoring@builtin": false,
      },
    });
    expect(JSON.parse(value("--mcp-config"))).toEqual({
      mcpServers: { omnesis: { type: "sdk", name: "omnesis" } },
    });
    expect(value("--model")).toBe("sonnet");
    expect(value("--effort")).toBe("low");
    expect(args).toContain("--restricted");
    expect(args).not.toContain("--dangerously-skip-permissions");
  });

  it("configures no MCP server when the turn has no tools", () => {
    const args = claudeCodeSessionArgs({ hasTools: false });
    expect(args).not.toContain("--mcp-config");
    expect(args).not.toContain("--allowedTools");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
  });

  it("forwards no API key and pins the isolation settings", () => {
    const env = buildClaudeCodeEnv({
      PATH: "/bin",
      HOME: "/home/synthetic",
      CLAUDE_CONFIG_DIR: "/home/synthetic/.claude-alt",
      CLAUDE_CODE_OAUTH_TOKEN: "subscription-token",
      ANTHROPIC_API_KEY: "secret",
      ANTHROPIC_AUTH_TOKEN: "secret",
      OMNESIS_TOKEN: "secret",
      OMNESIS_FAKE_CLAUDE_SCENARIO: "text",
      NODE_OPTIONS: "--require /tmp/x.js",
      ANTHROPIC_BASE_URL: "https://proxy.example.com",
      CLAUDE_CODE_USE_BEDROCK: "1",
      ENABLE_CLAUDEAI_MCP_SERVERS: "true",
      MCP_TIMEOUT: "1",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "0",
    });
    for (const key of [
      "OMNESIS_FAKE_CLAUDE_SCENARIO",
      "NODE_OPTIONS",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK",
      "MCP_TIMEOUT",
    ]) {
      expect(env[key]).toBeUndefined();
    }
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
    expect(env.ENABLE_TOOL_SEARCH).toBe("false");
    expect(env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS).toBe("1");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.OMNESIS_TOKEN).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe("/home/synthetic/.claude-alt");
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("subscription-token");
    expect(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe("1");
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe("1");
    expect(env.DISABLE_AUTOUPDATER).toBe("1");
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
  });

  it("pins the MCP tool-output limit whatever the operator exported", () => {
    expect(buildClaudeCodeEnv({ PATH: "/bin" }).MAX_MCP_OUTPUT_TOKENS).toBe(
      String(CLAUDE_CODE_MCP_OUTPUT_TOKENS),
    );
    expect(
      buildClaudeCodeEnv({ PATH: "/bin", MAX_MCP_OUTPUT_TOKENS: "500" }, ["MAX_MCP"])
        .MAX_MCP_OUTPUT_TOKENS,
    ).toBe("25000");
    expect(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS).toBe(45_000);
    expect(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS).toBeLessThan(CLAUDE_CODE_TOOL_RESULT_FILE_CHARS);
    expect(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS / 4).toBeLessThanOrEqual(
      CLAUDE_CODE_MCP_OUTPUT_TOKENS / 2,
    );
  });
});

describe("Claude Code wire parsing", () => {
  it("reads versions and enforces the minimum", () => {
    expect(parseClaudeCodeVersion("2.1.296 (Claude Code)\n")).toBe("2.1.296");
    expect(parseClaudeCodeVersion("garbage")).toBeNull();
    expect(isSupportedClaudeCodeVersion("2.1.259")).toBe(true);
    expect(isSupportedClaudeCodeVersion("2.1.300")).toBe(true);
    expect(isSupportedClaudeCodeVersion("2.2.0")).toBe(true);
    expect(isSupportedClaudeCodeVersion("3.0.0")).toBe(true);
    expect(isSupportedClaudeCodeVersion("2.1.258")).toBe(false);
    expect(isSupportedClaudeCodeVersion("1.9.999")).toBe(false);
  });

  it("reads auth status without the account's identity", () => {
    expect(
      parseClaudeCodeAuthStatus(
        JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          subscriptionType: "max",
          email: "maya@example.com",
        }),
      ),
    ).toEqual({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" });
    expect(parseClaudeCodeAuthStatus('{"loggedIn":false,"authMethod":"none"}')).toEqual({
      loggedIn: false,
    });
  });

  it("drops the `default` pseudo-model and duplicates from the catalog", () => {
    expect(
      parseClaudeCodeModels([
        { value: "default", displayName: "Default" },
        { value: "opus", resolvedModel: "claude-opus-fake", supportedEffortLevels: ["low"] },
        { value: "opus" },
        { displayName: "no value" },
      ]),
    ).toEqual([
      { value: "opus", resolvedModel: "claude-opus-fake", supportedEffortLevels: ["low"] },
    ]);
  });

  it("reports cache writes as fresh input and cache reads apart", () => {
    expect(
      parseClaudeCodeUsage({
        input_tokens: 4,
        cache_creation_input_tokens: 96,
        cache_read_input_tokens: 1000,
        output_tokens: 20,
      }),
    ).toEqual({ inputTokens: 100, cacheReadTokens: 1000, outputTokens: 20 });
  });

  it("advertises a tool whose arguments take one of several shapes as one object", () => {
    const schema = z.union([
      z.object({ id: z.string(), ref: z.string() }).strict(),
      z.object({ id: z.string(), refs: z.array(z.string()) }).strict(),
    ]);
    const [tool] = convertToolsToMcp([
      { name: "pick", description: "Pick one", schema, execute: async () => ({ content: "" }) },
    ] as unknown as ToolHandle[]);
    expect(tool.inputSchema).toMatchObject({ type: "object", required: ["id"] });
    expect(tool.inputSchema).not.toHaveProperty("anyOf");
  });

  it("inlines data-URL images as base64 blocks after the transcript", () => {
    const content = claudeCodeUserContent(
      input({
        history: [{ role: "user", parts: [{ kind: "text", text: "Earlier question" }] }],
        userMessage: "Read this",
        images: [{ url: "data:image/png;base64,AAAA" }, { url: "file:///etc/passwd" }],
      }),
    );
    expect(content).toHaveLength(2);
    expect(String(content[0].text)).toContain("User: Earlier question");
    expect(content[1]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AAAA" },
    });
  });

  it("finds claude on PATH and fails clearly when it is absent", async () => {
    const dir = scratch();
    await expect(resolveClaudeCodeCommand({ env: { PATH: dir, HOME: dir } })).rejects.toThrow(
      /Claude Code was not found/,
    );
    expect(await resolveClaudeCodeCommand({ commandOverride: " /opt/claude ", env: {} })).toBe(
      "/opt/claude",
    );
  });
});

function claudeOwnerCrashWrapper(crashed: string): string {
  return `
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
const child=spawn(process.execPath,[${JSON.stringify(fakeClaude)},...process.argv.slice(2)],{stdio:['pipe','pipe','inherit']});
process.stdin.pipe(child.stdin);
child.once('exit',code=>process.exit(code??1));
createInterface({input:child.stdout}).on('line',line=>{
  if(line.includes('"models"')) {
    writeFileSync(${JSON.stringify(crashed)},'requested');
    process.kill(process.ppid,'SIGKILL');
  } else process.stdout.write(line+String.fromCharCode(10));
});
`;
}

describe("Claude Code JavaScript executable portability", () => {
  it("retains a deferred undefined session join failure before any later probe or turn", async () => {
    const { EventEmitter } = await import("node:events"),
      { PassThrough } = await import("node:stream");
    const core = await import("@omnesis/core");
    let refuseJoin!: (error: unknown) => void;
    const jobClosed = new Promise<void>((_resolve, reject) => {
      refuseJoin = reject;
    });
    const child = Object.assign(new EventEmitter(), {
      pid: 12345,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null,
      jobReady: Promise.resolve(),
      jobClosed,
      kill: vi.fn(() => true),
    });
    child.stdin.on("data", (bytes: Buffer) => {
      for (const line of bytes.toString().trim().split("\n")) {
        const request = JSON.parse(line);
        child.stdout.write(
          JSON.stringify({
            type: "control_response",
            response: {
              subtype: "success",
              request_id: request.request_id,
              response: request.request?.subtype === "list_models" ? { models: [] } : {},
            },
          }) + "\n",
        );
      }
    });
    const spawn = vi
      .spyOn(core, "spawnWindowsJob")
      .mockReturnValue(child as unknown as ReturnType<typeof core.spawnWindowsJob>);
    const execute = vi.spyOn(core, "execWindowsJob");
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const runtime = new ClaudeCodeRuntime({
      command: process.execPath,
      workspaceDir: join(scratch(), "workspace"),
      managedSettingsDirs: [],
    });
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      const listing = runtime.listModels();
      void listing.catch(() => {});
      await vi.waitFor(() => expect(child.stdin.writableEnded).toBe(true));
      child.exitCode = 0;
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
      refuseJoin(undefined);
      await expect(listing).rejects.toMatchObject({ cleanupFailure: undefined });
      await expect(runtime.resolveCommand()).rejects.toThrow(/cleanup/u);
      await expect(runtime.probeVersion()).rejects.toThrow(/cleanup/u);
      await expect(runtime.authStatus()).rejects.toThrow(/cleanup/u);
      await expect(runtime.listModels()).rejects.toThrow(/cleanup/u);
      const events = await collect(
        runtime.runTurn({
          input: input(),
          model: "invented-model",
          toolTimeoutMs: 1000,
          maxToolIterations: 1,
        }),
      );
      expect(events).toContainEqual(expect.objectContaining({ type: "agent.error" }));
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "agent.message.end",
          payload: expect.objectContaining({ stopReason: "error" }),
        }),
      );
      expect(spawn).toHaveBeenCalledOnce();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      refuseJoin(undefined);
      Object.defineProperty(process, "platform", platform);
      vi.restoreAllMocks();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }
  });

  it.each(["version", "auth"] as const)(
    "does not turn unjoined %s output into a result or admit a fresh helper",
    async (operation) => {
      const dir = scratch();
      const runtime = new ClaudeCodeRuntime({
        command: process.execPath,
        workspaceDir: join(dir, "workspace"),
        env: process.env,
        managedSettingsDirs: [],
      });
      const command = vi.spyOn(runtime, "resolveCommand").mockResolvedValue(process.execPath);
      const core = await import("@omnesis/core");
      const failure = Object.assign(new Error("invented probe failure"), {
        code: "ETIMEDOUT",
        stdout: JSON.stringify({ loggedIn: true }),
        cleanupFailure: new Error("invented missing join"),
      });
      const execute = vi.spyOn(core, "execWindowsJob").mockRejectedValue(failure);
      const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      try {
        await expect(
          operation === "version" ? runtime.probeVersion() : runtime.authStatus(),
        ).rejects.toBe(failure);
        command.mockRestore();
        await expect(runtime.resolveCommand()).rejects.toThrow(/cleanup/u);
        await expect(runtime.probeVersion()).rejects.toThrow(/cleanup/u);
        await expect(runtime.authStatus()).rejects.toThrow(/cleanup/u);
        await expect(runtime.listModels()).rejects.toThrow(/cleanup/u);
        expect(execute).toHaveBeenCalledOnce();
      } finally {
        Object.defineProperty(process, "platform", platform);
        vi.restoreAllMocks();
      }
    },
  );

  it("syntax-checks the native crash fixture at the actual Node boundary", () => {
    const file = join(scratch(), "owned-crash-wrapper.mjs");
    writeFileSync(file, claudeOwnerCrashWrapper(join(scratch(), "invented-marker")));
    expect(() =>
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" }),
    ).not.toThrow();
  });

  it.runIf(process.platform === "win32")(
    "refuses another session after native cleanup is unconfirmed",
    async () => {
      const dir = scratch();
      const command = join(dir, "owned-crash-wrapper.mjs");
      const crashed = join(dir, "helper-crash-requested");
      writeFileSync(command, claudeOwnerCrashWrapper(crashed));
      const runtime = new ClaudeCodeRuntime({
        command,
        workspaceDir: join(dir, "workspace"),
        env: process.env,
        managedSettingsDirs: [],
      });
      await expect(runtime.listModels()).rejects.toThrow(/completion|cleanup|connection/u);
      expect(existsSync(crashed)).toBe(true);
      await expect(runtime.listModels()).rejects.toThrow(/cleanup/u);
    },
  );

  it("probes and starts a JavaScript entry with literal spaces and shell metacharacters", async () => {
    const dir = scratch();
    const command = join(dir, "claude entry & $().mjs");
    writeFileSync(command, readFileSync(fakeClaude), { mode: 0o700 });
    const runtime = new ClaudeCodeRuntime({
      workspaceDir: join(dir, "workspace"),
      command,
      env: process.env,
      managedSettingsDirs: [],
    });
    await expect(runtime.probeVersion()).resolves.toMatchObject({ command, supported: true });
    await expect(runtime.authStatus()).resolves.toMatchObject({ loggedIn: true });
    expect((await runtime.listModels()).map((model) => model.value)).toEqual(["sonnet", "haiku"]);
  });

  it.each(process.platform === "win32" ? [false, true] : [false])(
    "closes the session and its JavaScript wrapper (wrapperExits=%s)",
    async (wrapperExits) => {
      const dir = scratch();
      const command = join(dir, "claude wrapper.mjs");
      const childPidFile = join(dir, "child.pid");
      const wrapperPidFile = join(dir, "wrapper.pid");
      writeFileSync(
        command,
        `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(wrapperPidFile)}, String(process.pid));
const child = spawn(process.execPath, [${JSON.stringify(fakeClaude)}, ...process.argv.slice(2)], { detached: ${wrapperExits}, stdio: 'inherit' });
child.once('spawn', () => {
  writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid));
  if (${wrapperExits}) { child.unref(); process.exit(0); }
});
child.on('exit', (code) => process.exit(code ?? 1));
process.on('SIGTERM', () => child.kill('SIGTERM'));
`,
        { mode: 0o700 },
      );
      const runtime = new ClaudeCodeRuntime({
        workspaceDir: join(dir, "workspace"),
        command,
        env: process.env,
        managedSettingsDirs: [],
      });
      await expect(runtime.listModels()).resolves.toHaveLength(2);
      const childPid = Number(readFileSync(childPidFile, "utf8"));
      const wrapperPid = Number(readFileSync(wrapperPidFile, "utf8"));
      await vi.waitFor(() => {
        expect(() => process.kill(childPid, 0)).toThrow();
        expect(() => process.kill(wrapperPid, 0)).toThrow();
      });
    },
  );
});

describe("Claude Code runtime against a scripted CLI", () => {
  it.each(["refresh", "bind"] as const)(
    "ends the turn without starting the CLI when context %s fails",
    async (phase) => {
      const { runtime, dir } = setup();
      const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
      const fail = (): never => {
        throw new Error("managed policy: private supporting record");
      };
      const events = await collect(
        backend.runTurn(
          input({
            [dispatchContext]: {
              refresh: async () => {
                if (phase === "refresh") fail();
              },
              read: () => {
                if (phase === "bind") fail();
                return { systemPrompt: "context", userMessage: "question" };
              },
            },
          }),
        ),
      );
      expect(types(events)).toEqual(["agent.message.start", "agent.error", "agent.message.end"]);
      expect(end(events)).toMatchObject({
        stopReason: "error",
        failure: { code: "claude_code_runtime_error", retryable: true },
      });
      expect(JSON.stringify(events)).not.toContain("private supporting record");
      expect(existsSync(join(dir, "record.jsonl.frames"))).toBe(false);
    },
  );

  it.each(["current", "revoked", "rechecked", "edited", "unreadable"] as const)(
    "rechecks context at initialization and before handing over the user message (%s)",
    async (change) => {
      const allowed = change === "current" || change === "rechecked";
      const guard = () => {
        if (change === "unreadable") throw new Error("managed policy: private supporting record");
        return change === "current";
      };
      let checked = false;
      const revalidate = async () => {
        checked = true;
        return change === "revoked" ? undefined : () => true;
      };
      const { runtime, records } = setup();
      const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
      let current = false;
      const onDispatch = vi.fn();
      const refresh = vi.fn(async () => {
        await Promise.resolve();
        current = true;
      });
      const events = await collect(
        backend.runTurn(
          input({
            systemPrompt: "stale instructions",
            userMessage: "stale question",
            [dispatchContext]: {
              refresh,
              read: () => ({
                systemPrompt: current ? "active instructions" : "stale",
                userMessage: checked && change === "edited" ? "edited task" : "fresh question",
              }),
              guardStart: () => Object.assign(guard, { onDispatch, revalidate }),
            },
          }),
        ),
      );
      const wire = records()[0]!.received;
      expect(refresh).toHaveBeenCalledOnce();
      expect(JSON.stringify(wire)).toContain("active instructions");
      expect(JSON.stringify(wire)).not.toMatch(/stale|dispatchContext|guardStart/);
      expect(JSON.stringify(wire).includes("fresh question")).toBe(allowed);
      expect(onDispatch).toHaveBeenCalledTimes(Number(allowed));
      expect(JSON.stringify(events)).not.toContain("private supporting record");
      expect(end(events).stopReason).toBe(allowed ? "end_turn" : "canceled");
    },
  );
  it("probes the version, the login and the model catalog", async () => {
    const { runtime } = setup();
    expect(await runtime.probeVersion()).toMatchObject({ version: "2.1.296", supported: true });
    expect(await runtime.authStatus()).toEqual({
      loggedIn: true,
      authMethod: "claude.ai",
      subscriptionType: "max",
    });
    expect((await runtime.listModels()).map((model) => model.value)).toEqual(["sonnet", "haiku"]);
  });

  it("reports a signed-out CLI and refuses one that is too old", async () => {
    expect(
      (await setup({ OMNESIS_FAKE_CLAUDE_LOGGED_IN: "0" }).runtime.authStatus()).loggedIn,
    ).toBe(false);
    expect(
      await setup({ OMNESIS_FAKE_CLAUDE_VERSION: "2.0.1" }).runtime.probeVersion(),
    ).toMatchObject({
      version: "2.0.1",
      supported: false,
      reason: expect.stringMatching(/too old/),
    });
  });

  it("streams a text turn, sends the system prompt through initialize, and scrubs the env", async () => {
    const { runtime, records } = setup();
    const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
    const events = await collect(backend.runTurn(input()));
    expect(types(events)[0]).toBe("agent.message.start");
    expect(text(events)).toBe("Working… Echo: Find the synthetic budget review.");
    const terminal = end(events);
    expect(terminal.stopReason).toBe("end_turn");
    expect(terminal.usage).toEqual({ inputTokens: 20, outputTokens: 30, cacheReadTokens: 200 });
    expect(terminal.context).toMatchObject({ inputTokens: 115, measurement: "provider_reported" });
    // Each request's input size is reported live, before the turn's result.
    const live = events.filter((event) => event.type === "agent.usage.update");
    expect(live[0]?.payload).toMatchObject({
      usage: { inputTokens: 15, cacheReadTokens: 100 },
      context: { inputTokens: 115, peakInputTokens: 115, measurement: "provider_reported" },
    });

    const [run] = records();
    const init = run.received.find((frame) => frame.type === "control_request") as {
      request: { subtype: string; systemPrompt: string[]; sdkMcpServers?: string[] };
    };
    expect(init.request).toMatchObject({
      subtype: "initialize",
      systemPrompt: ["You are the Omnesis agent."],
    });
    expect(init.request.sdkMcpServers).toBeUndefined();
    expect(run.envKeys).not.toContain("ANTHROPIC_API_KEY");
    expect(run.envKeys).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(run.envKeys).not.toContain("OMNESIS_PRIVATE_TOKEN");
    expect(run.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe("1");
    expect(run.env.MAX_MCP_OUTPUT_TOKENS).toBe(String(CLAUDE_CODE_MCP_OUTPUT_TOKENS));
    expect(run.args).toContain("--model");
  });

  it("serves Omnesis tools in process and reports them as tool events", async () => {
    const { runtime, records } = setup({
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
    });
    const calls: unknown[] = [];
    const search = tool("search", (args) => {
      calls.push(args);
      return { kind: "error", code: "synthetic", message: "three synthetic hits" };
    });
    const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
    const events = await collect(backend.runTurn(input({ tools: [search] })));

    expect(calls).toEqual([{ query: "budget" }]);
    expect(types(events)).toEqual(
      expect.arrayContaining(["agent.tool.input_start", "agent.tool.start", "agent.tool.result"]),
    );
    const start = events.find((e) => e.type === "agent.tool.start")?.payload as {
      toolCallId: string;
      tool: string;
    };
    expect(start).toMatchObject({ toolCallId: "toolu_fake_1", tool: "search" });
    expect(text(events)).toContain("three synthetic hits");
    expect(text(events)).toContain("(error)");
    expect(end(events).stopReason).toBe("end_turn");

    const [run] = records();
    const init = run.received.find((frame) => frame.type === "control_request") as {
      request: { sdkMcpServers?: string[] };
    };
    expect(init.request.sdkMcpServers).toEqual(["omnesis"]);
    const listed = run.received.find(
      (frame) =>
        frame.type === "control_response" &&
        JSON.stringify(frame).includes('"tools":[{"name":"search"'),
    );
    expect(listed).toBeDefined();
  });

  it("handles every CLI message under the host's activity mark", async () => {
    const { runtime } = setup({
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
    });
    const marked = new Set<string>();
    setActivityMarker((name, fn) => {
      marked.add(name);
      return fn();
    });
    try {
      const search = tool("search", () => ({ kind: "error", code: "synthetic", message: "none" }));
      const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
      await collect(backend.runTurn(input({ tools: [search] })));
      expect(marked).toEqual(new Set(["agent.claudeCode.message"]));
    } finally {
      setActivityMarker(null);
    }
  });

  it("counts one request once in live usage however many messages carry it", async () => {
    const shared = async (env: Record<string, string>) => {
      const { runtime } = setup({
        OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
        OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
        ...env,
      });
      const search = tool("search", () => ({ kind: "error", code: "x", message: "none" }));
      const events = await collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [search] })),
      );
      return events.filter((e) => e.type === "agent.usage.update").map((e) => e.payload);
    };
    // Two requests: the live total is their sum.
    const distinct = await shared({});
    expect(distinct[1]).toMatchObject({ usage: { inputTokens: 30, cacheReadTokens: 200 } });
    // One request reported on two messages: counted once.
    const repeated = await shared({ OMNESIS_FAKE_CLAUDE_MESSAGE_ID: "msg_fake_shared" });
    expect(repeated[1]).toMatchObject({
      usage: { inputTokens: 15, cacheReadTokens: 100 },
      context: { inputTokens: 115, requestIteration: 1 },
    });
  });

  it("returns a schema error to the model instead of invoking the tool", async () => {
    const { runtime } = setup({
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: 42 }),
    });
    let invoked = false;
    const search = tool("search", () => {
      invoked = true;
      return { kind: "error", code: "x", message: "unreachable" };
    });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [search] })),
    );
    expect(invoked).toBe(false);
    const result = events.find((e) => e.type === "agent.tool.result")?.payload as {
      result: ToolResult;
    };
    expect(result.result).toMatchObject({ kind: "error", code: "tool_invalid_args" });
  });

  it("fails closed when the CLI offers a tool outside Omnesis", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "foreign-tools" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
        input({ tools: [tool("search", () => ({ kind: "error", code: "x", message: "x" }))] }),
      ),
    );
    expect(end(events)).toMatchObject({
      stopReason: "error",
      failure: { code: "claude_code_native_tool_unavailable", backend: "claude-code" },
    });
    expect(text(events)).toBe("");
  });

  it("fails closed when the model reaches for a built-in tool", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "native-tool" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()),
    );
    expect(end(events).failure?.code).toBe("claude_code_native_tool_unavailable");
  });

  const searchTool = () => tool("search", () => ({ kind: "error", code: "x", message: "x" }));

  describe("a model calling an Omnesis tool by its bare name", () => {
    const bareTurn = async (env: Record<string, string>) => {
      const { runtime } = setup({
        OMNESIS_FAKE_CLAUDE_SCENARIO: "bare-tool",
        OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
        ...env,
      });
      const calls: unknown[] = [];
      const search = tool("search", (args) => {
        calls.push(args);
        return { kind: "error", code: "synthetic", message: "three synthetic hits" };
      });
      const events = await collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [search] })),
      );
      return { events, calls };
    };

    it("recovers once the CLI refuses the call and the model retries with the offered name", async () => {
      const { events, calls } = await bareTurn({});
      expect(end(events).failure).toBeUndefined();
      expect(end(events).stopReason).toBe("end_turn");
      expect(calls).toEqual([{ query: "budget" }]);
      expect(events.filter((e) => e.type === "agent.tool.start").map((e) => e.payload)).toEqual([
        expect.objectContaining({ toolCallId: "toolu_fake_1", tool: "search" }),
      ]);
      expect(text(events)).toContain("three synthetic hits");
    });

    it(`allows ${CLAUDE_CODE_MAX_REFUSED_TOOL_CALLS} refused calls in a turn`, async () => {
      const { events, calls } = await bareTurn({
        OMNESIS_FAKE_CLAUDE_BARE_CALLS: String(CLAUDE_CODE_MAX_REFUSED_TOOL_CALLS),
      });
      expect(end(events).stopReason).toBe("end_turn");
      expect(calls).toHaveLength(1);
    });

    it("fails the turn once the model keeps calling tools that do not exist", async () => {
      const { events, calls } = await bareTurn({
        OMNESIS_FAKE_CLAUDE_BARE_CALLS: String(CLAUDE_CODE_MAX_REFUSED_TOOL_CALLS + 1),
      });
      expect(end(events)).toMatchObject({
        stopReason: "error",
        failure: { code: "claude_code_unknown_tool_loop", backend: "claude-code" },
      });
      expect(end(events).failure?.message).toMatch(/kept calling tools that do not exist/);
      expect(agentFailureScope(end(events).failure!)).toBe("request");
      expect(calls).toEqual([]);
    });

    it.each([
      ["ok", "a result that is not an error", /should have refused/],
      ["repeat", "a second result", /should have refused/],
      ["reuse-id", "an offered call under the refused call's id", /reused the id/],
    ])("fails closed when the CLI follows a refused call with %s (%s)", async (mode, _, why) => {
      const { events, calls } = await bareTurn({ OMNESIS_FAKE_CLAUDE_BARE_RESULT: mode });
      expect(end(events)).toMatchObject({
        stopReason: "error",
        failure: { code: "claude_code_native_tool_unavailable" },
      });
      expect(end(events).failure?.message).toMatch(why);
      expect(calls).toEqual([]);
    });

    it("fails closed on a bare call that carries no id", async () => {
      const { events, calls } = await bareTurn({ OMNESIS_FAKE_CLAUDE_BARE_RESULT: "no-id" });
      expect(end(events)).toMatchObject({
        stopReason: "error",
        failure: { code: "claude_code_native_tool_unavailable" },
      });
      expect(end(events).failure?.message).toMatch(/without a call id/);
      expect(calls).toEqual([]);
    });

    it("fails closed on a bare call under the id of an Omnesis call that already ran", async () => {
      const { events, calls } = await bareTurn({
        OMNESIS_FAKE_CLAUDE_BARE_CALLS: "0",
        OMNESIS_FAKE_CLAUDE_BARE_RESULT: "after-call",
      });
      expect(end(events)).toMatchObject({
        stopReason: "error",
        failure: { code: "claude_code_native_tool_unavailable" },
      });
      expect(end(events).failure?.message).toMatch(/reused the id of an Omnesis tool call/);
      expect(calls).toEqual([{ query: "budget" }]);
    });

    it("keeps the bare-name note off a turn without tools", async () => {
      const { runtime, records } = setup({});
      await collect(new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()));
      const [run] = records();
      const init = run.received.find((frame) => frame.type === "control_request") as {
        request: { systemPrompt: string[] };
      };
      expect(init.request.systemPrompt).toEqual(["You are the Omnesis agent."]);
    });

    it("tells the model the prefixed names its tools are served under", async () => {
      const { runtime, records } = setup({
        OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
        OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
      });
      await collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
          input({ tools: [searchTool()] }),
        ),
      );
      const [run] = records();
      const init = run.received.find((frame) => frame.type === "control_request") as {
        request: { systemPrompt: string[] };
      };
      expect(init.request.systemPrompt).toEqual([
        `You are the Omnesis agent.\n\n${claudeCodeToolNamingNote([searchTool()])}`,
      ]);
      expect(init.request.systemPrompt[0]).toContain("`search` as `mcp__omnesis__search`");
    });
  });

  it.each([
    ["no-init", "finishes without reporting its session"],
    ["untyped-init", "reports a session without a tool list"],
    ["foreign-server", "connects an MCP server Omnesis did not configure"],
    ["server-tool", "starts a server-side tool such as web search"],
    ["own-agents", "loads agents of its own"],
    ["loaded-skills", "loads skills"],
    ["user-plugin", "loads a plugin that is not built into it"],
    ["own-commands", "loads slash commands of its own"],
    ["no-init-lists", "answers initialize without its agent and command lists"],
    ["bypass-mode", "starts outside dontAsk permission mode"],
    ["api-key-helper", "takes credentials from an apiKeyHelper command"],
    ["hook-event", "runs a hook"],
    ["background-task", "starts a background task"],
    ["hook-request", "asks Omnesis to run a hook callback"],
    ["permission-request", "asks Omnesis for a tool permission"],
    ["foreign-result", "reports a tool result Omnesis did not produce"],
    ["unknown-block", "produces a block type Omnesis does not accept"],
    ["stream-native-tool", "streams the start of a built-in tool call"],
    ["unknown-omnesis-tool", "calls an mcp__omnesis__ tool Omnesis did not provide"],
    ["bare-unknown-tool", "calls a bare name that is no Omnesis tool"],
    ["bare-before-init", "calls a bare Omnesis tool name before reporting its session"],
    ["foreign-mcp-tool", "calls a tool of an MCP server Omnesis did not configure"],
  ])("fails closed when the CLI %s (%s)", async (scenario) => {
    const { runtime, dir } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: scenario });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [searchTool()] })),
    );
    expect(end(events)).toMatchObject({
      stopReason: "error",
      failure: { code: "claude_code_native_tool_unavailable" },
    });
    if (scenario === "own-agents") {
      // The conversation never left Omnesis.
      const frames = readFileSync(join(dir, "record.jsonl.frames"), "utf8");
      expect(frames).toContain('"subtype":"initialize"');
      expect(frames).not.toContain('"type":"user"');
    }
  });

  it.each(["own", "heartbeat"])(
    "accepts %s progress the CLI reports on a long-running Omnesis tool call",
    async (mode) => {
      const { runtime } = setup({
        OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
        OMNESIS_FAKE_CLAUDE_TOOL_PROGRESS: mode,
      });
      const events = await collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
          input({ tools: [searchTool()] }),
        ),
      );
      expect(end(events).stopReason).toBe("end_turn");
    },
  );

  it.each(["foreign", "foreign-heartbeat"])(
    "fails closed when the CLI reports %s progress on a call Omnesis did not make",
    async (mode) => {
      const { runtime } = setup({
        OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
        OMNESIS_FAKE_CLAUDE_TOOL_PROGRESS: mode,
      });
      const events = await collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
          input({ tools: [searchTool()] }),
        ),
      );
      expect(end(events).failure?.code).toBe("claude_code_native_tool_unavailable");
    },
  );

  it("passes over the frames a newer CLI adds around a text turn", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_NEWER_CLI: "1" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()),
    );
    expect(end(events).failure?.message).toBeUndefined();
    expect(end(events).stopReason).toBe("end_turn");
    expect(text(events)).toBe("Working… Echo: Find the synthetic budget review.");
  });

  it("passes over the frames a newer CLI adds around an Omnesis tool call", async () => {
    const { runtime } = setup({
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_NEWER_CLI: "1",
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
    });
    const outcome: ToolResult = {
      kind: "error",
      code: "synthetic",
      message: "three synthetic hits",
    };
    const calls: unknown[] = [];
    const search = tool("search", (args) => {
      calls.push(args);
      return outcome;
    });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [search] })),
    );
    expect(end(events).failure?.message).toBeUndefined();
    expect(end(events).stopReason).toBe("end_turn");
    expect(calls).toEqual([{ query: "budget" }]);
    expect(events.filter((e) => e.type === "agent.tool.result").map((e) => e.payload)).toEqual([
      expect.objectContaining({ toolCallId: "toolu_fake_1", result: outcome }),
    ]);
    expect(text(events)).toBe(`Tool said: ${JSON.stringify(outcome)} (error)`);
  });

  it("accepts a plugin built into the CLI that adds no tools", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "builtin-plugin" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [searchTool()] })),
    );
    expect(end(events).stopReason).toBe("end_turn");
  });

  it("refuses to start Claude Code under a managed policy that runs commands", async () => {
    const policyDir = scratch();
    writeFileSync(
      join(policyDir, "managed-settings.json"),
      JSON.stringify({ hooks: { SessionStart: [] } }),
    );
    const { runtime, dir } = setup({}, undefined, [policyDir]);
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [searchTool()] })),
    );
    expect(end(events).failure?.code).toBe("claude_code_managed_policy");
    expect(existsSync(join(dir, "record.jsonl.frames"))).toBe(false);
    await expect(runtime.listModels()).rejects.toThrow(/managed policy/);
  });

  it("allows a managed policy that only restricts Claude Code", async () => {
    const policyDir = scratch();
    mkdirSync(join(policyDir, "managed-settings.d"));
    writeFileSync(
      join(policyDir, "managed-settings.d", "10-limits.json"),
      JSON.stringify({ permissions: { deny: ["Bash"] } }),
    );
    expect(await findManagedPolicyConflict([policyDir])).toBeNull();
    writeFileSync(join(policyDir, "managed-settings.d", "20-helper.json"), '{"apiKeyHelper":"x"}');
    expect(await findManagedPolicyConflict([policyDir])).toMatch(/apiKeyHelper/);
    writeFileSync(join(policyDir, "managed-settings.json"), "not json");
    expect(await findManagedPolicyConflict([policyDir])).toMatch(/could not be read/);
  });

  it("never runs an Omnesis tool once the CLI has broken its session", async () => {
    let invoked = 0;
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "native-then-call" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
        input({
          tools: [
            tool("search", () => {
              invoked += 1;
              return { kind: "error", code: "x", message: "x" };
            }),
          ],
        }),
      ),
    );
    expect(end(events).failure?.code).toBe("claude_code_native_tool_unavailable");
    expect(invoked).toBe(0);
  });

  it("stops a turn whose CLI goes silent", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "silent" }, 200);
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()),
    );
    expect(end(events).failure).toMatchObject({ code: "claude_code_stalled", retryable: true });
  });

  it("does not count time spent inside an Omnesis tool as silence", async () => {
    // The silence window runs on a fake clock that moves only while the tool
    // is in flight. Outside the tool (the scripted CLI answering the tool
    // result) the window still applies, but no fake time passes there, so
    // however slowly the machine runs that process, only time inside the tool
    // can reach the window.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const silenceMs = 200;
      const { runtime } = setup(
        { OMNESIS_FAKE_CLAUDE_SCENARIO: "tool", OMNESIS_FAKE_CLAUDE_TOOL_ARGS: '{"query":"q"}' },
        silenceMs,
      );
      const slow = tool("search", () => ({ kind: "error", code: "x", message: "late" }));
      const slowInvoke = slow.invoke;
      let finishTool!: () => void;
      const toolStarted = new Promise<void>((started) => {
        slow.invoke = (args, ctx) => {
          started();
          return new Promise((settle) => {
            finishTool = () => settle(slowInvoke(args, ctx));
          });
        };
      });
      const events = collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools: [slow] })),
      );
      await toolStarted;
      await vi.advanceTimersByTimeAsync(10 * silenceMs);
      finishTool();
      const done = end(await events);
      expect(done.failure).toBeUndefined();
      expect(done.stopReason).toBe("end_turn");
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps tool calls per turn", async () => {
    const { runtime } = setup({
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: '{"query":"q"}',
    });
    let invoked = 0;
    const counted = tool("search", () => {
      invoked += 1;
      return { kind: "error", code: "x", message: "x" };
    });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime, maxToolIterations: 0 }).runTurn(
        input({ tools: [counted] }),
      ),
    );
    expect(invoked).toBe(0);
    const result = events.find((e) => e.type === "agent.tool.result")?.payload as {
      result: ToolResult;
    };
    expect(result.result).toMatchObject({ code: "tool_iteration_cap" });
  });

  it("maps a signed-out CLI to an actionable failure", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "auth-error" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()),
    );
    const error = events.find((e) => e.type === "agent.error")?.payload as {
      code: string;
      message: string;
    };
    expect(error.code).toBe("claude_code_not_authenticated");
    expect(error.message).toContain("claude auth login");
    expect(end(events).failure).toMatchObject({ model: "sonnet", backend: "claude-code" });
  });

  /** Run one turn and return its terminal failure. */
  async function failureOf(runtime: ClaudeCodeRuntime, tools: ToolHandle[] = []) {
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input({ tools })),
    );
    return end(events);
  }

  it.each([
    // The environment: an operator repairs it and the same turn then succeeds,
    // so a background queue waits for that instead of retiring the work.
    [
      "a lapsed login",
      () => setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "auth-error" }).runtime,
      "claude_code_not_authenticated",
      true,
      "provider",
    ],
    [
      "a missing CLI",
      () => {
        const dir = scratch();
        return new ClaudeCodeRuntime({
          workspaceDir: join(dir, "workspace"),
          managedSettingsDirs: [],
          env: { PATH: dir, HOME: dir },
        });
      },
      "claude_code_binary_missing",
      true,
      "provider",
    ],
    [
      "an unknown model",
      () => setup({ OMNESIS_FAKE_CLAUDE_API_ERROR: "model_not_found" }).runtime,
      "claude_code_invalid_model",
      true,
      "provider",
    ],
    [
      "a managed policy that runs commands",
      () => {
        const policyDir = scratch();
        writeFileSync(join(policyDir, "managed-settings.json"), JSON.stringify({ hooks: {} }));
        return setup({}, undefined, [policyDir]).runtime;
      },
      "claude_code_managed_policy",
      true,
      "provider",
    ],
    [
      "a CLI offering tools Omnesis did not configure",
      () => setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "foreign-tools" }).runtime,
      "claude_code_native_tool_unavailable",
      true,
      "provider",
    ],
    [
      "a usage limit",
      () => setup({ OMNESIS_FAKE_CLAUDE_API_ERROR: "rate_limit" }).runtime,
      "claude_code_usage_limited",
      true,
      "provider",
    ],
    // The payload: the same turn can never get past these.
    [
      "a prompt too long for the model",
      () =>
        setup({
          OMNESIS_FAKE_CLAUDE_API_ERROR: "invalid_request",
          OMNESIS_FAKE_CLAUDE_RESULT_TEXT: "Prompt is too long",
        }).runtime,
      "context_window_exceeded",
      false,
      "request",
    ],
    [
      "an answer past the output limit",
      () => setup({ OMNESIS_FAKE_CLAUDE_API_ERROR: "max_output_tokens" }).runtime,
      "output_truncated",
      false,
      "request",
    ],
  ] as const)("classifies %s", async (_label, runtime, code, retryable, scope) => {
    const { failure } = await failureOf(runtime(), [searchTool()]);
    expect(failure).toMatchObject({ code, retryable });
    expect(agentFailureScope(failure!)).toBe(scope);
  });

  it.each([
    [
      { OMNESIS_FAKE_CLAUDE_API_ERROR: "authentication_failed" },
      "claude_code_not_authenticated",
      true,
      "error",
    ],
    [{ OMNESIS_FAKE_CLAUDE_API_ERROR: "rate_limit" }, "claude_code_usage_limited", true, "error"],
    [{ OMNESIS_FAKE_CLAUDE_API_ERROR: "overloaded" }, "claude_code_overloaded", true, "error"],
    [
      { OMNESIS_FAKE_CLAUDE_API_ERROR: "model_not_found" },
      "claude_code_invalid_model",
      true,
      "error",
    ],
    // As the HTTP and Anthropic backends report the same failure.
    [
      { OMNESIS_FAKE_CLAUDE_API_ERROR: "max_output_tokens" },
      "output_truncated",
      false,
      "max_tokens",
    ],
    [{ OMNESIS_FAKE_CLAUDE_API_ERROR: "server_error" }, "claude_code_runtime_error", true, "error"],
    // The CLI files a prompt the model cannot take under `invalid_request`.
    [
      {
        OMNESIS_FAKE_CLAUDE_API_ERROR: "invalid_request",
        OMNESIS_FAKE_CLAUDE_RESULT_TEXT: "Prompt is too long",
      },
      "context_window_exceeded",
      false,
      "error",
    ],
    [
      { OMNESIS_FAKE_CLAUDE_RESULT_SUBTYPE: "error_max_turns" },
      "claude_code_runtime_error",
      true,
      "error",
    ],
    [
      { OMNESIS_FAKE_CLAUDE_RESULT_SUBTYPE: "error_during_execution" },
      "claude_code_runtime_error",
      true,
      "error",
    ],
    [
      {
        OMNESIS_FAKE_CLAUDE_RESULT_SUBTYPE: "error_during_execution",
        OMNESIS_FAKE_CLAUDE_RESULT_TEXT: "Prompt is too long: 210000 tokens > 200000 maximum",
      },
      "context_window_exceeded",
      false,
      "error",
    ],
    // An error the CLI recovered from does not label a later, unrelated failure.
    [
      {
        OMNESIS_FAKE_CLAUDE_EARLIER_API_ERROR: "rate_limit",
        OMNESIS_FAKE_CLAUDE_RESULT_SUBTYPE: "error_during_execution",
      },
      "claude_code_runtime_error",
      true,
      "error",
    ],
  ] as const)("maps %j to %s", async (env, code, retryable, stopReason) => {
    const terminal = await failureOf(setup(env).runtime);
    expect(terminal.stopReason).toBe(stopReason);
    expect(terminal.failure).toMatchObject({ code, retryable });
  });

  it("completes a turn that recovered from an earlier API error", async () => {
    const terminal = await failureOf(
      setup({ OMNESIS_FAKE_CLAUDE_EARLIER_API_ERROR: "max_output_tokens" }).runtime,
    );
    expect(terminal.stopReason).toBe("end_turn");
    expect(terminal.failure).toBeUndefined();
  });

  it("reports a CLI that dies mid-turn", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "exit" });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()),
    );
    expect(end(events).failure?.code).toBe("claude_code_process_exited");
  });

  it("interrupts the CLI on abort and ends the turn canceled", async () => {
    const { runtime } = setup({ OMNESIS_FAKE_CLAUDE_SCENARIO: "hang" });
    const controller = new AbortController();
    const events: AgentEvent[] = [];
    for await (const event of new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
      input(),
      controller.signal,
    )) {
      events.push(event);
      if (event.type === "agent.text.delta") controller.abort();
    }
    expect(end(events).stopReason).toBe("canceled");
  });

  it("keeps only the final answer for single-shot inference", async () => {
    const { runtime } = setup();
    const backend = new ClaudeCodeBackend({ model: "haiku", runtime, finalAnswerOnly: true });
    const events = await collect(
      backend.runTurn(
        input({ userMessage: "Classify", images: [{ url: "data:image/png;base64,AA" }] }),
      ),
    );
    expect(text(events)).toBe("Echo: Classify [1 image]");
  });

  it("leaves nothing behind in its working directory", async () => {
    const { runtime, dir } = setup();
    await collect(new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(input()));
    expect(readdirSync(join(dir, "workspace"))).toEqual([]);
  });
});

describe("Claude Code tool results within the CLI's output limits", () => {
  const PREFIX = "Tool said: ";

  function hits(query: string, count: number, snippetChars: number): ToolResult {
    return {
      kind: "search.results",
      query,
      durationMs: 9,
      results: Array.from({ length: count }, (_, i) => ({
        documentId: `doc_${i}_${query.replace(/\W/g, "_")}`,
        sourceType: "notes",
        sourceId: "notes_synthetic",
        title: `Synthetic Q4 budget note ${i}`,
        snippet: "Line item for the synthetic budget review. "
          .repeat(snippetChars / 43 + 1)
          .slice(0, snippetChars),
      })),
    };
  }

  function deliver(outcome: ToolResult) {
    return deliverCall(tool("search_many", () => outcome));
  }

  async function deliverCall(handle: ToolHandle, toolTimeoutMs?: number) {
    const { runtime } = setup({
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "budget" }),
    });
    const events = await collect(
      new ClaudeCodeBackend({ model: "sonnet", runtime, toolTimeoutMs }).runTurn(
        input({ tools: [handle] }),
      ),
    );
    expect(end(events).stopReason).toBe("end_turn");
    const said = text(events);
    expect(said.startsWith(PREFIX)).toBe(true);
    const recorded = events
      .filter((e) => e.type === "agent.tool.result")
      .map((e) => (e.payload as { result: ToolResult }).result);
    expect(recorded).toHaveLength(1);
    const errorSuffix = " (error)";
    const isError = said.endsWith(errorSuffix);
    return {
      delivered: said.slice(PREFIX.length, isError ? -errorSuffix.length : undefined),
      isError,
      recorded: recorded[0]!,
    };
  }

  function documents() {
    const reads = new CitationReads();
    const { sessionId, messageId } = input();
    const context = { sessionId, messageId };
    const port: DocumentPort = {
      async fetch(documentId, opts) {
        const focused = opts?.knowledgeFocus || opts?.focusedReferences?.(documentId)?.length;
        return {
          ref: { documentId, sourceId: "notes", sourceType: "notes" },
          document: {
            id: documentId,
            content: "Opening line.".padEnd(60_000, "x") + "Final line.",
          },
          readSnapshot: {
            documentId,
            version: "1",
            ...(focused ? { focusedAuthorities: new Map([["selector", "proof"]]) } : {}),
          },
        };
      },
    };
    const fetch = createFetchManyTool({ port, citationReads: reads });
    const annotate = createAnnotateManyTool({
      port,
      citationReads: reads,
      checkOwnerQuotes: () => true,
    });
    const cite = async (documentId: string, quote?: string) => {
      const output = await annotate.invoke({ annotations: [{ documentId, quote }] }, context);
      if (output.kind !== "annotate.batch") throw new Error("expected citations");
      return output.items[0];
    };
    return { reads, fetch, annotate, context, cite };
  }

  const echoModes = [
    "complete",
    "text",
    "missing",
    "truncated",
    "error",
    "compacted",
    "unlinked",
    "retry",
    "same-request",
    "no-request-id",
  ];
  function echoOptions(mode: string) {
    return {
      OMNESIS_FAKE_CLAUDE_SCENARIO: "tool",
      OMNESIS_FAKE_CLAUDE_TOOL_ECHO: mode,
      ...(mode === "same-request" ? { OMNESIS_FAKE_CLAUDE_MESSAGE_ID: "msg_shared" } : {}),
      ...(mode === "no-request-id" ? { OMNESIS_FAKE_CLAUDE_MESSAGE_ID: "" } : {}),
    };
  }

  it.each(echoModes)(
    "requires an acknowledged read from a prior model request to cite a survey result (%s)",
    async (mode) => {
      const { reads, fetch, annotate, context } = documents();
      expect(reads.requireSurveyReads(context, ["candidate"])).toBe(true);
      const { runtime } = setup({
        ...echoOptions(mode),
        OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({
          documents: [{ documentId: "candidate", maxContentChars: 24 }],
        }),
        OMNESIS_FAKE_CLAUDE_CITATIONS: JSON.stringify({
          annotations: [
            { documentId: "candidate", quote: "Opening line." },
            { documentId: "ordinary", quote: "Opening line." },
            { documentId: "ordinary", quote: "Never written." },
          ],
        }),
      });
      const events = await collect(
        new ClaudeCodeBackend({ model: "sonnet", runtime }).runTurn(
          input({ tools: [fetch, annotate], caller: { kind: "operator" } }),
        ),
      );
      expect(end(events).stopReason).toBe("end_turn");
      const batches = events.flatMap((event) =>
        event.type === "agent.tool.result" && event.payload.result.kind === "annotate.batch"
          ? [event.payload.result.items]
          : [],
      );
      const denied = { kind: "error", code: "citation_read_required" };
      const ordinary = { kind: "annotate.recorded", documentId: "ordinary" };
      const delivered = mode === "complete" || mode === "text";
      // The CLI can finish a fetch and echo it before dispatching another
      // block of the same model response. The second attempt is a new request.
      expect(batches).toMatchObject([
        [denied, ordinary, denied],
        [
          delivered ? { kind: "annotate.recorded", documentId: "candidate" } : denied,
          ordinary,
          denied,
        ],
      ]);
      expect(reads.snapshot(context)).toHaveLength(delivered ? 1 : 0);
    },
  );

  it.each([...echoModes, "cancel"])(
    "withholds structured receipts until a new request after an intact echo (%s)",
    async (mode) => {
      const controller = new AbortController();
      const committed: string[] = [];
      const observed: string[][] = [];
      const read = asyncTool("knowledge_reference", async (_, ctx) => {
        const data = { text: "Fictional rigging report" };
        const delivery = ctx.structuredReadDelivery!;
        delivery.stage(data, () => committed.push("first"));
        delivery.stage({ ...data }, () => committed.push("other packet"));
        delivery.stage(data, () => committed.push("second"));
        return { kind: "structured", resultType: "knowledge_reference", data };
      });
      // The fake CLI calls this handle once as a sibling of the read, then
      // again on its next response. Inspect the actual authority at dispatch.
      const observe = tool("annotate_many", () => {
        observed.push([...committed]);
        if (mode === "cancel") controller.abort();
        return { kind: "annotate.batch", items: [] };
      });
      const { runtime } = setup({
        ...echoOptions(mode),
        OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "rigging" }),
        OMNESIS_FAKE_CLAUDE_CITATIONS: JSON.stringify({ query: "verify" }),
      });
      const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
      const events = await collect(
        backend.runTurn(input({ tools: [read, observe] }), controller.signal),
      );
      const accepted = mode === "complete" || mode === "text" ? ["first", "second"] : [];
      expect(end(events).stopReason).toBe(mode === "cancel" ? "canceled" : "end_turn");
      expect(observed).toEqual(mode === "cancel" ? [[]] : [[], accepted]);
      expect(committed).toEqual(accepted);
    },
  );

  it("stops the turn without forwarding a failed receipt callback's private details", async () => {
    const { runtime } = setup({
      ...echoOptions("complete"),
      OMNESIS_FAKE_CLAUDE_TOOL_ARGS: JSON.stringify({ query: "rigging" }),
    });
    const remaining = vi.fn();
    const read = asyncTool("knowledge_reference", async (_, ctx) => {
      const data = { text: "Rigging report" };
      ctx.structuredReadDelivery!.stage(data, () => {
        throw new Error("private receipt detail");
      });
      ctx.structuredReadDelivery!.stage(data, remaining);
      return { kind: "structured", resultType: "knowledge_reference", data };
    });
    const backend = new ClaudeCodeBackend({ model: "sonnet", runtime });
    const events = await collect(backend.runTurn(input({ tools: [read] })));
    expect(end(events)).toMatchObject({
      stopReason: "error",
      failure: { code: "claude_code_runtime_error" },
    });
    expect(JSON.stringify(events)).not.toContain("private receipt detail");
    expect(remaining).not.toHaveBeenCalled();
  });

  it.each(["complete", "cut", "replaced", "timeout"])(
    "commits structured reads only for the exact packet delivered intact (%s)",
    async (mode) => {
      const commit = vi.fn();
      const data = { text: "start".padEnd(mode === "cut" ? 50_000 : 20, "x") + "final line" };
      const { delivered, recorded } = await deliverCall(
        asyncTool("knowledge_reference", async (_, ctx) => {
          expect(ctx.structuredReadDelivery?.maxCharacters).toBe(
            CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS,
          );
          ctx.structuredReadDelivery!.stage(data, commit);
          expect(commit).not.toHaveBeenCalled();
          const signal = ctx.abortSignal!;
          if (mode === "timeout" && !signal.aborted)
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          return {
            kind: "structured",
            resultType: "knowledge_reference",
            data: mode === "replaced" ? { ...data } : data,
          };
        }),
        mode === "timeout" ? 5 : undefined,
      );
      expect(recorded).toMatchObject({ kind: "structured", data });
      expect(delivered.includes("final line")).toBe(mode !== "cut");
      expect(commit).toHaveBeenCalledTimes(mode === "complete" ? 1 : 0);
    },
  );

  it("a cut focused read grants no proof, even with the complete document in the timeline", async () => {
    const { reads, fetch, context, cite } = documents();
    const { delivered, recorded } = await deliverCall(
      asyncTool("knowledge_fetch", (_, ctx) =>
        fetch.invoke(
          { documents: [{ documentId: "page" }] },
          { ...ctx, knowledgeFocus: { question: "Opening line?" } },
        ),
      ),
    );
    expect(delivered).toContain("Opening line.");
    expect(delivered).not.toContain("Final line.");
    expect(JSON.stringify(recorded)).toContain("Final line.");
    expect(reads.snapshot(context)).toEqual([]);
    expect(reads.focusedReferences(context)?.("page")).toEqual([]);
    expect(await cite("page")).toMatchObject({ code: "citation_read_required" });
    // Paging can recover the first passage without approving the rest.
    await fetch.invoke({ documents: [{ documentId: "page", maxContentChars: 20 }] }, context);
    expect(await cite("page", "Opening line.")).toMatchObject({ kind: "annotate.recorded" });
    expect(await cite("page", "Final line.")).toMatchObject({ code: "citation_read_required" });
  });

  it("commits only delivered recall positions, even with repeated ids and a second authorization gate", async () => {
    const { reads, fetch, context, cite } = documents();
    const { recorded, delivered } = await deliverCall(
      asyncTool("knowledge_recall", async (_, ctx) => {
        const allowed: Array<() => void> = [];
        const result = await fetch.invoke(
          {
            documents: [
              { documentId: "original", maxContentChars: 30_000 },
              { documentId: "original", contentOffset: 30_000 },
              { documentId: "other", maxContentChars: 12 },
            ],
          },
          {
            ...ctx,
            recallSnippets: new Map(),
            deliverRecallRead: (commit) => allowed.push(commit),
          },
        );
        // The recall parent reserves the entire batch before releasing its
        // callbacks. Without the reservation, no delivery is ever checked.
        expect(reads.requireSurveyReads(ctx, ["original", "other"])).toBe(true);
        for (const commit of allowed.reverse()) commit();
        expect(reads.snapshot(context)).toEqual([]);
        return result;
      }),
    );
    expect(recorded).toMatchObject({
      items: [
        { kind: "document" },
        { code: "result_too_large", retryDocumentId: "original" },
        { code: "result_too_large", retryDocumentId: "other" },
      ],
    });
    expect(delivered).toContain("fetch_many");
    expect(delivered).toContain("retryDocumentId");
    expect(delivered).not.toContain("documents from position");
    expect(reads.snapshot(context)).toMatchObject([
      { documentId: "original", full: false, spans: [{ offset: 0, length: 30_000 }] },
    ]);
    expect(await cite("original", "Opening line.")).toMatchObject({ kind: "annotate.recorded" });
    expect(await cite("original", "Final line.")).toMatchObject({ code: "citation_read_required" });
    expect(await cite("other", "Opening")).toMatchObject({ code: "citation_read_required" });
  });

  it("recovers a recall by id when even the first item did not fit", async () => {
    const { reads, fetch, context } = documents();
    const { delivered } = await deliverCall(
      asyncTool("knowledge_recall", (_, ctx) =>
        fetch.invoke(
          { documents: [{ documentId: "original" }] },
          { ...ctx, recallSnippets: new Map() },
        ),
      ),
    );
    expect(delivered).toContain("fetch_many");
    expect(JSON.parse(delivered)).toMatchObject({
      items: [{ code: "result_too_large", retryDocumentId: "original" }],
    });
    expect(delivered).not.toContain("fewer documents per call");
    expect(reads.snapshot(context)).toEqual([]);
  });

  it.each([false, true])(
    "checks cancellation after a focused read is staged (timeout %s)",
    async (expire) => {
      const { reads, fetch, context, cite } = documents();
      const { recorded } = await deliverCall(
        asyncTool("knowledge_fetch", async (_, ctx) => {
          const result = await fetch.invoke(
            { documents: [{ documentId: "page", maxContentChars: 20 }] },
            { ...ctx, knowledgeFocus: { question: "Opening line?" } },
          );
          const signal = ctx.abortSignal!;
          if (expire && !signal.aborted)
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          return result;
        }),
        expire ? 5 : undefined,
      );
      expect(recorded).toMatchObject({ items: [{ kind: "document" }] });
      expect(reads.focusedReferences(context)?.("page")).toEqual(expire ? [] : ["selector"]);
      expect(await cite("page", "Opening line.")).toMatchObject(
        expire ? { code: "citation_read_required" } : { kind: "annotate.recorded" },
      );
    },
  );

  it("hands a normal-size result to the model unchanged", async () => {
    const outcome = {
      kind: "search.batch",
      items: [hits("q1", 3, 120), { kind: "error", code: "synthetic", message: "no index" }],
    } as ToolResult;
    const { delivered, isError, recorded } = await deliver(outcome);
    expect(delivered).toBe(JSON.stringify(outcome));
    expect(recorded).toEqual(outcome);
    expect(isError).toBe(false);
  });

  it("drops whole trailing batch items so a search_many result stays under the limits", async () => {
    const items = Array.from({ length: 16 }, (_, i) => hits(`synthetic query ${i}`, 8, 450));
    const outcome = { kind: "search.batch", items } as ToolResult;
    expect(JSON.stringify(outcome).length).toBeGreaterThan(60_000);

    const { delivered, isError, recorded } = await deliver(outcome);
    expect(delivered.length).toBeLessThanOrEqual(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS);
    expect(isError).toBe(false);

    const parsed = JSON.parse(delivered) as Extract<ToolResult, { kind: "search.batch" }>;
    expect(parsed).toEqual(recorded);
    expect(parsed.items).toHaveLength(16);
    const kept = parsed.items.findIndex((item) => item.kind === "error");
    expect(kept).toBeGreaterThan(0);
    expect(parsed.items.slice(0, kept)).toEqual(items.slice(0, kept));
    for (const item of parsed.items.slice(kept)) {
      expect(item).toMatchObject({ kind: "error", code: "result_too_large" });
      expect((item as { message: string }).message).toContain(
        `only the first ${kept} of 16 queries came back`,
      );
    }
  });

  it("budgets 45,000 characters, under both of the CLI's limits", () => {
    expect(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS).toBe(45_000);
    expect(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS).toBeLessThan(CLAUDE_CODE_TOOL_RESULT_FILE_CHARS);
  });

  it("hands over a result of exactly the budget unchanged", async () => {
    const base = { kind: "error", code: "synthetic", message: "" } as const;
    const outcome = {
      ...base,
      message: "x".repeat(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS - JSON.stringify(base).length),
    } as ToolResult;
    expect(JSON.stringify(outcome)).toHaveLength(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS);

    const { delivered, recorded } = await deliver(outcome);
    expect(delivered).toBe(JSON.stringify(outcome));
    expect(recorded).toEqual(outcome);
  });

  it("marks only a call that failed as a whole as an error", async () => {
    const failed = { kind: "error", code: "synthetic", message: "index unavailable" } as ToolResult;
    expect((await deliver(failed)).isError).toBe(true);
  });

  it("cuts an oversized result that is not a batch, with a truncation note", async () => {
    const outcome = hits("synthetic marathon entry form", 160, 450);
    expect(JSON.stringify(outcome).length).toBeGreaterThan(CLAUDE_CODE_TOOL_RESULT_FILE_CHARS);

    const { delivered, isError, recorded } = await deliver(outcome);
    expect(delivered.length).toBeLessThanOrEqual(CLAUDE_CODE_TOOL_RESULT_BUDGET_CHARS);
    expect(isError).toBe(false);
    const cut = delivered.indexOf("\n…\n");
    expect(JSON.stringify(outcome).startsWith(delivered.slice(0, cut))).toBe(true);
    expect(JSON.parse(delivered.slice(cut + 3))).toMatchObject({
      truncated: { returnedCharacters: cut, totalCharacters: JSON.stringify(outcome).length },
    });
    expect(recorded).toEqual(outcome);
  });
});
