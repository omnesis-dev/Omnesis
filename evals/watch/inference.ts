// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startModels, type ModelOptions, type ModelCall } from "./models.js";

export type { ModelOptions, ModelCall } from "./models.js";

type Update =
  { url: string } | { call: ModelCall; index: number } | { error: string } | { closed: true };
const childFlag = "--watchbench-inference";

// The E2E harness relaxes TLS verification inside its own process. A separate
// Node process avoids sharing that policy, its dispatchers, or its credentials.
function environment(opts: ModelOptions) {
  const names = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
    "SystemRoot",
    "WINDIR",
    "PATHEXT",
    "COMSPEC",
    "XDG_CONFIG_HOME",
    "XDG_RUNTIME_DIR",
    "CI",
  ];
  if (opts.mode !== "replay")
    names.push(
      ...(opts.baseUrl
        ? ["WATCHBENCH_API_KEY"]
        : ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_HOME"]),
    );
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
  return env;
}

export async function startInference(options: ModelOptions) {
  const child = fork(fileURLToPath(import.meta.url), [childFlag], {
    execArgv: import.meta.url.endsWith(".ts") ? ["--import", "tsx"] : [],
    env: environment(options),
  });
  const calls: ModelCall[] = [];
  let closed = false;
  let failure: Error | undefined;
  const ready = Promise.withResolvers<string>();
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => {
      if (!closed) {
        failure ??= new Error("WatchBench inference exited unexpectedly");
        ready.reject(failure);
      }
      resolve();
    });
  });
  child.on("error", (error) => {
    failure = error;
    ready.reject(error);
  });
  child.on("message", (msg: Update) => {
    if ("url" in msg) ready.resolve(msg.url);
    else if ("error" in msg) {
      failure = new Error(msg.error);
      ready.reject(failure);
    } else if ("call" in msg) calls[msg.index] = msg.call;
    else closed = true;
  });
  const close = async () => {
    if (child.connected) child.send("close");
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    try {
      await ended;
    } finally {
      clearTimeout(timer);
    }
    if (failure) throw failure;
  };
  const startup = setTimeout(() => ready.reject(new Error("Inference startup timed out")), 30_000);
  try {
    child.send(options);
    return { url: await ready.promise, calls, close };
  } catch (error) {
    if (child.connected) child.disconnect();
    await close().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(startup);
  }
}

if (process.argv[2] === childFlag && process.send) {
  const report = (msg: Update) => {
    if (process.connected) process.send?.(msg);
  };
  process.once("message", (options: ModelOptions) => {
    const startup = startModels(options, (call, index) => report({ call, index }));
    let shuttingDown = false;
    const stop = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      try {
        const models = await startup;
        await models.close();
        report({ closed: true });
      } catch {
        report({ error: "Inference did not close cleanly" });
      } finally {
        if (process.connected) process.disconnect();
      }
    };
    process.once("disconnect", () => void stop());
    process.once("message", () => void stop());
    process.once("SIGTERM", () => void stop());
    process.once("SIGINT", () => void stop());
    void startup.then(
      (models) => report({ url: models.url }),
      (error: unknown) => {
        report({ error: error instanceof Error ? error.message : "Inference failed to start" });
        if (process.connected) process.disconnect();
      },
    );
  });
}
