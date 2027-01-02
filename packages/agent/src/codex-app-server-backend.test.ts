// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  writeFileSync,
  existsSync,
  readFileSync,
  rmSync,
  mkdtempSync,
  realpathSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { inspectWindowsPrivatePathSync, type AgentEvent, type ToolResult } from "@omnesis/core";
import { searchModelContextResult } from "./test-fixtures/search-model-context.js";
import { CitationReads } from "./tools/citation-reads.js";
import { createFetchManyTool } from "./tools/fetch-many.js";
import { createAnnotateManyTool } from "./tools/annotate-many.js";
import { createSearchManyTool } from "./tools/search-many.js";
import { AgentSession } from "./session.js";
import { CodexReadDeliveries } from "./codex-app-server-reads.js";

import {
  CodexAppServerBackend,
  CodexAppServerRuntime,
  MANAGED_CODEX_PACKAGE,
  MANAGED_CODEX_PACKAGE_VERSION,
  convertToolsToCodexDynamicTools,
  buildCodexEnv,
  assertSupportedCodexRuntime,
  isSupportedCodexCliVersion,
  parseCodexCliVersion,
  parseCodexContextInputTokens,
  parseCodexContextWindowTokens,
  parseCodexUsage,
  resolveCodexRuntimeCommand,
} from "./codex-app-server-backend.js";
import { renderTranscriptUserInput } from "./transcript-user-input.js";
import { setActivityMarker } from "./activity.js";
import { dispatchContext } from "./backend.js";
import type { ChatMessage, ToolHandle, TurnInput } from "./backend.js";

const fakeCodexPath = fileURLToPath(
  new URL("./test-fixtures/fake-codex-app-server.mjs", import.meta.url),
);

function fakeToolHandle(name: string, fn: (args: unknown) => ToolResult): ToolHandle {
  return {
    name,
    description: `synthetic ${name}`,
    schema: z.object({
      query: z.string().optional(),
      limit: z.number().optional(),
    }),
    invoke(args) {
      return Promise.resolve(fn(args));
    },
    summarize(args) {
      return JSON.stringify(args);
    },
  };
}

const baseInput = (overrides: Partial<TurnInput> = {}): TurnInput => ({
  sessionId: "session_synthetic",
  messageId: "message_synthetic",
  history: [],
  userMessage: "Find the synthetic budget review.",
  tools: [],
  systemPrompt: "You are the Omnesis agent. Use Omnesis tools only.",
  ...overrides,
});

async function collect(it: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const ev of it) events.push(ev);
  return events;
}

function makeBackend(opts: {
  codexHome: string;
  workspaceDir?: string;
  logPath: string;
  scenario?: string;
  requestedTool?: string;
  version?: string;
  reasoningEffort?: string;
  turnIdleTimeoutMs?: number;
}): CodexAppServerBackend {
  return new CodexAppServerBackend({
    model: "gpt-5.4",
    reasoningEffort: opts.reasoningEffort,
    codexHome: opts.codexHome,
    workspaceDir: opts.workspaceDir,
    command: process.execPath,
    args: [fakeCodexPath],
    versionArgs: [fakeCodexPath, "--version"],
    startupTimeoutMs: 2_000,
    requestTimeoutMs: 2_000,
    turnIdleTimeoutMs: opts.turnIdleTimeoutMs,
    toolTimeoutMs: 2_000,
    maxToolIterations: 4,
    env: {
      ...process.env,
      OMNESIS_FAKE_CODEX_LOG: opts.logPath,
      OMNESIS_FAKE_CODEX_SCENARIO: opts.scenario ?? "tool",
      ...(opts.workspaceDir ? { OMNESIS_FAKE_CODEX_WORKSPACE: opts.workspaceDir } : {}),
      ...(opts.version ? { OMNESIS_FAKE_CODEX_VERSION: opts.version } : {}),
      ...(opts.requestedTool ? { OMNESIS_FAKE_CODEX_TOOL: opts.requestedTool } : {}),
      OPENAI_API_KEY: "must-not-leak",
      CODEX_API_KEY: "must-not-leak",
      ANTHROPIC_API_KEY: "must-not-leak",
      OMNESIS_PRIVATE_TOKEN: "must-not-leak",
    },
  });
}

function readLog(path: string): Array<{ event: string; payload: unknown }> {
  const text = readFileSync(path, "utf8");
  // The fixture can still be appending a record; only its newline commits it.
  const end = text.lastIndexOf("\n");
  if (end < 0) return [];
  return text
    .slice(0, end)
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string; payload: unknown });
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

