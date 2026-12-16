// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ClaudeCodeRuntime } from "@omnesis/agent";
import { codexTurn, prepareCodex } from "./codex.js";

// Bump when the prompt adapter or native tool policy changes. Keep
// potentially sensitive endpoint details out of the saved run manifest.
export function inferenceProfile(baseUrl?: string) {
  return baseUrl
    ? "http-v1:" + createHash("sha256").update(baseUrl).digest("hex")
    : "cli-claude-v1-codex-v2";
}

export interface ModelOptions {
  compiler: string;
  judge: string;
  mode: "live" | "replay" | "compiler" | "judge";
  cassette: string;
  reuse?: string;
  compilerTools?: boolean;
  budgetUsd: number;
  prices?: { input: number; cached: number; output: number };
  baseUrl?: string;
  timeoutMs?: number;
  judgePolicy?: "accept" | "decline";
}

const roles = z.enum(["compiler", "judge"]);
const count = z.number().int().nonnegative();
const request = z
  .object({
    model: roles,
    stream: z.boolean().optional(),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["system", "user", "assistant", "tool"]),
            content: z.string().nullable(),
          })
          .passthrough(),
      )
      .nonempty(),
    tools: z
      .array(z.object({ function: z.object({ name: z.string() }).passthrough() }).passthrough())
      .optional(),
    max_tokens: count.optional(),
    max_completion_tokens: count.optional(),
  })
  .passthrough();

const message = z
  .object({
    content: z.string().nullable(),
    tool_calls: z
      .array(
        z.object({
          id: z.string(),
          type: z.literal("function"),
          function: z.object({ name: z.string(), arguments: z.string() }),
        }),
      )
      .optional(),
  })
  .refine((m) => m.content || m.tool_calls?.length);

const recording = z.object({
  key: z.string(),
  ids: z.array(z.uuid()).optional(),
  index: count.optional(),
  message,
  inputTokens: count,
  cachedTokens: count,
  outputTokens: count,
});

type Request = z.infer<typeof request>;
type Recording = z.infer<typeof recording>;

export interface ModelCall extends Omit<Recording, "message" | "index" | "ids"> {
  role: Request["model"];
  model: string;
  durationMs: number;
  usd: number;
  replayed: boolean;
  error?: string;
  offeredTools?: string[];
  requestedTools?: string[];
}

// Compare gateway envelopes without query latency, local ingestion times
// or a completed scan's wall clock. Never walk arbitrary evidence or SQL rows.
// The provider and recordings still receive the original tool responses.
const envelope = z.record(z.string(), z.unknown());
function toolKey(content: string | null) {
  if (!content) return content;
  try {
    const result = envelope.parse(JSON.parse(content));
    switch (result.kind) {
      case "person.results":
      case "sql.rows":
      case "document.byUrl":
        delete result.durationMs;
        break;
      case "event_trail.built": {
        const stats = envelope.parse(result.stats);
        delete stats.elapsedMs;
        result.stats = stats;
        break;
      }
      case "structured": {
        if (result.resultType !== "messages.counted") return content;
        const data = envelope.parse(result.data);
        delete data.durationMs;
        result.data = data;
        break;
      }
      case "document.batch":
      case "search.batch": {
        const items = z.array(envelope).parse(result.items);
        for (const item of items) {
          if (result.kind === "document.batch" && item.kind === "document") {
            const doc = envelope.parse(item.document);
            delete doc.updatedAt;
            item.document = doc;
          }
          if (result.kind !== "search.batch" || item.kind !== "search.results") continue;
          delete item.durationMs;
          const coverage = envelope.safeParse(item.coverage);
          if (
            coverage.success &&
            coverage.data.status === "scanned" &&
            typeof coverage.data.corpusBoundary === "string" &&
            coverage.data.corpusBoundary === coverage.data.publishedThrough
          ) {
            delete coverage.data.corpusBoundary;
            delete coverage.data.publishedThrough;
            item.coverage = coverage.data;
          }
        }
        result.items = items;
        break;
      }
      default:
        return content;
    }
    return JSON.stringify(result);
  } catch {
    return content;
  }
}

