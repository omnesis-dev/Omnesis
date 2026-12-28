// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { MODEL, puppet, type Guard, type RunModel, type dialogue } from "./dialogue-protocol.mjs";
import type { DialogueDocuments } from "./dialogue-documents.mjs";

/** The operator supplies a local policy check. No shell, arguments, transcript
 * or inherited gateway settings. Only an actual zero exit admits a turn. */
export function quotaGuard(executable: string, cwd: string): Guard {
  if (!isAbsolute(executable)) throw Error("Absolute quota guard required");
  // The guard and Codex must resolve the same profile in their shared
  // temporary working directory. Keep all other settings out of the guard.
  const { PATH, HOME, CODEX_HOME } = process.env;
  if (!HOME || !isAbsolute(HOME) || (CODEX_HOME !== undefined && !isAbsolute(CODEX_HOME)))
    throw Error("Absolute home directories required for quota checks");
  return (signal) =>
    new Promise((resolve) => {
      if (HOME !== process.env.HOME || CODEX_HOME !== process.env.CODEX_HOME) return resolve(null);
      const child = spawn(executable, [], {
        cwd,
        env: { PATH, HOME, ...(CODEX_HOME ? { CODEX_HOME } : {}) },
        stdio: "ignore",
        signal,
        timeout: 10_000,
        killSignal: "SIGKILL",
      });
      child.once("error", () => resolve(null));
      child.once("exit", (code) => resolve(code));
    });
}

const envelope = z.object({
  model: z.literal(MODEL),
  stream: z.boolean().optional(),
  max_tokens: z.number().optional(),
  messages: z.array(z.object({ content: z.string().nullable() })),
});

// Match WatchBench's OpenAI compatibility adapter. No credentials on the URL.
// The per-case bearer lives only in memory and the throwaway harness config.
export async function openBridge(session: ReturnType<typeof dialogue>) {
  const apiKey = randomUUID();
  const shutdown = new AbortController();
  const jobs = new Set<Promise<void>>();
  let armed: { signal: AbortSignal; documents: DialogueDocuments } | undefined;
  const server = createServer((req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const handle = async () => {
      if (req.headers.origin !== undefined || req.headers.authorization !== "Bearer " + apiKey)
        return send(403, {});
      if (req.method === "GET" && req.url === "/v1/models")
        return send(200, { object: "list", data: [{ id: MODEL, object: "model" }] });
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") return send(404, {});
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) return send(413, {});
        chunks.push(chunk);
      }
      const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const body = envelope.parse(raw);
      // Force the HTTP backend's non-streamed fallback before admission.
      if (body.stream) return send(400, { error: { message: "stream is unsupported" } });
      if (
        body.max_tokens === 1 &&
        body.messages.length === 1 &&
        body.messages[0].content === "ping"
      )
        return send(200, { choices: [{ message: { role: "assistant", content: "ok" } }] });
      if (!armed || res.destroyed) return send(409, {});
      const closed = new AbortController();
      res.once("close", () => closed.abort());
      const signal = AbortSignal.any([
        armed.signal,
        shutdown.signal,
        closed.signal,
        AbortSignal.timeout(100_000),
      ]);
      send(200, await session.complete(raw, signal, armed.documents));
    };
    const job = handle().catch(() => send(409, { error: { message: "Dialogue unavailable" } }));
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
  });
  const close = async () => {
    shutdown.abort();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await Promise.allSettled(jobs);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Cannot bind dialogue bridge");
    return {
      backend: { type: "http" as const, url: "http://127.0.0.1:" + address.port, apiKey },
      arm(signal: AbortSignal, documents: DialogueDocuments, next?: ReturnType<typeof dialogue>) {
        if (armed && !(armed.signal.aborted && next)) throw Error("Dialogue already armed");
        if (next) session = next;
        if (!documents) throw Error("Missing dialogue roster");
        armed = { signal, documents };
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export async function modelStamp() {
  const { codexCatalogStamp } = await import("../watch/codex.js");
  return codexCatalogStamp([MODEL]);
}

export function checkModel(expected: string, actual?: string) {
  if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected)
    throw Error("The managed model catalog or CLI version changed");
}

// The CLI receives no gateway credentials. Only the explicit live command
// supplies a guard and can prepare the managed, native-tool-free model.
export async function withModel(
  guard: string | undefined,
  work: (
    run: RunModel,
    check: Guard | undefined,
    signal: AbortSignal,
    stamp?: string,
  ) => Promise<void>,
) {
  if (guard) accessSync(guard, constants.X_OK);
  const cwd = mkdtempSync(join(tmpdir(), "dialogue-cli-"));
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  try {
    if (!guard) return await work(puppet, undefined, stop.signal);
    const { parseTurn } = await import("./luna.mjs");
    const { prepareCodex, codexTurn } = await import("../watch/codex.js");
    const runtime = await prepareCodex(cwd, [MODEL]).catch(() => {
      throw Error("Could not prepare the managed CLI and model catalog");
    });
    const run: RunModel = async (system, input, signal, schema) => {
      const path = schema ? join(cwd, randomUUID() + ".json") : undefined;
      if (path) writeFileSync(path, JSON.stringify(schema), { mode: 0o600, flag: "wx" });
      try {
        return await codexTurn(runtime, MODEL, system, input, signal, path, parseTurn);
      } finally {
        if (path) rmSync(path, { force: true });
      }
    };
    const quota = quotaGuard(guard, cwd);
    const check: Guard = async (signal) => {
      const exit = await quota(signal);
      if (exit === 0) await runtime.verifyCatalog();
      return exit;
    };
    await work(run, check, stop.signal, runtime.stamp);
    // A gateway failure between model rounds may be caught and recorded by
    // work(). Never let a cancelled batch return as an ordinary paid failure
    // that a caller can follow with another batch and a fresh controller.
    stop.signal.throwIfAborted();
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    rmSync(cwd, { recursive: true, force: true });
  }
}