async function waitForLog(
  path: string,
  predicate: (logs: Array<{ event: string; payload: unknown }>) => boolean,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (existsSync(path) && predicate(readLog(path))) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for fake Codex log ${path}`);
}

describe("fake Codex log framing", () => {
  it("does not publish a record before its terminating newline", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-log-frame-"));
    const path = join(dir, "events.jsonl");
    try {
      writeFileSync(path, "");
      expect(readLog(path)).toEqual([]);
      appendFileSync(path, JSON.stringify({ event: "startup", payload: null }));
      expect(readLog(path)).toEqual([]);
      appendFileSync(path, "\n");
      expect(readLog(path)).toEqual([{ event: "startup", payload: null }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads complete records while an append ends inside a UTF-8 character", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-log-tail-"));
    const path = join(dir, "events.jsonl");
    const prefix = { event: "turn_start", payload: { turn: 1 } };
    const next = { event: "client_message", payload: "invented compass 🧭" };
    const bytes = Buffer.from(`${JSON.stringify(next)}\n`);
    const split = bytes.indexOf(Buffer.from("🧭")) + 2;
    try {
      writeFileSync(path, `${JSON.stringify(prefix)}\n`);
      appendFileSync(path, bytes.subarray(0, split));
      expect(readLog(path)).toEqual([prefix]);
      appendFileSync(path, bytes.subarray(split));
      expect(readLog(path)).toEqual([prefix, next]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects malformed newline-terminated records", () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-log-invalid-"));
    const path = join(dir, "events.jsonl");
    try {
      writeFileSync(path, `${JSON.stringify({ event: "turn_start", payload: null })}\n{broken}\n`);
      expect(() => readLog(path)).toThrow(SyntaxError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Codex JavaScript executable portability", () => {
  it("retains a deferred undefined streaming join failure across probes, turns and disposal", async () => {
    const { EventEmitter } = await import("node:events"),
      { PassThrough } = await import("node:stream");
    const core = await import("@omnesis/core"),
      privateState = await import("./codex-private-state.js");
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-undefined-join-"));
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
        if (request.id !== undefined)
          child.stdout.write(
            JSON.stringify({
              id: request.id,
              result: request.method === "model/list" ? { data: [] } : {},
            }) + "\n",
          );
      }
    });
    const spawn = vi
      .spyOn(core, "spawnWindowsJob")
      .mockReturnValue(child as unknown as ReturnType<typeof core.spawnWindowsJob>);
    const execute = vi
      .spyOn(core, "execWindowsJob")
      .mockResolvedValue({ stdout: `codex-cli ${MANAGED_CODEX_PACKAGE_VERSION}`, stderr: "" });
    vi.spyOn(core, "atomicWriteFile").mockResolvedValue();
    vi.spyOn(privateState, "prepareCodexPrivateState").mockResolvedValue();
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const runtime = new CodexAppServerRuntime({
      commandInfo: { source: "override", command: process.execPath },
      codexHome: dir,
    });
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      await expect(runtime.listModels()).resolves.toEqual([]);
      child.exitCode = 0;
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
      refuseJoin(undefined);
      await vi.waitFor(async () => {
        await expect(runtime.resolveCommandInfo()).rejects.toThrow(/cleanup/u);
      });
      await expect(runtime.probeRuntime()).rejects.toThrow(/cleanup/u);
      await expect(runtime.listModels()).rejects.toThrow(/cleanup/u);
      const events = await collect(
        runtime.runTurn({
          input: baseInput(),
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
      const disposal = runtime.dispose();
      await expect(disposal).rejects.toMatchObject({ cleanupFailure: expect.any(Error) });
      expect(runtime.dispose()).toBe(disposal);
      await expect(runtime.dispose()).rejects.toThrow(/cleanup/u);
      expect(spawn).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      refuseJoin(undefined);
      await runtime.dispose().catch(() => {});
      Object.defineProperty(process, "platform", platform);
      vi.restoreAllMocks();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retains an explicit unjoined compatibility probe and refuses subsequent probes or disposal success", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-probe-unjoined-"));
    const core = await import("@omnesis/core");
    const failure = Object.assign(new Error("invented version failure"), {
      code: "EACCES",
      cleanupFailure: new Error("invented missing join"),
    });
    const execute = vi.spyOn(core, "execWindowsJob").mockRejectedValue(failure);
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const runtime = new CodexAppServerRuntime({
      commandInfo: { source: "override", command: process.execPath },
      codexHome: dir,
    });
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      await expect(assertSupportedCodexRuntime({ command: process.execPath })).rejects.toBe(
        failure,
      );
      await expect(runtime.probeRuntime()).rejects.toBe(failure);
      await expect(runtime.probeRuntime()).rejects.toMatchObject({ cleanupFailure: failure });
      await expect(runtime.resolveCommandInfo()).rejects.toThrow(/cleanup/u);
      await expect(runtime.listModels()).rejects.toThrow(/cleanup/u);
      const disposal = runtime.dispose();
      await expect(disposal).rejects.toMatchObject({ cleanupFailure: failure });
      expect(runtime.dispose()).toBe(disposal);
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(process, "platform", platform);
      vi.restoreAllMocks();
      await runtime.dispose().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === "win32").each(["starting", "ready"] as const)(
    "retains cleanup uncertainty across repeated disposal and blocks runtime reuse (%s)",
    async (phase) => {
      const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-unjoined-"));
      const command = join(dir, "owned-crash-wrapper.mjs");
      const trigger = join(dir, "crash-helper");
      const started = join(dir, "wrapper-started");
      const crashed = join(dir, "helper-crash-requested");
      writeFileSync(
        command,
        `
import {spawn} from 'node:child_process';
import {existsSync,writeFileSync} from 'node:fs';
if(process.argv.includes('--version') || ${JSON.stringify(phase === "ready")}) {
  const child=spawn(process.execPath,[${JSON.stringify(fakeCodexPath)},...process.argv.slice(2)],{stdio:'inherit'});
  child.once('exit',code=>process.exit(code??1));
} else process.stdin.resume();
if(!process.argv.includes('--version')) writeFileSync(${JSON.stringify(started)},'ready');
if(!process.argv.includes('--version')) setInterval(()=>{
  if(existsSync(${JSON.stringify(trigger)})) {
    writeFileSync(${JSON.stringify(crashed)},'requested');
    process.kill(process.ppid,'SIGKILL');
  }
},10);
`,
      );
      const runtime = new CodexAppServerRuntime({
        command,
        codexHome: join(dir, "home"),
        env: process.env,
      });
      try {
        const models = runtime.listModels();
        void models.catch(() => {});
        if (phase === "ready") await models;
        else await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 30_000 });
        const disposal = phase === "starting" ? runtime.dispose() : undefined;
        void disposal?.catch(() => {});
        writeFileSync(trigger, "invented owned helper crash");
        await vi.waitFor(() => expect(existsSync(crashed)).toBe(true), { timeout: 10_000 });
        const closed = disposal ?? runtime.dispose();
        await expect(closed).rejects.toThrow(/completion|cleanup|connection/u);
        expect(runtime.dispose()).toBe(closed);
        if (phase === "starting") await expect(models).rejects.toThrow();
        await expect(runtime.listModels()).rejects.toThrow(/cleanup/u);
        await expect(runtime.resolveCommandInfo()).rejects.toThrow(/cleanup/u);
        await expect(runtime.probeRuntime()).rejects.toThrow(/cleanup/u);
      } finally {
        await runtime.dispose().catch(() => {});
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it.each(process.platform === "win32" ? [false, true] : [false])(
    "disposes the app-server behind a JavaScript wrapper (wrapperExits=%s)",
    async (wrapperExits) => {
      const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-wrapper-"));
      const command = join(dir, "codex wrapper.mjs");
      const logPath = join(dir, "events.jsonl");
      const wrapperPidPath = join(dir, "wrapper.pid");
      writeFileSync(
        command,
        `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
if (!process.argv.includes('--version')) writeFileSync(${JSON.stringify(wrapperPidPath)}, String(process.pid));
const child = spawn(process.execPath, [${JSON.stringify(fakeCodexPath)}, ...process.argv.slice(2)], { detached: ${wrapperExits}, stdio: 'inherit' });
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 1));
if (${wrapperExits} && !process.argv.includes('--version')) child.once('spawn', () => { child.unref(); process.exit(0); });
`,
        { mode: 0o700 },
      );
      const runtime = new CodexAppServerRuntime({
        command,
        codexHome: join(dir, "home"),
        env: { ...process.env, OMNESIS_FAKE_CODEX_LOG: logPath },
      });
      let childPid: number | undefined;
      try {
        await runtime.listModels();
        childPid = firstPayload<{ pid: number }>(readLog(logPath), "startup").pid;
        if (wrapperExits) {
          const wrapperPid = Number(readFileSync(wrapperPidPath, "utf8"));
          await vi.waitFor(() => expect(() => process.kill(wrapperPid, 0)).toThrow());
        }
        await runtime.dispose();
        expect(() => process.kill(childPid!, 0)).toThrow();
      } finally {
        await runtime.dispose();
        if (childPid !== undefined) {
          try {
            process.kill(childPid, "SIGKILL");
          } catch {
            /* already exited */
          }
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("probes and starts a JavaScript app-server entry without a shell wrapper", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-js-"));
    const command = join(dir, "codex entry & $().mjs");
    copyFileSync(fakeCodexPath, command);
    chmodSync(command, 0o700);
    const runtime = new CodexAppServerRuntime({
      command,
      codexHome: join(dir, "home"),
      workspaceDir: join(dir, "workspace"),
      env: process.env,
    });
    try {
      await expect(runtime.probeRuntime()).resolves.toMatchObject({ command, version: "0.142.4" });
      await expect(runtime.listModels()).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ model: "gpt-example-frontier" })]),
      );
    } finally {
      await runtime.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves case-insensitive Windows host variables while excluding credentials", () => {
    expect(
      buildCodexEnv(
        {
          Path: "synthetic path",
          SYSTEMROOT: "synthetic root",
          Temp: "synthetic temp",
          OPENAI_API_KEY: "must-not-leak",
          codex_home: "wrong home",
        },
        "private home",
        "win32",
      ),
    ).toEqual({
      CODEX_HOME: "private home",
      PATH: "synthetic path",
      SystemRoot: "synthetic root",
      TEMP: "synthetic temp",
    });
  });
});

describe("parseCodexUsage", () => {
  it("reports the whole turn from the thread total, not the final request", () => {
    expect(
      parseCodexUsage({
        total: { inputTokens: 25_696, outputTokens: 900, cachedInputTokens: 25_344 },
        last: { inputTokens: 9_000, outputTokens: 120, cachedInputTokens: 8_900 },
      }),
    ).toEqual({ inputTokens: 352, outputTokens: 900, cacheReadTokens: 25_344 });
  });

  it("splits cached input out of inputTokens so the two never double count", () => {
    const usage = parseCodexUsage({
      total: { inputTokens: 1_000, outputTokens: 10, cachedInputTokens: 600 },
    });
    expect(usage).toEqual({ inputTokens: 400, outputTokens: 10, cacheReadTokens: 600 });
    expect((usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0)).toBe(1_000);
  });

  it("falls back to the last request when a server omits the total", () => {
    expect(
      parseCodexUsage({ last: { inputTokens: 12, outputTokens: 7, cachedInputTokens: 2 } }),
    ).toEqual({ inputTokens: 10, outputTokens: 7, cacheReadTokens: 2 });
  });

  it("reports only the counts the server gave", () => {
    expect(parseCodexUsage({ total: { inputTokens: 50, outputTokens: 5 } })).toEqual({
      inputTokens: 50,
      outputTokens: 5,
    });
    expect(parseCodexUsage(undefined)).toEqual({});
    expect(parseCodexUsage({ total: "garbage" })).toEqual({});
  });

  it("reads the context size off the latest request, cached input included", () => {
    const tokenUsage = {
      total: { inputTokens: 25_696, outputTokens: 900, cachedInputTokens: 25_344 },
      last: { inputTokens: 9_000, outputTokens: 120, cachedInputTokens: 8_900 },
    };
    expect(parseCodexContextInputTokens(tokenUsage)).toBe(9_000);
    expect(parseCodexContextInputTokens({ total: tokenUsage.total })).toBe(25_696);
    expect(parseCodexContextInputTokens(undefined)).toBeUndefined();
  });

  it("reads the model context window only when Codex reports a positive one", () => {
    expect(parseCodexContextWindowTokens({ modelContextWindow: 258_400 })).toBe(258_400);
    expect(parseCodexContextWindowTokens({ modelContextWindow: null })).toBeUndefined();
    expect(parseCodexContextWindowTokens({ modelContextWindow: 0 })).toBeUndefined();
    expect(parseCodexContextWindowTokens(undefined)).toBeUndefined();
  });
});

describe("CodexAppServerBackend", () => {
  it.each(["current", "revoked", "rechecked", "edited"] as const)(
    "checks private context again after thread initialization (%s)",
    async (change) => {
      const allowed = change === "current" || change === "rechecked";
      let checked = false;
      const revalidate = async () => {
        checked = true;
        return change === "revoked" ? undefined : () => true;
      };
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-dispatch-")));
      const logPath = join(dir, "fake-codex.jsonl");
      const backend = makeBackend({ codexHome: join(dir, "home"), logPath, scenario: "no-tool" });
      let current = false;
      const onDispatch = vi.fn();
      const refresh = vi.fn(async () => {
        await Promise.resolve();
        current = true;
      });
      try {
        const events = await collect(
          backend.runTurn(
            baseInput({
              userMessage: "stale question",
              systemPrompt: "stale instructions",
              [dispatchContext]: {
                refresh,
                read: () => ({
                  systemPrompt: current ? "active instructions" : "stale instructions",
                  userMessage: checked && change === "edited" ? "edited task" : "fresh question",
                }),
                guardStart: () =>
                  Object.assign(() => change === "current", { onDispatch, revalidate }),
              },
            }),
          ),
        );
        const wire = readLog(logPath);
        expect(refresh).toHaveBeenCalledOnce();
        expect(
          firstPayload<{ params: { developerInstructions: string } }>(wire, "thread_start").params
            .developerInstructions,
        ).toBe("active instructions");
        expect(JSON.stringify(wire)).not.toMatch(
          /stale question|stale instructions|dispatchContext|guardStart/,
        );
        expect(wire.some((e) => e.event === "turn_start")).toBe(allowed);
        expect(onDispatch).toHaveBeenCalledTimes(Number(allowed));
        expect(JSON.stringify(wire).includes("fresh question")).toBe(allowed);
        expect(events.at(-1)?.payload).toMatchObject({
          stopReason: allowed ? "end_turn" : "canceled",
        });
      } finally {
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
  it("cancels before starting a thread if the owner stops a binding retry", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-cancel-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome: join(dir, "home"), logPath, scenario: "no-tool" });
    const controller = new AbortController();
    const retryBinding = vi.fn(async () => controller.abort());
    try {
      const events = await collect(
        backend.runTurn(
          baseInput({
            [dispatchContext]: {
              read: () => ({ systemPrompt: "active", userMessage: "question" }),
              guardStart: () => Object.assign(() => false, { retryBinding }),
            },
          }),
          controller.signal,
        ),
      );
      expect(retryBinding).toHaveBeenCalledOnce();
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
      expect(events.some((e) => e.type === "agent.error")).toBe(false);
      const rows = existsSync(logPath) ? readLog(logPath) : [];
      expect(rows.map((row) => row.event)).not.toContain("thread_start");
      expect(rows.map((row) => row.event)).not.toContain("turn_start");
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns an actionable refusal to Codex until a separate search follows recall", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-recall-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath,
      scenario: "recall-check",
    });
    const citationReads = new CitationReads();
    const ref = { documentId: "chart", sourceId: "studio", sourceType: "fixture" };
    const port = {
      requiresCitationRead: true,
      async fetch(documentId: string) {
        return {
          ref,
          document: { id: documentId, content: "Indigo" },
          readSnapshot: { documentId, version: "v1", sourceRevision: "r1" },
        };
      },
    };
    const open = createFetchManyTool({ port, citationReads });
    const recall: ToolHandle = {
      name: "knowledge_recall",
      schema: z.object({ question: z.string() }),
      description: "Open the colour chart",
      invoke: (_, ctx) => open.invoke({ documents: [{ documentId: "chart" }] }, ctx),
    };
    const searchRecords = vi.fn(async ({ query }: { query: string }) => ({
      query,
      durationMs: 1,
      results: [ref],
    }));
    const search = createSearchManyTool({ port: { search: searchRecords } });
    const session = new AgentSession({
      sessionId: "test",
      backend,
      tools: [recall, search, createAnnotateManyTool({ port, citationReads })],
      caller: { kind: "operator" },
      systemPrompt: "Read the chart.",
    });
    const events: AgentEvent[] = [];
    session.subscribe((event) => events.push(event));
    try {
      await session.send("Which pigment?", { recallSources: ["pages", "loops"] }).completion;
      const results = events.flatMap((event) =>
        event.type === "agent.tool.result" ? [event.payload.result] : [],
      );
      expect(results).toMatchObject([
        { kind: "document.batch" },
        { kind: "error", code: "original_search_required" },
        { kind: "search.batch", items: [{ kind: "search.results" }] },
        { kind: "annotate.batch", items: [{ kind: "annotate.recorded", quote: "Indigo" }] },
      ]);
      const wire = readLog(logPath).filter((e) => e.event === "tool_call_response");
      expect(JSON.stringify(wire[1]?.payload)).toContain("search_many");
      expect(searchRecords.mock.calls.map(([input]) => input)).toMatchObject([
        { query: "pigment chart", omitKnowledge: true },
      ]);
      expect(events.filter((event) => event.type === "agent.citations.update")).toHaveLength(1);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    "intact",
    "omitted",
    "cut",
    "foreign",
    "failed",
    "wrong-tool",
    "no-echo",
    "no-usage",
    "last-only",
    "duplicate-usage",
    "canceled",
    "oversized",
    "serialization",
  ] as const)(
    "confirms only complete dynamic reads after a Codex response boundary (%s)",
    async (variant) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-proof-")));
      const logPath = join(dir, "fake-codex.jsonl");
      const backend = makeBackend({
        codexHome: join(dir, "home"),
        logPath,
        scenario: "proof-" + variant,
      });
      const citationReads = new CitationReads();
      const port = {
        requiresCitationRead: true,
        async fetch(documentId: string) {
          const content =
            documentId === "map"
              ? "Rose".repeat(5000)
              : variant === "oversized"
                ? "Indigo".repeat(3000)
                : variant === "intact"
                  ? "Indigo" + "星".repeat(11_500)
                  : "Indigo";
          return {
            ref: { documentId, sourceId: "studio", sourceType: "fixture" },
            document: {
              id: documentId,
              content,
              ...(variant === "serialization" ? { metadata: { bad: 1n } } : {}),
            },
            readSnapshot: { documentId, version: "v1", sourceRevision: "r1" },
          };
        },
      };
      const input = baseInput({
        tools: [
          createFetchManyTool({ port, citationReads }),
          createAnnotateManyTool({ port, citationReads }),
        ],
      });
      try {
        const events = await collect(backend.runTurn(input));
        const results = events.flatMap((event) =>
          event.type === "agent.tool.result" ? [event.payload.result] : [],
        );
        const granted = variant === "intact" || variant === "omitted";
        if (variant === "intact") {
          const wire = readLog(logPath);
          expect(firstPayload(wire, "thread_start")).toMatchObject({
            params: { config: { tool_output_token_limit: 10_000 } },
          });
          const reply = firstPayload<{ result: { contentItems: { text: string }[] } }>(
            wire,
            "tool_call_response",
          );
          expect(reply.result.contentItems[0]!.text).toContain("星".repeat(11_500));
        }
        expect(citationReads.deliveredSourceRevision(input, "chart")).toBe(
          granted ? "r1" : undefined,
        );
        expect(citationReads.deliveredSourceRevision(input, "map")).toBeUndefined();
        expect(events.at(-1)?.payload).toMatchObject({
          stopReason: variant === "canceled" ? "canceled" : "end_turn",
        });
        if (variant === "canceled") return;
        const missing = { kind: "error", code: "citation_read_required" };
        const extra = variant === "omitted" ? [missing] : [];
        expect(results[1]).toMatchObject({ kind: "annotate.batch", items: [missing, ...extra] });
        expect(results[2]).toMatchObject({
          kind: "annotate.batch",
          items: [granted ? { kind: "annotate.recorded", quote: "Indigo" } : missing, ...extra],
        });
        if (variant === "serialization")
          expect(results[0]).toMatchObject({ kind: "error", code: "tool_serialization_failed" });
        if (variant === "omitted")
          expect(results[0]).toMatchObject({
            kind: "document.batch",
            items: [{ kind: "document" }, { kind: "error", code: "result_too_large" }],
          });
      } finally {
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.each([
    "intact",
    "overlap",
    "aborted",
    "substitution",
    "duplicate",
    "cut",
    "wrong echo",
  ] as const)(
    "binds structured delivery to the returned object and one unambiguous call (%s)",
    (variant) => {
      const reads = new CodexReadDeliveries();
      const data = { label: variant === "cut" ? "z".repeat(13_000) : "palette" };
      const commit = vi.fn();
      const echo = vi.fn();
      const tool = "knowledge_fetch";
      const delivery = reads.begin("read", tool);
      delivery.hooks.structuredReadDelivery!.stage(data, commit, echo);
      const { text } = delivery.serialize(
        {
          kind: "structured",
          resultType: tool,
          data: variant === "substitution" ? { ...data } : data,
        },
        undefined,
        variant === "aborted" ? AbortSignal.abort() : undefined,
      );
      if (variant === "duplicate") reads.begin("read", tool);
      expect(echo).not.toHaveBeenCalled();
      reads.acknowledge("read", {
        tool,
        status: "completed",
        success: true,
        contentItems: [{ type: "inputText", text: variant === "wrong echo" ? text + "!" : text }],
      });
      expect(echo).toHaveBeenCalledTimes(variant === "intact" || variant === "overlap" ? 1 : 0);
      expect(commit).not.toHaveBeenCalled();
      reads.advance(variant !== "overlap");
      reads.advance(true);
      expect(commit).toHaveBeenCalledTimes(variant === "intact" ? 1 : 0);
    },
  );

  it("roundtrips Unicode separators through a real tool and chunked app-server output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-unicode-"));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      workspaceDir: join(dir, "workspace"),
      logPath,
      scenario: "unicode-tool",
    });
    const result: ToolResult = {
      kind: "structured",
      resultType: "synthetic.unicode",
      data: { text: "alpha\u2028beta\u2029gamma😀" },
    };
    try {
      const events = await collect(
        backend.runTurn(baseInput({ tools: [fakeToolHandle("search_documents", () => result)] })),
      );
      const response = firstPayload<{ result: { contentItems: Array<{ text: string }> } }>(
        readLog(logPath),
        "tool_call_response",
      );
      const text = response.result.contentItems[0]!.text;
      expect(JSON.parse(text)).toEqual(result);
      expect(events.find((event) => event.type === "agent.tool.result")?.payload.result).toEqual(
        result,
      );
      expect(events.find((event) => event.type === "agent.text.delta")?.payload.delta).toBe(text);
      expect(events.filter((event) => event.type === "agent.message.end")).toHaveLength(1);
      expect(events.find((event) => event.type === "agent.message.end")?.payload.stopReason).toBe(
        "end_turn",
      );
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["unicode-tool", "early-events"])(
    "handles every app-server message under the host's activity mark (%s)",
    async (scenario) => {
      const dir = mkdtempSync(join(tmpdir(), "omnesis-codex-activity-"));
      const backend = makeBackend({
        codexHome: join(dir, "home"),
        workspaceDir: join(dir, "workspace"),
        logPath: join(dir, "fake-codex.jsonl"),
        scenario,
      });
      const marked: string[] = [];
      const open: string[] = [];
      let toolRanUnder: string[] | null = null;
      setActivityMarker((name, fn) => {
        marked.push(name);
        open.push(name);
        try {
          return fn();
        } finally {
          open.pop();
        }
      });
      try {
        await collect(
          backend.runTurn(
            baseInput({
              tools: [
                fakeToolHandle("search_documents", () => {
                  toolRanUnder = [...open];
                  return { kind: "structured", resultType: "synthetic.result", data: {} };
                }),
              ],
            }),
          ),
        );
        expect(marked.length).toBeGreaterThan(0);
        expect(new Set(marked)).toEqual(new Set(["agent.codex.message"]));
        // The model's tool call reaches the tool from the message that asked for it.
        expect(toolRanUnder).toEqual(["agent.codex.message"]);
      } finally {
        setActivityMarker(null);
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  // POSIX execute bits do not represent Windows process permissions.
  it.skipIf(process.platform === "win32").each(["probe", "app-server"])(
    "reports a sanitized OS permission refusal at %s startup",
    async (stage) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-permission-")));
      const command = join(dir, "private-executable");
      writeFileSync(command, '#!/bin/sh\nchmod 600 "$0"\nprintf "codex-cli 0.142.4\\n"\n', {
        mode: 0o700,
      });
      if (stage === "probe") chmodSync(command, 0o600);
      const backend = new CodexAppServerBackend({
        model: "synthetic",
        codexHome: join(dir, "home"),
        command,
        startupTimeoutMs: 2000,
        requestTimeoutMs: 2000,
      });
      try {
        const events = await collect(backend.runTurn(baseInput()));
        const ends = events.filter((event) => event.type === "agent.message.end");
        expect(ends).toHaveLength(1);
        expect(ends[0]!.payload).toMatchObject({
          stopReason: "error",
          failure: {
            code: "codex_permission_denied",
            message:
              "The operating system denied starting the Codex runtime. Check execute permissions and directory access for the configured executable.",
          },
        });
        expect(JSON.stringify(events)).not.toContain(command);
        expect(JSON.stringify(events)).not.toContain("private-executable");
        expect(events.some((event) => event.type === "agent.tool.start")).toBe(false);
      } finally {
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("settles a failed spawn without waiting for an exit event that cannot occur", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-spawn-failure-")));
    const logPath = join(dir, "events.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      workspaceDir: join(dir, "workspace"),
      logPath,
      scenario: "missing-cwd",
    });
    try {
      // The version probe succeeds, then removes the synthetic empty cwd before spawn.
      for (let attempt = 0; attempt < 2; attempt++) {
        const events = await collect(backend.runTurn(baseInput()));
        expect(events.filter((event) => event.type === "agent.message.end")).toHaveLength(1);
        expect(events.find((event) => event.type === "agent.message.end")?.payload.stopReason).toBe(
          "error",
        );
      }
      expect(existsSync(logPath)).toBe(false);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("times out model silence once and awaits child exit before a queued fresh turn", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-idle-")));
    const logPath = join(dir, "events.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath,
      scenario: "watchdog-recovery",
      turnIdleTimeoutMs: 100,
    });
    try {
      const first = collect(backend.runTurn(baseInput()));
      await waitForLog(logPath, (logs) => logs.some((entry) => entry.event === "turn_start"));
      const pid = firstPayload<{ pid: number }>(readLog(logPath), "startup").pid;
      const queued = collect(backend.runTurn(baseInput()));
      const failed = await first;
      expect(failed.filter((event) => event.type === "agent.message.end")).toHaveLength(1);
      expect(
        failed.find((event) => event.type === "agent.message.end")?.payload.failure,
      ).toMatchObject({ code: "codex_turn_idle_timeout", retryable: true });
      expect(() => process.kill(pid, 0)).toThrow();
      const next = await queued;
      expect(next.find((event) => event.type === "agent.message.end")?.payload.stopReason).toBe(
        "end_turn",
      );
      expect(readLog(logPath).filter((entry) => entry.event === "startup")).toHaveLength(2);
      expect(readLog(logPath).filter((entry) => entry.event === "turn_start")).toHaveLength(2);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["watchdog-progress", "end_turn"],
    ["watchdog-heartbeats", "error"],
  ])("counts only meaningful active-turn progress for %s", async (scenario, expected) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-progress-")));
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath: join(dir, "events.jsonl"),
      scenario,
      // Several times the fixture's 40 ms progress interval, so a stalled
      // runner does not read as an idle turn, yet shorter than its ~1 s run.
      turnIdleTimeoutMs: 600,
    });
    try {
      const events = await collect(backend.runTurn(baseInput()));
      const end = events.find((event) => event.type === "agent.message.end");
      expect(end?.payload.stopReason).toBe(expected);
      if (expected === "error") expect(end?.payload.failure?.code).toBe("codex_turn_idle_timeout");
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["timeout", "cancel", "dispose"])(
    "awaits a noncooperative mutation before %s releases the turn",
    async (ending) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-tool-wait-")));
      const logPath = join(dir, "events.jsonl");
      const backend = makeBackend({
        codexHome: join(dir, "home"),
        logPath,
        scenario: "watchdog-after-tool",
        turnIdleTimeoutMs: 100,
      });
      let entered!: () => void, finish!: () => void;
      const entry = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let mutationFinished = false,
        finished = false;
      const tool: ToolHandle = {
        ...fakeToolHandle("search_documents", () => ({
          kind: "structured",
          resultType: "mutation",
          data: "done",
        })),
        mutates: true,
        async invoke() {
          entered();
          await gate;
          mutationFinished = true;
          return { kind: "structured", resultType: "mutation", data: "done" };
        },
      };
      // A loaded runner can hold the event loop for longer than the idle
      // timeout, and when it resumes Node runs due timers before it reads the
      // app-server's pipe again. Hold it once, as the turn starts, so the
      // idle watchdog is already due if the tool call has not been admitted.
      let held = false;
      setActivityMarker((_name, fn) => {
        const result = fn();
        if (!held && readLog(logPath).some((entry) => entry.event === "turn_start")) {
          held = true;
          setImmediate(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150));
        }
        return result;
      });
      const abort = new AbortController();
      let disposal: Promise<void> | undefined;
      const turn = collect(backend.runTurn(baseInput({ tools: [tool] }), abort.signal)).finally(
        () => {
          finished = true;
        },
      );
      try {
        await entry;
        if (ending === "cancel") abort.abort();
        if (ending === "dispose") disposal = backend.dispose();
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(finished).toBe(false);
        expect(mutationFinished).toBe(false);
        finish();
        const events = await turn;
        await disposal;
        expect(held).toBe(true);
        expect(mutationFinished).toBe(true);
        const end = events.find((event) => event.type === "agent.message.end");
        if (ending === "timeout") {
          expect(end?.payload.failure?.code).toBe("codex_turn_idle_timeout");
          expect(
            events.find((event) => event.type === "agent.tool.result")?.payload.result,
          ).toMatchObject({ kind: "structured", resultType: "mutation", data: "done" });
        } else expect(end?.payload.stopReason).toBe("canceled");
        expect(readLog(logPath).filter((event) => event.event === "turn_start")).toHaveLength(1);
      } finally {
        setActivityMarker(null);
        finish();
        await turn;
        await disposal;
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("replaces an idle exited client before accepting concurrent queued turns", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-recovery-")));
    const logPath = join(dir, "events.jsonl");
    const backend = makeBackend({ codexHome: join(dir, "home"), logPath, scenario: "recovery" });
    try {
      expect(
        (await collect(backend.runTurn(baseInput()))).find(
          (event) => event.type === "agent.message.end",
        )?.payload.stopReason,
      ).toBe("end_turn");
      const { pid, ownerPid } = firstPayload<{ pid: number; ownerPid: number }>(
        readLog(logPath),
        "startup",
      );
      process.kill(pid, "SIGTERM");
      // An exited target is still owned while its Windows job host drains.
      // Queue replacements only after the actual client process lifetime ends.
      await vi.waitFor(() => expect(() => process.kill(ownerPid, 0)).toThrow());
      const turns = await Promise.all([
        collect(backend.runTurn(baseInput())),
        collect(backend.runTurn(baseInput())),
      ]);
      for (const events of turns) {
        expect(events.filter((event) => event.type === "agent.message.end")).toHaveLength(1);
        expect(events.find((event) => event.type === "agent.message.end")?.payload.stopReason).toBe(
          "end_turn",
        );
      }
      expect(readLog(logPath).filter((entry) => entry.event === "startup")).toHaveLength(2);
      expect(readLog(logPath).filter((entry) => entry.event === "turn_start")).toHaveLength(3);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails an exited active turn once and gives its queued successor a fresh client", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-active-exit-")));
    const logPath = join(dir, "events.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath,
      scenario: "recovery-active-exit",
    });
    try {
      const [failed, recovered] = await Promise.all([
        collect(backend.runTurn(baseInput())),
        collect(backend.runTurn(baseInput())),
      ]);
      expect(failed.filter((event) => event.type === "agent.message.end")).toHaveLength(1);
      expect(
        failed.find((event) => event.type === "agent.message.end")?.payload.failure?.code,
      ).toBe("codex_process_exited");
      expect(
        recovered.find((event) => event.type === "agent.message.end")?.payload.stopReason,
      ).toBe("end_turn");
      expect(readLog(logPath).filter((entry) => entry.event === "startup")).toHaveLength(2);
      expect(readLog(logPath).filter((entry) => entry.event === "turn_start")).toHaveLength(2);
      await backend.dispose();
      const afterDispose = await collect(backend.runTurn(baseInput()));
      expect(
        afterDispose.find((event) => event.type === "agent.message.end")?.payload.stopReason,
      ).toBe("error");
      expect(readLog(logPath).filter((entry) => entry.event === "startup")).toHaveLength(2);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["quota", "codex_usage_limited"],
    ["auth", "codex_not_authenticated"],
    ["context", "context_window_exceeded"],
    ["internal", "codex_server_error"],
    ["stream", "codex_stream_disconnected"],
    ["httpauth", "codex_not_authenticated"],
    ["httpquota", "codex_usage_limited"],
    ["unknown", "codex_runtime_error"],
    ["permissiontext", "codex_runtime_error"],
  ])(
    "preserves safe structured %s classification without restarting a live child",
    async (category, code) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-structured-")));
      const logPath = join(dir, "events.jsonl");
      const backend = makeBackend({
        codexHome: join(dir, "home"),
        logPath,
        scenario: `structured-${category}`,
      });
      try {
        for (let turn = 0; turn < 2; turn++) {
          const events = await collect(backend.runTurn(baseInput()));
          expect(
            events.find((event) => event.type === "agent.message.end")?.payload.failure?.code,
          ).toBe(code);
          expect(JSON.stringify(events)).not.toContain("private-");
        }
        expect(readLog(logPath).filter((entry) => entry.event === "startup")).toHaveLength(1);
        expect(readLog(logPath).filter((entry) => entry.event === "turn_start")).toHaveLength(2);
      } finally {
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("lets app-server retry notifications reach their authoritative completion", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-retry-")));
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath: join(dir, "events.jsonl"),
      scenario: "structured-retry",
    });
    try {
      const events = await collect(backend.runTurn(baseInput()));
      expect(events.some((event) => event.type === "agent.error")).toBe(false);
      expect(events.find((event) => event.type === "agent.message.end")?.payload.stopReason).toBe(
        "end_turn",
      );
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses and gates the supported Codex CLI line", () => {
    expect(parseCodexCliVersion("codex-cli 0.142.4")).toBe("0.142.4");
    expect(parseCodexCliVersion("codex 0.142.0")).toBe("0.142.0");
    expect(parseCodexCliVersion("unexpected")).toBeNull();
    expect(isSupportedCodexCliVersion("0.142.4")).toBe(true);
    expect(isSupportedCodexCliVersion("0.151.0")).toBe(true);
    expect(isSupportedCodexCliVersion("0.143.0")).toBe(false);
  });

  it("resolves managed Codex by default and preserves explicit overrides", async () => {
    await expect(resolveCodexRuntimeCommand({ commandOverride: fakeCodexPath })).resolves.toEqual({
      source: "override",
      command: fakeCodexPath,
    });

    const managed = await resolveCodexRuntimeCommand();
    expect(managed).toMatchObject({
      source: "managed",
      packageName: MANAGED_CODEX_PACKAGE,
      packageVersion: MANAGED_CODEX_PACKAGE_VERSION,
    });
    expect(managed.command.replaceAll("\\", "/")).toContain("@openai/codex");
  });

  it("initializes the installed managed runtime and lists models without an inference turn", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-managed-probe-")));
    const runtime = new CodexAppServerRuntime({
      codexHome: join(dir, "home"),
      workspaceDir: join(dir, "workspace"),
      env: { PATH: process.env.PATH, HOME: dir },
      startupTimeoutMs: 15_000,
      requestTimeoutMs: 15_000,
    });
    try {
      await expect(runtime.probeRuntime()).resolves.toMatchObject({
        version: MANAGED_CODEX_PACKAGE_VERSION,
      });
      // model/list exercises initialize and the release-pinned protocol without
      // credentials, a conversation, or any model inference.
      await expect(runtime.listModels()).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: expect.any(String) })]),
      );
    } finally {
      await runtime.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 35_000);

  it("preserves pre-resolved gateway-owned runtimes as managed", async () => {
    const runtime = new (await import("./codex-app-server-backend.js")).CodexAppServerRuntime({
      codexHome: "/tmp/omnesis-synthetic-codex-home",
      command: "/tmp/ignored-override",
      commandInfo: {
        source: "managed",
        command: fakeCodexPath,
        packageName: MANAGED_CODEX_PACKAGE,
        packageVersion: MANAGED_CODEX_PACKAGE_VERSION,
      },
    });

    await expect(runtime.resolveCommandInfo()).resolves.toMatchObject({
      source: "managed",
      command: fakeCodexPath,
      packageVersion: MANAGED_CODEX_PACKAGE_VERSION,
    });
    await runtime.dispose();
  });

  it("includes sub-agent tools in Codex dynamic tools", () => {
    const tools = convertToolsToCodexDynamicTools([
      fakeToolHandle("search_documents", () => ({
        kind: "error",
        code: "unused",
        message: "unused",
      })),
      fakeToolHandle("spawn_subagent", () => ({
        kind: "error",
        code: "unused",
        message: "unused",
      })),
      fakeToolHandle("join_subagents", () => ({
        kind: "error",
        code: "unused",
        message: "unused",
      })),
    ]);

    expect(tools.map((tool) => tool.name)).toEqual([
      "search_documents",
      "spawn_subagent",
      "join_subagents",
    ]);
    expect(tools[0]).toMatchObject({ type: "function", name: "search_documents" });
  });

  it("renders prior Omnesis history into a stateless Codex turn prompt", () => {
    const history: ChatMessage[] = [
      { role: "user", parts: [{ kind: "text", text: "Earlier synthetic question" }] },
      { role: "assistant", parts: [{ kind: "text", text: "Earlier synthetic answer" }] },
    ];

    expect(renderTranscriptUserInput(history, "New synthetic question")).toContain(
      "Conversation so far:\nUser: Earlier synthetic question\nAssistant: Earlier synthetic answer",
    );
    expect(renderTranscriptUserInput(history, "New synthetic question")).toContain(
      "New user message:\nNew synthetic question",
    );
  });

  it("sends inline vision inputs without enabling native image tools", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-vision-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome: join(dir, "home"), logPath, scenario: "no-tool" });
    const url = "data:image/png;base64,aW52ZW50ZWQ=";
    try {
      const events = await collect(backend.runTurn(baseInput({ images: [{ url }] })));
      expect(events.find((event) => event.type === "agent.message.end")?.payload.stopReason).toBe(
        "end_turn",
      );
      const logs = readLog(logPath);
      const turn = firstPayload<{ params: { input: unknown[] } }>(logs, "turn_start");
      expect(turn.params.input).toEqual([
        { type: "text", text: renderTranscriptUserInput([], baseInput().userMessage) },
        { type: "image", url },
      ]);
      const thread = firstPayload<{ dynamicToolNames: string[] }>(logs, "thread_start");
      expect(thread.dynamicToolNames).toEqual([]);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends a configured reasoning effort using Codex's native turn field", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-effort-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath,
      scenario: "no-tool",
      reasoningEffort: "high",
    });
    try {
      await collect(backend.runTurn(baseInput()));
      const turn = firstPayload<{ params: Record<string, unknown> }>(
        readLog(logPath),
        "turn_start",
      );
      expect(turn.params.effort).toBe("high");
      expect(turn.params).not.toHaveProperty("reasoning_effort");
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts a hardened Codex app-server, exposes only Omnesis tools, and feeds tool results back", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-unit-")));
    const codexHome = join(dir, "codex-home");
    const workspaceDir = join(dir, "codex-workspace");
    const logPath = join(dir, "fake-codex.jsonl");
    const result: ToolResult = {
      kind: "search.results",
      query: "synthetic budget review",
      durationMs: 0,
      results: [],
    };
    const backend = makeBackend({ codexHome, workspaceDir, logPath });

    try {
      const events = await collect(
        backend.runTurn(
          baseInput({
            tools: [
              fakeToolHandle("search_documents", () => result),
              fakeToolHandle("spawn_subagent", () => ({
                kind: "error",
                code: "should_not_run",
                message: "should not run",
              })),
            ],
          }),
        ),
      );

      expect(events.map((ev) => ev.type)).toEqual([
        "agent.message.start",
        "agent.tool.input_start",
        "agent.tool.start",
        "agent.tool.result",
        "agent.text.delta",
        "agent.usage.update",
        "agent.message.end",
      ]);
      const toolResult = events.find((ev) => ev.type === "agent.tool.result");
      expect(toolResult?.payload.result).toEqual(result);
      const end = events.find((ev) => ev.type === "agent.message.end");
      // The thread total, with the cached input split out of inputTokens.
      expect(end?.payload.usage).toEqual({
        inputTokens: 10,
        outputTokens: 11,
        cacheReadTokens: 20,
      });
      // The context reading is the final request's whole input, against the
      // window Codex reports for the model.
      expect(end?.payload.context).toMatchObject({
        inputTokens: 12,
        peakInputTokens: 12,
        contextWindowTokens: 258_400,
        limitSource: "provider",
      });
      // The live update carries the same reading while the turn still runs.
      const live = events.find((ev) => ev.type === "agent.usage.update");
      expect(live?.payload.context).toMatchObject({
        inputTokens: 12,
        contextWindowTokens: 258_400,
      });

      const configToml = readFileSync(join(codexHome, "config.toml"), "utf8");
      expect(configToml).toContain('approval_policy = "never"');
      expect(configToml).toContain('sandbox_mode = "read-only"');
      expect(configToml).toContain("shell_tool = false");
      expect(configToml).toContain("multi_agent = false");
      expect(configToml).toContain("network_access = false");
      if (process.platform === "win32") {
        for (const path of [codexHome, workspaceDir])
          expect(inspectWindowsPrivatePathSync(path, "directory").private).toBe(true);
        expect(inspectWindowsPrivatePathSync(join(codexHome, "config.toml"), "file").private).toBe(
          true,
        );
      } else {
        expect(statSync(codexHome).mode & 0o777).toBe(0o700);
        expect(statSync(workspaceDir).mode & 0o777).toBe(0o700);
        expect(statSync(join(codexHome, "config.toml")).mode & 0o777).toBe(0o600);
      }

      const logs = readLog(logPath);
      const startup = firstPayload<{
        codexHome: string;
        cwd: string;
        hasOpenAiApiKey: boolean;
        hasCodexApiKey: boolean;
        hasAnthropicApiKey: boolean;
        hasOmnesisPrivateToken: boolean;
      }>(logs, "startup");
      expect(startup.codexHome).toBe(codexHome);
      expect(startup.cwd).toBe(workspaceDir);
      expect(startup.hasOpenAiApiKey).toBe(false);
      expect(startup.hasCodexApiKey).toBe(false);
      expect(startup.hasAnthropicApiKey).toBe(false);
      expect(startup.hasOmnesisPrivateToken).toBe(false);

      const threadStart = firstPayload<{
        dynamicToolNames: string[];
        params: { cwd: string };
      }>(logs, "thread_start");
      expect(threadStart.params.cwd).toBe(workspaceDir);
      expect(threadStart.dynamicToolNames).toContain("search_documents");
      expect(threadStart.dynamicToolNames).toContain("spawn_subagent");
      expect(threadStart.dynamicToolNames).not.toContain("join_subagents");

      const toolResponse = firstPayload<{
        result: { success: boolean; contentItems: Array<{ text: string }> };
      }>(logs, "tool_call_response");
      expect(toolResponse.result.success).toBe(true);
      expect(JSON.parse(toolResponse.result.contentItems[0]!.text)).toMatchObject({
        kind: "search.results",
        query: "synthetic budget review",
      });
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("completes consecutive tool turns on the same app-server process", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-consecutive-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath,
      turnIdleTimeoutMs: 2_000,
    });
    const result: ToolResult = {
      kind: "search.results",
      query: "synthetic budget review",
      durationMs: 0,
      results: [],
    };
    const tools = [fakeToolHandle("search_documents", () => result)];

    try {
      for (const messageId of ["message_first", "message_follow_up"]) {
        const events = await collect(backend.runTurn(baseInput({ messageId, tools })));
        expect(events.find((event) => event.type === "agent.tool.result")?.payload.result).toEqual(
          result,
        );
        expect(events.some((event) => event.type === "agent.error")).toBe(false);
        expect(events.find((event) => event.type === "agent.message.end")?.payload).toMatchObject({
          messageId,
          stopReason: "end_turn",
        });
      }
      const logs = readLog(logPath);
      expect(logs.filter((entry) => entry.event === "startup")).toHaveLength(1);
      expect(logs.filter((entry) => entry.event === "thread_start")).toHaveLength(2);
      expect(logs.filter((entry) => entry.event === "tool_call_response")).toHaveLength(2);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts tool calls that arrive immediately after turn/start before the await resumes", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-early-events-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario: "early-events" });

    try {
      const events = await collect(
        backend.runTurn(
          baseInput({
            tools: [
              fakeToolHandle("search_documents", () => ({
                kind: "search.results",
                query: "synthetic budget review",
                durationMs: 0,
                results: [],
              })),
            ],
          }),
        ),
      );

      expect(events.map((ev) => ev.type)).toContain("agent.tool.result");
      expect(events.some((ev) => ev.type === "agent.error")).toBe(false);
      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "end_turn",
      );
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["native-approval", "native_approval_response", { decision: "decline" }],
    ["native-file-approval", "native_file_approval_response", { decision: "decline" }],
    [
      "permissions",
      "permissions_response",
      { permissions: {}, scope: "turn", strictAutoReview: true },
    ],
    ["user-input", "user_input_response", { answers: {} }],
    ["mcp-elicitation", "mcp_elicitation_response", { action: "decline", content: null }],
  ] as const)(
    "auto-declines native Codex server request %s but allows the turn to finish",
    async (scenario, responseEvent, expected) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), `omnesis-codex-${scenario}-`)));
      const codexHome = join(dir, "codex-home");
      const logPath = join(dir, "fake-codex.jsonl");
      const backend = makeBackend({ codexHome, logPath, scenario });

      try {
        const events = await collect(backend.runTurn(baseInput()));

        expect(events.map((ev) => ev.type)).toEqual([
          "agent.message.start",
          "agent.text.delta",
          "agent.usage.update",
          "agent.message.end",
        ]);
        const text = events.find((ev) => ev.type === "agent.text.delta");
        expect(text?.payload.delta).toContain("declined by policy");
        const response = firstPayload<{ result: Record<string, unknown> }>(
          readLog(logPath),
          responseEvent,
        );
        expect(response.result).toMatchObject(expected);
      } finally {
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("hard-fails if Codex emits native command output", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-native-output-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario: "native-output" });

    try {
      const events = await collect(backend.runTurn(baseInput()));

      expect(events.map((ev) => ev.type)).toEqual([
        "agent.message.start",
        "agent.error",
        "agent.message.end",
      ]);
      const error = events.find((ev) => ev.type === "agent.error");
      expect(error?.payload.code).toBe("codex_native_tool_unavailable");
      expect(error?.payload.message).toContain("native item");
      const end = events.find((ev) => ev.type === "agent.message.end");
      expect(end?.payload.stopReason).toBe("error");
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks a batch containing a child error as unsuccessful without dropping its payload", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-batch-error-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({
      codexHome,
      logPath,
      scenario: "tool",
      requestedTool: "annotate_many",
    });

    try {
      await collect(
        backend.runTurn(
          baseInput({
            tools: [
              fakeToolHandle("annotate_many", () => ({
                kind: "annotate.batch",
                items: [
                  {
                    kind: "error",
                    code: "document_not_found",
                    message: "Resolve the canonical document id and retry.",
                  },
                ],
              })),
            ],
          }),
        ),
      );

      const toolResponse = firstPayload<{
        result: { success: boolean; contentItems: Array<{ text: string }> };
      }>(readLog(logPath), "tool_call_response");
      expect(toolResponse.result.success).toBe(false);
      expect(JSON.parse(toolResponse.result.contentItems[0]!.text)).toEqual({
        kind: "annotate.batch",
        items: [
          {
            kind: "error",
            code: "document_not_found",
            message: "Resolve the canonical document id and retry.",
          },
        ],
      });
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["in the same read as the turn/start response", "stale-native-output"],
    ["before the turn/start response", "stale-native-output-before-response"],
  ] as const)("ignores stale native output from a previous turn %s", async (_order, scenario) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-stale-native-output-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario });

    try {
      const events = await collect(backend.runTurn(baseInput()));

      expect(events.some((ev) => ev.type === "agent.error")).toBe(false);
      expect(events.find((ev) => ev.type === "agent.text.delta")?.payload.delta).toContain(
        "Fresh turn survived",
      );
      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "end_turn",
      );
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["invalid-tool-args", undefined, "tool_invalid_args"],
    ["tool", "missing_tool", "unknown_tool"],
  ] as const)("returns structured tool errors for %s", async (scenario, requestedTool, code) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), `omnesis-codex-${scenario}-`)));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario, requestedTool });

    try {
      const events = await collect(
        backend.runTurn(
          baseInput({
            tools: [
              fakeToolHandle("search_documents", () => ({
                kind: "search.results",
                query: "synthetic budget review",
                durationMs: 0,
                results: [],
              })),
            ],
          }),
        ),
      );

      const result = events.find((ev) => ev.type === "agent.tool.result")?.payload.result;
      expect(result).toMatchObject({ kind: "error", code });
      const toolResponse = firstPayload<{
        result: { success: boolean; contentItems: Array<{ text: string }> };
      }>(readLog(logPath), "tool_call_response");
      expect(toolResponse.result.success).toBe(false);
      expect(JSON.parse(toolResponse.result.contentItems[0]!.text)).toMatchObject({ code });
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns a structured tool error when an Omnesis tool throws", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-tool-throws-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath });

    try {
      const events = await collect(
        backend.runTurn(
          baseInput({
            tools: [
              {
                ...fakeToolHandle("search_documents", () => ({
                  kind: "search.results",
                  query: "unused",
                  durationMs: 0,
                  results: [],
                })),
                invoke() {
                  throw new Error("synthetic tool failure");
                },
              },
            ],
          }),
        ),
      );

      const result = events.find((ev) => ev.type === "agent.tool.result")?.payload.result;
      expect(result).toMatchObject({
        kind: "error",
        code: "tool_threw",
        message: "synthetic tool failure",
      });
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cancels a queued turn promptly without starting it or blocking its successor", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-queue-abort-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome: join(dir, "home"), logPath, scenario: "hang" });
    const firstAbort = new AbortController();
    const lastAbort = new AbortController();
    try {
      const first = collect(backend.runTurn(baseInput(), firstAbort.signal));
      await waitForLog(logPath, (logs) => logs.some((line) => line.event === "turn_start"));
      const middleAbort = new AbortController();
      const middle = collect(backend.runTurn(baseInput(), middleAbort.signal));
      const last = collect(backend.runTurn(baseInput(), lastAbort.signal));
      middleAbort.abort();
      await expect(middle).rejects.toMatchObject({ name: "AbortError" });
      firstAbort.abort();
      await first;
      await waitForLog(
        logPath,
        (logs) => logs.filter((line) => line.event === "turn_start").length === 2,
      );
      lastAbort.abort();
      await last;
    } finally {
      firstAbort.abort();
      lastAbort.abort();
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cancels an active turn on dispose and tears down the child process", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-dispose-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario: "hang" });

    try {
      const eventsPromise = collect(backend.runTurn(baseInput()));
      await waitForLog(logPath, (logs) => logs.some((line) => line.event === "turn_start"));
      await backend.dispose();
      const events = await eventsPromise;

      expect(events.map((ev) => ev.type)).toEqual(["agent.message.start", "agent.message.end"]);
      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "canceled",
      );
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never starts a turn when cancelled while thread/start is in flight", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-abort-thread-start-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario: "slow-thread-start" });
    const abort = new AbortController();

    try {
      const eventsPromise = collect(backend.runTurn(baseInput(), abort.signal));
      await waitForLog(logPath, (logs) => logs.some((line) => line.event === "thread_start"));
      abort.abort();
      const events = await eventsPromise;

      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "canceled",
      );
      expect(readLog(logPath).some((line) => line.event === "turn_start")).toBe(false);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("interrupts a turn whose cancellation arrived while turn/start was in flight", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-abort-turn-start-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario: "slow-turn-start" });
    const abort = new AbortController();

    try {
      const eventsPromise = collect(backend.runTurn(baseInput(), abort.signal));
      await waitForLog(logPath, (logs) => logs.some((line) => line.event === "turn_start"));
      abort.abort();
      const events = await eventsPromise;

      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "canceled",
      );
      await waitForLog(logPath, (logs) => logs.some((line) => line.event === "turn_interrupt"));
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits the cancellation terminal when disposed before turn/start resolves", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-pending-dispose-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, scenario: "pending-turn-start" });

    try {
      const eventsPromise = collect(backend.runTurn(baseInput()));
      await waitForLog(logPath, (logs) => logs.some((line) => line.event === "turn_start"));
      await backend.dispose();
      const events = await eventsPromise;

      expect(events.map((ev) => ev.type)).toEqual(["agent.message.start", "agent.message.end"]);
      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "canceled",
      );
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["quota", "codex_usage_limited"],
    ["auth", "codex_not_authenticated"],
    ["context", "context_window_exceeded"],
  ] as const)(
    "surfaces %s failures with actionable Codex error codes",
    async (scenario, code) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), `omnesis-codex-${scenario}-`)));
      const codexHome = join(dir, "codex-home");
      const logPath = join(dir, "fake-codex.jsonl");
      const backend = makeBackend({ codexHome, logPath, scenario });

      try {
        const events = await collect(backend.runTurn(baseInput()));
        const error = events.find((ev) => ev.type === "agent.error");
        expect(error?.payload.code).toBe(code);
        expect(error?.payload.message).not.toContain("fake Codex runtime");
        const end = events.find((ev) => ev.type === "agent.message.end");
        expect(end?.payload.stopReason).toBe("error");
        expect(end?.payload.failure).toMatchObject({
          code,
          retryable: code !== "context_window_exceeded",
          backend: "codex",
        });
        if (code === "context_window_exceeded") {
          expect(end?.payload.context).toMatchObject({
            measurement: "unknown",
            limitSource: "unknown",
            requestIteration: 1,
          });
          expect(end?.payload.context?.inputTokens).toBeUndefined();
        }
      } finally {
        await backend.dispose();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it("explains a turn rejected at the app-server input limit", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-input-limit-")));
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      logPath: join(dir, "events.jsonl"),
      scenario: "input-too-large",
    });
    try {
      const events = await collect(backend.runTurn(baseInput()));
      expect(events.find((event) => event.type === "agent.error")?.payload).toMatchObject({
        code: "codex_input_too_large",
        message: expect.stringContaining("exceeds Codex's turn input limit"),
      });
      expect(
        events.find((event) => event.type === "agent.message.end")?.payload.failure,
      ).toMatchObject({ code: "codex_input_too_large", retryable: false });
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects unsupported Codex CLI versions before starting app-server", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-unsupported-version-")));
    const codexHome = join(dir, "codex-home");
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({ codexHome, logPath, version: "0.143.0" });

    try {
      const events = await collect(backend.runTurn(baseInput()));
      const error = events.find((ev) => ev.type === "agent.error");
      expect(error?.payload.code).toBe("codex_unsupported_version");
      expect(events.find((ev) => ev.type === "agent.message.end")?.payload.stopReason).toBe(
        "error",
      );
      expect(existsSync(logPath)).toBe(false);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("model context serialization", () => {
  it("projects historical tool evidence without mutating canonical history", () => {
    const result = searchModelContextResult();
    const canonical = JSON.stringify(result);
    const text = renderTranscriptUserInput(
      [{ role: "user", parts: [{ kind: "tool_result", toolCallId: "call-model", result }] }],
      "next",
    );
    const line = text.split("\n").find((entry) => entry.startsWith("Tool result call-model: "))!;
    expect(JSON.parse(line.slice("Tool result call-model: ".length)).results[0].provenance).toEqual(
      result.results[0]!.provenance!.modelContext,
    );
    expect(JSON.stringify(result)).toBe(canonical);
  });
  it("projects the live Codex tool response while emitting the original canonical evidence", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-codex-model-context-")));
    const logPath = join(dir, "fake-codex.jsonl");
    const backend = makeBackend({
      codexHome: join(dir, "home"),
      workspaceDir: join(dir, "workspace"),
      logPath,
    });
    const result = searchModelContextResult();
    const canonical = JSON.stringify(result);
    try {
      const events = await collect(
        backend.runTurn(baseInput({ tools: [fakeToolHandle("search_documents", () => result)] })),
      );
      const response = firstPayload<{ result: { contentItems: Array<{ text: string }> } }>(
        readLog(logPath),
        "tool_call_response",
      );
      expect(JSON.parse(response.result.contentItems[0]!.text).results[0].provenance).toEqual(
        result.results[0]!.provenance!.modelContext,
      );
      expect(events.find((event) => event.type === "agent.tool.result")?.payload.result).toEqual(
        result,
      );
      expect(JSON.stringify(result)).toBe(canonical);
    } finally {
      await backend.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