// Fresh gateways assign fresh row IDs. Compare the same input up to a
// one-to-one renaming of UUIDs, keeping repeated references distinct from
// unrelated IDs. A directory ordered by random person ID is sorted by label.
const uuid = /\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/g;
function cassetteKey(model: string, body: Request) {
  const messages = body.messages.map((m) => ({
    ...m,
    content:
      m.role === "tool"
        ? toolKey(m.content)
        : (m.content?.replace(/## People directory\n(?:- [^\n]+\n)+/g, (block) =>
            [
              "## People directory",
              ...block
                .trimEnd()
                .split("\n")
                .slice(1)
                .sort((a, b) => a.slice(39).localeCompare(b.slice(39))),
              "",
            ].join("\n"),
          ) ?? null),
  }));
  const ids = new Map<string, number>();
  const normalized = JSON.stringify([model, { ...body, messages }]).replace(uuid, (id) => {
    if (!ids.has(id)) ids.set(id, ids.size);
    return "@watchbench-id-" + ids.get(id);
  });
  return { key: createHash("sha256").update(normalized).digest("hex"), ids: [...ids.keys()] };
}

function loadCassette(path: string) {
  // Repeated samples can produce different responses for identical prompts.
  const replies = new Map<string, Recording[]>();
  for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
    let entry: Recording;
    try {
      entry = recording.parse(JSON.parse(line));
    } catch {
      throw new Error("Invalid WatchBench cassette entry");
    }
    const queue = replies.get(entry.key) ?? [];
    queue.push(entry);
    replies.set(entry.key, queue);
  }
  // Concurrent calls finish out of order. Assign repeated requests their
  // responses in admission order. Older recordings are already sequential.
  for (const queue of replies.values()) queue.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return replies;
}

const upstream = z.object({
  choices: z.array(z.object({ message })).nonempty(),
  usage: z.object({
    prompt_tokens: count,
    completion_tokens: count,
    prompt_tokens_details: z.object({ cached_tokens: count.optional() }).optional(),
  }),
});

async function httpReply(url: URL, body: Request, model: string, signal: AbortSignal) {
  const key = process.env.WATCHBENCH_API_KEY;
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      ...(key ? { authorization: "Bearer " + key } : {}),
    },
    body: JSON.stringify({ ...body, model }),
    signal,
  });
  if (!response.ok) throw new Error("upstream rejected request");
  const { choices, usage } = upstream.parse(await response.json());
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    message: choices[0].message,
    inputTokens: usage.prompt_tokens - cachedTokens,
    cachedTokens,
    outputTokens: usage.completion_tokens,
  };
}

// The CLI never holds tools or sees the project. Only the gateway gets to
// validate and execute a compiler lookup, with its ordinary read-only tool set.
const lookup = z.object({ lookup: z.string(), arguments: z.record(z.string(), z.unknown()) });
function assistantReply(text: string, tools: Request["tools"], key: string) {
  if (tools?.length) {
    const json = text.trim().replace(/^```(?:json)?\s*|```$/g, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { content: text };
    }
    const result = lookup.safeParse(parsed);
    if (result.success && tools.some((t) => t.function.name === result.data.lookup)) {
      return {
        content: null,
        tool_calls: [
          {
            id: "call_" + key.slice(0, 20),
            type: "function" as const,
            function: {
              name: result.data.lookup,
              arguments: JSON.stringify(result.data.arguments),
            },
          },
        ],
      };
    }
  }
  return { content: text };
}

async function cliReply(
  runtime: ClaudeCodeRuntime | Awaited<ReturnType<typeof prepareCodex>>,
  body: Request,
  model: string,
  key: string,
  signal: AbortSignal,
) {
  const system = body.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n");
  const turns = body.messages.filter((m) => m.role !== "system");
  const instructions = body.tools?.length
    ? '\nFor a gateway lookup return just {"lookup":"name","arguments":{...}}. The gateway will supply its result before you continue. Otherwise answer in the requested final format. Available lookups:\n' +
      JSON.stringify(body.tools)
    : "";
  const systemPrompt =
    (system || "Complete the user's request directly. Return only the requested output.") +
    instructions;
  const userMessage = turns.length === 1 ? (turns[0].content ?? "") : JSON.stringify(turns);
  if (!(runtime instanceof ClaudeCodeRuntime)) {
    const { text, ...tokens } = await codexTurn(runtime, model, systemPrompt, userMessage, signal);
    return { message: assistantReply(text, body.tools, key), ...tokens };
  }
  let text = "";
  for await (const e of runtime.runTurn({
    model,
    signal,
    effort: "low",
    maxToolIterations: 0,
    toolTimeoutMs: 0,
    input: {
      sessionId: randomUUID(),
      messageId: randomUUID(),
      history: [],
      tools: [],
      finalAnswerOnly: true,
      systemPrompt,
      userMessage,
    },
  })) {
    if (e.type === "agent.text.delta") text += e.payload.delta;
    if (e.type === "agent.message.end") {
      const usage = e.payload.usage;
      if (e.payload.stopReason !== "end_turn" || !usage) throw new Error("incomplete turn");
      return {
        message: assistantReply(text, body.tools, key),
        inputTokens: (usage.inputTokens ?? 0) + (usage.cacheCreationTokens ?? 0),
        cachedTokens: usage.cacheReadTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
      };
    }
  }
  throw new Error("missing result");
}

function fixedJudge(body: Request, accept: boolean) {
  const review = body.messages[0].content?.startsWith("Review whether a document body disproves");
  const decision = review ? (accept ? "confirm" : "veto") : accept ? "matched" : "not_matched";
  return {
    message: { content: JSON.stringify({ decision }) },
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  };
}

export async function startModels(
  options: ModelOptions,
  onCall?: (call: ModelCall, index: number) => void,
) {
  const { mode, budgetUsd, cassette, baseUrl, timeoutMs = 180_000 } = options;
  // Conservative proxy based on Opus 5, counting all fresh tokens as
  // cache writes. These are token-equivalent estimates, not an invoice.
  const prices = options.prices ?? { input: 6.25, cached: 0.5, output: 25 };
  if (
    !Number.isFinite(budgetUsd) ||
    budgetUsd < 0 ||
    Object.values(prices).some((n) => !Number.isFinite(n) || n < 0) ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs > 2_147_483_647 ||
    timeoutMs <= 0
  )
    throw new Error("Invalid model limits");
  if (options.reuse && (mode !== "live" || options.reuse === cassette))
    throw new Error("Reuse requires a separate live recording");
  const replay =
    mode === "replay"
      ? loadCassette(cassette)
      : options.reuse
        ? loadCassette(options.reuse)
        : undefined;
  const url = baseUrl ? new URL(baseUrl.replace(/\/+$/, "") + "/chat/completions") : undefined;
  const loopback = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url &&
    (url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(url.protocol === "https:" || (loopback && url.protocol === "http:")))
  )
    throw new Error("Model URL must use HTTPS or loopback HTTP without credentials or query");
  if (mode !== "replay" && !loopback && process.env.CI !== undefined)
    throw new Error("Live inference is disabled in CI");
  if (
    mode !== "replay" &&
    !options.prices &&
    (url ||
      [options.compiler, options.judge].some(
        (m) => !["opus", "claude-opus-5-5", "claude-opus-5"].includes(m),
      ))
  )
    throw new Error("Supply model prices per million tokens for this backend");
  const cwd = mode !== "replay" && !url ? mkdtempSync(join(tmpdir(), "watchbench-")) : undefined;
  const gpt = [...new Set([options.compiler, options.judge].filter((m) => m.startsWith("gpt-")))];
  const codex =
    cwd && gpt.length
      ? await prepareCodex(cwd, gpt).catch((e) => {
          rmSync(cwd, { force: true, recursive: true });
          throw e;
        })
      : undefined;
  const runtime =
    cwd && [options.compiler, options.judge].some((m) => !m.startsWith("gpt-"))
      ? new ClaudeCodeRuntime({ workspaceDir: cwd })
      : undefined;
  const calls: ModelCall[] = [];
  let spent = 0;
  let reserved = 0;
  const shutdown = new AbortController();
  const namespace = "/" + randomUUID();
  const prefix = namespace + "/v1";
  const pending = new Set<Promise<void>>();

  async function complete(body: Request, signal: AbortSignal) {
    const role = body.model;
    const model = options[role];
    const { key, ids } = cassetteKey(model, body);
    const entry = replay?.get(key)?.shift();
    const call: ModelCall = {
      role,
      model,
      key,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      durationMs: 0,
      usd: 0,
      replayed: mode === "replay" || !!entry,
    };
    const index = calls.push(call) - 1;
    onCall?.(call, index);
    const start = performance.now();
    let hold = 0;
    let failure = "provider failure";
    try {
      if (role === "compiler") {
        call.offeredTools = (body.tools ?? []).map((t) => t.function.name);
        if (
          options.compilerTools !== undefined &&
          (options.compilerTools
            ? !call.offeredTools.includes("search_many")
            : call.offeredTools.length > 0)
        ) {
          failure = "compiler tool mismatch";
          throw new Error(failure);
        }
      }
      let result: Recording;
      if (mode === "replay" || entry) {
        if (!entry || (entry.ids?.length ?? 0) !== ids.length) {
          failure = "cassette miss";
          throw new Error(failure);
        }
        const replacements = new Map(entry.ids?.map((id, i) => [id, ids[i]]));
        result = {
          ...entry,
          message: message.parse(
            JSON.parse(
              JSON.stringify(entry.message).replace(uuid, (id) => replacements.get(id) ?? id),
            ),
          ),
        };
      } else if (role === "judge" && mode === "compiler") {
        result = { key, ...fixedJudge(body, options.judgePolicy !== "decline") };
      } else {
        if (role === "compiler" && mode === "judge") {
          failure = "expected frozen DSL";
          throw new Error(failure);
        }
        // Reserve before any await. The CLI has no hard token cap, so actual
        // reported usage can exceed that estimate. A failed call with no
        // usage consumes its reservation so the next call cannot reuse it.
        const input = Buffer.byteLength(JSON.stringify(body)) + 1024;
        const output = body.max_tokens ?? body.max_completion_tokens ?? 8000;
        const estimate =
          (input * Math.max(prices.input, prices.cached) + output * prices.output) / 1e6;
        if (spent + reserved >= budgetUsd || spent + reserved + estimate > budgetUsd) {
          failure = "budget exhausted";
          throw new Error(failure);
        }
        reserved += estimate;
        hold = estimate;
        const reply = url
          ? await httpReply(url, body, model, signal)
          : await cliReply(model.startsWith("gpt-") ? codex! : runtime!, body, model, key, signal);
        result = recording.parse({ key, ...reply });
        call.usd =
          (result.inputTokens * prices.input +
            result.cachedTokens * prices.cached +
            result.outputTokens * prices.output) /
          1e6;
        spent += call.usd;
      }
      if (role === "compiler")
        call.requestedTools = result.message.tool_calls?.map((t) => t.function.name) ?? [];
      call.inputTokens = result.inputTokens;
      call.cachedTokens = result.cachedTokens;
      call.outputTokens = result.outputTokens;
      if (mode !== "replay") {
        failure = "cassette write failed";
        // Keep prompts with the synthetic run for diagnosis. HTTP headers,
        // provider URLs and credentials never enter this record.
        const entry = {
          ...result,
          ids,
          index,
          model,
          role,
          messages: body.messages,
          tools: body.tools,
        };
        appendFileSync(cassette, JSON.stringify(entry) + "\n", { mode: 0o600 });
      }
      return result;
    } catch {
      if (failure === "provider failure") {
        spent += hold;
        call.usd = hold;
      }
      call.error = signal.aborted ? "cancelled or timed out" : failure;
      return null;
    } finally {
      reserved -= hold;
      call.durationMs = Math.round(performance.now() - start);
      onCall?.(call, index);
    }
  }

  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    async function handle() {
      if (req.method === "GET" && req.url === prefix + "/models") {
        return send(200, {
          object: "list",
          data: roles.options.map((id) => ({ id, object: "model", owned_by: "watchbench" })),
        });
      }
      if (req.method !== "POST" || req.url !== prefix + "/chat/completions" || req.headers.origin)
        return send(404, {});
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) return send(413, {});
        chunks.push(chunk);
      }
      const body = request.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      // HttpChatBackend retries without streaming when it sees this status.
      if (body.stream) return send(400, { error: { message: "stream is unsupported" } });
      // The gateway probes the HTTP contract during model discovery.
      // A probe must never consume a cassette entry or start a billable turn.
      if (
        body.max_tokens === 1 &&
        body.messages.length === 1 &&
        body.messages[0].content === "ping"
      ) {
        return send(200, { choices: [{ message: { role: "assistant", content: "ok" } }] });
      }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      const result = await complete(
        body,
        AbortSignal.any([shutdown.signal, controller.signal, AbortSignal.timeout(timeoutMs)]),
      );
      if (!result) return send(409, { error: { message: "WatchBench completion unavailable" } });
      return send(200, {
        id: result.key,
        model: body.model,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: { role: "assistant", ...result.message },
            finish_reason: result.message.tool_calls ? "tool_calls" : "stop",
          },
        ],
        usage: {
          prompt_tokens: result.inputTokens + result.cachedTokens,
          completion_tokens: result.outputTokens,
        },
      });
    }
    const job = handle().catch(() => send(400, { error: { message: "invalid request" } }));
    pending.add(job);
    void job.finally(() => pending.delete(job));
  });
  const close = async () => {
    shutdown.abort();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await Promise.allSettled(pending);
    if (cwd) rmSync(cwd, { force: true, recursive: true });
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Cannot bind model bridge");
    return { url: "http://127.0.0.1:" + address.port + namespace, calls, close };
  } catch (error) {
    await close();
    throw error;
  }
}
